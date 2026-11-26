import fs from 'node:fs';
import http from 'node:http';
import { findDevToolsActivePortFiles } from './paths.mjs';

function httpGetJson(url, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          try {
            resolve(JSON.parse(body));
          } catch (err) {
            reject(err);
          }
        } else {
          reject(new Error(`HTTP ${res.statusCode}`));
        }
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });
    req.on('error', reject);
  });
}

export function readDevToolsPortCandidates() {
  const ports = new Set();
  if (process.env.T3_CDP_PORT && /^\d+$/.test(process.env.T3_CDP_PORT.trim())) {
    ports.add(Number(process.env.T3_CDP_PORT.trim()));
  }
  for (const file of findDevToolsActivePortFiles()) {
    try {
      const firstLine = fs.readFileSync(file, 'utf8').split(/\r?\n/)[0]?.trim();
      const port = Number(firstLine);
      if (Number.isInteger(port) && port > 0 && port < 65536) {
        ports.add(port);
      }
    } catch {
      // ignore unreadable port file
    }
  }
  return Array.from(ports);
}

export async function discoverT3CodeTargets() {
  const ports = readDevToolsPortCandidates();
  const discovered = [];
  for (const port of ports) {
    try {
      const list = await httpGetJson(`http://127.0.0.1:${port}/json/list`, 1800);
      if (!Array.isArray(list)) continue;
      for (const t of list) {
        if (!t || t.type !== 'page' || !t.webSocketDebuggerUrl) continue;
        const url = String(t.url || '');
        const title = String(t.title || '');
        if (url.startsWith('devtools://') || url.startsWith('chrome-extension://')) continue;
        // Identify T3 Code renderer pages
        const isT3 =
          /t3\s*code/i.test(title) ||
          url.startsWith('t3code://') ||
          /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(url);
        if (isT3) {
          discovered.push({
            port,
            id: t.id,
            title,
            url,
            wsUrl: t.webSocketDebuggerUrl
          });
        }
      }
    } catch {
      // port closed / stale DevToolsActivePort
    }
  }
  return { ports, targets: discovered };
}

/**
 * Lightweight persistent CDP session over Node 22's built-in WebSocket.
 */
export class CdpPageClient {
  constructor(target) {
    this.target = target;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    this.readyPromise = null;
  }

  connect(timeoutMs = 3000) {
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.close();
          reject(new Error('CDP WebSocket connect timeout'));
        }
      }, timeoutMs);

      const ws = new WebSocket(this.target.wsUrl);
      this.ws = ws;

      ws.addEventListener('open', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(this);
        }
      });

      ws.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(String(ev.data || ''));
          if (msg.id && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.error) p.reject(new Error(msg.error.message || 'CDP error'));
            else p.resolve(msg.result);
          }
        } catch {
          // ignore non-json
        }
      });

      ws.addEventListener('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err instanceof Error ? err : new Error('CDP WebSocket error'));
        }
        this.close();
      });

      ws.addEventListener('close', () => {
        this.closed = true;
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error('CDP WebSocket closed'));
        }
        this.pending.clear();
      });
    });
    return this.readyPromise;
  }

  send(method, params = {}, timeoutMs = 4000) {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP socket not open'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async evaluate(expression, { returnByValue = true, awaitPromise = false } = {}) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue,
      awaitPromise
    });
    if (res?.exceptionDetails) {
      const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Runtime exception';
      throw new Error(desc);
    }
    return res?.result?.value;
  }

  close() {
    this.closed = true;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}
