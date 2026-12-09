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
  let disposed = false;
  let cachedRegistry = null;
  let lastRegistryScanAt = 0;

  let state = {
    threadId: null,
    lastEnvId: null,
    accounts: [],
    localQuotaAccounts: [],
    localQuotaPending: null,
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
    // Frontend timing fallback for drivers without native response timing.
    streamTracker: {
      active: false,
      runId: null,
      startedAt: 0,
      firstChunkAt: 0,
      initialChars: 0,
      latestChars: 0,
      lastResult: null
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
      resetCredits: '重置卡',
      resetCreditsCount: (count) => `剩余 ${count} 张`,
      resetCreditsScope: 'Codex 额度',
      resetCreditsExpiry: (date) => `最早 ${date} 到期`,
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
      refreshRequested: '已读取额度',
      refreshPartial: '已更新部分额度',
      refreshFailed: '暂未取到新额度',
      streamEstimateHint: '根据本地记录的输出和耗时估算',
      ttftEstimateHint: '根据本地记录的首段响应估算',
      firstCallTtft: '首调用 TTFT',
      firstCallTtftHint: '本轮第一次模型调用的首 Token 等待时间',
      firstVisibleResponse: '首段可见响应',
      firstVisibleResponseHint: '从本轮开始到本机记录首段可见消息的时间',
      cumulativeGeneration: '累计生成',
      openUsage: '原生用量',
      openAnalytics: 'Token 统计',
      localExtGroup: '本地扩展',
      tokenNavTitle: 'Token 统计',
      noQuota: '等待读取订阅额度…',
      paceOver: (rem, timeRem) => `消耗偏快：剩余 ${rem}%，低于窗口剩余时间 ${timeRem}%（竖线为匀速基准位）`,
      paceEven: (rem, timeRem) => `进度均衡：剩余 ${rem}%，与窗口剩余时间 ${timeRem}% 基本一致`,
      paceUnder: (rem, timeRem) => `消耗偏慢：剩余 ${rem}%，高于窗口剩余时间 ${timeRem}%（余量充足）`,
      paceIdleFull: (rem) => `满额待机：剩余 ${rem}%（首次使用后开始重置计时）`,
      quotaFullIdle: '满额 · 首次使用后开始计时',
      quotaResetUnknown: '暂未返回重置时间',
      quotaResetPending: '等待新额度',
      quotaLocalSource: '本机 CLI',
      quotaCached: '缓存 · 非实时',
      quotaMonthly: '月限额',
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
      contextDelta: '上下文变化',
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
        metricGuideTitle: '统计口径说明',
        metricHints: {
          cost: '采用用量记录中的金额，或按模型 API 单价折算。订阅和中转的实际扣费以各自账单为准。',
          total: '全部 Token 总和 = 新输入 + 缓存读 + 缓存写 + 输出',
          weighted: '加权等效 Token = 新输入×1 + 缓存写×1.25 + 缓存读×0.1 + 输出×5（按真实算力与计费权重折算，避免低价缓存读虚高占比）',
          billable: '净新 Token = 新输入 + 缓存写 + 输出（不含缓存读，衡量实际新处理与生成的 Token 量）',
          calls: '模型推理调用总次数'
        },
        range1: '今日',
        range7: '7天',
        range30: '30天',
        range90: '90天',
        range365: '全部',
        providerAll: '全部 Agent',
        refreshBtn: '刷新',
        refreshTitle: '点击增量同步；按住 Shift 点击强制全量重算',
        exportJson: '导出 JSON',
        exportCsv: '导出 CSV',
        copySummary: '复制摘要',
        copied: '已复制',
        filtersLbl: '联动筛选：',
        filtersEmpty: '暂无筛选（点击热力图日期、模型、配额池、场景或项目即可全页联动过滤）',
        clearFilters: '清除全部',
        tabOverview: '概览',
        tabRequests: '请求',
        tabSessions: '会话',
        tabContext: '上下文',
        kpiSessionCount: '会话数',
        kpiCost: 'API 等效费用',
        kpiTokens: 'TOKEN',
        kpiCache: '缓存读取',
        kpiActiveDur: '活跃时长',
        kpiSessions: '会话与调用规模',
        kpiPerf: '推理效率与思考占比',
        kpiForecast: '订阅额度与燃尽预测',
        medianP90: (m, p) => `中位 ${m} · p90 ${p}`,
        cacheHitRateSub: (pct) => `命中率 ${pct}`,
        avgDaily: '日均',
        monthlyEst: (v) => `月估算 ${v}`,
        blendedPer1M: (v) => `均价 ${v}/1M`,
        perSessionAvg: (v) => `均会话 ${v}`,
        activeDays: (d) => `${d} 个活跃日`,
        cacheSaved: (v) => `省 ${v}`,
        lowCacheTip: '缓存命中偏低，建议复用前缀上下文',
        unpriced: (n) => `${n} 次缺定价`,
        estimatedPrices: (n) => `${n} 次按参考模型估算`,
        reviewPriceUnknown: 'Codex 自动审查记录缺少可核实的计费信息',
        reviewPending: (n) => `${n} 次审查费用待确认`,
        providerSplitTitle: 'Agent 消耗占比',
        providerAllChip: '全部',
        projTopTitle: '项目消耗',
        projTopDesc: '点击项目条即可全页联动筛选',
        matrixTitle: '按时段',
        matrixDesc: '星期 × 24 小时活跃热力分布',
        topSessTitle: '最耗会话',
        topSessDesc: '点击直达会话页展开详情',
        topModeTokens: 'Token',
        topModeCost: '费用',
        topModeActive: '活跃',
        shapeTitle: '会话形态',
        shapeMsgs: '消息',
        shapeDur: '时长',
        shapeTools: '工具调用',
        skillsTitle: '常用 SKILLS',
        skillsEmpty: '这段时间没有调用 skill。',
        toolsTitle: 'TOOL 使用',
        toolsEmpty: '当前筛选区间暂无本地工具调用记录',
        toolCatNames: { bash: '终端 / Bash', file: '文件读写', search: '搜索检索', agent: '规划 / 协作', other: '其他' },
        ctxPeakKpi: '单次峰值上下文',
        ctxMedianP90Kpi: '上下文中位 / P90',
        ctxCacheHealthKpi: '缓存命中率',
        ctxHeavyKpi: '重度上下文会话 (≥100K)',
        ctxScaleDistTitle: '单次上下文规模分布',
        ctxCacheDistTitle: '会话缓存命中率分布',
        ctxHeaviestTitle: '最大上下文会话 Top 10',
        ctxLowCacheTitle: '低缓存预警会话 (<80%)',
        ctxNoLowCache: '当前筛选下暂无低于 80% 缓存率的会话',
        dailyTitle: '近半年活跃度',
        barsCardTitle: '消耗趋势',
        mixTitle: 'Token 构成',
        mixTotal: '总 Token',
        mixOutput: '回复输出',
        quotaCached: '缓存读数',
        syncStale: '上次同步',
        hourlyCardTitle: '24 小时编码分布',
        hourlyCardDesc: '洞察个人高频开发时段与夜间编码比例',
        blocksCardTitle: '当前 5 小时窗口',
        blocksCardDesc: '仅展示已获取订阅额度的 Agent。暂无本地用量时，显示剩余额度和重置时间。',
        modeHeatmap: '贡献网格',
        modeBars: '每日趋势',
        modeHourly: '24h 热力',
        modeBlocks: '5h 用量窗口',
        trend14d: '14 天',
        trend30d: '30 天',
        trendMonthly: '按月',
        hourlyBars: '24h 柱图',
        hourlyMatrix: '7×24 矩阵',
        peakHourLbl: (h) => `峰值 ${h}:00`,
        peakDayLbl: (d) => `最忙周${d}`,
        nightShareLbl: (p) => `深夜(22-06) ${p}%`,
        vitalityTitle: '所选日期活力值',
        vitalityScoreLbl: '活力指数',
        vitalityFilteredTag: '已筛选 ×',
        vitalityTodayTag: '今日',
        vitalityLatestTag: '最近活跃',
        vitalityNoActivity: '当日无编码调用记录',
        vitalityTiers: { idle: '休眠', light: '轻度', steady: '稳定', high: '高能', peak: '爆发' },
        vitalityVsAvg: (pct) => (pct >= 0 ? `较近半年日均 +${pct}%` : `较近半年日均 ${pct}%`),
        vitalityHours: (h) => `${h}h 跨度`,
        vitalityTopModel: '主力模型',
        streakCurrent: (d) => `当前连击 ${d} 天`,
        streakLongest: (d) => `最长 ${d} 天`,
        streakActive: (a, b) => `活跃 ${a}/${b} 天`,
        streakPeak: (d) => `峰值 ${d}`,
        blocksEmpty: '当前筛选下没有进行中的窗口',
        blockQuota: '订阅额度',
        blockNoLocalUsage: '暂无进行中的本地用量窗口',
        blockQuotaReset: (time) => `${time} 重置`,
        blockQuotaResetUnknown: '未返回重置时间',
        blockQuotaResetPending: '等待额度更新',
        blockHistory: '近 14 天历史窗口',
        blockCost: 'API 等效费用',
        blockCostPartial: 'API 等效费用',
        blockCostUnknown: '费用未知',
        blockCostByModel: '按模型折算',
        blockCostOtherModels: (n) => `其他 ${n} 个模型`,
        blockCostFastNote: (n) => `含 ${n} 次快速模式 (Priority) 阶梯计费`,
        blockCostNote: '依据用量记录中的金额或公开 API 费率计算，实际扣费以账单为准。',
        blockCostUnpricedTip: '其他模型缺少可匹配的单价或实际模型信息。可在 T3 原生用量页设置自定义单价或别名。',
        blockActive: '进行中',
        blockDone: '已结束',
        blockRemain: (m) => `余 ${m}`,
        less: '少',
        more: '多',
        dowLabels: ['一', '二', '三', '四', '五', '六', '日'],
        modelTitle: '模型用量排行',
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
        colCache: '缓存率',
        colRecent: '最近活跃',
        subagentBadge: '子 Agent',
        expandChildren: (n) => `${n} 子轨迹`,
        pageInfo: (start, end, total, p, pages) => `第 ${start}–${end} 条，共 ${total} 条（第 ${p} / ${pages} 页）`,
        prevPage: '上一页',
        nextPage: '下一页',
        detailJump: '跳转对话 ↗',
        detailFilterProj: '筛选此项目',
        detailCopyId: '复制会话 ID',
        detailAvgCallCost: '均次费用',
        detailSaved: '缓存节省',
        detailActiveDays: '活跃天数',
        detailDuration: '跨度',
        detailModels: '模型分布',
        detailScenarios: '场景标签',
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
      resetCredits: 'Reset Credits',
      resetCreditsCount: (count) => `${count} left`,
      resetCreditsScope: 'Codex limits',
      resetCreditsExpiry: (date) => `First expiry ${date}`,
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
      refreshRequested: 'Quotas read',
      refreshPartial: 'Some quotas updated',
      refreshFailed: 'No new quota readings',
      streamEstimateHint: 'Estimated from locally recorded output and timing',
      ttftEstimateHint: 'Estimated from the first locally recorded response',
      firstCallTtft: 'First call TTFT',
      firstCallTtftHint: 'Time to first token for the first model call in this turn',
      firstVisibleResponse: 'First visible reply',
      firstVisibleResponseHint: 'Time until the first visible reply was recorded for this turn',
      cumulativeGeneration: 'Total generation',
      openUsage: 'Native Usage',
      openAnalytics: 'Token Stats',
      localExtGroup: 'Local Extensions',
      tokenNavTitle: 'Token Analytics',
      noQuota: 'Waiting for quota data…',
      paceOver: (rem, timeRem) => `Over pace: ${rem}% left vs ${timeRem}% of window left (line marks uniform pace)`,
      paceEven: (rem, timeRem) => `On pace: ${rem}% left matches ${timeRem}% of window left`,
      paceUnder: (rem, timeRem) => `Under pace: ${rem}% left vs ${timeRem}% of window left (headroom available)`,
      paceIdleFull: (rem) => `Full & ready: ${rem}% left (reset timer starts on first use)`,
      quotaFullIdle: 'Full · timer starts on first use',
      quotaResetUnknown: 'Reset time unavailable',
      quotaResetPending: 'Waiting for the next reading',
      quotaLocalSource: 'Local CLI',
      quotaCached: 'Cached reading',
      quotaMonthly: 'Monthly',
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
      contextDelta: 'Context Change',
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
        metricGuideTitle: 'Metric Definitions',
        metricHints: {
          cost: 'API-equivalent cost calculated from local model pricing rates (including cache discounts & writes)',
          total: 'Total Tokens = Uncached Input + Cache Read + Cache Write + Output',
          weighted: 'Weighted Tokens = Input×1 + CacheWrite×1.25 + CacheRead×0.1 + Output×5 (weights real compute & billing impact, preventing cheap cache reads from skewing share)',
          billable: 'Net New Tokens = Input + Cache Write + Output (excludes cache reads; measures newly processed & generated tokens)',
          calls: 'Total model inference calls'
        },
        range1: 'Today',
        range7: '7d',
        range30: '30d',
        range90: '90d',
        range365: 'All',
        providerAll: 'All Agents',
        refreshBtn: 'Refresh',
        refreshTitle: 'Click for incremental sync; Shift+Click to rebuild full index',
        exportJson: 'JSON',
        exportCsv: 'CSV',
        copySummary: 'Copy Summary',
        copied: 'Copied',
        filtersLbl: 'Active filters:',
        filtersEmpty: 'None (click a date cell, model, pool, scenario, or project to cross-filter)',
        clearFilters: 'Clear all',
        tabOverview: 'Overview',
        tabRequests: 'Requests',
        tabSessions: 'Sessions',
        tabContext: 'Context',
        kpiSessionCount: 'Sessions',
        kpiCost: 'API-Equivalent Cost',
        kpiTokens: 'TOKENS',
        kpiCache: 'Cache Read',
        kpiActiveDur: 'Active Time',
        kpiSessions: 'Sessions & Call Volume',
        kpiPerf: 'Throughput & Reasoning',
        kpiForecast: 'Quotas & Burn Forecast',
        medianP90: (m, p) => `Med ${m} · p90 ${p}`,
        cacheHitRateSub: (pct) => `Hit ${pct}`,
        avgDaily: 'Avg/day',
        monthlyEst: (v) => `Est. ${v}/mo`,
        blendedPer1M: (v) => `${v}/1M tok`,
        perSessionAvg: (v) => `${v}/session`,
        activeDays: (d) => `${d} active days`,
        cacheSaved: (v) => `Saved ${v}`,
        lowCacheTip: 'Cache hit rate below 80%; check prefix stability',
        unpriced: (n) => `${n} unpriced`,
        estimatedPrices: (n) => `${n} estimated using a reference model`,
        reviewPriceUnknown: 'Codex auto-review records lack verifiable billing information',
        reviewPending: (n) => `${n} review costs pending`,
        providerSplitTitle: 'Agent Share',
        providerAllChip: 'All',
        projTopTitle: 'Projects',
        projTopDesc: 'Click any project bar to cross-filter',
        matrixTitle: 'By Hour & Weekday',
        matrixDesc: 'Mon–Sun × 24h activity heatmap',
        topSessTitle: 'Top Sessions',
        topSessDesc: 'Click a row to inspect in Sessions tab',
        topModeTokens: 'Tokens',
        topModeCost: 'Cost',
        topModeActive: 'Active',
        shapeTitle: 'Session Shape',
        shapeMsgs: 'Messages',
        shapeDur: 'Duration',
        shapeTools: 'Tool Calls',
        skillsTitle: 'Top Skills',
        skillsEmpty: 'No skill invocations recorded in this range.',
        toolsTitle: 'Tool Usage',
        toolsEmpty: 'No tool calls recorded for the current filter.',
        toolCatNames: { bash: 'Bash / Shell', file: 'Files', search: 'Search', agent: 'Plan / Agent', other: 'Other' },
        ctxPeakKpi: 'Peak Context / Call',
        ctxMedianP90Kpi: 'Context Median / P90',
        ctxCacheHealthKpi: 'Cache Hit Rate',
        ctxHeavyKpi: 'Heavy Context (≥100K)',
        ctxScaleDistTitle: 'Prompt Context Scale Distribution',
        ctxCacheDistTitle: 'Session Cache Hit Distribution',
        ctxHeaviestTitle: 'Heaviest Context Sessions (Top 10)',
        ctxLowCacheTitle: 'Low-Cache Warning Sessions (<80%)',
        ctxNoLowCache: 'No sessions below 80% cache hit rate',
        dailyTitle: 'Activity Over 6 Months',
        barsCardTitle: 'Usage Trend',
        mixTitle: 'Token Breakdown',
        mixTotal: 'Total tokens',
        mixOutput: 'Response',
        quotaCached: 'Cached readings',
        syncStale: 'Last sync',
        hourlyCardTitle: '24-Hour Coding Distribution',
        hourlyCardDesc: 'Hourly activity distribution and late-night share',
        blocksCardTitle: 'Current 5-Hour Windows',
        blocksCardDesc: 'Shows agents with reported subscription quotas. When local usage is unavailable, shows the remaining quota and reset time.',
        modeHeatmap: 'Heatmap',
        modeBars: 'Daily Bars',
        modeHourly: '24h Heat',
        modeBlocks: '5h Blocks',
        trend14d: '14d',
        trend30d: '30d',
        trendMonthly: 'Monthly',
        hourlyBars: '24h Bars',
        hourlyMatrix: '7×24 Matrix',
        peakHourLbl: (h) => `Peak ${h}:00`,
        peakDayLbl: (d) => `Top ${d}`,
        nightShareLbl: (p) => `Night(22-06) ${p}%`,
        vitalityTitle: 'Selected Day Vitality',
        vitalityScoreLbl: 'Vitality',
        vitalityFilteredTag: 'Filtered ×',
        vitalityTodayTag: 'Today',
        vitalityLatestTag: 'Latest Active',
        vitalityNoActivity: 'No calls recorded on this date',
        vitalityTiers: { idle: 'Idle', light: 'Light', steady: 'Steady', high: 'High', peak: 'Peak' },
        vitalityVsAvg: (pct) => (pct >= 0 ? `+${pct}% vs 6m avg` : `${pct}% vs 6m avg`),
        vitalityHours: (h) => `${h}h span`,
        vitalityTopModel: 'Top Model',
        streakCurrent: (d) => `Current ${d}d streak`,
        streakLongest: (d) => `Best ${d}d`,
        streakActive: (a, b) => `${a}/${b} active days`,
        streakPeak: (d) => `Peak ${d}`,
        blocksEmpty: 'No active windows for this selection',
        blockQuota: 'Subscription quota',
        blockNoLocalUsage: 'No active local usage window',
        blockQuotaReset: (time) => `Resets ${time}`,
        blockQuotaResetUnknown: 'Reset time unavailable',
        blockQuotaResetPending: 'Waiting for quota update',
        blockHistory: 'Past windows · Last 14 days',
        blockCost: 'API-equivalent cost',
        blockCostPartial: 'API-equivalent cost',
        blockCostUnknown: 'Cost unknown',
        blockCostByModel: 'Cost by model',
        blockCostOtherModels: (n) => `${n} other models`,
        blockCostFastNote: (n) => `Includes ${n} fast (Priority) tiered call(s)`,
        blockCostNote: 'Uses reported usage amounts or public API rates. See your bill for actual charges.',
        blockCostUnpricedTip: 'Other models lack a matching rate or served model. Set custom prices or aliases in T3’s Usage settings.',
        blockActive: 'Live',
        blockDone: 'Ended',
        blockRemain: (m) => `${m} left`,
        less: 'Less',
        more: 'More',
        dowLabels: ['M', 'T', 'W', 'T', 'F', 'S', 'S'],
        modelTitle: 'Model Usage Ranking',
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
        colCache: 'Cache %',
        colRecent: 'Last Active',
        subagentBadge: 'Subagent',
        expandChildren: (n) => `${n} subtraces`,
        pageInfo: (start, end, total, p, pages) => `${start}–${end} of ${total} (Page ${p}/${pages})`,
        prevPage: 'Prev',
        nextPage: 'Next',
        detailJump: 'Open Thread ↗',
        detailFilterProj: 'Filter Project',
        detailCopyId: 'Copy ID',
        detailAvgCallCost: 'Avg/Call',
        detailSaved: 'Saved',
        detailActiveDays: 'Active Days',
        detailDuration: 'Span',
        detailModels: 'Models',
        detailScenarios: 'Scenarios',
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

  function extractActiveEnvIdFromUrl() {
    const { hash, pathname } = window.location;
    const route = hash.startsWith('#/') ? hash.slice(1).split(/[?#]/, 1)[0] : pathname;
    const ids = route.match(UUID_RE);
    return ids?.length >= 2 ? ids[ids.length - 2] : ids?.length === 1 ? ids[0] : null;
  }

  function findConnectedEnvironmentId() {
    if (state.lastEnvId) return state.lastEnvId;
    const urlEnv = extractActiveEnvIdFromUrl();
    if (urlEnv) return urlEnv;
    try {
      const reg = findAtomRegistry();
      for (const [atom, node] of reg?.getNodes() ?? []) {
        if (!String(atom?.label || '').startsWith('environment-presentations')) continue;
        const presentations = node.value();
        if (!(presentations instanceof Map)) continue;
        for (const [id, env] of presentations) {
          if (env?.connection?.phase === 'connected') return id;
        }
        for (const id of presentations.keys()) return id;
      }
    } catch {
      // ignore
    }
    return null;
  }

  function jumpToT3Thread(threadId) {
    if (!threadId) return;
    const envId = findConnectedEnvironmentId();
    if (!envId) return;
    setAnalyticsActive(false);
    const targetPath = `/${encodeURIComponent(envId)}/${encodeURIComponent(threadId)}`;
    if (window.location.hash.startsWith('#/')) {
      window.location.hash = targetPath;
      return;
    }
    try {
      window.history.pushState({}, '', targetPath);
      window.dispatchEvent(new PopStateEvent('popstate'));
    } catch {
      // ignore
    }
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
    const context = state.telemetry?.context;
    if (context?.driver === 'codex' || context?.driver === 'antigravity') {
      tr.active = false;
      tr.lastResult = null;
      return;
    }
    const isNowStreaming = detectStreamingState();
    if (!isNowStreaming && !tr.active) return;
    const runId = context?.isRunning ? context.lastRunId ?? null : null;
    const chars = countAssistantChars();
    const now = performance.now();

    if (isNowStreaming && (!tr.active || (runId && tr.runId && runId !== tr.runId))) {
      tr.active = true;
      tr.runId = runId;
      tr.startedAt = now;
      tr.firstChunkAt = 0;
      tr.initialChars = chars;
      tr.latestChars = chars;
      tr.lastResult = null;
    } else if (isNowStreaming) {
      tr.runId ??= runId;
      if (chars > tr.initialChars && tr.firstChunkAt === 0) {
        tr.firstChunkAt = now;
      }
      if (chars > tr.latestChars) {
        tr.latestChars = chars;
      }
    } else {
      tr.active = false;
      const totalSec = Math.max(0.05, (now - tr.startedAt) / 1000);
      const ttftSec = tr.firstChunkAt > tr.startedAt ? (tr.firstChunkAt - tr.startedAt) / 1000 : null;
      const streamSec = tr.firstChunkAt > 0 ? Math.max(0.05, (now - tr.firstChunkAt) / 1000) : null;
      const deltaChars = Math.max(0, chars - tr.initialChars);
      // Rough token estimate (~3 chars/tok mixed zh/en) ONLY used when backend lacks stream speed
      const estTok = deltaChars > 10 ? deltaChars / 3.0 : 0;
      tr.lastResult = {
        threadId: state.threadId,
        runId: tr.runId,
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

  function formatPaceTooltip(pace, pctVal, tr) {
    if (!pace) return '';
    const remStr = Number.isFinite(Number(pctVal)) ? String(Math.round(Number(pctVal))) : '0';
    if (pace.idleFull) return tr.paceIdleFull(remStr);
    const timeStr = String(pace.timeRemainingPctRound ?? Math.round(pace.timeRemainingPct || 0));
    if (pace.status === 'over') return tr.paceOver(remStr, timeStr);
    if (pace.status === 'under') return tr.paceUnder(remStr, timeStr);
    return tr.paceEven(remStr, timeStr);
  }

  function renderPaceIconHtml(pace, pctVal, tr, size = 12) {
    if (!pace) return '';
    const titleText = formatPaceTooltip(pace, pctVal, tr);
    let pathHtml = '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>';
    if (pace.status === 'under') {
      pathHtml = '<path d="M16 17h6v-6"/><path d="m22 17-8.5-8.5-5 5L2 7"/>';
    } else if (pace.status === 'over') {
      pathHtml = '<path d="M16 7h6v6"/><path d="m22 7-8.5 8.5-5-5L2 17"/>';
    }
    return `<span class="t3lui-qb-pace-icon" data-pace="${esc(pace.status)}" data-severity="${esc(pace.severity || 'normal')}" title="${esc(titleText)}" aria-label="${esc(titleText)}"><svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${pathHtml}</svg></span>`;
  }

  function renderQuotaTrackHtml(pctVal, level, pace, ariaLabel = '', surfaceVar = '--t3lui-popover') {
    const safePct = Number.isFinite(Number(pctVal)) ? Math.max(0, Math.min(100, Number(pctVal))) : 0;
    const markerLeft = pace?.showMarker
      ? `clamp(3px, ${pace.timeRemainingPct.toFixed(1)}%, calc(100% - 3px))`
      : '';
    return `<div class="t3lui-qb-track"${ariaLabel ? ` role="progressbar" aria-label="${esc(ariaLabel)}" aria-valuenow="${safePct}"` : ''}>
      <div class="t3lui-qb-track-clip"><div class="t3lui-qb-fill" data-level="${level}" style="width:${safePct}%"></div></div>
      ${pace?.showMarker ? `<span class="t3lui-qb-pace-tick" data-pace="${esc(pace.status)}" style="left:${markerLeft};--t3lui-tick-bg:var(${surfaceVar})" aria-hidden="true"></span>` : ''}
    </div>`;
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

  function findNativeAsset(prefix) {
    return [...document.querySelectorAll('link[rel="modulepreload"]')]
      .map((el) => new URL(el.href))
      .find((url) => url.protocol === location.protocol && url.host === location.host &&
        url.pathname.startsWith(`/assets/${prefix}-`) && url.pathname.endsWith('.js'))?.href;
  }

  let nativeQuotaHooksPromise = null;
  async function findNativeQuotaHooks() {
    if (nativeQuotaHooksPromise) return nativeQuotaHooksPromise;
    nativeQuotaHooksPromise = (async () => {
      const links = [...document.querySelectorAll('link[rel="modulepreload"]')]
        .map((el) => new URL(el.href))
        .filter((url) => url.protocol === location.protocol && url.host === location.host &&
          url.pathname.startsWith('/assets/') && url.pathname.endsWith('.js'));
      const orderUrls = (preferred) => {
        const seen = new Set();
        const out = [];
        for (const prefix of preferred) {
          for (const u of links) {
            if (u.pathname.startsWith(`/assets/${prefix}-`) && !seen.has(u.href)) {
              seen.add(u.href);
              out.push(u.href);
            }
          }
        }
        for (const u of links) {
          if (!seen.has(u.href)) out.push(u.href);
        }
        return out;
      };
      const isServer = (value) =>
        value?.refreshProviders?.label === 'environment-data:server:refresh-providers' &&
        typeof value.refreshProviders.run === 'function';
      let server = null;
      for (const href of orderUrls(['themePalette', 'runtime', '_chat.usage'])) {
        try {
          const mod = await import(href);
          const found = Object.values(mod).find(isServer);
          if (found) { server = found; break; }
        } catch {
          // ignore unloadable chunk
        }
      }

      return { server };
    })();
    const result = await nativeQuotaHooksPromise;
    if (!result.server) nativeQuotaHooksPromise = null;
    return result;
  }

  async function refreshProviderQuotas() {
    if (state.quotaRefresh === 'pending') return;
    const localRead = state.localQuotaPending;
    state.quotaRefresh = 'pending';
    quotaPopover.refreshIfOpen();
    try {
      await localRead;
      const result = await daemonFetch('/api/quota', { method: 'POST', signal: AbortSignal.timeout(35_000) });
      state.localQuotaAccounts = result.accounts;
      state.quotaRefresh = result.freshCount === 0 ? 'failed' : result.freshCount === result.sourceCount ? 'requested' : 'partial';
    } catch {
      state.quotaRefresh = 'failed';
    }
    applyQuotaAccounts();
    renderAll();
  }

  function quotaRefreshMessage(tr) {
    return {
      pending: tr.refreshing,
      requested: tr.refreshRequested,
      partial: tr.refreshPartial,
      failed: tr.refreshFailed
    }[state.quotaRefresh] || '';
  }

  function renderQuotaWindows(windows, { name, tr, now, locale, grouped = false }) {
    const warning = config.quota?.warnThresholdPct ?? 25;
    const critical = config.quota?.critThresholdPct ?? 10;
    const formatPct = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
    return windows.map((window) => {
      const pct = window.remainingPctExact ?? window.remainingPct;
      const pace = Q.computeWindowPace(window, now);
      const level = Q.levelOfRemaining(pct, warning, critical);
      const standardLabel = { weekly: tr.weekly, '5h': tr.fiveHour, monthly: tr.quotaMonthly }[window.span];
      const label = (grouped || window.pool === 'default') && standardLabel ? standardLabel : window.label || window.id;
      const resetTime = window.resetMs > now
        ? new Intl.DateTimeFormat(locale, {
            ...(window.span === '5h' ? {} : { month: '2-digit', day: '2-digit' }),
            hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
          }).format(window.resetMs)
        : '';
      const reset = resetTime
        ? `${Q.formatResetCountdown(window.resetMs, now, isZh())}${tr.resetSuffix}`
        : window.resetMs ? tr.quotaResetPending : pct >= 99.5 ? tr.quotaFullIdle : tr.quotaResetUnknown;
      return `<div class="t3lui-pop-win">
        <div class="t3lui-pop-win-head">
          <span class="t3lui-qb-label" title="${esc(label)}">${esc(label)}</span>
          <span class="t3lui-qb-pct" data-level="${level}">${esc(formatPct.format(pct / 100))}${renderPaceIconHtml(pace, pct, tr, 12)}</span>
        </div>
        ${renderQuotaTrackHtml(pct, level, pace, `${name} ${label}`, '--t3lui-popover')}
        <div class="t3lui-pop-win-meta"><span>${esc(reset)}</span>${resetTime ? `<span>${esc(resetTime)}</span>` : ''}</div>
      </div>`;
    }).join('');
  }

  function renderQuotaAccountBody(account, tr, now, locale) {
    const isModelAccount = account.driver === 'antigravity';
    const currentModelPool = state.activeDriver === 'antigravity' && state.primaryAccount?.id === account.id
      ? Q.modelToAntigravityPool(state.activeModel)
      : null;
    const names = { gemini: 'Gemini', '3p': 'Claude / GPT', claude: 'Claude', gpt: 'GPT', argon: 'Argon' };
    const content = isModelAccount ? Q.groupAntigravityQuotaWindows(account.windows).map(({ pool, windows }) => {
      const current = pool === currentModelPool ||
        (pool === '3p' && (currentModelPool === 'claude' || currentModelPool === 'gpt'));
      const name = names[pool] || tr.otherModels;
      return `<section class="t3lui-pop-quota-group">
        <div class="t3lui-pop-quota-group-head">
          <strong>${esc(name)}</strong>
          ${current ? `<span class="t3lui-pop-tag">${esc(tr.activeTag)}</span>` : ''}
        </div>
        <div class="t3lui-pop-win-list">${renderQuotaWindows(windows, { name, tr, now, locale, grouped: true })}</div>
      </section>`;
    }).join('') : `<div class="t3lui-pop-win-list">${renderQuotaWindows(Q.orderQuotaWindows(account.windows), {
      name: account.displayName, tr, now, locale
    })}</div>`;
    const updatedAt = Q.parseResetMs(account.updatedAt);
    const stale = account.stale || account.unavailableReason;
    const source = stale ? tr.quotaCached
      : account.sourceKind?.endsWith('-cli') ? tr.quotaLocalSource : '';
    const updated = updatedAt ? tr.quotaUpdated(Q.formatQuotaUpdateAge(updatedAt, now, locale)) : '';
    const meta = source || updated ? `<div class="t3lui-pop-quota-meta${stale ? ' is-stale' : ''}">
      <span>${esc(source)}</span>${updated ? `<time datetime="${new Date(updatedAt).toISOString()}">${esc(updated)}</time>` : ''}
    </div>` : '';
    return stale ? meta + content : content + meta;
  }

  function renderQuotaResetCredits(account, tr, now, locale) {
    const credits = account.resetCredits;
    if (!Number.isSafeInteger(credits?.availableCount) || credits.availableCount <= 0) return '';
    const scope = credits.resetType === 'codexRateLimits' ? tr.resetCreditsScope : '';
    const expiry = new Date(credits.nextExpiryMs ?? NaN);
    const expiryLabel = Number.isFinite(expiry.getTime()) ? new Intl.DateTimeFormat(locale, {
      ...(expiry.getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}),
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).format(expiry) : '';
    return `<section class="t3lui-pop-reset-credits" aria-label="${esc(tr.resetCredits)}">
      <div class="t3lui-pop-reset-credits-head">
        <strong>${esc(tr.resetCredits)}</strong>
        <span class="t3lui-pop-reset-credits-count">${esc(tr.resetCreditsCount(credits.availableCount.toLocaleString(locale)))}</span>
      </div>
      ${scope || expiryLabel ? `<div class="t3lui-pop-reset-credits-meta">
        ${scope ? `<span>${esc(scope)}</span>` : ''}
        ${expiryLabel ? `<time datetime="${expiry.toISOString()}">${esc(tr.resetCreditsExpiry(expiryLabel))}</time>` : ''}
      </div>` : ''}
    </section>`;
  }

  function renderQuotaPopover(popEl) {
    const tr = t();
    const now = Date.now();
    const locale = isZh() ? 'zh-CN' : 'en-GB';
    const accounts = state.accounts.filter((a) => Array.isArray(a.windows) && a.windows.length > 0);
    const primaryId = state.primaryAccount?.id || '';
    const isPinnedMode = !config.quota?.autoFollowProvider && Boolean(config.quota?.pinnedProviderId);
    const profile = config.quota?.antigravityProfile;
    const previousScrollTop = popEl.querySelector('.t3lui-pop-accounts')?.scrollTop ?? 0;

    const selectedId = accounts.some((a) => a.id === state.popAccId)
      ? state.popAccId
      : (accounts.find((a) => a.id === primaryId) || accounts[0] || {}).id;
    const tabsHtml = accounts.length > 1
      ? `<div class="t3lui-pop-tabs" role="tablist">${accounts.map((a) => `<button type="button" role="tab" class="t3lui-pop-tab ${a.id === selectedId ? 'is-active' : ''}" aria-selected="${a.id === selectedId}" data-t3lui-acc="${esc(a.id)}" title="${esc(a.displayName)}"><span class="t3lui-pop-tab-dot ${a.id === primaryId ? 'is-live' : ''}"></span><span class="t3lui-pop-tab-txt">${esc(a.displayName)}</span></button>`).join('')}</div>`
      : '';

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
                  (profile && acc.instanceId === profile.instanceId && acc.credentialFingerprint === profile.fingerprint
                    ? profile
                    : null))
                : null;
              return `<div class="t3lui-pop-pane ${acc.id === selectedId ? 'is-shown' : ''}" data-t3lui-pane="${esc(acc.id)}"${acc.id === selectedId ? '' : ' inert'}><div class="t3lui-pop-acc">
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
                ${renderQuotaAccountBody(acc, tr, now, locale)}
              </div>${renderQuotaResetCredits(acc, tr, now, locale)}</div>`;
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
      ${tabsHtml}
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
        </div>
      </div>
    `;

    popEl.querySelector('.t3lui-pop-accounts').scrollTop = previousScrollTop;

    popEl.querySelectorAll('[data-t3lui-acc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-t3lui-acc');
        if (id === state.popAccId) return;
        state.popAccId = id;
        popEl.querySelectorAll('[data-t3lui-acc]').forEach((b) => {
          const on = b.getAttribute('data-t3lui-acc') === id;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-selected', String(on));
        });
        popEl.querySelectorAll('[data-t3lui-pane]').forEach((p) => {
          const on = p.getAttribute('data-t3lui-pane') === id;
          p.classList.toggle('is-shown', on);
          p.inert = !on;
        });
      });
    });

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
    btn.title = acc?.stale || acc?.unavailableReason ? tr.quotaCached : '';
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
    const nowMs = Date.now();
    const rowsHtml = [];
    if (rowA) {
      const lbl = weekly ? tr.weekly : rowA.label || 'Limit';
      const paceA = Q.computeWindowPace ? Q.computeWindowPace(rowA, nowMs) : null;
      const tipA = formatPaceTooltip(paceA, pctA, tr) || lbl;
      rowsHtml.push(`<div class="t3lui-qb-row" title="${esc(tipA)}">
        <span class="t3lui-qb-label">${esc(lbl)}</span>
        ${renderQuotaTrackHtml(pctA, lvlA, paceA, '', '--t3lui-surface')}
        <span class="t3lui-qb-pct" data-level="${lvlA}">${pctA}%${renderPaceIconHtml(paceA, pctA, tr, 11)}</span>
      </div>`);
    }
    if (rowB) {
      const lbl = fiveHour ? tr.fiveHour : rowB.label || 'Short';
      const paceB = Q.computeWindowPace ? Q.computeWindowPace(rowB, nowMs) : null;
      const tipB = formatPaceTooltip(paceB, pctB, tr) || lbl;
      rowsHtml.push(`<div class="t3lui-qb-row" title="${esc(tipB)}">
        <span class="t3lui-qb-label">${esc(lbl)}</span>
        ${renderQuotaTrackHtml(pctB, lvlB, paceB, '', '--t3lui-surface')}
        <span class="t3lui-qb-pct" data-level="${lvlB}">${pctB}%${renderPaceIconHtml(paceB, pctB, tr, 11)}</span>
      </div>`);
    }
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
    const resetLine = resetParts.length
      ? `${resetParts.join(' | ')}${tr.resetSuffix}`
      : (pctA !== null && pctA >= 99.5) || (pctB !== null && pctB >= 99.5)
        ? tr.quotaFullIdle
        : '';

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
    // 挂到标题行容器内（面包屑右侧）。T3 的 header 右侧 padding 区域是被固定定位的窗口/工作区控制按钮占用的，
    // 直接 append 到 header 末尾会与这些按钮重叠。
    const host =
      [...header.children].find(
        (el) => el.tagName === 'DIV' && el.classList.contains('flex-1') && el.classList.contains('min-w-0')
      ) || header;

    let pill = existing;
    if (!pill || pill.parentElement !== host) {
      pill?.remove();
      pill = document.createElement('button');
      pill.id = HEADER_PILL_ID;
      pill.type = 'button';
      pill.setAttribute('data-t3lui-owned', '1');
      pill.addEventListener('click', () => toggleQuotaPopover(pill));
      host.appendChild(pill);
    }

    const tr = t();
    const warn = config.quota?.warnThresholdPct ?? 25;
    const crit = config.quota?.critThresholdPct ?? 10;
    const lvl = Q.levelOfRemaining(independentPool.remainingPct, warn, crit);
    const pace = Q.computeWindowPace ? Q.computeWindowPace(independentPool) : null;
    pill.title = formatPaceTooltip(pace, independentPool.remainingPctExact ?? independentPool.remainingPct, tr) || independentPool.poolLabel;
    pill.innerHTML = `
      <span class="t3lui-qb-dot" data-level="${lvl}"></span>
      <span>${esc(independentPool.poolLabel)}</span>
      <span class="t3lui-pill-pct" data-level="${lvl}">${independentPool.remainingPct}%</span>
      ${renderPaceIconHtml(pace, independentPool.remainingPctExact ?? independentPool.remainingPct, tr, 11.5)}
    `;
  }

  // ==========================================================================
  // 8. M2: Composer Live Telemetry Pill & Hover Popover (Image 3)
  // ==========================================================================

  function getMergedTelemetry() {
    const { context, metrics: m } = state.telemetry || {};
    const { active, lastResult } = state.streamTracker;
    const lr =
      context?.driver !== 'codex' && context?.driver !== 'antigravity' &&
      !context?.isRunning && !active && lastResult?.threadId === state.threadId &&
      lastResult.runId === (context?.lastRunId ?? null) ? lastResult : null;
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
      firstVisibleSec: ct.firstVisibleSec ?? null,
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
      ctxUsedTok: ss.ctxUsedTok ?? null,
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

    const antigravity = tm.source === 'antigravity-sqlite';
    const firstVisible = tm.ttftSec === null && tm.firstVisibleSec !== null;
    const responseStartLabel = antigravity ? tr.firstCallTtft : firstVisible ? tr.firstVisibleResponse : 'TTFT';
    const responseStartHint = antigravity ? tr.firstCallTtftHint : firstVisible
      ? tr.firstVisibleResponseHint : tm.ttftEstimated ? tr.ttftEstimateHint : '';
    const streamLabel = antigravity ? tr.cumulativeGeneration : tr.streamDur;
    const deltaLabel = tm.source === 'codex-jsonl' ? tr.contextDelta : tr.netDelta;
    const delta = tm.netDeltaTok;
    const deltaText = delta === null ? '--' : `${delta < 0 ? '−' : delta > 0 ? '+' : ''}${fmtTok(Math.abs(delta))}`;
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
            <span${tm.streamingEstimated ? ` title="${esc(tr.streamEstimateHint)}"` : ''}>${esc(tr.streaming)} ${tm.streamingEstimated ? '≈' : ''}${esc(fmtTps(tm.streamingTps))}</span>
            <span class="t3lui-tm-sep">|</span>
            <span>${esc(tr.e2e)} ${tm.e2eEstimated ? '≈' : ''}${esc(fmtTps(tm.e2eTps))}</span>
          </span>
        </div>
        <div class="t3lui-tm-row">
          <span class="t3lui-tm-k">${esc(tr.latency)}</span>
          <span class="t3lui-tm-v">
            <span${responseStartHint ? ` title="${esc(responseStartHint)}"` : ''}>${esc(responseStartLabel)} ${esc(fmtSec(tm.ttftSec ?? tm.firstVisibleSec))}</span>
            <span class="t3lui-tm-sep">|</span>
            <span${tm.streamDurationEstimated ? ` title="${esc(tr.streamEstimateHint)}"` : ''}>${esc(streamLabel)} ${esc(fmtSec(tm.streamSec))}</span>
            <span class="t3lui-tm-sep">|</span>
            <span>${esc(tr.totalDur)} ${esc(fmtSec(tm.totalSec))}</span>
          </span>
        </div>
        <div class="t3lui-tm-row">
          <span class="t3lui-tm-k">${esc(deltaLabel)}</span>
          <span class="t3lui-tm-v">
            <span>${deltaText}</span>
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
        ${tm.ctxUsedTok === null ? `<span class="t3lui-tm-k">${esc(tr.ctxLabel)} --</span>` : `<div class="t3lui-tm-ctx-left">
          <div class="t3lui-tm-ctx-bar"><div class="t3lui-tm-ctx-fill" data-level="${ctxLvl}" style="width:${Math.max(2, Math.round(tm.ctxPct))}%"></div></div>
          <span class="t3lui-tm-ctx-text">${fmtTok(tm.ctxUsedTok)}/${fmtCtxMax(tm.ctxMaxTok)} (${Math.round(tm.ctxPct)}%)</span>
        </div>`}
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
  let lastBlockRenderMinute = -1;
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

  async function refreshNativeUsageCache() {
    const registry = findAtomRegistry();
    if (!registry?.subscribe || !registry.refresh) return;

    const environmentId = await window.desktopBridge?.getHostEnvironmentId?.();
    if (!environmentId) return; // The daemon scans this machine's files only.
    const { server } = await findNativeQuotaHooks();
    if (typeof server?.usageSummary !== 'function') return;

    const now = new Date();
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const input = {
      sinceDay: A.toLocalDateStr(yesterday.getTime()),
      untilDay: A.toLocalDateStr(now.getTime()),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      awaitRefresh: true
    };
    const atom = server.usageSummary({ environmentId, input });
    let unsubscribe;
    let timer;
    try {
      await new Promise((resolve) => {
        timer = setTimeout(resolve, 3000);
        const check = () => {
          const result = registry.get(atom);
          if (result?.waiting) return;
          if (result?._tag === 'Failure' || result?._tag === 'Success') resolve();
        };
        registry.refresh(atom);
        unsubscribe = registry.subscribe(atom, check);
        check();
      });
    } finally {
      clearTimeout(timer);
      unsubscribe?.();
    }
  }

  async function fetchTokenAnalyticsData({ force = false, refresh = false } = {}) {
    if (!A) return;
    const ttlMs = 60_000;
    // 1) 先用本地持久化的上次结果立即渲染（stale-while-revalidate）
    if (!state.analyticsPayload) {
      try {
        const raw = window.localStorage?.getItem('t3lui-analytics-last');
        if (raw) {
          const saved = JSON.parse(raw);
          if (saved?.payload?.ok) {
            state.analyticsPayload = saved.payload;
            state.analyticsFetchedAt = 0; // 视为过期，仍会后台刷新
            renderAnalyticsDashboard();
          }
        }
      } catch {}
    }
    if (!force && !refresh && state.analyticsPayload && Date.now() - state.analyticsFetchedAt < ttlMs) {
      renderAnalyticsDashboard();
      return;
    }
    if (state.analyticsLoading) return;
    state.analyticsLoading = true;
    state.analyticsError = '';
    updateAnalyticsHeaderStatus();
    const apply = (payload) => {
      if (payload?.ok) {
        state.analyticsPayload = payload;
        state.analyticsFetchedAt = Date.now();
        try { window.localStorage?.setItem('t3lui-analytics-last', JSON.stringify({ at: Date.now(), payload })); } catch {}
        return true;
      }
      state.analyticsError = payload?.error || 'Failed to load analytics';
      return false;
    };
    const strict = force || refresh;
    try {
      // 2) 立即向 daemon 取数（可能是秒回的缓存）；T3 原生用量扫描并行执行，完成后再静默刷新
      const nativeP = refreshNativeUsageCache().then(() => true, () => false);
      const first = await daemonFetch(`/api/analytics${force ? '?force=1' : strict ? '?wait=1' : ''}`);
      apply(first);
      state.analyticsLoading = false;
      renderAnalyticsDashboard();
      const nativeDone = await Promise.race([nativeP, new Promise((r) => setTimeout(() => r(false), 3000))]);
      if (nativeDone || first?.stale) {
        state.analyticsLoading = true;
        updateAnalyticsHeaderStatus();
        apply(await daemonFetch('/api/analytics?wait=1'));
      }
    } catch (err) {
      state.analyticsError = String(err?.message || err);
    } finally {
      state.analyticsLoading = false;
      renderAnalyticsDashboard();
    }
  }

  function setAnalyticsActive(active) {
    const wasActive = state.analyticsActive;
    state.analyticsActive = Boolean(active);
    // 每次重新进入统计页，会话明细恢复为默认的"最近活跃"排序（避免上次点洞察卡留下的排序残留）
    if (state.analyticsActive && !wasActive && state.taUi && A) {
      state.taUi.sort = A.DEFAULT_SESSION_SORT;
      state.taUi.lowCacheOnly = false;
    }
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
    void fetchTokenAnalyticsData();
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
          <div class="t3lui-ta-hdr-top">
            <div>
              <div class="t3lui-ta-title-row">
                <h1 class="t3lui-ta-h1">${esc(ta.title)}</h1>
                <span id="t3lui-ta-header-badge" class="t3lui-ta-pill-meta">${esc(ta.syncIdle)}</span>
              </div>
              <p class="t3lui-ta-sub">${esc(ta.subtitle)}</p>
            </div>
            <div class="t3lui-ta-hdr-actions">
              <button type="button" id="t3lui-ta-refresh-btn" class="t3lui-ta-action-btn" title="${esc(ta.refreshTitle)}">${esc(ta.refreshBtn)}</button>
              <button type="button" id="t3lui-ta-copy-md" class="t3lui-ta-action-btn">${esc(ta.copySummary)}</button>
              <button type="button" id="t3lui-ta-exp-json" class="t3lui-ta-action-btn">${esc(ta.exportJson)}</button>
              <button type="button" id="t3lui-ta-exp-csv" class="t3lui-ta-action-btn">${esc(ta.exportCsv)}</button>
            </div>
          </div>
          <div class="t3lui-ta-controls">
            <div class="t3lui-ta-seg" id="t3lui-ta-currency-sw">
              <button type="button" class="t3lui-ta-seg-btn ${ui.currency === 'USD' ? 'is-active' : ''}" data-cur="USD">$ USD</button>
              <button type="button" class="t3lui-ta-seg-btn ${ui.currency === 'CNY' ? 'is-active' : ''}" data-cur="CNY">¥ CNY</button>
            </div>
            <div class="t3lui-ta-seg" id="t3lui-ta-metric-sw">
              <button type="button" class="t3lui-ta-seg-btn ${ui.metric === 'cost' ? 'is-active' : ''}" data-m="cost" title="${esc(ta.metricHints.cost)}">${esc(ta.metricCost)}</button>
              <button type="button" class="t3lui-ta-seg-btn ${ui.metric === 'total' ? 'is-active' : ''}" data-m="total" title="${esc(ta.metricHints.total)}">${esc(ta.metricTotal)}</button>
              <button type="button" class="t3lui-ta-seg-btn ${ui.metric === 'weighted' ? 'is-active' : ''}" data-m="weighted" title="${esc(ta.metricHints.weighted)}">${esc(ta.metricWeighted)}</button>
              <button type="button" class="t3lui-ta-seg-btn ${ui.metric === 'billable' ? 'is-active' : ''}" data-m="billable" title="${esc(ta.metricHints.billable)}">${esc(ta.metricBillable)}</button>
              <button type="button" class="t3lui-ta-seg-btn ${ui.metric === 'calls' ? 'is-active' : ''}" data-m="calls" title="${esc(ta.metricHints.calls)}">${esc(ta.metricCalls)}</button>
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
          </div>
        </div>

        <div id="t3lui-ta-metric-desc" class="t3lui-ta-metric-hint-bar" hidden></div>

        <!-- 全局 KPI：不随标签页切换，放在标签页上方，让标签页紧贴它所控制的内容 -->
        <div id="t3lui-ta-kpis" class="t3lui-ta-kpis"></div>

        <div class="t3lui-ta-subnav">
          <div class="t3lui-ta-tabs" id="t3lui-ta-tabs">
            <button type="button" class="t3lui-ta-tab-btn ${(ui.activeTab || 'overview') === 'overview' ? 'is-active' : ''}" data-tab="overview">${esc(ta.tabOverview)}</button>
            <button type="button" class="t3lui-ta-tab-btn ${ui.activeTab === 'requests' ? 'is-active' : ''}" data-tab="requests">${esc(ta.tabRequests)}</button>
            <button type="button" class="t3lui-ta-tab-btn ${ui.activeTab === 'sessions' ? 'is-active' : ''}" data-tab="sessions">${esc(ta.tabSessions)}</button>
            <button type="button" class="t3lui-ta-tab-btn ${ui.activeTab === 'context' ? 'is-active' : ''}" data-tab="context">${esc(ta.tabContext)}</button>
          </div>
          <div class="t3lui-ta-filters-bar" style="flex:1;min-width:260px">
            <span class="t3lui-ta-filters-lbl">${esc(ta.filtersLbl)}</span>
            <div id="t3lui-ta-filter-pills" class="t3lui-ta-filter-pills"></div>
            <button type="button" id="t3lui-ta-clear-filters" class="t3lui-ta-clear-btn" disabled>${esc(ta.clearFilters)}</button>
          </div>
        </div>

        <!-- TAB 1: OVERVIEW -->
        <div class="t3lui-ta-tab-pane" data-ta-tab="overview">
          <div id="t3lui-ta-provider-strip" class="t3lui-ta-provider-strip"></div>
          <div id="t3lui-ta-insights" class="t3lui-ta-insights"></div>

          <section class="t3lui-ta-card">
            <div class="t3lui-ta-card-head">
              <div>
                <h2 class="t3lui-ta-card-h2">${esc(ta.dailyTitle)}</h2>
                <p class="t3lui-ta-card-desc">${esc(ta.dailyDesc)}</p>
              </div>
              <div class="t3lui-ta-hm-legend">
                <span>${esc(ta.less)}</span>
                <span class="t3lui-ta-hm-sw" data-lvl="0"></span>
                <span class="t3lui-ta-hm-sw" data-lvl="1"></span>
                <span class="t3lui-ta-hm-sw" data-lvl="2"></span>
                <span class="t3lui-ta-hm-sw" data-lvl="3"></span>
                <span class="t3lui-ta-hm-sw" data-lvl="4"></span>
                <span>${esc(ta.more)}</span>
              </div>
            </div>
            <div id="t3lui-ta-hm-stage"></div>
          </section>

          <section class="t3lui-ta-split">
            <div class="t3lui-ta-card">
              <div class="t3lui-ta-card-head">
                <div>
                  <h2 class="t3lui-ta-card-h2">${esc(ta.projTopTitle)}</h2>
                  <p class="t3lui-ta-card-desc">${esc(ta.projTopDesc)}</p>
                </div>
              </div>
              <div id="t3lui-ta-ov-projects" class="t3lui-ta-list"></div>
            </div>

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
          </section>

          <section class="t3lui-ta-split">
            <div class="t3lui-ta-card">
              <div class="t3lui-ta-card-head">
                <div>
                  <h2 class="t3lui-ta-card-h2">${esc(ta.matrixTitle)}</h2>
                  <p class="t3lui-ta-card-desc">${esc(ta.matrixDesc)}</p>
                </div>
              </div>
              <div id="t3lui-ta-ov-matrix"></div>
            </div>

            <div class="t3lui-ta-card">
              <div class="t3lui-ta-card-head">
                <div>
                  <h2 class="t3lui-ta-card-h2">${esc(ta.topSessTitle)}</h2>
                  <p class="t3lui-ta-card-desc">${esc(ta.topSessDesc)}</p>
                </div>
                <div class="t3lui-ta-seg" id="t3lui-ta-topsess-sw">
                  <button type="button" class="t3lui-ta-seg-btn ${(ui.topSessionsMode || 'tokens') === 'tokens' ? 'is-active' : ''}" data-tsm="tokens">${esc(ta.topModeTokens)}</button>
                  <button type="button" class="t3lui-ta-seg-btn ${ui.topSessionsMode === 'cost' ? 'is-active' : ''}" data-tsm="cost">${esc(ta.topModeCost)}</button>
                  <button type="button" class="t3lui-ta-seg-btn ${ui.topSessionsMode === 'active' ? 'is-active' : ''}" data-tsm="active">${esc(ta.topModeActive)}</button>
                </div>
              </div>
              <div id="t3lui-ta-top-sessions" class="t3lui-ta-top-sess-list"></div>
            </div>
          </section>
        </div>

        <!-- TAB 2: REQUESTS -->
        <div class="t3lui-ta-tab-pane" data-ta-tab="requests" hidden>
          <section class="t3lui-ta-card">
            <div class="t3lui-ta-card-head">
              <div>
                <h2 class="t3lui-ta-card-h2">${esc(ta.barsCardTitle)}</h2>
                <p class="t3lui-ta-card-desc">${esc(ta.barsCardDesc)}</p>
              </div>
              <div class="t3lui-ta-controls">
                <div class="t3lui-ta-seg" id="t3lui-ta-trend-sw">
                  <button type="button" class="t3lui-ta-seg-btn ${(ui.trendMode || '14d') === '14d' ? 'is-active' : ''}" data-tm="14d">${esc(ta.trend14d)}</button>
                  <button type="button" class="t3lui-ta-seg-btn ${ui.trendMode === '30d' ? 'is-active' : ''}" data-tm="30d">${esc(ta.trend30d)}</button>
                  <button type="button" class="t3lui-ta-seg-btn ${ui.trendMode === 'monthly' ? 'is-active' : ''}" data-tm="monthly">${esc(ta.trendMonthly)}</button>
                </div>
                <div class="t3lui-ta-hm-legend">
                  <span class="t3lui-ta-legend-item"><span class="t3lui-ta-swatch t3lui-ta-seg-in"></span>${esc(ta.newIn)}</span>
                  <span class="t3lui-ta-legend-item"><span class="t3lui-ta-swatch t3lui-ta-seg-cache"></span>${esc(ta.cacheHit)}</span>
                  <span class="t3lui-ta-legend-item"><span class="t3lui-ta-swatch t3lui-ta-seg-out"></span>${esc(ta.outLbl)}</span>
                </div>
              </div>
            </div>
            <div id="t3lui-ta-req-bars"></div>
          </section>

          <section class="t3lui-ta-card">
            <div class="t3lui-ta-card-head">
              <div>
                <h2 class="t3lui-ta-card-h2">${esc(ta.blocksCardTitle)}</h2>
                <p class="t3lui-ta-card-desc">${esc(ta.blocksCardDesc)}</p>
              </div>
            </div>
            <div id="t3lui-ta-req-blocks"></div>
            <details id="t3lui-ta-block-history" class="t3lui-ta-block-history" hidden>
              <summary><span>${esc(ta.blockHistory)}</span><span data-history-count></span></summary>
              <div data-history-blocks></div>
            </details>
          </section>

          <section class="t3lui-ta-split">
            <div class="t3lui-ta-card">
              <div class="t3lui-ta-card-head">
                <div>
                  <h2 class="t3lui-ta-card-h2">${esc(ta.hourlyCardTitle)}</h2>
                  <p class="t3lui-ta-card-desc">${esc(ta.hourlyCardDesc)}</p>
                </div>
              </div>
              <div id="t3lui-ta-req-hourly"></div>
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
        </div>

        <!-- TAB 3: SESSIONS -->
        <div class="t3lui-ta-tab-pane" data-ta-tab="sessions" hidden>
          <section class="t3lui-ta-split">
            <div class="t3lui-ta-card">
              <div class="t3lui-ta-card-head">
                <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
                  <h2 class="t3lui-ta-card-h2">${esc(ta.shapeTitle)}</h2>
                  <div class="t3lui-ta-seg" id="t3lui-ta-shape-sw">
                    <button type="button" class="t3lui-ta-seg-btn ${(ui.shapeMode || 'messages') === 'messages' ? 'is-active' : ''}" data-sm="messages">${esc(ta.shapeMsgs)}</button>
                    <button type="button" class="t3lui-ta-seg-btn ${ui.shapeMode === 'duration' ? 'is-active' : ''}" data-sm="duration">${esc(ta.shapeDur)}</button>
                    <button type="button" class="t3lui-ta-seg-btn ${ui.shapeMode === 'tools' ? 'is-active' : ''}" data-sm="tools">${esc(ta.shapeTools)}</button>
                  </div>
                </div>
                <span id="t3lui-ta-shape-meta" class="t3lui-ta-pill-meta"></span>
              </div>
              <div id="t3lui-ta-shape-chart"></div>
            </div>

            <div class="t3lui-ta-card">
              <div class="t3lui-ta-card-head">
                <h2 class="t3lui-ta-card-h2">${esc(ta.skillsTitle)}</h2>
              </div>
              <div id="t3lui-ta-skills-body"></div>
            </div>
          </section>

          <section class="t3lui-ta-card">
            <div class="t3lui-ta-card-head">
              <h2 class="t3lui-ta-card-h2">${esc(ta.toolsTitle)}</h2>
              <span id="t3lui-ta-tools-meta" class="t3lui-ta-pill-meta"></span>
            </div>
            <div id="t3lui-ta-tools-body"></div>
          </section>

          <section id="t3lui-ta-explorer-card" class="t3lui-ta-card">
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
                  .map(([k, lbl]) => `<option value="${esc(k)}" ${(ui.sort || A.DEFAULT_SESSION_SORT) === k ? 'selected' : ''}>${esc(lbl)}</option>`)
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

        <!-- TAB 4: CONTEXT -->
        <div class="t3lui-ta-tab-pane" data-ta-tab="context" hidden>
          <div id="t3lui-ta-ctx-kpis" class="t3lui-ta-kpis t3lui-ta-kpis-4"></div>
          <section class="t3lui-ta-split">
            <div class="t3lui-ta-card">
              <div class="t3lui-ta-card-head">
                <h2 class="t3lui-ta-card-h2">${esc(ta.ctxScaleDistTitle)}</h2>
              </div>
              <div id="t3lui-ta-ctx-scale-chart"></div>
            </div>
            <div class="t3lui-ta-card">
              <div class="t3lui-ta-card-head">
                <h2 class="t3lui-ta-card-h2">${esc(ta.ctxCacheDistTitle)}</h2>
              </div>
              <div id="t3lui-ta-ctx-cache-chart"></div>
            </div>
          </section>
          <section class="t3lui-ta-split">
            <div class="t3lui-ta-card">
              <div class="t3lui-ta-card-head">
                <h2 class="t3lui-ta-card-h2">${esc(ta.ctxHeaviestTitle)}</h2>
              </div>
              <div id="t3lui-ta-ctx-heaviest" class="t3lui-ta-top-sess-list"></div>
            </div>
            <div class="t3lui-ta-card">
              <div class="t3lui-ta-card-head">
                <h2 class="t3lui-ta-card-h2">${esc(ta.ctxLowCacheTitle)}</h2>
              </div>
              <div id="t3lui-ta-ctx-lowcache" class="t3lui-ta-top-sess-list"></div>
            </div>
          </section>
        </div>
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

  function copyTextWithFeedback(text, btn, defaultLabel, copiedLabel) {
    if (!text) return;
    const finish = () => {
      if (!btn) return;
      btn.textContent = copiedLabel;
      setTimeout(() => {
        if (btn && btn.isConnected) btn.textContent = defaultLabel;
      }, 1500);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(finish).catch(() => {});
      return;
    }
    try {
      const taEl = document.createElement('textarea');
      taEl.value = text;
      taEl.style.position = 'fixed';
      taEl.style.opacity = '0';
      document.body.appendChild(taEl);
      taEl.select();
      document.execCommand('copy');
      taEl.remove();
      finish();
    } catch {
      // ignore clipboard error
    }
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

    const metricSw = panel.querySelector('#t3lui-ta-metric-sw');
    metricSw?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-m]');
      if (!btn || !state.taUi) return;
      state.taUi.metric = btn.getAttribute('data-m') || 'cost';
      renderAnalyticsDashboard();
    });
    metricSw?.querySelectorAll('[data-m]').forEach((btn) => {
      btn.addEventListener('mouseenter', () => {
        const m = btn.getAttribute('data-m');
        const ta = t().ta;
        const hint = ta.metricHints?.[m];
        if (!hint) return;
        showTaTooltip(
          btn,
          `<div style="font-weight:600;margin-bottom:3px">${esc(btn.textContent)}</div>
           <div style="color:var(--t3lui-fg-muted);font-size:11px;line-height:1.45;max-width:280px">${esc(hint)}</div>`
        );
      });
      btn.addEventListener('mouseleave', hideTaTooltip);
    });
    const helpBtn = panel.querySelector('#t3lui-ta-metric-help');
    if (helpBtn) {
      const showAllHints = () => {
        const ta = t().ta;
        const rows = [
          ['cost', ta.metricCost],
          ['total', ta.metricTotal],
          ['weighted', ta.metricWeighted],
          ['billable', ta.metricBillable],
          ['calls', ta.metricCalls]
        ]
          .map(
            ([k, lbl]) =>
              `<div style="margin-top:4px;line-height:1.4"><strong>${esc(lbl)}</strong>: <span style="color:var(--t3lui-fg-muted)">${esc(ta.metricHints[k])}</span></div>`
          )
          .join('');
        showTaTooltip(
          helpBtn,
          `<div style="font-weight:600;margin-bottom:4px">${esc(ta.metricGuideTitle)}</div>
           <div style="font-size:11px;max-width:340px">${rows}</div>`
        );
      };
      helpBtn.addEventListener('mouseenter', showAllHints);
      helpBtn.addEventListener('mouseleave', hideTaTooltip);
      helpBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        showAllHints();
      });
    }

    panel.querySelector('#t3lui-ta-range-sw')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-r]');
      if (!btn || !state.taUi) return;
      state.taUi.rangeDays = Number(btn.getAttribute('data-r') || 30);
      state.taUi.sessionsPage = 1;
      state.taUi.selectedSessionId = null;
      renderAnalyticsDashboard();
    });

    panel.querySelector('#t3lui-ta-provider-sel')?.addEventListener('change', (e) => {
      if (!state.taUi) return;
      state.taUi.provider = e.target.value || 'all';
      state.taUi.sessionsPage = 1;
      state.taUi.selectedSessionId = null;
      renderAnalyticsDashboard();
    });

    panel.querySelector('#t3lui-ta-refresh-btn')?.addEventListener('click', (e) => {
      void fetchTokenAnalyticsData({ refresh: true, force: Boolean(e.shiftKey) });
    });

    panel.querySelector('#t3lui-ta-copy-md')?.addEventListener('click', (e) => {
      if (!A || !cachedTaVm || !state.taUi) return;
      const ta = t().ta;
      const md = A.formatMarkdownSummary(cachedTaVm, state.taUi, isZh());
      copyTextWithFeedback(md, e.currentTarget, ta.copySummary, ta.copied);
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
      state.taUi.sessionsPage = 1;
      state.taUi.selectedSessionId = null;
      renderAnalyticsDashboard();
    });

    panel.querySelector('#t3lui-ta-tabs')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tab]');
      if (!btn || !state.taUi) return;
      state.taUi.activeTab = btn.getAttribute('data-tab') || 'overview';
      hideTaTooltip();
      renderAnalyticsDashboard();
    });

    panel.querySelector('#t3lui-ta-trend-sw')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tm]');
      if (!btn || !state.taUi) return;
      state.taUi.trendMode = btn.getAttribute('data-tm') || '14d';
      renderAnalyticsDashboard();
    });

    panel.querySelector('#t3lui-ta-block-history')?.addEventListener('toggle', (e) => {
      if (e.target.open && cachedTaVm) renderRequestBlocks(panel, cachedTaVm.requestWindows);
    });

    panel.querySelector('[data-ta-tab="requests"]')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-blk-model]');
      if (btn) toggleTaFilter('model', btn.getAttribute('data-blk-model'));
    });

    panel.querySelector('#t3lui-ta-topsess-sw')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tsm]');
      if (!btn || !state.taUi) return;
      state.taUi.topSessionsMode = btn.getAttribute('data-tsm') || 'tokens';
      renderAnalyticsDashboard();
    });

    panel.querySelector('#t3lui-ta-shape-sw')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-sm]');
      if (!btn || !state.taUi) return;
      state.taUi.shapeMode = btn.getAttribute('data-sm') || 'messages';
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
      state.taUi.sessionsPage = 1;
      state.taUi.selectedSessionId = null;
      renderAnalyticsExplorerOnly();
    });

    panel.querySelector('#t3lui-ta-sort-select')?.addEventListener('change', (e) => {
      if (!state.taUi) return;
      state.taUi.sort = e.target.value || A.DEFAULT_SESSION_SORT;
      state.taUi.sessionsPage = 1;
      renderAnalyticsExplorerOnly();
    });

    panel.querySelector('#t3lui-ta-lowcache-cb')?.addEventListener('change', (e) => {
      if (!state.taUi) return;
      state.taUi.lowCacheOnly = Boolean(e.target.checked);
      state.taUi.sessionsPage = 1;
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
    const activeTab = ui.activeTab || 'overview';
    panel.querySelectorAll('#t3lui-ta-tabs [data-tab]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-tab') === activeTab);
    });
    panel.querySelectorAll('.t3lui-ta-tab-pane[data-ta-tab]').forEach((pane) => {
      pane.hidden = pane.getAttribute('data-ta-tab') !== activeTab;
    });
    panel.querySelectorAll('#t3lui-ta-currency-sw [data-cur]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-cur') === ui.currency);
    });
    panel.querySelectorAll('#t3lui-ta-metric-sw [data-m]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-m') === ui.metric);
    });
    panel.querySelectorAll('#t3lui-ta-range-sw [data-r]').forEach((b) => {
      b.classList.toggle('is-active', Number(b.getAttribute('data-r')) === ui.rangeDays);
    });
    panel.querySelectorAll('#t3lui-ta-trend-sw [data-tm]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-tm') === (ui.trendMode || '14d'));
    });
    panel.querySelectorAll('#t3lui-ta-topsess-sw [data-tsm]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-tsm') === (ui.topSessionsMode || 'tokens'));
    });
    panel.querySelectorAll('#t3lui-ta-shape-sw [data-sm]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-sm') === (ui.shapeMode || 'messages'));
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
      const known = ['antigravity', 'codex', 'claude', 'grok', 'pi'].filter((p) =>
        (counts[p] || 0) > 0 || ui.provider === p ||
        state.accounts.some((account) => account.driver === p && account.windows.some(({ span }) => span === '5h'))
      );
      if (known.length > 0) {
        const labels = { antigravity: 'Antigravity', codex: 'Codex', claude: 'Claude', grok: 'Grok', pi: 'Pi' };
        const expectedHtml = [`<option value="all">${esc(t().ta.providerAll)}</option>`]
          .concat(known.map((p) => `<option value="${esc(p)}">${esc(labels[p] || p)} (${counts[p] || 0})</option>`))
          .join('');
        if (provSel.innerHTML !== expectedHtml) provSel.innerHTML = expectedHtml;
      }
      provSel.value = ui.provider || 'all';
    }
    const sortSel = panel.querySelector('#t3lui-ta-sort-select');
    if (sortSel) {
      const sort = ui.sort || A.DEFAULT_SESSION_SORT;
      if (sortSel.value !== sort) sortSel.value = sort;
    }
    const lowCb = panel.querySelector('#t3lui-ta-lowcache-cb');
    if (lowCb && lowCb.checked !== Boolean(ui.lowCacheOnly)) lowCb.checked = Boolean(ui.lowCacheOnly);

    const metricDesc = panel.querySelector('#t3lui-ta-metric-desc');
    if (metricDesc) {
      const showFormula = ui.metric === 'weighted' || ui.metric === 'billable';
      metricDesc.hidden = !showFormula;
      if (showFormula) {
        const ta = t().ta;
        metricDesc.textContent = ta.metricHints?.[ui.metric] || '';
      }
    }
  }

  function focusSessionInExplorer(sessionId) {
    if (!sessionId || !state.taUi || !cachedTaVm) return;
    const ui = state.taUi;
    ui.activeTab = 'sessions';
    ui.explorerMode = 'sessions';
    let idx = cachedTaVm.sessions.findIndex((s) => s.id === sessionId);
    if (idx < 0) {
      for (let i = 0; i < cachedTaVm.sessions.length; i++) {
        const par = cachedTaVm.sessions[i];
        if ((par.children || []).some((ch) => ch.id === sessionId)) {
          idx = i;
          ui.expandedParents[par.id] = true;
          break;
        }
      }
    }
    if (idx >= 0) {
      ui.sessionsPage = Math.floor(idx / (ui.sessionsPageSize || 10)) + 1;
    }
    ui.selectedSessionId = sessionId;
    renderAnalyticsDashboard();
    const panel = document.getElementById(TA_PANEL_ID);
    panel?.querySelector('#t3lui-ta-explorer-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function toggleTaFilter(key, val) {
    if (!state.taUi) return;
    const f = state.taUi.filters;
    f[key] = f[key] === val ? null : val;
    if (key === 'date' && f.date) {
      const history = document.getElementById('t3lui-ta-block-history');
      if (history) history.open = true;
    }
    state.taUi.sessionsPage = 1;
    state.taUi.selectedSessionId = null;
    renderAnalyticsDashboard();
  }

  function fmtMoney(usd) {
    if (!A || !state.taUi) return `$${Number(usd || 0).toFixed(2)}`;
    return A.formatCurrency(usd, state.taUi.currency, state.taUi.usdToCnyRate);
  }

  function fmtAnalyticsCost(totals, ta) {
    if (totals.unpriced > 0 && totals.unpriced >= totals.calls) return ta.blockCostUnknown;
    return `${totals.estimated > 0 ? '≈' : ''}${fmtMoney(totals.cost)}${totals.unpriced > 0 ? '+' : ''}`;
  }

  function unpricedDetails(models, ta) {
    const rows = models.filter((model) => model.unpriced > 0).sort((a, b) => b.unpriced - a.unpriced);
    const details = rows.slice(0, 5).map((row) => {
      const model = row.model || row.key;
      return model === 'codex-auto-review'
        ? `${ta.reviewPending(row.unpriced)} · ${ta.reviewPriceUnknown}`
        : `${model} · ${ta.unpriced(row.unpriced)}`;
    });
    if (rows.length > 5) details.push(ta.blockCostOtherModels(rows.length - 5));
    if (!rows.length || rows.some((row) => (row.model || row.key) !== 'codex-auto-review')) {
      details.push(ta.blockCostUnpricedTip);
    }
    return details;
  }

  function renderUnpricedBadges(count, models, ta) {
    if (count <= 0) return '';
    const reviews = models.reduce((sum, row) =>
      sum + ((row.model || row.key) === 'codex-auto-review' ? Number(row.unpriced || 0) : 0), 0);
    const other = count - reviews;
    return [
      other > 0 ? ta.unpriced(other) : '',
      reviews > 0 ? ta.reviewPending(reviews) : ''
    ].filter(Boolean).map((label) =>
      `<span class="t3lui-ta-kpi-badge" data-level="warn" title="${esc(unpricedDetails(models, ta).join('\n'))}">${esc(label)}</span>`
    ).join('');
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
    const previousWindows = cachedTaVm?.requestWindows;
    cachedTaVm = A.computeAnalyticsViewModel(state.analyticsPayload, state.taUi, state.accounts, { zh: isZh() });
    box.outerHTML = renderForecastCardHtml(cachedTaVm, t().ta);
    if (state.taUi.activeTab === 'requests' &&
        JSON.stringify(previousWindows) !== JSON.stringify(cachedTaVm.requestWindows)) {
      const panel = document.getElementById(TA_PANEL_ID);
      if (panel) {
        syncAnalyticsSwitchers(panel, state.taUi);
        renderRequestBlocks(panel, cachedTaVm.requestWindows);
      }
    }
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

    const limitBody = () => {
      const pg = vm.sessionsPagination || {
        items: vm.sessions.slice(0, 10),
        page: 1,
        pageSize: 10,
        totalItems: vm.sessions.length,
        totalPages: 1,
        startIndex: 0,
        endIndex: Math.min(10, vm.sessions.length),
        pageButtons: [1]
      };
      ui.sessionsPage = pg.page;
      const shown = pg.items;
      const canJump = Boolean(findConnectedEnvironmentId());
      const locale = isZh() ? 'zh-CN' : 'en-GB';

      const formatDur = (firstTs, lastTs) => {
        const diffSec = Math.max(0, Math.round((Number(lastTs || 0) - Number(firstTs || 0)) / 1000));
        if (diffSec < 60) return `${diffSec}s`;
        if (diffSec < 3600) return `${Math.round(diffSec / 60)}m`;
        if (diffSec < 86400) return `${(diffSec / 3600).toFixed(1)}h`;
        return `${(diffSec / 86400).toFixed(1)}d`;
      };

      const renderDetailRow = (s) => {
        const total = Math.max(1, Number(s.inTok || 0) + Number(s.crTok || 0) + Number(s.cwTok || 0) + Number(s.thTok || 0) + Number(s.rsTok || 0));
        const pIn = ((s.inTok || 0) / total) * 100;
        const pCr = ((s.crTok || 0) / total) * 100;
        const pCw = ((s.cwTok || 0) / total) * 100;
        const pTh = ((s.thTok || 0) / total) * 100;
        const pRs = Math.max(0, 100 - pIn - pCr - pCw - pTh);
        const avgCallUsd = s.calls > 0 ? s.cost / s.calls : 0;
        const modelsHtml = (s.models || [])
          .slice(0, 6)
          .map((m) => `<button type="button" class="t3lui-ta-chip" data-det-model="${esc(m)}">${esc(m)}</button>`)
          .join('');
        const scenHtml = (s.scenarios || [])
          .slice(0, 4)
          .map((sc) => `<button type="button" class="t3lui-ta-chip" data-det-scen="${esc(sc)}">${esc(ta.scenarios[sc]?.label || sc)}</button>`)
          .join('');

        return `<tr class="t3lui-ta-detail-row">
          <td colspan="6">
            <div class="t3lui-ta-detail-box">
              <div class="t3lui-ta-detail-bar-row">
                <div class="t3lui-ta-row-bar" style="height:8px;flex:1">
                  <div class="t3lui-ta-seg-in" style="width:${pIn.toFixed(1)}%"></div>
                  <div class="t3lui-ta-seg-cache" style="width:${pCr.toFixed(1)}%"></div>
                  <div class="t3lui-ta-seg-cw" style="width:${pCw.toFixed(1)}%"></div>
                  <div class="t3lui-ta-seg-think" style="width:${pTh.toFixed(1)}%"></div>
                  <div class="t3lui-ta-seg-out" style="width:${pRs.toFixed(1)}%"></div>
                </div>
                <span class="t3lui-ta-detail-toks">
                  <span>${esc(ta.newIn)} ${esc(A.formatCompactToken(s.inTok))}</span> ·
                  <span>${esc(ta.cacheHit)} ${esc(A.formatCompactToken(s.crTok))}</span> ·
                  ${s.cwTok > 0 ? `<span>${esc(ta.cacheWrite)} ${esc(A.formatCompactToken(s.cwTok))}</span> · ` : ''}
                  ${s.thTok > 0 ? `<span>${esc(ta.thinkLbl)} ${esc(A.formatCompactToken(s.thTok))}</span> · ` : ''}
                  <span>${esc(ta.outLbl)} ${esc(A.formatCompactToken(s.outTok))}</span>
                </span>
              </div>
              <div class="t3lui-ta-detail-meta">
                <span>${esc(ta.detailAvgCallCost)}: <strong>${esc(fmtMoney(avgCallUsd))}</strong></span>
                <span>${esc(ta.detailSaved)}: <strong>${esc(fmtMoney(s.save || 0))}</strong></span>
                <span>${esc(ta.detailDuration)}: <strong>${esc(formatDur(s.firstTs, s.lastTs))}</strong></span>
                <span>${esc(ta.detailActiveDays)}: <strong>${s.activeDays || 1}</strong></span>
              </div>
              <div class="t3lui-ta-detail-foot">
                <div class="t3lui-ta-detail-tags">
                  ${modelsHtml ? `<span class="t3lui-ta-filters-lbl">${esc(ta.detailModels)}:</span>${modelsHtml}` : ''}
                  ${scenHtml ? `<span class="t3lui-ta-filters-lbl" style="margin-left:4px">${esc(ta.detailScenarios)}:</span>${scenHtml}` : ''}
                </div>
                <div class="t3lui-ta-detail-acts">
                  ${s.threadId && canJump ? `<button type="button" class="t3lui-ta-action-btn is-primary" data-jump-thread="${esc(s.threadId)}">${esc(ta.detailJump)}</button>` : ''}
                  ${s.projectKey && s.projectKey !== '__unassigned__' ? `<button type="button" class="t3lui-ta-action-btn" data-det-proj="${esc(s.projectKey)}">${esc(ta.detailFilterProj)}</button>` : ''}
                  <button type="button" class="t3lui-ta-action-btn" data-copy-sid="${esc(s.id)}">${esc(ta.detailCopyId)}</button>
                </div>
              </div>
            </div>
          </td>
        </tr>`;
      };

      const renderSessRow = (s, isChild = false) => {
        const cr = A.calcCacheRate(s);
        const lowCache = cr !== null && cr < 80;
        const children = !isChild ? s.children || [] : [];
        const expanded = Boolean(ui.expandedParents[s.id]);
        const selected = ui.selectedSessionId === s.id;
        const dateStr = s.lastTs
          ? new Date(s.lastTs).toLocaleString(locale, {
              month: '2-digit',
              day: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
              hourCycle: 'h23'
            })
          : '--';
        const perfChip =
          s.avgTps || s.avgTtftSec
            ? `<span class="t3lui-ta-tag">${esc(`${s.avgTps ? `${s.avgTps.toFixed(0)}/s` : ''}${s.avgTps && s.avgTtftSec ? ' · ' : ''}${s.avgTtftSec ? `${s.avgTtftSec.toFixed(1)}s` : ''}`)}</span>`
            : '';
        return `<tr class="is-clickable ${isChild ? 'is-child' : ''} ${selected ? 'is-selected' : ''}" data-sid="${esc(s.id)}">
          <td>
            <div class="t3lui-ta-sess-title" title="${esc(s.title)}">${isChild ? '↳ ' : ''}${esc(s.title)}</div>
            <div class="t3lui-ta-sess-meta">
              <span class="t3lui-ta-tag">${esc(s.projectName)}</span>
              <span class="t3lui-ta-tag">${esc(s.pool)}</span>
              ${s.isSubagent ? `<span class="t3lui-ta-tag">${esc(ta.subagentBadge)}</span>` : ''}
              ${perfChip}
              ${
                children.length > 0
                  ? `<button type="button" class="t3lui-ta-expand-btn" data-exp="${esc(s.id)}">${expanded ? '▾' : '▸'} ${esc(ta.expandChildren(children.length))}</button>`
                  : ''
              }
            </div>
          </td>
          <td>
            <div class="t3lui-ta-model-name" title="${esc(s.primaryModel || '--')}">${esc(s.primaryModel || '--')}</div>
            <div class="t3lui-ta-sess-meta">${esc((s.scenarios || []).slice(0, 2).map((sc) => ta.scenarios[sc]?.label || sc).join(' · '))}</div>
          </td>
          <td class="t3lui-ta-num">${s.calls}</td>
          <td class="t3lui-ta-num">
            <div>${esc(fmtAnalyticsCost(s, ta))} · ${esc(A.formatCompactToken(A.getTotalTokens(s)))}</div>
            <div style="font-size:10.5px;color:var(--t3lui-fg-muted)">${esc(A.formatCompactToken(s.inTok))} / ${esc(A.formatCompactToken(s.crTok))} / ${esc(A.formatCompactToken(s.outTok))}</div>
          </td>
          <td class="t3lui-ta-num" style="color:${lowCache ? 'var(--t3lui-warn)' : 'var(--t3lui-ok)'}">${cr !== null ? `${cr.toFixed(1)}%` : '--'}</td>
          <td class="t3lui-ta-num" style="font-size:11px;color:var(--t3lui-fg-muted)">${esc(dateStr)}</td>
        </tr>`;
      };

      const htmlRows = [];
      for (const s of shown) {
        htmlRows.push(renderSessRow(s, false));
        if (ui.selectedSessionId === s.id) {
          htmlRows.push(renderDetailRow(s));
        }
        if (ui.expandedParents[s.id] && s.children?.length) {
          for (const ch of s.children) {
            htmlRows.push(renderSessRow(ch, true));
            if (ui.selectedSessionId === ch.id) {
              htmlRows.push(renderDetailRow(ch));
            }
          }
        }
      }

      const pageButtonsHtml = pg.pageButtons
        .map((p) =>
          p === '...'
            ? '<span class="t3lui-ta-page-dots">…</span>'
            : `<button type="button" class="t3lui-ta-page-btn ${p === pg.page ? 'is-active' : ''}" data-pg="${p}">${p}</button>`
        )
        .join('');

      body.innerHTML = `
        <div class="t3lui-ta-table-wrap">
          <table class="t3lui-ta-table">
            <colgroup>
              <col style="width:35%">
              <col style="width:21%">
              <col style="width:7%">
              <col style="width:18%">
              <col style="width:8%">
              <col style="width:11%">
            </colgroup>
            <thead>
              <tr>
                <th>${esc(ta.colSession)}</th>
                <th>${esc(ta.colModel)}</th>
                <th class="t3lui-ta-num">${esc(ta.colCalls)}</th>
                <th class="t3lui-ta-num">${esc(ta.colConsume)}</th>
                <th class="t3lui-ta-num">${esc(ta.colCache)}</th>
                <th class="t3lui-ta-num">${esc(ta.colRecent)}</th>
              </tr>
            </thead>
            <tbody>${htmlRows.join('')}</tbody>
          </table>
        </div>
        <div class="t3lui-ta-pagination">
          <span class="t3lui-ta-page-info">${esc(ta.pageInfo(pg.startIndex + 1, pg.endIndex, pg.totalItems, pg.page, pg.totalPages))}</span>
          <div class="t3lui-ta-page-controls">
            <button type="button" class="t3lui-ta-page-btn" data-pg="${pg.page - 1}" ${pg.page <= 1 ? 'disabled' : ''}>${esc(ta.prevPage)}</button>
            ${pageButtonsHtml}
            <button type="button" class="t3lui-ta-page-btn" data-pg="${pg.page + 1}" ${pg.page >= pg.totalPages ? 'disabled' : ''}>${esc(ta.nextPage)}</button>
          </div>
        </div>
      `;

      body.querySelectorAll('[data-exp]').forEach((b) => {
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          const id = b.getAttribute('data-exp');
          ui.expandedParents[id] = !ui.expandedParents[id];
          renderAnalyticsExplorerOnly();
        });
      });

      body.querySelectorAll('tr[data-sid]').forEach((row) => {
        row.addEventListener('click', (e) => {
          if (e.target.closest('button, a')) return;
          const sid = row.getAttribute('data-sid');
          ui.selectedSessionId = ui.selectedSessionId === sid ? null : sid;
          renderAnalyticsExplorerOnly();
        });
      });

      body.querySelectorAll('[data-jump-thread]').forEach((b) => {
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          jumpToT3Thread(b.getAttribute('data-jump-thread'));
        });
      });

      body.querySelectorAll('[data-det-proj]').forEach((b) => {
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleTaFilter('projectKey', b.getAttribute('data-det-proj'));
        });
      });

      body.querySelectorAll('[data-det-model]').forEach((b) => {
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleTaFilter('model', b.getAttribute('data-det-model'));
        });
      });

      body.querySelectorAll('[data-det-scen]').forEach((b) => {
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleTaFilter('scenario', b.getAttribute('data-det-scen'));
        });
      });

      body.querySelectorAll('[data-copy-sid]').forEach((b) => {
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          copyTextWithFeedback(b.getAttribute('data-copy-sid'), b, ta.detailCopyId, ta.copied);
        });
      });

      body.querySelectorAll('[data-pg]').forEach((b) => {
        b.addEventListener('click', () => {
          const targetPg = Number(b.getAttribute('data-pg'));
          if (!Number.isFinite(targetPg) || targetPg < 1 || targetPg > pg.totalPages || targetPg === pg.page) return;
          ui.sessionsPage = targetPg;
          ui.selectedSessionId = null;
          renderAnalyticsExplorerOnly();
          panel.querySelector('#t3lui-ta-explorer-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
      });
    };
    limitBody();
  }

  function renderVitalityRingSvg(score, tier) {
    const size = 64;
    const stroke = 5.5;
    const r = (size - stroke) / 2;
    const c = 2 * Math.PI * r;
    const val = Math.max(0, Math.min(100, Number(score || 0)));
    const offset = c * (1 - val / 100);
    const color =
      tier === 'peak'
        ? 'var(--t3lui-ta-accent)'
        : tier === 'high'
          ? '#22c55e'
          : tier === 'steady'
            ? '#3b82f6'
            : tier === 'light'
              ? 'var(--t3lui-warn)'
              : 'var(--t3lui-muted)';
    return `<svg class="t3lui-ta-vitality-svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--t3lui-track)" stroke-width="${stroke}"/>
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linecap="round" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
      <text x="50%" y="52%" text-anchor="middle" dominant-baseline="middle" fill="var(--t3lui-fg)" font-size="16" font-weight="700" font-family="var(--t3lui-font-mono)">${val}</text>
    </svg>`;
  }

  function renderDeltaBadge(val, suffix = '%', toneMode = 'neutral') {
    if (val === null || val === undefined || !Number.isFinite(val)) return '';
    const abs = Math.abs(val);
    const numStr = abs >= 10 ? String(Math.round(abs)) : abs.toFixed(1);
    const arrow = suffix === '%' ? (val > 0.05 ? '↑' : val < -0.05 ? '↓' : '') : '';
    const sign = suffix === '%' ? '' : val > 0 ? '+' : val < 0 ? '-' : '';
    const dir = val > 0.5 ? 'up' : val < -0.5 ? 'down' : 'flat';
    let tone = 'flat';
    if (toneMode === 'cache') {
      tone = val >= 0.5 ? 'good' : val <= -0.5 ? 'warn' : 'flat';
    }
    return `<span class="t3lui-ta-delta" data-dir="${dir}" data-tone="${tone}">${arrow}${sign}${numStr}${suffix}</span>`;
  }

  function renderRequestBlocks(panel, { active, ended, quotaOnly }) {
    const current = panel.querySelector('#t3lui-ta-req-blocks');
    const history = panel.querySelector('#t3lui-ta-block-history');
    if (!current || !history) return;

    const tr = t();
    const ta = tr.ta;
    const nowMs = Date.now();
    const locale = isZh() ? 'zh-CN' : 'en-GB';
    const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const date = new Intl.DateTimeFormat(locale, { month: '2-digit', day: '2-digit' });
    const renderGrid = (cards) => `<div class="t3lui-ta-blocks-grid">${cards.join('')}</div>`;
    const renderBlock = (block, live) => {
      const startDate = date.format(block.startMs);
      const endDate = date.format(block.endMs);
      const span = `${startDate} ${time.format(block.startMs)} – ${startDate === endDate ? '' : `${endDate} `}${time.format(block.endMs)}`;
      const status = live ? `${ta.blockActive} · ${ta.blockRemain(Q.formatCompactCountdown(block.endMs, nowMs))}` : ta.blockDone;
      const elapsed = Math.min(100, Math.floor((nowMs - block.startMs) / (block.endMs - block.startMs) * 100));
      const cacheRate = A.calcCacheRate(block);
      const tokens = A.getTotalTokens(block);
      const missingPrices = Number(block.unpriced || 0);
      const noPrice = missingPrices > 0 && missingPrices >= block.calls;
      const models = (block.topModels || []).map((model) => (
        `<button type="button" class="t3lui-ta-tag" data-blk-model="${esc(model)}">${esc(model)}</button>`
      )).join('');
      return `<div class="t3lui-ta-block-card ${live ? 'is-live' : ''}">
        <div class="t3lui-ta-block-line">
          <strong class="t3lui-ta-block-provider">${esc(block.provider)}</strong>
          <span class="t3lui-ta-kpi-badge" data-level="${live ? 'ok' : 'muted'}">${esc(status)}</span>
        </div>
        <div class="t3lui-ta-block-time">${esc(span)}</div>
        ${live ? `<div class="t3lui-ta-row-bar t3lui-ta-block-progress" aria-hidden="true"><div style="width:${elapsed}%"></div></div>` : ''}
        <div class="t3lui-ta-block-line">
          <span class="t3lui-ta-block-cost" data-blk-id="${esc(block.id)}"><span>${esc(noPrice ? ta.blockCostUnknown : ta.blockCost)}</span>${noPrice ? '' : `<strong>${esc(fmtAnalyticsCost(block, ta))}</strong>`}</span>
          ${renderUnpricedBadges(missingPrices, block.modelCosts || [], ta)}
        </div>
        <div class="t3lui-ta-block-stats">
          <span>${esc(A.formatCompactToken(tokens))} tok</span>
          <span>${block.calls.toLocaleString()} ${esc(ta.callsUnit)}</span>
          ${block.estimated > 0 ? `<span>${esc(ta.estimatedPrices(block.estimated))}</span>` : ''}
          ${cacheRate !== null ? `<span>${esc(ta.colCache)} ${cacheRate.toFixed(0)}%</span>` : ''}
        </div>
        ${models ? `<div class="t3lui-ta-sess-meta">${models}</div>` : ''}
      </div>`;
    };
    const poolNames = { gemini: 'Gemini', '3p': 'Claude / GPT', claude: 'Claude', gpt: 'GPT', argon: 'Argon' };
    const quotaCards = quotaOnly.map(({ name, windows }) => `<div class="t3lui-ta-block-card">
      <div class="t3lui-ta-block-line">
        <strong class="t3lui-ta-block-provider">${esc(name)}</strong>
        <span class="t3lui-ta-kpi-badge" data-level="muted">${esc(ta.blockQuota)}</span>
      </div>
      ${windows.map((window) => {
        const pct = Number(window.remainingPctExact ?? window.remainingPct);
        const reset = window.resetMs > nowMs
          ? ta.blockQuotaReset(`${date.format(window.resetMs)} ${time.format(window.resetMs)}`)
          : window.resetMs ? ta.blockQuotaResetPending : pct >= 99.5 ? tr.quotaFullIdle : ta.blockQuotaResetUnknown;
        const remaining = tr.quotaRemaining(pct.toFixed(1));
        const label = windows.length > 1 ? poolNames[window.pool] || window.label : '';
        return `<div class="t3lui-ta-block-line">
          <span>${esc(label ? `${label} · ${remaining}` : remaining)}</span>
          <span class="t3lui-ta-block-time">${esc(reset)}</span>
        </div>`;
      }).join('')}
      <div class="t3lui-ta-block-time">${esc(ta.blockNoLocalUsage)}</div>
    </div>`);

    const currentCards = [...active.map((block) => renderBlock(block, true)), ...quotaCards];
    const liveHtml = currentCards.length ? renderGrid(currentCards) : `<div class="t3lui-ta-sub">${esc(ta.blocksEmpty)}</div>`;
    if (current.innerHTML !== liveHtml) current.innerHTML = liveHtml;
    history.hidden = ended.length === 0;
    const historyCount = history.querySelector('[data-history-count]');
    historyCount.textContent = ended.length.toLocaleString();
    const historyBody = history.querySelector('[data-history-blocks]');
    const historyHtml = history.open && ended.length ? renderGrid(ended.map((block) => renderBlock(block, false))) : '';
    if (historyBody.innerHTML !== historyHtml) historyBody.innerHTML = historyHtml;

    const blockMap = new Map([...active, ...ended].map((b) => [b.id, b]));
    for (const rootEl of [current, historyBody]) {
      rootEl.querySelectorAll('.t3lui-ta-block-cost[data-blk-id]').forEach((el) => {
        el.onmouseenter = () => {
          const blk = blockMap.get(el.getAttribute('data-blk-id'));
          if (!blk) return;
          const miss = Number(blk.unpriced || 0);
          const allUnpriced = miss > 0 && miss >= blk.calls;
          const missingDetails = miss > 0 ? unpricedDetails(blk.modelCosts || [], ta).map(esc).join('<br>') : '';
          if (allUnpriced) {
            showTaTooltip(
              el,
              `<div style="font-weight:600;margin-bottom:4px">${esc(blk.provider)} · ${esc(ta.blockCostUnknown)}</div>
               <div style="color:var(--t3lui-fg-muted);font-size:11px;line-height:1.45;max-width:270px">${missingDetails}</div>`
            );
            return;
          }
          const lines = [
            `<div style="display:flex;justify-content:space-between;gap:14px"><span>${esc(ta.newIn)} (${esc(A.formatCompactToken(blk.inTok))})</span><strong>${esc(fmtMoney(blk.inCost || 0))}</strong></div>`,
            `<div style="display:flex;justify-content:space-between;gap:14px"><span>${esc(ta.cacheHit)} (${esc(A.formatCompactToken(blk.crTok))})</span><strong>${esc(fmtMoney(blk.crCost || 0))}</strong></div>`
          ];
          if (Number(blk.cwTok || 0) > 0 || Number(blk.cwCost || 0) > 0) {
            lines.push(`<div style="display:flex;justify-content:space-between;gap:14px"><span>${esc(ta.cacheWrite)} (${esc(A.formatCompactToken(blk.cwTok || 0))})</span><strong>${esc(fmtMoney(blk.cwCost || 0))}</strong></div>`);
          }
          lines.push(`<div style="display:flex;justify-content:space-between;gap:14px"><span>${esc(ta.outLbl)} (${esc(A.formatCompactToken(blk.outTok))})</span><strong>${esc(fmtMoney(blk.outCost || 0))}</strong></div>`);
          if (blk.modelCosts?.length > 1) {
            lines.push(`<div style="color:var(--t3lui-fg-muted);margin-top:4px">${esc(ta.blockCostByModel)}</div>`);
            const rows = blk.modelCosts.slice(0, 5);
            const rest = blk.modelCosts.slice(5);
            if (rest.length) {
              rows.push({
                model: ta.blockCostOtherModels(rest.length),
                calls: rest.reduce((sum, item) => sum + item.calls, 0),
                cost: rest.reduce((sum, item) => sum + item.cost, 0),
                unpriced: rest.reduce((sum, item) => sum + item.unpriced, 0),
                estimated: rest.reduce((sum, item) => sum + Number(item.estimated || 0), 0)
              });
            }
            for (const item of rows) {
              const amount = fmtAnalyticsCost(item, ta);
              lines.push(`<div style="display:flex;justify-content:space-between;gap:14px"><span>${esc(item.model)}</span><strong style="white-space:nowrap">${esc(amount)}</strong></div>`);
            }
          }
          if (Number(blk.fastCalls || 0) > 0) {
            lines.push(`<div style="color:var(--t3lui-ta-c4);font-size:10.5px;margin-top:4px">${esc(ta.blockCostFastNote(blk.fastCalls))}</div>`);
          }
          if (miss > 0) {
            lines.push(`<div style="color:var(--t3lui-warn);font-size:10.5px;margin-top:4px;max-width:270px">${missingDetails}</div>`);
          }
          lines.push(`<div style="color:var(--t3lui-fg-muted);font-size:10.5px;margin-top:5px;border-top:1px solid var(--t3lui-border);padding-top:4px;max-width:260px;line-height:1.35">${esc(ta.blockCostNote)}</div>`);
          showTaTooltip(
            el,
            `<div style="font-weight:600;margin-bottom:5px">${esc(ta.blockCost)} · ${esc(fmtAnalyticsCost(blk, ta))}</div>
             <div style="font-size:11px;display:flex;flex-direction:column;gap:2px;font-family:var(--t3lui-font-mono)">${lines.join('')}</div>`
          );
        };
        el.onmouseleave = hideTaTooltip;
      });
    }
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
          ui.sessionsPage = 1;
          ui.selectedSessionId = null;
          renderAnalyticsDashboard();
        });
      });
    }
    if (clearBtn) clearBtn.disabled = activeFilters.length === 0;

    // 2. 6 Core KPI Cards (Magpie-inspired high-density summary)
    const tt = vm.totals;
    const dl = vm.deltas;
    const hasPricedCalls = tt.calls > tt.unpriced;
    const cacheLvl = vm.cacheRatePct !== null && vm.cacheRatePct < 80 ? 'warn' : 'ok';
    const blendedPer1M = vm.totalTokens > 0 ? (tt.cost / vm.totalTokens) * 1_000_000 : 0;
    const avgDurStr = A.formatDurationShort(vm.totalActiveDurationMs || 0, isZh());
    const speedPart = vm.avgTps ? ` · ${vm.avgTps.toFixed(0)} tok/s` : '';

    panel.querySelector('#t3lui-ta-kpis').innerHTML = `
      <div class="t3lui-ta-kpi">
        <div class="t3lui-ta-kpi-head">
          <span>${esc(ta.kpiSessionCount)}</span>
          ${dl ? renderDeltaBadge(dl.callsPct, '%') : ''}
        </div>
        <div class="t3lui-ta-kpi-val">${vm.sessionCount.toLocaleString()}</div>
        <div class="t3lui-ta-kpi-sub">
          <span>${esc(ta.medianP90(A.formatCompactToken(vm.medianSessionTokens || 0), A.formatCompactToken(vm.p90SessionTokens || 0)))}</span>
          <span>·</span>
          <span>${tt.calls.toLocaleString()} ${esc(ta.callsUnit)}</span>
        </div>
      </div>

      <div class="t3lui-ta-kpi">
        <div class="t3lui-ta-kpi-head">
          <span>${esc(ta.kpiTokens)}</span>
          ${dl ? renderDeltaBadge(dl.tokensPct, '%') : ''}
        </div>
        <div class="t3lui-ta-kpi-val">${esc(A.formatCompactToken(vm.totalTokens))}</div>
        <div class="t3lui-ta-kpi-sub">
          <span>${esc(ta.newIn)} ${esc(A.formatCompactToken(tt.inTok))}</span>
          <span>·</span>
          <span>${esc(ta.outLbl)} ${esc(A.formatCompactToken(tt.outTok))}</span>
          ${blendedPer1M > 0 ? `<span>·</span><span>${esc(ta.blendedPer1M(fmtMoney(blendedPer1M)))}</span>` : ''}
        </div>
      </div>

      <div class="t3lui-ta-kpi">
        <div class="t3lui-ta-kpi-head">
          <span>${esc(ta.kpiCost)}</span>
          <span class="t3lui-ta-kpi-badges">
            ${dl && hasPricedCalls ? renderDeltaBadge(dl.costPct, '%') : ''}
            ${renderUnpricedBadges(tt.unpriced, vm.models, ta)}
          </span>
        </div>
        <div class="t3lui-ta-kpi-val" title="${esc(ta.blockCostNote)}">${esc(fmtAnalyticsCost(tt, ta))}</div>
        <div class="t3lui-ta-kpi-sub">
          ${hasPricedCalls ? `<span>${esc(ta.avgDaily)} ${esc(fmtMoney(vm.avgDailyCostUsd))}</span>` : ''}
          ${vm.projectedMonthlyCostUsd > 0 ? `<span>·</span><span>${esc(ta.monthlyEst(fmtMoney(vm.projectedMonthlyCostUsd)))}</span>` : ''}
          ${tt.estimated > 0 ? `<span>·</span><span>${esc(ta.estimatedPrices(tt.estimated))}</span>` : ''}
        </div>
      </div>

      <div class="t3lui-ta-kpi">
        <div class="t3lui-ta-kpi-head">
          <span>${esc(ta.kpiCache)}</span>
          <span class="t3lui-ta-kpi-badge" data-level="${cacheLvl}">${esc(ta.cacheSaved(fmtMoney(tt.save)))}</span>
        </div>
        <div class="t3lui-ta-kpi-val">${esc(A.formatCompactToken(tt.crTok))}</div>
        <div class="t3lui-ta-kpi-sub">
          <span>${esc(ta.cacheHitRateSub(vm.cacheRatePct !== null ? `${vm.cacheRatePct.toFixed(1)}%` : '--'))}</span>
          ${dl && dl.cacheDiffPp !== null ? renderDeltaBadge(dl.cacheDiffPp, 'pp', 'cache') : ''}
        </div>
      </div>

      <div class="t3lui-ta-kpi">
        <div class="t3lui-ta-kpi-head"><span>${esc(ta.kpiActiveDur)}</span></div>
        <div class="t3lui-ta-kpi-val" style="font-size:19px">${esc(avgDurStr)}</div>
        <div class="t3lui-ta-kpi-sub">
          <span>${esc(ta.activeDays(vm.activeDaysCount))}</span>
          <span>·</span>
          <span>${vm.projects.length} ${esc(ta.projUnit)}${esc(speedPart)}</span>
        </div>
      </div>

      ${renderForecastCardHtml(vm, ta)}
    `;

    // Helper for Magpie-style vertical histogram
    const renderHistogramHtml = (buckets = [], maxCount = 0, unitText = '') => {
      const safeMax = Math.max(1, maxCount);
      return `<div class="t3lui-ta-hist-chart" style="grid-template-columns:repeat(${Math.max(1, buckets.length)},minmax(0,1fr))">${buckets
        .map((b) => {
          const pct = b.count > 0 ? Math.max(8, Math.round((b.count / safeMax) * 100)) : 0;
          return `<div class="t3lui-ta-hist-col" title="${esc(`${b.label}: ${b.count}${unitText}`)}">
            <span class="t3lui-ta-hist-val">${b.count}</span>
            <div class="t3lui-ta-hist-track"><div class="t3lui-ta-hist-bar" style="height:${pct}%"></div></div>
            <span class="t3lui-ta-hist-lbl">${esc(b.label)}</span>
          </div>`;
        })
        .join('')}</div>`;
    };

    const renderCompactSessionsList = (list = [], valueFormatter) => {
      if (!list.length) return '';
      const provBadges = { antigravity: 'AG', codex: 'CX', claude: 'CL', grok: 'GK', pi: 'PI' };
      return list
        .map((s) => {
          const badge = provBadges[s.provider] || String(s.provider || '').slice(0, 2).toUpperCase();
          return `<button type="button" class="t3lui-ta-top-sess-row" data-focus-sid="${esc(s.id)}">
            <span class="t3lui-ta-top-sess-ico">${esc(badge)}</span>
            <div class="t3lui-ta-top-sess-mid">
              <div class="t3lui-ta-top-sess-title" title="${esc(s.title)}">${esc(s.title)}</div>
              <div class="t3lui-ta-top-sess-sub">${esc(s.projectName)} · ${esc(s.pool)} · ${esc(s.primaryModel || '--')} · ${s.calls} ${esc(ta.callsUnit)}</div>
            </div>
            <span class="t3lui-ta-top-sess-val">${esc(valueFormatter(s))}</span>
          </button>`;
        })
        .join('');
    };

    // 2.2 Provider Split Strip (Overview)
    const provStrip = panel.querySelector('#t3lui-ta-provider-strip');
    if (provStrip) {
      const pList = vm.providerBreakdown || [];
      const provTotal = pList.reduce((sum, p) => sum + A.getMetricValue(p, ui.metric), 0);
      const provColors = { codex: '#10b981', claude: '#d97706', antigravity: '#2563eb', grok: '#e11d48', pi: '#0891b2' };
      const provLabels = { antigravity: 'Antigravity', codex: 'Codex', claude: 'Claude', grok: 'Grok', pi: 'Pi' };
      if (pList.length > 0 && provTotal > 0) {
        const barSegs = pList
          .map((p) => {
            const pct = (A.getMetricValue(p, ui.metric) / provTotal) * 100;
            if (pct <= 0) return '';
            const c = provColors[p.key] || '#71717a';
            return `<div class="t3lui-ta-prov-seg ${ui.provider === p.key ? 'is-active' : ''}" data-psel="${esc(p.key)}" style="width:${pct.toFixed(2)}%;background:${c}" title="${esc(`${provLabels[p.key] || p.key}: ${pct.toFixed(1)}%`)}"></div>`;
          })
          .join('');
        const chips = [
          `<button type="button" class="t3lui-ta-chip ${ui.provider === 'all' ? 'is-active' : ''}" data-psel="all">${esc(ta.providerAllChip)}</button>`
        ].concat(
          pList.map((p) => {
            const pct = ((A.getMetricValue(p, ui.metric) / provTotal) * 100).toFixed(1);
            const c = provColors[p.key] || '#71717a';
            return `<button type="button" class="t3lui-ta-chip ${ui.provider === p.key ? 'is-active' : ''}" data-psel="${esc(p.key)}">
              <span class="t3lui-ta-dot" style="background:${c}"></span>
              ${esc(provLabels[p.key] || p.key)} ${pct}% · ${esc(A.formatMetricValue(p, ui.metric, ui.currency, ui.usdToCnyRate))}
            </button>`;
          })
        );
        provStrip.innerHTML = `
          <div class="t3lui-ta-prov-head">
            <span class="t3lui-ta-filters-lbl">${esc(ta.providerSplitTitle)}</span>
            <div class="t3lui-ta-prov-bar">${barSegs}</div>
          </div>
          <div class="t3lui-ta-chips">${chips.join('')}</div>
        `;
        provStrip.hidden = false;
        provStrip.querySelectorAll('[data-psel]').forEach((el) => {
          el.addEventListener('click', () => {
            const val = el.getAttribute('data-psel') || 'all';
            ui.provider = ui.provider === val && val !== 'all' ? 'all' : val;
            ui.sessionsPage = 1;
            ui.selectedSessionId = null;
            renderAnalyticsDashboard();
          });
        });
      } else {
        provStrip.hidden = true;
        provStrip.innerHTML = '';
      }
    }

    // 2.5 Smart Diagnostic Insights (Overview)
    const insBox = panel.querySelector('#t3lui-ta-insights');
    if (insBox) {
      const insights = vm.insights || [];
      if (insights.length > 0) {
        insBox.hidden = false;
        insBox.innerHTML = insights
          .map(
            (ins, idx) => `<button type="button" class="t3lui-ta-insight-card" data-level="${esc(ins.level)}" data-ins-idx="${idx}">
              <div class="t3lui-ta-insight-title">${esc(ins.title)}</div>
              <div class="t3lui-ta-insight-detail">${esc(ins.detail)}</div>
            </button>`
          )
          .join('');
        insBox.querySelectorAll('[data-ins-idx]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const ins = insights[Number(btn.getAttribute('data-ins-idx'))];
            if (!ins) return;
            if (ins.actionType === 'lowCacheOnly') {
              ui.activeTab = 'sessions';
              ui.explorerMode = 'sessions';
              ui.lowCacheOnly = true;
              ui.sort = 'cost';
              ui.sessionsPage = 1;
              renderAnalyticsDashboard();
              panel.querySelector('#t3lui-ta-explorer-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            } else if (ins.actionType === 'sort') {
              ui.activeTab = 'sessions';
              ui.explorerMode = 'sessions';
              ui.sort = ins.actionValue || 'cost';
              ui.sessionsPage = 1;
              renderAnalyticsDashboard();
              panel.querySelector('#t3lui-ta-explorer-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            } else if (ins.actionType === 'filterModel') {
              toggleTaFilter('model', ins.actionValue);
            } else if (ins.actionType === 'filterScenario') {
              toggleTaFilter('scenario', ins.actionValue);
            } else if (ins.actionType === 'filterDate' && ins.actionValue) {
              toggleTaFilter('date', ins.actionValue);
            }
          });
        });
      } else {
        insBox.hidden = true;
        insBox.innerHTML = '';
      }
    }

    // 3A. Overview: Fixed 6-Month Heatmap + Vitality Panel
    const hmStage = panel.querySelector('#t3lui-ta-hm-stage');
    if (hmStage) {
      const todayStr = A.toLocalDateStr(Date.now());
      const hm = vm.heatmap;
      const colStep = 16;
      const monthsHtml = hm.monthLabels
        .map((ml) => `<span class="t3lui-ta-hm-month" style="left:${ml.col * colStep}px">${esc(ml.label)}</span>`)
        .join('');
      const colsHtml = hm.weeks
        .map(
          (week) =>
            `<div class="t3lui-ta-hm-col">${week
              .map((c) => {
                const sel = ui.filters.date === c.date;
                const isToday = c.inRange && c.date === todayStr;
                return `<button type="button" class="t3lui-ta-hm-cell ${sel ? 'is-selected' : ''} ${isToday ? 'is-today' : ''}" data-lvl="${c.level}" data-date="${c.inRange ? esc(c.date) : ''}"></button>`;
              })
              .join('')}</div>`
        )
        .join('');
      const dows = ta.dowLabels;
      const sd = vm.selectedDayDetail;
      const st = vm.streaks || { currentStreak: 0, longestStreak: 0, activeDays: 0, totalDays: 0, peakDay: null };
      const tierLabel = ta.vitalityTiers?.[sd?.vitality?.tier || 'idle'] || 'Idle';
      const dowNames = isZh() ? ['日', '一', '二', '三', '四', '五', '六'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const selMs = A.parseLocalDateMs(sd?.date);
      const selDow = Number.isFinite(selMs) ? (isZh() ? `周${dowNames[new Date(selMs).getDay()]}` : dowNames[new Date(selMs).getDay()]) : '';
      const statusTag = sd?.isFiltered
        ? `<button type="button" id="t3lui-ta-clear-day" class="t3lui-ta-filter-pill" style="font-size:10px;padding:1px 7px">${esc(ta.vitalityFilteredTag)}</button>`
        : `<span class="t3lui-ta-pill-meta" style="font-size:10px">${esc(sd?.isToday ? ta.vitalityTodayTag : ta.vitalityLatestTag)}</span>`;
      const selCr = sd?.cacheRatePct;
      const vitDelta = sd?.vitality?.deltaVsAvgPct;

      hmStage.innerHTML = `
        <div class="t3lui-ta-hm-layout">
          <div class="t3lui-ta-hm-left">
            <div class="t3lui-ta-hm-scroll">
              <div class="t3lui-ta-hm-inner">
                <div class="t3lui-ta-hm-months">${monthsHtml}</div>
                <div class="t3lui-ta-hm-body">
                  <div class="t3lui-ta-hm-days"><span>${esc(dows[0])}</span><span></span><span>${esc(dows[2])}</span><span></span><span>${esc(dows[4])}</span><span></span><span>${esc(dows[6])}</span></div>
                  <div class="t3lui-ta-hm-grid">${colsHtml}</div>
                </div>
              </div>
            </div>
            <div class="t3lui-ta-streak-strip">
              <span class="t3lui-ta-streak-item">
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="var(--t3lui-warn)" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>
                ${esc(ta.streakCurrent(st.currentStreak))}
              </span>
              <span class="t3lui-ta-streak-item">
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="var(--t3lui-ta-accent)" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/></svg>
                ${esc(ta.streakLongest(st.longestStreak))}
              </span>
              <span class="t3lui-ta-streak-item">${esc(ta.streakActive(st.activeDays, st.totalDays))}</span>
              ${
                st.peakDay
                  ? `<button type="button" class="t3lui-ta-streak-btn" data-peak-date="${esc(st.peakDay.date)}"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="var(--t3lui-ta-c1)" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>${esc(ta.streakPeak(st.peakDay.date.slice(5)))} · ${esc(fmtMoney(st.peakDay.cost))}</button>`
                  : ''
              }
            </div>
          </div>

          <div class="t3lui-ta-vitality-card">
            <div class="t3lui-ta-vitality-head">
              <div>
                <div class="t3lui-ta-vitality-title">${esc(ta.vitalityTitle)}</div>
                <div class="t3lui-ta-vitality-date">${esc(sd?.date || '--')} <span style="color:var(--t3lui-fg-muted);font-weight:400">${esc(selDow)}</span></div>
              </div>
              ${statusTag}
            </div>
            <div class="t3lui-ta-vitality-main">
              ${renderVitalityRingSvg(sd?.vitality?.score || 0, sd?.vitality?.tier || 'idle')}
              <div class="t3lui-ta-vitality-tier-box">
                <div class="t3lui-ta-vitality-tier-row">
                  <span class="t3lui-ta-vitality-lbl">${esc(ta.vitalityScoreLbl)}</span>
                  <span class="t3lui-ta-kpi-badge" data-tier="${esc(sd?.vitality?.tier || 'idle')}">${esc(tierLabel)}</span>
                </div>
                <div class="t3lui-ta-vitality-sub">
                  ${
                    sd?.totals?.calls > 0
                      ? vitDelta !== null && vitDelta !== undefined
                        ? esc(ta.vitalityVsAvg(vitDelta))
                        : esc(ta.vitalityHours(sd.activeHours || 1))
                      : esc(ta.vitalityNoActivity)
                  }
                </div>
              </div>
            </div>
            <div class="t3lui-ta-vitality-stats">
              <div><span class="t3lui-ta-vitality-k">${esc(ta.kpiCost)}</span><strong>${esc(fmtMoney(sd?.totals?.cost || 0))}</strong></div>
              <div><span class="t3lui-ta-vitality-k">${esc(ta.kpiTokens)}</span><strong>${esc(A.formatCompactToken(sd?.totalTokens || 0))}</strong></div>
              <div><span class="t3lui-ta-vitality-k">${esc(ta.colCalls)}</span><strong>${sd?.totals?.calls || 0} ${esc(ta.callsUnit)}${sd?.activeHours ? ` · ${esc(ta.vitalityHours(sd.activeHours))}` : ''}</strong></div>
              <div><span class="t3lui-ta-vitality-k">${esc(ta.colCache)}</span><strong>${selCr !== null && selCr !== undefined ? `${selCr.toFixed(1)}%` : '--'}</strong></div>
            </div>
            ${
              sd?.topModel
                ? `<div class="t3lui-ta-vitality-model">${esc(ta.vitalityTopModel)}: <strong>${esc(sd.topModel)}</strong></div>`
                : ''
            }
          </div>
        </div>
      `;

      const cellMap = new Map(hm.cells.map((c) => [c.date, c]));
      hmStage.querySelectorAll('.t3lui-ta-hm-cell[data-date]').forEach((btn) => {
        const d = btn.getAttribute('data-date');
        if (!d) return;
        btn.addEventListener('mouseenter', () => {
          const c = cellMap.get(d);
          if (!c) return;
          const cr = A.calcCacheRate(c.totals);
          const vScore = c.vitality?.score || 0;
          showTaTooltip(
            btn,
            `
            <div style="font-weight:600;margin-bottom:3px">${esc(c.date)} · ${esc(ta.vitalityScoreLbl)} ${vScore}</div>
            <div>${esc(fmtMoney(c.totals.cost))} · ${esc(A.formatCompactToken(A.getTotalTokens(c.totals)))} tok · ${c.totals.calls} ${esc(ta.callsUnit)}</div>
            <div style="color:var(--t3lui-fg-muted);font-size:10.5px;margin-top:2px">${esc(ta.colCache)} ${cr !== null ? `${cr.toFixed(1)}%` : '--'}${c.activeHours ? ` · ${c.activeHours}h` : ''}</div>
          `
          );
        });
        btn.addEventListener('mouseleave', hideTaTooltip);
        btn.addEventListener('click', () => toggleTaFilter('date', d));
      });
      hmStage.querySelector('#t3lui-ta-clear-day')?.addEventListener('click', () => {
        ui.filters.date = null;
        ui.sessionsPage = 1;
        renderAnalyticsDashboard();
      });
      hmStage.querySelector('[data-peak-date]')?.addEventListener('click', (e) => {
        const d = e.currentTarget.getAttribute('data-peak-date');
        if (d) toggleTaFilter('date', d);
      });
    }

    // 3B. Overview: Top Projects Bar List
    const ovProj = panel.querySelector('#t3lui-ta-ov-projects');
    if (ovProj) {
      const pList = vm.projects.slice(0, 8);
      const maxM = pList.reduce((m, p) => Math.max(m, A.getMetricValue(p, ui.metric)), 0) || 1;
      ovProj.innerHTML =
        pList.length === 0
          ? `<div class="t3lui-ta-sub">${esc(ta.noData)}</div>`
          : pList
              .map((p) => {
                const mv = A.getMetricValue(p, ui.metric);
                const wPct = Math.max(3, (mv / maxM) * 100);
                const active = ui.filters.projectKey === p.key;
                return `<button type="button" class="t3lui-ta-row-btn ${active ? 'is-active' : ''}" data-ov-pk="${esc(p.key)}">
                  <div class="t3lui-ta-row-top">
                    <span class="t3lui-ta-row-name">${esc(p.name)}</span>
                    <span class="t3lui-ta-row-vals">
                      <span>${esc(fmtMoney(p.cost))}</span>
                      <span style="color:var(--t3lui-fg-muted)">${esc(A.formatCompactToken(A.getTotalTokens(p)))}</span>
                    </span>
                  </div>
                  <div class="t3lui-ta-row-bar"><div style="width:${wPct.toFixed(1)}%;height:100%;background:var(--t3lui-ta-c1)"></div></div>
                  <div class="t3lui-ta-row-sub">
                    <span>${esc(p.providers.join(' / '))}</span>
                    <span>${p.sessionCount} ${esc(ta.sessionsUnit)} · ${p.calls} ${esc(ta.callsUnit)}</span>
                  </div>
                </button>`;
              })
              .join('');
      ovProj.querySelectorAll('[data-ov-pk]').forEach((b) => {
        b.addEventListener('click', () => toggleTaFilter('projectKey', b.getAttribute('data-ov-pk')));
      });
    }

    // 3C. Overview: 7x24 Weekday x Hour Matrix
    const ovMatrix = panel.querySelector('#t3lui-ta-ov-matrix');
    if (ovMatrix) {
      const mx = vm.weekdayHourMatrix;
      const dows = ta.dowLabels;
      const hoursHdr = Array.from({ length: 24 }, (_, h) => `<span>${h % 6 === 0 ? String(h) : ''}</span>`).join('');
      const rowsHtml = mx.grid
        .map(
          (row, dow) => `<div class="t3lui-ta-mx-row">
            <span class="t3lui-ta-mx-dow">${esc(isZh() ? `周${dows[dow]}` : dows[dow])}</span>
            <div class="t3lui-ta-mx-cells">
              ${row.map((c) => `<div class="t3lui-ta-mx-cell" data-lvl="${c.level}" data-dow="${dow}" data-hr="${c.hour}"></div>`).join('')}
            </div>
          </div>`
        )
        .join('');
      const peakStr =
        mx.peakHour !== null && mx.peakWeekday !== null
          ? `${isZh() ? '最忙：周' : 'Peak: '}${dows[mx.peakWeekday]} ${String(mx.peakHour).padStart(2, '0')}:00 · ${ta.nightShareLbl(mx.nightSharePct.toFixed(0))}`
          : '--';
      ovMatrix.innerHTML = `
        <div class="t3lui-ta-matrix is-wide">
          ${rowsHtml}
          <div class="t3lui-ta-mx-hdr"><span></span><div class="t3lui-ta-mx-hours">${hoursHdr}</div></div>
        </div>
        <div class="t3lui-ta-mx-foot">
          <span class="t3lui-ta-sub" style="margin:0">${esc(peakStr)}</span>
          <div class="t3lui-ta-hm-legend">
            <span>${esc(ta.less)}</span>
            <span class="t3lui-ta-hm-sw" data-lvl="0"></span>
            <span class="t3lui-ta-hm-sw" data-lvl="1"></span>
            <span class="t3lui-ta-hm-sw" data-lvl="2"></span>
            <span class="t3lui-ta-hm-sw" data-lvl="3"></span>
            <span class="t3lui-ta-hm-sw" data-lvl="4"></span>
            <span>${esc(ta.more)}</span>
          </div>
        </div>
      `;
      ovMatrix.querySelectorAll('.t3lui-ta-mx-cell').forEach((el) => {
        const dow = Number(el.getAttribute('data-dow'));
        const hr = Number(el.getAttribute('data-hr'));
        const c = mx.grid[dow]?.[hr];
        if (!c) return;
        el.addEventListener('mouseenter', () => {
          showTaTooltip(
            el,
            `<div style="font-weight:600;margin-bottom:3px">${esc(isZh() ? `周${dows[dow]}` : dows[dow])} ${String(hr).padStart(2, '0')}:00</div>
             <div>${esc(fmtMoney(c.cost))} · ${esc(A.formatCompactToken(c.inTok + c.crTok + c.cwTok + c.outTok))} tok · ${c.calls} ${esc(ta.callsUnit)}</div>`
          );
        });
        el.addEventListener('mouseleave', hideTaTooltip);
      });
    }

    // 3D. Overview: Top 5 Sessions
    const topSessBox = panel.querySelector('#t3lui-ta-top-sessions');
    if (topSessBox) {
      const topList = vm.topSessions || [];
      const topMode = ui.topSessionsMode || 'tokens';
      topSessBox.innerHTML =
        topList.length === 0
          ? `<div class="t3lui-ta-sub">${esc(ta.noData)}</div>`
          : renderCompactSessionsList(topList, (s) => {
              if (topMode === 'cost') return fmtAnalyticsCost(s, ta);
              if (topMode === 'active') return A.formatDurationShort(s.activeDurationMs || 0, isZh());
              return A.formatCompactToken(A.getTotalTokens(s));
            });
      topSessBox.querySelectorAll('[data-focus-sid]').forEach((btn) => {
        btn.addEventListener('click', () => focusSessionInExplorer(btn.getAttribute('data-focus-sid')));
      });
    }

    // 4A. Requests Tab: Daily/Monthly Bars
    const reqBars = panel.querySelector('#t3lui-ta-req-bars');
    if (reqBars) {
      const bars = vm.dailyBars;
      const max = vm.dailyBarMax || 1;
      const isMonthly = vm.trendMode === 'monthly';
      reqBars.innerHTML = `<div class="t3lui-ta-bars-chart" style="grid-template-columns:repeat(${Math.max(1, bars.length)},minmax(0,1fr))">${bars
        .map((b, idx) => {
          const tTot = b.totals;
          const pctH = Math.max(b.metricValue > 0 ? 4 : 0, Math.round((b.metricValue / max) * 100));
          const sum = Math.max(1, A.getTotalTokens(tTot));
          const outH = Math.round(((tTot.outTok || 0) / sum) * pctH);
          const crH = Math.round(((tTot.crTok || 0) / sum) * pctH);
          const inH = Math.max(0, pctH - outH - crH);
          const sel = !isMonthly && ui.filters.date === b.date;
          const showLbl = bars.length <= 16 || idx % 3 === 0 || idx === bars.length - 1;
          return `<div class="t3lui-ta-bar-col ${sel ? 'is-selected' : ''}" data-bidx="${idx}" ${!isMonthly ? `data-bdate="${esc(b.date)}"` : ''}>
            <div class="t3lui-ta-bar-track">
              <div class="t3lui-ta-bar-seg-out" style="height:${outH}%"></div>
              <div class="t3lui-ta-bar-seg-cache" style="height:${crH}%"></div>
              <div class="t3lui-ta-bar-seg-in" style="height:${inH}%"></div>
            </div>
            <span class="t3lui-ta-bar-lbl">${showLbl ? esc(b.label) : ''}</span>
          </div>`;
        })
        .join('')}</div>`;
      reqBars.querySelectorAll('[data-bidx]').forEach((el) => {
        const b = bars[Number(el.getAttribute('data-bidx'))];
        if (!b) return;
        el.addEventListener('mouseenter', () => {
          const cr = A.calcCacheRate(b.totals);
          showTaTooltip(
            el,
            `<div style="font-weight:600;margin-bottom:3px">${esc(b.date)}</div>
             <div>${esc(fmtMoney(b.totals.cost))} · ${esc(A.formatCompactToken(b.totalTok))} tok · ${b.totals.calls} ${esc(ta.callsUnit)}</div>
             <div style="color:var(--t3lui-fg-muted);font-size:10.5px;margin-top:2px">${esc(ta.colCache)} ${cr !== null ? `${cr.toFixed(1)}%` : '--'}${b.activeDays ? ` · ${ta.activeDays(b.activeDays)}` : ''}</div>`
          );
        });
        el.addEventListener('mouseleave', hideTaTooltip);
      });
      reqBars.querySelectorAll('[data-bdate]').forEach((el) => {
        el.addEventListener('click', () => toggleTaFilter('date', el.getAttribute('data-bdate')));
      });
    }

    renderRequestBlocks(panel, vm.requestWindows);
    lastBlockRenderMinute = Math.floor(Date.now() / 60_000);

    // 4C. Requests Tab: 24h Distribution Bars
    const reqHourly = panel.querySelector('#t3lui-ta-req-hourly');
    if (reqHourly) {
      const mx = vm.weekdayHourMatrix;
      const dows = ta.dowLabels;
      const hrs = vm.hourlyBuckets;
      const max = vm.hourlyMax || 1;
      reqHourly.innerHTML = `
        <div class="t3lui-ta-hourly-summary">
          <span class="t3lui-ta-pill-meta">${esc(mx.peakHour !== null ? ta.peakHourLbl(String(mx.peakHour).padStart(2, '0')) : '--')}</span>
          <span class="t3lui-ta-pill-meta">${esc(mx.peakWeekday !== null ? ta.peakDayLbl(dows[mx.peakWeekday]) : '--')}</span>
          <span class="t3lui-ta-pill-meta">${esc(ta.nightShareLbl(mx.nightSharePct.toFixed(0)))}</span>
        </div>
        <div class="t3lui-ta-bars-chart" style="grid-template-columns:repeat(24,minmax(0,1fr))">${hrs
          .map((h) => {
            const val = A.getMetricValue(h, ui.metric);
            const pctH = Math.max(val > 0 ? 4 : 0, Math.round((val / max) * 100));
            return `<div class="t3lui-ta-bar-col" data-hr="${h.hour}">
              <div class="t3lui-ta-bar-track"><div class="t3lui-ta-bar-seg-hour" style="height:${pctH}%"></div></div>
              <span class="t3lui-ta-bar-lbl">${h.hour % 3 === 0 ? esc(h.label) : ''}</span>
            </div>`;
          })
          .join('')}</div>
      `;
      reqHourly.querySelectorAll('[data-hr]').forEach((el) => {
        const h = hrs[Number(el.getAttribute('data-hr'))];
        if (!h) return;
        el.addEventListener('mouseenter', () => {
          showTaTooltip(
            el,
            `<div style="font-weight:600;margin-bottom:3px">${esc(h.label)}:00 – ${esc(h.label)}:59</div>
             <div>${esc(fmtMoney(h.cost))} · ${esc(A.formatCompactToken(h.inTok + h.crTok + h.cwTok + h.outTok))} tok · ${h.calls} ${esc(ta.callsUnit)}</div>`
          );
        });
        el.addEventListener('mouseleave', hideTaTooltip);
      });
    }

    // 5A. Sessions Tab: Session Shape Histogram
    const shapeBox = panel.querySelector('#t3lui-ta-shape-chart');
    const shapeMeta = panel.querySelector('#t3lui-ta-shape-meta');
    if (shapeBox) {
      const sh = vm.sessionShape;
      if (shapeMeta) shapeMeta.textContent = `${sh.sessionCount} ${ta.sessionsUnit}`;
      shapeBox.innerHTML = `
        ${renderHistogramHtml(sh.buckets, sh.maxCount, ` ${ta.sessionsUnit}`)}
        <div class="t3lui-ta-sub" style="margin-top:8px">${esc(sh.caption)}</div>
      `;
    }

    // 5B. Sessions Tab: Top Skills
    const skillsBody = panel.querySelector('#t3lui-ta-skills-body');
    if (skillsBody) {
      const skills = vm.toolUsage?.skills || [];
      if (skills.length === 0) {
        skillsBody.innerHTML = `<div class="t3lui-ta-empty-center">${esc(ta.skillsEmpty)}</div>`;
      } else {
        const maxSk = skills.reduce((m, s) => Math.max(m, s.calls), 0) || 1;
        skillsBody.innerHTML = `<div class="t3lui-ta-list">${skills
          .map((sk) => {
            const wPct = Math.max(4, (sk.calls / maxSk) * 100);
            return `<div class="t3lui-ta-tool-row">
              <div class="t3lui-ta-row-top">
                <span class="t3lui-ta-row-name">/${esc(sk.name)}</span>
                <span class="t3lui-ta-row-vals"><span>${sk.calls}</span><span style="color:var(--t3lui-fg-muted)">${sk.sessions} ${esc(ta.sessionsUnit)} · ${sk.sharePct.toFixed(0)}%</span></span>
              </div>
              <div class="t3lui-ta-row-bar"><div style="width:${wPct.toFixed(1)}%;height:100%;background:var(--t3lui-ta-c3)"></div></div>
            </div>`;
          })
          .join('')}</div>`;
      }
    }

    // 5C. Sessions Tab: Tool Usage & Categories
    const toolsBody = panel.querySelector('#t3lui-ta-tools-body');
    const toolsMeta = panel.querySelector('#t3lui-ta-tools-meta');
    if (toolsBody) {
      const tu = vm.toolUsage || { totalToolCalls: 0, toolSessionsCount: 0, tools: [], categories: [] };
      if (toolsMeta) toolsMeta.textContent = `${tu.totalToolCalls.toLocaleString()} ${ta.callsUnit} · ${tu.toolSessionsCount} ${ta.sessionsUnit}`;
      if (tu.tools.length === 0) {
        toolsBody.innerHTML = `<div class="t3lui-ta-sub">${esc(ta.toolsEmpty)}</div>`;
      } else {
        const catColors = { bash: '#f59e0b', file: '#3b82f6', search: '#06b6d4', agent: '#10b981', other: '#71717a' };
        const maxTool = tu.tools[0]?.calls || 1;
        const leftRows = tu.tools
          .map((tl) => {
            const wPct = Math.max(4, (tl.calls / maxTool) * 100);
            const c = catColors[tl.category] || '#71717a';
            return `<div class="t3lui-ta-tool-row">
              <div class="t3lui-ta-tool-line">
                <span class="t3lui-ta-tool-name"><span class="t3lui-ta-dot" style="background:${c}"></span>${esc(tl.name)}</span>
                <div class="t3lui-ta-row-bar" style="flex:1"><div style="width:${wPct.toFixed(1)}%;height:100%;background:${c}"></div></div>
                <span class="t3lui-ta-row-vals">
                  <strong>${tl.calls}</strong>
                  <span style="color:var(--t3lui-fg-muted)">${tl.sessions} ${esc(ta.sessionsUnit)}</span>
                  <span style="color:var(--t3lui-fg-muted)">${tl.sharePct.toFixed(0)}%</span>
                </span>
              </div>
            </div>`;
          })
          .join('');

        const catSegs = tu.categories
          .map((cat) => `<div style="width:${cat.sharePct.toFixed(2)}%;height:100%;background:${catColors[cat.key] || '#71717a'}" title="${esc(`${ta.toolCatNames[cat.key] || cat.key}: ${cat.calls}`)}"></div>`)
          .join('');
        const catLegend = tu.categories
          .map(
            (cat) => `<li class="t3lui-ta-tool-cat">
              <span class="t3lui-ta-swatch" style="background:${catColors[cat.key] || '#71717a'}"></span>
              <span>${esc(ta.toolCatNames[cat.key] || cat.key)}</span>
              <strong>${cat.calls.toLocaleString()}</strong>
            </li>`
          )
          .join('');

        toolsBody.innerHTML = `<div class="t3lui-ta-tool-grid">
          <div class="t3lui-ta-tool-bars">${leftRows}</div>
          <div class="t3lui-ta-tool-cat-box">
            <div class="t3lui-ta-row-bar t3lui-ta-tool-cat-bar" aria-hidden="true">${catSegs}</div>
            <ul class="t3lui-ta-tool-cat-list">${catLegend}</ul>
          </div>
        </div>`;
      }
    }

    // 6. Context Health Tab
    const ctxKpis = panel.querySelector('#t3lui-ta-ctx-kpis');
    if (ctxKpis) {
      const cs = vm.contextStats;
      ctxKpis.innerHTML = `
        <div class="t3lui-ta-kpi">
          <div class="t3lui-ta-kpi-head"><span>${esc(ta.ctxPeakKpi)}</span></div>
          <div class="t3lui-ta-kpi-val">${esc(A.formatCompactToken(cs.peakPromptTok || 0))}</div>
          <div class="t3lui-ta-kpi-sub">${esc(ta.activeDays(vm.activeDaysCount))}</div>
        </div>
        <div class="t3lui-ta-kpi">
          <div class="t3lui-ta-kpi-head"><span>${esc(ta.ctxMedianP90Kpi)}</span></div>
          <div class="t3lui-ta-kpi-val">${esc(A.formatCompactToken(cs.medianPromptTok || 0))}</div>
          <div class="t3lui-ta-kpi-sub">p90 ${esc(A.formatCompactToken(cs.p90PromptTok || 0))}</div>
        </div>
        <div class="t3lui-ta-kpi">
          <div class="t3lui-ta-kpi-head"><span>${esc(ta.ctxCacheHealthKpi)}</span></div>
          <div class="t3lui-ta-kpi-val">${vm.cacheRatePct !== null ? `${vm.cacheRatePct.toFixed(1)}%` : '--'}</div>
          <div class="t3lui-ta-kpi-sub">${esc(ta.cacheSaved(fmtMoney(tt.save)))}</div>
        </div>
        <div class="t3lui-ta-kpi">
          <div class="t3lui-ta-kpi-head"><span>${esc(ta.ctxHeavyKpi)}</span></div>
          <div class="t3lui-ta-kpi-val">${cs.heavySessionCount}</div>
          <div class="t3lui-ta-kpi-sub">${vm.sessionCount} ${esc(ta.sessionsUnit)}</div>
        </div>
      `;
    }
    const ctxScale = panel.querySelector('#t3lui-ta-ctx-scale-chart');
    if (ctxScale) {
      ctxScale.innerHTML = renderHistogramHtml(vm.contextStats.promptBuckets, vm.contextStats.promptMaxCount, ` ${ta.sessionsUnit}`);
    }
    const ctxCache = panel.querySelector('#t3lui-ta-ctx-cache-chart');
    if (ctxCache) {
      ctxCache.innerHTML = renderHistogramHtml(vm.contextStats.cacheBuckets, vm.contextStats.cacheMaxCount, ` ${ta.sessionsUnit}`);
    }
    const ctxHeaviest = panel.querySelector('#t3lui-ta-ctx-heaviest');
    if (ctxHeaviest) {
      const list = vm.contextStats.heaviestSessions || [];
      ctxHeaviest.innerHTML = list.length
        ? renderCompactSessionsList(list, (s) => `${A.formatCompactToken(s.maxPromptTok)}`)
        : `<div class="t3lui-ta-sub">${esc(ta.noData)}</div>`;
      ctxHeaviest.querySelectorAll('[data-focus-sid]').forEach((btn) => {
        btn.addEventListener('click', () => focusSessionInExplorer(btn.getAttribute('data-focus-sid')));
      });
    }
    const ctxLowCache = panel.querySelector('#t3lui-ta-ctx-lowcache');
    if (ctxLowCache) {
      const list = vm.contextStats.lowCacheSessions || [];
      ctxLowCache.innerHTML = list.length
        ? renderCompactSessionsList(list, (s) => `${s.cacheRatePct.toFixed(1)}% · ${fmtMoney(s.cost)}`)
        : `<div class="t3lui-ta-sub">${esc(ta.ctxNoLowCache)}</div>`;
      ctxLowCache.querySelectorAll('[data-focus-sid]').forEach((btn) => {
        btn.addEventListener('click', () => focusSessionInExplorer(btn.getAttribute('data-focus-sid')));
      });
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
                    <span>${esc(fmtAnalyticsCost(it, ta))}</span>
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
                    <span>${esc(fmtAnalyticsCost(sc, ta))}</span>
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
    if (disposed) return;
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
    if (disposed) return;
    ensureStyle();
    renderSidebarQuotaCard();
    renderHeaderPoolPill();
    renderTelemetryPill();
    quotaPopover.refreshIfOpen();
    telemetryPopover.refreshIfOpen();
    syncSettingsAnalyticsMount();
    renderAnalyticsForecastOnly();
  }

  function applyQuotaAccounts() {
    const localAccounts = state.localQuotaAccounts;
    const localDrivers = new Set(localAccounts.map(({ driver }) => driver));
    // Native-only integrations can still supply accounts that the local CLI readers don't cover.
    const supplemental = readQuotasFromRegistry().filter(({ driver }) => !localDrivers.has(driver));
    state.accounts = [...localAccounts, ...supplemental];
    state.primaryAccount = Q.selectPrimaryAccount(state.accounts, {
      autoFollowProvider: config.quota?.autoFollowProvider !== false,
      pinnedProviderId: config.quota?.pinnedProviderId || null,
      activeProviderInstanceId: state.activeProviderInstanceId,
      activeDriver: state.activeDriver
    });
  }

  async function refreshAllData() {
    const envId = extractActiveEnvIdFromUrl();
    if (envId) state.lastEnvId = envId;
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

    if (!state.localQuotaPending && state.quotaRefresh !== 'pending' && config.enabled !== false &&
        (config.modules?.quotaBar !== false || config.modules?.headerPoolPill !== false || config.modules?.tokenAnalytics !== false)) {
      state.localQuotaPending = daemonFetch('/api/quota', { signal: AbortSignal.timeout(3000) })
        .then(({ accounts }) => { state.localQuotaAccounts = accounts; })
        .catch(() => { state.localQuotaAccounts = state.localQuotaAccounts.map((account) => ({ ...account, stale: true })); })
        .finally(() => { state.localQuotaPending = null; });
    }
    await state.localQuotaPending;
    applyQuotaAccounts();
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
    if (state.analyticsActive && state.taUi?.activeTab === 'requests' && Math.floor(Date.now() / 60_000) !== lastBlockRenderMinute) {
      void fetchTokenAnalyticsData();
    }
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
    disposed = true;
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
