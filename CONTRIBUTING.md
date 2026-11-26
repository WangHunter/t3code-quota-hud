# Contributing to t3code-quota-hud

感谢你对 `t3code-quota-hud` 的关注与贡献！欢迎提交 Issue 与 Pull Request。

## 开发红线（必须遵守）

为了保证用户账号安全与项目长期可维护，所有 PR 必须严格遵守以下边界：
1. **不修改安装包**：不 patch 或重打包 T3 Code 的 `app.asar` / `server.asar` 或任何二进制文件。
2. **不接触凭据**：不读取、缓存、导出或传输任何 OAuth token、Cookie 或 API Key。
3. **不拦截/篡改请求**：不代理、伪造或修改发往上游模型服务商的网络流量，不提供绕过配额限制的能力。
4. **保持零外部依赖**：核心代码尽量仅依赖 Node.js 22+ 原生能力与浏览器标准 API。

## 本地开发流程

1. 确保本地安装 **Node.js `>= 22.13.0`**。
2. 克隆仓库后运行测试：
   ```bash
   npm test
   ```
3. 修改 `core/` 后，运行安装或将变更同步到 `~/.t3/local-ui/core/`，后台守护进程会在约 2.5 秒内自动热重载到 T3 Code 窗口中。
4. 提交前请确保：
   - 所有单元测试通过（`npm test`）。
   - 无任何个人路径、邮箱、账号信息或临时调试文件混入提交。
   - 提交信息遵循 [Conventional Commits](https://www.conventionalcommits.org/)（如 `feat: ...`, `fix: ...`, `docs: ...`, `test: ...`）。
