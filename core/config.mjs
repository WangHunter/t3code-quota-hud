import fs from 'node:fs';
import path from 'node:path';
import { getPluginConfigPath, getPluginUserDir } from './paths.mjs';

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  language: 'zh-CN',
  modules: {
    quotaBar: true,
    headerPoolPill: true,
    telemetryPill: true,
    shortcutAutoHeal: true,
    cdpAutoRelaunch: true
  },
  quota: {
    style: 'bar', // 'bar' | 'ring' | 'compact'
    clickAction: 'popover', // 'popover' | 'refresh' | 'usage'
    show5hReset: false,
    autoFollowProvider: true,
    pinnedProviderId: null,
    antigravityProfile: null,
    warnThresholdPct: 25,
    critThresholdPct: 10
  },
  telemetry: {
    pollIntervalMs: 2000,
    showContextRing: true,
    showInDraft: false
  }
});

export function normalizeQuotaStyle(val) {
  const s = String(val || '').trim().toLowerCase();
  if (s === 'ring' || s === '圆环') return 'ring';
  if (s === 'compact' || s === '极简') return 'compact';
  return 'bar';
}

export function normalizeClickAction(val) {
  const s = String(val || '').trim().toLowerCase();
  if (s === 'refresh' || s === '刷新') return 'refresh';
  if (s === 'usage' || s === 'settings' || s === '用量') return 'usage';
  return 'popover';
}

export function normalizeLanguage(val) {
  const s = String(val || '').trim().toLowerCase();
  if (s === 'en' || s.startsWith('en-')) return 'en';
  return 'zh-CN';
}

function normalizeAntigravityProfile(profile) {
  const instanceId = typeof profile?.instanceId === 'string' ? profile.instanceId.trim() : '';
  const fingerprint = typeof profile?.fingerprint === 'string' ? profile.fingerprint.trim() : '';
  const plan = typeof profile?.plan === 'string' ? profile.plan.trim().slice(0, 18) : '';
  const address = typeof profile?.maskedEmail === 'string' ? profile.maskedEmail.trim() : '';
  const maskedEmail = /^[\w.+-]{1,2}\*{3}@[\w.-]+\.[a-z]{2,}$/i.test(address) ? address : '';
  return instanceId && fingerprint && (plan || maskedEmail) ? { instanceId, fingerprint, plan, maskedEmail } : null;
}

export function mergeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const modules = src.modules && typeof src.modules === 'object' ? src.modules : {};
  const quota = src.quota && typeof src.quota === 'object' ? src.quota : {};
  const telemetry = src.telemetry && typeof src.telemetry === 'object' ? src.telemetry : {};

  const pollMs = Number(telemetry.pollIntervalMs);
  const warnPct = Number(quota.warnThresholdPct);
  const critPct = Number(quota.critThresholdPct);

  return {
    enabled: src.enabled !== false,
    language: normalizeLanguage(src.language ?? DEFAULT_CONFIG.language),
    modules: {
      quotaBar: modules.quotaBar !== false,
      headerPoolPill: modules.headerPoolPill !== false,
      telemetryPill: modules.telemetryPill !== false,
      shortcutAutoHeal: modules.shortcutAutoHeal !== false,
      cdpAutoRelaunch: modules.cdpAutoRelaunch !== false
    },
    quota: {
      style: normalizeQuotaStyle(quota.style ?? DEFAULT_CONFIG.quota.style),
      clickAction: normalizeClickAction(quota.clickAction ?? DEFAULT_CONFIG.quota.clickAction),
      show5hReset: Boolean(quota.show5hReset ?? DEFAULT_CONFIG.quota.show5hReset),
      autoFollowProvider: quota.autoFollowProvider !== false,
      pinnedProviderId:
        typeof quota.pinnedProviderId === 'string' && quota.pinnedProviderId.trim()
          ? quota.pinnedProviderId.trim()
          : null,
      antigravityProfile: normalizeAntigravityProfile(quota.antigravityProfile),
      warnThresholdPct: Number.isFinite(warnPct) ? Math.max(5, Math.min(80, warnPct)) : 25,
      critThresholdPct: Number.isFinite(critPct) ? Math.max(1, Math.min(50, critPct)) : 10
    },
    telemetry: {
      pollIntervalMs: Number.isFinite(pollMs) ? Math.max(800, Math.min(15000, pollMs)) : 2000,
      showContextRing: telemetry.showContextRing !== false,
      showInDraft: Boolean(telemetry.showInDraft ?? false)
    }
  };
}

export function loadConfig(customPath) {
  const cfgPath = customPath || getPluginConfigPath();
  try {
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      return mergeConfig(parsed);
    }
  } catch {
    // fallback to defaults
  }
  return mergeConfig(DEFAULT_CONFIG);
}

export function saveConfig(patch, customPath) {
  const targetPath = customPath || path.join(getPluginUserDir(), 'config.json');
  const current = loadConfig(targetPath);
  const next = mergeConfig({
    ...current,
    ...(patch && typeof patch === 'object' ? patch : {}),
    modules: {
      ...current.modules,
      ...(patch?.modules && typeof patch.modules === 'object' ? patch.modules : {})
    },
    quota: {
      ...current.quota,
      ...(patch?.quota && typeof patch.quota === 'object' ? patch.quota : {})
    },
    telemetry: {
      ...current.telemetry,
      ...(patch?.telemetry && typeof patch.telemetry === 'object' ? patch.telemetry : {})
    }
  });
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, targetPath);
  return next;
}
