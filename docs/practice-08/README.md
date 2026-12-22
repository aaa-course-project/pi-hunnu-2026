# 实践 08｜第 10 组 Pi Agent 集成验收记录

2026-12-22 · [小组仓库](https://github.com/aaa-course-project/pi-hunnu-2026) · [需求 #3](https://github.com/aaa-course-project/pi-hunnu-2026/issues/3) · [项目看板](https://github.com/orgs/aaa-course-project/projects/2/views/1) · [实践 06 验收条件](../practice-06/README.md) · [实测日志节选](results.txt)

**集成测试结果：5 项功能，15 条验收用例均在下文注明的验证范围内通过。** 本轮从 `main` 合并 [PR #12](https://github.com/aaa-course-project/pi-hunnu-2026/pull/12) 后的提交独立检出。陈宇斌负责集成修复，补充了空标题提示、网页撤销入口和项目模板读写。

| 版本 | 完整提交号 |
|---|---|
| 课程基线 | [c3cc91632d0a1950fb122605b190233f2aa0006e](https://github.com/aaa-course-project/pi-hunnu-2026/commit/c3cc91632d0a1950fb122605b190233f2aa0006e) |
| 小组交付版 | [01d08f89190e54244af2a103202f75f542d92df5](https://github.com/aaa-course-project/pi-hunnu-2026/commit/01d08f89190e54244af2a103202f75f542d92df5) |

原版对照沿用同一基线的实测截图和日志。下表记录实践 07 分工。

| 任务 | 开发者与账号 | 交付内容 | 实践 07 评审安排 |
|---|---|---|---|
| [#4](https://github.com/aaa-course-project/pi-hunnu-2026/issues/4) | 刘畅 · 0apollo1misssion | [跨会话项目计划管理 PR #11](https://github.com/aaa-course-project/pi-hunnu-2026/pull/11) | 陈宇斌 |
| [#5](https://github.com/aaa-course-project/pi-hunnu-2026/issues/5) | 陈宇斌 · Chenyubin-lang | [删除审批与历史查询 PR #10](https://github.com/aaa-course-project/pi-hunnu-2026/pull/10) | 杨斯惠 |
| [#6](https://github.com/aaa-course-project/pi-hunnu-2026/issues/6) | 杨斯惠 · Yes-ysh | [Markdown 会话导出 PR #1](https://github.com/aaa-course-project/pi-hunnu-2026/pull/1) | 曾志强 |
| [#7](https://github.com/aaa-course-project/pi-hunnu-2026/issues/7) | 曾志强 · Alice-Lynn | [文件变更审查与回滚 PR #2](https://github.com/aaa-course-project/pi-hunnu-2026/pull/2) | 陈励 |
| [#8](https://github.com/aaa-course-project/pi-hunnu-2026/issues/8) | 陈励 · 15873669723 | [提示词库与模板复用 PR #9](https://github.com/aaa-course-project/pi-hunnu-2026/pull/9) | 刘畅 |

## 1. 从固定版本启动

本机使用 Windows、PowerShell 7、Node.js 24.14.0、npm、Git for Windows 和 Chrome。选择空目录执行以下命令。已有检出时也可用 `git worktree add --detach` 创建独立工作目录。本轮小组版使用该方式，原版复用已检出并核对提交号的基线目录。

```powershell
git clone https://github.com/aaa-course-project/pi-hunnu-2026.git pi08
Set-Location pi08
git checkout --detach 01d08f89190e54244af2a103202f75f542d92df5
git rev-parse HEAD
$env:Path = "C:\Program Files\Git\bin;" + $env:Path
npm ci --ignore-scripts
npm --prefix packages/ai run hydrate-model-data
npm --prefix packages/ai run check:model-data
npm run build:offline
```

基线对照请在另一目录将提交号换成上表第一行。本轮沿用基线已生成的模型数据目录 `packages/ai/src/providers/data`，两版目录生成配置无差异，校验和离线构建通过。新检出可按上方命令生成。只在仓库根目录安装工作区依赖。

**CLI** 在仓库根目录运行，显式加载三个扩展。Markdown 导出内置，手建提示词放在受信任项目的 `.pi/prompts`。原版启动时去掉三个 `-e` 参数。

```powershell
.\pi-test.bat -ne -e .pi/extensions/todo.ts -e .pi/extensions/command-approval.ts -e .pi/extensions/file-rollback.ts
```

**P2** 另开终端，从仓库根目录执行以下命令。按终端输出登录，使用临时项目和所有者会话。确保项目已在 P2 注册且会话属于该项目。插件随 P2 自动发现。

```powershell
Set-Location apps/p2
$env:P2_FAKE = '1'
npm start
```

浏览器证据来自仓库的 `startFixture({ web: true })`、临时数据目录及真实 Chrome。仿真模型按指定输入调用工具，文件读写真实发生。只使用临时文件，测试前不要在目标目录放个人资料。可在 P2 输入以下内容分别触发删除请求，每次都先新建测试文件。

```text
bash {"command":"rm ./old-build.txt"}
powershell {"command":"Remove-Item -LiteralPath ./old-build.txt"}
```

## 2. 逐项验收

按实践 06 的编号，每项依次检查正常使用、边界和回归。浏览器截图、CLI 记录和底层测试分别标明验证范围。终端截图由 PowerShell 脚本调用固定版本并显示命令和输出。plan-final.ts、git08.mjs、expand08.mjs 是本地验收脚本，复验操作见各节表格。

### F01 项目计划

原版在同一空项目没有项目计划入口。实践 06 的 [CLI 对照](../practice-06/images/01-cli.png) 还显示示例待办在新会话中为空。

| 用例 | 操作与预期 | 实际结果 |
|---|---|---|
| 1 正常 | Web 新建“登录开发”，逐行添加“页面”和“测试”。新 CLI 会话用 `/todo` 完成“页面”，刷新后应为 1/2，再重新打开该项。 | **通过**。两次独立 CLI RPC 进程分别选择完成和未完成，Web 从 [0/2](images/01-create.png) 变为仅页面打勾，再[回到 0/2](images/01-reset.png)。 |
| 2 边界 | 只输入空格，应提示修正且不保存。切换空项目应无计划。 | **通过**。[空标题提示](images/title.png)出现，创建按钮禁用，补填后提示消失。[另一项目](images/01-other.png)没有原清单。 |
| 3 回归 | 输入 `@Login`，按 Enter 选中文件并发送，清单应不变。 | **通过**。[消息与回显](images/01-ref.png) 均为 `@Login.vue`，计划总数仍为 1。 |

| 原版 · 空项目 | 合并版 · CLI 更新后刷新网页 |
|---|---|
| ![原版无计划入口](images/base-01-05.png) | ![页面已完成，测试未完成](images/01-sync.png) |

**PowerShell 实测**　项目计划 · 两次 CLI RPC 会话记录，进度从 0/2 到 1/2，再回到 0/2

![项目计划 · 两次 CLI RPC 会话记录，进度从 0/2 到 1/2，再回到 0/2](images/cli01.png)

### F02 删除审批与历史

| 用例 | 操作与预期 | 实际结果 |
|---|---|---|
| 1 正常 | 分别发送上方两条命令，拒绝后文件应保留。重新请求并允许一次，文件应删除。重新进入会话后搜索 `old-build`。 | **通过**。两个工具都先保留后删除。离开页面再打开同一会话，分别查到一条 Denied、一条 Approved。见 [Bash](images/bash-search.png) 和 [PowerShell](images/powershell-search.png)。以决定记录、文件状态及重复批准被拒为证，未单独跟踪操作系统进程次数。 |
| 2 边界 | 发起 `rm ./preserve.txt`，等待 120 秒再批准，预期不执行。 | **通过**。启用真实超时的 worker 用例约 123.7 秒，状态变为 Expired，旧批准请求被拒，文件仍在。 |
| 3 回归 | 分别发送 `bash {"command":"pwd"}` 和 `powershell {"command":"Get-Location"}`，应返回目录且无审批。 | **通过**。两次工具结果都包含当前临时目录，均[没有审批卡片](images/02-readonly.png)。 |

同一输入下，原版 Bash 直接删除。原版 P2 仿真模型对 PowerShell 仅回显，文件仍在，因此不能据此判断其删除行为。可另看[原版 CLI 的真实文件检查](../practice-06/images/02-cli.png)。合并版两条命令都实际进入审批。

| 原版 · 工具调用 | 合并版 · Bash 待确认 | 合并版 · PowerShell 查询 |
|---|---|---|
| ![原版调用记录](images/base-02.png) | ![等待用户选择](images/bash-pending.png) | ![按文件名查到两次决定](images/powershell-search.png) |

复查历史时先关闭历史面板再重新进入会话。若面板开着直接重载，实测面板仍在，首次脚本等待面板自动消失时超时。

**PowerShell 实测**　删除审批 · CLI 专项测试 8 项通过，覆盖 Bash、PowerShell、拒绝与单次放行

![删除审批 · CLI 专项测试 8 项通过，覆盖 Bash、PowerShell、拒绝与单次放行](images/cli02.png)

### F03 Markdown 会话导出

在两个检出目录分别使用实践 06 的同一样例。Web 另发带有代码围栏的消息和 `read {"path":"Login.vue"}`，在会话菜单选择“导出 Markdown”。

```powershell
Get-Content packages/coding-agent/test/fixtures/large-session.jsonl -TotalCount 7 |
    Set-Content demo06.jsonl -Encoding utf8NoBOM
.\pi-test.bat --export demo06.jsonl demo06.md
.\pi-test.bat --export demo06.jsonl demo06.markdown
.\pi-test.bat --export demo06.jsonl demo06.html
```

| 用例 | 操作与预期 | 实际结果 |
|---|---|---|
| 1 正常 | 两种 Markdown 后缀应输出可读文本，下载与预览一致。 | **通过**。原版两者均为 HTML，合并版首行均为 `# Pi 会话导出`。Chrome 实际下载文本与预览逐字相同，用户、Pi、JS 围栏和 read 调用顺序正确。 |
| 2 边界 | 空会话应提示无内容，导出 1 至 120 号消息应顺序完整。 | **通过**。[空会话](images/03-empty.png) 明确提示无内容。CLI 将 120 条编号消息写入 Markdown，解析得到 120 项且逐位匹配。P2 在消息转换层验证 120 条，未逐条在浏览器发送长会话。 |
| 3 回归 | 对样例运行 `/export a.html`、`/export a.jsonl`，再以 `--export` 导出 HTML。 | **通过**。直接调用 CLI 交互命令处理函数和真实会话导出器，两份 HTML 均在 Chrome 打开并有正文，JSONL 共 8 行均可解析。终端按键尝试未完成，结论限于处理函数及文件。 |

| 原版 · 会话菜单 | 合并版 · 下载预览 |
|---|---|
| ![原版无此菜单项](images/base-03.png) | ![Markdown 预览](images/03-preview.png) |

**PowerShell 实测**　会话导出 · 运行 Pi 的 --export 命令，核对两种 Markdown 后缀与首行

![会话导出 · 运行 Pi 的 --export 命令，核对两种 Markdown 后缀与首行](images/cli03.png)

### F04 文件审查与回滚

在临时 Git 项目暂存含 `<template>Login</template>` 的 Login.vue 与内容为 `routeA` 的 router.ts。暂存后在组件顶部手写 `<!-- student -->`。原版和合并版 P2 都发送下列消息。

```text
edit {"path":"Login.vue","edits":[{"oldText":"Login","newText":"Sign in"}]}
```

| 用例 | 操作与预期 | 实际结果 |
|---|---|---|
| 1 正常 | 同轮改组件及路由，仅撤销组件。手写注释、路由改动和暂存区应保留。 | **通过**。原版编辑后无撤销入口。合并版从“本轮修改”进入[撤销确认](images/undo.png)，确认后文件逐字恢复。另在临时 Git 项目用跟踪器同轮改两个文件，恢复 44 字节，手写注释和 Login 保留，路由仍为 routeB，前后索引树哈希相同。 |
| 2 边界 | 编辑后手动追加 `<!-- manual -->`，再撤销应提示冲突且保留文件。 | **通过**。[网页提示后续已修改](images/conflict.png)，文件与撤销前逐字相同，手写追加行保留。 |
| 3 回归 | 打开 Workspace → Changes → Login.vue，应看到新文案及行号。 | **通过**。[差异页](images/04-diff.png) 第 1 行是手写注释，第 2 行包含 Sign in。 |

| 原版 · 编辑后 | 合并版 · 本轮修改 |
|---|---|
| ![原版编辑结果](images/base-04.png) | ![合并版编辑结果](images/04-edit.png) |



**PowerShell 实测**　文件回滚 · 在临时 Git 项目调用回滚核心，恢复 44 字节，前后索引树一致

![文件回滚 · 在临时 Git 项目调用回滚核心，恢复 44 字节，前后索引树一致](images/cli04.png)

### F05 提示词库

| 用例 | 操作与预期 | 实际结果 |
|---|---|---|
| 1 正常 | 在模板入口创建 review，正文 `Review $1 for $2`。填 Login.vue、performance，插入草稿后应等待手动发送，CLI 重载后应一致。 | **通过**。原版没有模板管理入口。合并版[保存成功](images/05-save.png)，[预览](images/preview.png)与[未发送草稿](images/inserted.png)均为 `Review Login.vue for performance`。新 Node 进程用 CLI 模板加载与展开函数直接读取网页保存的文件，调用 `/review Login.vue performance` 得到相同文本。 |
| 2 边界 | 留空第二参数应标明缺项，创建重名模板应阻止覆盖。 | **通过**。[缺少参数 2](images/missing.png)时无法插入。[重名保存](images/duplicate.png)提示已存在，磁盘原文仍为 `Review $1 for $2`。 |
| 3 回归 | 手建 `.pi/prompts/check.md`，正文 `Check $2 in $1`。两端展开 `/check Login.vue speed`。 | **通过**。CLI 模板加载与展开函数、P2 的 PromptResources.expand 都返回 `Check speed in Login.vue`。P2 发送展开文本后得到相同回显。对照[原版](images/base-05.png)与[合并版](images/05-expanded.png)。 |

| 原版 · 手建模板 | 合并版 · 网页模板预览 |
|---|---|
| ![手建模板展开](images/base-05.png) | ![展开参数](images/preview.png) |

模板管理限本地项目的会话所有者。模板保存在 `.pi/prompts`，收藏保存在当前浏览器。

**PowerShell 实测**　提示词库 · 调用 CLI 的模板加载和替换函数，检查两个模板的实际输出

![提示词库 · 调用 CLI 的模板加载和替换函数，检查两个模板的实际输出](images/cli05.png)

## 3. 复跑专项测试

从合并版根目录执行。将浏览器路径改为本机实际位置。审批超时用例需等待两分钟以上。

```powershell
$env:CHROMIUM_BIN = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$env:APPROVAL_TEST_TIMEOUT = '1'
Set-Location packages/coding-agent
node ../../node_modules/vitest/dist/cli.js --run test/suite/command-approval.test.ts test/export-markdown.test.ts
Set-Location ../../apps/p2
node --import ./src/source.ts --test --test-concurrency=1 test/file-rollback.test.ts test/markdown-export.test.ts test/p2/todo*.test.ts test/p2/ui-project-integration.test.ts test/p2/prompt-templates.test.ts
node --import ./src/source.ts --test test/p2/command-approval.test.ts
```

- CLI 17 项通过。P2 的回滚、导出、计划、模板和集成测试共 36 项通过，1 项真实 TUI 测试跳过。审批服务 2 项通过。
- 额外测试中，两种 Shell 首次重载时历史面板仍打开，等待自动关闭的断言均超时。按用例关闭面板、离开并重开同一会话后，两项检索均通过。跨端模板补测 2 项通过，与集成测试有重叠。
