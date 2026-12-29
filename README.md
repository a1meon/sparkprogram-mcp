# SparkProgram MCP

[![Windows 和 macOS 测试](https://github.com/a1meon/sparkprogram-mcp/actions/workflows/test.yml/badge.svg)](https://github.com/a1meon/sparkprogram-mcp/actions/workflows/test.yml)

SparkProgram MCP 让智能体直接调用 [SparkAI](https://ai.sparkprogram.cn/) 接口，上传素材、绑定提示词中的引用、生成视频和编辑画布。**从 0.8.0 起仅支持接口模式**，省去启动浏览器、加载网页和定位控件的等待。平台排队和模型生成时间由 SparkAI 决定。

这是非官方项目，支持 Windows 和 macOS，可接入 Codex、Claude Code 和 Claude Desktop。

**0.13.0 支持在选片夹中保存完整原片和选片索引。** 每段独立选片，修订版共用同一份标记。版本菜单与选片夹分别开关。视频默认全能参考，自动采用有效的导演建议秒数。首次按剧本识别项目标签，修改同段时沿用。

**首次注册成功后，macOS 和 Windows 会自动弹出独立的登录窗口。** 在窗口中输入 SparkAI 账号和密码，验证并保存会话后窗口自动关闭。无需把密码发给智能体。

视频生成完成后，支持 [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) 的客户端可以直接在对话中播放。播放器从 SparkAI 对象存储读取视频，无需先下载完整文件。其他客户端会收到完成提示，可按需下载。

这些接口没有公开的兼容性承诺。详情见[网页请求与返回字段清单](docs/requests.md)。建议首次登录后只读核对项目、标签和历史记录，再进行写操作。

## 一句话安装

把下面这一行复制给能在本机执行命令、修改 MCP 配置的智能体。

```text
请按 https://github.com/a1meon/sparkprogram-mcp 的说明，为当前智能体安装 SparkProgram MCP，并保留原有配置。
```

智能体应在目标电脑上检测系统。若无法判断用户想安装到哪个客户端，请先询问。纯网页聊天无法直接修改本机配置。环境需要 Git、Node.js 22.12 或更高版本、npm 和有权访问网站的账号。

## 一句话使用

> 用 SparkProgram MCP 自动上传并绑定素材，按导演 Skill 的提示词和建议秒数使用全能参考，按剧本识别项目标签，不确定再问我，其他缺失参数让我点选，确认后生成视频并在本对话播放。

## 一句话更新

> 请将 SparkProgram MCP 更新到 GitHub 最新版。

收到用户明确的更新请求时，智能体直接调用 `spark_update`，传入 `confirmUpdate: true`。没有用户请求时不自动更新。新版从 [GitHub 的 main 分支](https://github.com/a1meon/sparkprogram-mcp/tree/main) 获取代码，只允许快进合并，依赖变更时才运行 `npm ci --ignore-scripts`，随后启动新进程自检。不会改写客户端配置。来源不匹配、本地有修改或分支分叉时停止，保留本地文件。

若旧版没有此工具，请智能体按下文“开发、更新与卸载”完成首次升级。已有任务请先等视频回传，升级后重新加载 MCP 或重启客户端。

**升级到 0.8.0 或更高版本** 时可继续使用有效的本机 API 会话。以前只在网页登录过的用户，请通过独立登录窗口登录一次。旧流程请移除 `mode: "browser"` 和 `preview: "page"`，需要在线播放时传 `preview: "online"`。遇到接口报错或功能不支持，智能体应说明原因，不要打开浏览器或改用网页操作。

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

保留仓库和 `node_modules`。重启客户端或新开会话，请智能体调用 `spark_health`。服务注册 38 个工具，其中 7 个供播放器使用，支持应用可见性设置的客户端会给智能体列出 31 个。返回值中的 `os`、`platform`、`supportedModes` 和 `videoDisplay` 可用于确认当前运行环境。如果暂时无法重载客户端，请区分本机服务自检与客户端内验证。

| 位置或设置 | Windows | macOS |
| --- | --- | --- |
| Claude Desktop 配置 | `%APPDATA%\Claude\claude_desktop_config.json` | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| 默认下载目录 | `%USERPROFILE%\Downloads\SparkProgram` | `~/Downloads/SparkProgram` |
| 多个素材目录的分隔符 | 英文分号 `;` | 英文冒号 `:` |

Windows 路径在 JSON 中可用正斜杠，例如 `D:/创作素材/参考图 01.png`，或将反斜杠写成 `\\`。

## 登录和第一次使用

1. 在自动弹出的 **SparkProgram MCP** 窗口亲自输入 SparkAI 账号和密码，点击「登录」或按回车。窗口使用 macOS 的 AppKit 或 Windows 的 Windows PowerShell 与 WinForms，密码框遮挡输入。
2. 本机程序通过 HTTPS 将登录请求发送到 `https://apis.sparkprogram.cn`，核对模块权限后保存本机会话。不保存密码。会话文件中含未额外加密的令牌，详见下方「本机文件与运行方式」。
3. 保存成功后窗口自动关闭。登录未通过、网络异常或保存失败时会显示提示并清空密码，保留账号供重试。取消不会删除原会话。

如果旧版 macOS 登录窗口无法点击或输入，请先更新到 0.5.2 或更高版本。已经打开的旧窗口不会自动加载修复。请关闭旧窗口，再让智能体打开登录窗口。焦点默认在账号框，按 Tab 切换到密码框，输入密码后按回车即可登录。

如果先前取消、登录过期或想切换账号，可以告诉有权运行本地命令的智能体「帮我打开 SparkProgram MCP 的登录窗口」。智能体在安装目录执行 `node scripts/login.mjs`，由用户亲自填写。没有图形桌面时，用户可在自己的交互终端运行 `node scripts/login.mjs --terminal`。运行 `node scripts/login.mjs --logout` 可移除本机 API 会话，不会注销其他设备。

登录后可在对话里说以下这句话。

> 用 sparkprogram 直连 SparkAI，列出我可以选的一级项目标签和当前可用模型。先不要创建会话、上传或生成。

`spark_open` 只连接 SparkAI 接口。可省略 `mode`，旧客户端传 `mode: "api"` 仍然有效，其他模式会在本机被拒绝。`ready: true` 表示目标区域的请求成功。没有本机会话时返回登录指引。普通生成草稿保存在本机内存中，上传素材会写入对象存储。MCP 无法读取网页上未同步的草稿，不支持部分特殊人像引用和未识别的媒体地址。遇到这些情况请直接说明限制，写入结果不明确时禁止自动重试。

登录后可以这样操作。

> 用 sparkprogram 查看最近 5 条生成任务，列出模型、时长和状态。只展开最后一条的提示词。

> 先列出画布项目让我选。打开我选择的项目，列出分画布、每个节点的名称、类型和连线。不要修改项目。

> 我要新建一个会话，标题叫“海边清晨”。先让我选项目标签，选好后再创建。随后准备横屏 4 秒视频，内容是清晨的海浪轻轻拍上沙滩。只准备，不提交。

### 项目标签

**所有生成都需要有效的项目标签，只有不确定时才问用户。** 用户明确指定的标签优先。

- 首次没有指定标签时，智能体结合剧名、角色、剧情与可用项目判断。可调用 `spark_tags`，将必要的剧本片段放入 `script`。MCP 在本地比对启用的项目名和二级标签。多个候选或信息不足时，结合上下文核对，仍不确定再让用户选择。
- 同一对话内，用户指定和智能体识别的标签同样有效。修改同段提示词时直接复用，避免重新询问。导演生成新段落 ID 时，用 `paragraphId` 传新 ID，`supersedes` 传被修订的原 ID。剧情承接的上一段不能作为修订来源。
- 新建会话、改绑、复核、提交和画布结构修改仍需明确传入 `tag`。普通和画布准备工具可从当前连接的同段、会话或画布项目中复用已确定的标签。重连后，智能体可从本次对话或已核对的项目绑定恢复标签。禁止把其他项目的标签或默认创作当作兜底。
- 有二级项目时确定 `secondary`。只在用户明确要求仅选一级且网站允许时使用 `primaryOnly: true`。提交前由服务核对绑定，若有冲突会停止，改绑需要单独授权。

## 准备与提交

1. 已登录时直接调用所需的查询工具、`spark_new_session` 或 `spark_prepare`，服务会自动连接。只有检查登录、切换账号等需要时才先调用 `spark_open`。
2. 标签已确定时直接沿用。首次识别用 `spark_tags`，传 `primary` 可读取二级选项。`spark_new_session` 创建带标签的会话，`spark_binding` 单独检查绑定。
3. 直接用 `spark_prepare` 核对标签、检查本地素材、设置参数、上传并核验引用。仅需离线检查时用 `spark_plan`。视频默认全能参考，自动采用有效的本段建议秒数。其他未指定的参数留空，按实际返回的选项询问。上传会把文件发送至网站，可能保留素材记录。
4. 展示会话或画布、项目标签、模型、参数、提示词和素材清单。**用户明确同意本次消耗额度后**，只可由原客户端在 10 分钟内调用一次 `spark_submit`，传入原 `ticket`、相同 `tag` 与 `confirmSpend: true`。该参数是客户端的确认声明，服务无法独立判断谁发出了同意。
5. 遇到 `unknown`、断线或超时，先用 `spark_tasks` 或 `spark_canvas_graph` 核对结果，不可直接重试。普通生成草稿仍存在且确认未提交时可用 `spark_review` 重新核对，无需再次上传。
6. 观察到新视频任务后自动跟踪，完成后立即在原对话展示。修改同段提示词后沿用项目标签，只需重新确认本次额度。手动查询和下载可用 `spark_task`、`spark_download`，19 位任务 ID 始终保留为字符串。

### 搭配提示词导演 Skill

普通视频和画布视频遵循同一套规则。智能体从当前段落读取提示词正文、段落 ID 和参数建议，无需修改 Skill。

| 参数 | 处理方式 |
| --- | --- |
| 时长 | 用户明确指定的 `duration` 优先。否则把本段建议秒数传给 `suggestedDuration`，模型支持就直接使用。没有唯一建议或超出模型范围时再给出选项，不取整、不截短。视频编辑沿用源视频时长。 |
| 参考模式 | 省略 `capability` 即使用全能参考，不再询问。用户明确要求时传视频编辑、视频延长，画布还可指定首尾帧。需要保留节点原有的特殊模式时也要明确传入。 |
| 段落 ID | 把 Skill 输出的本段 ID 传给 `paragraphId`。不用承接 ID，不把 ID 写进提示词。没有 ID 时仍可正常生成。 |
| 选片名称 | 已知项目简称和集、场、段时随普通视频或画布视频草稿传 `segmentName`，如 `示例8-5-1`。优先采用用户确认的编号。只用于本机选片，不写进提示词。未知时留空，之后可在版本菜单点铅笔补填。 |
| 其他参数 | 仍须核对项目标签，未指定的模型、分辨率和比例按需点选。只有用户确认本次额度消耗后才能提交。 |

例如导演给出「参数建议：16:9 · 8 秒」时，用 `suggestedDuration: 8`。用户只授权自动采用秒数，不能据此代选比例。多段分别准备，每段使用自己的 ID 和秒数。也可以把单段完整输出传入 `prompt`，MCP 会识别文本代码块后独立成行的「段落ID」和「参数建议」，只把代码块正文用于生成。

### 通过段落 ID 找视频

> 播放 SD-K7M2QX 最新生成的那条视频。

> 列出 SD-K7M2QX 的所有版本，让我选择播放哪一条。

智能体调用 `spark_paragraph`，直接查询原任务，无需切换会话或重新打开画布。

```json
{"paragraphId":"SD-K7M2QX","latest":true,"preview":"online"}
```

- 单个版本可直接查进度或播放。多个版本按提交时间从新到旧列出，选定后传入 `taskId`。只在用户要求最新一次时传 `latest: true`。按 ID 查询只返回本段记录。修订时传了 `supersedes`，播放器还会列出修订前后的关联版本。
- 只有 SparkAI 返回任务 ID 后才记录关联。关联保存在本机 MCP 私有目录的 `paragraph-*.json`，按账号、空间和段落 ID 隔离，重启后可用。记录仅含任务 ID、时间、会话或画布定位信息，以及可用的模型名、分辨率、镜头数量与时间码，不记录提示词、登录令牌或播放地址。不会改写 Skill 账本，也不会同步到其他电脑。
- 旧任务或换机后如返回 `not_found`，智能体可从当前项目 `seedance_ledger/<段落ID>.json` 读取该段的 `prompt`，用 `ledgerPrompt` 和原会话全名 `session` 在本地全文比对普通视频历史。可增大 `scrolls` 查找更早的记录。返回 `match: "prompt"` 的结果仅供核对，不自动建立关联。旧画布任务没有本机关联时，请按项目、分画布和原节点查找。

### 点选参数

支持 MCP 表单的客户端会收到单选表单。用户确认选项后继续准备，不会自动扣费。客户端不支持表单时，工具返回 `needs_parameters`，智能体应通过客户端的点选提问展示 `questions`。若不支持点选，列出编号等待答复。保留用户已给的参数，合并后再次调用同一准备工具。取消后停止。选完前不会上传新素材、签发确认凭据或提交任务。

### 视频回传到原对话

**先把视频给用户看。** 取得结果后立即展示，不要先下载、抽帧、转码或检查画面。等用户提出修改意见后再分析画面。不转发到其他对话，不发送桌面通知。

生成期间由 `spark_submit` 显示一张状态卡。客户端支持 [MCP Apps 工具调用](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx#host-capabilities) 时，原卡显示排队和生成状态，首帧就绪后切换为播放器。`spark_delivery` 只读取回执，多次等待不再创建新卡。客户端的“隐藏 Sparkprogram”用于折叠视图，不能据此判断提交或扣费次数。

- `spark_submit` 默认使用 `autoDeliver: true` 和 `deliveryMode: "online"`。仅在用户明确要求本地保存时传 `deliveryMode: "download"`。用户要求停止自动跟踪时才设置 `autoDeliver: false`。
- 提交成功后立即返回任务回执，后台跟踪进度。收到 `deliveryId` 且 `done: false` 时，保持本轮对话运行，立即调用 `spark_delivery` 直至 `done: true`。每次默认最多等 30 秒，结果到达就返回，不额外休眠。前两分钟内的生成中任务约每秒检查一次，排队或长任务约每 2 秒一次。最长跟踪两小时。平台排队和模型渲染用时取决于 SparkAI。
- 智能体调用 `spark_delivery` 时只传 `deliveryId`。`display: "original_card"` 表示原卡已在跟踪，避免重复打开播放工具。客户端支持内嵌显示但原卡未连接时，回执为 `display: "replay_required"`，智能体用同一 `deliveryId` 调用一次 `spark_replay` 展示成片，不提交新任务。
- `spark_health.videoDisplay` 为 `inline` 时，对话播放器直接读取站点签发的临时视频地址，默认静音循环播放。可用播放器控件打开声音。实际起播取决于客户端的媒体权限、格式支持和网络。`unavailable` 表示当前客户端未声明支持内嵌播放，此时只提示完成，不会打开外部网页或自动下载。
- 说“重新播放这条视频”或“刷新播放链接”即可。用 `spark_task` 指定原任务 ID 或 `spark_canvas_node` 指定原项目、分画布和节点，传 `preview: "online"`。站点未提供有效地址或无法确认是同一条视频时会返回 `no_preview`，不会自动下载或重新提交。
- 本地 stdio 服务无法自行唤醒已经结束的聊天。回传凭据只供发起任务的 MCP 连接使用，本机工作进程存续期间最多保存 24 小时。临时视频地址另有独立的过期时间。客户端重启后可以重新查询原任务。

### 整片和单镜头播放

- 默认连续播放整片。提示词有「镜头1｜…」「镜头2｜…」等独立标题时，播放器先显示对应数量的序号。灰色表示还没有确定结束点。每识别一个内部切点，就可以点开前一个镜头，最后一镜在确认片尾时开放。
- 点击序号只循环该镜头。点「整片」从头恢复连续播放。查看早先镜头时，后面的镜头仍会继续识别。镜头很多时可在编号栏横向滚动。
- 有完整连续时间码时直接启用对应镜头。重新预览时，`spark_task`、`spark_canvas_node` 和 `spark_paragraph` 可选传 `shotStarts: [0, 2.5, 6]`，分别代表三镜的起始秒数，结尾由视频长度确定。
- **重新打开直接恢复切点。** 支持工具回调的播放器按账号、空间和任务 ID 把识别完成的切点与手动校准结果保存在本机私有目录的 `timeline-*.json` 中。刷新播放链接、切换版本再切回或重启后，时长和已知镜头数匹配就能复用。相同镜头数下优先保留手动校准。各版本独立保存，不记录播放链接、提示词或画面。
- 旧版没有保存完整切点。升级后首次打开这类视频，如果也缺少时间码，需要完整识别一次。首帧可见后，内嵌播放器用独立的静音视频流尝试以 4 倍速识别画面变化。可能额外读取对象存储流量。只在播放器内比较低分辨率画面，不上传画面、不保存视频副本、不消耗生成额度。
- 若提示词有 N 个镜头，目标是 N 个按钮和 N−1 个内部切点。多余变化不新增按钮。完整识别后仍缺少切点时，参考较弱的画面变化补齐，并标明估算。快速运动、闪光和渐变可能导致偏差。拖到正确位置点剪刀可校准最近的切点。
- 客户端限制视频解码或跨域读取时，整片仍可播放。可以用剪刀手动添加切点，或重新传入时间码。没有镜头标题时按实际识别结果增加按钮，此时可合并误切的镜头。调整切点不修改原视频或已标记的时间范围。

### 在播放器里选片

播放器下方保留两行控件，底部分隔线给客户端的原始输出按钮留出空间。点左侧版本号打开独立菜单，点右侧胶片图标展开选片夹。展开和收起时卡片高度不变。宽屏时列表在画面右侧，窄屏时在画面和控件之间，列表单独滚动。按 Esc 或点关闭图标可收起。

选片夹顶部依次为全部、采用、备选和不用。图标旁的数字表示当前筛选范围内的标记数，悬停显示说明。播放栏显示可用的模型名称和分辨率，控件不显示任务编号或模型端点编号。全屏时控件留在画面下方，视频使用剩余空间等比居中显示。

从选片夹换视频、切换版本或连播时，原画面会保留到新画面就绪。播放区保持原来的宽高比，横竖版切换时等比完整显示。选片夹保持展开，保留当前分类、搜索词和列表位置。切换失败时仍可看原视频。

1. **对比版本。** 点左侧版本号与段落 ID 打开版本菜单。按同一 SparkAI 会话或画布节点内、同一段落的本机提交记录排序。首次生成是 V1，重新生成是 V2，以此类推。修订换 ID 时传 `supersedes` 延续编号。重新播放和调整选片顺序不改变版本。选中单镜再换同组版本，切点就绪后会跳到相同序号。相同序号的内容可能不同。
2. **标记整片或单镜。** 默认选中「整片」，起播后用对勾、书签、叉号分别标记采用、备选、不用，点笔形按钮写备注。点序号后可单独标记该镜头。整片与单镜分别保留档位和备注，再点同一档可取消。整片和其中的单镜同时采用时，连播只放一次整片。索引分别记录整片与单镜。
3. **找回和排序。** 输入关键词后自动搜索全部档位。支持完整段落 ID、去掉 `SD-` 的短码、备注、整片和镜头号，输入 `V2 02` 可找第二版的第 2 镜。可再按档位筛选。点选片行直接播放，点行尾的标记图标改档或移除。清空搜索后在「采用」中用上下箭头排序，点「连播」预览。
4. **保存原片和索引。** 清空搜索，点「导出…」，选择「仅采用」「采用和备选」或「全部标记（含不用）」。核对原片数和标记数后，点「选择文件夹」。在系统窗口里选定目录后开始保存。卡片会显示进度和结果路径。取消选择不会下载。

**片段名称**按项目简称、集、场、段、生成版次、镜头号组成。第 8 集第 5 场第 1 段首次生成的第一个镜头为 `示例8-5-1-1-01`，第二版整片为 `示例8-5-1-2-整片`。版次按生成记录计算，镜头号至少两位。改名只需点版本菜单里的铅笔，填写 `示例8-5-1`，同段所有版本一起更新，标记和备注保留。未命名时优先用段落 ID，缺少段落 ID 时显示「未命名片段」。

**回看旧视频。** 可直接在旧卡片标记，也可以在版本菜单切换同段的历史版本。点选片夹里的旧标记可回看原范围，若旧版的「镜头 01」实际覆盖整片，切回该视频后会有提示。要改成只选第一镜，点「01」再点原档位，即可保留备注并更新范围。客户端若缓存旧界面，请完全退出并重开，再重新播放原任务，无需重新生成。

**选片范围**按账号、空间、SparkAI 会话或画布节点以及段落修订关系划分。新段落即使项目标签相同也从空清单开始。没有可靠段落关联的来源按任务单独收纳。标记、顺序、备注、时间范围和版本关系存在 MCP 私有目录下的 `review-*.json`，段落名称保存在 `clip-name-*.json`，不写回 SparkAI，不跨电脑同步。不同卡片对不同镜头的单项修改可以合并。同一标记被修改或排序冲突时，播放器重新读取清单，请核对后再操作。选中范围最多 300 个标记，每条备注最多 120 字。没有任务 ID 的历史节点仅支持播放与临时切分。

这些操作由卡片按钮触发。客户端需要允许内嵌应用调用本服务的工具。若仅支持显示，仍可播放、切分和在当前卡片临时标记，无法跨版本、持久保存或导出。客户端本身可能要求批准本地文件操作。

### 原片与选片索引

macOS 和 Windows 会在所选本机文件夹内新建独立的 `SparkAI-…` 子目录，每次导出单独保存。导出仅包含本段当前所选档位。默认仅采用，在「备选」页或只有备选时预选「采用和备选」。「不用」仅在主动选择全部标记时导出。

- 每个涉及的生成版本保存一份完整原片，如 `示例8-5-1-1-整片.mp4`。保留原始画面、时长、音轨与编码，无需安装编码工具。仅选中第 2 镜也会下载该版整片。
- `选片索引.csv` 可用表格软件查看。根据片段名称、版本、标记、备注及精确到毫秒的起止时间，定位到原片中的对应镜头。
- `选片索引.json` 的 `clips` 按选片顺序排列，含相对文件名、段落 ID、任务 ID、镜头号、起止秒数、标记和备注。整个目录可一起移动。索引不包含签名地址或登录凭据。

导出需要原任务仍可访问、桌面会话可打开目录选择框且文件夹可写。下载失败会清理本次未完成的文件，原有标记保留。普通视频下载仍使用 `SPARK_DOWNLOAD_DIR`。

### 参数示例

以下仅演示格式。把标签、会话名与路径替换为实际输入。示例使用 macOS 文件路径，Windows 可换成 `C:/Users/your-name/Downloads/coast.png` 等本机路径。不同模型的能力、时长和分辨率以当前账号调用 `spark_controls` 的结果为准。

```json
{
  "session": "海边清晨",
  "tag": { "primary": "已确认的一级项目全名", "secondary": "已确认的二级项目全名" },
  "model": "Seedance2.0",
  "paragraphId": "SD-K7M2QX",
  "suggestedDuration": 8,
  "resolution": "720p",
  "ratio": "16:9",
  "prompt": "参考@{海岸}的构图，雾从水面缓慢散开。环境声参考@音频1。",
  "references": [
    { "path": "/Users/your-name/Downloads/coast.png", "alias": "海岸" },
    { "path": "/Users/your-name/Downloads/waves.wav" }
  ]
}
```

`references` 始终按输入顺序绑定。小于 5 MiB 的文件最多同时上传 3 个，大文件单独分片上传。图片、音频、视频分别从 1 编号。支持 `@{别名}` 和 `@图片1`、`@音频1`、`@视频1`。上传前检查真实路径、媒体扩展名和文件头。当前保护上限为单次 36 个文件、每文件 1 GiB，网站或所选模型可能有更低限制。上传中断时等待同批在途文件结束并报告结果，不自动重传。已有文字仅在明确指定 `replace: true` 时覆盖。

## 画布操作

在其他电脑查找已有节点时，请先在该电脑登录同一账号和空间。直接读取服务器已保存的节点和连线，不需要本机导出文件。网页中尚未同步的修改不会出现在接口结果里。

> 只用 sparkprogram 接口检查 SparkAI 画布。列出项目并查找指定节点的提示词。只读，不修改、不生成。

若当前对话找不到 `spark_health`，检查该客户端是否加载了 MCP。`mcpConnected` 表示工具已连通，`apiSessionPresent` 只表示本机会话文件存在，`supportedModes` 应为 `["api"]`。首次连接业务接口前，`activeMode` 可以为空。诊断不会登录或启动浏览器。

`spark_canvas_projects` 列出项目。用 `spark_canvas_open` 传入项目全名 `project`，可指定分画布名 `board`。后续调用请传回准确的项目和分画布名称，避免跨项目操作。

- 用 `spark_canvas_graph` 读取节点 ID、类型、位置、媒体状态和连线。用 `spark_canvas_node` 选中节点并查看参数。
- `spark_canvas_add_node` 添加文本、图片或视频节点。`spark_canvas_connect` 连接节点。通过带版本号的画布保存请求写入。版本冲突时停止并要求重新读取，不覆盖并发修改。避免同时在网页里编辑同一张画布。
- `spark_canvas_prepare` 在已有图片或视频节点填写提示词。视频支持导演建议秒数和段落 ID，默认使用全能参考。图片仍按需选择比例、画质与张数。画布目前复用已连接且可识别的素材，批量上传本地文件用 `spark_prepare`。提交仍需核对项目标签并调用 `spark_submit`。
- `spark_canvas_download` 从选中节点下载作品。当前版本面向已有画布项目，没有项目删除、批量重排或自动创建新画布项目的工具。

## 工具清单

| 操作 | 工具 |
| --- | --- |
| 按用户请求从 GitHub 更新 | `spark_update` |
| 环境检查、离线素材计划、连接站点、可用参数 | `spark_health` · `spark_plan` · `spark_open` · `spark_controls` |
| 可选标签、当前绑定、修改绑定 | `spark_tags` · `spark_binding` · `spark_bind` |
| 新建、列出、切换会话 | `spark_new_session` · `spark_sessions` · `spark_switch_session` |
| 准备、复核、提交、等待视频回传、按回执重播 | `spark_prepare` · `spark_review` · `spark_submit` · `spark_delivery` · `spark_replay` |
| 播放器专用，读取选片、切换版本、命名、保存切点和清单、导出和进度 | `spark_cut_list` · `spark_cut_play` · `spark_cut_name` · `spark_cut_timeline` · `spark_cut_edit` · `spark_cut_export` · `spark_cut_status` |
| 按导演段落 ID 查询版本、进度和播放视频 | `spark_paragraph` |
| 查询历史、任务详情、视频下载 | `spark_tasks` · `spark_task` · `spark_download` |
| 作品列表、详情、下载 | `spark_assets` · `spark_asset` · `spark_asset_download` |
| 画布项目、打开、节点图、节点详情 | `spark_canvas_projects` · `spark_canvas_open` · `spark_canvas_graph` · `spark_canvas_node` |
| 画布新增节点、连接、准备、下载 | `spark_canvas_add_node` · `spark_canvas_connect` · `spark_canvas_prepare` · `spark_canvas_download` |

`spark_sessions` 返回接口提供的会话列表。任务记录按游标分页，查找较早任务时可增大 `scrolls`。作品的 `assetKey` 仅用于当前连接，重新连接后请再次列出作品。

## 本机文件与运行方式

- 客户端使用标准输入输出连接 MCP。Windows 通过命名管道和本机凭据连接工作进程，macOS 使用 Unix 套接字。服务不开放 HTTP 监听端口。工作进程在没有待处理任务且闲置约 30 分钟后退出。
- 同一系统用户下的客户端共用本机 API 登录。会话文件位于 Windows 的 `%LOCALAPPDATA%\SparkProgram MCP\api-session.json` 或 macOS 的 `~/Library/Application Support/SparkProgram MCP/api-session.json`。文件包含会话令牌、用户 ID 和空间 ID，使用本机文件权限保护，不另行加密，不保存密码和刷新令牌。请勿复制到仓库、同步盘或聊天。更换账号后重新调用 `spark_open`。
- 默认允许项目的 `inbox` 和用户目录下的 Desktop、Documents、Downloads、Pictures、Music 及 Videos（Windows）或 Movies（macOS）。只上传用户明确指定的本地文件，不支持 Windows 网络共享路径。OneDrive 重定向或自定义目录可以通过 `SPARK_UPLOAD_ROOTS` 指定。设置后会替换默认列表。
- 指定多个素材目录时，Windows 可写 `D:\素材;E:\配音`，macOS 可写 `/Users/your-name/素材:/Users/your-name/配音`。用 `SPARK_DOWNLOAD_DIR` 指定下载目录。给各客户端配置相同环境变量，修改后等待旧进程退出，再重新打开客户端。
- 签名播放地址用于内嵌播放和用户确认的导出。服务通过工具结果的 `_meta` 传给客户端，正文与 `structuredContent` 不含地址，不将地址写入本地 HTML 文件。持有地址的人可能在有效期内查看视频，请勿分享链接或原始通信日志。历史提示词、会话名、项目标签和本机路径按工具请求返回给 AI 客户端。

## 开发、更新与卸载

在仓库根目录执行 `node --test`。跨客户端测试需要系统允许创建本机命名管道或 Unix 套接字。如果三个客户端都已注册，还可运行 `node scripts/check-clients.mjs` 按它们各自保存的启动命令验证服务。

更新前等待已有任务回传，确认工作目录没有未保存的修改。更新后重启客户端。Windows PowerShell 请将以下命令中的 `npm` 换为 `npm.cmd`。

```sh
git pull --ff-only
npm ci --ignore-scripts
npm run verify
```

卸载时只移除目标客户端中的 `sparkprogram` 条目。Codex 使用 `codex mcp remove sparkprogram`，Claude Code 使用 `claude mcp remove sparkprogram -s user`，Claude Desktop 在 `claude_desktop_config.json` 中删除 `mcpServers.sparkprogram`。这不会清除本机 API 会话或已下载的作品。要清除登录状态，请在移除仓库前运行 `node scripts/login.mjs --logout`。

## 验证范围

[GitHub Actions](https://github.com/a1meon/sparkprogram-mcp/actions/workflows/test.yml) 在 Windows 与 macOS 上运行安装预览、MCP 握手和离线回归。登录测试使用隔离配置、隐藏的原生窗口副本和虚构数据，检查密码遮挡、失败重试及成功后关闭。自动测试不会启动浏览器、登录网站或提交生成任务。

离线测试覆盖仅允许接口模式、拒绝旧浏览器参数、跨客户端连接、标签校验、参数表单、草稿变更、重复提交保护、模拟下载回传和本地 Git 镜像更新。另用模拟卡片验证原位回传、切镜、版本对比、三档标记、备注、搜索、排序和导出确认。通过模拟桌面目录和视频响应，核对全屏切换、原片内容、索引时间、同版去重和异常清理。

已在授权账号完成一次普通视频生成，并以只读方式核对成片的临时播放地址和分段读取。离线回归测试覆盖普通任务、画布结果匹配、链接过期、客户端间隔离、模拟内嵌播放器通信及按需下载。真实画布写回和各客户端的内嵌显示仍需在对应环境验证。
