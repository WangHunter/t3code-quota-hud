# Antigravity CLI 额度与版本实测

2026 年 12 月 3 日，在 Windows 上验证了 Magpie、T3 Code 夜版和本插件的 Antigravity 额度读取。下文时间为 UTC+8。

| 路径 | 版本 | 结果 |
| --- | --- | --- |
| Magpie `quota agy-cli --json` | 额度插件 `0.1.197` | 读到 11 月 28 日 17:44 的缓存 |
| Magpie `quota refresh agy-cli --json` | `%USERPROFILE%\.gemini\bin\agy.exe`，`1.5.20` | 两次刷新都拿到四个额度窗口，分别耗时约 20 秒和 14 秒，`readAt` 更新至 11:24 和 11:34 |
| 从当前 shell 直接运行 Magpie 的只读查询逻辑 | `1.5.20` | 45 秒超时。同一二进制在两个启动环境中的结果不同，具体原因待确认 |
| T3 切换前配置的自定义 CLI | `%USERPROFILE%\.t3\tools\agy-local\agy.exe`，`1.5.17` | 低于此版 T3 原生额度要求的 `1.5.22`。用旧版试查 `/usage` 也触及了 45 秒超时 |
| T3 原生命令的临时验证 | Google Windows 发布清单中的 `1.5.22`，下载后校验 SHA-512 | `usage --help` 确认支持 `--json`。使用现有 T3 额度登录目录执行 `agy usage --json`，30 秒内未返回额度 |
| T3 托管 CLI | `1.5.22` | 切换后原生服务返回四个窗口，原生「用量 → 限制」和插件额度弹层均已验证显示 |
| 本插件的现有回退 | Antigravity 桌面应用 `2.37.0` | 在约 30 毫秒内从桌面界面读到四个额度窗口。两组百分比与 Magpie 新读数四舍五入后一致 |

11:34 的 Magpie 新读数为 Gemini 5 小时剩余 98.407894%，重置于 12 月 3 日 16:04:45。Gemini 7 天剩余 90.058267%，重置于 12 月 9 日 10:33:55。Claude & GPT 两个窗口均为 100%，响应未提供重置时间。响应中的额度组、窗口长度、剩余百分比和重置时间可映射到现有插件结构。`/usage` 的输出没有可验证的账号标识，同值也无法证明两个应用使用同一个账号。

运行中的 T3 Code 为 `0.1.14-nightly.20261203.5637`。已安装的服务器包在 `antigravityUsageLimits.ts` 对应代码中检查提供方配置解析出的 CLI 版本，并执行 `agy usage --json`，超时为 30 秒。Magpie 的 `usage.mjs` 执行的是 `agy -p /usage --output-format json --print-timeout …`。两条命令的版本要求和实测结果应分别判断。

T3 的 `Binary path` 留空时会优先选择已安装的托管 CLI，再尝试 `PATH` 中的 `agy`。托管安装从 Google 的发布清单选取运行时。启用提供方更新检查后，T3 会发现新版，实际下载和切换由提供方设置里的更新按钮触发。本机已安装托管运行时并清空自定义路径。T3 应用自身的更新仍是独立流程。

托管切换后，T3 原生快照时间为 11:45:23。Gemini 5 小时剩余 98.43%，7 天剩余 90.06%，Claude & GPT 两个窗口均剩余 100%。插件从同一份提供方 `usageLimits` 读取这些数据，弹层分别显示 98.4%、90.1% 和两个 100.0%。立即刷新仍返回相同的快照时间。

插件已有原生额度优先逻辑，缺少原生 Antigravity 窗口时才查询桌面回退。若以后兼容旧版 CLI，可在原生额度缺失时借鉴 Magpie，在后台限频查询并缓存成功结果。现有桌面回退可以继续支撑首屏。合并不同来源前需确认所读账号一致。

- [Magpie 额度查询实现](<C:/Users/wang/.config/magpie/plugins/node_modules/@magpie-community/opencode-agy-cli-auth/usage.mjs:683>)
- [T3 已安装的服务器包](<D:/T3Code/resources/server.asar>)
- [T3 托管 CLI 选择规则](<D:/workspaces/T3-Code/apps/server/src/provider/AntigravityInstallation.ts:637>)
- [T3 检查和安装新版本的实现](<D:/workspaces/T3-Code/apps/server/src/provider/AntigravityInstallation.ts:1222>)
- [Google Windows x64 发布清单](https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/windows_amd64.json)
- [插件的桌面额度回退](<../core/quota-fallback.mjs#L521>)
