# 更新记录

## v1.0.4 — 2026-12-01

新建项目当场就能挑工作流。

- 新建项目弹层里加了三个下拉：**预览 / 生产 / 超分**，默认分别对上 `h3-sequence-api`、`aicg3d-dmad-4step`、`relayvsr-upscale`，内置工作流排在前面、导入的标「（导入的）」。建完直接能预览/生产，不用先去生产台改槽。
- `POST /api/projects` 接收 `workflows`，`store.emptyProject` 支持 `workflows` 与 `resolution`，新项目默认带 `upscale: relayvsr-upscale` 与 `resolution: 360P`。
- 说明：内置工作流一直都在生产台列表里（不用导入），「导入工作流」只用于你在 ComfyUI 里另外存过的 json。

## v1.0.3 — 2026-12-01

生产槽被意外改写的问题，以及删掉 pi-H3 两条工作流。

- **修：设置预览/生产工作流时会互相覆盖**。生产台的「设为预览 / 设为生产 / 设为超分」原来是把界面上那份 `workflows` 整块发回去，界面快照一旧就会把另一个槽抹掉；服务端又是整块替换。现在前端只发改动的那一格，服务端按字段合并（`PATCH /api/projects/:id` 的 `workflows` 变成浅合并）。
- **删掉 `pi-h3-dwd-2step` / `pi-h3-dwd-4step`**（DWD 那套解码链出来的音轨有杂音），内置名表同步清掉；新项目的默认预览槽改成 `h3-sequence-api`，代码里所有 `pi-h3-dwd-4step` 兜底值一并替换。
- 已有项目里指向 pi-H3 的槽自动迁移：预览 → `h3-sequence-api`，生产 → `aicg3d-dmad-4step`。

## v1.0.2 — 2026-12-01

角色卡也开始吃原图了。

- **新增工作流 `charcard-qwen-ref`（角色卡·带原图）**：走 `AICG3D_CardSettingsFive` → `AICG3D_Qwen21ModelLoader` → `AICG3D_CharacterCardGeneratorSingle`，这三个节点的 `reference_image` 会把上传的那张图当 `<Picture 1>` 送进 `TextEncodeQwenImage21`，所以四格双帧（去头身体）版式也能锁定「同一个人」。
- 造型室选中这条工作流后，`title` 自动填角色名、`character_prompt` 写成「同 <Picture 1> 中的这个人：同一张脸、同一发型、同一套服装与配色」再接角色自己的介绍；原图仍取左中栏选中的那张变体。
- 造型室识别「角色卡类」工作流时不再只看 `card_state`，也看 `character_prompt`，所以新工作流会走卡片的参数界面。

## v1.0.1 — 2026-12-01

修「造型室出的四视图不像本人」。

- **造型室新增「用原图出四视图（Qwen 图生图）」**：直接拿左中栏选中的那张图当 `<Picture 1>`，依次出「脸部特写 → 正面 → 侧面 / 背面」，每张都把前面出好的图再当参考图送进去；四张各存成一个变体，封面换成正视。这条链路身份只认原图，不靠文字描述，比 H3 设定图更像本人。
- **服装锁定**：照片出图的四视图原来留空服装提示，模型会自己换衣服（风衣变西装）；现在显式要求照拄 `<Picture 1>` 的服装、鞋子与配件。
- 新接口 `POST /api/projects/:id/assets/:aid/views`（Qwen 图生图四视图，存成变体）。

## v1.0.0 — 2026-11-30

第一个「可以拿出去分享」的版本：功能收口、路径去硬编码、加自检，仓库里只剩能跑的东西。

**新增栏目**

- **图像视图**：直接用本机 ComfyUI 原生工作流（Qwen Image 2.1）出图 / 修图，产物进 `data/out`，可当资产变体或分镜参考。
- **剪辑时间线**：工作台自己的多轨剪辑（插入 / 切分 / 裁剪 / 删除 / 移动 / 转场），导出走本机 ffmpeg，不依赖任何外部剪辑软件。
- **工作流**：列出 `workflows/*.json`，按参数表改值直接提交，产物收进 `data/out`。
- **AI 副驾 + MCP**：右上副驾用工具表真正干活；同一套工具以 MCP（stdio）暴露给外部 agent（`npm run mcp`、`GET /api/agent/connect`）。工具表只定义一次（`server/tools.mjs`），副驾与外部 agent 能力永远一致。

**新增能力**

- **角色卡（Qwen-Image 2.1 四格双帧）**：造型室可切到「不读参考图、只吃角色卡 JSON」的路子，四格含正面/侧面去头身体，用来锁身长比例、避免脸漂。
- **照片出四视图**：一张真人照片推出脸部特写 / 正面 / 侧面 / 背面。
- **角色设定四视图**：造型室默认按角色自己的一致性描述生成正面特写 / 正面全身 / 侧面 / 背面，可选五/六视图；出图存成新变体，不覆盖母版。
- **字幕清洗**：H3 会把「提示词里的呈现/朗读指令」画成画面硬字幕，投递前统一剥掉（中英文都处理）。
- **引擎托管**：工作台起来时顺手把 ComfyUI 拉起来、退出时关掉；8188 上已有实例就直接用，不抢端口（`DIRECTOR_NO_ENGINE=1` 可关）。

**独立运行 / 换机器**

- `npm install && npm run build && npm start` 即可跑；没有 ComfyUI 也能开界面（顶栏显示离线，生成类功能给出明确提示）。
- `npm run smoke`：临时端口 + 临时数据目录把工作台拉起来，逐项自检（health / 数据目录隔离 / 3D 子应用 / 工作流列表 / 建项目建章建镜 / 切段接口 / 首页 / 3D 页 / agent 说明），返回码可直接接 CI。
- 「引擎」的 ComfyUI 目录改成自动探测（`COMFY_DIR` → `D:\ComfyUI` → 仓库上一级 → 用户目录），找不到只报错不影响界面。
- 版本号收口到 `package.json` 一处：MCP `serverInfo`、agent 接入说明都从这里读，不再各写一份。
- `一键启动工作台.bat` 去掉硬编码：用 `%~dp0` 定位自己、`where node` 找 node、自动找 ComfyUI、`PORT/HOST/COMFY_URL` 可覆盖；没构建过会先自动构建；`H3DESK_NO_BROWSER=1` 可跳过开浏览器（自检/服务器用）。
- `.gitignore` 重写：`data/`、`dist/`、`public/3d/`、`scripts/*`（只留通用工具）、`tmp_*.json`、`.workbuddy/` 等一律不入库。

**修掉的问题**

- 分镜一键预览 / 章节一键预览报 `Media Loader cannot find input file: 十幕古风奇案喜剧拼图-1.png`：没有参考图的镜头也要显式写空 `media_state`，否则沿用模板里指向模板作者本机的图片清单，ComfyUI 直接校验失败。
- 预览版本「记录在、文件没了」和「文件在、记录里没有」两种不一致：读取项目时先清理失效记录、再把磁盘上的孤儿视频收编成版本。
- dev 模式控制台一直报 `WebSocket connection failed`：Express 不接管 WebSocket 升级，HMR 显式关掉。

## v0.1.1 — 2026-11-30

- 一键启动脚本 `一键启动工作台.bat`：一次同时拉起 ComfyUI 与导演工作台；先探测端口、已在监听就跳过；工作台产出写 `.run.log`；等工作台返回 200 再开浏览器。

## v0.1.0

首个可运行版本：项目管理 / 资产库（含角色造型室）/ 分镜编辑台与预览 / 3D 导演台 / 生产台五个栏目，单端口本地运行。
