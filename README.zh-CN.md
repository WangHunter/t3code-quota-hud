# t3code-quota-hud

[English](README.md) | **简体中文**

[![Version](https://img.shields.io/badge/version-0.3.1-3D6470.svg)](https://github.com/WangHunter/t3code-quota-hud/releases)
[![Node](https://img.shields.io/badge/node-%3E%3D22.13.0-339933.svg)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/WangHunter/t3code-quota-hud/actions/workflows/ci.yml/badge.svg)](https://github.com/WangHunter/t3code-quota-hud/actions/workflows/ci.yml)

面向 **T3 Code** 桌面端的非侵入式**订阅额度看板 + 实时 Token 遥测 HUD 插件**——基于本地 CDP 热注入与只读 SQLite / 本地日志解析，零修改 `app.asar` / `server.asar`，零接触凭据，支持客户端更新后自动自愈，随时一键无损卸载。

---

## 实机效果

### 订阅额度看板 & 实时 Token 遥测 HUD

| 侧边栏常驻额度卡片 | 多订阅与分池详情弹窗 | 实时 Token 遥测胶囊与详情卡 |
| :---: | :---: | :---: |
| ![侧边栏常驻额度卡片](docs/screenshots/quota-card.png) | ![多订阅与分池详情弹窗](docs/screenshots/quota-popover.png) | ![实时 Token 遥测胶囊与详情卡](docs/screenshots/telemetry-popover.png) |

### 独立全景「本地扩展 → Token 统计」看板

| 概览 | 会话明细 |
| :---: | :---: |
| ![Token 统计概览](docs/screenshots/token-analytics-overview.png) | ![Token 统计会话明细](docs/screenshots/token-analytics-sessions.png) |

**请求页的当前 5 小时窗口与悬停费用明细**

![当前请求窗口、API 等效费用拆分与默认折叠的历史窗口](docs/screenshots/token-analytics-requests.png)

---

## 核心特性

### 1. 订阅额度看板（Quota HUD）
- **左下角常驻额度卡片**：挂载在侧边栏底部，实时显示周限额与 5h 限额剩余百分比、红/橙/绿三级预警色及重置倒计时。
- **匀速消耗基准线**：额度条上的竖线表示按时间匀速消耗时，当前时刻应剩余的额度比例。
- **本机 CLI 额度**：后台通过 `codex app-server` 和 `agy usage --json` 读取 CLI 当前登录账号的额度。界面读取快照时最多每分钟发起一次自动查询，手动刷新最短间隔为 15 秒。将 `quota.autoRefresh` 设为 `false` 可改为仅点击「刷新」时查询 CLI。
- **订阅来源与回退**：本机读数优先。Antigravity CLI 不可用时，可显示桌面快照并标记为缓存。其他尚无本机读数的订阅仍兼容 T3 Code 的 `usageLimits` 和外部 Hub。额度卡默认随对话切换，也可在弹窗锁定。
- **自动隐藏无额度占位项**：仅展示实际返回了配额窗口的订阅账号，节省弹窗空间。
- **三种样式 + 窄边栏自适应**：支持 `进度条 / 圆环 / 极简` 三种外观，侧边栏宽度 `< 110px` 时自动折叠为紧凑双圆环。
- **顶栏独立模型池胶囊**：当 Antigravity 对话切换到独立计费池（如 Claude / GPT / Argon / 3P）时，顶栏自动浮现该池剩余额度胶囊。
- **详情浮窗**：各订阅共用额度行，Antigravity 按 Gemini、Claude / GPT 等模型池分组。支持刷新本机额度并直达 Token 统计看板，继承 T3 Code 日夜与自定义主题 CSS 变量。

### 2. 输入框底栏实时遥测胶囊与详情卡（Telemetry HUD）
- **底栏低干扰状态胶囊**：展示上下文占用圆环 + `tok/s · TTFT`，流式输出时带实时呼吸灯。
- **悬浮详情卡**：
  - **当前轮次**：轮次/步数/总耗时、生成速度（流式 | 端到端）、响应耗时（TTFT | 流式 | 总计）、本轮净增与缓存率徽章、思考链 vs 正文/工具双色输出比例条。
  - **会话总计**：总提问轮数 / 总调用次数、上下文进度条与占比、全轮次平均缓存率。
- **多 Provider 只读解析**：
  - **Antigravity**：只读解析 `antigravity-acp/conversations/<id>.db`（SQLite + Protobuf `gen_metadata`）。
  - **Codex / Claude**：只读解析本地会话 JSONL 与 T3 `statev2.sqlite` 的 `contextUsage`，并结合前端流式计时补全实时指标。

### 3. 独立全景「本地扩展 → Token 统计」看板
- **独立导航挂载与一键直达**：在 T3 Code 设置页左侧导航自动注入与原生样式融为一体的 **「本地扩展 → Token 统计」** 分组，并在配额弹窗底部提供直达按钮。
- **4 大专注子视图导航（`概览 | 请求 | 会话 | 上下文`）**：共用顶栏全局筛选（`$ USD / ¥ CNY`、带口径公式说明的指标切换、时间范围、Agent 与联动芯片），结构清爽不拥挤。
- **全 Agent 只读增量聚合（`core/analytics.mjs`）**：自动融合 T3 原生 `usage-scan-cache-v*.json`（Codex / Claude / Grok / Pi）、Antigravity `conversations/*.db`、`statev2.sqlite` 会话标题/工具/Skills 轨迹，以及本机 `usage-model-rates.json` 定价库。
- **6 张核心 KPI 与环比洞察**：会话数（附**中位数与 P90 Token**）、TOKEN 总量（含均价 `$/1M`）、API 等效费用（`$ USD / ¥ CNY` 一键切换、环比徽章与月估算）、缓存读取与累计省钱金额、去空闲**真实活跃时长**，以及**实时订阅额度燃尽预测**。
- **固定近半年热力图 + 所选日期活力值**：热力图固定展示近半年（26 周）编码轨迹，右侧并排展示**所选日期活力值（0–100 评分环、等级、较日均涨幅、连续活跃 Streak 与峰值日）**。
- **请求窗口与费用明细**：5 小时窗口区仅展示已获取订阅额度的 Agent。订阅暂无进行中的本地用量窗口时，展示剩余额度和已返回的重置时间。可按 Agent 筛选或展开近 14 天历史。悬停金额可看输入、缓存和输出费用，多模型窗口还会按模型分项。金额优先采用用量记录中的金额，其余按可匹配的 API 费率折算，缺价调用单独标记。实际支出以订阅或中转账单为准。
- **会话深度分析与上下文健康**：支持**会话形态分布（消息/时长/工具调用）**、**TOOL 使用排行与 5 类占比**、**常用 Skills 统计**、**单次上下文规模与缓存命中分布**、每页 10 条分页会话明细（6 列防裁切 + 行内详情抽屉 + **一键跳转 T3 对话 ↗**）及一键**复制 Markdown 摘要 / 导出 JSON / CSV**。

### 4. 无侵入架构与升级自愈
- **零修改安装包**：不触碰 `app.asar` / `server.asar` 与可执行文件签名。
- **零外部 npm 依赖**：纯 Node.js 22+ 原生模块（`node:sqlite`、原生 `WebSocket`、`node:http`）。
- **抗更新守护进程（Windows）**：
  - 通过用户级计划任务 `T3LocalUiDaemon` 独立托管，脱离 T3 Code 进程树与 Job Object，重启客户端不掉线。
  - **快捷方式自动自愈（`shortcutAutoHeal`）**：检测到 T3 Code 自动更新或切换渠道（Beta ↔ Nightly ↔ Stable）时，后台自动修补新快捷方式。
  - **更新 / 冷启动安全 CDP 接力（`cdpAutoRelaunch`）**：当检测到刚启动（前 `25s` `--updated` / `12s` 普通冷启动）的无调试端口进程，且 `statev2.sqlite-wal` 无活跃写入、未处于 60 秒冷却期内时，自动优雅接力重启并透传系统代理；绝不打断正在进行的活跃对话。

---

## 工作原理

```mermaid
flowchart LR
  T3["T3 Code Desktop (Electron)"] -- "DevToolsActivePort (CDP)" --> Daemon["core/daemon.mjs"]
  Daemon -- "Runtime.evaluate 热注入" --> UI["core/runtime.js + theme.css"]
  UI -- "补充额度来源" --> Quotas["T3 原生 usageLimits 状态"]
  UI -- "127.0.0.1 + 随机 Token API" --> Daemon
  Daemon -- "读取订阅额度" --> CLI["Codex CLI / Antigravity CLI"]
  Daemon -- "只读解析 (node:sqlite / JSONL / LevelDB)" --> Logs["statev2.sqlite + 本地日志与缓存"]
```

---

## 环境要求

- **Node.js `>= 22.13.0`**（需要内置 `node:sqlite` 与原生 `WebSocket`）
- **T3 Code 桌面端**（Windows 完整支持计划任务保活与自愈；macOS 支持命令行管理）

---

## 快速开始

### 方式一：复制一句话给 AI Agent 一键安装（推荐）
直接发给你的 AI 编程助手（Claude Code / Codex / Antigravity / T3 Code 等）：

> 请克隆 `https://github.com/WangHunter/t3code-quota-hud.git`，阅读其中的 `SKILL.md`，然后按步骤运行 `node install.mjs doctor` 和 `node install.mjs install` 帮我部署并验收 `t3code-quota-hud`。

### 方式二：命令行手动安装

```bash
git clone https://github.com/WangHunter/t3code-quota-hud.git
cd t3code-quota-hud

# 一步安装并自动重启 T3 Code（请在外部终端、客户端空闲时运行）
node install.mjs install --relaunch

# 等待 T3 Code 重开约 3 秒后验收注入状态
node install.mjs verify
```

### 日常管理命令

```bash
node install.mjs doctor        # 环境体检（Node、可执行文件、日志、快捷方式、CDP 与守护进程）
node install.mjs status        # 查看守护进程、计划任务与 CDP 连接状态
node install.mjs verify        # 校验页面内样式、额度卡片、遥测胶囊与订阅源数量
node install.mjs relaunch      # 重启 T3 Code 并开启 --remote-debugging-port=0（支持内置终端直接跑）
node install.mjs start-daemon  # 启动后台守护进程
node install.mjs stop-daemon   # 停止后台守护进程
node install.mjs uninstall     # 无损卸载（立即清理页面 UI、停守护进程、删计划任务、还原快捷方式）
node install.mjs uninstall --purge  # 卸载并一并清除 ~/.t3/local-ui/user/config.json
```

---

## 配置项

用户配置保存在 `~/.t3/local-ui/user/config.json`（升级时保留，弹窗内修改也会自动持久化）：

```json
{
  "enabled": true,
  "language": "zh-CN",
  "modules": {
    "quotaBar": true,
    "headerPoolPill": true,
    "telemetryPill": true,
    "tokenAnalytics": true,
    "shortcutAutoHeal": true,
    "cdpAutoRelaunch": true
  },
  "quota": {
    "style": "bar",
    "clickAction": "popover",
    "show5hReset": false,
    "autoFollowProvider": true,
    "pinnedProviderId": null,
    "warnThresholdPct": 25,
    "critThresholdPct": 10
  },
  "telemetry": {
    "pollIntervalMs": 2000,
    "showContextRing": true,
    "showInDraft": false
  },
  "analytics": {
    "currency": "USD",
    "usdToCnyRate": 7.25,
    "defaultRangeDays": 30,
    "defaultMetric": "cost"
  }
}
```

将 `"language"` 改为 `"en"` 即可切换插件界面为英文，`"zh-CN"` 为简体中文。

---

## 开发与测试

```bash
npm test
```

详见 [CONTRIBUTING.md](CONTRIBUTING.md)、[SECURITY.md](SECURITY.md) 与 [CHANGELOG.md](CHANGELOG.md)。

---

## 安全边界与免责声明

- **额度数据**：插件读取 T3 Code 原生订阅额度，并在需要时使用 Antigravity 桌面端的本地额度快照。
- **免责声明**：本项目为独立开源社区辅助工具，与 T3 Code 及任何模型服务商无官方关联。运行时前端注入依赖客户端调试端口与内部状态结构，可能随上游版本更新需要适配；软件按「现状（AS IS）」提供，可随时通过 `node install.mjs uninstall` 一键无损还原。

---

## 致谢

- 灵感与部分架构设计致敬社区项目 [`Anarcadia/chuanban-antigravity-theme-patch`](https://github.com/Anarcadia/chuanban-antigravity-theme-patch) 与 [`ghang/ghang-antigravity-local-ui`](https://github.com/ghang/ghang-antigravity-local-ui)。
- 感谢 [`pingdotgg/t3code`](https://github.com/pingdotgg/t3code) 提供的优秀多 Agent 控制平面。

## 许可证

基于 [MIT License](LICENSE) 开源。
