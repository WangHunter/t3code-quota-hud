import fs from 'node:fs';
import { Decompress } from './vendor/fzstd/index.mjs';

// https://x.com/thsottiaux/status/2107368734981517634
const FREE_REVIEW_ANNOUNCED_AT = Date.parse('2026-10-06T07:13:54.094Z');
const ARCHIVE_MAGIC = 0xfd2fb528;
const MAX_ROLLOUT_BYTES = 32 * 1024 * 1024;
// The scan cache can timestamp a usage snapshot just before its JSONL entry.
const USAGE_TIMESTAMP_TOLERANCE_MS = 50;

function readRollout(filePath) {
  if (fs.statSync(filePath).size > MAX_ROLLOUT_BYTES) return '';
  const bytes = fs.readFileSync(filePath);
  if (bytes.length < 4 || bytes.readUInt32LE(0) !== ARCHIVE_MAGIC) return bytes.toString('utf8');

  // Older supported Node versions have no zstd support. fzstd 0.1.1 is bundled under its MIT license.
  const chunks = [];
  let size = 0;
  const decoder = new Decompress((chunk) => {
    size += chunk.length;
    if (size > MAX_ROLLOUT_BYTES) throw new Error('Codex rollout exceeds the size limit');
    chunks.push(chunk);
  });
  decoder.push(bytes, true);
  return Buffer.concat(chunks, size).toString('utf8');
}

export function readCodexReviewBilling(filePath) {
  const evidence = [];
  let chatgptAccount = false;
  let reviewModel = false;
  try {
    for (const line of readRollout(filePath).split('\n')) {
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      const p = event?.payload;
      if (!p) continue;
      if (event.type === 'session_meta') {
        chatgptAccount = p.model_provider === 'openai' && Boolean(p.creator_account_id);
        reviewModel = false;
      } else if (event.type === 'turn_context') {
        reviewModel = p.model === 'codex-auto-review';
      }
      if (!reviewModel || event.type !== 'event_msg' || p.type !== 'token_count') continue;
      const usage = p.info?.last_token_usage;
      const ts = Date.parse(event.timestamp);
      if (!usage || !Number.isFinite(ts)) continue;

      const rateLimits = p.rate_limits;
      const plan = rateLimits?.plan_type;
      const free = ts >= FREE_REVIEW_ANNOUNCED_AT && chatgptAccount &&
        rateLimits?.limit_id === 'codex' && Number.isFinite(rateLimits.primary?.used_percent) &&
        (plan === 'plus' || plan === 'pro');
      const cached = usage.cached_input_tokens ?? 0;
      evidence.push([
        ts, Math.max(0, usage.input_tokens - cached), cached, usage.cache_write_input_tokens ?? 0,
        usage.output_tokens, usage.reasoning_output_tokens ?? 0, free
      ]);
    }
  } catch {
    return null;
  }
  return evidence;
}

export function isFreeCodexReview(fileEvidence, ts, tokens, reasoningTokens) {
  if (ts < FREE_REVIEW_ANNOUNCED_AT || tokens.calls !== 1 || !fileEvidence) return false;
  const matches = fileEvidence.filter(([time, input, cached, cacheWrite, output, reasoning]) =>
    Math.abs(time - ts) <= USAGE_TIMESTAMP_TOLERANCE_MS &&
    input === tokens.inTok && cached === tokens.crTok && cacheWrite === tokens.cwTok &&
    output === tokens.outTok && reasoning === reasoningTokens
  );
  return matches.length > 0 && matches.every((row) => row[6] === true);
}
