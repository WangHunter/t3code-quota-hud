/**
 * t3code-local-ui — Injected browser runtime
 * Runs inside T3 Code renderer via CDP hot-injection.
 * Expects __T3LUI_BOOT__ and __T3LUI_QUOTA_LOGIC__ in lexical scope.
 */
(() => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.top !== window) return;

  const BOOT = __T3LUI_BOOT__;
  const Q = __T3LUI_QUOTA_LOGIC__;
  let config = JSON.parse(JSON.stringify(BOOT.config || {}));

  const STYLE_ID = 't3lui-style';
  const SIDEBAR_WRAP_ID = 't3lui-sidebar-quota';
  const SIDEBAR_BTN_ID = 't3lui-sidebar-quota-btn';
  const HEADER_PILL_ID = 't3lui-header-pool-pill';
  const QUOTA_POP_ID = 't3lui-quota-popover';
  const TELEMETRY_WRAP_ID = 't3lui-telemetry-wrap';
  const TELEMETRY_PILL_ID = 't3lui-telemetry-pill';
  const TELEMETRY_POP_ID = 't3lui-telemetry-popover';

  const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
  const COMPACT_SIDEBAR_PX = 110;

  const cleanups = [];
  let cachedRegistry = null;
  let lastRegistryScanAt = 0;

  let state = {
    threadId: null,
    accounts: [],
    fallbackAccounts: [],
    lastFallbackFetchAt: 0,
    primaryAccount: null,
    activeProviderInstanceId: null,
    activeDriver: null,
    activeModel: '',
    quotaRefresh: 'idle',
    telemetry: null,
    isSidebarCompact: false,
    // Frontend live stream observer (fills TTFT / streaming tok/s for Codex/Claude too)
    streamTracker: {
      active: false,
      startedAt: 0,
      firstChunkAt: 0,
      initialChars: 0,
      latestChars: 0,
      lastResult: null // { threadId, ttftSec, streamSec, totalSec, streamingTps, e2eTps }
    }
  };

  const I18N = {
    'zh-CN': {
      weekly: '周限额',
      fiveHour: '5h限额',
      resetSuffix: '后重置',
      resetWeeklyPrefix: '周限额 ',
      reset5hPrefix: '5h限额 ',
      quotaTitle: '订阅额度总览',
      quotaRemaining: (pct) => `剩余 ${pct}%`,
      quotaUpdated: (age) => `${age}更新`,
      otherModels: '其他模型',
      activeTag: '当前',
      pin: '锁定',
      pinned: '已锁定',
      styleLabel: '显示样式',
      styleBar: '进度条',
      styleRing: '圆环',
      styleCompact: '极简',
      followLabel: '账号切换',
      followAuto: '跟随对话',
      followLock: '锁定',
      show5hLabel: '同时显示 5h 倒计时',
      on: '开',
      off: '关',
      refresh: '刷新',
      refreshing: '刷新中…',
      refreshRequested: '已请求更新额度',
      refreshPartial: '部分环境未能刷新',
      refreshFailed: '刷新失败，请到用量页重试',
      streamEstimateHint: '根据本地记录的输出和耗时估算',
      ttftEstimateHint: '根据本地记录的首段响应估算',
      openUsage: '用量页',
      noQuota: '等待读取订阅额度…',
      telemetryLabel: '对话统计',
      currentTurn: '当前轮次',
      turnMeta: (t, s, sec) => `第${t}轮 · 共${s}步${sec !== null ? ` · 耗时${sec}` : ''}`,
      speed: '生成速度',
      streaming: '流式',
      e2e: '端到端',
      latency: '响应耗时',
      streamDur: '流式',
      totalDur: '总计',
      netDelta: '本轮净增',
      cacheRate: '缓存率',
      outRatio: '输出比例',
      thinking: '思考链',
      response: '正文/工具',
      unreported: '模型未拆分思考链',
      sessionTotal: '会话总计',
      sessionMeta: (t, c) => `${t} 轮提问 / ${c} 次调用`,
      avgCache: '全轮次平均缓存',
      ctxLabel: '上下文'
    },
    en: {
      weekly: 'Weekly',
      fiveHour: '5h limit',
      resetSuffix: ' reset',
      resetWeeklyPrefix: 'Weekly ',
      reset5hPrefix: '5h limit ',
      quotaTitle: 'Subscription Quotas',
      quotaRemaining: (pct) => `${pct}% remaining`,
      quotaUpdated: (age) => `Updated ${age}`,
      otherModels: 'Other models',
      activeTag: 'Active',
      pin: 'Pin',
      pinned: 'Pinned',
      styleLabel: 'Style',
      styleBar: 'Bar',
      styleRing: 'Ring',
      styleCompact: 'Compact',
      followLabel: 'Account',
      followAuto: 'Auto-follow',
      followLock: 'Pinned',
      show5hLabel: 'Show 5h countdown',
      on: 'On',
      off: 'Off',
      refresh: 'Refresh',
      refreshing: 'Refreshing…',
      refreshRequested: 'Quota refresh requested',
      refreshPartial: 'Some environments could not refresh',
      refreshFailed: 'Refresh failed. Retry in Usage.',
      streamEstimateHint: 'Estimated from locally recorded output and timing',
      ttftEstimateHint: 'Estimated from the first locally recorded response',
      openUsage: 'Usage',
      noQuota: 'Waiting for quota data…',
      telemetryLabel: 'Thread statistics',
      currentTurn: 'Current Turn',
      turnMeta: (t, s, sec) => `Turn ${t} · ${s} step${s > 1 ? 's' : ''}${sec !== null ? ` · ${sec}` : ''}`,
      speed: 'Speed',
      streaming: 'Stream',
      e2e: 'E2E',
      latency: 'Latency',
      streamDur: 'Stream',
      totalDur: 'Total',
      netDelta: 'Turn Delta',
      cacheRate: 'Cache',
      outRatio: 'Output Split',
      thinking: 'Thinking',
      response: 'Text/Tools',
      unreported: 'Thinking not split by model',
      sessionTotal: 'Session Total',
      sessionMeta: (t, c) => `${t} turns / ${c} calls`,
      avgCache: 'Avg Cache',
      ctxLabel: 'Context'
    }
  };

  function isZh() {
    return config.language !== 'en';
  }

  function t() {
    return isZh() ? I18N['zh-CN'] : I18N.en;
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtTok(n) {
    if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return '0';
    if (n >= 1000000) return `${Number((n / 1000000).toFixed(2))}M`;
    if (n >= 10000) return `${Math.round(n / 1000)}k`;
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
    return String(Math.round(n));
  }

  function fmtCtxMax(n) {
    if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return '--';
    if (n >= 1000000) return `${Number((n / 1000000).toFixed(1))}M`;
    return `${Math.round(n / 1000)}k`;
  }

  function fmtSec(sec, digits = 2) {
    if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) return '--';
    if (sec >= 60) {
      const m = Math.floor(sec / 60);
      const s = Math.round(sec % 60);
      return `${m}m${s}s`;
    }
    return `${sec.toFixed(digits)}s`;
  }

  function fmtTps(tps, digits = 1) {
    if (typeof tps !== 'number' || !Number.isFinite(tps) || tps <= 0) return '--';
    return `${tps.toFixed(digits)} tok/s`;
  }

  // ==========================================================================
  // 1. Style Injection
  // ==========================================================================

  function ensureStyle() {
    let styleEl = document.getElementById(STYLE_ID);
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = STYLE_ID;
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = BOOT.css || '';
  }

  // ==========================================================================
  // 2. Effect-Atom Registry Discovery via React Fiber (Read-Only)
  // ==========================================================================

  function getRootFiber() {
    const rootEl = document.getElementById('root') || document.body?.firstElementChild;
    if (!rootEl) return null;
    for (const k of Object.keys(rootEl)) {
      if (k.startsWith('__reactContainer$') || k.startsWith('__reactFiber$')) {
        const cand = rootEl[k];
        return cand?.current || cand;
      }
    }
    return null;
  }

  function findAtomRegistry() {
    if (cachedRegistry && typeof cachedRegistry.getNodes === 'function') {
      return cachedRegistry;
    }
    const now = Date.now();
    if (now - lastRegistryScanAt < 2000) return null;
    lastRegistryScanAt = now;

    const rootFiber = getRootFiber();
    if (!rootFiber) return null;

    const queue = [rootFiber];
    const visited = new Set();
    let steps = 0;
    const MAX_STEPS = 2500;

    while (queue.length > 0 && steps < MAX_STEPS) {
      steps++;
      const fiber = queue.shift();
      if (!fiber || visited.has(fiber)) continue;
      visited.add(fiber);

      const val = fiber.memoizedProps?.value;
      if (
        val &&
        typeof val === 'object' &&
        typeof val.getNodes === 'function' &&
        typeof val.get === 'function' &&
        val.nodes instanceof Map
      ) {
        cachedRegistry = val;
        return val;
      }

      // Also check memoizedState hook chain for context values
      let hook = fiber.memoizedState;
      let hGuard = 0;
      while (hook && hGuard < 12) {
        hGuard++;
        const mv = hook.memoizedState;
        if (
          mv &&
          typeof mv === 'object' &&
          typeof mv.getNodes === 'function' &&
          typeof mv.get === 'function' &&
          mv.nodes instanceof Map
        ) {
          cachedRegistry = mv;
          return mv;
        }
        hook = hook.next;
      }

      if (fiber.child) queue.push(fiber.child);
      if (fiber.sibling) queue.push(fiber.sibling);
    }
    return null;
  }

  function readQuotasFromRegistry() {
    const reg = findAtomRegistry();
    if (!reg) return [];

    const rawProviders = [];
    const rawSources = [];
    const seenProviderIds = new Set();
    const seenSourceIds = new Set();

    function collectFromServerConfig(sc) {
      if (!sc || typeof sc !== 'object') return;
      if (Array.isArray(sc.providers)) {
        for (const p of sc.providers) {
          const key = String(p?.instanceId || p?.id || p?.driver || '');
          if (key && !seenProviderIds.has(key)) {
            seenProviderIds.add(key);
            rawProviders.push(p);
          }
        }
      }
      if (Array.isArray(sc.usageLimitSources)) {
        for (const s of sc.usageLimitSources) {
          const key = String(s?.id || s?.label || '');
          if (key && !seenSourceIds.has(key)) {
            seenSourceIds.add(key);
            rawSources.push(s);
          }
        }
      }
    }

    try {
      const nodes = reg.getNodes();
      for (const [atom, node] of nodes.entries()) {
        if (!node || typeof node.value !== 'function') continue;
        const label = String(atom?.label || '');
        let val;
        try {
          val = node.value();
        } catch {
          continue;
        }
        if (!val) continue;

        // Pattern 1: environment-presentations-with-providers (Map<envId, { serverConfig }>)
        if (val instanceof Map) {
          for (const entry of val.values()) {
            if (entry && typeof entry === 'object') {
              if (entry.serverConfig) collectFromServerConfig(entry.serverConfig);
              else if (Array.isArray(entry.providers)) collectFromServerConfig(entry);
              else if (Array.isArray(entry)) {
                for (const item of entry) {
                  if (item && typeof item === 'object' && ('usageLimits' in item || 'driver' in item)) {
                    const key = String(item.instanceId || item.id || item.driver || '');
                    if (key && !seenProviderIds.has(key)) {
                      seenProviderIds.add(key);
                      rawProviders.push(item);
                    }
                  }
                }
              }
            }
          }
        } else if (typeof val === 'object') {
          if (val.serverConfig) collectFromServerConfig(val.serverConfig);
          else if (Array.isArray(val.providers)) collectFromServerConfig(val);
          else if (label.includes('provider') && Array.isArray(val)) {
            for (const item of val) {
              if (item && typeof item === 'object' && ('usageLimits' in item || 'driver' in item)) {
                const key = String(item.instanceId || item.id || item.driver || '');
                if (key && !seenProviderIds.has(key)) {
                  seenProviderIds.add(key);
                  rawProviders.push(item);
                }
              }
            }
          }
        }
      }
    } catch {
      // ignore traversal error
    }

    return Q.normalizeProvidersQuota(rawProviders, rawSources);
  }

  function extractActiveThreadIdFromUrl() {
    const { hash, pathname } = window.location;
    const route = hash.startsWith('#/') ? hash.slice(1).split(/[?#]/, 1)[0] : pathname;
    // Desktop uses a hash route. Thread routes contain an environment and a thread ID.
    const ids = route.match(UUID_RE);
    return ids?.length >= 2 ? ids[ids.length - 1] : null;
  }

  function detectComposerModelHint() {
    const form = document.querySelector('[data-chat-composer-form="true"], [data-slot="composer-host"]');
    if (!form) return '';
    const btns = form.querySelectorAll('button');
    for (const b of btns) {
      const txt = (b.textContent || '').trim();
      if (/gemini|claude|gpt|codex|grok|cursor|argon|neon|carbon|opus|sonnet|haiku/i.test(txt)) {
        return txt;
      }
    }
    return '';
  }

  // ==========================================================================
  // 3. Local Daemon API Communication
  // ==========================================================================

  async function daemonFetch(pathAndQuery, options = {}) {
    const res = await fetch(`${BOOT.apiBase}${pathAndQuery}`, {
      ...options,
      headers: {
        'X-T3-Local-UI-Token': BOOT.token,
        ...(options.headers || {})
      }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function persistConfigPatch(patch) {
    config = {
      ...config,
      ...patch,
      modules: { ...(config.modules || {}), ...(patch.modules || {}) },
      quota: { ...(config.quota || {}), ...(patch.quota || {}) },
      telemetry: { ...(config.telemetry || {}), ...(patch.telemetry || {}) }
    };
    renderAll();
    try {
      const res = await daemonFetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      });
      if (res?.config) {
        config = res.config;
        renderAll();
      }
    } catch {
      // keep optimistic local state
    }
  }

  // ==========================================================================
  // 4. Live Frontend Stream Timing Observer (supplements TTFT / tok/s)
  // ==========================================================================

  function countAssistantChars() {
    const nodes = document.querySelectorAll('[data-message-role="assistant"] .chat-markdown');
    if (!nodes || nodes.length === 0) return 0;
    const last = nodes[nodes.length - 1];
    return (last?.textContent || '').length;
  }

  function detectStreamingState() {
    if (state.telemetry?.context?.isRunning) return true;
    // Detect active Stop / Cancel button inside composer
    const composer = document.querySelector('[data-chat-composer-form="true"], [data-slot="composer-host"]');
    if (composer) {
      const stopBtn = composer.querySelector(
        'button[aria-label="停止生成"], button[aria-label*="Stop" i], button[aria-label*="Cancel" i], button[title*="Stop" i]'
      );
      if (stopBtn) return true;
    }
    return false;
  }

  function tickStreamObserver() {
    const tr = state.streamTracker;
    const isNowStreaming = detectStreamingState();
    const chars = countAssistantChars();
    const now = performance.now();

    if (isNowStreaming && !tr.active) {
      tr.active = true;
      tr.startedAt = now;
      tr.firstChunkAt = 0;
      tr.initialChars = chars;
      tr.latestChars = chars;
    } else if (isNowStreaming && tr.active) {
      if (chars > tr.initialChars && tr.firstChunkAt === 0) {
        tr.firstChunkAt = now;
      }
      if (chars > tr.latestChars) {
        tr.latestChars = chars;
      }
    } else if (!isNowStreaming && tr.active) {
      tr.active = false;
      const totalSec = Math.max(0.05, (now - tr.startedAt) / 1000);
      const ttftSec = tr.firstChunkAt > tr.startedAt ? (tr.firstChunkAt - tr.startedAt) / 1000 : null;
      const streamSec = tr.firstChunkAt > 0 ? Math.max(0.05, (now - tr.firstChunkAt) / 1000) : null;
      const deltaChars = Math.max(0, chars - tr.initialChars);
      // Rough token estimate (~3 chars/tok mixed zh/en) ONLY used when backend lacks stream speed
      const estTok = deltaChars > 10 ? deltaChars / 3.0 : 0;
      tr.lastResult = {
        threadId: state.threadId,
        ttftSec,
        streamSec,
        totalSec,
        streamingTps: streamSec && estTok > 0 ? estTok / streamSec : null,
        e2eTps: estTok > 0 ? estTok / totalSec : null
      };
    }
  }

  // ==========================================================================
  // 5. SVG Ring Helpers
  // ==========================================================================

  function ringColor(level) {
    if (level === 'crit') return 'var(--t3lui-crit)';
    if (level === 'warn') return 'var(--t3lui-warn)';
    if (level === 'muted') return 'var(--t3lui-muted)';
    return 'var(--t3lui-ok)';
  }

  function renderSingleRingSvg(pct, size, strokeWidth, level, showText = true) {
    const r = (size - strokeWidth) / 2;
    const c = 2 * Math.PI * r;
    const val = typeof pct === 'number' ? Math.max(0, Math.min(100, pct)) : 0;
    const offset = c * (1 - val / 100);
    return `<svg class="t3lui-qb-ring-svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--t3lui-track)" stroke-width="${strokeWidth}"/>
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${ringColor(level)}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
      ${
        showText
          ? `<text x="50%" y="52%" text-anchor="middle" dominant-baseline="middle" fill="var(--t3lui-fg)" font-size="${Math.round(size * 0.27)}" font-weight="600" font-family="var(--t3lui-font-mono)">${pct ?? '--'}</text>`
          : ''
      }
    </svg>`;
  }

  function renderDualConcentricRingSvg(outerPct, innerPct, size = 28) {
    const outerR = size / 2 - 2.5;
    const innerR = outerR - 4.2;
    const outerC = 2 * Math.PI * outerR;
    const innerC = 2 * Math.PI * innerR;
    const warn = config.quota?.warnThresholdPct ?? 25;
    const crit = config.quota?.critThresholdPct ?? 10;
    const oLvl = Q.levelOfRemaining(outerPct, warn, crit);
    const iLvl = Q.levelOfRemaining(innerPct, warn, crit);
    const oOff = outerC * (1 - Math.max(0, Math.min(100, outerPct ?? 0)) / 100);
    const iOff = innerC * (1 - Math.max(0, Math.min(100, innerPct ?? 0)) / 100);
    return `<svg class="t3lui-qb-ring-svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      <circle cx="${size / 2}" cy="${size / 2}" r="${outerR}" fill="none" stroke="var(--t3lui-track)" stroke-width="2.6"/>
      <circle cx="${size / 2}" cy="${size / 2}" r="${outerR}" fill="none" stroke="${ringColor(oLvl)}" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="${outerC.toFixed(2)}" stroke-dashoffset="${oOff.toFixed(2)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
      ${
        innerPct !== null
          ? `<circle cx="${size / 2}" cy="${size / 2}" r="${innerR}" fill="none" stroke="var(--t3lui-track)" stroke-width="2.4"/>
             <circle cx="${size / 2}" cy="${size / 2}" r="${innerR}" fill="none" stroke="${ringColor(iLvl)}" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="${innerC.toFixed(2)}" stroke-dashoffset="${iOff.toFixed(2)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>`
          : ''
      }
    </svg>`;
  }

  // ==========================================================================
  // 6. Popover Positioning & Hover Lifecycle
  // ==========================================================================

  function positionPopover(popEl, anchorEl, preferred = 'top-left') {
    if (!popEl || !anchorEl) return;
    const rect = anchorEl.getBoundingClientRect();
    const popRect = popEl.getBoundingClientRect();
    const pw = popRect.width || 320;
    const ph = popRect.height || 240;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 8;

    let left = rect.left;
    let top = rect.top - ph - gap;

    if (preferred === 'top-center') {
      left = rect.left + rect.width / 2 - pw / 2;
      top = rect.top - ph - gap;
    } else if (preferred === 'bottom-right') {
      left = rect.right - pw;
      top = rect.bottom + gap;
    }

    if (top < 12) top = Math.min(vh - ph - 12, rect.bottom + gap);
    if (left + pw > vw - 12) left = vw - pw - 12;
    if (left < 12) left = 12;
    if (top + ph > vh - 12) top = Math.max(12, vh - ph - 12);

    popEl.style.left = `${Math.round(left)}px`;
    popEl.style.top = `${Math.round(top)}px`;
  }

  function createHoverController(popId, renderFn, preferred = 'top-left') {
    let popEl = document.getElementById(popId);
    if (!popEl) {
      popEl = document.createElement('div');
      popEl.id = popId;
      popEl.className = 't3lui-popover';
      popEl.setAttribute('data-t3lui-owned', '1');
      document.body.appendChild(popEl);
    }

    let closeTimer = null;
    let currentAnchor = null;
    let pinnedOpen = false;

    const clearTimer = () => {
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
    };

    const open = (anchor, { pin = false } = {}) => {
      clearTimer();
      currentAnchor = anchor;
      if (pin) pinnedOpen = true;
      renderFn(popEl);
      popEl.classList.add('is-open');
      requestAnimationFrame(() => positionPopover(popEl, anchor, preferred));
    };

    const scheduleClose = () => {
      if (pinnedOpen) return;
      clearTimer();
      closeTimer = setTimeout(() => {
        popEl.classList.remove('is-open');
      }, 180);
    };

    const closeNow = () => {
      clearTimer();
      pinnedOpen = false;
      popEl.classList.remove('is-open');
    };

    popEl.addEventListener('mouseenter', clearTimer);
    popEl.addEventListener('mouseleave', scheduleClose);

    const onDocClick = (ev) => {
      if (!popEl.classList.contains('is-open')) return;
      if (popEl.contains(ev.target)) return;
      if (currentAnchor && currentAnchor.contains(ev.target)) return;
      closeNow();
    };
    document.addEventListener('mousedown', onDocClick);
    cleanups.push(() => {
      clearTimer();
      document.removeEventListener('mousedown', onDocClick);
      popEl.remove();
    });

    return {
      el: popEl,
      open,
      scheduleClose,
      closeNow,
      togglePin: (anchor) => {
        if (popEl.classList.contains('is-open') && pinnedOpen) closeNow();
        else open(anchor, { pin: true });
      },
      refreshIfOpen: () => {
        if (popEl.classList.contains('is-open') && currentAnchor) {
          renderFn(popEl);
          positionPopover(popEl, currentAnchor, preferred);
        }
      }
    };
  }

  // ==========================================================================
  // 7. M1: Sidebar Quota Card + Header Independent Pool Pill + Quota Popover
  // ==========================================================================

  function navigateToUsagePage() {
    // Recent versions open the native usage dialog from a sidebar button.
    const trigger = document.querySelector(
      '[data-sidebar="menu-button"][aria-label="用量"], [data-sidebar="menu-button"][aria-label="Usage"], ' +
      'a[href="/usage"], a[href$="#/usage"]'
    );
    if (trigger) {
      trigger.click();
      return;
    }
    if (window.location.hash.startsWith('#/')) {
      window.location.hash = '/usage';
      return;
    }
    try {
      window.history.pushState({}, '', '/usage');
      window.dispatchEvent(new PopStateEvent('popstate'));
    } catch {
      // ignore
    }
  }

  async function refreshProviderQuotas() {
    if (state.quotaRefresh === 'pending') return;
    state.quotaRefresh = 'pending';
    quotaPopover.refreshIfOpen();
    try {
      const registry = findAtomRegistry();
      const environmentIds = new Set();
      for (const [atom, node] of registry?.getNodes() ?? []) {
        if (!String(atom?.label || '').startsWith('environment-presentations')) continue;
        const presentations = node.value();
        if (!(presentations instanceof Map)) continue;
        for (const [id, env] of presentations) {
          if (env?.connection?.phase === 'connected' && env.serverConfig) environmentIds.add(id);
        }
      }
      if (environmentIds.size === 0) throw new Error('No connected quota environments');

      // Use the same command and transport as the native Usage → Limits panel.
      const preloaded = [...document.querySelectorAll('link[rel="modulepreload"]')].map((el) => new URL(el.href));
      const nativeAsset = (prefix) => preloaded.find((url) =>
        url.protocol === location.protocol && url.host === location.host &&
        url.pathname.startsWith(`/assets/${prefix}-`) && url.pathname.endsWith('.js')
      )?.href;
      const serverAsset = nativeAsset('themePalette');
      const commandsAsset = nativeAsset('utils');
      if (!serverAsset || !commandsAsset) throw new Error('Native quota command unavailable');
      const [serverModule, commandsModule] = await Promise.all([import(serverAsset), import(commandsAsset)]);
      const server = Object.values(serverModule).find((value) =>
        value?.refreshProviders?.label === 'environment-data:server:refresh-providers' &&
        typeof value.refreshProviders.run === 'function'
      );
      // Export names are minified. Find the registry-backed command runner by its wrapper.
      const runners = Object.values(commandsModule).filter((value) => {
        if (typeof value !== 'function' || value.length !== 3) return false;
        const source = Function.prototype.toString.call(value);
        return /\.run\([^)]*\)/.test(source) && /label:[^}]{0,60}\.label/.test(source);
      });
      if (!server || runners.length !== 1) throw new Error('Native quota command unavailable');
      const [runCommand] = runners;
      const results = await Promise.allSettled([...environmentIds].map(async (environmentId) =>
        runCommand(registry, server.refreshProviders, { environmentId, input: {} }, { reportFailure: false })
      ));
      const accepted = results.filter((result) => result.status === 'fulfilled' && result.value?._tag === 'Success').length;
      state.quotaRefresh = accepted === results.length ? 'requested' : accepted > 0 ? 'partial' : 'failed';
    } catch {
      state.quotaRefresh = 'failed';
    }
    quotaPopover.refreshIfOpen();
    state.lastFallbackFetchAt = 0;
    void refreshAllData();
  }

  function quotaRefreshMessage(tr) {
    return {
      pending: tr.refreshing,
      requested: tr.refreshRequested,
      partial: tr.refreshPartial,
      failed: tr.refreshFailed
    }[state.quotaRefresh] || '';
  }

  function renderModelQuotaCards(account, tr) {
    const now = Date.now();
    const locale = isZh() ? 'zh-CN' : 'en-GB';
    const warning = config.quota?.warnThresholdPct ?? 25;
    const critical = config.quota?.critThresholdPct ?? 10;
    const currentModelPool =
      state.activeDriver === 'antigravity' &&
      (state.activeProviderInstanceId === account.instanceId || (!state.activeProviderInstanceId && state.primaryAccount?.id === account.id))
        ? Q.modelToAntigravityPool(state.activeModel)
        : null;
    const names = { gemini: 'Gemini', '3p': 'Claude / GPT', claude: 'Claude', gpt: 'GPT', argon: 'Argon' };
    const groups = Q.groupAntigravityQuotaWindows(account.windows);
    const formatTime = (ts, withDate = false) => new Date(ts).toLocaleString(locale, {
      ...(withDate ? { month: '2-digit', day: '2-digit' } : {}),
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    });
    const updatedAt = Q.parseResetMs(account.updatedAt);
    const updated = updatedAt
      ? tr.quotaUpdated(Q.formatQuotaUpdateAge(updatedAt, now, locale))
      : '';
    const cards = groups.map(({ pool, windows }) => {
      const current = pool === currentModelPool ||
        (pool === '3p' && (currentModelPool === 'claude' || currentModelPool === 'gpt'));
      const name = names[pool] || tr.otherModels;
      const rows = windows.map((window) => {
        const pct = window.remainingPctExact.toFixed(1);
        const level = Q.levelOfRemaining(window.remainingPctExact, warning, critical);
        const label = window.span === 'weekly' ? tr.weekly : window.span === '5h' ? tr.fiveHour : window.label;
        const reset = window.resetMs
          ? `${Q.formatResetCountdown(window.resetMs, now, isZh())}${tr.resetSuffix} (${formatTime(window.resetMs, window.span !== '5h')})`
          : '';
        return `<div class="t3lui-model-window">
          <div class="t3lui-model-window-head">
            <span class="t3lui-qb-label">${esc(label)}</span>
            <span class="t3lui-qb-pct" data-level="${level}">${esc(tr.quotaRemaining(pct))}</span>
          </div>
          <div class="t3lui-qb-track" role="progressbar" aria-label="${esc(`${name} ${label}`)}" aria-valuenow="${pct}">
            <div class="t3lui-qb-fill" data-level="${level}" style="width:${pct}%"></div>
          </div>
          ${reset ? `<div class="t3lui-model-reset">${esc(reset)}</div>` : ''}
        </div>`;
      }).join('');
      return `<section class="t3lui-pop-acc t3lui-model-card">
        <div class="t3lui-model-card-head">
          <span class="t3lui-pop-acc-name">${esc(name)}</span>
          ${current ? `<span class="t3lui-pop-tag">${esc(tr.activeTag)}</span>` : ''}
        </div>
        ${rows}
      </section>`;
    }).join('');

    return `
      <div class="t3lui-model-cards">
        ${cards || `<div class="t3lui-model-reset">${esc(account.unavailableMessage || tr.noQuota)}</div>`}
      </div>
      ${updated ? `<div class="t3lui-model-updated" title="${esc(formatTime(updatedAt, true))}">${esc(updated)}</div>` : ''}`;
  }

  function renderQuotaPopover(popEl) {
    const tr = t();
    const warn = config.quota?.warnThresholdPct ?? 25;
    const crit = config.quota?.critThresholdPct ?? 10;
    const accounts = state.accounts.filter((a) => Array.isArray(a.windows) && a.windows.length > 0);
    const primaryId = state.primaryAccount?.id || '';
    const isPinnedMode = !config.quota?.autoFollowProvider && Boolean(config.quota?.pinnedProviderId);
    const profile = config.quota?.antigravityProfile;
    const previousScrollTop = popEl.querySelector('.t3lui-pop-accounts')?.scrollTop ?? 0;

    const accountsHtml =
      accounts.length === 0
        ? `<div style="color:var(--t3lui-fg-muted);padding:8px 0">${esc(tr.noQuota)}</div>`
        : accounts
            .map((acc) => {
              const isActive = acc.id === primaryId;
              const isPinned = !config.quota?.autoFollowProvider && config.quota?.pinnedProviderId === acc.id;
              const isModelAccount = acc.driver === 'antigravity';
              const localProfile = isModelAccount
                ? (acc.localProfile ||
                  (acc.instanceId === profile?.instanceId && acc.credentialFingerprint === profile.fingerprint
                    ? profile
                    : null))
                : null;
              const winHtml =
                isModelAccount ? renderModelQuotaCards(acc, tr)
                : acc.windows.length === 0
                  ? `<div style="font-size:11px;color:var(--t3lui-fg-muted)">${esc(acc.unavailableMessage || '--')}</div>`
                  : Q.orderQuotaWindows(acc.windows)
                      .map((w) => {
                        const lvl = Q.levelOfRemaining(w.remainingPct, warn, crit);
                        const resetStr = w.resetMs
                          ? `${Q.formatResetCountdown(w.resetMs, Date.now(), isZh())}${tr.resetSuffix}`
                          : '';
                        const winLabel =
                          w.span === 'weekly' && w.pool === 'default'
                            ? tr.weekly
                            : w.span === '5h' && w.pool === 'default'
                              ? tr.fiveHour
                              : w.label || w.id;
                        return `<div class="t3lui-pop-win">
                          <span class="t3lui-qb-label" title="${esc(winLabel)}">${esc(winLabel)}</span>
                          <div class="t3lui-qb-track"><div class="t3lui-qb-fill" data-level="${lvl}" style="width:${w.remainingPct}%"></div></div>
                          <span class="t3lui-qb-pct" data-level="${lvl}">${w.remainingPct}%</span>
                          ${resetStr ? `<span class="t3lui-pop-win-meta">${esc(resetStr)}</span>` : ''}
                        </div>`;
                      })
                      .join('');

              return `<div class="t3lui-pop-acc ${isActive ? 'is-active' : ''}">
                <div class="t3lui-pop-acc-head">
                  <span class="t3lui-pop-acc-identity">
                    <span class="t3lui-pop-acc-name">
                      ${esc(acc.displayName)}
                      ${isActive ? `<span class="t3lui-pop-tag">${esc(tr.activeTag)}</span>` : ''}
                    </span>
                    ${localProfile?.plan ? `<span class="t3lui-model-plan">${esc(localProfile.plan)}</span>` : ''}
                    ${localProfile?.maskedEmail ? `<span class="t3lui-model-email">${esc(localProfile.maskedEmail)}</span>` : ''}
                  </span>
                  <button class="t3lui-pop-pin-btn ${isPinned ? 'is-pinned' : ''}" data-t3lui-pin="${esc(acc.id)}">
                    ${esc(isPinned ? tr.pinned : tr.pin)}
                  </button>
                </div>
                <div class="t3lui-pop-win-list">${winHtml}</div>
              </div>`;
            })
            .join('');

    const style = config.quota?.style || 'bar';
    const show5h = Boolean(config.quota?.show5hReset);
    const refreshing = state.quotaRefresh === 'pending';
    const refreshMessage = refreshing ? '' : quotaRefreshMessage(tr);

    popEl.innerHTML = `
      <div class="t3lui-pop-head">
        <span class="t3lui-pop-title">${esc(tr.quotaTitle)}</span>
        <span class="t3lui-pop-sub">${accounts.length} ${isZh() ? '个订阅源' : 'sources'}</span>
      </div>
      <div class="t3lui-pop-accounts">${accountsHtml}</div>
      <div class="t3lui-pop-controls">
        <div class="t3lui-pop-ctrl-row">
          <span>${esc(tr.styleLabel)}</span>
          <div class="t3lui-seg">
            <button data-t3lui-style="bar" class="${style === 'bar' ? 'is-active' : ''}">${esc(tr.styleBar)}</button>
            <button data-t3lui-style="ring" class="${style === 'ring' ? 'is-active' : ''}">${esc(tr.styleRing)}</button>
            <button data-t3lui-style="compact" class="${style === 'compact' ? 'is-active' : ''}">${esc(tr.styleCompact)}</button>
          </div>
        </div>
        <div class="t3lui-pop-ctrl-row">
          <span>${esc(tr.followLabel)}</span>
          <div class="t3lui-seg">
            <button data-t3lui-follow="auto" class="${!isPinnedMode ? 'is-active' : ''}">${esc(tr.followAuto)}</button>
            <button data-t3lui-follow="lock" class="${isPinnedMode ? 'is-active' : ''}">${esc(tr.followLock)}</button>
          </div>
        </div>
        <div class="t3lui-pop-ctrl-row">
          <span>${esc(tr.show5hLabel)}</span>
          <div class="t3lui-seg">
            <button data-t3lui-reset5h="1" class="${show5h ? 'is-active' : ''}">${esc(tr.on)}</button>
            <button data-t3lui-reset5h="0" class="${!show5h ? 'is-active' : ''}">${esc(tr.off)}</button>
          </div>
        </div>
        <div class="t3lui-action-row">
          <span class="t3lui-refresh-status" role="status">${esc(refreshMessage)}</span>
          <button class="t3lui-btn" data-t3lui-act="refresh" ${refreshing ? 'disabled' : ''}>${esc(refreshing ? tr.refreshing : tr.refresh)}</button>
          <button class="t3lui-btn" data-t3lui-act="usage">${esc(tr.openUsage)}</button>
        </div>
      </div>
    `;

    popEl.querySelector('.t3lui-pop-accounts').scrollTop = previousScrollTop;

    popEl.querySelectorAll('[data-t3lui-style]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void persistConfigPatch({ quota: { style: btn.getAttribute('data-t3lui-style') } });
      });
    });

    popEl.querySelectorAll('[data-t3lui-follow]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-t3lui-follow');
        if (mode === 'auto') {
          void persistConfigPatch({ quota: { autoFollowProvider: true, pinnedProviderId: null } });
        } else {
          void persistConfigPatch({
            quota: { autoFollowProvider: false, pinnedProviderId: state.primaryAccount?.id || null }
          });
        }
      });
    });

    popEl.querySelectorAll('[data-t3lui-pin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-t3lui-pin');
        const currentlyPinned = !config.quota?.autoFollowProvider && config.quota?.pinnedProviderId === id;
        if (currentlyPinned) {
          void persistConfigPatch({ quota: { autoFollowProvider: true, pinnedProviderId: null } });
        } else {
          void persistConfigPatch({ quota: { autoFollowProvider: false, pinnedProviderId: id } });
        }
      });
    });

    popEl.querySelectorAll('[data-t3lui-reset5h]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void persistConfigPatch({ quota: { show5hReset: btn.getAttribute('data-t3lui-reset5h') === '1' } });
      });
    });

  }

  const quotaPopover = createHoverController(QUOTA_POP_ID, renderQuotaPopover, 'top-left');

  quotaPopover.el.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-t3lui-act]');
    if (!button || button.disabled) return;
    switch (button.dataset.t3luiAct) {
      case 'refresh':
        void refreshProviderQuotas();
        break;
      case 'usage':
        quotaPopover.closeNow();
        navigateToUsagePage();
        break;
    }
  });

  function toggleQuotaPopover(anchor) {
    if (!quotaPopover.el.classList.contains('is-open')) {
      const list = quotaPopover.el.querySelector('.t3lui-pop-accounts');
      if (list) list.scrollTop = 0;
    }
    quotaPopover.togglePin(anchor);
  }

  let sidebarResizeObserver = null;

  function ensureSidebarQuotaMount() {
    if (config.enabled === false || config.modules?.quotaBar === false) {
      document.getElementById(SIDEBAR_WRAP_ID)?.remove();
      return null;
    }
    const sidebarInner = document.querySelector('[data-slot="sidebar-inner"]');
    if (!sidebarInner) return null;

    let wrap = document.getElementById(SIDEBAR_WRAP_ID);
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = SIDEBAR_WRAP_ID;
      wrap.setAttribute('data-t3lui-owned', '1');
      const btn = document.createElement('button');
      btn.id = SIDEBAR_BTN_ID;
      btn.type = 'button';
      wrap.appendChild(btn);

      btn.addEventListener('click', () => {
        const act = config.quota?.clickAction || 'popover';
        if (act === 'usage') {
          navigateToUsagePage();
        } else if (act === 'refresh') {
          void refreshProviderQuotas();
        } else {
          toggleQuotaPopover(btn);
        }
      });

      // Insert just before the sidebar footer (if any), else append at bottom of sidebar-inner
      const footer =
        sidebarInner.querySelector('[data-slot="sidebar-footer"]') ||
        sidebarInner.lastElementChild;
      if (footer && footer.parentElement === sidebarInner && footer !== sidebarInner.firstElementChild) {
        sidebarInner.insertBefore(wrap, footer);
      } else {
        sidebarInner.appendChild(wrap);
      }
    } else if (wrap.parentElement !== sidebarInner) {
      const footer = sidebarInner.querySelector('[data-slot="sidebar-footer"]') || sidebarInner.lastElementChild;
      if (footer && footer.parentElement === sidebarInner && footer !== sidebarInner.firstElementChild) {
        sidebarInner.insertBefore(wrap, footer);
      } else {
        sidebarInner.appendChild(wrap);
      }
    }

    if (!sidebarResizeObserver && typeof ResizeObserver === 'function') {
      sidebarResizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const compact = entry.contentRect.width > 0 && entry.contentRect.width < COMPACT_SIDEBAR_PX;
          if (compact !== state.isSidebarCompact) {
            state.isSidebarCompact = compact;
            renderSidebarQuotaCard();
          }
        }
      });
      sidebarResizeObserver.observe(sidebarInner);
      cleanups.push(() => {
        sidebarResizeObserver?.disconnect();
        sidebarResizeObserver = null;
      });
    }

    return wrap;
  }

  function renderSidebarQuotaCard() {
    const wrap = ensureSidebarQuotaMount();
    if (!wrap) return;
    const btn = document.getElementById(SIDEBAR_BTN_ID);
    if (!btn) return;

    const tr = t();
    const acc = state.primaryAccount;
    const warn = config.quota?.warnThresholdPct ?? 25;
    const crit = config.quota?.critThresholdPct ?? 10;
    const style = state.isSidebarCompact ? 'compact-width' : config.quota?.style || 'bar';
    wrap.classList.toggle('is-compact-width', state.isSidebarCompact);

    if (!acc || !acc.windows || acc.windows.length === 0) {
      btn.innerHTML = state.isSidebarCompact
        ? renderDualConcentricRingSvg(null, null, 28)
        : `<div class="t3lui-qb-header"><span class="t3lui-qb-provider"><span class="t3lui-qb-dot" data-level="muted"></span>${esc(acc?.displayName || 'Quota')}</span></div>
           <div class="t3lui-qb-reset" style="margin-top:0">${esc(tr.noQuota)}</div>`;
      return;
    }

    const { weekly, fiveHour, fallback } = Q.extractAccountDisplayBuckets(acc, state.activeModel);
    const rowA = weekly || fallback[0] || null;
    const rowB = fiveHour || fallback[1] || null;
    const pctA = rowA?.remainingPct ?? null;
    const pctB = rowB?.remainingPct ?? null;
    const lvlA = Q.levelOfRemaining(pctA, warn, crit);
    const lvlB = Q.levelOfRemaining(pctB, warn, crit);
    const worstLvl = lvlA === 'crit' || lvlB === 'crit' ? 'crit' : lvlA === 'warn' || lvlB === 'warn' ? 'warn' : 'ok';

    if (style === 'compact-width') {
      btn.innerHTML = renderDualConcentricRingSvg(pctB ?? pctA, pctB !== null && pctA !== null ? pctA : null, 28);
      return;
    }

    if (style === 'compact') {
      const parts = [];
      if (pctA !== null) parts.push(`${isZh() ? '周' : 'W'} ${pctA}%`);
      if (pctB !== null) parts.push(`5h ${pctB}%`);
      btn.innerHTML = `<div class="t3lui-qb-compact-row">
        <div class="t3lui-qb-compact-left">
          ${renderDualConcentricRingSvg(pctB ?? pctA, pctB !== null && pctA !== null ? pctA : null, 24)}
          <span class="t3lui-qb-compact-text">${esc(parts.join(' · ') || '--')}</span>
        </div>
        <span class="t3lui-qb-badge">${esc(acc.displayName)}</span>
      </div>`;
      return;
    }

    if (style === 'ring') {
      const ringItems = [];
      if (rowA) {
        ringItems.push(`<div class="t3lui-qb-ring-item">
          ${renderSingleRingSvg(pctA, 42, 4, lvlA, true)}
          <span class="t3lui-qb-ring-caption">${esc(weekly ? tr.weekly : rowA.label)}</span>
        </div>`);
      }
      if (rowB) {
        ringItems.push(`<div class="t3lui-qb-ring-item">
          ${renderSingleRingSvg(pctB, 42, 4, lvlB, true)}
          <span class="t3lui-qb-ring-caption">${esc(fiveHour ? tr.fiveHour : rowB.label)}</span>
        </div>`);
      }
      btn.innerHTML = `
        <div class="t3lui-qb-header">
          <span class="t3lui-qb-provider"><span class="t3lui-qb-dot" data-level="${worstLvl}"></span>${esc(acc.displayName)}</span>
          ${state.accounts.length > 1 ? `<span class="t3lui-qb-badge">${state.accounts.length}</span>` : ''}
        </div>
        <div class="t3lui-qb-rings">${ringItems.join('')}</div>
      `;
      return;
    }

    // Default 'bar' style (matching Image 1)
    const rowsHtml = [];
    if (rowA) {
      const lbl = weekly ? tr.weekly : rowA.label || 'Limit';
      rowsHtml.push(`<div class="t3lui-qb-row">
        <span class="t3lui-qb-label" title="${esc(lbl)}">${esc(lbl)}</span>
        <div class="t3lui-qb-track"><div class="t3lui-qb-fill" data-level="${lvlA}" style="width:${pctA}%"></div></div>
        <span class="t3lui-qb-pct" data-level="${lvlA}">${pctA}%</span>
      </div>`);
    }
    if (rowB) {
      const lbl = fiveHour ? tr.fiveHour : rowB.label || 'Short';
      rowsHtml.push(`<div class="t3lui-qb-row">
        <span class="t3lui-qb-label" title="${esc(lbl)}">${esc(lbl)}</span>
        <div class="t3lui-qb-track"><div class="t3lui-qb-fill" data-level="${lvlB}" style="width:${pctB}%"></div></div>
        <span class="t3lui-qb-pct" data-level="${lvlB}">${pctB}%</span>
      </div>`);
    }

    const nowMs = Date.now();
    const show5h = Boolean(config.quota?.show5hReset) || (pctB !== null && pctB <= warn);
    const resetParts = [];
    if (rowA?.resetMs) {
      resetParts.push(
        `${weekly ? tr.resetWeeklyPrefix : ''}${Q.formatCompactCountdown(rowA.resetMs, nowMs)}`
      );
    }
    if (show5h && rowB?.resetMs) {
      resetParts.push(`${fiveHour ? tr.reset5hPrefix : ''}${Q.formatCompactCountdown(rowB.resetMs, nowMs)}`);
    }
    const resetLine = resetParts.length ? `${resetParts.join(' | ')}${tr.resetSuffix}` : '';

    btn.innerHTML = `
      <div class="t3lui-qb-header">
        <span class="t3lui-qb-provider"><span class="t3lui-qb-dot" data-level="${worstLvl}"></span>${esc(acc.displayName)}</span>
        ${state.accounts.length > 1 ? `<span class="t3lui-qb-badge">${state.accounts.length}</span>` : ''}
      </div>
      <div class="t3lui-qb-rows">${rowsHtml.join('')}</div>
      ${resetLine ? `<div class="t3lui-qb-reset" title="${esc(resetLine)}">${esc(resetLine)}</div>` : ''}
    `;
  }

  function renderHeaderPoolPill() {
    const existing = document.getElementById(HEADER_PILL_ID);
    if (config.enabled === false || config.modules?.headerPoolPill === false) {
      existing?.remove();
      return;
    }

    const acc = state.primaryAccount;
    const { independentPool } = Q.extractAccountDisplayBuckets(acc, state.activeModel);
    if (!independentPool) {
      existing?.remove();
      return;
    }

    const header = document.querySelector('[data-chat-header]');
    if (!header) return;

    let pill = existing;
    if (!pill || !header.contains(pill)) {
      pill?.remove();
      pill = document.createElement('button');
      pill.id = HEADER_PILL_ID;
      pill.type = 'button';
      pill.setAttribute('data-t3lui-owned', '1');
      pill.addEventListener('click', () => toggleQuotaPopover(pill));
      header.appendChild(pill);
    }

    const warn = config.quota?.warnThresholdPct ?? 25;
    const crit = config.quota?.critThresholdPct ?? 10;
    const lvl = Q.levelOfRemaining(independentPool.remainingPct, warn, crit);
    pill.innerHTML = `
      <span class="t3lui-qb-dot" data-level="${lvl}"></span>
      <span>${esc(independentPool.poolLabel)}</span>
      <span class="t3lui-pill-pct" data-level="${lvl}">${independentPool.remainingPct}%</span>
    `;
  }

  // ==========================================================================
  // 8. M2: Composer Live Telemetry Pill & Hover Popover (Image 3)
  // ==========================================================================

  function getMergedTelemetry() {
    const m = state.telemetry?.metrics;
    const lr =
      state.streamTracker.lastResult && state.streamTracker.lastResult.threadId === state.threadId
        ? state.streamTracker.lastResult
        : null;
    if (!m && !lr) return null;

    const ct = m?.currentTurn || {};
    const ss = m?.session || {};
    const streamingTps = ct.streamingTps ?? lr?.streamingTps ?? null;
    const e2eTps = ct.e2eTps ?? lr?.e2eTps ?? null;
    const ttftSec = ct.ttftSec ?? lr?.ttftSec ?? null;

    return {
      source: m?.source || 'live-stream',
      turnIndex: ct.turnIndex ?? 1,
      stepCount: ct.stepCount ?? 1,
      elapsedSec: ct.elapsedSec ?? lr?.totalSec ?? null,
      streamingTps,
      streamingEstimated: streamingTps !== null && (ct.streamingTps == null || ct.streamingEstimated),
      e2eTps,
      e2eEstimated: e2eTps !== null && ct.e2eTps == null,
      ttftSec,
      ttftEstimated: ttftSec !== null && (ct.ttftSec == null || ct.ttftEstimated),
      streamSec: ct.streamSec ?? lr?.streamSec ?? null,
      streamDurationEstimated: ct.streamSec == null ? lr?.streamSec != null : ct.streamingEstimated,
      totalSec: ct.totalSec ?? lr?.totalSec ?? null,
      netDeltaTok: ct.netDeltaTok ?? null,
      cacheRatePct: ct.cacheRatePct ?? null,
      thinkPct: ct.thinkPct ?? null,
      respPct: ct.respPct ?? null,
      thinkUnreported: Boolean(ct.thinkUnreported),
      turnCount: ss.turnCount ?? 1,
      callCount: ss.callCount ?? 1,
      ctxUsedTok: ss.ctxUsedTok ?? 0,
      ctxMaxTok: ss.ctxMaxTok ?? 0,
      ctxPct: ss.ctxPct ?? 0,
      avgCacheRatePct: ss.avgCacheRatePct ?? null
    };
  }

  function renderTelemetryPopover(popEl) {
    const tr = t();
    const tm = getMergedTelemetry();
    if (!tm) {
      popEl.innerHTML = `<div style="color:var(--t3lui-fg-muted)">${isZh() ? '当前对话暂无统计数据' : 'No telemetry data for this thread yet'}</div>`;
      return;
    }

    const ctxLvl = tm.ctxPct >= 85 ? 'crit' : tm.ctxPct >= 65 ? 'warn' : 'ok';
    const ratioHtml =
      tm.thinkPct !== null && tm.respPct !== null
        ? `<div class="t3lui-ratio-wrap">
             <span class="t3lui-ratio-think">${esc(tr.thinking)} ${tm.thinkPct}%</span>
             <div class="t3lui-ratio-bar">
               <div class="t3lui-ratio-seg-think" style="width:${tm.thinkPct}%"></div>
               <div class="t3lui-ratio-seg-resp" style="width:${tm.respPct}%"></div>
             </div>
             <span class="t3lui-ratio-resp">${esc(tr.response)} ${tm.respPct}%</span>
           </div>`
        : `<span style="color:var(--t3lui-fg-muted);font-weight:400">${esc(tr.unreported)}</span>`;

    popEl.innerHTML = `
      <div class="t3lui-pop-head">
        <span class="t3lui-pop-title">${esc(tr.currentTurn)}</span>
        <span class="t3lui-pop-sub">${esc(tr.turnMeta(tm.turnIndex, tm.stepCount, tm.elapsedSec !== null ? fmtSec(tm.elapsedSec, 0) : null))}</span>
      </div>
      <div class="t3lui-tm-grid">
        <div class="t3lui-tm-row">
          <span class="t3lui-tm-k">${esc(tr.speed)}</span>
          <span class="t3lui-tm-v">
            <span${tm.streamingEstimated ? ` title="${esc(tr.streamEstimateHint)}"` : ''}>${esc(tr.streaming)} ${esc(fmtTps(tm.streamingTps))}</span>
            <span class="t3lui-tm-sep">|</span>
            <span>${esc(tr.e2e)} ${tm.e2eEstimated ? '≈' : ''}${esc(fmtTps(tm.e2eTps))}</span>
          </span>
        </div>
        <div class="t3lui-tm-row">
          <span class="t3lui-tm-k">${esc(tr.latency)}</span>
          <span class="t3lui-tm-v">
            <span${tm.ttftEstimated ? ` title="${esc(tr.ttftEstimateHint)}"` : ''}>TTFT ${esc(fmtSec(tm.ttftSec))}</span>
            <span class="t3lui-tm-sep">|</span>
            <span${tm.streamDurationEstimated ? ` title="${esc(tr.streamEstimateHint)}"` : ''}>${esc(tr.streamDur)} ${esc(fmtSec(tm.streamSec))}</span>
            <span class="t3lui-tm-sep">|</span>
            <span>${esc(tr.totalDur)} ${esc(fmtSec(tm.totalSec))}</span>
          </span>
        </div>
        <div class="t3lui-tm-row">
          <span class="t3lui-tm-k">${esc(tr.netDelta)}</span>
          <span class="t3lui-tm-v">
            <span>${tm.netDeltaTok !== null ? `+${fmtTok(tm.netDeltaTok)}` : '--'}</span>
            ${
              tm.cacheRatePct !== null
                ? `<span class="t3lui-cache-chip">${esc(tr.cacheRate)} ${tm.cacheRatePct.toFixed(1)}%</span>`
                : ''
            }
          </span>
        </div>
        <div class="t3lui-tm-row">
          <span class="t3lui-tm-k">${esc(tr.outRatio)}</span>
          <span class="t3lui-tm-v">${ratioHtml}</span>
        </div>
      </div>
      <div class="t3lui-tm-divider"></div>
      <div class="t3lui-tm-row">
        <span class="t3lui-pop-title" style="font-size:12px">${esc(tr.sessionTotal)}</span>
        <span class="t3lui-pop-sub">${esc(tr.sessionMeta(tm.turnCount, tm.callCount))}</span>
      </div>
      <div class="t3lui-tm-ctx-row">
        <div class="t3lui-tm-ctx-left">
          <div class="t3lui-tm-ctx-bar"><div class="t3lui-tm-ctx-fill" data-level="${ctxLvl}" style="width:${Math.max(2, Math.round(tm.ctxPct))}%"></div></div>
          <span class="t3lui-tm-ctx-text">${fmtTok(tm.ctxUsedTok)}/${fmtCtxMax(tm.ctxMaxTok)} (${Math.round(tm.ctxPct)}%)</span>
        </div>
        ${
          tm.avgCacheRatePct !== null
            ? `<span class="t3lui-tm-avg-cache">${esc(tr.avgCache)} <strong>${tm.avgCacheRatePct.toFixed(1)}%</strong></span>`
            : ''
        }
      </div>
    `;
  }

  const telemetryPopover = createHoverController(TELEMETRY_POP_ID, renderTelemetryPopover, 'top-center');

  function findComposerTelemetryAnchor() {
    const form =
      document.querySelector('[data-chat-composer-form="true"]') ||
      document.querySelector('[data-slot="composer-host"]');
    if (!form) return null;

    const footer = form.querySelector('[data-chat-composer-footer="true"]');
    if (footer) {
      const picker = footer.querySelector('[data-chat-provider-model-picker="true"]');
      if (picker?.getClientRects().length) {
        return { parent: picker.parentElement, before: picker.nextElementSibling };
      }
      return { parent: footer, before: footer.querySelector(':scope > [data-chat-composer-actions="right"]') };
    }

    // Locate the bottom toolbar row inside composer (contains buttons like model selector)
    const buttons = Array.from(form.querySelectorAll('button')).filter(
      (b) => !b.closest('[data-t3lui-owned="1"]')
    );
    if (buttons.length === 0) return null;

    // Pick the button nearest the bottom-left (typical model/action strip)
    let bestBtn = null;
    let maxBottom = -1;
    for (const b of buttons) {
      const r = b.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.bottom >= maxBottom - 6) {
        if (r.bottom > maxBottom + 6 || !bestBtn || r.left < bestBtn.getBoundingClientRect().left) {
          maxBottom = r.bottom;
          bestBtn = b;
        }
      }
    }
    return bestBtn?.parentElement ? { parent: bestBtn.parentElement, before: null } : null;
  }

  function renderTelemetryPill() {
    if (config.enabled === false || config.modules?.telemetryPill === false) {
      document.getElementById(TELEMETRY_WRAP_ID)?.remove();
      return;
    }

    const tm = getMergedTelemetry();
    if (!tm && !config.telemetry?.showInDraft) {
      document.getElementById(TELEMETRY_WRAP_ID)?.remove();
      return;
    }

    const anchor = findComposerTelemetryAnchor();
    let wrap = document.getElementById(TELEMETRY_WRAP_ID);
    if (!anchor) {
      wrap?.remove();
      return;
    }

    let pill = document.getElementById(TELEMETRY_PILL_ID);
    if (!wrap || !pill) {
      wrap?.remove();
      wrap = document.createElement('div');
      wrap.id = TELEMETRY_WRAP_ID;
      wrap.setAttribute('data-t3lui-owned', '1');
      pill = document.createElement('button');
      pill.id = TELEMETRY_PILL_ID;
      pill.type = 'button';
      pill.setAttribute('aria-label', t().telemetryLabel);
      wrap.appendChild(pill);

      pill.addEventListener('mouseenter', () => telemetryPopover.open(pill));
      pill.addEventListener('mouseleave', () => telemetryPopover.scheduleClose());
      pill.addEventListener('click', () => telemetryPopover.togglePin(pill));
    }
    if (anchor.before !== wrap && (wrap.parentElement !== anchor.parent || wrap.nextElementSibling !== anchor.before)) {
      anchor.parent.insertBefore(wrap, anchor.before);
    }

    if (!tm) {
      pill.innerHTML = `<span>-- tok/s</span>`;
      return;
    }

    const ctxLvl = tm.ctxPct >= 85 ? 'crit' : tm.ctxPct >= 65 ? 'warn' : 'ok';
    const ringSvg =
      config.telemetry?.showContextRing !== false
        ? renderSingleRingSvg(Math.round(tm.ctxPct), 15, 2.2, ctxLvl, false)
        : '';

    const speedNum = tm.streamingTps ?? tm.e2eTps;
    const parts = [];
    if (speedNum !== null) parts.push(fmtTps(speedNum, speedNum < 10 ? 1 : 0));
    if (tm.ttftSec !== null) parts.push(`TTFT ${fmtSec(tm.ttftSec, 1)}`);
    if (parts.length === 0 && tm.ctxUsedTok > 0) {
      parts.push(`${fmtTok(tm.ctxUsedTok)}/${fmtCtxMax(tm.ctxMaxTok)}`);
    }

    pill.innerHTML = `${ringSvg}<span>${esc(parts.join(' · ') || 'Stats')}</span>`;
  }

  // ==========================================================================
  // 9. Main Data & Render Loop
  // ==========================================================================

  function renderAll() {
    ensureStyle();
    renderSidebarQuotaCard();
    renderHeaderPoolPill();
    renderTelemetryPill();
    quotaPopover.refreshIfOpen();
    telemetryPopover.refreshIfOpen();
  }

  async function refreshAllData() {
    const threadId = extractActiveThreadIdFromUrl();
    if (threadId !== state.threadId) {
      state.threadId = threadId;
      state.telemetry = null;
      state.activeProviderInstanceId = null;
      state.activeDriver = null;
      state.activeModel = detectComposerModelHint();
      state.streamTracker.active = false;
      state.streamTracker.lastResult = null;
      renderTelemetryPill();
    }
    const hasMountedRegistry = Boolean(findAtomRegistry());
    const nativeAccounts = readQuotasFromRegistry();

    if (threadId) {
      try {
        const res = await daemonFetch(`/api/metrics?threadId=${encodeURIComponent(threadId)}`);
        if (threadId !== extractActiveThreadIdFromUrl()) return;
        if (res?.ok) {
          state.telemetry = res;
          state.activeProviderInstanceId = res.context?.providerInstanceId || null;
          state.activeDriver = res.context?.driver || null;
          state.activeModel = res.context?.model || res.metrics?.model || detectComposerModelHint();
        }
      } catch {
        // tolerate transient daemon restart
      }
    } else {
      state.telemetry = null;
      state.activeProviderInstanceId = null;
      state.activeDriver = null;
      state.activeModel = detectComposerModelHint();
    }

    const hasNativeAntigravity = nativeAccounts.some((a) => a.driver === 'antigravity' && a.windows.length > 0);
    if (hasMountedRegistry && !hasNativeAntigravity && Date.now() - state.lastFallbackFetchAt >= 15000) {
      state.lastFallbackFetchAt = Date.now();
      try {
        const fb = await daemonFetch('/api/quota-fallback');
        if (fb?.ok && Array.isArray(fb.accounts)) {
          state.fallbackAccounts = fb.accounts;
        }
      } catch {
        // keep last known fallback accounts
      }
    }

    const mergedAccounts = [...nativeAccounts];
    for (const fbAcc of state.fallbackAccounts || []) {
      const exists = mergedAccounts.some(
        (a) => (a.driver === fbAcc.driver || a.id === fbAcc.id) && a.windows.length > 0
      );
      if (!exists && Array.isArray(fbAcc.windows) && fbAcc.windows.length > 0) {
        mergedAccounts.push(fbAcc);
      }
    }
    state.accounts = mergedAccounts;

    state.primaryAccount = Q.selectPrimaryAccount(state.accounts, {
      autoFollowProvider: config.quota?.autoFollowProvider !== false,
      pinnedProviderId: config.quota?.pinnedProviderId || null,
      activeProviderInstanceId: state.activeProviderInstanceId,
      activeDriver: state.activeDriver
    });

    renderAll();
  }

  // Fast 500ms tick for stream observer & route changes; slower poll for SQLite telemetry
  let lastUrl = window.location.href;
  const fastTimer = setInterval(() => {
    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
      void refreshAllData();
    } else {
      tickStreamObserver();
      // Re-mount cleanly if SPA re-rendered sidebar or composer
      if (config.enabled !== false) {
        if (config.modules?.quotaBar !== false && !document.getElementById(SIDEBAR_WRAP_ID)) {
          renderSidebarQuotaCard();
        }
        if (config.modules?.telemetryPill !== false && !document.getElementById(TELEMETRY_WRAP_ID)) {
          renderTelemetryPill();
        }
      }
    }
  }, 500);

  const pollMs = Math.max(1000, Number(config.telemetry?.pollIntervalMs || 2000));
  const dataTimer = setInterval(() => {
    void refreshAllData();
  }, pollMs);

  cleanups.push(() => {
    clearInterval(fastTimer);
    clearInterval(dataTimer);
    document.getElementById(SIDEBAR_WRAP_ID)?.remove();
    document.getElementById(HEADER_PILL_ID)?.remove();
    document.getElementById(TELEMETRY_WRAP_ID)?.remove();
    document.getElementById(STYLE_ID)?.remove();
  });

  window.__t3LocalUiDebug = () => ({
    version: BOOT.version,
    threadId: state.threadId,
    activeProviderInstanceId: state.activeProviderInstanceId,
    activeDriver: state.activeDriver,
    activeModel: state.activeModel,
    quotaAccountCount: state.accounts.length,
    primaryAccount: state.primaryAccount?.displayName || null,
    hasTelemetry: Boolean(getMergedTelemetry())
  });

  window.__t3LocalUiTeardown = () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      try {
        fn();
      } catch {
        // ignore teardown errors
      }
    }
    delete window.__t3LocalUiVersion;
    delete window.__t3LocalUiDebug;
    delete window.__t3LocalUiTeardown;
  };

  ensureStyle();
  void refreshAllData();
})();
