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
