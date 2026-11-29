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
  const A = typeof __T3LUI_ANALYTICS_LOGIC__ !== 'undefined' ? __T3LUI_ANALYTICS_LOGIC__ : null;
  let config = JSON.parse(JSON.stringify(BOOT.config || {}));

  const STYLE_ID = 't3lui-style';
  const SIDEBAR_WRAP_ID = 't3lui-sidebar-quota';
  const SIDEBAR_BTN_ID = 't3lui-sidebar-quota-btn';
  const HEADER_PILL_ID = 't3lui-header-pool-pill';
  const QUOTA_POP_ID = 't3lui-quota-popover';
  const TELEMETRY_WRAP_ID = 't3lui-telemetry-wrap';
  const TELEMETRY_PILL_ID = 't3lui-telemetry-pill';
  const TELEMETRY_POP_ID = 't3lui-telemetry-popover';
  const TA_NAV_SECTION_ID = 't3lui-token-nav-section';
  const TA_NAV_BTN_ID = 't3lui-token-nav-btn';
  const TA_PANEL_ID = 't3lui-token-analytics-panel';
  const TA_TOOLTIP_ID = 't3lui-ta-tooltip';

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
    analyticsPayload: null,
    analyticsFetchedAt: 0,
    analyticsLoading: false,
    analyticsError: '',
    analyticsActive: false,
    pendingOpenAnalytics: 0,
    pendingRestoreScrollTop: 0,
    taUi: A ? A.createDefaultAnalyticsState(config) : null,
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

  if (window.__t3LocalUiResumeAnalytics && window.__t3LocalUiResumeAnalytics.active) {
    const resume = window.__t3LocalUiResumeAnalytics;
    delete window.__t3LocalUiResumeAnalytics;
    state.analyticsPayload = resume.payload || null;
    state.analyticsFetchedAt = Number(resume.fetchedAt || 0);
    state.pendingOpenAnalytics = Date.now() + 3000;
    state.pendingRestoreScrollTop = Number(resume.scrollTop || 0);
    if (resume.taUi && A) {
      state.taUi = {
        ...A.createDefaultAnalyticsState(config),
        ...resume.taUi,
        currency: config.analytics?.currency || resume.taUi.currency || 'USD',
        usdToCnyRate: Number(config.analytics?.usdToCnyRate || resume.taUi.usdToCnyRate || 7.25) || 7.25,
        _currencyInit: true
      };
    }
  }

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
      openUsage: '原生用量',
      openAnalytics: 'Token 统计',
      localExtGroup: '本地扩展',
      tokenNavTitle: 'Token 统计',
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
      ctxLabel: '上下文',
      ta: {
        title: 'Token 消耗与效率洞察',
        subtitle: '聚合本机 Antigravity · Codex · Claude · Grok/Pi 只读轨迹与 T3 模型定价库',
        syncIdle: '待同步',
        syncing: '聚合中…',
        syncDone: (ms, cached, total) => `${total} 会话 · ${ms}ms${cached ? ' (缓存)' : ''}`,
        metricCost: '费用',
        metricTotal: '总量',
        metricWeighted: '加权',
        metricBillable: '净新',
        metricCalls: '调用',
        range1: '今日',
        range7: '7天',
        range30: '30天',
        range90: '90天',
        range365: '全部',
        providerAll: '全部引擎',
        refreshBtn: '刷新',
        refreshTitle: '点击增量同步；按住 Shift 点击强制全量重算',
        exportJson: '导出 JSON',
        exportCsv: '导出 CSV',
        filtersLbl: '联动筛选：',
        filtersEmpty: '暂无筛选（点击热力图日期、模型、配额池、场景或项目即可全页联动过滤）',
        clearFilters: '清除全部',
        kpiCost: 'API 等效费用',
        kpiTokens: 'Token 总消耗',
        kpiCache: 'Prompt 缓存效率',
        kpiSessions: '会话与调用规模',
        kpiPerf: '推理效率与思考占比',
        kpiForecast: '订阅额度与燃尽预测',
        avgDaily: '日均',
        activeDays: (d) => `${d} 个活跃日`,
        cacheSaved: (v) => `累计节省 ${v}`,
        lowCacheTip: '缓存命中偏低，建议复用前缀上下文',
        unpriced: (n) => `${n} 次缺定价`,
        dailyTitle: '按日与时段活跃记录',
        dailyDesc: '悬停查看详情；点击日期格子或柱条可全页联动筛选',
        modeHeatmap: '贡献网格',
        modeBars: '每日趋势',
        modeHourly: '24h 分布',
        less: '少',
        more: '多',
        dowLabels: ['一', '二', '三', '四', '五', '六', '日'],
        modelTitle: '按模型与配额池统计',
        modelDesc: '点击行即可全页联动筛选该模型或配额池',
        groupModel: '具体模型',
        groupPool: '配额池',
        scenTitle: '按工作场景统计',
        scenDesc: '工具执行 / 子 Agent / 对话回复 / 规划编排 / 记忆压缩',
        scenarios: {
          tools: { label: '工具执行轮次', desc: '触发读写/终端/检索工具的编码推理' },
          subagent: { label: '子 Agent 轨迹', desc: '派生子会话与独立委派任务消耗' },
          chat: { label: '纯对话与回复', desc: '直接问答、解释与总结输出' },
          planning: { label: '规划与编排', desc: 'Plan / Orchestrator 架构规划阶段' },
          memory: { label: '记忆与压缩', desc: '上下文压缩与 MEMORY 读写回合' },
          internal: { label: 'CLI / 内部重试', desc: '内部重试或无步关联记录' }
        },
        explorerTitle: '会话明细与项目汇总',
        explorerDesc: '同名工程路径自动去重合并，支持父会话展开子 Agent',
        modeSessions: '会话明细',
        modeProjects: '项目汇总',
        searchPh: '搜索会话标题、项目、模型或 ID…',
        lowCacheOnly: '仅低缓存预警 (<80%)',
        sorts: {
          metric: '排序：按当前口径',
          cost: '排序：API 等效费用',
          total: '排序：总 Tokens',
          weighted: '排序：加权等效',
          inTok: '排序：净新输入',
          outTok: '排序：输出 Tokens',
          calls: '排序：调用次数',
          lowCache: '排序：低缓存优先',
          recent: '排序：最近活跃'
        },
        colSession: '会话 / 项目',
        colModel: '模型与场景',
        colCalls: '调用',
        colConsume: '费用与 Token 构成',
        colPerf: '速率 / TTFT',
        colCache: '缓存率',
        colRecent: '最近活跃',
        subagentBadge: '子 Agent',
        expandChildren: (n) => `${n} 子轨迹`,
        loadMore: (rem) => `显示更多（剩余 ${rem} 条）`,
        noData: '当前筛选条件下暂无本地统计数据',
        loadingMsg: '正在扫描并聚合本机日志与数据库…',
        forecastNone: '等待订阅配额读数…',
        forecastOk: '节奏稳健',
        forecastWarn: (h) => `约 ${h}h 后触顶`,
        forecastCrit: (h) => `预警：约 ${h}h 耗尽`,
        newIn: '新输入',
        cacheHit: '缓存读',
        cacheWrite: '缓存写',
        thinkLbl: '思考',
        outLbl: '输出',
        callsUnit: '次',
        sessionsUnit: '会话',
        subUnit: '子轨迹',
        projUnit: '项目'
      }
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
      openUsage: 'Native Usage',
      openAnalytics: 'Token Stats',
      localExtGroup: 'Local Extensions',
      tokenNavTitle: 'Token Analytics',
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
      ctxLabel: 'Context',
      ta: {
        title: 'Token Usage & Efficiency Analytics',
        subtitle: 'Read-only aggregation across Antigravity, Codex, Claude, Grok/Pi & T3 model rates',
        syncIdle: 'Not synced',
        syncing: 'Scanning…',
        syncDone: (ms, cached, total) => `${total} sessions · ${ms}ms${cached ? ' (cached)' : ''}`,
        metricCost: 'Cost',
        metricTotal: 'Total',
        metricWeighted: 'Weighted',
        metricBillable: 'Net New',
        metricCalls: 'Calls',
        range1: 'Today',
        range7: '7d',
        range30: '30d',
        range90: '90d',
        range365: 'All',
        providerAll: 'All Providers',
        refreshBtn: 'Refresh',
        refreshTitle: 'Click for incremental sync; Shift+Click to rebuild full index',
        exportJson: 'JSON',
        exportCsv: 'CSV',
        filtersLbl: 'Active filters:',
        filtersEmpty: 'None (click a date cell, model, pool, scenario, or project to cross-filter)',
        clearFilters: 'Clear all',
        kpiCost: 'API-Equivalent Value',
        kpiTokens: 'Total Token Volume',
        kpiCache: 'Prompt Cache Efficiency',
        kpiSessions: 'Sessions & Call Volume',
        kpiPerf: 'Throughput & Reasoning',
        kpiForecast: 'Quotas & Burn Forecast',
        avgDaily: 'Avg/day',
        activeDays: (d) => `${d} active days`,
        cacheSaved: (v) => `Saved ${v}`,
        lowCacheTip: 'Cache hit rate below 80%; check prefix stability',
        unpriced: (n) => `${n} unpriced`,
        dailyTitle: 'Activity Over Time',
        dailyDesc: 'Hover for daily details; click any day cell or bar to cross-filter',
        modeHeatmap: 'Heatmap',
        modeBars: 'Daily Bars',
        modeHourly: '24h Distribution',
        less: 'Less',
        more: 'More',
        dowLabels: ['M', 'T', 'W', 'T', 'F', 'S', 'S'],
        modelTitle: 'By Model & Quota Pool',
        modelDesc: 'Click any row to filter dashboard by model or pool',
        groupModel: 'Models',
        groupPool: 'Pools',
        scenTitle: 'By Work Scenario',
        scenDesc: 'Tools / Subagent / Chat / Planning / Memory & Compaction',
        scenarios: {
          tools: { label: 'Tool Executions', desc: 'Inference steps driving file, terminal & search tools' },
          subagent: { label: 'Subagent Traces', desc: 'Delegated subagent conversations' },
          chat: { label: 'Direct Chat & Reply', desc: 'Conversational Q&A and summaries' },
          planning: { label: 'Planning & Orchestration', desc: 'Plan mode and orchestrator reasoning' },
          memory: { label: 'Memory & Compaction', desc: 'Context compaction & MEMORY updates' },
          internal: { label: 'CLI / Retries & Internal', desc: 'Internal or unlinked turns' }
        },
        explorerTitle: 'Sessions & Projects Explorer',
        explorerDesc: 'Case-merged workspaces with expandable parent/subagent rows',
        modeSessions: 'Sessions',
        modeProjects: 'Projects',
        searchPh: 'Search session title, project, model, or ID…',
        lowCacheOnly: 'Low cache warning (<80%)',
        sorts: {
          metric: 'Sort: Active Metric',
          cost: 'Sort: API Cost',
          total: 'Sort: Total Tokens',
          weighted: 'Sort: Weighted',
          inTok: 'Sort: Uncached Input',
          outTok: 'Sort: Output Tokens',
          calls: 'Sort: Calls',
          lowCache: 'Sort: Lowest Cache First',
          recent: 'Sort: Most Recent'
        },
        colSession: 'Session / Project',
        colModel: 'Model & Scenario',
        colCalls: 'Calls',
        colConsume: 'Cost & Token Split',
        colPerf: 'Speed / TTFT',
        colCache: 'Cache %',
        colRecent: 'Last Active',
        subagentBadge: 'Subagent',
        expandChildren: (n) => `${n} subtraces`,
        loadMore: (rem) => `Load more (${rem} remaining)`,
        noData: 'No local analytics records match current filters',
        loadingMsg: 'Scanning and aggregating local logs & databases…',
        forecastNone: 'Waiting for subscription quota snapshot…',
        forecastOk: 'On track',
        forecastWarn: (h) => `~${h}h to limit`,
        forecastCrit: (h) => `Risk: ~${h}h left`,
        newIn: 'Input',
        cacheHit: 'Cache Hit',
        cacheWrite: 'Cache Write',
        thinkLbl: 'Thinking',
        outLbl: 'Output',
        callsUnit: 'calls',
        sessionsUnit: 'sessions',
        subUnit: 'subtraces',
        projUnit: 'projects'
      }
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

  let resumeCleanupTimer = null;

  async function persistConfigPatch(patch) {
    config = {
      ...config,
      ...patch,
      modules: { ...(config.modules || {}), ...(patch.modules || {}) },
      quota: { ...(config.quota || {}), ...(patch.quota || {}) },
      telemetry: { ...(config.telemetry || {}), ...(patch.telemetry || {}) },
      analytics: { ...(config.analytics || {}), ...(patch.analytics || {}) }
    };
    renderAll();

    if (state.analyticsActive) {
      window.__t3LocalUiResumeAnalytics = {
        active: true,
        taUi: state.taUi ? JSON.parse(JSON.stringify(state.taUi)) : null,
        payload: state.analyticsPayload,
        fetchedAt: state.analyticsFetchedAt,
        scrollTop: document.getElementById(TA_PANEL_ID)?.scrollTop || 0
      };
      if (resumeCleanupTimer) clearTimeout(resumeCleanupTimer);
      resumeCleanupTimer = setTimeout(() => {
        delete window.__t3LocalUiResumeAnalytics;
        resumeCleanupTimer = null;
      }, 4000);
    }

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
      delete window.__t3LocalUiResumeAnalytics;
      if (resumeCleanupTimer) {
        clearTimeout(resumeCleanupTimer);
        resumeCleanupTimer = null;
      }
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
    const trigger = document.querySelector?.(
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

  function openTokenAnalyticsPage() {
    if (!A || config.enabled === false || config.modules?.tokenAnalytics === false) {
      navigateToUsagePage();
      return;
    }
    if (findSettingsNav()) {
      setAnalyticsActive(true);
      return;
    }
    state.pendingOpenAnalytics = Date.now() + 5000;
    const settingsBtn = document.querySelector?.(
      '[data-sidebar="menu-button"][aria-label="设置"], [data-sidebar="menu-button"][aria-label="Settings"], ' +
      'a[href="/settings"], a[href$="#/settings"], a[href="/settings/general"], a[href$="#/settings/general"], ' +
      'button[aria-label="设置"], button[aria-label="Settings"]'
    );
    if (settingsBtn) {
      settingsBtn.click();
      setTimeout(() => syncSettingsAnalyticsMount(), 100);
      setTimeout(() => syncSettingsAnalyticsMount(), 300);
      return;
    }
    if (window.location.hash.startsWith('#/')) {
      window.location.hash = '/settings/general';
      setTimeout(() => syncSettingsAnalyticsMount(), 100);
      setTimeout(() => syncSettingsAnalyticsMount(), 300);
      return;
    }
    try {
      window.history.pushState({}, '', '/settings/general');
      window.dispatchEvent(new PopStateEvent('popstate'));
      setTimeout(() => syncSettingsAnalyticsMount(), 100);
      setTimeout(() => syncSettingsAnalyticsMount(), 300);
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
          <button class="t3lui-btn" data-t3lui-act="analytics">${esc(tr.openAnalytics)}</button>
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
      case 'analytics':
        quotaPopover.closeNow();
        openTokenAnalyticsPage();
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
        if (act === 'analytics') {
          openTokenAnalyticsPage();
        } else if (act === 'usage') {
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
  // 8.5 M3: Standalone Settings "Local Extensions -> Token Analytics" View
  // ==========================================================================

  let cachedTaVm = null;
  let lastTaLang = '';

  function ensureTaTooltip() {
    let tip = document.getElementById(TA_TOOLTIP_ID);
    if (!tip && document.body) {
      tip = document.createElement('div');
      tip.id = TA_TOOLTIP_ID;
      tip.setAttribute('data-t3lui-owned', '1');
      document.body.appendChild(tip);
    }
    return tip;
  }

  function hideTaTooltip() {
    const tip = document.getElementById(TA_TOOLTIP_ID);
    if (tip) tip.classList.remove('is-open');
  }

  function showTaTooltip(anchorEl, html) {
    const tip = ensureTaTooltip();
    if (!tip || !anchorEl) return;
    tip.innerHTML = html;
    tip.classList.add('is-open');
    const r = anchorEl.getBoundingClientRect();
    const tr = tip.getBoundingClientRect();
    let left = r.left + r.width / 2 - (tr.width || 200) / 2;
    let top = r.top - (tr.height || 80) - 8;
    if (top < 10) top = r.bottom + 8;
    left = Math.max(10, Math.min(window.innerWidth - (tr.width || 200) - 10, left));
    top = Math.max(10, Math.min(window.innerHeight - (tr.height || 80) - 10, top));
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  }

  function findSettingsNav() {
    if (typeof document.querySelectorAll !== 'function') return null;
    const sections = document.querySelectorAll('nav [data-settings-section]');
    if (!sections || sections.length === 0) return null;
    return sections[0].closest('nav');
  }

  function findSettingsRightHost(nav) {
    if (!nav?.parentElement) return null;
    const siblings = Array.from(nav.parentElement.children || []);
    const rightPane = siblings.find((el) => el !== nav && !el.contains(nav));
    if (!rightPane) return null;
    const bodyBox = Array.from(rightPane.children || []).find((el) => el.tagName !== 'HEADER');
    return bodyBox || rightPane;
  }

  async function fetchTokenAnalyticsData(force = false) {
    if (!A) return;
    const ttlMs = 60_000;
    if (!force && state.analyticsPayload && Date.now() - state.analyticsFetchedAt < ttlMs) {
      renderAnalyticsDashboard();
      return;
    }
    if (state.analyticsLoading) return;
    state.analyticsLoading = true;
    state.analyticsError = '';
    updateAnalyticsHeaderStatus();
    try {
      const payload = await daemonFetch(`/api/analytics${force ? '?force=1' : ''}`);
      if (payload?.ok) {
        state.analyticsPayload = payload;
        state.analyticsFetchedAt = Date.now();
      } else {
        state.analyticsError = payload?.error || 'Failed to load analytics';
      }
    } catch (err) {
      state.analyticsError = String(err?.message || err);
    } finally {
      state.analyticsLoading = false;
      renderAnalyticsDashboard();
    }
  }

  function setAnalyticsActive(active) {
    state.analyticsActive = Boolean(active);
    const nav = findSettingsNav();
    const navBtn = document.getElementById(TA_NAV_BTN_ID);
    const panel = document.getElementById(TA_PANEL_ID);
    if (nav) nav.classList.toggle('t3lui-ta-nav-active', state.analyticsActive);
    if (navBtn) {
      navBtn.setAttribute('data-active', state.analyticsActive ? 'true' : 'false');
      if (state.analyticsActive) navBtn.setAttribute('aria-current', 'page');
      else navBtn.removeAttribute('aria-current');
    }
    if (panel) {
      panel.hidden = !state.analyticsActive;
    }
    if (!state.analyticsActive) {
      hideTaTooltip();
      return;
    }
    ensureAnalyticsPanelSkeleton();
    void fetchTokenAnalyticsData(false);
  }

  function ensureTaStateSynced() {
    if (!state.taUi && A) {
      state.taUi = A.createDefaultAnalyticsState(config);
    }
    if (state.taUi) {
      state.taUi.usdToCnyRate = Number(config.analytics?.usdToCnyRate || 7.25) || 7.25;
      if (!state.taUi._currencyInit && config.analytics?.currency) {
        state.taUi.currency = config.analytics.currency;
        state.taUi._currencyInit = true;
      }
    }
    return state.taUi;
  }

  function ensureAnalyticsPanelSkeleton() {
    const nav = findSettingsNav();
    const host = findSettingsRightHost(nav);
    if (!host || !A) return null;
    host.classList.add('t3lui-ta-host');

    const langKey = isZh() ? 'zh-CN' : 'en';
    let panel = document.getElementById(TA_PANEL_ID);
    if (panel && panel.parentElement === host && lastTaLang === langKey && panel.dataset.ready === '1') {
      panel.hidden = !state.analyticsActive;
      return panel;
    }

    if (!panel) {
      panel = document.createElement('div');
      panel.id = TA_PANEL_ID;
      panel.setAttribute('data-t3lui-owned', '1');
    }
    if (panel.parentElement !== host) {
      host.appendChild(panel);
    }

    lastTaLang = langKey;
    panel.dataset.ready = '1';
    panel.hidden = !state.analyticsActive;
    const ta = t().ta;
    const ui = ensureTaStateSynced();

    panel.innerHTML = `
      <div class="t3lui-ta-wrap">
        <div class="t3lui-ta-hdr">
          <div>
            <div class="t3lui-ta-title-row">
              <h1 class="t3lui-ta-h1">${esc(ta.title)}</h1>
              <span id="t3lui-ta-header-badge" class="t3lui-ta-pill-meta">${esc(ta.syncIdle)}</span>
            </div>
            <p class="t3lui-ta-sub">${esc(ta.subtitle)}</p>
          </div>
          <div class="t3lui-ta-controls">
            <div class="t3lui-ta-seg" id="t3lui-ta-currency-sw">
              <button type="button" class="t3lui-ta-seg-btn ${ui.currency === 'USD' ? 'is-active' : ''}" data-cur="USD">$ USD</button>
              <button type="button" class="t3lui-ta-seg-btn ${ui.currency === 'CNY' ? 'is-active' : ''}" data-cur="CNY">¥ CNY</button>
            </div>
            <div class="t3lui-ta-seg" id="t3lui-ta-metric-sw">
              <button type="button" class="t3lui-ta-seg-btn ${ui.metric === 'cost' ? 'is-active' : ''}" data-m="cost">${esc(ta.metricCost)}</button>
              <button type="button" class="t3lui-ta-seg-btn ${ui.metric === 'total' ? 'is-active' : ''}" data-m="total">${esc(ta.metricTotal)}</button>
              <button type="button" class="t3lui-ta-seg-btn ${ui.metric === 'weighted' ? 'is-active' : ''}" data-m="weighted">${esc(ta.metricWeighted)}</button>
              <button type="button" class="t3lui-ta-seg-btn ${ui.metric === 'billable' ? 'is-active' : ''}" data-m="billable">${esc(ta.metricBillable)}</button>
              <button type="button" class="t3lui-ta-seg-btn ${ui.metric === 'calls' ? 'is-active' : ''}" data-m="calls">${esc(ta.metricCalls)}</button>
            </div>
            <div class="t3lui-ta-seg" id="t3lui-ta-range-sw">
              <button type="button" class="t3lui-ta-seg-btn ${ui.rangeDays === 1 ? 'is-active' : ''}" data-r="1">${esc(ta.range1)}</button>
              <button type="button" class="t3lui-ta-seg-btn ${ui.rangeDays === 7 ? 'is-active' : ''}" data-r="7">${esc(ta.range7)}</button>
              <button type="button" class="t3lui-ta-seg-btn ${ui.rangeDays === 30 ? 'is-active' : ''}" data-r="30">${esc(ta.range30)}</button>
              <button type="button" class="t3lui-ta-seg-btn ${ui.rangeDays === 90 ? 'is-active' : ''}" data-r="90">${esc(ta.range90)}</button>
              <button type="button" class="t3lui-ta-seg-btn ${ui.rangeDays === 365 ? 'is-active' : ''}" data-r="365">${esc(ta.range365)}</button>
            </div>
            <select id="t3lui-ta-provider-sel" class="t3lui-ta-select">
              <option value="all">${esc(ta.providerAll)}</option>
              <option value="antigravity">Antigravity</option>
              <option value="codex">Codex</option>
              <option value="claude">Claude</option>
            </select>
            <button type="button" id="t3lui-ta-refresh-btn" class="t3lui-ta-action-btn" title="${esc(ta.refreshTitle)}">${esc(ta.refreshBtn)}</button>
            <button type="button" id="t3lui-ta-exp-json" class="t3lui-ta-action-btn">${esc(ta.exportJson)}</button>
            <button type="button" id="t3lui-ta-exp-csv" class="t3lui-ta-action-btn">${esc(ta.exportCsv)}</button>
          </div>
        </div>

        <div class="t3lui-ta-filters-bar">
          <span class="t3lui-ta-filters-lbl">${esc(ta.filtersLbl)}</span>
          <div id="t3lui-ta-filter-pills" class="t3lui-ta-filter-pills"></div>
          <button type="button" id="t3lui-ta-clear-filters" class="t3lui-ta-clear-btn" disabled>${esc(ta.clearFilters)}</button>
        </div>

        <div id="t3lui-ta-kpis" class="t3lui-ta-kpis"></div>

        <section class="t3lui-ta-card">
          <div class="t3lui-ta-card-head">
            <div>
              <h2 class="t3lui-ta-card-h2">${esc(ta.dailyTitle)}</h2>
              <p class="t3lui-ta-card-desc">${esc(ta.dailyDesc)}</p>
            </div>
            <div class="t3lui-ta-controls">
              <div class="t3lui-ta-seg" id="t3lui-ta-daily-sw">
                <button type="button" class="t3lui-ta-seg-btn ${ui.dailyMode === 'heatmap' ? 'is-active' : ''}" data-dm="heatmap">${esc(ta.modeHeatmap)}</button>
                <button type="button" class="t3lui-ta-seg-btn ${ui.dailyMode === 'bars' ? 'is-active' : ''}" data-dm="bars">${esc(ta.modeBars)}</button>
                <button type="button" class="t3lui-ta-seg-btn ${ui.dailyMode === 'hourly' ? 'is-active' : ''}" data-dm="hourly">${esc(ta.modeHourly)}</button>
              </div>
              <div id="t3lui-ta-hm-legend" class="t3lui-ta-hm-legend">
                <span>${esc(ta.less)}</span>
                <span class="t3lui-ta-hm-sw" data-lvl="0"></span>
                <span class="t3lui-ta-hm-sw" data-lvl="1"></span>
                <span class="t3lui-ta-hm-sw" data-lvl="2"></span>
                <span class="t3lui-ta-hm-sw" data-lvl="3"></span>
                <span class="t3lui-ta-hm-sw" data-lvl="4"></span>
                <span>${esc(ta.more)}</span>
              </div>
            </div>
          </div>
          <div id="t3lui-ta-daily-stage"></div>
        </section>

        <section class="t3lui-ta-split">
          <div class="t3lui-ta-card">
            <div class="t3lui-ta-card-head">
              <div>
                <h2 class="t3lui-ta-card-h2">${esc(ta.modelTitle)}</h2>
                <p class="t3lui-ta-card-desc">${esc(ta.modelDesc)}</p>
              </div>
              <div class="t3lui-ta-seg" id="t3lui-ta-model-sw">
                <button type="button" class="t3lui-ta-seg-btn ${ui.modelGroup === 'model' ? 'is-active' : ''}" data-mg="model">${esc(ta.groupModel)}</button>
                <button type="button" class="t3lui-ta-seg-btn ${ui.modelGroup === 'pool' ? 'is-active' : ''}" data-mg="pool">${esc(ta.groupPool)}</button>
              </div>
            </div>
            <div id="t3lui-ta-model-list" class="t3lui-ta-list"></div>
            <div class="t3lui-ta-legend">
              <span class="t3lui-ta-legend-item"><span class="t3lui-ta-swatch t3lui-ta-seg-in"></span>${esc(ta.newIn)}</span>
              <span class="t3lui-ta-legend-item"><span class="t3lui-ta-swatch t3lui-ta-seg-cache"></span>${esc(ta.cacheHit)}</span>
              <span class="t3lui-ta-legend-item"><span class="t3lui-ta-swatch t3lui-ta-seg-think"></span>${esc(ta.thinkLbl)}</span>
              <span class="t3lui-ta-legend-item"><span class="t3lui-ta-swatch t3lui-ta-seg-out"></span>${esc(ta.outLbl)}</span>
            </div>
          </div>

          <div class="t3lui-ta-card">
            <div class="t3lui-ta-card-head">
              <div>
                <h2 class="t3lui-ta-card-h2">${esc(ta.scenTitle)}</h2>
                <p class="t3lui-ta-card-desc">${esc(ta.scenDesc)}</p>
              </div>
            </div>
            <div id="t3lui-ta-scenario-list" class="t3lui-ta-list"></div>
          </div>
        </section>

        <section class="t3lui-ta-card">
          <div class="t3lui-ta-card-head">
            <div>
              <h2 class="t3lui-ta-card-h2">${esc(ta.explorerTitle)}</h2>
              <p class="t3lui-ta-card-desc">${esc(ta.explorerDesc)}</p>
            </div>
            <div class="t3lui-ta-seg" id="t3lui-ta-explorer-sw">
              <button type="button" class="t3lui-ta-seg-btn ${ui.explorerMode === 'sessions' ? 'is-active' : ''}" data-em="sessions">${esc(ta.modeSessions)}</button>
              <button type="button" class="t3lui-ta-seg-btn ${ui.explorerMode === 'projects' ? 'is-active' : ''}" data-em="projects">${esc(ta.modeProjects)}</button>
            </div>
          </div>

          <div id="t3lui-ta-project-chips" class="t3lui-ta-chips"></div>

          <div class="t3lui-ta-toolbar">
            <input id="t3lui-ta-search-input" class="t3lui-ta-input" type="text" placeholder="${esc(ta.searchPh)}" value="${esc(ui.search || '')}" />
            <select id="t3lui-ta-sort-select" class="t3lui-ta-select">
              ${Object.entries(ta.sorts)
                .map(([k, lbl]) => `<option value="${esc(k)}" ${ui.sort === k ? 'selected' : ''}>${esc(lbl)}</option>`)
                .join('')}
            </select>
            <label class="t3lui-ta-check-lbl">
              <input id="t3lui-ta-lowcache-cb" type="checkbox" ${ui.lowCacheOnly ? 'checked' : ''} />
              <span>${esc(ta.lowCacheOnly)}</span>
            </label>
          </div>

          <div id="t3lui-ta-explorer-body"></div>
        </section>
      </div>
    `;

    bindAnalyticsPanelEvents(panel);
    return panel;
  }

  function downloadBlobFile(filename, mime, content) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 500);
  }

  function bindAnalyticsPanelEvents(panel) {
    panel.addEventListener('scroll', hideTaTooltip, { passive: true });

    panel.querySelector('#t3lui-ta-currency-sw')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cur]');
      if (!btn || !state.taUi) return;
      const cur = btn.getAttribute('data-cur') === 'CNY' ? 'CNY' : 'USD';
      state.taUi.currency = cur;
      state.taUi._currencyInit = true;
      void persistConfigPatch({ analytics: { currency: cur } });
      renderAnalyticsDashboard();
    });

    panel.querySelector('#t3lui-ta-metric-sw')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-m]');
      if (!btn || !state.taUi) return;
      state.taUi.metric = btn.getAttribute('data-m') || 'cost';
      renderAnalyticsDashboard();
    });

    panel.querySelector('#t3lui-ta-range-sw')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-r]');
      if (!btn || !state.taUi) return;
      state.taUi.rangeDays = Number(btn.getAttribute('data-r') || 30);
      state.taUi.sessionsLimit = 150;
      renderAnalyticsDashboard();
    });

    panel.querySelector('#t3lui-ta-provider-sel')?.addEventListener('change', (e) => {
      if (!state.taUi) return;
      state.taUi.provider = e.target.value || 'all';
      state.taUi.sessionsLimit = 150;
      renderAnalyticsDashboard();
    });

    panel.querySelector('#t3lui-ta-refresh-btn')?.addEventListener('click', (e) => {
      void fetchTokenAnalyticsData(Boolean(e.shiftKey));
    });

    panel.querySelector('#t3lui-ta-exp-json')?.addEventListener('click', () => {
      if (!A || !cachedTaVm || !state.taUi) return;
      const stamp = new Date().toISOString().slice(0, 10);
      downloadBlobFile(`t3code-token-analytics-${stamp}.json`, 'application/json;charset=utf-8', A.exportAnalyticsToJson(cachedTaVm, state.taUi));
    });

    panel.querySelector('#t3lui-ta-exp-csv')?.addEventListener('click', () => {
      if (!A || !cachedTaVm || !state.taUi) return;
      const stamp = new Date().toISOString().slice(0, 10);
      downloadBlobFile(`t3code-token-analytics-${stamp}.csv`, 'text/csv;charset=utf-8', A.exportAnalyticsToCsv(cachedTaVm, state.taUi));
    });

    panel.querySelector('#t3lui-ta-clear-filters')?.addEventListener('click', () => {
      if (!state.taUi) return;
      state.taUi.filters = { date: null, model: null, pool: null, scenario: null, projectKey: null };
      renderAnalyticsDashboard();
    });

    panel.querySelector('#t3lui-ta-daily-sw')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-dm]');
      if (!btn || !state.taUi) return;
      state.taUi.dailyMode = btn.getAttribute('data-dm') || 'heatmap';
      renderAnalyticsDashboard();
    });

    panel.querySelector('#t3lui-ta-model-sw')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-mg]');
      if (!btn || !state.taUi) return;
      state.taUi.modelGroup = btn.getAttribute('data-mg') || 'model';
      renderAnalyticsDashboard();
    });

    panel.querySelector('#t3lui-ta-explorer-sw')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-em]');
      if (!btn || !state.taUi) return;
      state.taUi.explorerMode = btn.getAttribute('data-em') || 'sessions';
      renderAnalyticsExplorerOnly();
    });

    panel.querySelector('#t3lui-ta-search-input')?.addEventListener('input', (e) => {
      if (!state.taUi) return;
      state.taUi.search = e.target.value || '';
      state.taUi.sessionsLimit = 150;
      renderAnalyticsExplorerOnly();
    });

    panel.querySelector('#t3lui-ta-sort-select')?.addEventListener('change', (e) => {
      if (!state.taUi) return;
      state.taUi.sort = e.target.value || 'metric';
      renderAnalyticsExplorerOnly();
    });

    panel.querySelector('#t3lui-ta-lowcache-cb')?.addEventListener('change', (e) => {
      if (!state.taUi) return;
      state.taUi.lowCacheOnly = Boolean(e.target.checked);
      renderAnalyticsExplorerOnly();
    });
  }

  function updateAnalyticsHeaderStatus() {
    const panel = document.getElementById(TA_PANEL_ID);
    if (!panel) return;
    const badge = panel.querySelector('#t3lui-ta-header-badge');
    const btn = panel.querySelector('#t3lui-ta-refresh-btn');
    const ta = t().ta;
    if (btn) btn.disabled = state.analyticsLoading;
    if (!badge) return;
    if (state.analyticsLoading) {
      badge.textContent = ta.syncing;
    } else if (state.analyticsPayload) {
      const s = state.analyticsPayload;
      badge.textContent = ta.syncDone(s.scanDurationMs ?? 0, Boolean(s.cacheHit), s.sources?.totalSessions ?? 0);
    } else {
      badge.textContent = ta.syncIdle;
    }
  }

  function syncAnalyticsSwitchers(panel, ui) {
    panel.querySelectorAll('#t3lui-ta-currency-sw [data-cur]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-cur') === ui.currency);
    });
    panel.querySelectorAll('#t3lui-ta-metric-sw [data-m]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-m') === ui.metric);
    });
    panel.querySelectorAll('#t3lui-ta-range-sw [data-r]').forEach((b) => {
      b.classList.toggle('is-active', Number(b.getAttribute('data-r')) === ui.rangeDays);
    });
    panel.querySelectorAll('#t3lui-ta-daily-sw [data-dm]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-dm') === ui.dailyMode);
    });
    panel.querySelectorAll('#t3lui-ta-model-sw [data-mg]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-mg') === ui.modelGroup);
    });
    panel.querySelectorAll('#t3lui-ta-explorer-sw [data-em]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-em') === ui.explorerMode);
    });
    const provSel = panel.querySelector('#t3lui-ta-provider-sel');
    if (provSel) {
      const counts = state.analyticsPayload?.sources?.providerCounts || {};
      const known = ['antigravity', 'codex', 'claude', 'grok', 'pi'].filter((p) => (counts[p] || 0) > 0 || ui.provider === p);
      if (known.length > 0) {
        const labels = { antigravity: 'Antigravity', codex: 'Codex', claude: 'Claude', grok: 'Grok', pi: 'Pi' };
        const expectedHtml = [`<option value="all">${esc(t().ta.providerAll)}</option>`]
          .concat(known.map((p) => `<option value="${esc(p)}">${esc(labels[p] || p)} (${counts[p] || 0})</option>`))
          .join('');
        if (provSel.innerHTML !== expectedHtml) provSel.innerHTML = expectedHtml;
      }
      provSel.value = ui.provider || 'all';
    }
    const legend = panel.querySelector('#t3lui-ta-hm-legend');
    if (legend) legend.style.display = ui.dailyMode === 'heatmap' ? '' : 'none';
  }

  function toggleTaFilter(key, val) {
    if (!state.taUi) return;
    const f = state.taUi.filters;
    f[key] = f[key] === val ? null : val;
    renderAnalyticsDashboard();
  }

  function fmtMoney(usd) {
    if (!A || !state.taUi) return `$${Number(usd || 0).toFixed(2)}`;
    return A.formatCurrency(usd, state.taUi.currency, state.taUi.usdToCnyRate);
  }

  function renderForecastCardHtml(vm, ta) {
    const forecasts = vm?.forecasts || [];
    if (forecasts.length === 0) {
      return `
        <div class="t3lui-ta-kpi">
          <div class="t3lui-ta-kpi-head"><span>${esc(ta.kpiForecast)}</span></div>
          <div class="t3lui-ta-kpi-val" style="font-size:15px">--</div>
          <div class="t3lui-ta-kpi-sub">${esc(ta.forecastNone)}</div>
        </div>
      `;
    }
    const rowsHtml = forecasts.slice(0, 4).map((f) => {
      let badgeTxt = ta.forecastOk;
      if (f.status === 'crit' && f.estHoursToDeplete !== null) {
        badgeTxt = ta.forecastCrit(f.estHoursToDeplete.toFixed(1));
      } else if (f.status === 'warn' && f.estHoursToDeplete !== null) {
        badgeTxt = ta.forecastWarn(f.estHoursToDeplete.toFixed(1));
      } else if (f.burnPctPerHour !== null) {
        badgeTxt = `${f.burnPctPerHour.toFixed(1)}%/h`;
      }
      const rateSuffix = f.tokensPerHour > 0 ? ` · ${A.formatCompactToken(f.tokensPerHour)}/h` : '';
      return `
        <div class="t3lui-ta-forecast-row">
          <span class="t3lui-ta-forecast-name" title="${esc(`${f.accountName} · ${f.label}`)}">${esc(f.accountName)} (${esc(f.label)})</span>
          <span class="t3lui-ta-forecast-meta" data-level="${esc(f.status)}">${Math.round(f.remainingPct)}% · ${esc(badgeTxt + rateSuffix)}</span>
        </div>
      `;
    }).join('');
    const worst = forecasts.some((x) => x.status === 'crit') ? 'crit' : forecasts.some((x) => x.status === 'warn') ? 'warn' : 'ok';
    return `
      <div class="t3lui-ta-kpi" id="t3lui-ta-kpi-forecast">
        <div class="t3lui-ta-kpi-head">
          <span>${esc(ta.kpiForecast)}</span>
          <span class="t3lui-ta-kpi-badge" data-level="${worst}">${forecasts.length}</span>
        </div>
        <div class="t3lui-ta-forecast-list">${rowsHtml}</div>
      </div>
    `;
  }

  function renderAnalyticsForecastOnly() {
    if (!state.analyticsActive || !state.analyticsPayload || !A || !state.taUi) return;
    const box = document.getElementById('t3lui-ta-kpi-forecast');
    if (!box) return;
    cachedTaVm = A.computeAnalyticsViewModel(state.analyticsPayload, state.taUi, state.accounts, { zh: isZh() });
    box.outerHTML = renderForecastCardHtml(cachedTaVm, t().ta);
  }

  function renderAnalyticsExplorerOnly() {
    const panel = document.getElementById(TA_PANEL_ID);
    if (!panel || !A || !state.taUi || !state.analyticsPayload) return;
    const ta = t().ta;
    const ui = state.taUi;
    const vm = A.computeAnalyticsViewModel(state.analyticsPayload, ui, state.accounts, { zh: isZh() });
    cachedTaVm = vm;
    syncAnalyticsSwitchers(panel, ui);

    const chipsBox = panel.querySelector('#t3lui-ta-project-chips');
    if (chipsBox) {
      chipsBox.innerHTML = vm.projects.slice(0, 12).map((p) => {
        const active = ui.filters.projectKey === p.key;
        return `<button type="button" class="t3lui-ta-chip ${active ? 'is-active' : ''}" data-pk="${esc(p.key)}">
          ${esc(p.name)} · ${esc(A.formatMetricValue(p, ui.metric, ui.currency, ui.usdToCnyRate))}
        </button>`;
      }).join('');
      chipsBox.querySelectorAll('[data-pk]').forEach((b) => {
        b.addEventListener('click', () => toggleTaFilter('projectKey', b.getAttribute('data-pk')));
      });
    }

    const body = panel.querySelector('#t3lui-ta-explorer-body');
    if (!body) return;

    if (ui.explorerMode === 'projects') {
      if (vm.projects.length === 0) {
        body.innerHTML = `<div class="t3lui-ta-sub">${esc(ta.noData)}</div>`;
        return;
      }
      body.innerHTML = `<div class="t3lui-ta-proj-grid">${vm.projects.map((p) => {
        const cr = A.calcCacheRate(p);
        const active = ui.filters.projectKey === p.key;
        return `<button type="button" class="t3lui-ta-proj-card ${active ? 'is-active' : ''}" data-pk="${esc(p.key)}">
          <div class="t3lui-ta-row-top">
            <span class="t3lui-ta-row-name">${esc(p.name)}</span>
            <span class="t3lui-ta-row-vals">${esc(fmtMoney(p.cost))}</span>
          </div>
          <div class="t3lui-ta-row-sub">
            <span>${p.sessionCount} ${esc(ta.sessionsUnit)} · ${p.calls} ${esc(ta.callsUnit)}</span>
            <span>${cr !== null ? `${cr.toFixed(1)}% cache` : '--'}</span>
          </div>
          <div class="t3lui-ta-row-sub">
            <span>${esc(p.providers.join(' / '))}</span>
            <span>${esc(A.formatCompactToken(A.getTotalTokens(p)))} tok</span>
          </div>
        </button>`;
      }).join('')}</div>`;
      body.querySelectorAll('[data-pk]').forEach((b) => {
        b.addEventListener('click', () => toggleTaFilter('projectKey', b.getAttribute('data-pk')));
      });
      return;
    }

    if (vm.sessions.length === 0) {
      body.innerHTML = `<div class="t3lui-ta-sub">${esc(ta.noData)}</div>`;
      return;
    }

    const limit = ui.sessionsLimit || 150;
    const shown = vm.sessions.slice(0, limit);
    const renderSessRow = (s, isChild = false) => {
      const cr = A.calcCacheRate(s);
      const lowCache = cr !== null && cr < 80;
      const children = !isChild ? s.children || [] : [];
      const expanded = Boolean(ui.expandedParents[s.id]);
      const dateStr = s.lastTs
        ? new Date(s.lastTs).toLocaleString(isZh() ? 'zh-CN' : 'en-GB', {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23'
          })
        : '--';
      const perfText =
        s.avgTps || s.avgTtftSec
          ? `${s.avgTps ? `${s.avgTps.toFixed(1)}/s` : '--'}${s.avgTtftSec ? ` · ${s.avgTtftSec.toFixed(1)}s` : ''}`
          : '--';
      return `<tr class="${isChild ? 'is-child' : ''}">
        <td>
          <div class="t3lui-ta-sess-title" title="${esc(s.title)}">${isChild ? '↳ ' : ''}${esc(s.title)}</div>
          <div class="t3lui-ta-sess-meta">
            <span class="t3lui-ta-tag">${esc(s.projectName)}</span>
            <span class="t3lui-ta-tag">${esc(s.pool)}</span>
            ${s.isSubagent ? `<span class="t3lui-ta-tag">${esc(ta.subagentBadge)}</span>` : ''}
            ${
              children.length > 0
                ? `<button type="button" class="t3lui-ta-expand-btn" data-exp="${esc(s.id)}">${expanded ? '▾' : '▸'} ${esc(ta.expandChildren(children.length))}</button>`
                : ''
            }
          </div>
        </td>
        <td>
          <div style="font-size:11.5px;font-weight:500">${esc(s.primaryModel || '--')}</div>
          <div class="t3lui-ta-sess-meta">${esc((s.scenarios || []).slice(0, 2).map((sc) => ta.scenarios[sc]?.label || sc).join(' · '))}</div>
        </td>
        <td class="t3lui-ta-num">${s.calls}</td>
        <td class="t3lui-ta-num">
          <div>${esc(fmtMoney(s.cost))} · ${esc(A.formatCompactToken(A.getTotalTokens(s)))}</div>
          <div style="font-size:10.5px;color:var(--t3lui-fg-muted)">${esc(A.formatCompactToken(s.inTok))} / ${esc(A.formatCompactToken(s.crTok))} / ${esc(A.formatCompactToken(s.outTok))}</div>
        </td>
        <td class="t3lui-ta-num" style="font-size:11px;color:var(--t3lui-fg-muted)">${esc(perfText)}</td>
        <td class="t3lui-ta-num" style="color:${lowCache ? 'var(--t3lui-warn)' : 'var(--t3lui-ok)'}">${cr !== null ? `${cr.toFixed(1)}%` : '--'}</td>
        <td class="t3lui-ta-num" style="font-size:11px;color:var(--t3lui-fg-muted)">${esc(dateStr)}</td>
      </tr>`;
    };

    const htmlRows = [];
    for (const s of shown) {
      htmlRows.push(renderSessRow(s, false));
      if (ui.expandedParents[s.id] && s.children?.length) {
        for (const ch of s.children) htmlRows.push(renderSessRow(ch, true));
      }
    }
    const rem = vm.sessions.length - shown.length;

    body.innerHTML = `
      <div class="t3lui-ta-table-wrap">
        <table class="t3lui-ta-table">
          <thead>
            <tr>
              <th>${esc(ta.colSession)}</th>
              <th>${esc(ta.colModel)}</th>
              <th class="t3lui-ta-num">${esc(ta.colCalls)}</th>
              <th class="t3lui-ta-num">${esc(ta.colConsume)}</th>
              <th class="t3lui-ta-num">${esc(ta.colPerf)}</th>
              <th class="t3lui-ta-num">${esc(ta.colCache)}</th>
              <th class="t3lui-ta-num">${esc(ta.colRecent)}</th>
            </tr>
          </thead>
          <tbody>${htmlRows.join('')}</tbody>
        </table>
      </div>
      ${
        rem > 0
          ? `<div style="margin-top:8px;text-align:center"><button type="button" id="t3lui-ta-load-more" class="t3lui-ta-action-btn">${esc(ta.loadMore(rem))}</button></div>`
          : ''
      }
    `;

    body.querySelectorAll('[data-exp]').forEach((b) => {
      b.addEventListener('click', () => {
        const id = b.getAttribute('data-exp');
        ui.expandedParents[id] = !ui.expandedParents[id];
        renderAnalyticsExplorerOnly();
      });
    });
    body.querySelector('#t3lui-ta-load-more')?.addEventListener('click', () => {
      ui.sessionsLimit = limit + 150;
      renderAnalyticsExplorerOnly();
    });
  }

  function renderAnalyticsDashboard() {
    const panel = document.getElementById(TA_PANEL_ID);
    if (!panel || !A || !state.analyticsActive) return;
    const ta = t().ta;
    const ui = ensureTaStateSynced();
    updateAnalyticsHeaderStatus();
    syncAnalyticsSwitchers(panel, ui);

    if (state.analyticsLoading && !state.analyticsPayload) {
      panel.querySelector('#t3lui-ta-kpis').innerHTML = `<div class="t3lui-ta-sub">${esc(ta.loadingMsg)}</div>`;
      return;
    }
    if (state.analyticsError && !state.analyticsPayload) {
      panel.querySelector('#t3lui-ta-kpis').innerHTML = `<div class="t3lui-ta-sub" style="color:var(--t3lui-crit)">${esc(state.analyticsError)}</div>`;
      return;
    }
    if (!state.analyticsPayload) return;

    const vm = A.computeAnalyticsViewModel(state.analyticsPayload, ui, state.accounts, { zh: isZh() });
    cachedTaVm = vm;

    // 1. Filters bar
    const pillsEl = panel.querySelector('#t3lui-ta-filter-pills');
    const clearBtn = panel.querySelector('#t3lui-ta-clear-filters');
    const activeFilters = [
      ui.filters.date ? { k: 'date', label: ui.filters.date } : null,
      ui.filters.model ? { k: 'model', label: ui.filters.model } : null,
      ui.filters.pool ? { k: 'pool', label: ui.filters.pool } : null,
      ui.filters.scenario ? { k: 'scenario', label: ta.scenarios[ui.filters.scenario]?.label || ui.filters.scenario } : null,
      ui.filters.projectKey
        ? { k: 'projectKey', label: vm.projects.find((p) => p.key === ui.filters.projectKey)?.name || ui.filters.projectKey }
        : null
    ].filter(Boolean);

    if (pillsEl) {
      pillsEl.innerHTML =
        activeFilters.length === 0
          ? `<span class="t3lui-ta-filter-placeholder">${esc(ta.filtersEmpty)}</span>`
          : activeFilters
              .map((af) => `<button type="button" class="t3lui-ta-filter-pill" data-fk="${esc(af.k)}">${esc(af.label)} ×</button>`)
              .join('');
      pillsEl.querySelectorAll('[data-fk]').forEach((b) => {
        b.addEventListener('click', () => {
          ui.filters[b.getAttribute('data-fk')] = null;
          renderAnalyticsDashboard();
        });
      });
    }
    if (clearBtn) clearBtn.disabled = activeFilters.length === 0;

    // 2. 6 Core KPI Cards
    const tt = vm.totals;
    const cacheLvl = vm.cacheRatePct !== null && vm.cacheRatePct < 80 ? 'warn' : 'ok';
    const perfText =
      vm.avgTps || vm.avgTtftSec
        ? `${vm.avgTps ? `${vm.avgTps.toFixed(1)} tok/s` : '--'} · TTFT ${vm.avgTtftSec ? `${vm.avgTtftSec.toFixed(2)}s` : '--'}`
        : '--';
    panel.querySelector('#t3lui-ta-kpis').innerHTML = `
      <div class="t3lui-ta-kpi">
        <div class="t3lui-ta-kpi-head">
          <span>${esc(ta.kpiCost)}</span>
          ${tt.unpriced > 0 ? `<span class="t3lui-ta-kpi-badge" data-level="warn">${esc(ta.unpriced(tt.unpriced))}</span>` : ''}
        </div>
        <div class="t3lui-ta-kpi-val">${esc(fmtMoney(tt.cost))}</div>
        <div class="t3lui-ta-kpi-sub">
          <span>${esc(ta.avgDaily)} ${esc(fmtMoney(vm.avgDailyCostUsd))}</span>
          <span>·</span>
          <span>${esc(ta.activeDays(vm.activeDaysCount))}</span>
        </div>
      </div>

      <div class="t3lui-ta-kpi">
        <div class="t3lui-ta-kpi-head"><span>${esc(ta.kpiTokens)}</span></div>
        <div class="t3lui-ta-kpi-val">${esc(A.formatCompactToken(vm.totalTokens))}</div>
        <div class="t3lui-ta-kpi-sub">
          <span>${esc(ta.newIn)} ${esc(A.formatCompactToken(tt.inTok))}</span>
          <span>·</span>
          <span>${esc(ta.cacheHit)} ${esc(A.formatCompactToken(tt.crTok))}</span>
          <span>·</span>
          <span>${esc(ta.outLbl)} ${esc(A.formatCompactToken(tt.outTok))}</span>
        </div>
      </div>

      <div class="t3lui-ta-kpi">
        <div class="t3lui-ta-kpi-head">
          <span>${esc(ta.kpiCache)}</span>
          <span class="t3lui-ta-kpi-badge" data-level="${cacheLvl}">${esc(ta.cacheSaved(fmtMoney(tt.save)))}</span>
        </div>
        <div class="t3lui-ta-kpi-val">${vm.cacheRatePct !== null ? `${vm.cacheRatePct.toFixed(1)}%` : '--'}</div>
        <div class="t3lui-ta-kpi-sub">${esc(vm.cacheRatePct !== null && vm.cacheRatePct < 80 ? ta.lowCacheTip : `${ta.cacheWrite} ${A.formatCompactToken(tt.cwTok)}`)}</div>
      </div>

      <div class="t3lui-ta-kpi">
        <div class="t3lui-ta-kpi-head"><span>${esc(ta.kpiSessions)}</span></div>
        <div class="t3lui-ta-kpi-val">${tt.calls.toLocaleString()} ${esc(ta.callsUnit)}</div>
        <div class="t3lui-ta-kpi-sub">
          <span>${vm.sessionCount} ${esc(ta.sessionsUnit)}</span>
          ${vm.subagentCount > 0 ? `<span>(${vm.subagentCount} ${esc(ta.subUnit)})</span>` : ''}
          <span>·</span>
          <span>${vm.projects.length} ${esc(ta.projUnit)}</span>
        </div>
      </div>

      <div class="t3lui-ta-kpi">
        <div class="t3lui-ta-kpi-head"><span>${esc(ta.kpiPerf)}</span></div>
        <div class="t3lui-ta-kpi-val" style="font-size:17px">${esc(perfText)}</div>
        <div class="t3lui-ta-kpi-sub">
          <span>${esc(ta.thinkLbl)} ${vm.thinkSharePct !== null ? `${vm.thinkSharePct.toFixed(1)}%` : '--'} (${esc(A.formatCompactToken(tt.thTok))})</span>
        </div>
      </div>

      ${renderForecastCardHtml(vm, ta)}
    `;

    // 3. Daily stage (heatmap | bars | hourly)
    const stage = panel.querySelector('#t3lui-ta-daily-stage');
    if (stage) {
      if (ui.dailyMode === 'heatmap') {
        const hm = vm.heatmap;
        const colStep = 16;
        const monthsHtml = hm.monthLabels
          .map((ml) => `<span class="t3lui-ta-hm-month" style="left:${ml.col * colStep}px">${esc(ml.label)}</span>`)
          .join('');
        const colsHtml = hm.weeks.map((week) =>
          `<div class="t3lui-ta-hm-col">${week.map((c) => {
            const sel = ui.filters.date === c.date;
            return `<button type="button" class="t3lui-ta-hm-cell ${sel ? 'is-selected' : ''}" data-lvl="${c.level}" data-date="${c.inRange ? esc(c.date) : ''}"></button>`;
          }).join('')}</div>`
        ).join('');
        const dows = ta.dowLabels;
        stage.innerHTML = `
          <div class="t3lui-ta-hm-scroll">
            <div class="t3lui-ta-hm-inner">
              <div class="t3lui-ta-hm-months">${monthsHtml}</div>
              <div class="t3lui-ta-hm-body">
                <div class="t3lui-ta-hm-days"><span>${esc(dows[0])}</span><span></span><span>${esc(dows[2])}</span><span></span><span>${esc(dows[4])}</span><span></span><span>${esc(dows[6])}</span></div>
                <div class="t3lui-ta-hm-grid">${colsHtml}</div>
              </div>
            </div>
          </div>
        `;
        const cellMap = new Map(hm.cells.map((c) => [c.date, c]));
        stage.querySelectorAll('.t3lui-ta-hm-cell[data-date]').forEach((btn) => {
          const d = btn.getAttribute('data-date');
          if (!d) return;
          btn.addEventListener('mouseenter', () => {
            const c = cellMap.get(d);
            if (!c) return;
            const cr = A.calcCacheRate(c.totals);
            showTaTooltip(btn, `
              <div style="font-weight:600;margin-bottom:3px">${esc(c.date)}</div>
              <div>${esc(fmtMoney(c.totals.cost))} · ${esc(A.formatCompactToken(A.getTotalTokens(c.totals)))} tok · ${c.totals.calls} ${esc(ta.callsUnit)}</div>
              <div style="color:var(--t3lui-fg-muted);font-size:10.5px;margin-top:2px">${esc(ta.colCache)} ${cr !== null ? `${cr.toFixed(1)}%` : '--'}</div>
            `);
          });
          btn.addEventListener('mouseleave', hideTaTooltip);
          btn.addEventListener('click', () => toggleTaFilter('date', d));
        });
      } else if (ui.dailyMode === 'bars') {
        const bars = vm.dailyBars;
        const max = vm.dailyBarMax || 1;
        stage.innerHTML = `<div class="t3lui-ta-bars-chart" style="grid-template-columns:repeat(${Math.max(1, bars.length)},minmax(0,1fr))">${bars.map((b) => {
          const tTot = b.totals;
          const pctH = Math.max(b.metricValue > 0 ? 4 : 0, Math.round((b.metricValue / max) * 100));
          const sum = Math.max(1, A.getTotalTokens(tTot));
          const outH = Math.round(((tTot.outTok || 0) / sum) * pctH);
          const crH = Math.round(((tTot.crTok || 0) / sum) * pctH);
          const inH = Math.max(0, pctH - outH - crH);
          const sel = ui.filters.date === b.date;
          return `<div class="t3lui-ta-bar-col ${sel ? 'is-selected' : ''}" data-bdate="${esc(b.date)}" title="${esc(`${b.date}: ${fmtMoney(tTot.cost)} / ${A.formatCompactToken(b.totalTok)}`)}">
            <div class="t3lui-ta-bar-track">
              <div class="t3lui-ta-bar-seg-out" style="height:${outH}%"></div>
              <div class="t3lui-ta-bar-seg-cache" style="height:${crH}%"></div>
              <div class="t3lui-ta-bar-seg-in" style="height:${inH}%"></div>
            </div>
            <span class="t3lui-ta-bar-lbl">${esc(b.label)}</span>
          </div>`;
        }).join('')}</div>`;
        stage.querySelectorAll('[data-bdate]').forEach((el) => {
          el.addEventListener('click', () => toggleTaFilter('date', el.getAttribute('data-bdate')));
        });
      } else {
        const hrs = vm.hourlyBuckets;
        const max = vm.hourlyMax || 1;
        stage.innerHTML = `<div class="t3lui-ta-bars-chart" style="grid-template-columns:repeat(24,minmax(0,1fr))">${hrs.map((h) => {
          const val = A.getMetricValue(h, ui.metric);
          const pctH = Math.max(val > 0 ? 4 : 0, Math.round((val / max) * 100));
          return `<div class="t3lui-ta-bar-col" title="${esc(`${h.label}:00 · ${fmtMoney(h.cost)} · ${A.formatCompactToken(h.inTok + h.crTok + h.outTok)} · ${h.calls} ${ta.callsUnit}`)}">
            <div class="t3lui-ta-bar-track"><div class="t3lui-ta-bar-seg-hour" style="height:${pctH}%"></div></div>
            <span class="t3lui-ta-bar-lbl">${h.hour % 3 === 0 ? esc(h.label) : ''}</span>
          </div>`;
        }).join('')}</div>`;
      }
    }

    // 4. Models / Pools list
    const mList = panel.querySelector('#t3lui-ta-model-list');
    if (mList) {
      const items = ui.modelGroup === 'pool' ? vm.pools : vm.models;
      const filterKey = ui.modelGroup === 'pool' ? 'pool' : 'model';
      const totalMetric = items.reduce((acc, it) => acc + A.getMetricValue(it, ui.metric), 0) || 1;
      mList.innerHTML =
        items.length === 0
          ? `<div class="t3lui-ta-sub">${esc(ta.noData)}</div>`
          : items.map((it) => {
              const mv = A.getMetricValue(it, ui.metric);
              const share = ((mv / totalMetric) * 100).toFixed(1);
              const cr = A.calcCacheRate(it);
              const tokSum = Math.max(1, it.inTok + it.crTok + it.cwTok + it.thTok + it.rsTok);
              const pIn = ((it.inTok + it.cwTok) / tokSum) * 100;
              const pCr = (it.crTok / tokSum) * 100;
              const pTh = (it.thTok / tokSum) * 100;
              const pRs = Math.max(0, 100 - pIn - pCr - pTh);
              const active = ui.filters[filterKey] === it.key;
              return `<button type="button" class="t3lui-ta-row-btn ${active ? 'is-active' : ''}" data-fk="${filterKey}" data-fv="${esc(it.key)}">
                <div class="t3lui-ta-row-top">
                  <span class="t3lui-ta-row-name">${esc(it.key)}</span>
                  <span class="t3lui-ta-row-vals">
                    <span>${esc(fmtMoney(it.cost))}</span>
                    <span style="color:var(--t3lui-fg-muted)">${esc(A.formatCompactToken(A.getTotalTokens(it)))}</span>
                    <span style="color:var(--t3lui-fg-muted)">${share}%</span>
                  </span>
                </div>
                <div class="t3lui-ta-row-bar">
                  <div class="t3lui-ta-seg-in" style="width:${pIn.toFixed(1)}%"></div>
                  <div class="t3lui-ta-seg-cache" style="width:${pCr.toFixed(1)}%"></div>
                  <div class="t3lui-ta-seg-think" style="width:${pTh.toFixed(1)}%"></div>
                  <div class="t3lui-ta-seg-out" style="width:${pRs.toFixed(1)}%"></div>
                </div>
                <div class="t3lui-ta-row-sub">
                  <span>${it.calls} ${esc(ta.callsUnit)}</span>
                  <span>${cr !== null ? `${cr.toFixed(1)}% cache` : '--'}</span>
                </div>
              </button>`;
            }).join('');
      mList.querySelectorAll('[data-fv]').forEach((b) => {
        b.addEventListener('click', () => toggleTaFilter(b.getAttribute('data-fk'), b.getAttribute('data-fv')));
      });
    }

    // 5. Scenarios list
    const sList = panel.querySelector('#t3lui-ta-scenario-list');
    if (sList) {
      const totalMetric = vm.scenarios.reduce((acc, s) => acc + A.getMetricValue(s, ui.metric), 0) || 1;
      const scenColors = {
        tools: 'var(--t3lui-ta-c1)',
        subagent: 'var(--t3lui-ta-c2)',
        chat: 'var(--t3lui-ta-c3)',
        planning: 'var(--t3lui-ta-c4)',
        memory: 'var(--t3lui-ta-c5)',
        internal: 'var(--t3lui-ta-c6)'
      };
      sList.innerHTML =
        vm.scenarios.length === 0
          ? `<div class="t3lui-ta-sub">${esc(ta.noData)}</div>`
          : vm.scenarios.map((sc) => {
              const mv = A.getMetricValue(sc, ui.metric);
              const sharePct = (mv / totalMetric) * 100;
              const cr = A.calcCacheRate(sc);
              const meta = ta.scenarios[sc.key] || { label: sc.key, desc: '' };
              const active = ui.filters.scenario === sc.key;
              return `<button type="button" class="t3lui-ta-row-btn ${active ? 'is-active' : ''}" data-sc="${esc(sc.key)}">
                <div class="t3lui-ta-row-top">
                  <span class="t3lui-ta-row-name"><span class="t3lui-ta-swatch" style="background:${scenColors[sc.key] || 'var(--t3lui-ta-c6)'}"></span>${esc(meta.label)}</span>
                  <span class="t3lui-ta-row-vals">
                    <span>${esc(fmtMoney(sc.cost))}</span>
                    <span style="color:var(--t3lui-fg-muted)">${sharePct.toFixed(1)}%</span>
                  </span>
                </div>
                <div class="t3lui-ta-row-bar"><div style="width:${sharePct.toFixed(1)}%;height:100%;background:${scenColors[sc.key] || 'var(--t3lui-ta-c6)'}"></div></div>
                <div class="t3lui-ta-row-sub">
                  <span>${esc(meta.desc)}</span>
                  <span>${sc.calls} ${esc(ta.callsUnit)}${cr !== null ? ` · ${cr.toFixed(1)}%` : ''}</span>
                </div>
              </button>`;
            }).join('');
      sList.querySelectorAll('[data-sc]').forEach((b) => {
        b.addEventListener('click', () => toggleTaFilter('scenario', b.getAttribute('data-sc')));
      });
    }

    // 6. Explorer
    renderAnalyticsExplorerOnly();

    if (state.pendingRestoreScrollTop > 0) {
      panel.scrollTop = state.pendingRestoreScrollTop;
      state.pendingRestoreScrollTop = 0;
    }
  }

  function syncSettingsAnalyticsMount() {
    if (!A || config.enabled === false || config.modules?.tokenAnalytics === false) {
      document.getElementById(TA_NAV_SECTION_ID)?.remove();
      document.getElementById(TA_PANEL_ID)?.remove();
      hideTaTooltip();
      state.analyticsActive = false;
      return;
    }

    const nav = findSettingsNav();
    if (!nav) {
      if (state.analyticsActive) {
        state.analyticsActive = false;
        hideTaTooltip();
      }
      return;
    }

    const firstSectionBtn = nav.querySelector('[data-settings-section]');
    const firstGroupRole = firstSectionBtn?.closest?.('[role="group"]');
    const firstGroupWrap = firstGroupRole?.parentElement;
    const navGroupsRoot = firstGroupWrap?.parentElement;
    if (!firstSectionBtn || !firstGroupWrap || !navGroupsRoot) {
      document.getElementById(TA_NAV_SECTION_ID)?.remove();
      return;
    }

    if (nav.dataset.t3luiBound !== '1') {
      nav.dataset.t3luiBound = '1';
      nav.addEventListener('click', (e) => {
        if (e.target.closest?.('[data-settings-section]')) {
          setAnalyticsActive(false);
        }
      });
      const searchBox = nav.querySelector('input[role="combobox"]');
      searchBox?.addEventListener('input', () => {
        if (state.analyticsActive) setAnalyticsActive(false);
      });
    }

    let sectionEl = document.getElementById(TA_NAV_SECTION_ID);
    const tr = t();
    if (!sectionEl) {
      sectionEl = document.createElement('div');
      sectionEl.id = TA_NAV_SECTION_ID;
      sectionEl.setAttribute('data-t3lui-owned', '1');
      sectionEl.className = firstGroupWrap.className;

      const firstH3 = firstGroupWrap.querySelector('h3');
      const firstUl = firstGroupRole.querySelector('ul');
      const firstLi = firstSectionBtn.closest('li');

      const heading = document.createElement('h3');
      heading.id = 't3lui-settings-nav-ext';
      heading.className = (firstH3?.className || '').replace(/\bsr-only\b/g, '').trim();
      heading.textContent = tr.localExtGroup;

      const groupDiv = document.createElement('div');
      groupDiv.setAttribute('role', 'group');
      groupDiv.setAttribute('aria-labelledby', heading.id);

      const ul = document.createElement('ul');
      if (firstUl?.className) ul.className = firstUl.className;

      const li = document.createElement('li');
      if (firstLi?.className) li.className = firstLi.className;

      const btn = document.createElement('button');
      btn.id = TA_NAV_BTN_ID;
      btn.type = 'button';
      btn.className = firstSectionBtn.className;
      btn.innerHTML = `
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="size-4 shrink-0" style="opacity:0.85">
          <path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>
        </svg>
        <span class="truncate">${esc(tr.tokenNavTitle)}</span>
      `;
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setAnalyticsActive(true);
      });

      li.appendChild(btn);
      ul.appendChild(li);
      groupDiv.appendChild(ul);
      sectionEl.appendChild(heading);
      sectionEl.appendChild(groupDiv);
      navGroupsRoot.appendChild(sectionEl);
    } else {
      if (sectionEl.parentElement !== navGroupsRoot) {
        navGroupsRoot.appendChild(sectionEl);
      }
      const h = sectionEl.querySelector('#t3lui-settings-nav-ext');
      const span = sectionEl.querySelector(`#${TA_NAV_BTN_ID} span.truncate`);
      if (h && h.textContent !== tr.localExtGroup) h.textContent = tr.localExtGroup;
      if (span && span.textContent !== tr.tokenNavTitle) span.textContent = tr.tokenNavTitle;
    }

    ensureAnalyticsPanelSkeleton();

    if (state.pendingOpenAnalytics && Date.now() < state.pendingOpenAnalytics) {
      state.pendingOpenAnalytics = 0;
      setAnalyticsActive(true);
    } else {
      nav.classList.toggle('t3lui-ta-nav-active', state.analyticsActive);
    }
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
    syncSettingsAnalyticsMount();
    renderAnalyticsForecastOnly();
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
        if (config.modules?.tokenAnalytics !== false) {
          syncSettingsAnalyticsMount();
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
    if (resumeCleanupTimer) clearTimeout(resumeCleanupTimer);
    document.getElementById(SIDEBAR_WRAP_ID)?.remove();
    document.getElementById(HEADER_PILL_ID)?.remove();
    document.getElementById(TELEMETRY_WRAP_ID)?.remove();
    document.getElementById(TA_NAV_SECTION_ID)?.remove();
    document.getElementById(TA_PANEL_ID)?.remove();
    document.getElementById(TA_TOOLTIP_ID)?.remove();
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
    hasTelemetry: Boolean(getMergedTelemetry()),
    hasAnalyticsNav: Boolean(document.getElementById(TA_NAV_BTN_ID)),
    analyticsActive: state.analyticsActive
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
