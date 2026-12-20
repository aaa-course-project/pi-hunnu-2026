# 实践 06｜Pi Agent 双端开发工作流增强

## 1. 项目背景与目标

一名学生在 P2 Web 中开发登录页，第二天换到同一项目的 Pi CLI 测试，最后交给同学复核。他需要接续昨天的计划，用统一标准审查代码，决定是否允许 AI 删除文件，保留自己的手写修改，并把开发过程导出为可编辑的记录。

小组以这次登录页交接为一个场景，在现有 Web 和 CLI 上改进五个操作。复核人应能根据计划、文件差异和会话记录，判断哪些工作已经完成，哪些改动值得保留。

## 2. 原版运行与现状分析

在[小组仓库](https://github.com/aaa-course-project/pi-hunnu-2026)的独立检出目录运行 `git rev-parse HEAD`，得到 [`c3cc91632d0a1950fb122605b190233f2aa0006e`](https://github.com/aaa-course-project/pi-hunnu-2026/tree/c3cc91632d0a1950fb122605b190233f2aa0006e)。环境为 Windows、PowerShell、Node.js v24.14.0、Chrome 和 Git Bash。复用本机依赖与生成的模型数据。下表记录基线结果，第 6 节列出小组版的验收预期。

### 2.1 现状分析表

| 用户想完成什么 | 原版操作与实测输出 | 仍需解决的问题 |
|---|---|---|
| F01 换会话继续登录测试 | 在同一目录两次启动原版 CLI，分别使用独立的内存会话，均加载 [todo 示例](../../packages/coding-agent/examples/extensions/todo.ts)。A 调用 `todo add` 添加 `test login`，再调用 `list` 得到 `[ ] #1: test login`。B 调用 `list` 得到 `No todos`。[输出](images/01-cli.png) | 示例按会话分支重建状态。用户要回到旧会话查找任务，或自行维护项目清单。 |
| F02 在删除前决定是否放行 | 每次重建临时文件 `old-build.txt`。CLI 会话依次调用 PowerShell 和 Bash，文件存在检查均从 true 变为 false。P2 发送 `bash {"command":"rm ./old-build.txt"}` 后文件也消失，全程无需用户选择。[CLI 输出](images/02-cli.png) · [Web 页面](images/02-web.png) | [权限示例](../../packages/coding-agent/examples/extensions/permission-gate.ts)另有危险模式确认。此前单独模拟拒绝 `rm -rf ./fixture` 返回 `Blocked by user`，普通单文件删除未命中。需要在执行前展示具体目标，逐次授权。 |
| F03 将会话交给同学编辑 | 用同一份 JSONL 分别导出 `demo06.md` 和 `demo06.html`。CLI 提示导出成功，前者首行为 `<!DOCTYPE html>`，两个文件 SHA-256 相同。[输出](images/03-cli.png) | [原有导出](../../packages/coding-agent/docs/slash-commands.md)能生成网页或结构化记录。提交 Markdown 仍需转换和排版。 |
| F04 只撤销 AI 的改动 | 将原始 Login.vue 加入临时 Git 索引，手写 `<!-- student -->`。让 P2 的 edit 把 Login 改成 Sign in。打开 Workspace → Changes → Login.vue，同时看见注释和新文案。[差异页](images/04-web.png) | [工作区](../../apps/p2/plugins/workspace/file.tsx)可查看差异和评论。另在独立样例重建相同状态，执行 `git restore --worktree -- Login.vue` 后只剩 `<template>Login</template>`，手写注释也消失。需要记录 AI 动手前的文件内容。 |
| F05 复用登录页审查模板 | 创建 `.pi/prompts/review.md`，内容为 `Review $1 for $2`。输入 `/review Login.vue performance`，[P2 模板服务](../../apps/p2/plugins/prompt/contract.ts)和 [CLI 模板加载与展开函数](../../packages/coding-agent/src/core/prompt-templates.ts)都得到 `Review Login.vue for performance`。将展开结果发送到 P2，仿真模型原样回显。[页面](images/05-web.png) | 两端已有位置参数替换。测试中需手建文件并记住参数顺序，希望在网页完成建模板、填参和预览。 |

### 2.2 原版实测截图

#### F01 项目计划管理

同一项目中，第一个会话列出了登录测试任务，第二个会话返回 `No todos`。

![PowerShell 中两个独立会话的待办查询结果](images/01-cli.png)

#### F02 删除命令审批

**CLI**　PowerShell 和 Bash 各执行一次删除。两次操作前后，`Test-Path` 都从 `True` 变为 `False`。

![PowerShell 终端中两种删除命令的执行结果](images/02-cli.png)

**P2 Web**　聊天区显示 Bash 调用和完成记录，执行过程中未出现审批卡片。

![P2 执行 Bash 删除测试文件的会话记录](images/02-web.png)

#### F03 Markdown 会话导出

指定 `.md` 后缀后，文件首行仍为 `<!DOCTYPE html>`，与 HTML 导出文件的哈希值相同。

![PowerShell 中导出文件的首行及哈希比较结果](images/03-cli.png)

#### F04 文件变更审查与回滚

工作区差异页同时显示学生手写的注释和 AI 修改后的登录文案。

![P2 中 Login.vue 的差异与对应编辑记录](images/04-web.png)

#### F05 提示词库管理

模板服务展开文件名与审查重点后，聊天区显示发送的正文和仿真模型的回复。

![P2 会话中展开后的审查提示词及回显](images/05-web.png)

### 2.3 复验方法与证据范围

在安装依赖并生成模型数据的基线目录中，按 [CLI 启动脚本](../../pi-test.bat)和 [P2 运行说明](../../apps/p2/README.md)分别启动。以下示例使用 PowerShell 7，样例会话截取自仓库测试数据。

```powershell
git rev-parse HEAD
.\pi-test.bat --version
Get-Content packages/coding-agent/test/fixtures/large-session.jsonl -TotalCount 7 |
    Set-Content demo06.jsonl -Encoding utf8NoBOM
.\pi-test.bat --export demo06.jsonl demo06.md
Get-Content demo06.md -First 1
.\pi-test.bat --export demo06.jsonl demo06.html
(Get-FileHash demo06.md).Hash -eq (Get-FileHash demo06.html).Hash
.\pi-test.bat --session .\demo06.jsonl
```

此前在交互界面输入 `/export tui.md` 得到 `Session exported to: tui.md`，文件仍以 HTML 开头。输入 `/export tui.jsonl` 可解析出用户、助手和工具结果。退出后从仓库根目录启动 Web。

```powershell
Set-Location apps/p2
$env:P2_FAKE = '1'
npm start
```

按启动输出登录本机页面，选择独立的测试项目。仿真模型仍会实际操作文件。F02 只使用专门创建的可丢弃文件。F04 在含手写注释和 `<template>Login</template>` 的文件上发送以下消息。

```text
edit {"path":"Login.vue","edits":[{"oldText":"Login","newText":"Sign in"}]}
```

本次 Web 截图由[仓库浏览器测试工具](../../apps/p2/test/p2/browser.ts)连接独立的 P2 测试服务获取，使用临时端口、所有者会话和仿真模型。消息经 Chat.send 发送。F05 先调用模板服务再发送正文，截图展示发送结果。
三张 CLI 截图均直接截取 PowerShell 7.7.0 窗口，首行命令用于核对基线。F03 直接运行上方导出命令。F01、F02 使用临时 PowerShell 函数 `Invoke-PiCase` 启动原版 `pi-test.bat --no-session --mode json`，关闭扩展自动发现，显式加载离线仿真模型和仓库自带的 todo 示例。该函数在执行时打印调用命令，并从 CLI 的 JSON 事件中提取工具参数和返回值。仿真模型只指定调用内容，待办和文件操作由原版工具执行。

复验 F01 时，在同一目录加载 todo 示例，先让模型添加并列出 test login，再新开会话列出待办。示例的查看命令为 `/todos`。复验 F02 时，每次先创建空文件，再让对应工具执行图中的删除命令，前后用 `Test-Path` 核对。该结果仅覆盖命令行非交互模式，交互审批需另行验证。

五项均有原版实测，但各端覆盖范围不同。项目计划的 Web 操作、Web 导出、CLI 交互回滚以及模板表单入口仍需在对应端对照。表中只对已走过的路径下结论。

## 3. 功能需求与交付边界

| 功能 | Web 操作与反馈 | CLI 操作与反馈 | 最低交付范围 |
|---|---|---|---|
| F01 项目计划 | 左栏打开计划，新增“登录开发”和两项子任务，勾选后显示 1/2。用 @ 引用任务，插入可编辑草稿。 | `/todo add 登录开发`、`/todo list`，用 `/todo` 菜单管理子任务。 | 两端支持创建、改名、筛选、完成、重新打开和确认删除。完成项仍可查看。空计划可手动完成，提前完成父项需确认。按项目隔离，刷新同步。 |
| F02 删除命令审批 | AI 请求删除时，在聊天区显示命令、工作目录和风险。所有者选择 Deny、Allow once 或拒绝并填写建议。通过命令面板 Show approval history 查询。 | 执行前出现选择框，默认拒绝。`/approvals powershell` 查询当前会话。 | 首期基准为 Bash 的 rm、rmdir。按后续分工扩展到 PowerShell 的 Remove-Item、del、erase、rd、ri、rm、rmdir。仅覆盖本地主会话内置工具直接发起的简单命令。120 秒超时、取消或请求失效均阻止执行。两端各自保留会话历史并支持关键词查询。 |
| F03 会话导出 | 会话菜单选择导出 Markdown，设置文件名、工具记录、原始输出和时间，预览后下载。 | `/export report.md` 导出当前分支，`pi --export demo06.jsonl report.markdown` 转换指定文件。 | 两种后缀都写入 UTF-8 Markdown。保留角色、顺序、换行及代码围栏。默认附工具调用，隐藏输出和时间。 |
| F04 文件审查与回滚 | 回复下方展示本轮文件列表，点击查看差异，选择单文件并确认恢复。 | `/checkpoints` 查看最近一轮，`/undo` 预览并确认。 | 仅恢复本端最近一轮 edit、write 成功修改的已有普通文本文件。同文件多次编辑合并展示。新增文件只展示，发生后续修改时停止恢复。 |
| F05 提示词库 | 输入框“＋”打开模板库，新建、编辑、搜索、收藏、确认删除。填写参数后预览，插入草稿再手动发送。 | 在同一已信任项目重新加载模板，输入 `/review Login.vue performance` 调用。 | 沿用项目 Markdown 模板和位置参数。网页管理模板，CLI 读取同一文件，收藏按用户保存。 |

## 4. 初步实现思路

F01、F04 通过 P2 插件和 CLI 扩展实现，F05 通过 P2 插件管理模板并复用 CLI 既有接口。F02、F03 还需要小范围修改现有功能。F02 在 P2 活动行增加通用的卡片展示接口，审批规则留在插件内。F03 在 CLI 的两个导出入口增加后缀判断，复用现有会话读取逻辑。

每项功能集中维护自身的数据、规则和测试。Web 与 CLI 负责各自的输入与展示。共享逻辑通过明确的参数和返回值连接两个入口，单项功能可以独立加载和验收。

| 模块 | 扩展方式与实现要点 |
|---|---|
| F01 | 新增 P2 插件与 CLI 扩展。共同读写项目根目录的 `.pi/todo.json`，按稳定 ID 更新。写入前加锁重读并校验版本，原子替换文件，冲突时提示刷新。 |
| F02 | P2 插件在 worker 执行前暂停，界面通过通用活动展示接口插入卡片。CLI 扩展监听 tool_call。两端共享命令识别规则，决定绑定会话、调用 ID、命令及目录，保留原有权限校验。Web 按会话保存最近 50 条已结束记录，CLI 写入会话条目。 |
| F03 | P2 插件分页读取 Chat.entries。小范围修改 CLI 交互和批量导出入口，按后缀选择格式。两端共用 Markdown 格式化逻辑，沿用 HTML、JSONL 输出路径。 |
| F04 | P2 worker 和 CLI 扩展分别保管本会话快照，记录首改前和末改后的字节。恢复前比对当前内容和路径，快照缺失或有冲突时停止，保留 Git 暂存区。 |
| F05 | P2 插件管理 `.pi/prompts/*.md`，复用位置参数解析和模板展开。写入前检查重名与外部修改，沿用 CLI 现有加载方式。 |

## 5. 小组分工与协作计划

每位成员负责一个功能的双端接入、测试和复现说明。除已确认的 cyb 外，以下字母为分工代号，实际账号以任务 Issue 为准。

| 负责人 | 实践 07 任务 | 交叉评审重点 |
|---|---|---|
| A | F01 项目计划管理 | 换会话后进度一致，换项目后清单隔离 |
| cyb | F02 命令审批与历史 | 核对实际文件状态、拒绝和超时后的执行次数 |
| C | F03 Markdown 导出 | 核对文件内容、完整性及原格式兼容性 |
| D | F04 文件审查与回滚 | 核对手写内容、其他文件和暂存区 |
| E | F05 提示词库 | 检查模板在两端展开的一致性 |

组长将实践 06 的需求 Issue 加入组织 Project。五条任务 Issue 分别关联总需求并指派负责人。成员从默认分支建立个人分支，开始时移入 In progress，提交 PR 后移入 In review。另一位成员复跑至少一个用例，留下输入、结果和意见。作者回应并合并后移入 Done。

## 6. 验收条件

以下是小组版的验收标准。双端共用行为在两个入口分别核对。每次删除测试前重建临时文件，每轮回滚测试使用独立副本。

| 编号 | 类型 | 操作与输入 | 预期结果 |
|---|---|---|---|
| F01-1 | 正常 | Web 新建“登录开发”，添加“页面”和“测试”。CLI 新会话完成“页面”，刷新 Web。 | 显示 1/2，仅“页面”打勾。重新打开该项后进度回到 0/2。 |
| F01-2 | 边界 | 输入纯空格标题，再切换到另一空项目。 | 空标题提示修正，不创建记录。新项目看不到原清单。 |
| F01-3 | 回归 | 在 Web 用 @ 选择 Login.vue 并发送。 | 原有文件引用仍指向 Login.vue，无新增计划。 |
| F02-1 | 正常 | 分别请求 `rm ./old-build.txt` 和 `Remove-Item -LiteralPath ./old-build.txt`。先拒绝，再发起新请求允许一次。重开会话搜索 old-build。 | 拒绝后文件保留，允许后仅执行一次并删除。两次决定均可查。 |
| F02-2 | 边界 | 等待 120 秒后尝试使用旧请求批准。 | 请求失效，执行次数为 0，文件仍在。 |
| F02-3 | 回归 | 分别请求 Bash 的 `pwd` 和 PowerShell 的 `Get-Location`。 | 正常返回工作目录，无删除审批。 |
| F03-1 | 正常 | 用第 2 节样例重复导出，另在 Web 下载含代码和工具调用的会话。 | .md 和 .markdown 为可读 Markdown，角色、代码围栏和工具顺序正确，下载与预览一致。 |
| F03-2 | 边界 | 从空会话下载，再导出编号 1 至 120 的消息。 | 空会话提示无内容，长会话每个编号按顺序恰好出现一次。 |
| F03-3 | 回归 | 在样例会话输入 `/export a.html`、`/export a.jsonl`，再用 --export 导出 HTML。 | 两份 HTML 均可打开，JSONL 各行均能解析。 |
| F04-1 | 正常 | 保留手写注释，同轮修改 Login.vue 与 router.ts，只撤销 Login.vue。 | Login 恢复，注释保留，路由修改和 Git 暂存区保持原样。 |
| F04-2 | 边界 | AI 编辑完成后手动追加一行，再点撤销。 | 提示内容冲突，追加行和当前文件均完整保留。 |
| F04-3 | 回归 | 用 edit 将 Login 改为 Sign in，再打开 Changes。 | 文件写入成功，差异页显示新文案并可查看行号。 |
| F05-1 | 正常 | Web 创建第 2 节的 review 模板并填入两个参数，在 CLI 重载后调用。 | 两端得到 `Review Login.vue for performance`，网页插入后等待用户发送。 |
| F05-2 | 边界 | 留空第二个必填参数，再尝试创建同名模板。 | 表单标明缺项，阻止发送，原模板未被覆盖。 |
| F05-3 | 回归 | 预先手建 `check.md`，正文为 `Check $2 in $1`，两端调用 `/check Login.vue speed`。 | 两端都展开为 `Check speed in Login.vue`。 |

## 7. 交付范围与后续计划

本次以第 3 节的五项操作和第 6 节的十五条用例为交付依据。计划和模板通过本地项目文件共享，审批与快照按会话保存。手工终端命令、嵌套脚本、长期授权、跨端回滚和聊天数据库同步均在本期范围之外。

时间允许时，计划模块可让 AI 生成可编辑的子任务草稿，用户确认后保存。导出可增加时间筛选与课程报告模板，回滚可增加多选与重做，提示词库可增加分类和参数默认值。

实践 08 固定交付提交号，由非主要实现者在新检出目录按运行说明复验。正常用例用相同输入对照原版，边界和回归用例记录实际结果。将脱敏截图、日志、关键 PR 和版本链接附到需求 Issue，整体验收通过后关闭。
