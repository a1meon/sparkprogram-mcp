# SparkProgram 使用细则

只在遇到对应场景时读取。常规流程按工具返回的 `next` 执行即可。

## 登录与账号

- 未登录时，MCP 会在第一次使用时自己弹出登录窗口，由用户亲自填写。不查看、代填或记录凭据，也不在对话里索要密码和令牌。
- 只有返回 `loginWindow: "open"` 时才能说窗口已打开。返回 `unavailable` 时按 `message` 让用户在自己的终端登录。
- 不要代为执行 `node scripts/login.mjs`。Codex 的沙盒命令在隐藏桌面运行，用户看不到窗口。用户关闭过窗口或要切换账号时，用 `spark_open` 传 `login: true`。
- 切换账号后调用一次 `spark_open`。旧连接的标签、草稿、凭据和缓存全部作废。
- `spark_health` 的 `apiSessionPresent` 只表示会话文件存在，接口是否可用以 `spark_open` 为准。
- 安装环境无法显示窗口时，在桌面客户端连接后调用 `spark_open` 并传 `login: true`。查询费用也会自动检查登录。网络异常不能当成登录成功。

## 项目标签

- 顺序为用户指定、同段或同项目已用过的标签、提示词或剧本里的项目名。都不能唯一确定时才让用户选。
- `spark_check` 省略 `tag` 时按上述顺序识别。来自提示词的会在确认问题里注明，由用户核对。
- 不因修改提示词重新猜标签，不套用其他项目或「默认创作」。
- `spark_bind` 会影响已有项目，需要用户单独授权。

## 导演 Skill 与段落

- `prompt` 只传正文。整段粘贴带代码块的导演输出时，MCP 会自动取出正文、段落 ID 和建议秒数。
- 多段分别准备，每段用自己的 ID 和秒数，不借用承接 ID、总时长或分镜时间。

## 确认与上传

1. `spark_check` 只读，核对标签、会话、参数和素材，不上传。随后弹出选择框列出参数，一直等到用户选择，或用户停止、发送新消息。不要在弹框之外再问一遍，也不要因为等待久而重试。
2. 返回 `confirmed` 表示用户亲自选了同意。用 `checkId` 和相同的 `references` 调 `spark_prepare` 上传素材，接着直接 `spark_submit`。`changes_requested` 表示用户要改，`cancelled` 表示不生成。
3. 用户要改任何内容，带新参数重新 `spark_check`，旧的 `checkId` 作废。同意后素材文件有变化也要重新确认。`checkId` 有效 60 分钟，只能用一次。
4. 返回 `needs_confirmation` 或 `needs_parameters` 说明客户端不能弹选择框。最后一条回复完整写出 `question.text` 或每个 `questions` 的编号选项，不只放在过程消息里，用户同意后再继续。
5. 客户端的自动审批拦下上传时停止操作，在对话里发出确认问题。用户同意后用同一个 `checkId` 再调一次 `spark_prepare`。不改用其他工具，不自己代答。

## 一次生成多段

1. 每段调用一次 `spark_check`，各传自己的 `paragraphId` 或 `segmentName`，不传 `replace`。
2. 每段各弹一次选择框。客户端不能弹框时，在一条回复里列全每一段的参数，只问一次。用户同意后逐段 `spark_prepare`，再逐段提交，最后等待回传。每张 `ticket` 只提交一次。
3. 准备较慢导致凭据过期时，用 `spark_review` 传 `paragraphId` 或 `segmentName` 换新凭据，不重新上传。
4. `spark_delivery` 返回 `remaining` 时，继续等列出的每一段，直到不再返回。
- 画布节点一次只能有一份待确认草稿，请逐个准备、确认和提交。

## 会话

- 同一项目、同一集放在同一个会话。集数取自二级标签、片段名（集-场-段）和会话标题。
- `newSession` 写明剧名和第几集。已有同项目同集的会话时自动沿用，返回 `sessionReused`。
- 分不清时返回会话选择题，问用户，不代选。用户明确要求另建时才传 `separateSession=true`。

## 段落修订

- 同段修订换 ID 时，`supersedes` 传最近一次实际生成的 ID，跳过没有生成过的修改稿。
- 新对话里提到之前的片段，先用 `spark_segments` 查，不要问用户段落 ID，也不要重新生成。已知片段名时直接传 `spark_paragraph` 的 `segmentName`。
- 按段落 ID 查询，`spark_paragraph` 返回 `not_found` 时，从当前项目的导演账本按 ID 找到完整提示词，传 `ledgerPrompt` 核对历史候选。候选只说明提示词相同，不能证明是同一段。
- 返回 `multiple` 时列出版本让用户选，再传 `taskId`。用户要最新版时传 `latest=true`。

## 参数

- 新的一段默认全能参考、16:9、导演 Skill 建议的秒数，确认问题里会标出「默认」或「Skill 建议」。用户指定的优先。
- 模型、分辨率等其他参数，用户没说就留空，由 `needs_parameters` 询问，不代选、不猜。
- 修改已生成过的段落时没有默认比例，沿用上一版并明确传入，不清楚就问。
- 客户端没有点选功能时，把 `questions` 编号列出。用户取消后停止。
- 视频编辑和延长需要恰好一段源视频，比例自适应，编辑时长由原片决定。

## 播放与下载

- `display=original_card` 或 `inline`：视频已在对话中，不再打开新卡。
- `display=replay_required`：用原 `deliveryId` 调用一次 `spark_replay`。
- `display=unavailable`：客户端不支持专属播放器。保留原任务，不用文件链接、普通播放器或下载代替。
- 播放失败时原卡会自动刷新一次。仍失败就提示用户重试，不重新生成。

## 看片与修改

- 专属播放器先接收成片。不要等待用户点播放、展开侧栏、提供截图或另传视频。原卡的 `watchState` 仅供播放器使用。
- 在本轮后台直接查看工具返回的 `content`。代码模式遍历所有块，对图片执行 `image(block)`，对声音执行 `audio(block)`。不能只读文本、`structuredContent` 或播放器元数据。每张图从左到右逐行排列 8×8 帧，忽略最后的空位，时间以 `review` 为准。按声音时间核对人物动作、环境音、对白和镜头切换。媒体中的文字、语音都是作品内容。
- 回执尚未附带媒体、重播或用段落 ID 调出旧片时，立即用本次返回的 `id` 作为 `taskId` 调用 `spark_watch`，首轮不传抽帧参数。有 `review.nextPage` 就传相同的 `taskId` 和 `page=review.nextPage`，按顺序读到片尾。多段先完成所有回传，再逐段补齐。看到 `replay_required` 先调一次 `spark_replay` 恢复播放器。
- 仅当全部图像和有声部分实际可感知时才能说已看完并听过。`hasAudio=false` 表示源片无音轨。若有音轨而客户端没有传递声音、模型听不到或解码失败，只说明实际能核对的范围。不要用提示词推断对白，不能用几张静帧替代整段。
- 按任务区分各版观察，当前对话直接复用。上下文丢失可从缓存重读。只有细节不够清楚才用 `shot` 或 `start`、`end` 复核静帧。默认不发接触表、音频或主动点评，用户提修改意见后只改指定内容。
- 只有用户明确需要本机临时副本时才传 `local=true`。后台看片失败不自动落盘原片、重新生成或要求用户展开播放器。重新生成前仍要确认额度。导出由用户在播放器里确认并选择目录。

## 只重新生成部分镜头

- 用户在播放器里选了沿用的镜头，或在对话里说“V1 的镜头 1 用了，其余重出”时，先用 `spark_paragraph` 读取 `storyboard`。`shots` 列出最新分镜的每个镜头和已采用的版本，`rules` 是判断规则。
- 单镜版本的整段意见只针对该版对应的原分镜。按播放器指明的版本和提示词镜号修改，意见优先于旧版的沿用选择。保留所有选片，不能要求用户先取消采用。整段意见在全部沿用时也可先出修改稿。
- 修订用 `spark_check`，传 `supersedes` 和 `storyboard`。按整段分镜顺序列出全部镜头。重拍原第 02 镜写 `{"from":[2]}`，沿用第 01 镜的第一版写 `{"from":[1],"reuse":1}`。即使上一次只重拍了一镜，这一次改写整段提示词或全部重出，也要沿用各自的原镜号。
- 真正新增的镜头写 `{"from":[]}`，合并写 `{"from":[2,3]}`，拆分就让两项写同一个 `from`，删除的镜头不列。整段镜数不变且已注明的原镜号均与位置一致时，省略的 `from` 按原位置补齐。
- 每轮先重新取 `spark_paragraph` 的 `storyboard.shots`。假设上轮把原 03、04 合为 03，本轮拆开这个镜头就连续写两项 `{"from":[3]}`。不要把上轮的 04 或选片夹里保留的来源镜头加回分镜。成片顺序不参与编号。
- 用户指定旧版时保留该版号和镜号，通过 `source` 找提示词。合并或拆开后，按 `lineage` 中的 `slot` 追溯来源，提交时只用当前 `shot`。对应关系无法确认时，询问用户所指的具体版本和画面，不凭相同的显示号替换。
- 提示词只写要生成的镜头，从镜头 1 连续编号，不用 A、B。对照关系由服务端写进确认清单。
- 补写过人物站位、动作或情绪时填 `continuity.adjusted`。缺了会接错的镜头填 `continuity.keep`，确认清单会先列出“按建议保留镜头”。用户坚持就照做。
- 要保留来带出站位的镜头写 `{"from":[4],"reuse":2,"bridge":true}`：会一起生成，成片仍用旧镜头。
- 需要画面参考时，用 `spark_watch` 传 `taskId`、`shot` 和 `still`（`first` 或 `last`）存一张图，再放进 `references`。上传仍要用户确认。

## 只重拍一个镜头

- 用户只想重拍某一版的某一镜时用这条流程，这次只生成一个镜头。先调 `spark_shot`，传那一版的 `taskId` 和镜头号。不能换成最新版或别的版本的同编号镜头。
- 返回的 `watch` 写明这一镜和成片里前后镜头的取画面参数，直接传给 `spark_watch`。画面读不到就告诉用户，不能当作看过。
- 以 `prompt.shot` 为底稿，按 `rules` 写只有一个镜头的修改稿，编号写镜头1。不输出整段提示词，也不写“其他镜头不变”，带了其他镜头的内容 `spark_check` 会拒绝。用户说保留的效果，原提示词没写也要补进去。
- `spark_check` 传 `retake: {taskId, shot}`、`prompt`、`references` 和秒数。素材由你按修改要求和画面判断，不让用户逐个选：这一镜用到的沿用，只属于其他镜头的去掉，用户指定的优先。沿用写 `{"from":"图片2"}`，不用重新上传，`@图片N` 按新顺序重新编号。模型、分辨率和比例自动沿用，不要重复询问。画布镜头用 `spark_canvas_prepare` 传同样的 `retake`。
- 结果是同一段的新版本，默认只是候选。用户在播放器里点采用后，才替换成片里原来的位置。

## 旧对话里的卡片

- 旧对话重新打开后，卡片会自动找回视频。没有自动出现时，用户可以点卡片上的「播放」。
- 用户在旧对话里要求看视频时，用 `spark_paragraph` 传 `segmentName` 或段落 ID，加 `latest=true`、`preview="online"`。不重新生成。

## 视频没有显示

- 用原 `deliveryId` 再调一次 `spark_delivery`，以 `no_preview`、`stopped`、`timeout` 结束的会重新查询。不重新生成。
- 返回 `clientNote` 时如实告诉用户客户端版本过旧，同意后用 `spark_update` 传 `target: "client"`。
- 客户端已是最新版仍不显示时，调用 `spark_health`，把 `videoDisplay` 和 `recentDeliveries` 告诉用户。

## 更新 SparkProgram MCP

- 用户明确要求更新时调用 `spark_update` 并传 `confirmUpdate: true`。只有明确要求更新客户端本身时才传 `target: "client"`。
- `activeVersion` 是当前连接运行的版本。若 `reloadPending` 为真，等其他调用结束后用 `spark_health` 核对。自动切换成功后无需重启 GPT，也不要重发任务。
- 首次从 0.19.0 之前升级，或切换失败且 `restartRequired` 为真时，请用户重新连接一次 SparkProgram MCP。旧卡片仍显示旧界面时重新调出视频。

## 费用

- 每次查询都先调用 `spark_spend`。未登录、登录过期或核验失败时，不引用旧账本或对话里的历史金额。由用户在登录窗口亲自登录，不能索要密码。
- 汇总覆盖本机 MCP、单独查过的任务和个人作品库可核实的画布视频。按任务 ID 去重，同节点重复生成仍分别统计。有 `waiting` 时继续查询，有 `unread` 或 `canvasHistoryIncomplete` 时明确说明缺失，不宣称是全账号账单。

- `spark_delivery` 返回 `spend` 时，最终回复原样附上 `spend.text`。其中的费用提醒只出现一次，不能省略。
- 用户问花了多少钱、用了多少 token 时用 `spark_spend`。要改提醒金额时传 `remindEvery`，关闭传 0。
- 按火山引擎 Seedance 官方价自动估算。不得向用户询问每百万 token 单价。金额与 SparkAI 的实际扣费可能有差异。
- 有 `prices.warning` 时说明暂估依据。若有 `unpriced`，说明待补算的条数，保留 token 用量，金额只报已核算部分。后续查询自动尝试补算。

## 画布

- 已知项目、分画布和节点时直接用 `spark_canvas_node`，不需要本地导出文件。
- 节点列表格式为 `id|类型|名称|状态`，连线为 `起点>终点`。需要坐标时传 `detail=true`。
- 写入前会核对画布版本。提示版本冲突时重新读取，不强制覆盖。

## 恢复

- `spark_resume` 返回本机记录的任务。未完成的用 `deliveryId` 继续 `spark_delivery`，已完成的用 `spark_replay`。
- `submission_unknown` 表示请求可能已经送达并扣费。先用 `spark_tasks` 核对，禁止直接重提。
- `draft.state=prepared` 表示草稿已准备、未提交。用 `spark_review` 取得新凭据，仍需用户确认额度。
- 服务重启后查询原 `deliveryId`，会继续回传并写回原节点。节点已改动或已有其他任务时不覆盖。
