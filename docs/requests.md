# SparkAI 网站请求与返回字段

**SparkProgram MCP 0.19.2 仅通过接口访问 SparkAI。** 登录使用本机独立窗口，生成、进度查询和画布读写直接请求服务端，不启动浏览器。工具列表及参数示例见 [README](https://github.com/a1meon/sparkprogram-mcp#readme)。

`spark_update` 在用户明确要求后更新 MCP。已支持自动重载的连接会在自检后切换服务，并发出工具和资源列表变更通知。返回的 `version` 是已安装版本，`activeVersion` 是当前连接的运行版本。`reloadPending` 表示正在等调用结束，`reloaded` 表示本次已完成切换。通过 `spark_health` 核对实际运行的版本及 `autoReload`。不要重复提交原任务。

同一段按原顺序重拍时，`storyboard` 使用整段原镜号，上一版只生成部分镜头也一样。镜数相同且已指定的原镜号与位置一致时，未写 `from` 的镜头沿用对应原号。真正新增要显式传 `from: []`。`spark_shot` 返回的 `storyboardShot` 用于显示原镜号，`shot` 仍用于读取该版提示词和切点，`filmShot` 表示当前成片中的位置。

每轮操作前重新读取 `spark_paragraph.storyboard`。存在拆合记录时，`shots[].slot` 是本段内部的镜头标识，`lineage` 按生成顺序列出拆合结果及其来源。每项含 `slot`、`version`、`shot` 和来源数组 `from`。沿着相同的 `slot` 可跨轮查找来源。提交给 `spark_check` 的 `storyboard[].from` 只填当前分镜的 `shot` 数字。没有保存拆合关系的早期记录不会凭空补写来源。

只要保存过完整分镜，`spark_cut_list.board` 就按最新分镜排列。`film` 保留原成片顺序，`gone` 只标记仍在成片中、已退出当前分镜的镜头标识。读取旧卡片时利用首份可靠的分镜和前后版本恢复可确认的显示号，不改动选片、切点和修改意见的本地索引。

## MCP 常用操作与接口

| 操作 | 请求与返回 | MCP 处理方式 |
| --- | --- | --- |
| 登录 | `POST /sys/v1/user/login` 返回 `token`、`uid` 等 | 本机验证模块权限后保存会话，不保存密码 |
| 查询模型 | `GET /sys/v1/module/user/list` 与 `GET /sys/v1/space/config/seedance-model-list` | `spark_controls` 直接返回可选模型和参数，无需先加载会话 |
| 选择标签 | `GET /sys/v1/ai/conversation-tag/enabled-list` 返回项目树 | `spark_tags` 按剧本与当前连接的项目、段落记录确定标签，不确定再询问 |
| 提交视频 | `POST /sys/v1/ai/video-generation/task` 返回 `taskId` | `spark_submit` 仅在标签一致且用户确认消耗额度后提交一次 |
| 恢复任务 | 不写站点。读取本机回执，再按任务 ID 查一次进度接口 | `spark_resume` 用于上下文压缩或重启之后，只恢复同一账号和空间的任务，不会提交 |
| 查询进度 | 普通视频用 `GET /sys/v1/ai/video-generation/task/{id}`，画布用 `GET /sys/v1/ai/task/{id}` | 后台按任务 ID 查询，`spark_delivery` 向原连接回传结果 |
| 查找之前的片段 | 不发请求。合并本机回执和段落关联 | `spark_segments` 与播放器「其他片段」只列当前账号和空间的记录。按片段名播放时再查一次进度接口 |
| 按段落 ID 查视频 | 本机按账号、空间和段落 ID 找到任务，再调用对应的进度接口 | `spark_paragraph` 可独立查找普通视频与画布视频。每次播放重新核对站点返回的临时地址。 |
| 画布读写 | 对 `/sys/v1/canvases/{id}` 使用 `GET` 读取画布，使用 `PUT` 提交 `data` 与 `version` | 只操作已同步的画布，版本冲突时停止写入，提示重新读取 |

任务完成后，MCP 只把与原结果匹配的有效临时地址交给 SparkProgram 专属播放器，地址仅位于视图的 `_meta`。生成回执不附带文件链接或本地视频路径。`spark_submit` 仅接受 `deliveryMode: "online"`，其他值在提交前被拒绝。`display: "unavailable"` 表示客户端未声明支持内嵌播放，`state: "no_preview"` 表示未获取有效播放地址。两种情况都不会打开外部网页、自动下载或重新生成。

普通任务、段落、画布节点和作品库分别用 `spark_task`、`spark_paragraph`、`spark_canvas_node` 和 `spark_asset` 传 `preview: "online"` 重播。在原卡加载出错或等待首帧超过 12 秒时，播放器自动重试一次。可回调时通过 `spark_cut_play` 刷新同一任务的地址，重试不会提交新任务。

用户明确要求保存指定文件后，单独调用 `spark_download`、`spark_canvas_download` 或 `spark_asset_download`，必须传 `confirmDownload: true`。这是客户端对用户授权的声明。选片导出仍由用户在播放器确认并选择目录。

生成时只有 `spark_submit` 绑定状态卡。`spark_delivery` 不绑定界面。卡片与智能体共用后台任务。支持工具回调的卡片以 `watchState` 订阅状态变化，未完成时返回 `state`、`updatedAt` 和可选的 `paragraphId`。智能体等待时不传 `watchState`。回执为 `display: "original_card"` 时由原卡播放。未检测到原卡连接时，智能体收到 `replay_required`，可用同一回执调用一次 `spark_replay`。这只读取本机回执，无需重新提交。

**智能体视听回执**　原卡已连接时，`spark_delivery` 的智能体回执可附带 `review` 和仅面向助手的 MCP `image`、`audio` 内容块。原卡不等解码，卡片订阅不接收这些媒体。重播、批量回传或未赶上回执时，同轮按 `taskId` 调用 `spark_watch`。媒体返回只用 `content`，第一块为 JSON 文本。模型需要读取全部媒体块。

- `spark_watch({taskId})` 默认读取整段。只给 `paragraphId` 时选择最新任务，后续分页固定用已返回的 `id`。每页最多六张 8×8 连续帧图和对应的单声道 WAV。有 `review.nextPage` 时继续传 `page`。全片完整性以解码帧数与容器帧数一致为前提，缺帧或解码失败不会退化为静帧预览。
- `review` 给出 `duration`、`totalFrames`、从零开始的 `firstFrame`、`frameCount`、`start`、`end`、`hasAudio` 和可选的 `audioSeconds`。匀速帧用 `firstTime` 和 `frameInterval`，其余用 `timestamps`，单位均为秒。手动修改切点会更新 `shotStarts`，整段缓存无需重新解码。
- 只看静帧细节可传 `shot`、`start`、`end` 或 `frames`，不能与页码混用。仅在用户明确要求临时副本时使用 `local=true`。
- 本机完整解码支持有帧数信息的 MP4，输入上限 128 MiB、185 秒、12000 帧和 4096×2160 像素总量。文件过大、超时或不兼容时保留原播放结果，不能据此声称看过。单份缓存超过 48 MiB 时仅返回当前结果。缓存内容和清理规则见 README。

播放器在进度条两端显示当前时间和总时长，选中单镜时仍显示整段时间，并高亮该镜头的位置。模型名与分辨率并排显示在播放控件右侧，随版本切换更新。点分割图标后用上一帧、下一帧图标微调切点，画面停在所选位置。`spark_cut_list` 的 `board` 是最新分镜的槽位顺序，`takes` 里的 `slots` 是该版各镜头对应的槽位，`numbers` 是它们在当时分镜里的编号。对应关系单独存在本机 `board-*.json`，删除后各版恢复自己的编号，不影响任务和选片。修改意见输入框固定高度，输入文字和意见列表可独立滚动。

播放器专用的十个工具声明 `visibility: ["app"]`，均不绑定新视图。每个选片夹只收纳同一段落及其修订版。读取、编辑和导出都由服务端核对任务范围，清单版本号也按范围计算。

同段修改时，`supersedes` 填同段最近一次实际生成的 ID。只有提示词的中间稿不占版号。若旧记录的父 ID 没有生成记录，读取时仅在同账号、空间、会话或画布节点内，且完整 `segmentName` 一致、早晚两组记录唯一且时间不重叠时恢复关联。缺少片段名或有多个候选时保持分开。关联不会改写原始提交记录、切点或选片。

全屏按钮直接请求本机原生播放。宿主自行展开卡片时仍可调整布局。修改意见由用户点「提交到对话」触发 [MCP Apps 消息请求](https://apps.extensions.modelcontextprotocol.io/api/classes/app.App.html#sendmessage) `ui/message`，仅发送该版本的修改要求和已知片段标识。未确认送达时提供复制备用，不自动重试。

| 本机工具 | 作用 |
| --- | --- |
| `spark_cut_list` | 按账号和空间读取 `items`、`revision`、同段 `takes`、最近播放的 `recent` 和来源索引 `catalog`。指定任务时还返回 `timelineKey` 和已有的 `timeline`。按同一会话或画布节点内的同一段落和 `supersedes` 修订顺序计算 `version`。凭任务 ID 恢复已关联的段落 ID，不改动标记，也不将会话 ID 或提示词发给播放器。 |
| `spark_cut_play` | 核对原任务，向原卡提供所选版本的播放信息。普通会话旧任务缺少镜头数时，优先读取该任务已知的分镜信息，必要时按原会话和任务 ID 补查历史，不切换当前会话。 |
| `spark_cut_fullscreen` | 只接受经过核对的任务定位信息、播放参数和 `confirmFullscreen: true`。临时链接由服务端取得，通过私有管道交给 macOS AVPlayer 或 Windows MediaElement。 |
| `spark_cut_opinions` | 按当前任务、账号和空间保存 `opinions`。用 `spark_cut_list` 返回的 `opinionRevision` 检查冲突。每条包含 `shot`（整段用 `whole`）和 `text`。可选的 `reuse` 保存已采用镜头的选择，`version` 为 0 表示重新生成。不影响选片、备注或生成。 |
| `spark_cut_timeline` | 按 `key` 核对账号、空间及任务，单独保存 `timeline` 的任务 ID、时长、镜头起点、估算切点与手动校准标志，不改变选片版本。 |
| `spark_cut_name` | 按任务与 `key` 验证当前账号和空间后保存本段 `segmentName`。使用项目简称加集、场、段编号。播放器按生成版次和镜头号补齐名称。准备视频草稿时也可传此字段，只有提交成功后才在本机记录，不进入 SparkAI 请求。 |
| `spark_cut_edit` | 按 `revision` 保存顺序、起止秒、备注和 `keep`、`maybe` 两档，兼容旧记录里的 `drop`。整段使用 `shot: "whole"`，单镜用从 1 开始的序号。旧卡片可带 `baseItems` 合并无冲突的单项变更。 |
| `spark_cut_export` | 需本段 `taskId`、`confirmExport: true` 和匹配的 `revision`。`selection` 为 `keep`（默认，仅采用）、`usable`（采用和备选）或 `all`（含不用）。返回 `jobId`。目录只由本机选择框提供。按版本保存完整视频，按标记生成 CSV / JSON 索引，整段与单镜分别记录。 |
| `spark_cut_film` | 只改成片顺序，不改标记。`act.do` 为 `order`（按 `cells` 排序）、`split` 和 `join`（拆开、合回整段）、`omit`（移出）、`add` 和 `restore`（放回、换回旧版）或 `only`（只用这版）。返回新的 `film`。顺序存在本机 `film-*.json`。 |
| `spark_cut_shot` | 按 `taskId` 和 `shot` 返回这一版这一镜的参数、成片前后镜头和素材名称。缩略图由服务端读取后只放在 `_meta`，不返回地址和存储路径。`spark_shot` 供智能体读取同一镜的原提示词、素材和看片参数。 |
| `spark_cut_pick` | 传 `confirmPick: true` 后打开系统选文件窗口，返回用户选中的本机素材，不上传。 |
| `spark_cut_save` | 传任务和 `confirmSave: true` 后打开另存为窗口，只保存这一版的完整原视频，不生成索引。用 `spark_cut_status` 查进度。 |
| `spark_cut_status` | 按 `jobId` 读取进度。成功返回 `path`（目录）、`bytes`（原片总字节数）、`files`（原片数）与 `entries`（标记数）。取消选择返回 `cancelled: true`。 |

切换时，播放器并行读取该任务的本机切点和新视频，指定单镜时先定位到保存的起点。新画面就绪后只替换视频元素，保留选片夹和播放设置，失败时保留原片。选片和导出不会触发生成、画布写入或素材上传。播放栏下载图标和选片夹内的「导出」打开同一确认面板。搜索只过滤列表，导出按本段所有版本和所选档位计算，用户选择文件夹后开始保存。索引字段见 [README](../README.md)。

## 画布回传

画布任务读取 `ai/task/{id}`。状态先完成而播放地址未到时，继续查询最多 10 次，并从 `ai/video-generation/task/{id}` 按同一任务 ID 取播放地址。回传与写回节点分开进行，互不等待。写回遇到版本冲突时重新读取画布，只有节点仍关联该任务且提示词未变才写入。服务中途关闭后，用原 `deliveryId` 查询会继续这两件事。回执只保存提示词的哈希。

## Token 与费用

- 查询费用、修改提醒或在回传中附带金额前，先请求 `GET /sys/v1/module/user/list` 核验当前登录。未登录或会话过期时打开原生登录窗口。网络异常时不展示缓存费用。核验通过后，只有外部价表不可用时才允许暂估。
- 画布状态接口可能没有用量。通过 `GET /sys/v1/ai/video-generation/task/{taskId}` 逐次核对成功的视频任务。同节点多次生成按不同任务分别计费，同一任务出现在多个节点只计一次。
- 汇总时从 `GET /sys/v1/ai/video-asset/page` 查找本账号、当前空间的画布作品。按生成任务 ID、作品 ID 和画布节点核对，缺少参考视频信息时读取该作品的 `generationTask.materialsJson`。不以节点现有素材推断旧版本。网页作品库无法完整核对时返回 `canvasHistoryIncomplete`，不把部分金额称为全账号总额。

任务完成后读取 `usageCompletionTokens`，缺少时依次取 `usageJson`、`resultJson` 内的 `usage` 和总量 `usageTotalTokens`。火山引擎按 `usage.completion_tokens` 计费。状态先到而用量未到时，约 2.5 秒后再查一次。

- `spark_delivery` 完成时返回 `spend`：`tokens`、`cost`、`unitPrice`、`total` 和可直接附上的 `text`。跨过提醒金额时带 `reminded: true`，同一金额只提醒一次。播放器卡片的状态订阅不含此字段，也不会用掉提醒。统计失败不影响回传。
- `spark_spend` 按 `period`（`today`、`month`、`all`）汇总，补算没等到回传的任务，每次最多 40 个。`taskId` 只查一个任务，`remindEvery` 修改提醒金额，`0` 为关闭。
- 单价读取[火山引擎官方视频价表](https://docs.volcengine.com/docs/zh/ark/model-pricing.md)。网站的 2.6 Fast 对应官方的 2.6-flash。单价按每百万 token 计，金额等于单价乘以实际 token 数再除以 1,000,000。无需向用户询价。
- `withVideo` 表示本次任务使用的视频参考，`byInput` 返回分组。识别提交请求和 `materialsJson` 数组或其 `content`。只有图片、音频和文字时按不含视频计。材料缺失或类型不明时继续核实，不猜单价。
- `draftSourceTaskId` 和 `draft_task.id` 指向样片。核对来源 ID、会话或本人画布作品、成功状态与样片标志。样片和正片各计一次，按样片的原始输入类型选价，各取自己的用量。样片按 480p，正片按目标分辨率计价。
- 首次查询分批复核旧账本。只对复核后有依据的行计价，`waiting` 非空时继续查询。新记录保留任务 ID 以便去重。旧版超过 5000 条后丢失明细的归档只返回 `legacyUnverified` 数量，保留原始汇总，避免将汇总与重查出的记录重复相加。
- 价表读取失败时优先使用本机缓存，其次用随版本提供的官方刊例价暂估，不把临时估算锁定为历史费用。未识别出模型、分辨率或视频输入状态时，保留用量并列为待补算。后续查询会尝试补齐已有任务的信息。

## 导演 Skill 与 MCP 参数

`spark_check` 和 `spark_canvas_prepare` 接受可选的 `paragraphId` 和 `suggestedDuration`。这两个字段仅供 MCP 处理。服务端生成请求只包含解析后的 `duration` 和正常的提示词、素材、模型及归属参数。用户指定秒数优先，缺省时采用本段建议的有效整数秒。全能参考为默认模式，视频编辑时长由原片决定。

`spark_submit` 收到任务 ID 后，将本段关联保存到本机，返回 `paragraphId` 和 `paragraphLinked`。如本地保存失败，任务仍然有效，按原任务 ID 查询，禁止重复提交。提交结果未知时不建立关联。

`spark_paragraph` 优先返回 `match: "paragraphId"`。同段有多次生成时，`state: "multiple"` 的 `versions` 列出任务 ID、时间与来源，传入 `taskId` 选择版本或用 `latest: true` 选择最新一次。查无记录时返回 `state: "not_found"`。可选的 `ledgerPrompt` 仅用于在本地与原会话历史比对，结果标为 `match: "prompt"`，不会写回关联或上传账本。示例见 [使用说明](https://github.com/a1meon/sparkprogram-mcp#readme)。

## 标签识别和镜头播放

`spark_tags` 可传本地比对用的 `script`、本段 `paragraphId` 或原段 `supersedes`，也可按 `session` 或 `project` 找回当前连接的决定。匹配成功返回 `tag` 和 `source`，来源为 `script`、`paragraph` 或 `project`。未匹配时返回选项供智能体核对。标签树仍从站点读取，剧本片段不会附加到标签请求。生成前校验绑定，正式提交仍需传准备结果中的 `tag` 和 `confirmSpend: true`。

`shotCount` 和 `shotStarts` 是 MCP 从提示词镜头标题和时间码整理的播放参数。确认任务后可随本机段落记录保存，不发送到生成接口。播放器在取首帧的同时读取本机切点，时长误差小于 0.1 秒且已知镜头数一致时复用。手动校准优先于提示词时间码，时间码优先于自动检测。缺少可用切点时，播放器按需读取同一临时媒体地址，比较画面变化并逐个开放镜头，可能增加媒体流量。静音播放受限、解码停滞或跳过较大区间时，播放器改用同一静音视频流逐点取帧。主视频不跳转。识别期间可进入整段时间轴，点击刻度手动校准，取消后恢复识别。若无法读取画面，未完成的切分不会写入本机缓存。完整识别和手动校准结果按任务保存在本机 `timeline-*.json`，不写回 SparkAI。

## 清单来源与范围

下方的网页请求清单最初在 0.4.0 开发期间依据 [SparkAI](https://ai.sparkprogram.cn/) 公开下发的前端代码整理。范围包括登录、生成页、作品页、画布项目和编辑器，以及这些页面调用的素材、反馈和人像功能。共识别 66 个业务请求定义，另有 1 个画布离页保存请求。网页按账号权限和操作动态触发请求。清单包含 MCP 未开放的操作。

整理静态清单时未使用个人账号或提交生成任务。示例均为合成数据，字段来自调用方构造的参数及读取的结果。后续使用授权账号验证了模型查询、普通视频生成和临时播放地址，尚未逐一验证所有字段、账号权限及画布写入行为。网站更新后接口可能变化。

## 如何使用这份清单

| 证据 | 能确定什么 | 仍需验证什么 |
|---|---|---|
| 网页组装请求的代码 | 方法、路径、传入的字段和部分条件分支 | 后端是否接受省略字段、限制值或其他类型 |
| 网页读取响应的代码 | 页面用到的字段、通用成功结构、部分错误处理 | 全部字段、空值、错误码及不同权限下的差异 |
| 离线模拟 | MCP 能否按这些结构收发、识别冲突并阻止重复提交 | 真实登录、上传、生成、下载与画布写回是否成功 |

使用直连功能不需要知道响应里的每个字段。例如查画布提示词只需定位正确的画布和节点，读取 `data.nodes[].data.prompt`。改写节点还需保留完整画布，按 `version` 保存，再回读核对。若缺少决定成败的字段，例如提交响应未提供可识别的 `taskId`，MCP 返回结果未知并禁止自动重试。

表中 GET 的字段位于路径或查询字符串，POST 和 PUT 通常提交 JSON。写着“刷新列表”或“未见依赖业务返回值”的条目仅能确认网页后续行为，不能据此断言响应为空。文中 ID 示例统一用字符串表示，长整数按原值保存。

## 传输与登录

业务请求发送至 `https://apis.sparkprogram.cn`。下表的路径相对于该域名。网页请求头包含 `p: 5`。登录后通常在 `t` 中发送当前会话令牌，存在工作空间时使用 `X-Space-Id`。登录请求不附带已有令牌。不要把密码、任何令牌、临时存储凭据或签名地址发给智能体或提交到仓库。

登录使用 `POST /sys/v1/user/login`，注意字段拼写为 `passWord`。请求示意如下。

```json
{"userName":"示例账号","passWord":"<只在本机输入>"}
```

网页从成功响应读取以下字段。这里用字符串保留长 ID，空值与可选字段可能因账号不同而变化。

```json
{
  "status": 200,
  "result": {
    "uid": "10001", "name": "示例用户", "spaceId": "20001",
    "phone": null, "header": null, "hasMenuPermission": false,
    "concurrencyLimit": 1, "token": "<省略>", "refreshToken": "<省略>"
  }
}
```

网页的通用客户端识别两种成功结构，即 `{"status":200,"result":...}` 和 `{"code":200,"data":...}`。下表除特别说明外只列出内部数据。错误信息可能位于 `message`、`msg` 或 `error`。HTTP 401、403、业务错误、解析失败和超时均须停止。写操作结果不明确时先核对原记录。登录后读取模块权限。未见可确认的自动续期流程，令牌失效请重新登录。

## 账号、权限、存储、模型

| # | 方法与路径 | 请求字段 | 前端读取的返回字段 |
|---|---|---|---|
| 01 | POST `/sys/v1/user/login` | userName, passWord | 见上方示例 |
| 02 | GET `/sys/v1/module/user/list` | 默认空查询 | 数组，元素含 moduleCode |
| 03 | GET `/sys/v1/oss/sts` | 网页按原始响应处理 | AccessKeyId, AccessKeySecret, SecurityToken, Expiration, Bucket, Region, PublicBaseUrl。仅交给 OSS SDK |
| 04 | GET `/sys/v1/space/config/seedance-model-list` | 当前空间 | 数组，含 endpointId, modelType, modelTypeLabel, modelName |

## 项目标签和会话

| # | 方法与路径 | 请求字段 | 前端读取的返回字段 |
|---|---|---|---|
| 05 | GET `/sys/v1/ai/conversation-tag/enabled-list` | 无 | 树形数组，含 id, name, enabled, children |
| 06 | GET `/sys/v1/ai/conversation/page` | 页面默认不传分页 | 会话数组，含 id, title, tags, isPinned |
| 07 | GET `/sys/v1/ai/conversation/{id}` | cursor, limit，按需带筛选条件 | id, generationTaskPage，分页字段见下方 |
| 08 | POST `/sys/v1/ai/conversation` | title, tagIds, isPinned | 字符串 ID 或可解析出 id 的对象 |
| 09 | PUT `/sys/v1/ai/conversation/{id}` | id, title, tagIds, isPinned | 页面重新拉取列表与详情 |
| 10 | DELETE `/sys/v1/ai/conversation/{id}` | 路径 ID | 未见依赖业务返回值 |
| 11 | POST `/sys/v1/ai/conversation/pin` | conversationId | 刷新会话列表 |
| 12 | POST `/sys/v1/ai/conversation/unpin` | conversationId | 刷新会话列表 |

确定二级项目时，`tagIds` 传入二级 ID。同段修改沿用已确定的标签。以下为会话详情内部数据示例。

```json
{
  "id": "901",
  "generationTaskPage": {
    "current": 1, "pages": 1, "total": 1, "size": 20,
    "records": [{
      "taskId": "1234567890123456789", "status": "succeeded",
      "promptText": "参考@图片1的构图", "model": "<模型标识>",
      "materialsJson": "[]", "resultJson": "{\"duration\":6,\"resolution\":\"720p\"}",
      "videoOssObjectKey": "<省略>", "videoPlayUrl": "<省略>"
    }]
  }
}
```

## 视频、图片和任务进度

| # | 方法与路径 | 请求字段 | 前端读取的返回字段 |
|---|---|---|---|
| 13 | POST `/sys/v1/ai/video-generation/task` | model, content, generate_audio, resolution, ratio, duration, watermark，可含 draft、omni_reference_task_type 和归属字段 | taskId, arkTaskId, isDraft, draftSourceTaskId |
| 14 | POST `/sys/v1/ai/video-generation/extend` | model, content, resolution, duration, generateAudio, watermark，归属字段 | taskId 等 |
| 15 | GET `/sys/v1/ai/video-generation/task/{id}` | 任务 ID | taskId, status, model, videoAssetId, ossVideoObjectKey, videoPlayUrl, resultJson, errorCode, errorMessage |
| 16 | DELETE `/sys/v1/ai/video-generation/task/{id}` | 任务 ID | 页面按任务状态决定取消排队或删除记录 |
| 17 | GET `/sys/v1/ai/video-generation/tasks/awaiting` | 无 | 数组，含 taskId, conversationId, isQualityEnhanced |
| 18 | POST `/sys/v1/ai/video-enhance/task` | sourceTaskId, resolution，画布可带 projectId, canvasId, canvasNodeId, assetCategoryId | enhanceTaskId 或 taskId |
| 19 | GET `/sys/v1/ai/video-enhance/task/{id}` | 增强任务 ID | status, ossVideoObjectKey, videoPlayUrl, resolution 等 |
| 20 | POST `/sys/v1/ai/image-generation/task` | model, prompt, ratio, quality, count, content 及画布归属 | taskId |
| 21 | GET `/sys/v1/ai/image-generation/task/{id}` | 任务 ID | 存在请求封装，独立响应未核实 |
| 22 | GET `/sys/v1/ai/task/{id}` | 任务 ID | type, status, result, error。画布视频使用 result.url、coverUrl，图片使用 result.urls |

生成页传 `conversationId`。画布传 `projectId`、`canvasId` 和 `canvasNodeId`。以下是准备请求的示例，MCP 只有在单独确认额度后才发送。

```json
{
  "conversationId": "901", "model": "<endpointId>",
  "content": [
    {"type":"text","text":"参考@图片1的构图，海浪轻轻拍岸。"},
    {"type":"image_url","image_url":{"url":"<站内素材标识>"},"role":"reference_image"}
  ],
  "generate_audio": true, "resolution": "720p", "ratio": "16:9",
  "duration": 6, "watermark": false
}
```

视频和音频的条目分别使用 `video_url`、`audio_url`，角色分别为 `reference_video`、`reference_audio`。首尾帧使用 `first_frame` 和 `last_frame`。常见任务状态包括 queued、running、succeeded、failed、canceled、cancelled 和 expired。生成记录使用 videoOssObjectKey，单任务进度可能使用 ossVideoObjectKey，二者命名不同。

以下两段合成示例分别表示创建视频任务和查询已完成任务的最小返回结构。实际成功响应的外层格式取决于接口。

```json
{"status":200,"result":{"taskId":"1234567890123456789"}}
```

```json
{"status":200,"result":{"taskId":"1234567890123456789","status":"succeeded","ossVideoObjectKey":"<省略>"}}
```

外层的 `status` 表示本次请求的结果。只有内层任务状态和可用的成片地址都符合要求，才能开始下载。

## 作品与问题反馈

| # | 方法与路径 | 请求字段 | 前端读取的返回字段 |
|---|---|---|---|
| 23 | GET `/sys/v1/ai/video-asset/page` | cursor, limit, favoritedOnly | total, records 或数组，按组展开 items。作品含 id, title, duration, ossObjectKey, coverOssKey, favorited |
| 24 | GET `/sys/v1/ai/video-asset/{id}/detail` | 作品 ID | asset, generationTask |
| 25 | DELETE `/sys/v1/ai/video-asset/{id}` | 作品 ID | 页面移除对应作品 |
| 26 | POST `/sys/v1/ai/video-asset/{id}/favorite` | 空对象 | 页面更新收藏状态 |
| 27 | DELETE `/sys/v1/ai/video-asset/{id}/favorite` | 作品 ID | 页面取消收藏 |
| 28 | GET `/sys/v1/ai/seedance/task-badcase/types` | 无 | 问题类型数组 |
| 29 | POST `/sys/v1/ai/seedance/task-badcase/report` | badcaseType, taskId, remark, contactInfo 可选 | reportStatus, volcRejectedMessage |
| 30 | GET `/sys/v1/ai/seedance/task-badcase/{id}` | refresh | reported, badcaseType, remark 等 |

## 画布项目、分画布和节点

| # | 方法与路径 | 请求字段 | 前端读取的返回字段 |
|---|---|---|---|
| 31 | GET `/sys/v1/canvas/projects` | 默认空查询 | 数组，含 id, name, coverUrl, ipId, ipName, ipLevel, ipPid, ipParentName |
| 32 | GET `/sys/v1/canvas/projects/{id}` | 项目 ID | 项目详情 |
| 33 | POST `/sys/v1/canvas/projects` | name, coverUrl, ipId | 项目对象，含 id |
| 34 | PUT `/sys/v1/canvas/projects/{id}` | name 或 coverUrl | 页面刷新列表 |
| 35 | PUT `/sys/v1/canvas/projects/{id}/ip` | ipId | 页面重新核对绑定 |
| 36 | DELETE `/sys/v1/canvas/projects/{id}` | 项目 ID | 页面刷新列表 |
| 37 | GET `/sys/v1/canvas/projects/{id}/canvases` | 项目 ID | 分画布数组，含 id, name |
| 38 | POST `/sys/v1/canvas/projects/{id}/canvases` | name 可选 | 新分画布对象，含 id |
| 39 | GET `/sys/v1/canvases/{id}` | 分画布 ID | id, projectId, name, version, data.nodes, data.edges |
| 40 | PUT `/sys/v1/canvases/{id}` | version, data | 读取原响应。成功时 result.version、updateTime，冲突时 409、currentVersion |
| 41 | PUT `/sys/v1/canvases/{id}/meta` | name | 页面刷新分画布列表 |
| 42 | DELETE `/sys/v1/canvases/{id}` | 分画布 ID | 页面更新导航 |
| 43 | POST `/sys/v1/canvases/{id}/save-beacon` | 离页快照 body 含 version 和 data，认证值省略 | status, result.version 或 currentVersion |

画布节点嵌在分画布详情内。只查提示词不需要下载视频或读取本地导出文件。示例省略了其他节点和展示字段。

```json
{
  "id": "301", "projectId": "201", "name": "分镜", "version": 7,
  "data": {
    "nodes": [
      {"id":"n_a","type":"imageUploaded","position":{"x":0,"y":0},"data":{"kind":"image","name":"参考图","url":"<省略>"}},
      {"id":"n_b","type":"videoAI","position":{"x":500,"y":0},
       "data":{"kind":"video","name":"片段","prompt":"参考@图片1","status":"idle",
       "references":[{"sourceNodeId":"n_a","kind":"image","role":"reference_image","url":"<省略>"}]}}
    ],
    "edges":[{"id":"e_ab","source":"n_a","target":"n_b","type":"default"}]
  }
}
```

保存时提交画布数据和读取到的版本。MCP 收到版本冲突时停止，不覆盖其他人的更新。画布素材库使用以下独立请求。

| # | 方法与路径 | 请求字段 | 前端读取的返回字段 |
|---|---|---|---|
| 44 | GET `/sys/v1/canvas/asset-library/browse` | keyword 或 folderId，根目录支持 cursor, limit, searchCount | mode, total, pages, records |
| 45 | GET `/sys/v1/canvas/asset-library/folders` | keyword 可选 | 文件夹列表 |
| 46 | GET `/sys/v1/canvas/asset-library/folders/{id}/tree` | 文件夹 ID | 嵌套 children，文件含 type, name, kind, url |
| 47 | POST `/sys/v1/canvas/asset-library/folders` | name, parentId | 文件夹对象，含 id |
| 48 | PUT `/sys/v1/canvas/asset-library/folders/{id}` | name, coverUrl 可选 | 文件夹变更信息 |
| 49 | DELETE `/sys/v1/canvas/asset-library/folders/{id}` | 文件夹 ID | 刷新列表 |
| 50 | POST `/sys/v1/canvas/asset-library/files` | folderId, name, kind, url, size | 刷新列表 |
| 51 | POST `/sys/v1/canvas/asset-library/files/batch` | folderId, files | 按批次确认，完整字段未核实 |
| 52 | DELETE `/sys/v1/canvas/asset-library/files/{id}` | 文件 ID | 刷新列表 |
| 53 | POST `/sys/v1/canvas/asset-library/files/batch-delete` | fileIds | 批量结果未核实 |
| 54 | POST `/sys/v1/canvas/asset-library/files/batch-move` | fileIds, targetFolderId | 刷新目标目录 |
| 55 | PUT `/sys/v1/canvas/asset-library/files/{id}` | name | 刷新列表 |

## 人像与分组

| # | 方法与路径 | 请求字段 | 前端读取的返回字段 |
|---|---|---|---|
| 56 | GET `/sys/v1/simple-profile-group/list-with-profiles` | keyword 可选 | 分组数组，含 id, name, profiles |
| 57 | POST `/api/v1/portrait/upload` | groupId, name, url, assetType, remark 可选 | accepted, profileId, message |
| 58 | GET `/api/v1/portrait/{id}/poll` | 档案 ID | 处理进度和档案信息，完整字段未核实 |
| 59 | DELETE `/api/v1/portrait/{id}` | 档案 ID | 未见依赖业务返回值 |
| 60 | GET `/api/v1/virtual-portrait/tree` | 默认空查询 | groups 数组，含 profiles |
| 61 | POST `/api/v1/virtual-portrait/upload` | groupId, name, url, assetType | accepted, profileId, message |
| 62 | GET `/api/v1/virtual-portrait/{id}/poll` | 档案 ID | 处理进度和档案信息，完整字段未核实 |
| 63 | POST `/sys/v1/virtual-profile-group` | name, coverUrl, description 可选 | 页面更新分组 |
| 64 | PUT `/sys/v1/virtual-profile-group/{id}` | name, coverUrl, description 可选 | 页面更新分组 |
| 65 | DELETE `/sys/v1/virtual-profile-group/{id}` | 分组 ID | 未见依赖业务返回值 |
| 66 | PUT `/sys/v1/virtual-profile/{id}` | 档案编辑对象 | 完整字段未核实 |
| 67 | DELETE `/api/v1/virtual-profile/{id}` | 档案 ID | 未见依赖业务返回值 |

## 网页自身的网络请求与 MCP 覆盖范围

用户自行访问网站时，网页还会加载 HTML、JS、CSS、图标、字体和媒体。浏览器可能发出 OPTIONS、HEAD、分段 GET 和缓存校验请求。MCP 无需加载 SparkAI 网页。

MCP 上传素材时使用对象存储 SDK 直接 PUT，小文件一次上传，大文件可能有初始化、分片与合并请求。播放、封面和下载使用对象存储 GET 或媒体地址，返回媒体字节或响应头。这些地址随素材和授权动态变化，不能由静态代码列出每次访问的具体 URL。

清单涵盖页面可见的调用定义。MCP 注册 51 个工具，含 14 个播放器专用工具，未开放批量删除等额外操作。已接入直连的部分包括登录、模块及模型、项目标签、会话、普通视频与图片任务、作品读取、画布读写、素材上传、进度查询和下载。从 0.8.0 起 MCP 只走接口，部分特殊人像引用、网页上未同步的草稿及未识别的存储域名暂不支持，不会调用浏览器。

本次静态核对的入口包括 [主页面脚本](https://ai.sparkprogram.cn/static/js/main-CZCkUV8m.js)、[网关客户端](https://ai.sparkprogram.cn/static/js/alova-clients-BPZm-v6l.js)、[会话](https://ai.sparkprogram.cn/static/js/ai-conversation-D30ztePe.js)、[任务](https://ai.sparkprogram.cn/static/js/video-generation-awaiting-Ck7BMnX2.js)、[生成参数](https://ai.sparkprogram.cn/static/js/use-generate-page-footer-layout-mode-CDc62DW6.js)、[作品](https://ai.sparkprogram.cn/static/js/assets-BufCct7O.js)、[画布编辑器](https://ai.sparkprogram.cn/static/js/editor-CPlv8GG0.js)、[画布数据](https://ai.sparkprogram.cn/static/js/modules-D2omyeG8.js)、[项目](https://ai.sparkprogram.cn/static/js/card.create-DyJ91P6U.js)、[反馈](https://ai.sparkprogram.cn/static/js/badcase-result-modal-CTYCboVr.js)和[对象存储](https://ai.sparkprogram.cn/static/js/date-Bso8pEZy.js)。网站更新后文件名和字段可能变化。
