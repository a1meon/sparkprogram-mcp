# SparkProgram MCP

[![Windows 和 macOS 测试](https://github.com/a1meon/sparkprogram-mcp/actions/workflows/test.yml/badge.svg)](https://github.com/a1meon/sparkprogram-mcp/actions/workflows/test.yml)

默认直接调用 [SparkAI](https://ai.sparkprogram.cn/) 网页使用的业务接口，支持准备视频、绑定参考素材、查询作品和管理画布。**接口模式无需安装或打开 Chrome**，原网页模式仍可选。适用于 Windows 和 macOS，可接入 Codex、Claude Code 和 Claude Desktop。非官方项目。

**首次注册成功后，macOS 和 Windows 会自动弹出独立的登录窗口。** 在窗口中输入 SparkAI 账号和密码，验证并保存会话后窗口自动关闭。无需把密码发给智能体。

视频生成完成后，支持 [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) 的客户端可以直接在对话中播放。播放器从 SparkAI 对象存储读取视频，无需先下载完整文件。其他本机客户端可通过播放页观看。

这些接口没有公开的兼容性承诺。详情见[网页请求与返回字段清单](docs/requests.md)。建议首次登录后只读核对项目、标签和历史记录，再进行写操作。

## 一句话安装

把下面这一行复制给能在本机执行命令、修改 MCP 配置的智能体。

```text
请按 https://github.com/a1meon/sparkprogram-mcp 的说明，为当前智能体安装 SparkProgram MCP，并保留原有配置。
```

智能体应在目标电脑上检测系统。若无法判断用户想安装到哪个客户端，请先询问。纯网页聊天无法直接修改本机配置。环境需要 Git、Node.js 22.12 或更高版本、npm 和有权访问网站的账号。仅网页模式需要 Google Chrome。

## 一句话使用

> 用 SparkProgram MCP 上传素材、填写提示词并绑定素材，缺少的参数让我点选，确认后生成视频，完成后直接在本对话播放。

## 一句话更新

> 请将 SparkProgram MCP 更新到 GitHub 最新版。

收到用户明确的更新请求时，智能体直接调用 `spark_update`，传入 `confirmUpdate: true`。没有用户请求时不自动更新。新版从 [GitHub 的 main 分支](https://github.com/a1meon/sparkprogram-mcp/tree/main) 获取代码，只允许快进合并，依赖变更时才运行 `npm ci --ignore-scripts`，随后启动新进程自检。不会改写客户端配置。来源不匹配、本地有修改或分支分叉时停止，保留本地文件。

若旧版没有此工具，请智能体按下文“开发、更新与卸载”完成首次升级。升级后等待已有视频回传，再关闭专用 Chrome，等旧浏览器服务退出并重新加载 MCP 或重启客户端。

## 安装步骤

### 1. 检测系统，安装到固定目录

在要运行客户端的系统中执行 `node -p "process.platform"`。安装程序会再次检测系统，并自行生成本机绝对路径。已有仓库时先核对路径和本地修改，不要重复克隆或覆盖。

**Windows** 返回 `win32`。用原生 PowerShell 和 Windows 版 Node.js 运行。命令使用 `npm.cmd`，无需更改 PowerShell 执行策略。如果在 WSL 中得到 `linux`，请切回 Windows 终端。

```powershell
git clone https://github.com/a1meon/sparkprogram-mcp.git
Set-Location -LiteralPath .\sparkprogram-mcp
npm.cmd ci --ignore-scripts
```

**macOS** 返回 `darwin`。在终端执行以下命令。

```sh
git clone https://github.com/a1meon/sparkprogram-mcp.git
cd sparkprogram-mcp
npm ci --ignore-scripts
```

其他系统暂不自动注册。请勿将客户端指向会被清理的临时目录。

### 2. 只注册到当前客户端

在仓库根目录按下表选择一条命令。脚本先用 stdio 启动服务，调用 `spark_health` 并验证工具列表，通过后才注册。请在用户的桌面环境中运行并允许弹出登录窗口。智能体应等待用户亲自完成登录，不读取窗口内容或代填凭据。安装不会打开浏览器、上传素材或提交任务。

| 目标客户端 | 命令 | 说明 |
| --- | --- | --- |
| Codex | `node scripts/setup.mjs codex` | 使用本机 Codex CLI |
| Claude Code | `node scripts/setup.mjs claude-code` | 使用 Claude Code CLI，注册到用户范围 |
| Claude Desktop | `node scripts/setup.mjs claude-desktop` | 合并配置，保留其他服务，注册后完全退出再重开 |
| 其他本地客户端 | `node scripts/setup.mjs config` | 仅输出当前系统的 JSON 配置，按客户端格式合并单个服务 |

前三种注册命令在成功后自动打开窗口。已检测到本机登录记录或已有登录窗口时不重复弹出。若用户取消，可稍后重新登录，注册配置保留。若手动合并其他客户端的配置，请在合并后运行 `node scripts/login.mjs` 打开窗口。

安装预览 `--dry-run`、配置输出 `config`、安装依赖、日常启动、版本更新和自检均不弹窗。无桌面的安装环境可在注册命令后加 `--skip-login`。若发现同名服务指向不同位置，请先核对原配置，不要自动覆盖。

### 3. 在客户端确认

保留仓库和 `node_modules`。重启客户端或新开会话，请智能体列出 `sparkprogram` 的 29 个工具并调用 `spark_health`。返回值中的 `os`、`platform`、`chromePath` 和 `userDir` 可用于确认当前运行环境。如果暂时无法重载客户端，请区分本机服务自检与客户端内验证。

| 位置或设置 | Windows | macOS |
| --- | --- | --- |
| Chrome 常用安装目录 | 系统 Program Files、Program Files (x86) 或用户 LocalAppData | 系统或用户的 Applications |
| Claude Desktop 配置 | `%APPDATA%\Claude\claude_desktop_config.json` | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| 独立 Chrome 配置 | `%LOCALAPPDATA%\SparkProgram MCP\Chrome` | `~/Library/Application Support/SparkProgram MCP/Chrome` |
| 默认下载目录 | `%USERPROFILE%\Downloads\SparkProgram` | `~/Downloads/SparkProgram` |
| 多个素材目录的分隔符 | 英文分号 `;` | 英文冒号 `:` |

若 Chrome 安装在自定义位置，可将 `SPARK_CHROME_PATH` 设置为可执行文件的完整路径，并确保浏览器服务启动时也能收到这个环境变量。查看 `spark_health` 的 `chromePath` 确认。Windows 路径在 JSON 中可用正斜杠，例如 `D:/创作素材/参考图 01.png`，或将反斜杠写成 `\\`。

## 登录和第一次使用

1. 在自动弹出的 **SparkProgram MCP** 窗口亲自输入 SparkAI 账号和密码，点击「登录」或按回车。窗口使用 macOS 的 AppKit 或 Windows 的 Windows PowerShell 与 WinForms，密码框遮挡输入。
2. 本机程序通过 HTTPS 将登录请求发送到 `https://apis.sparkprogram.cn`，核对模块权限后保存本机会话。不会读取 Chrome 登录资料，不保存密码。会话文件中含未额外加密的令牌，详见下方「本机文件与运行方式」。
3. 保存成功后窗口自动关闭。登录未通过、网络异常或保存失败时会显示提示并清空密码，保留账号供重试。取消不会删除原会话。

如果旧版 macOS 登录窗口无法点击或输入，请先更新到 0.5.2 或更高版本。已经打开的旧窗口不会自动加载修复。请关闭旧窗口，再让智能体打开登录窗口。焦点默认在账号框，按 Tab 切换到密码框，输入密码后按回车即可登录。

如果先前取消、登录过期或想切换账号，可以告诉有权运行本地命令的智能体「帮我打开 SparkProgram MCP 的登录窗口」。智能体在安装目录执行 `node scripts/login.mjs`，由用户亲自填写。没有图形桌面时，用户可在自己的交互终端运行 `node scripts/login.mjs --terminal`。运行 `node scripts/login.mjs --logout` 可移除本机 API 会话，不会注销其他设备。

登录后可在对话里说以下这句话。

> 用 sparkprogram 直连 SparkAI，列出我可以选的一级项目标签和当前可用模型。先不要创建会话、上传或生成。

`spark_open` 默认使用 `mode: "api"`。返回 `ready: true` 才表示目标区域的请求成功。没有本机会话时返回登录指引，不自动启动浏览器。接口模式在本地内存中准备普通生成草稿，上传素材会写入对象存储。网页中尚未提交的草稿、部分特殊人像引用及不支持的媒体地址请用 `spark_open` 指定 `mode: "browser"`，在专用 Chrome 单独登录。两种模式不共享草稿或确认凭据。写入结果不明确时禁止换模式重试。

登录后可以这样操作。

> 用 sparkprogram 查看最近 5 条生成任务，列出模型、时长和状态。只展开最后一条的提示词。

> 先列出画布项目让我选。打开我选择的项目，列出分画布、每个节点的名称、类型和连线。不要修改项目。

> 我要新建一个会话，标题叫“海边清晨”。先让我选项目标签，选好后再创建。随后准备横屏 4 秒视频，内容是清晨的海浪轻轻拍上沙滩。只准备，不提交。

**打标签是所有生成操作的前提。** 用户没有指定项目、名称含糊或存在多个候选时，先列出可选标签并直接问用户选哪个。不能根据历史、文件名、画布名或默认选项代选。新建会话、修改绑定、准备、复核、提交和画布写操作都要求传入 `tag.primary`。若有二级项目，请明确选择 `secondary`。只在用户明确要求仅选一级且网站允许时使用 `primaryOnly: true`。网站确实没有二级项目时只给一级即可。当前项目绑定与用户选择不符时会停止，改绑需用户单独授权。

## 准备与提交

1. 已登录时直接调用所需的查询工具、`spark_new_session` 或 `spark_prepare`，服务会自动连接。只有检查登录、切换账号或模式等需要时才先调用 `spark_open`。
2. 标签不明确时用 `spark_tags` 列出一级项目。选定后传 `primary` 读取对应二级选项。可用 `spark_new_session` 创建已打标签的会话。单独检查绑定时可用 `spark_binding`。
3. 直接用 `spark_prepare` 核对标签、检查本地素材、设置参数、上传并核验引用。仅需离线检查时用 `spark_plan`。**用户没有提供的参数请留空，不能代填页面默认值。** 模型只支持全能参考时，可在同一表单选择能力、分辨率、比例和时长。上传会把文件发送至网站，可能保留素材记录。
4. 展示会话或画布、项目标签、模型、参数、提示词和素材清单。**用户明确同意本次消耗额度后**，只可由原客户端在 10 分钟内调用一次 `spark_submit`，传入原 `ticket`、相同 `tag` 与 `confirmSpend: true`。该参数是客户端的确认声明，服务无法独立判断谁发出了同意。
5. 若返回 `unknown`、站点弹窗、断线或超时，先检查网页和 `spark_tasks` 或 `spark_canvas_graph`，不可直接重试。生成页草稿仍存在且确认未提交时可用 `spark_review` 重新核对，无需再次上传。
6. 观察到新视频任务后自动跟踪，完成后立即在原对话展示。修改提示词重做时仍须确认项目标签与本次额度。手动查询和下载可用 `spark_task`、`spark_download`，19 位任务 ID 始终保留为字符串。

### 点选参数

支持 MCP 表单的客户端会收到单选表单。用户确认选项后继续准备，不会自动扣费。客户端不支持表单时，工具返回 `needs_parameters`，智能体应通过客户端的点选提问展示 `questions`。若不支持点选，列出编号等待答复。保留用户已给的参数，合并后再次调用同一准备工具。取消后停止。按用户已选模型切换控件可能改变网页设置，选完前不会上传新素材、签发确认凭据或提交任务。

### 视频回传到原对话

**先把视频给用户看。** 取得结果后立即展示，不要先下载、抽帧、转码或检查画面。等用户提出修改意见后再分析画面。不转发到其他对话，不发送桌面通知。

- `spark_submit` 默认使用 `autoDeliver: true` 和 `deliveryMode: "online"`。仅在用户明确要求本地保存时传 `deliveryMode: "download"`。用户要求停止自动跟踪时才设置 `autoDeliver: false`。
- 提交成功后立即返回任务回执，后台跟踪进度。收到 `deliveryId` 且 `done: false` 时，保持本轮对话运行，立即调用 `spark_delivery` 直至 `done: true`。每次默认最多等 30 秒，结果到达就返回，不额外休眠。接口模式下，前两分钟内的生成中任务约每秒检查一次，排队或长任务约每 2 秒一次。网页模式约每 4 秒检查一次，需保持原会话或画布打开。最长跟踪两小时。平台排队和模型渲染用时取决于 SparkAI。
- `spark_health.videoDisplay` 显示当前连接协商的模式。`inline` 使用对话播放器，直接读取站点签发的临时视频地址。默认静音循环播放，可用播放器控件开声音。实际起播取决于客户端的媒体权限、格式支持和网络。`page` 仅生成本机 HTML 播放页，向用户展示“在线播放”链接。两种方式都不保存成片，播放器会正常接收和缓冲视频数据。
- 说“重新播放这条视频”或“刷新播放链接”即可。用 `spark_task` 指定原任务 ID 或 `spark_canvas_node` 指定原项目、分画布和节点，传 `preview: "online"`。用户要求改用播放页时传 `preview: "page"`。站点未提供有效地址或无法确认是同一条视频时会返回 `no_preview`，不会自动下载或重新提交。
- 本地 stdio 服务无法自行唤醒已经结束的聊天。回传凭据只供发起任务的 MCP 连接使用，本机工作进程存续期间最多保存 24 小时。临时视频地址另有独立的过期时间。客户端重启后可以重新查询原任务。

### 参数示例

以下仅演示格式。把标签、会话名与路径替换为实际输入。示例使用 macOS 文件路径，Windows 可换成 `C:/Users/your-name/Downloads/coast.png` 等本机路径。不同模型的能力、时长和分辨率以 `spark_controls` 和实际页面为准。

```json
{
  "session": "海边清晨",
  "tag": { "primary": "已确认的一级项目全名", "secondary": "已确认的二级项目全名" },
  "model": "Seedance2.0",
  "capability": "全能参考",
  "duration": 4,
  "resolution": "720p",
  "ratio": "16:9",
  "prompt": "参考@{海岸}的构图，雾从水面缓慢散开。环境声参考@音频1。",
  "references": [
    { "path": "/Users/your-name/Downloads/coast.png", "alias": "海岸" },
    { "path": "/Users/your-name/Downloads/waves.wav" }
  ]
}
```

`references` 始终按输入顺序绑定。接口模式下，小于 5 MiB 的文件最多同时上传 3 个，大文件单独分片上传。图片、音频、视频分别从 1 编号。支持 `@{别名}` 和 `@图片1`、`@音频1`、`@视频1`。上传前检查真实路径、媒体扩展名和文件头。当前保护上限为单次 36 个文件、每文件 1 GiB，网站或所选模型可能有更低限制。上传中断时等待同批在途文件结束并报告结果，不自动重传。已有文字仅在明确指定 `replace: true` 时覆盖。

## 画布操作

在其他电脑查找已有节点时，请先在该电脑登录同一账号和空间。接口模式直接读取服务器已保存的节点和连线，不需要本机导出文件。浏览器中尚未同步的修改不会出现在接口结果里。

> 只用 sparkprogram 检查 SparkAI 画布。先调用 spark_health，再打开 canvas，列出项目并查找指定节点的提示词。只读，不修改、不生成。

若当前对话找不到 `spark_health`，检查该客户端是否加载了 MCP。`mcpConnected` 表示工具已连通，`apiSessionPresent` 只表示本机会话文件存在，`activeMode` 表示当前连接选择的方式。`chromeRunning`、`canvasReady` 和 `boardReady` 只反映网页模式，在接口模式下可以全是 false。诊断不会登录或启动浏览器。

`spark_canvas_projects` 列出项目。用 `spark_canvas_open` 传入项目全名 `project`，可指定分画布名 `board`。后续调用请传回准确的项目和分画布名称，避免跨项目操作。

- 用 `spark_canvas_graph` 读取节点 ID、类型、位置、媒体状态和连线。用 `spark_canvas_node` 选中节点并查看参数。
- `spark_canvas_add_node` 添加文本、图片或视频节点。`spark_canvas_connect` 连接节点。接口模式通过带版本号的画布保存请求写入。版本冲突时停止并要求重新读取，不覆盖并发修改。避免同时在网页里编辑同一张画布。
- `spark_canvas_prepare` 在已有图片或视频节点填写提示词。缺失参数按网页可识别的选项询问，视频支持模型、时长、比例及分辨率，图片按可识别的比例与张数控件选择。画布目前复用已连接且可识别的素材，批量本地文件上传入口在生成页。提交仍需核对项目标签并调用 `spark_submit`。
- `spark_canvas_download` 从选中节点下载作品。当前版本面向已有画布项目，没有项目删除、批量重排或自动创建新画布项目的工具。

## 工具清单

| 操作 | 工具 |
| --- | --- |
| 按用户请求从 GitHub 更新 | `spark_update` |
| 环境检查、离线素材计划、连接站点、可用参数 | `spark_health` · `spark_plan` · `spark_open` · `spark_controls` |
| 可选标签、当前绑定、修改绑定 | `spark_tags` · `spark_binding` · `spark_bind` |
| 新建、列出、切换会话 | `spark_new_session` · `spark_sessions` · `spark_switch_session` |
| 准备、复核、提交、等待视频回传 | `spark_prepare` · `spark_review` · `spark_submit` · `spark_delivery` |
| 查询历史、任务详情、视频下载 | `spark_tasks` · `spark_task` · `spark_download` |
| 作品列表、详情、下载 | `spark_assets` · `spark_asset` · `spark_asset_download` |
| 画布项目、打开、节点图、节点详情 | `spark_canvas_projects` · `spark_canvas_open` · `spark_canvas_graph` · `spark_canvas_node` |
| 画布新增节点、连接、准备、下载 | `spark_canvas_add_node` · `spark_canvas_connect` · `spark_canvas_prepare` · `spark_canvas_download` |

接口模式使用会话分页，网页模式读取虚拟滚动列表。查找较早任务时可增大 `scrolls`。作品的 `assetKey` 仅用于当前连接和模式，重新连接后请再次列出作品。

## 本机文件与运行方式

- 客户端使用标准输入输出连接 MCP。Windows 通过命名管道和本机凭据连接工作进程，macOS 使用 Unix 套接字。服务不开放 HTTP 监听端口。接口模式不运行 Chrome，工作进程在没有待处理任务且闲置约 30 分钟后退出。
- 同一系统用户下的客户端共用本机 API 登录。会话文件位于 Windows 的 `%LOCALAPPDATA%\SparkProgram MCP\api-session.json` 或 macOS 的 `~/Library/Application Support/SparkProgram MCP/api-session.json`。文件包含会话令牌、用户 ID 和空间 ID，使用本机文件权限保护，不另行加密，不保存密码和刷新令牌。请勿复制到仓库、同步盘或聊天。更换账号后重新调用 `spark_open`。网页模式使用单独的 Chrome 资料。
- 默认允许项目的 `inbox` 和用户目录下的 Desktop、Documents、Downloads、Pictures、Music 及 Videos（Windows）或 Movies（macOS）。只上传用户明确指定的本地文件，不支持 Windows 网络共享路径。OneDrive 重定向或自定义目录可以通过 `SPARK_UPLOAD_ROOTS` 指定。设置后会替换默认列表。
- 指定多个素材目录时，Windows 可写 `D:\素材;E:\配音`，macOS 可写 `/Users/your-name/素材:/Users/your-name/配音`。用 `SPARK_DOWNLOAD_DIR` 指定下载目录。给各客户端配置相同环境变量，修改后关闭专用浏览器并等待旧进程退出，再重新打开客户端。
- 签名播放地址只供播放器使用。内嵌模式通过工具结果的 `_meta` 传给客户端，正文与 `structuredContent` 不含地址。播放页模式会将临时地址写入本机 MCP 数据目录中的 HTML，下次生成播放页时清理已过期的页面。持有地址的人可能在有效期内查看视频，勿分享播放页、链接或原始通信日志。历史提示词、会话名、项目标签和本机路径按工具请求返回给 AI 客户端。

## 开发、更新与卸载

在仓库根目录执行 `node --test`。跨客户端测试需要系统允许创建本机命名管道或 Unix 套接字。如果三个客户端都已注册，还可运行 `node scripts/check-clients.mjs` 按它们各自保存的启动命令验证服务。

更新前关闭专用 Chrome，等旧服务退出，确认工作目录没有未保存的修改。更新后重启客户端。Windows PowerShell 请将以下命令中的 `npm` 换为 `npm.cmd`。

```sh
git pull --ff-only
npm ci --ignore-scripts
npm run verify
```

卸载时只移除目标客户端中的 `sparkprogram` 条目。Codex 使用 `codex mcp remove sparkprogram`，Claude Code 使用 `claude mcp remove sparkprogram -s user`，Claude Desktop 在 `claude_desktop_config.json` 中删除 `mcpServers.sparkprogram`。这不会清除专用 Chrome 的登录资料或已下载的作品。

## 验证范围

[GitHub Actions](https://github.com/a1meon/sparkprogram-mcp/actions/workflows/test.yml) 在 Windows 与 macOS 上运行安装预览、MCP 握手、回归测试和独立 Chrome 离线页面检查。登录测试使用隔离配置、隐藏的原生窗口副本和虚构数据，检查密码遮挡、失败重试及成功后关闭。自动测试不登录网站或提交生成任务。

开发时已在 Chrome 检查生成页、两级项目标签、作品详情和画布控件，并验证了单张图片上传及真实的 `@图片1` 绑定。离线测试覆盖 MCP 握手、跨客户端连接、标签校验、参数表单、草稿变更、重复提交保护、模拟下载回传和本地 Git 镜像更新。

已在授权账号完成一次普通视频生成，并以只读方式核对成片的临时播放地址和分段读取。离线回归测试覆盖普通任务、画布结果匹配、链接过期、客户端间隔离、内嵌播放器起播及按需下载。真实画布写回和各客户端的内嵌显示仍需在对应环境验证。
