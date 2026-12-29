# SparkProgram 使用细则

只在遇到对应场景时读取。常规流程按工具返回的 `next` 执行即可。

## 登录与账号

- 未登录时，在安装目录运行 `node scripts/login.mjs` 打开独立窗口，由用户亲自填写。不查看、代填或记录凭据，也不在对话里索要密码和令牌。
- 切换账号后调用一次 `spark_open`。旧连接的标签、草稿、凭据和缓存全部作废。
- `spark_health` 的 `apiSessionPresent` 只表示会话文件存在，接口是否可用以 `spark_open` 为准。

## 项目标签

- 顺序为用户指定、同段或同项目已用过的标签、提示词或剧本里的项目名。都不能唯一确定时才让用户选。
- `spark_prepare` 省略 `tag` 时按上述顺序识别，返回 `tagSource: "script"` 表示来自提示词，展示给用户核对。
- 不因修改提示词重新猜标签，不套用其他项目或「默认创作」。
- `spark_bind` 会影响已有项目，需要用户单独授权。

## 导演 Skill 与段落

- `prompt` 只传正文。整段粘贴带代码块的导演输出时，MCP 会自动取出正文、段落 ID 和建议秒数。
- 多段分别准备，每段用自己的 ID 和秒数，不借用承接 ID、总时长或分镜时间。
- 同段修订换 ID 时，`supersedes` 传最近一次实际生成的 ID，跳过没有生成过的修改稿。
- `spark_paragraph` 返回 `not_found` 时，从当前项目的导演账本按 ID 找到完整提示词，传 `ledgerPrompt` 核对历史候选。候选只说明提示词相同，不能证明是同一段。
- 返回 `multiple` 时列出版本让用户选，再传 `taskId`。用户要最新版时传 `latest=true`。

## 参数

- 用户指定的时长优先于导演建议。未明确的参数留空，由 `needs_parameters` 询问，不代选。
- 客户端没有点选功能时，把 `questions` 编号列出。用户取消后停止。
- 视频编辑和延长需要恰好一段源视频，比例自适应，编辑时长由原片决定。

## 播放与下载

- `display=original_card` 或 `inline`：视频已在对话中，不再打开新卡。
- `display=replay_required`：用原 `deliveryId` 调用一次 `spark_replay`。
- `display=unavailable`：客户端不支持专属播放器。保留原任务，不用文件链接、普通播放器或下载代替。
- 播放失败时原卡会自动刷新一次。仍失败就提示用户重试，不重新生成。
- 不主动抽帧、转码或分析画面，等用户提出修改意见。
- 导出只能由用户在播放器里确认并选择目录。

## 画布

- 已知项目、分画布和节点时直接用 `spark_canvas_node`，不需要本地导出文件。
- 节点列表格式为 `id|类型|名称|状态`，连线为 `起点>终点`。需要坐标时传 `detail=true`。
- 写入前会核对画布版本。提示版本冲突时重新读取，不强制覆盖。

## 恢复

- `spark_resume` 返回本机记录的任务。未完成的用 `deliveryId` 继续 `spark_delivery`，已完成的用 `spark_replay`。
- `submission_unknown` 表示请求可能已经送达并扣费。先用 `spark_tasks` 核对，禁止直接重提。
- `draft.state=prepared` 表示草稿已准备、未提交。用 `spark_review` 取得新凭据，仍需用户确认额度。
- 服务重启后恢复的画布任务只读，不会再自动写回节点。
