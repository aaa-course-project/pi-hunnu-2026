# 双端最近一轮文件变更摘要与安全撤销（`file-rollback`）

本插件为课程版 Pi Agent（基线 `c3cc91632d0a1950fb122605b190233f2aa0006e`）提供 **P2 Web** 与 **pi CLI** 双端的“最近一轮文件变更摘要与安全撤销”能力，用于在不破坏工作区其他未提交修改和 Git 暂存区的前提下，安全撤回最近一轮中单个文件的修改。

## 目录结构（高内聚、松耦合）

| 文件 | 职责 |
| --- | --- |
| `apps/p2/plugins/file-rollback/core.ts` | 纯业务核心：轮次文件合并、原始字节快照对比、冲突检测（含轮次内外部修改与后续修改）、统一差异生成与安全恢复校验（零 UI / 终端依赖） |
| `apps/p2/plugins/file-rollback/node-fs.ts` | 本地文件系统适配器：工作区边界与符号链接校验、原始字节读写（不触碰 Git 暂存区） |
| `apps/p2/plugins/file-rollback/contract.ts` | P2 Chord 远程对象契约（`p2.file-rollback`） |
| `apps/p2/plugins/file-rollback/worker.ts` | P2 Worker 插件：通过 Durable `ToolTask` (`beforeTool` / `afterTool`) 与 `GenerationTask` (`afterRun`) 捕获本地主会话内置 `edit` / `write` 工具调用 |
| `apps/p2/plugins/file-rollback/web.tsx` | P2 Web 界面插件：通过 `composer-file-rollback` 槽位在最近一轮回复下方展示摘要、差异预览与撤销确认 |
| `.pi/extensions/file-rollback.ts` | pi CLI 扩展：通过 `before_agent_start`、`tool_call`、`tool_result`、`session_shutdown` 记录最近一轮快照，提供 `/checkpoints` 与 `/undo` 命令 |
| `apps/p2/test/file-rollback.test.ts` | 双端共享核心、CLI 扩展与插件发现的自动化验收测试 |

## 运行与扩展加载说明

### 1. P2 Web 端
`apps/p2/plugins/file-rollback/` 会被 P2 插件系统自动发现并加载，无需修改现有插件。

```powershell
cd apps\p2
npm start
```

打开浏览器访问 `http://127.0.0.1:8788` 并粘贴启动令牌登录后：
1. 在本地会话中让 Pi 使用内置 `edit` / `write` 修改文件；
2. 回复完成后，输入框上方自动显示「**本轮修改 · N 个文件**」摘要卡片；
3. 点击 **「查看差异」** 展开本轮变更差异，点击 **「撤销此文件」** 预览恢复差异并二次确认；
4. 若文件在工具执行后被外部或 CLI 修改，状态自动标记为 **「后续已修改」** 并禁止撤销。

### 2. pi CLI 端
扩展位于仓库根目录 `.pi/extensions/file-rollback.ts`，启动 pi CLI 时会自动发现；也可显式指定加载：

```powershell
# 自动发现（在仓库根目录执行）
.\pi-test.bat

# 或显式指定扩展路径
node .\packages\coding-agent\dist\cli.js -e .\.pi\extensions\file-rollback.ts
```

交互式会话内可用命令：
- `/checkpoints`：查看最近一轮内置 `edit` / `write` 修改的文件列表、当前状态，并可选中查看差异；
- `/undo` 或 `/undo <相对路径>`：选择单个文件、预览将恢复的差异并确认恢复；按 Esc / 取消时不写入任何文件。

## 自动化验证命令

```powershell
cd apps\p2
node --import ./src/source.ts --test test/file-rollback.test.ts
npm run check
```
