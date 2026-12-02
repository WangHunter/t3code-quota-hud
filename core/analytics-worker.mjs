import { parentPort } from 'node:worker_threads';
import { getTokenAnalyticsSnapshot } from './analytics.mjs';

// 在独立线程中执行同步的聚合计算，避免阻塞 daemon 主线程。
parentPort.on('message', (msg) => {
  const { id, force } = msg || {};
  try {
    const payload = getTokenAnalyticsSnapshot({ force: Boolean(force) });
    parentPort.postMessage({ id, ok: true, payload });
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
});
