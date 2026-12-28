# SparkProgram MCP

让智能体在 [SparkProgram](https://ai.sparkprogram.cn/) 中准备视频、绑定参考素材、查看作品和操作画布。通过本机 Chrome 与网页交互，支持 Codex、Claude Code、Claude Desktop 及其他支持本地 stdio 的 MCP 客户端。非官方项目。

## 一句话安装

把下面这一行复制给能在本机执行命令、修改 MCP 配置的智能体。

```text
请按 https://github.com/a1meon/sparkprogram-mcp 的 README 在我的 Mac 上安装 SparkProgram MCP，只注册到我当前使用的客户端，保留原有配置，验证 spark_health 和工具列表，不上传素材也不提交生成任务。
```

需要 macOS、Google Chrome、Git、Node.js 22.12 或更高版本、npm，以及有权访问该网站的账号。纯网页聊天机器人无法直接安装本机服务。若智能体无法确认目标客户端，请先告诉它你用的是哪一个。

## 安装步骤

### 1. 安装到固定目录并验证服务

在适合长期保留项目的目录中执行。已克隆过该仓库时，先核对现有文件和版本，避免覆盖本地修改。

```sh
git clone https://github.com/a1meon/sparkprogram-mcp.git
cd sparkprogram-mcp
npm ci --ignore-scripts
npm run verify
```

验证脚本通过标准输入输出连接本地服务，列出工具并调用 `spark_health`，不会打开浏览器、上传文件或生成视频。当前版本提供 27 个工具。

### 2. 仅注册到要使用的客户端

在仓库根目录选择下列一种方式。若已经存在名为 `sparkprogram` 的服务，先核对它的路径，未经确认不要覆盖。

**Codex**（已安装 Codex CLI）

```sh
codex mcp add sparkprogram -- "$(command -v node)" "$PWD/src/server.mjs"
codex mcp get sparkprogram
```

**Claude Code**（已安装 Claude Code CLI）

```sh
claude mcp add --scope user --transport stdio sparkprogram -- "$(command -v node)" "$PWD/src/server.mjs"
claude mcp get sparkprogram
```

**Claude Desktop**

```sh
node scripts/desktop.mjs "$(command -v node)"
```

该脚本只合并 `mcpServers.sparkprogram`，保留其他配置。如果同名服务指向另一个目录，脚本会停止。完全退出 Claude Desktop 后重开。

**其他本地 MCP 客户端**

按客户端支持的配置格式添加名为 `sparkprogram` 的 stdio 服务。用 `command -v node` 的结果替换 `command`，用当前仓库中 `src/server.mjs` 的绝对路径替换参数。不要用示例覆盖整份配置。

```json
{
  "mcpServers": {
    "sparkprogram": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/sparkprogram-mcp/src/server.mjs"]
    }
  }
}
```

### 3. 确认客户端接入

保留仓库目录和 `node_modules`。重启客户端或新开会话，让智能体列出 `sparkprogram` 的工具并调用 `spark_health`。如果安装脚本验证通过但客户端没有发现服务，检查当前客户端、注册范围和两个绝对路径。

## 第一次使用


先发下面这句话。第一次会打开独立 Chrome 窗口，请在其中自行完成登录，再让助手继续。

> 用 sparkprogram 打开生成页，列出我可以选的一级项目标签和当前可用模型。先不要创建会话、上传或生成。

登录后可以这样操作。

> 用 sparkprogram 查看最近 5 条生成任务，列出模型、时长和状态。只展开最后一条的提示词。

> 先列出画布项目让我选。打开我选择的项目，列出分画布、每个节点的名称、类型和连线。不要修改项目。

> 我要新建一个会话，标题叫“海边清晨”。先让我选项目标签，选好后再创建。随后准备横屏 4 秒视频，内容是清晨的海浪轻轻拍上沙滩。只准备，不提交。

**打标签是所有生成操作的前提。** 用户没有指定项目、名称含糊或存在多个候选时，先列出可选标签并直接问用户选哪个。不能根据历史、文件名、画布名或默认选项代选。新建会话、修改绑定、准备、复核、提交和画布写操作都要求传入 `tag.primary`。若有二级项目，请明确选择 `secondary`。只在用户明确要求仅选一级且网站允许时使用 `primaryOnly: true`。网站确实没有二级项目时只给一级即可。当前项目绑定与用户选择不符时会停止，改绑需用户单独授权。

## 准备与提交

1. 调用 `spark_open`，首次登录后再调用一次，确认返回 `ready: true`。
2. 用 `spark_tags` 列出一级项目。选定后传 `primary` 读取对应二级选项。用 `spark_binding` 核对当前会话，传入 `project` 则核对画布项目。可用 `spark_new_session` 创建会话。
3. 先用 `spark_plan` 离线检查素材，再用 `spark_prepare` 设置参数、上传并核验引用。上传会把文件发送至网站，可能保留素材记录。没有提供的模型参数沿用当前界面值，返回值可供核对。
4. 展示会话或画布、项目标签、模型、参数、提示词和素材清单。**用户明确同意本次消耗额度后**，只可由原客户端在 10 分钟内调用一次 `spark_submit`，传入原 `ticket`、相同 `tag` 与 `confirmSpend: true`。该参数是客户端的确认声明，服务无法独立判断谁发出了同意。
5. 若返回 `unknown`、站点弹窗、断线或超时，先检查网页和 `spark_tasks` 或 `spark_canvas_graph`，不可直接重试。生成页草稿仍存在且确认未提交时可用 `spark_review` 重新核对，无需再次上传。
6. `spark_task` 可按字符串 ID 查询进度和完整提示词。任务 ID 可能有 19 位，始终保留为字符串。用 `spark_download` 保存已完成的视频。

### 参数示例

以下仅演示格式。把标签、会话名与路径替换为实际输入。不同模型的能力、时长和分辨率以 `spark_controls` 和实际页面为准。

```json
{
  "session": "海边清晨",
  "tag": { "primary": "已确认的一级项目全名", "secondary": "已确认的二级项目全名" },
  "model": "Seedance2.0",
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

`references` 按给定顺序逐个上传。图片、音频、视频分别从 1 编号。支持 `@{别名}` 和 `@图片1`、`@音频1`、`@视频1`。上传前检查真实路径、媒体扩展名和文件头。当前保护上限为单次 36 个文件、每文件 1 GiB，网站或所选模型可能有更低限制。没有自动清除已有素材。上传中断后先看专用窗口，避免整批重复上传。已有文字仅在明确指定 `replace: true` 时覆盖。

## 画布操作

`spark_canvas_projects` 列出项目。用 `spark_canvas_open` 传入项目全名 `project`，可指定分画布名 `board`。后续调用请传回准确的项目和分画布名称，避免跨项目操作。

- 用 `spark_canvas_graph` 读取节点 ID、类型、位置、媒体状态和连线。用 `spark_canvas_node` 选中节点并查看参数。
- `spark_canvas_add_node` 通过菜单添加文本、图片或视频节点。`spark_canvas_connect` 连接两个可见端口。两者都会修改项目，画布可能自动保存。若网页等待手动选位或节点不在视野内，请先查看画布状态。
- `spark_canvas_prepare` 在已有图片或视频节点填写提示词。可设置视频模型、时长、比例及分辨率。图片的比例与张数使用当前网页值。画布目前复用已连接且可识别的素材，批量本地文件上传入口在生成页。提交仍需核对项目标签并调用 `spark_submit`。
- `spark_canvas_download` 从选中节点下载作品。当前版本面向已有画布项目，没有项目删除、批量重排或自动创建新画布项目的工具。

## 工具清单

| 操作 | 工具 |
| --- | --- |
| 环境检查、离线素材计划、打开专用窗口、可用参数 | `spark_health` · `spark_plan` · `spark_open` · `spark_controls` |
| 可选标签、当前绑定、修改绑定 | `spark_tags` · `spark_binding` · `spark_bind` |
| 新建、列出、切换会话 | `spark_new_session` · `spark_sessions` · `spark_switch_session` |
| 准备、复核、提交 | `spark_prepare` · `spark_review` · `spark_submit` |
| 查询历史、任务详情、视频下载 | `spark_tasks` · `spark_task` · `spark_download` |
| 作品列表、详情、下载 | `spark_assets` · `spark_asset` · `spark_asset_download` |
| 画布项目、打开、节点图、节点详情 | `spark_canvas_projects` · `spark_canvas_open` · `spark_canvas_graph` · `spark_canvas_node` |
| 画布新增节点、连接、准备、下载 | `spark_canvas_add_node` · `spark_canvas_connect` · `spark_canvas_prepare` · `spark_canvas_download` |

生成历史是虚拟滚动列表。当前会话和筛选条件影响可见范围，找不到任务时可调整 `scrolls`。作品页的 `assetKey` 由封面临时地址计算，刷新或链接过期后需重新列出。无法唯一确定时改用任务 ID。

## 本机文件与运行方式

- MCP 使用标准输入输出。三个客户端通过仅当前用户可访问的 Unix 套接字共享本机浏览器服务，操作按顺序处理。没有对外监听的 HTTP 或远程调试端口。关闭专用 Chrome 后，空闲服务约一分钟退出。
- Chrome 使用独立本机资料目录 `~/Library/Application Support/SparkProgram MCP/Chrome`。登录状态由 Chrome 保存，不读取普通 Chrome 的登录凭证。请勿将该目录发给他人。结束使用时可在专用窗口退出网站账号。
- 默认接收本项目 `inbox` 和用户桌面、文稿、下载、影片、图片、音乐目录下明确指定的媒体文件。下载保存在 `~/Downloads/SparkProgram`。若需限制上传目录，可在每个客户端一致设置 `SPARK_UPLOAD_ROOTS`，多个绝对路径以英文冒号分隔。可用 `SPARK_DOWNLOAD_DIR` 指定保存目录。修改后需关闭专用窗口并等待旧服务退出，再重启客户端。
- 服务端不会把素材签名地址作为工具返回值。历史提示词、会话名、项目标签和本机路径会按工具请求返回到所用 AI 客户端。请以任务需要为限查询。

## 开发、更新与卸载

在仓库根目录运行 `npm test` 执行离线回归测试，跨客户端测试需要能在临时目录创建 Unix 套接字。若同一台 Mac 上三个客户端都已注册，还可运行 `node scripts/check-clients.mjs` 按它们各自保存的启动命令验证服务。

更新前关闭专用 Chrome，等旧服务退出，确认工作目录没有未保存的修改。更新后重启客户端。

```sh
git pull --ff-only
npm ci --ignore-scripts
npm run verify
```

卸载时只移除目标客户端中的 `sparkprogram` 条目。Codex 使用 `codex mcp remove sparkprogram`，Claude Code 使用 `claude mcp remove sparkprogram -s user`，Claude Desktop 在 `claude_desktop_config.json` 中删除 `mcpServers.sparkprogram`。这不会清除专用 Chrome 的登录资料或已下载的作品。

## 验证范围

开发时已在 Chrome 检查生成页、两级项目标签、作品详情和画布控件，并验证了单张图片上传及真实的 `@图片1` 绑定。离线测试覆盖 MCP 握手、跨客户端连接、标签校验、草稿变更和重复提交保护。

计费提交、线上会话和画布写入、多文件上传、视频与音频引用、实际下载仍需在使用者的账号环境中验证。页面结构、账号权限和模型变化可能影响操作。先从只读查询开始，遇到不确定的提交结果时请回到网站核对。
