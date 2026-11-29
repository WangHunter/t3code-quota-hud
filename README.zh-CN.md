# t3code-quota-hud

[English](README.md) | **简体中文**

[![Version](https://img.shields.io/badge/version-0.3.0-3D6470.svg)](https://github.com/WangHunter/t3code-quota-hud/releases)
[![Node](https://img.shields.io/badge/node-%3E%3D22.13.0-339933.svg)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/WangHunter/t3code-quota-hud/actions/workflows/ci.yml/badge.svg)](https://github.com/WangHunter/t3code-quota-hud/actions/workflows/ci.yml)

面向 **T3 Code** 桌面端的非侵入式**订阅额度看板 + 实时 Token 遥测 HUD 插件**——基于本地 CDP 热注入与只读 SQLite / 本地日志解析，零修改 `app.asar` / `server.asar`，零接触凭据，支持客户端更新后自动自愈，随时一键无损卸载。

---

## 实机效果

| 侧边栏常驻额度卡片 | 多订阅与分池详情弹窗 | 实时 Token 遥测胶囊与详情卡 |
| :---: | :---: | :---: |
| ![侧边栏常驻额度卡片](docs/screenshots/quota-card.png) | ![多订阅与分池详情弹窗](docs/screenshots/quota-popover.png) | ![实时 Token 遥测胶囊与详情卡](docs/screenshots/telemetry-popover.png) |

---

## 核心特性

### 1. 订阅额度看板（Quota HUD）
- **左下角常驻额度卡片**：挂载在侧边栏底部，实时显示周限额与 5h 限额剩余百分比、红/橙/绿三级预警色及重置倒计时。
- **多订阅自动跟随 & 一键锁定**：直接复用 T3 Code 服务端推送的前端 `usageLimits` 状态（兼容 **Antigravity、ChatGPT / Codex、Claude** 及外部 Hub 配额源），默认自动跟随当前对话所选 Provider 切换，弹窗内可一键锁定指定主力账号。
- **Antigravity 额度查询**：原生额度不可用时读取 T3 本地保存的访问令牌，通过 curl 查询 Google 额度接口。查询失败或令牌过期时使用本地额度缓存，插件不保存令牌。
- **自动隐藏无额度占位项**：仅展示实际返回了配额窗口的订阅账号，节省弹窗空间。
- **三种样式 + 窄边栏自适应**：支持 `进度条 / 圆环 / 极简` 三种外观，侧边栏宽度 `< 110px` 时自动折叠为紧凑双圆环。
- **顶栏独立模型池胶囊**：当 Antigravity 对话切换到独立计费池（如 Claude / GPT / Argon / 3P）时，顶栏自动浮现该池剩余额度胶囊。
- **详情浮窗**：支持 Antigravity 分池卡片（Gemini / Claude & GPT，周限额优先）、原生刷新命令触发及一键跳转 T3 Code 用量页，完整继承 T3 Code 日夜与自定义主题 CSS 变量。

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
- **全引擎只读增量聚合（`core/analytics.mjs`）**：自动融合 T3 原生 `usage-scan-cache-v*.json`（Codex / Claude / Grok / Pi）、Antigravity `conversations/*.db`、`statev2.sqlite` 会话标题与工程目录，以及本机 `usage-model-rates.json` 定价库，带磁盘增量缓存与秒级内存热响应。
- **6 张核心 KPI + USD/CNY 一键切换**：API 等效费用（右上角一键切换 `$ USD / ¥ CNY` 并持久化）、Token 四分项结构、Prompt Cache 命中率与**累计缓存省钱金额**、会话与子 Agent 规模、平均推理速度/TTFT/思考链占比，以及**实时订阅额度与燃尽耗尽预测**。
- **多维可视化与全页交叉联动**：提供 GitHub 风格日历贡献热力图、每日三色堆叠趋势柱图与 24 小时活跃时段分布；点击任意日期、具体模型、配额池、6 大工作场景或工作区项目，全页即时联动筛选。
- **会话与项目浏览器 + 数据导出**：支持关键词搜索、9 种多维排序、`<80%` 低缓存预警筛选、父会话展开子 Agent 轨迹，以及一键导出 **JSON / CSV**（含 UTF-8 BOM）。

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
  UI -- "只读 React Fiber / Effect-Atom" --> Quotas["T3 原生 usageLimits 状态"]
  UI -- "127.0.0.1 + 随机 Token API" --> Daemon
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

- **凭据使用**：Antigravity 额度查询会读取本机 T3 访问令牌并发送到 Google 额度接口，不主动刷新令牌。配置了代理时查询会使用代理。
- **免责声明**：本项目为独立开源社区辅助工具，与 T3 Code 及任何模型服务商无官方关联。运行时前端注入依赖客户端调试端口与内部状态结构，可能随上游版本更新需要适配；软件按「现状（AS IS）」提供，可随时通过 `node install.mjs uninstall` 一键无损还原。

---

## 致谢

- 灵感与部分架构设计致敬社区项目 [`Anarcadia/chuanban-antigravity-theme-patch`](https://github.com/Anarcadia/chuanban-antigravity-theme-patch) 与 [`ghang/ghang-antigravity-local-ui`](https://github.com/ghang/ghang-antigravity-local-ui)。
- 感谢 [`pingdotgg/t3code`](https://github.com/pingdotgg/t3code) 提供的优秀多 Agent 控制平面。

## 许可证

基于 [MIT License](LICENSE) 开源。
