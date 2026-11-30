# PLAN — MiniMax H3 导演工作台

> 交接文档。上下文丢失或换会话后以本文件为准，不要凭记忆重建。

## 目标

在 `D:\director` 造一套**完全独立**的 MiniMax H3 导演工作台：单端口（8787）、不与本机其它项目共用进程或数据、可直接上传 GitHub 分享。
五个栏目：项目管理 / 资产库（含角色造型室）/ 分镜编辑台 + 预览 / 3D 导演台 / 生产台。

## 已完成

### 后端（`server/`）
- `store.mjs` — 数据落盘 `data/projects/<id>/project.json`（原子写）；项目 / 章 / 镜头 / 资产 / 变体 / 产物路径与 URL 换算；`mediaAbsPath` 越界拒绝。
- `comfy.mjs` — ComfyUI 客户端：`status / submitPrompt / history / interrupt / uploadImage / downloadOutput`。默认 `http://127.0.0.1:8188`，可用 `COMFY_URL` 覆写。
- `workflows.mjs` — API 格式工作流识别：拒绝界面版（含 `nodes` 数组）、`detectMap()` 自动定位 prompt/width/height/length/steps/image/prefix、`applyParams()` 打参数、`listWorkflows()` 内置就地解析并给中文名。
- `jobs.mjs` — 内存单并发队列（上限 8），1.5s 轮询 ComfyUI history，30 分钟超时；产物落项目目录，分镜写 `shots/<sid>/preview.mp4|final.mp4`，造型室写 `assets/<aid>/<vid>.<ext>` 并追加变体。
- `index.mjs` — express 单端口全部路由：项目/章/镜头 CRUD、`import-script` 自动切分、资产与变体、工作流导入、`preview` / `produce` / 章级批量 / `concat`（ffmpeg）、3D 回存 `capture` + `scene`、`/api/jobs`、`/api/events`（SSE）、`/media/*`、`/3d` 静态、导出 zip、dev 走 Vite middlewareMode。

### 前端（`src/`）
- `App.tsx` — 五栏外壳、顶栏 ComfyUI 状态灯（8s 轮询）、SSE 任务事件、`selection {chapterId, shotId}` 在分镜台与 3D 台之间共享、导出 zip。
- `views/ProjectsView.tsx` — 项目卡片（只有标题 / 简介 / 画幅）、删除二次确认。
- `views/AssetsView.tsx` — 左分类 + 中变体网格（拖拽上传、设封面）+ 右 `AssetInspector`（一致性描述、造型室：工作流下拉 / 参考图 / `state_json` / 变体标签 / 生成）。
- `views/ShotsView.tsx` — 三栏：左 章/镜头树（+章、导入剧本、状态点）；中 `Stage`（改名、画幅、帧数、进度条、视频、无片时用 3D 截帧、一键预览 / 去 3D 台 / 去生产台）；右 `ShotInspector`（提示词 + `@` 提及弹层 + 展开预览 + 首帧参考 + 3D 回存卡片）。
- `views/Director3DView.tsx` — iframe 内嵌 `/3d/?instanceId=<pid>:<sid>&theme=dark`；同源直接读写子应用 localStorage 场号（key `storyai-3d-director-desk-demo:<pid>:<sid>`）；`buildCameraText()` 把机位推成中文镜头语言；captures-sent → 存截图 + 场号。
- `views/StudioView.tsx` — 工作流导入（拖 json）/ 设为预览或生产 / 章级批量生产 / 合成整集 / 生产队列。
- `styles.css` — 深色剪辑套件风（`--canvas #0b0c0f`、`--accent #d9a15c`），62px 左轨 + 46px 顶栏。

### 3D 子应用（`director3d/`）
- vendor 自 `storyai-3d-director-desk`（MIT，见 `director3d/LICENSE`），`base "/3d/"`，构建产出 `public/3d/`。
- 修正：`index.html` 标题；`modelLibraryCatalog.ts` 的 `UPDATED_MODEL_THUMBNAIL_OVERRIDES` 置空（原指向仓库外「模型库」）。

### 内置工作流（`workflows/`，真 API 格式）
`pi-h3-dwd-4step.json`（预览四步）、`pi-h3-dwd-2step.json`、`h3-sixview-16step.json`（造型室六视图）、`aicg3d-dmad-4step.json`。

## 验证记录

- `npx tsc --noEmit -p tsconfig.json` → exit 0。
- `curl /api/health` → `has3d:true`、`comfy` 指向 8188；ComfyUI 报 RTX 5060 Ti / 15.9GB。
- **4 步预览真实跑通**：768×1344 / 24fps / 5.17s / h264+aac，6,088,473B，`/media/...` 200。
- 资产上传（curl multipart）→ 资产 + 母版变体 + `/media` 可访问。
- 前端 headless `--dump-dom` 命中五个栏目名与 `pcard` → 渲染正常。
- 黑屏修复后 CDP 复测：五个栏目全部正常渲染（分镜台/3D 台/生产台都有实际数据）；`/3d/models/ue-mannequin-retopology.glb` 加载正常；favicon 404 已消。
- concat 用 3 个 2s 测试片真实跑通（`output/第2章 旧梦.mp4` 12,568B / 6.03s）；`/export` zip 200。

## 验证命令

```powershell
cd D:\director
npx tsc --noEmit -p tsconfig.json
node server/index.mjs                 # dev，单端口 8787
node server/index.mjs --prod          # 生产（先 npm run build）
npm run build                         # vite build + 3D 构建
curl.exe -s http://127.0.0.1:8787/api/health
```

**PowerShell 陷阱**：`Invoke-RestMethod -Body (@{...}|ConvertTo-Json)` 会把中文写成 `?`，必须用 `-InFile <utf8 文件>` 或 `curl.exe -F`；`Get-Content` 读中文必须加 `-Encoding UTF8`。

## 下一步（未做）

1. `aicg3d-dmad-4step` 的 width/height/length/image 未被 `detectMap` 识别（它靠序列节点参数）—— 要跑「成品档」需用户先在 ComfyUI 里「导出 (API)」，再在导入后在 `data/workflows/<key>.meta.json` 里手工补 `map`。
2. 造型室六视图链路只做了接口与 UI，未真跑一次生成。
3. UI 交互（分镜点选、`@` 提及、3D 台回存、拖拽上传）只做了静态渲染验证，未真人点击。

## 纪律

- 单端口 8787，不新增其他监听端口。
- 不动 `D:\duanju`、`D:\eye` 等其它项目；本仓库只依赖 ComfyUI 的 8188 HTTP 接口。
- `data/` 不入库（用户数据），`dist/`、`public/3d/` 为构建产物也不入库。

## 剪辑时间线（FreeVideo 引擎，已完成）

- 前端 `src/views/TimelineView.tsx`（栏名「剪辑时间线」，`Tab = "timeline"`，不依赖当前项目）。
- 后端通道：`/api/fv/*`（`server/freevideo.mjs` 代理 `/freevideo/agent/v1` 与 `/freevideo/<page>`）、`POST /api/fv/import`（multer 落临时文件 + 流式转传，2GiB 上限）。
- 依赖补丁：引擎的编辑规则引擎要 Python 包 `quickjs`；ComfyUI 的 venv 是 3.13，官方 `quickjs` 无 cp313 轮子，改装 **`quickjs-ng`**（abi3，提供同名 `quickjs` 模块）：`D:\ComfyUI\venv\Scripts\python.exe -m pip install quickjs-ng`。不装则所有编辑操作报 `not_ready`。
- 实测链路（项目 `e-79821ecf12884d18bd5259e382dfcd7e`）：导入 mp4 → `imports` ready（73 帧 / 768×1344）→ `insert` → `note` → `split` → `duplicate` → `remove` → `trim` → `export` 得 `result.video.url`，取回 474,920 字节有效 mp4。
- 验证命令：`curl.exe -s http://127.0.0.1:8787/api/fv/agent/projects`，页面刷新后左栏点「剪辑时间线」。

## 剪辑台视觉重做 + 全局 AI 副驾（2026-11-30 完成）

- 剪辑台按 FreeVideo 剪辑台的观感重写：舞台（预览画面唯一重阴影）+ 40px 播放条（tabular 时间码）+ 工具栏 + 24px 标尺（小刻度 5s/主刻度 15s，挤了整倍翻倍）+ 头列 104px + 画面行 64 / 声音行 40 / 行距 6；片段块内阴影描边、缩略图 `repeat-x` 横向平铺、块号深底 chip、底部 22px 备注条、2px outline 内选中、1.5px 播放头 + 13×16 把手；hover/press 用 80ms brightness。
- 全局右侧 AI 副驾：`server/copilot.mjs`（DeepSeek 兼容接口 + 5 个工具：timeline_list / timeline_read / timeline_edit / timeline_export / image_generate，最多 8 轮工具循环）、`POST /api/copilot/chat`（NDJSON 流：tool / tool_done / progress / text / error / done）、`src/views/CopilotDock.tsx`（380px 右侧栏，工具 chip、进度、"AI 副驾"开关存 localStorage）。
- 实测：`列一下引擎里有哪些时间线` → 列出 2 条；`把 c3 备注改成「副驾改的」再导出` → 备注改成功且导出返回 library 地址。
- 验证命令：`curl.exe -s -N -H "content-type: application/json" -X POST http://127.0.0.1:8787/api/copilot/chat --data-binary "@payload.json"`（payload 里放 `{"messages":[{"role":"user","content":"..."}]}`）。

## 连上 FreeVideo（按 /freevideo/agent 页面的说明，2026-11-30）

- 机制（读 `freevideo_engine/agent/routes.py`）：令牌=`D:\ComfyUI\FreeVideo-engine\agent\token`，`Authorization: Bearer`；任何带令牌的调用都会把 `connection.connected` 置真（超过 600s 不调用算掉线）；`X-FreeVideo-Client` 头就是页面显示的名字；`POST /connect/hello {client,via}` 正式报名；`GET /inbox?wait=50` 长轮询拿用户在 Autopilot 里说的话（返回 `session`/`inbox[]`/`again`/`before`）；`POST /sessions/{id}/events {type:"message",text}` 把话发回去；页面读 `GET /freevideo/agent/chat` 里的 `agent.listening` 判断"正在听"。
- 落地：`server/fvlink.mjs`（hello → inbox(25) 循环 → 交 handler → post 回复）、`POST /api/fvlink/start|stop`、`GET /api/fvlink/status`；handler 复用 `copilot.runCopilot`（按 FreeVideo 会话保留最近 16 条历史），回复只取第一句。
- 前端：副驾标题栏多一个「连 FreeVideo」按钮，连上后显示「FreeVideo 听着」。
- 实测：`POST /api/fvlink/start` → `{"on":true,...,"session":"s741d9a255549"}`；`/api/fv/agent/connect/status` → `{"client":"H3 Director Desk","connected":true,"editing":true}`；`/api/fv/page/agent/chat` 的 `agent` = `{"connected":true,"name":"H3 Director Desk","listening":true}`；向会话发一句话后 `events` 里出现 `seq 37 by agent`。

- 2026-11-30 晚按本人要求移除连接桥（`server/fvlink.mjs`、`/api/fvlink/*`、副驾里的按钮）：副驾只留在工作台，仍然只管自己的 `/api/copilot/chat`，不监听、不依赖 FreeVideo 的对话。上面那段仅作机制记录。

- 2026-11-30 晚再修两处状态口径：`freevideo.mjs` 去掉自动 `/connect/hello` 报名（引擎把任何带令牌调用都记成"有 agent 连上"，不该再自报名字）；`/api/fv/status` 加 10 分钟缓存，闲着不反复触引擎；`ImageView` 的引擎标签改成「已连接 / 待连接」。注意 `X-FreeVideo-Client` 只能放 ASCII，中文会报 ByteString 错。

## 工作台自己的 MCP（2026-11-30 晚）
- `server/mcp.mjs`：stdio JSON-RPC（协议 2025-06-18），把副驾的工具原样暴露给外部智能体，共 6 个：`timeline_list`、`timeline_read`、`timeline_edit`、`timeline_export`、`image_generate`、`engine_status`。工具实现全部复用 `server/copilot.mjs` 的 `runTool()`，没有第二份逻辑。
- 注册命令：`claude mcp add h3desk -- "C:\Program Files\nodejs\node.exe" D:\director\server\mcp.mjs`；通用配置见文件头注释。不需要工作台网页开着，只要 FreeVideo 引擎在 8188。
- 实测：initialize → `serverInfo h3-director-desk 0.1.1`；tools/list → 6 个；tools/call `engine_status` → 「RTX 5060 Ti / 15.9G / 960×544…1920×1088」；tools/call `timeline_list` → 返回引擎里两条真实时间线。
- 细节：stdout 只走 JSON-RPC（日志走 stderr）；stdin 关闭时等未回完的调用跑完再退出，否则最后一个工具结果会被截断。

---

## 纯自建（2026-11-30 21:00 起，按 m01222「我要做纯自己的」）

目标：工作台的出图、剪辑、导出、AI 副驾、MCP 全部自己实现，不经过 FreeVideo 的 /freevideo/agent/v1，只使用本机模型与本机工具链。

- 原生出图 server/gen.mjs + workflows/h3desk-t2i-qwen.json：直提 ComfyUI 原生工作流（UNETLoader qwen_image_2.1_int8_convrot / CLIPLoader qwen3vl_8b_int8_convrot / VAELoader qwen_image_2.1_vae_bf16 / TextEncodeQwenImage21 / KSampler 25 步 cfg1 euler），落 data/out/，路由 POST /api/gen/image、GET /api/gen/file/:file。实测 30.2 秒出 1344×768。
- 自己的时间线 server/edits.mjs：data/edits/<id>.json，帧率固定 24，tracks 为 1/1；操作 insert/note/remove/trim/split/duplicate/move/remove_gaps，一次一批、revision 冲突回 409；导出用本机 ffmpeg（每段 ps=24,scale,pad,setsar 后 concat，libx264 crf20 + faststart）。实测：2 段图片时间线导出 84 帧 / 3.5 秒 / 1344×768，ffprobe 复核一致。
- server/copilot.mjs 重写为纯自建：6 个工具实现换成 comfy.status()、edits.*、gen.image；实测「列时间线 + 读片段」两条工具调用与中文总结都正常。
- server/mcp.mjs 头部说明改为「全部是工作台自己的能力」，工具实现同源。实测 	imeline_list 返回 ed_mx3ar2ez74f428 ｜ 自建自测 ｜ 3.50s ｜ 2 个片段。
- 已知缺口：导出只做画面轨（a1 声音轨未参与）；前端两栏仍指向 /api/fv/*，正在迁往 /api/gen/* 与 /api/edits/*。
## 工作流栏目（2026-11-30 21:40 起）

按用户要求：ComfyUI 整合进工作台，像 FreeVideo 那样放在「工作流」栏目里；FreeVideo 彻底不再出现。

- server/flows.mjs（新）：列 workflows/*.json（API 格式，也接受 {prompt:{...}} 提交体形状），按类类型抽取可改参数（UNETLoader/CLIPLoader/VAELoader/KSampler/EmptyLatentImage/TextEncodeQwenImage21/SaveImage 等有中文标签；自定义节点 AICG3D_*、SparkTTSRun 等按字段名兜底挑出 prompt/text/width/seed 一类），提交后轮询 history，把**所有**产物按 data/out/wf_*.png|mp4 收下来。
- 参数写法三种都认："4.prompt"（精确）、"prompt"（字段名）、"提示词"（中文标签）；没认出来的键会出现在返回的 un.unused 里，不再静默忽略。
- 路由：GET /api/flows、GET /api/flows/one?file=、POST /api/flows/run {file, values}。
- 前端 src/views/WorkflowsView.tsx（新）：三栏——工作流列表 / 参数表单（按节点分组，种子带随机）/ 产物预览（图片、视频、音频）；顶部 tab「工作流」（IconWand），STANDALONE 里加了 lows，不依赖项目。
- 副驾新增两个工具：workflow_list、workflow_run，现在能直接跑任意工作流（实测「用 h3desk-t2i-qwen.json 出张 1024 的图：橘猫」→ 1024×1024 正确出图）。
- 实测：GET /api/flows 列出 10 个工作流且都有参数（charcard-qwen-api 15 个、icg3d-dmad-4step 71 个、spark-tts 4 个…）；POST /api/flows/run 用自定义提示词 + 1024×1024 + 新种子跑通，产物落 data/out/wf_*.png。

## FreeVideo 彻底摘除（同日）

- 删掉 server/freevideo.mjs 整份文件，server/index.mjs 里的 /api/fv/status、/api/fv/media、/api/fv/import、pp.all("/api/fv/*") 通用转发与对应 import 全部移除；src/api.ts 的 v、vMedia、src/types.ts 的 Fv* 接口与 src/views/ImageView.tsx 的 vMedia 兜底一并清掉。
- 复核：全仓 server/*.mjs 与 src/** 已搜不到 reevideo//api/fv/FreeVideo；/api/fv/status 现在返回 404；/api/flows、/api/edits、/api/gen/status、/api/copilot/chat 均 200。
- 构建：	sc --noEmit exit 0；
pm run build → dist/assets/index-CAxJIFTB.js 282.80 kB / index-Bk0UyQa5.css 39.13 kB。
## 引擎托管（2026-11-30 22:00）

按用户要求「像 FreeVideo 一样把 ComfyUI 的壳套进工作台，启动工作台顺便启动 ComfyUI」，选了「只托管进程」方案。

- server/engine.mjs（新）：ensure() 先探 8188，已在跑就直接用（owner="external"）；没在跑就 spawn 本机 D:\ComfyUI\venv\Scripts\python.exe D:\ComfyUI\main.py --listen 127.0.0.1 --port 8188，日志进 data/logs/comfyui.log，最多等 180 秒就绪；stop() 只杀自己起的实例；shutdown() 挂在 SIGINT/SIGTERM/exit 上，关工作台时顺手关引擎。
- 路由：GET /api/engine、POST /api/engine/start、POST /api/engine/stop；启动参数 --no-engine 或 DIRECTOR_NO_ENGINE=1 可关掉托管。可用 COMFY_DIR / COMFY_PYTHON / COMFY_PORT 覆盖路径与端口。
- 启动流程：pp.listen 回调里调 engine.ensure()，控制台打印「引擎就绪（本次拉起 / 本来就在跑）」。
- 前端：顶栏加了 engine-pill 状态点（引擎 · 自起 / 引擎 · 外部 / 引擎 · 启动中 / 引擎 · 离线），点一下启动或停止，5 秒轮询一次。
- 踩到的坑：spawn 的 stdio 只接受真实 fd，s.createWriteStream() 此时 d 还是 null，会报 The argument 'stdio' is invalid；改成 s.openSync(LOG,"a") 拿 fd、spawn 后 closeSync 就好。
- 实测：杀掉 8188 再启工作台 → {"ok":true,"managed":true,"owner":"self","pid":22296,...gpu 5060 Ti}，日志里能看到 ComfyUI 正常起；POST /api/engine/stop 后 8188 变 000；再 start → 新 pid 31256、/api/gen/status 200。
- 已知边界：工作台进程被强杀（SIGKILL）时托管不到，会留下 python 孤儿；下次启动会把它认成「外部实例」。
## 接入任意 agent（2026-11-30 22:10）

按用户要求「FreeVideo 可以自主链接任何 agent，工作台也要」，选了「本机 MCP + 接入说明」。

- 能力的单一来源：新建 server/tools.mjs，把 9 个工具（engine_status / image_generate / workflow_list / workflow_run / timeline_list / timeline_read / timeline_create / timeline_edit / timeline_export）的 schema 与实现都放这里；server/copilot.mjs 只留 SYSTEM + DeepSeek 调用 + 工具循环，改成 import { TOOLS, runTool } from "./tools.mjs"；server/mcp.mjs 也从 	ools.mjs 取，两边能力永不漂移（之前 MCP 少了 workflow_* 三个）。
- server/mcp.mjs：initialize 里补 instructions（五条纪律：先读再改、不编 id、revision 冲突自动、一次一件事、失败先 engine_status）。
- 新 server/agentdoc.mjs：meta() 返回 {name,version,transport,command,args,cwd,workbench,doc,tools[]}；connect() 生成中文接入说明（Claude Code / Codex / 通用 MCP JSON 三种接法 + HTTP 版 /api/copilot/chat 用法 + 工具清单 + 干活纪律）。路径与 node 可执行文件都是运行时真实值。
- 路由：GET /api/agent（meta）、GET /api/agent/connect（text/plain，约 2.9KB）。
- 前端：顶栏「接入」按钮 → AgentDialog 弹窗，展示说明书 + 「复制说明」；新增 src/api.ts 的 gent = { info, doc } 与 	ypes.ts 的 AgentInfo；样式 .agent-doc。
- 实测：/api/agent 返回 9 个工具；/api/agent/connect 200 / 2901 字节；用 spawn 起的 MCP 客户端握手成功（serverInfo h3-director-desk 0.1.1、instructions 有值、tools/list 9 个），	ools/call timeline_create → 「建好了：ed_mx3cicka5d8c4b」；副驾改完仍正常（问时间线答「agent 接入自测、自建自测」）。
- 构建：tsc exit 0；dist/assets/index-0OUcjyha.js 291.23 kB / index-HPUWcdjT.css 41.80 kB。
## 引擎启停 bug 修复（2026-11-30 22:17）

用户反馈：「引擎自启点击后 comfyui 关闭了，点击无法启动了」。

- 诊断：后端 stop→start 连续调用是通的（日志里能看到每次「工作台拉起引擎」头），但那次故障期间 data/logs/comfyui.log 里**没有任何新的拉起记录**，说明「启动」请求根本没到后端 → 前端问题。原按钮 disabled={engineBusy} 在 stop 请求进行中（最长几秒）会把后续点击全部吞掉，且没有任何提示，点了就像坏了。
- 前端修（src/App.tsx）：
  - 按钮不再 disabled；忙时再点给 toast「上一次操作还在跑，稍等一下」；
  - 点下立刻 toast：「正在拉起引擎，ComfyUI 大概要 10~30 秒」/「正在关掉工作台起的引擎…」；
  - 启动请求加 200 秒 Promise.race 上限，超时不至于永久转圈，并回读一次状态；
  - 空闲时轮询 5 秒，忙碌/启动中显示「引擎 · 处理中」「引擎启动中」。
- 后端修（server/engine.mjs）：
  - ensure() 改成最多起两次：第一次若进程秒退（ComfyUI 关得慢、端口未释放）隔 1.5 秒再试一次；waitReady 超时从 180 秒收到 90 秒/次；
  - stop() 杀完进程后额外 waitDown(15000) 等 8188 彻底不应答，避免紧接着 start 撞端口；超时则记 lastError；
  - 进程退出若 code≠0 记进 lastError，不再被 etch failed 盖掉（status 里 error: lastError || info.error）。
- 可观测性（server/index.mjs）：/api/engine/start|stop 打日志「收到启动请求 / 启动结果 ok=… owner=… error=…」；本次调试期间服务端输出重定向到 data/logs/server.log。
- 实测：stop → 立刻 start → {"ok":true,"managed":true,"owner":"self","pid":26356}，log 里两行都到位；	sc --noEmit exit 0；dist/assets/index-DbLCNFE4.js 291.61 kB。
## 「运行中但没生产」修复（2026-11-30 22:35）

用户反馈：顶栏「运行中 · R01_主持人 · 造型室」跑很久，实际没产出。

- 证据：data/logs/comfyui.log 里 14:09:29Z 又出现一次「工作台拉起引擎」，之后**没有任何 got prompt**；data/jobs 里 projects 无运行态标记，/api/jobs 已空。说明 ComfyUI 在一次任务跑到一半时被重启（当天为修引擎启停按钮反复 stop/start），这条 prompt 在引擎侧消失，而旧代码的轮询只会「history 查不到就 continue」，一直挂到 30 分钟超时判错 → 界面永远「运行中」。
- 修 1（server/comfy.mjs）：新增 queueIds()，从 /queue 的 queue_running/queue_pending 取 item[1] 作为 prompt_id 集合（实测解析正确）。
- 修 2（server/jobs.mjs 轮询循环，L253 起）：history 查不到时再看一眼队列，若队列里也没有这条 prompt，累计 40 次（约 60 秒）就抛「这条任务在 ComfyUI 那边已经不见了（引擎大概重启过，或者队列被清空），请重新提交」；队列里还在则计数清零。
- 修 3（src/App.tsx SSE 副作用）：抽出 efresh()，额外监听 EventSource 的 open 事件——断线重连（服务端重启）时重新对一次 /api/jobs，把本地残留的幽灵「运行中」清掉。
- 验证：	sc --noEmit exit 0；
ode --check 两个后端文件通过；build dist/assets/index-Dd2yW5eC.js 292.72 kB；重启后 /api/jobs 干净，queueIds() 实测与真实 prompt 对得上（512×512/4 步 4.6 秒跑完）。
- 备注：D:\ComfyUI\custom_nodes\FreeVideo 仍在 ComfyUI 里加载（启动日志会打印 [FreeVideo] Compiling GPU kernels…），工作台自身已无任何 FreeVideo 依赖；是否从 ComfyUI 里停用它待用户决定。
## 副驾 @ 引用改造（2026-11-30 23:05）

用户需求：「AI副驾新增一个功能，可以通过@调用左边屏幕里面的素材，直接进行内容修改，可被艾特的内容包括分镜词、素材、产出的视频」。
定案口径（用户逐条选定）：①先只改文字——分镜词、素材名/一致性描述；产出视频只读。②候选=当前项目全量，不分当前在哪一栏。③改动先出差异预览，点「应用」才落盘。

- 新增 `server/refs.mjs`：`resolveRefs(project, refs)`（kind = shot / asset / video / chapter，video 带 view=preview|final）、`refContext()` 生成「【用户 @ 到的内容】」上下文（带 shotId/assetId 与全文）、`allowedTargets()` 返回可写目标集合、`loadShot/loadAsset/writeShot/writeAsset`。
- `server/tools.mjs` 新增 `shot_prompt_edit`、`asset_text_edit`；`runTool(name, args, emit, ctx)`：有 emit（网页副驾）只 emit `{type:"proposal"}` 不写盘，无 emit（MCP）直接写盘；`ctx.allowed` 存在时只能改被 @ 的对象，否则抛「这个内容没被你 @ 到」。
- `server/copilot.mjs`：`runCopilot({messages, projectId, refs, emit})`，把 refContext 拼到末条 user 消息后，SYSTEM 增补「只改 @ 到的、prompt 写整段全文、视频只读、先给预览」。
- `server/index.mjs`：copilot 路由接收 `{projectId, refs}` 并白名单过滤（kind 限四类、id 必填、≤24 条、view 仅 preview|final）。
- 前端 `src/views/CopilotDock.tsx` 重写：输入框 @ 弹候选（分镜词→素材→产出视频，最多 12 条，↑↓ 选、Enter/Tab 插入、Esc 关），已选引用显示 chip 可 ×，发送带 refs；气泡里渲染改动预览卡（改后全文 + 展开看改前 + 应用/忽略），点应用走 `api.patchShot / api.patchAsset` 再回调 `onApplied` 让外层重拉项目；`src/App.tsx` 传入 `project` 与 `onApplied`；`src/styles.css` 追加 200 行 `.dock-picker / .dock-ref / .dock-proposal*` 等样式。
- 验证：`node --check` 四个后端文件通过；`tsc --noEmit` exit 0；`vite build` 通过（index-D1AP5kcU.js 298.16 kB / index-8bEwJ02z.css 45.50 kB）。
- 实测（服务重启到 8787 --prod 后，走真实 /api/copilot/chat）：
  - @ 一个素材 + 「把被@到的素材名改成测试改名A」→ 模型调 asset_text_edit → 只回 proposal（before 林澈 / after 测试改名A）→ 复查资产名仍为「林澈」，**确认未落盘**。
  - 未 @ 的镜头强改 → 被挡：「这个内容没被你 @ 到，先让用户 @ 它再改」。
  - 工具表里没有视频改写工具，产出视频确认为只读。