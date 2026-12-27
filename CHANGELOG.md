# 更新记录

## 未发布 — 2026-12-27（图像视图新增第三个模式「换脸」：出图 / 修图 / 图生视频之外，图与视频都能换脸）

**能力**：图像视图左边「做什么」多了第三个按钮「换脸」。第一张放要换的画面（**整条视频也行**），第二张放脸模，强度滑块 0.6–1（默认 0.95），点「开始换脸」；图片出 png、视频出 mp4 落到 `data/out`，和出图/出片一起进产出区。眼镜、发丝、服装、背景、运镜与原音轨都不动，只重绘脸部椭圆。

**做法**
- `face_mask.py` 支持图片输入：`cv2.imread` 单帧 → YuNet 检测（漏检自动 2× 放大重试）→ 椭圆遮罩存 png；视频路径不变。
- `tela.mjs` 新增 `faceSwapImage()`（`--canvas 图 --mask mask.png:feather=14 --facefix --denoise 0.95 --ref 脸图`，提示词一律走 `@文件`）与 `faceswapVram()`（默认 `14gb`，可用 `TELA_FACESWAP_VRAM` 或配置 `faceswapVram` 覆盖）。分镜台那条 `faceSwap()` 的提示词也一并改成 `@文件`、预算改 14gb。
- `tela.mjs` 新增 `waitGpuIdle()`：必须「tela.exe 全部退出」+「显存真空出来」才起换脸 CLI。只等 free 不够——预热 daemon 加载权重时会先吃满 ~39 GB 内存再占 8–10 GB 显存，这期间起 CLI 会在 `audio_refs` 之后静默退出（退出码 1）。
- `index.mjs` 新增 `POST /api/gen/faceswap`：接收 `{source:{name,dataUrl}, face:{name,dataUrl}, denoise}`，按 dataUrl 的 mime 分流（`image/*` 出 png、`video/*` 走分段 FaceFix 出 mp4 并套回源音轨）；跑前 `killDaemon()` + `waitGpuIdle()`（超时回 503，不再硬跑送死），跑完后台 `ensureServe()` 热回来。
- 前端 `ImageView`：`Mode` 加 `faceswap`，垫图槽分「源 / 脸模」（源支持 `image/*,video/*`），换脸模式隐藏画幅与提示词，按钮显示「开始换脸（视频/图片）」，进度文案区分「分段换脸约 5 分钟」与「重绘脸部 2–3 分钟」；`api.gen.faceswap`。

**验证**
- 图片：896×512 静帧 → `fsimg_my5z17g0392da5.png`，183 s；白发老人换成角色卡年轻面孔，眼镜/背景/构图保留。
- 视频：896×512 / 90 帧 / 3.75 s → `fsvid_my5zr1h43f2e2a.mp4`，68 s（缓存命中）/ 104 s（冷启），aac 音轨在位，分段口径与分镜台换脸一致。
- `npx tsc --noEmit` 通过；`vite build` 产出 `dist/assets/index-B2IyJ9Tu.js` 532.61 kB；安装版 `server` 与 `dist` 已同步。

**注意**：单次渲染 ≤96 帧，长视频按段切；一张卡同时只能跑一个引擎，换脸期间后台出图会让路。

## 未发布 — 2026-12-27（二次加固：引擎被抢/被误判，改成独立守护 + 防双拉起）

**现象**：上一轮修完后过一会儿再点生图，又回到 `connect ECONNREFUSED 127.0.0.1:8765`。

**根因**（这轮才看清）
1. tela daemon 是工作台的**子进程**，工作台一关/一换实例，引擎就跟着没了，界面再点就是裸的连接被拒。
2. `status()` 的健康检查超时只有 3 s，**出图/出片时 /health 会慢到几秒**，于是被判「没起来」→ 又 spawn 一个 daemon；两个 daemon 同时读 18 GB 权重，内存和显存都被吃穿，越起越坏（实测峰值 35 GB 内存、GPU 15.6/16.3 GB）。
3. 本机还有并行的 `tela render`（换脸批处理，14gb 档）和源码版 `server\index.mjs --prod` 在抢 8765 和显存，点了生图也出不来。

**改动**
- 新增 `tools/tela-serve-guard.ps1` + 计划任务 `H3TelaGuard`（登录时起，之后每 1 分钟巡检，`IgnoreNew` 不并发）：引擎不在就按 `.tela/config.json` 起一个 `tela serve`，起来就退出。引擎从此独立于工作台存活。
- `status()` 健康检查超时 3000 → 8000 ms，避免出图期间的慢响应被误判。
- `ensureServeOnce` 新增 `portInUse()` 探测：8765 已有人在监听时先**等 3 分钟**（首次出图要读 11 GB image 权重），期间变 ready 就直接复用，不再盲目 spawn 第二个 daemon。
- 禁用老计划任务 `H3DirectorSrv`（源码版 8787 服务，启动就抢引擎）。

**验证**：清场后单实例 `tela serve` 24 s ready（GPU 10.8 GB）→ 工作台复用 → 冷态出图 59.2 s、热态 25.9 s（`img_my5znu13b3666d.png` / `img_my5zphgr372244.png`，均 1024×1024），出图后引擎自动回落到 1 个实例、GPU 8.6 GB。

## 未发布 — 2026-12-27（分镜台新增「换脸」：tela FaceFix 锁定背景换脸 + 保留原音）

**能力**：分镜台每一镜（有预览/成片/超分产物即可）多一个「换脸」按钮，选项目里的角色定妆图当脸模，强度 0.6–1（默认 0.95），产出 `faceswap.mp4` 挂在镜头上，背景、服装、道具、构图和原音轨全部保留，只换脸。

**做法**（tela 没有独立换脸模型，官方路径是 inpaint facefix）
- `tela.mjs` 新增 `faceSwap()`：源片按 `TELA_FACESWAP_CHUNK_FRAMES`（默认 96 帧，实际 90 帧/段）均分 → 每段重新算遮罩 + `--canvas 段 --mask 段遮罩:feather=14 --facefix --denoise 0.95 --ref 脸图` 单独渲染 → 段间 `waitGpuRoom()` 等显存 → concat 滤镜重编码拼接（`-c copy` 会丢帧）→ `-map 0:v -map 1:a` 套回源音轨。
- 新增 `tools/faceswap/face_mask.py`：YuNet 逐帧检测 → 椭圆覆盖（`ax=fw*0.58+grow`、`ay=fh*0.62+grow`）→ 漏检沿用上一帧 → 原分辨率漏检时 2× 放大重试 → **`pick_tracked()` 取离上一帧最近且边长不突变的人脸**（误检撑满画面会让 facefix 的 crop 等于整帧 → 显存规划被压到 4.5 GiB → tela 静默退出）。模型 `yunet.onnx` 放在 `.tela/tools`。
- 新增 `faceswapPython()`：候选 `TELA_FACEMASK_PY` / `TELA_PYTHON` / `python` / `py` / 各 Python 安装路径，逐个试 `import cv2` 取第一个可用并缓存 —— Electron 和计划任务里的 PATH 与终端不同，裸 `python` 会撞到没装 opencv 的解释器。
- `jobs.mjs` 加 `runTelaFaceSwap`（`tela-faceswap` 工作流、`setExclusive()` 防预热链 killDaemon 误杀、抽尾帧条件排除 faceswap）；`index.mjs` 加 `queueFaceSwap()` 与 `POST /api/projects/:id/shots/:sid/faceswap`（源片优先级 final → upscale → preview，`faceRel` 支持 `/media/<pid>/...`），adopt 扫描认 `faceswap.mp4`。
- 前端 `ShotsView`：超分按钮旁「换脸」+ 脸模弹窗（列出项目资产变体）+ 强度滑块 + 换脸产物 chip。

**验证**：`proj_mxyvumpi7f3d22 / n_my5j8ozft`（896×512 / 24fps / 362 帧）走接口 `job_my5y7bwo4a251f` → done；4 段每段 crop `138,0 320x480`（并集占画面 6.2%）；产物 896×512 / **360 帧 / 15.000 s** / aac 音轨，抽 9.5 s 帧对比：白发老人 → 角色卡年轻面孔，白发、眼镜、吊车背景、构图、音轨全保留。安装版 `resources/app` 的 `server` 与 `dist` 已同步。

**注意**：单次渲染 ≤96 帧；362 帧整片一次性渲染在这张 16 GB 卡上必 OOM，分段是必需路径而非可选优化。

## 未发布 — 2026-12-27（点「生图」不再报 connect ECONNREFUSED）

**现象**：点「生图」直接回 `connect ECONNREFUSED 127.0.0.1:8765`；引擎明明 ready 时，`/api/tela/status` 仍长期返回 `{"ok":false,"error":"fetch failed"}`，界面于是把它当成没起，反复把 tela 杀掉重开。

**根因**（两层）
1. `tela.mjs` 的 `image()` 没有 `ensureServe()` 兜底，只有 `render()`/图片以外的入口有，引擎没在跑时前端第一发就是裸 ECONNREFUSED。
2. 更隐蔽的一层：`shortJson()` 用的是全局 `fetch`（undici），它默认的 keep-alive 连接池会在 tela 被杀/重启后继续复用旧 socket，于是**引擎正常在跑也一律 ECONNREFUSED** → `ensureServe` 判定「没起」→ `killDaemon()` 把健康进程杀掉重来，形成「一直起不来」的假象。

**改动**
- `shortJson()` 改用 `node:http` 并 `agent:false` + `Connection: close`，每次新建连接，状态判断不再被脏连接池骗。
- `image()` 入口补 `await ensureServe({timeoutMs: 300000})`，并在 `requestJson` 命中 `ECONNREFUSED|ECONNRESET|socket hang up` 时再 ensure 重试一次；`render()` 同样 300 s。
- `ensureServe` → `ensureServeWithRetry`：按 `vramBudget → 12gb → 10gb` 逐档降级，捕获 `out of memory` 就杀掉重来；`ensureServeOnce` 接受 `budget` 覆盖档位。
- `.tela/config.json`：`vramBudget` 14gb → 10gb，`idleUnloadSec` 180 → 0（16 GB 卡桌面常占约 1.5 GB，14gb 档必 preflight OOM 并卡在 mmap 流式；常驻后不再反复冷启）。
- 关掉抢引擎的老计划任务 `H3DirectorSrv`（它跑的是 `server\index.mjs --prod` 源码版 8787，起来就 spawn 自己的 tela 抢 8765）。

**验证**：干净环境启动 → 工作台 `ensureServe` 自起引擎 36 s ready（`/api/tela/status` `ok:true, ready:true`）→ `POST /api/gen/image` 出图 `img_my5y2k4r74a3d5.png` 1024×1024 / 120 s / 1.4 MB；`/health` 回报 `idle_unload_seconds:0`、`vram_free_mb:8328`。`node --check` 两处通过。

## 未发布 — 2026-12-27（《看清一点》63 镜提示词补全 + 音色真正接入）

**现象**：分镜台里 63 镜的中文提示词只剩「参考图清单 + subject_definitions + 一行画面」，summary / retention_analysis / detailed_description / overall_soundscape / non_diegetic_music 五段全丢；提示词里没有任何 `<Audio N>`，`audioRefEntries()` 认不到音色，出片时一条音频参考都没送进 tela，等于全员哑演。

**根因**：12-26 的 `bind-qingkan-refs.mjs` 只保留 `[Shot n]` 之后的画面尾巴并重写头两段，随后 `bind-qingkan-audio.mjs` 追加的音色锚与对白被页面自动保存回写覆盖；且重建时 `[Shot n]` 用的是全片镜号（第 3 镜写成 `[Shot 3]`），单段投喂时对不上。

**改动**
- 新增 `scripts/fix-qingkan-prompts.mjs` 与 `scripts/fix-qingkan-prompts-v2.mjs`：按「参考图清单 + subject_definitions（原样保留）→ 音色锚与 `<Audio N>` 声明 → summary（`[reference generation]` + `[audio reference]`）→ retention_analysis（逐条 `<Audio N> (出现在 [Shot 1]): reference`）→ detailed_description（风格 + 声音约束 + `[Shot 1]（景别，0-X秒）：画面` + 逐人 `<d>[Chinese] …</d>` 对白）→ overall_soundscape → non_diegetic_music」重建 63 镜；六个段名一律独占一行（`segments.mjs` 的 `SECTION_RE` 与 `missingParts()` 都按行首匹配，写成 `overall_soundscape: xxx` 会被判缺段）；时长取 `length/24` 写进镜号行。
- 对白按 `周砚/老陈/小满/马姐` 拆人，画外/打断等舞台提示保留在说话人后；座位号按固定顺序分配，与 `<Audio N>` 一一对应；`<d>` 内语言标记统一为 `[Chinese]`。
- 全片 `[Shot N]` 统一改回 `[Shot 1]`（每镜单独一段投喂），63 镜 `useEnglish=false`，改走中文稿出片；`shot.fields` 同步写六段，六段编辑器可直接改。
- 静默镜（第 1、63 镜）不挂音色，避免模型凭空说话。
- 数据已写回 `data/projects/proj_my36jbss7262d4/project.json`，备份 `project.json.bak-fixprompts-1798347339956`、`project.json.bak-h3fmt-1798347428426`。

**验证**：63/63 六个段名独占一行齐全；63/63 为 `[Shot 1]（景别，0-X秒）`；60 个有对白的镜 `<d>` 数与说话人数一致，`audioRefEntries()` 全部命中；3 个无声镜不挂音色；63/63 `shot.fields` 六段齐；`node --check` 通过。提示词长度 775–1813 字。

## 未发布 — 2026-12-26（出片档位改诚实：480P 其实一直是 0.97 MP）

**现象**：项目分辨率下拉写着 360P…1080P 十一个档位，实际出片永远是 1312×736（16:9，0.97 MP）。`server/jobs.mjs` 出片走 `tela.sizeFor(aspect)`，第二参数用默认 `mp = 0.97`，**没有任何调用点把 `project.resolution` 传进去**——档位只进了 workflow 参数和项目记录，纯摆设，还顺带误导了「不清晰是不是分辨率不够」的判断。

**改动**
- `server/tela.mjs`：新增 `RES_PRESETS`（`auto` 0.97 MP / `high` 1.5 MP / `2k` 2.07 MP）与 `mpFor(resolution)`——老项目的 `360P…1080P` 一律当 `auto`，尺寸不跳变；`sizeFor()` 支持竖画幅（先按横的比例算再交换宽高，否则 9:16 的长边会被 1408 上限卡住，撑不到 2 MP）。
- `server/jobs.mjs`：`sizeFor(aspect, mpFor(project.resolution))`，档位真接进渲染画布；自动超分门槛（<0.6 MP 才 2×）不变。
- `server/index.mjs`、`server/store.mjs`：新项目默认档位 `auto`。
- `src/views/ShotsView.tsx`：下拉换成「自动（0.97 MP · 720p 级）/ 高 1.5 MP / 2K 2.07 MP」，宽度 78→150 放得下文案，切换 toast 打真实档位名；`src/types.ts` 注释同步。
- 存量数据：14 个项目里的名义档位（360P/480P/540P/1080P）全部经 `PATCH /api/projects/:id` 改成 `auto`，语义不变、只是记诚实。

**映射实测**（32 的倍数取整）
| 档位 | 16:9 | 9:16 | 1:1 |
| --- | --- | --- | --- |
| 自动 0.97 MP | 1312×736 | 736×1312 | 992×992 |
| 高 1.5 MP | 1600×896 | 896×1600 | 1216×1216 |
| 2K 2.07 MP | 1920×1088 | 1088×1920 | 1408×1408 |

**验证**：`node --check` 四个服务端文件通过、`tsc --noEmit` 0 错、`vite build` 通过（新入口 `assets/index-Coqb1IFu.js`）；dist 与服务端已同步安装版，重启后 `/api/health` ok，UI 下拉显示「自动（0.97 MP · 720p 级）」；`PATCH resolution=high/auto` 落盘往返正确。

**风险**：2K 档按 2.07 MP 渲染，14 GB 显存预算下比自动档慢约 2.1 倍，可能 OOM；UI title 已写提示。

**补充（同日）**：把「比自动更小一档」补回来——`draft` 草稿 0.46 MP（16:9 落 896×512，真正的 480p 级），排在档位列表最前；自动仍是默认。草稿档低于成片自动超分的 0.6 MP 门槛，所以**草稿只便宜预览，出成品时会自动 2× 到 1792×1024**，等于「先低清试片、再超分交付」。`RES_PRESETS` / `RES_OPTIONS` 各自加一条，`tsc` 与 `vite build` 通过，已同步安装版并重启（新入口 `assets/index-DgudrydZ.js`）。

## 未发布 — 2026-12-26（配音“设男出女声、设老年还是年轻人”）

**现象**：音色面板把性别设成男、年龄设成老年，试音和成片出来的还是年轻女声。

**两个根因**
1. **试音只发了音色档案名**：`server/index.mjs` 调 `voicestudio.speak()` 时只传 `voice`（默认 `"default"`，即引擎自带的女声示例音），资产上的性别/年龄/音高/描述一个都没发，所以设什么都是同一个声音。
2. **成片 voice_state 吃默认档位**：`server/voice.mjs` 的 `buildVoiceState()` 只从描述里猜性别，年龄/音高/语速一律写死 `adult / medium / natural`。实测《看清一点》四个角色只有周砚存了 `gender=male`，其余档位全空，于是「描述写老年」的老陈在 voice_state 里是 `female + adult`。

**改动**
- `server/voicestudio.mjs`：新增 `designText()` / `designInstruct()`——把 性别/年龄/音高 + 原描述拼成一句，交给 VoiceStudio 的 `POST /design/describe` 归一化成它 validate 得过的 `instruct`（例：`male, elderly, low pitch`），连不上就本地拼同词汇。
- `server/index.mjs`：`engine === "voicestudio"` 且没选具体音色档案时，先取 `designInstruct()` 再随 `speak()` 下发，并把 `instruct` 记进 `asset.sounds[].tts` 便于追溯。
- `server/voice.mjs`：新增 `guessAge/guessPitch/guessPace`（并导出 `guessGender`），档位为空时从中文描述里推（老年→elder、中年→middle_age、低沉/沙哑→low、高亢/清亮→high、偏慢→slow、偏快→fast），`buildVoiceState()` 与 `buildVoiceStateForPrompt()` 都改用它；`voicestudio.designText()` 复用同一套规则，保证试音和成片是同一个音色判断。

**验证**（同一句台词、同 seed，测中位基频）
| 设定 | instruct | F0 |
| --- | --- | --- |
| 不传（旧行为） | — | 242 Hz（引擎自带女声） |
| 男 / 成年 / 中 | `male, young adult, moderate pitch` | 209 Hz |
| 男 / 老年 / 低 | `male, elderly, low pitch` | 155 Hz |
| 女 / 青年 / 高 | `female, young adult, high pitch` | 267 Hz |

四个角色的描述现已推出：周砚 `male / young_adult / low / slow`、老陈 `male / elder / low / slow`、小满 `female / young_adult / high / fast`、马姐 `female / middle_age / high / fast`。`node --check` 三个文件通过，已同步安装版并重启（`/api/health` ok）。

## 未发布 — 2026-12-26（画面“抖 + 不清晰”：权重没配对、时间码当切点）

**现象与实测**：三条预览都是 1312×736 / 24fps / 3.4–6.4 Mbps，不掉帧不重复；但灰度帧间差在 t=2.00s 出现 17.6 / 32.5 / 57.7 的单帧跳变（正常帧 0.4–3.8），前后帧从老陈近景直接变成三人全景。引擎日志同时报 `running 4 steps on minimax_h3_fl2va_pruned_int8_convrot.safetensors with no LoRA can produce under-denoised video`，进程命令行确认没有 `--lora`。

**两个根因**
1. **配置读错位置**：安装版 `ROOT` 是 `resources/app`，`savedConfig()` 去读 `resources/app/.tela/config.json`（不存在），静默落回代码默认 FL2VA + `lora: "none"`，而 4 步 lcm 本来是配 4-step 蒸馏 LoRA 的 → 欠去噪：皮肤发蜡、边缘发软、几何每帧轻微漂。
2. **时间码被当切点**：`timelineText()` 在同一个 `[Shot 1]` 下也写 `00:00.000–00:02.000` / `00:02.000–00:05.000`，H3 把时间码当切镜指令，于是固定机位镜头里硬切一次。

**改动**
- `server/tela.mjs`：新增 `configFile()`（`TELA_CONFIG` > 引擎 exe 旁的 `.tela/config.json` > `ROOT/.tela/config.json`），`savedConfig()` 与 `saveRuntimeConfig()` 都走它；`ensureServeOnce()` 发现 daemon 里的 `checkpoint` 与配置不一致就直接换进程（权重/LoRA 是启动参数，不会热加载）。
- `server/jobs.mjs`：采样档位与权重配对——挂着 turbo / 4-step / pika 蒸馏 LoRA 才走 `lcm` + 4 步 + cfg 1.0；没挂就自动退到 `euler` 24 步 + cfg 4.0，并在任务上留一条说明。
- `server/storyboard.mjs`：`timelineText()` 只在换 `[Shot N]` 时才写时间点，同一个镜头内不再写时间码（首镜按 H3 规范完全不带时间戳）。

**验证**：`node --check` 三个文件通过；重启安装版后 `/api/tela/runtime` 与 `tela.exe` 命令行均为 `minimax_h3_ref2va_pruned_int8_convrot` + `--lora minimax_h3_ref2v_turbo_4step_v0.1_bf16:1.0:branch`，`serve ready ready_s=79.83`。

**存量提示词修正**：`scripts/migrations/20261226-strip-intra-shot-timecodes.mjs`（可重复跑、可传 projectId）。把已落盘的分镜词就地修干净——中文删掉同一 `[Shot N]` 内的整行时间码，英文删掉内联 `At 00:02.000,`，并把翻译拆出来的「同机位 [Shot 2]」并回上一段；不动镜头结构、不重排、不碰已生成的预览。`proj_my36jbss7262d4` 已执行：21 条镜头、`prompt` / `promptEn` / `promptEnSrc` / `fields` 全部 0 残留，备份 `project.json.bak-2026-12-26T06-45-21-748Z`。

## 未发布 — 2026-12-26（「A JavaScript error occurred in the main process: EPIPE: broken pipe, write」弹框）

**根因：安装版是 GUI 启动，主进程没有可用控制台。服务端是同进程 import 进来的，`tela.mjs` 的预热 / 出片进度轮询还在 `console.log`（栈里的 `Module.render` → `runTela` → `pump`），stdout 管道一断，写就抛 `EPIPE`；stdout 没挂 `error` 监听，这个异常被 Electron 当成未捕获异常，直接弹框挡住整个工作台。**

- `electron/main.mjs`：新增 `hardenStdio()`，在拉起服务之前执行——给 `process.stdout` / `process.stderr` 挂 `error` 监听（EPIPE 直接吞掉），`console.log/info/warn/error` 换成写入前判 `destroyed / writableEnded` 且 `try…catch` 的实现，`console.debug` 置空；再加一条 `uncaughtException` 兜底：EPIPE 忽略，其它先落 `desktop.log`，不再弹窗打断。
- 已同步安装版 `resources/app/electron/main.mjs` 并重启验证：健康检查 `ok`，连续几轮 tela 预热 / 排队日志（启动时打印「已接回 9 条上次没跑完的任务」）没有再弹框，进程存活。

## 未发布 — 2026-12-25（作品的生产项目被短剧流程占用 → 素材 / 分镜切到错的片子）

**现象：从作品点「素材库 / 分镜编辑台」，进去看到的是上一个短剧项目《看清一点》。根因不是跳转没生效，而是互动影游《白骨-验证》的 `projectId` 就是 `proj_mxyvumpi7f3d22`，而这个项目里又跑过《看清一点》的短剧流程——`storyline.saveTopic()` 会把 `project.title` / `intro` 改成选题的剧名和创作方向，于是作品的生产项目直接被改名成《看清一点》，素材（9 个眼镜店资产）和章节（第1集 场1）也混了进去。**

- 数据修正（已执行，脚本留档 `scripts/migrations/20261225-split-qingkan-out-of-baigu.mjs`，原 project.json 备份为 `project.json.bak-…`）：
  - 《看清一点》拆成独立项目 `proj_my36jbss7262d4`：`story`（选题 / 大纲 / 第1集剧本 / 审核 / 原文）+ 章节「第1集 场1 · 眼镜店店堂」（21 镜）+ 9 个 `ast_` 资产。
  - `proj_mxyvumpi7f3d22` 恢复为《白骨-验证》的生产项目：11 章 50 镜（5 关 + 结局 + 白骨原文导入的 5 章）、18 个 `ga_` 资产、`story` 清空、标题改回。
  - 作品的 `game.json.projectId` 不变，节点绑定的镜 id 全部仍在新旧两边的原位，不用重新绑。
- `server/storyline.mjs`：新增 `assertStoryWritable()`——项目如果属于某部互动影游的生产项目，`importSource()` / `saveTopic()` 直接 400：「「X」是互动影游《Y》的生产项目，短剧流程不能写在这里：请先「新建项目」，再导入剧本。」防止再次污染（也挡住 AI 副驾的写入）。
- `src/App.tsx`：`openGameProject()` 改成先 `await reloadProjects()` 再切项目（分镜台顶上「产出目标」当场就能认出这件作品），`openProject()` 回传项目，切成功后 toast「已切到「X」的资产库 / 分镜编辑台」，项目丢了会明确报「生产项目没找到」，不再静默停在旧项目上。

## 未发布 — 2026-12-25（③ 分集剧本写完不再「断头」：自动接审核落章拆分镜，流程图下永远给出下一步）

**根因：分步生成把 `only: "episode" / "review"` 当成「只做这一步就停」，`finish()` 只弹一句 toast「接着点④审核」；toast 一闪就没，而④审核卡片的按钮条件又是 `episode && !review`——只要这一集之前审过（review 已存在），卡片上什么按钮都不出现。于是第三步分集剧本写完，既没有自动动作，也没有可点的提示。**

- `server/storyauto.mjs`：去掉 `only === "episode"` 与 `only === "review"` 的两处提前 `finish`，点「写本集剧本 / 审核本集」会从这一步一直跑到 **审核 → 落章 → 分镜表 → 逐镜 H3 提示词**；只有「只补大纲」「只补分镜」这类明确的一步任务还停在原地。
- `src/views/StoryView.tsx`：
  - 新增 `nextStep`：按当前数据算出「下一步该干什么」（生成大纲 / 写第 N 集剧本 / 审核第 N 集 / 修正并复审 / 落成章节 / 拆分镜出提示词），流程图下面常驻一颗 `继续：…` 按钮，随数据自动变化，不会再有「没有任何操作入口」的状态。
  - 自动任务面板（进度、报错、「上一步：…」结果）从「从剧本创作」的导入卡里提出来，`从想法创作` 也照样显示；失败或中途停下时保留最后一次的提示文案，不再只靠 toast。
  - ④ 审核卡：`review.needsRevision` 时也出按钮，文案「修正并复审」（以前只有完全没审核过才出「审核本集」）。
  - ③ 卡「写本集剧本」加 title 说明：写完会自动接审核、落章、拆分镜出词。
- 实测：`tsc --noEmit` 0 错、`node --check server/storyauto.mjs` 通过；构建后同步安装版 `resources/app/dist` + `resources/app/server/storyauto.mjs`。

## 未发布 — 2026-12-23（分镜提示词按场景关系补全，不再整片空白）

**根因：策划文档只给部分关卡写了分镜提示词（《白骨-验证》25 个节点只有 4 条），建生产项目时把空值原样搬进镜头，分镜编辑台里 21 镜的提示词是空的。现在按「支线是同一场景的另一种走法」这条关系补齐，并且跟节点做双向对账。**

- `server/games.mjs` 新增 `shotPromptForNode(story, node)`：节点自己有词原样用；支线没词就继承本关主镜的词 + 「本镜：<分支动作>」；主镜也没词时用「电影感+画幅 + 场景名 + 钩子（取自 `note` 的「钩子：」）」拼底稿；结局判定/分流用作品最后一个关的画面基调 + 「过场：…定格在关键证物上」；结局节点用同一基调 + 「结局：<结局名>……」。
- **玩法不写进提示词**：QTE 几秒内点什么、拖拽规则这类是交互要求，不进画面描述（第一版误写进去了，已剔掉）。
- 新增 `reconcileShotPrompts(story, project)`：镜头空 → 按上面规则补并写回节点；镜头里有词（主人手改过）→ 拉回节点。打开作品的生产项目时自动对一次，另给 `POST /api/interactive/games/:gid/sync-prompts` 手动触发，返回 `{filled, pulled}`。
- 建项目的镜头提示词改走 `shotPromptForNode`，建完立刻对账，新项目一开就有词。
- `docs/互动影游.md` 第八节补「分镜提示词怎么填（对账规则）」表。
- 实测（《白骨-验证》）：源文档 4 条提示词 → 补完 **25 镜 0 空**；关卡1/2/3 用原文，01-2/01-3 继承关卡1 的主镜词 + 「本镜：当重名 / 反查来源」，关卡4/5 用钩子底稿，结局全部带「公开」那场的画面基调；分镜编辑台里提示词框显示「110 字 → 投递 110 字」。

## 未发布 — 2026-12-22（本轮 · 影游用自己的生产项目，界面还是短剧那两张）

**主人的口径定了：素材管理与分镜编辑台**就是短剧那两张界面本体，界面、UI、生产逻辑一字不改**；只是「按项目定位」——选中哪部影游作品，进去的就是这部作品自己的素材库和分镜编辑台，既不借用别人的短剧项目，也不再造第二套界面（连同构也不要）。**

- `server/games.mjs`：
  - `cleanMeta` 增加 `projectId`（每部作品自己的「生产项目」）。
  - 新增 `ensureProjectForGame(game)`：没项目就建一个 —— **一关 → 一章**（`ch_<关号>`，标题「第N关 · 关卡名」）、**结局判定 + 全部结局 → 最后一章「结局」**（`ch_end`）、**一个节点 → 一个镜头**（镜头 id 直接沿用节点 id，`node.link.shotId` 天然一一对应）、镜头提示词取节点分镜词、`length` 取节点时长并夹在 3–15 秒；作品素材库的角色 / 场景 / 道具连图一起复制进项目目录（`data/projects/<pid>/<assetId>/`），变成项目资产。建完把每个节点的 `link` 指到同 id 镜头上并落盘。
  - 新增 `POST /api/interactive/games/:gid/ensure-project`（返回 `{ok, projectId, title, created}`）；`GET /api/interactive/games` 会顺手给还没有项目的作品补建，所以导入完成的作品立刻能在「项目管理」里看到。
  - `duplicateGame` 复制作品时清掉节点绑定，副本建自己的项目，不会指到原作品的镜头上。
- 新增 `src/views/GameProjectJump.tsx`：作品上下文下点「分镜编辑台 / 资产库」时的过桥组件 —— 调 `ensure-project`，拿到项目 id 就交给 App 打开该项目的**短剧分镜编辑台 / 资产库**（第一次进来会显示「正在打开《X》的分镜编辑台…」）。
- `src/App.tsx`：新增 `openGameProject(projectId, mode)`（清作品上下文 → 刷新项目列表 → 打开项目 → 落到 `shots` / `assets`）；`tab === "shots" | "assets"` 且选中作品时渲染 `GameProjectJump`；`InteractiveView` 的「素材库」改为落本项目资产库。
- `src/api.ts`：`interactiveGames.ensureProject(gid)`。
- 删除 `src/views/GameCallPanel.tsx`（旧版「列短剧项目让你挑」的调用面板）。
- `docs/互动影游.md`：第二节「点进作品之后」、第七节、第八节按新分工重写（关 → 章、节点 → 镜、资产连图搬进项目、项目在项目管理里可见）。
- 实测（开发态）：`ensure-project` 把《白骨-验证》建成 1 个项目 —— **6 章**（第1关～第5关 + 结局）、**25 镜**、**18 资产**（18 条都有图，`/media/<pid>/...` 返回 200）；节点 `link` 全部指向同 id 镜头。作品里点「素材库」→ 落在**短剧资产库**（角色 5 / 场景 7 / 道具 6，林澈角色卡带提示词）；点「分镜编辑台」→「白骨-验证（6 章 · 25 镜）」，章名「第1关 · 白骨直播（2024，林澈）」，镜号 1-1…1-4。`tsc --noEmit` 0 错。

## 未发布 — 2026-12-22（本轮 · 影游不再另做生产界面：画面与素材只有一个「调用」）

**改回主人要的分工：短视频产出那一套（分镜编辑台 + 素材管理）原样不动，影游这边不再造第二套。作品里点「分镜编辑台 / 资产库」只是把你送到对应短剧项目的那台界面上；影游这边只保留绑镜头、取图取片、加玩法，以及「探索 / 解谜」这类需要 H5 独立页面的特殊关卡。**

- 新增 `src/views/GameCallPanel.tsx`：作品上下文下的调用面板——按节点 `link.projectId` 统计算出「这部作品在用的短剧项目」，再列全部短剧项目，一键进对应项目的分镜编辑台 / 资产库；带「回作品编辑器」与边界说明（只有探索 / 解谜这类才在互动侧做 H5 独立页面）。
- `src/App.tsx`：作品选中时 `tab === "shots"` / `tab === "assets"` 由 `GameNodesView` / `GameAssetsView` 改为 `GameCallPanel`；新增 `openShortsProject(projectId, mode)`（短剧项目 → 清作品上下文 + 打开项目 + 落到分镜台 / 资产库；无项目则留在作品里出调用面板）；`InteractiveView` 传入 `onOpenShorts`。
- `src/views/InteractiveView.tsx`：工具栏「素材库」不再打开作品自己的素材库弹层，改为跳短剧项目的资产库（没绑项目就先回调用面板挑）；删除该弹层与 `GameAssetShelf` 引用。「镜头来源」绑镜头 / 取分镜图 / 取成片、检查器「从分镜台选画面」这些调用动作保留。
- `src/views/ShotTargetSelect.tsx`：分镜编辑台顶上的「产出目标」只列短剧项目（章 → 镜），不再混入影游作品。
- 删除不再挂载的 `src/views/GameNodesView.tsx`（影游侧三栏分镜台）、`GameAssetsView.tsx`、`GameAssetShelf.tsx`；服务端 `games.mjs` 的 `shotboard / assets` 等接口保留（备用，不影响短剧那套）。
- `docs/互动影游.md`：第七节标注「作品素材库界面已不再挂载」，第八节改写为「画面生产 / 素材管理：影游里只有一个调用」。
- 实测（开发态，DOM 断言）：作品《白骨-验证》点「分镜编辑台」→ 调用面板（11 个短剧项目）；点《纹错字》→ 落到短剧分镜编辑台（纹错字 5 章 8 镜、产出目标只列短剧项目）；点「素材库」→ 进短剧资产库；未绑镜头时点「素材库」→ 回调用面板挑项目（不报错）。`tsc --noEmit` 0 错、`npm run build` 通过。

## 未发布 — 2026-12-22（上一轮 · 分镜编辑台一套构造：影游按「关 → 镜」生产）

**影游不再单独一套界面了：分镜编辑台和短剧用同一套构造（左树 / 中间预览 + 生产条 / 右边提示词），短剧一级是「第 1 章 / 第 2 章」，影游一级是「第 1 关 / 第 2 关」，镜号都是 `1-1 / 1-2 / 2-1`；两台的分镜编辑台顶上都有同一个「产出目标」下拉，选短剧项目就产短剧的素材和片，选影游作品就产它各关的画面。**

- 重写 `src/views/GameNodesView.tsx`（表格版分镜台 → 和 `ShotsView` 同构的三栏生产台，复用 `.shots-layout / .side-head / .chapter-head / .shot-item / .stage-* / .insp-* / .sm-card` 这套 class）：
  - 左树：按 `stage` 聚成「关」，关名去掉「关卡N · 」前缀（整组都是结局时标「结局 · 」），镜号 `关序-关内序号`；关头带「补本关缺定帧」「去互动编辑器」。
  - 中栏：预览（有片播 video / 有定帧显示图 / 都没有给引导）+ 生产条（出定帧 / 出片 / 时长 3–15 按内容定 / 从短剧取 / 去编辑器）+ 参考图条（可删、可从素材库加）。
  - 右栏：类型与抉择标签、提示词（失焦即存）、台词 / 字幕、画面来源、短剧镜头绑定状态、素材库入口。
  - 响应式按**实际容器宽度**收（ResizeObserver + resize + 低频兜底同步量）：`<1200` 收三栏为 `206|1fr|296`，`<980` 收两栏并用左栏「提示词 / 回预览」切换；修掉「窗口在后台时 ResizeObserver 回调被压住、宽度恒为 0 → 三栏挤成 244/0/330」。
- 新增 `src/views/ShotTargetSelect.tsx`：产出目标下拉，分「短剧项目（章 → 镜）」「互动影游（关 → 镜）」两组，`p:<projectId>` / `g:<gameId>` 编码。
- `src/App.tsx`：`pickShotTarget()` 切上下文（短剧 → 打开项目；影游 → 选中作品并落到分镜编辑台）、`shotTarget()` 渲染下拉，分别作为 `targetBar` 传给 `GameNodesView` 与 `ShotsView`；`ShotsView` 增加可选 `targetBar` 并在侧栏顶部渲染。
- `src/interactive-hub.css`：追加 `.gnv` 整套（stats / 生成遮罩 / 队列胶囊 / `.narrow` / `.tight` / `.gnv-gno` 关号胶囊 / 窄屏关名两行、关上的小按钮收起）。
- `docs/互动影游.md` 第八节改写为「分镜编辑台（和短剧同一套构造）」。
- 实测：开发态《白骨-验证》宽屏三栏 `288/565/430`，副驾展开（903）自动收 `206|697` 两栏并可用「提示词」切栏；给 `2-1` 出定帧约 58 秒，`定帧 2 / 片 9 → 3 / 9` 且原片保留。产出目标切《纹错字》→ 短剧分镜编辑台，切回 → 影游分镜编辑台。安装版（窗口 ~967px）收成 `206|319` 两栏。截图：`docs/互动影游截图/38-分镜编辑台-安装版窄窗两栏.png`、`39-分镜编辑台-副驾展开两栏.png`、`40-分镜编辑台-三栏宽屏.png`。

## 未发布 — 2026-12-22（上一轮 · 分镜台：一镜一行，按短视频的生产逻辑做）

**互动影游的分镜编辑台改成了「分镜台」：按播放顺序把这部作品要的每一镜列成一条生产线，图、片、提示词、参考图、绑短剧镜头都在一行里做完；素材管理继续按角色 / 场景 / 道具整理整部作品；编辑器里能直接挑一镜的画面，把所有内容串起来。**

- `server/games.mjs`：
  - `shotBoard`：把节点按播放顺序（起点 → 默认出口 → 支线按 code 补）排成镜头表，每行给 `镜号 / code / 关卡 / 标题 / 类型 / 提示词 / 画面描述 / 台词 / 玩法 / 抉择 / 参考图（带是不是素材库的哪条）/ 定帧 / 片（含时长）/ 绑的短剧镜头`，另出 `totals`（镜 / 关 / 定帧 / 片 / 提示词 / 参考图 / 绑短剧 / 结局）。
  - `patchNodeFields`：分镜台上直接改一镜的提示词 / 标题 / 台词 / 参考图（参考图必须是作品里真有的文件，去重、最多 8 张）。
  - `autofillRefs`：按素材库配参考图——节点文字里提到的角色 / 场景 / 道具，把素材库里那张图挂成参考图（只加不删）。
  - `wireUp`：一键串联 = 按 code 顺序绑短剧镜头 + 把图 / 片全取进作品，回执给 `linked / pulled / missing`。
  - `useNodeMedia`：把另一条镜头的图 / 片复制成这一关的画面（同场景在支线复用，不用重复出）。
  - **出定帧不再挤掉片**：这一镜已经有片时，定帧只当首帧图挂 `media.posterRel`，片与时长原样保留。
  - 新路由：`GET /games/:gid/shotboard`、`PATCH /games/:gid/nodes/:nid`、`POST .../shots/autofill`、`POST .../shots/wire`、`POST .../nodes/:nid/use-node`。
- `src/views/GameNodesView.tsx` 重写成分镜台：关号分组、镜号 + code、定帧缩略图（有片标时长、出图中盖遮罩）、出定帧 / 出片 / 秒数（3–15）/ 从短剧取、标题 + 类型 + 下一镜、台词、玩法、抉择、可编辑提示词（失焦即存）、参考图 chips（`+参考图` 从素材库挑）、去编辑器；顶栏「按素材配参考图 / 补齐缺的定帧（带进度）/ 一键串联 / 打开互动编辑器」+ 筛选（全部 / 正片 / 缺定帧 / 缺片 / 结局）；主区窄于 1000px 自动三列（副驾展开时不再挤成一团）。
- `src/views/InteractiveView.tsx`：检查器新增「从分镜台选画面」（列出本作品已出图 / 片的镜头，点一下复制成这一关的画面）。
- `src/api.ts`、`src/types.ts`：`shotBoard / patchNode / autofillRefs / wireShots / useNodeShot` + `IShotBoard / IShotBoardRow / IShotBoardRef / IShotBoardTotals`。
- `src/interactive-hub.css`：`.sb-*` 整套分镜台样式（含 `.sb-narrow` 三列）；`src/interactive.css`：`.iv-pick / .iv-sec-head / .iv-dim / .iv-hint`。
- `docs/互动影游.md`：新增第八节「分镜台」，接口表补 5 条，后续章节顺延到十七。
- 实测（《白骨-验证》20 镜 / 7 关 / 5 结局）：分镜台 25 行排序正确；给 `01-1` 出定帧 52 秒，片还在（3 s）且定帧挂成首帧图；「按素材配参考图」一次挂上 4 镜（都提到「林澈」，素材库里只有它有图）；副本上「一键串联」到纹错字：绑 5 关、取到 5 镜「图（片首帧）+ 片（preview）」、`missing` 为空；「用这镜的画面」把 `01-1` 的片 + 首帧复制成 `02-1` 的画面（3.75 s）。截图：`docs/互动影游截图/34-分镜台.png`、`35-分镜台-窄屏.png`、`36-检查器-选一镜的画面.png`。

## 未发布 — 2026-12-22（上一轮 · 作品素材库：角色 / 场景 / 道具）

**互动影游作品也有自己的「资产库」了：按角色 / 场景 / 道具归类，一条素材一份能直接出图的提示词，整部作品要用的图在这里一次整理完、一条条出。**

- `server/games.mjs` 新增「作品素材库」整节（数据落 `data/interactive/<gid>/assets.json`，图落 `media/assets/<assetId>/`）：
  - `listAssets / createAsset / updateAsset / deleteAsset / assetTotals`：一条素材 = `type(character|scene|prop) / name / desc / prompt / aspect / tags(来路关号) / coverRel / variants[]`，画幅默认按类型给（角色 9:16、道具 1:1、场景跟作品画幅）。
  - `generateAssetImage`：走 tela `gen.image`，图存档后追加变体并把封面切到新图；支持 `refs`（作品素材当参考图）与 `seed`。
  - `uploadAssetImage`：现成的图直接挂进这条素材（multer，中文文件名落盘安全名）。
  - `suggestAssets`：把节点压成摘要（`code 标题｜说话人｜台词｜画面｜分镜提示词｜玩法`）+ 道具清单 + 说话人，交直连模型只吐 `{assets:[{type,name,desc,prompt,refs}]}`；角色提示词固定收尾「头肩大特写（头顶到锁骨）· 纯浅灰无缝背景 · 正面平视看镜头 · 右后侧边缘光 · 竖版 9:16 · 写实质感 · 无字幕」，场景写「电影感 + 画幅」，道具写「单件展示 + 干净背景」；失败或无 key 退回规则抽。已在库里的标「已有」。
  - `applyAssets`：只落勾选的候选，重名自动跳过。
  - 新增路由：`GET/POST /games/:gid/assets`、`POST .../assets/suggest`、`POST .../assets/apply`、`PUT/DELETE .../assets/:aid`、`POST .../assets/:aid/generate`、`POST .../assets/:aid/upload`。
- 新建 `src/views/GameAssetShelf.tsx`：类型 chips（全部 / 角色 / 场景 / 道具，带「有图 / 总数」）、新建行、「整理素材清单」弹层（只勾新的 / 全选 / 全不选 / 不用模型规则再抽一遍）、卡片网格（封面 / 占位、名字 inline 改、提示词 textarea、画幅下拉、出图 / 再出一张、上传、**作参考图**、**填进节点**、删除、多图缩略条切封面）。
- `src/views/GameAssetsView.tsx`：资产库页的作品上下文顶部加「素材库 · 角色 / 场景 / 道具」整块，下面是原有的片源货架与节点挂载表。
- `src/views/InteractiveView.tsx`：顶栏加「**素材库**」弹层（1120 宽），出图后能把图塞进当前节点的参考图（最多 8 张）、把提示词填进当前节点的分镜提示词。
- `src/api.ts`、`src/types.ts`：`assetList / assetCreate / assetUpdate / assetRemove / assetGenerate / assetUpload / assetSuggest / assetApply` + `GameAsset*` 六个类型。
- `src/interactive-hub.css`：`.gal-*` 整套样式（卡片库 + 整理弹层，缩略图 9:16 限高 272px 免得一张卡占满屏）。
- `docs/互动影游.md`：新增第七节「作品素材库」，接口表补 9 个接口，原七～十五节顺延为八～十六。
- 实测（《白骨-验证》25 节点）：整理素材清单 19 秒 `by=llm`，认出角色 4 / 场景 5 / 道具 5，落成 15 条；「林澈」9:16 角色卡出图 52 秒（灰底头肩大特写、右后侧边缘光，与口径一致）；「作参考图」写进节点 `promptRefs` 并存盘成功。截图：`docs/互动影游截图/32-素材库-卡片.png`、`33-素材库-整理清单.png`。

## 未发布 — 2026-12-22（上一轮 · 短剧生产 → 互动组装）

**互动影游的制作流程现在和短剧 / 视频一致：画面全在短剧那边做完，互动这边只绑镜头 + 加玩法，不再重复生产。**

- `server/games.mjs` 新增一组「绑定短剧镜头」的能力（都基于既有的 `copyIntoGame` / `pickShotMedia` / `extractFrame` / `probeDuration`）：
  - `shotOptions(projectId)`：章 → 镜清单，每镜标 `hasPreview/hasFinal/hasUpscale/hasFirstImage`，下拉里直接显示「· 成片 / · 预览 / · 首帧图 / · 空」。
  - `linkNodeToShot`：节点写 `link = {projectId, projectTitle, chapterId, shotId, label:"01-03 标题"}`，并同步 `media.shotId/chapterId/sourceProjectId`；`shotId:""` 只解绑、不动已取进来的素材。
  - `imageFromShot`：镜头**有片就抽 0.08 秒首帧**（这就是这一镜的分镜图），没片就用 `shot.firstFrame` 指的首帧资产图（`variant.file` 优先，退 `cover`）。
  - `pullFromShots`：按 `what: image|video|both` 取素材——图进节点（视频节点写成封面，空画面设成 3000ms 图片画面），片拷进作品 `media/` 并按 ffprobe 实际片长写 `durationMs`；返回 `pulled[]`（取到了什么）与 `missing[]`（短剧还没出片 / 镜头没了）。
  - `autoLink`：按 code **自然序**把 `01`、`01.2` 这种关卡 / 镜节点依次对到短剧镜头；`01-1`（〈待补分支〉）这类岔口不参与，免得一个岔口吃掉一整镜；默认不覆盖已绑。
  - `productionList`：每个非结局节点的 `linked / shotLabel / hasImage / hasVideo / hasPrompt` + 五个总数。
  - 新增路由：`GET /games/:gid/shot-options`、`POST /games/:gid/nodes/:nid/link`、`POST /games/:gid/link-auto`、`POST /games/:gid/pull-media`、`GET /games/:gid/production`。
- `server/interactive.mjs`：`normalizeStory` 白名单补 `link`（结构化）与 `media.sourceProjectId`——不补会被存盘丢掉。
- `src/views/InteractiveView.tsx`：
  - 节点检查器新增「**镜头来源（短剧那边做完，这里绑）**」：项目 / 镜头两个下拉、绑这条镜头、取分镜图、取成片、解绑，未绑时红标提示。
  - 顶栏新增「**素材清单**」：五格统计（互动关 / 已绑镜头 / 有图 / 有片 / 有提示词）+ 一行一关的表（关 / 镜头 / 图 / 片 / 提示词 / 取），支持「按顺序自动绑」「全部取图」「全部取片」和行内单独取，点关名跳到画布那个节点。
- `src/api.ts`、`src/types.ts`：`shotOptions / linkNode / linkAuto / pullMedia / production` + `IStoryLink / IShotOption / IShotOptionChapter / IProductionRow`。
- `src/interactive.css`：`.iv-prod-*` 素材清单样式、`.iv-gen-tag.bad` 未绑红标。
- `docs/互动影游.md`：新增第六节「短剧生产 → 互动组装（绑镜头 / 取图取片 / 素材清单）」，接口表补五个新接口，原六～十四节顺延。
- 实测（《白骨-验证》20 关 × 「纹错字」5 章 8 镜）：绑 01-01 → 取分镜图回执「取到了图（片首帧（preview））」；自动绑 4 关（01 已绑不动）；全部取片 5 关全中、`missing` 为空。

## 未发布 — 2026-12-22（上一轮 · 一关多场景）

**一关里的多个场景现在会拆成多镜**（此前一个关卡只落一个节点，多条分镜提示词被 join 成一坨，先给环境、再给特写、最后做决定的链条全压在同一个镜头里）

- `server/ingest.mjs`：
  - `parseDesign` 的提示词收集从「一个字符串」改成「一条一条」：每遇到一条 `分镜提示词 / 画面提示词 / 出图提示词` 就开一个新条目（同一条仍可跨多行，越长越不会被 6000 字截断），落在 `level.prompts[]`，`level.prompt` 保留合并版兼容旧逻辑。
  - 新增兜底：没写提示词、但把 `画面：` / `场景：` / `开场：` 分条写了几条时，也按条拆镜。
  - `levelsToScenes` 按 `prompts.length` 展开：`01` / `01.2` / `01.3`，标题标「第 1/3 镜」；钩子 / 碎片 / 代价 / 台词挂第一镜；**核心抉择与玩法（QTE / 探索 / 解谜）落到最后一镜**——那才是玩家做决定的那一刻；中间镜的出口直连下一镜。
- `server/games.mjs`：分析摘要区分「关」和「镜」，按 `levelCode` 去重报关数、`scenes.length` 报镜数；hint 增加「一关多场景的按提示词条数拆成了 N 镜，按顺序串在主线里，抉择挂在最后一镜」。
- `src/views/InteractiveView.tsx`：工具栏新增「**加一镜**」——在当前关卡后面插一个新场景，编号顺延（`01.4`），同关标题统一重编成「第 i/N 镜」；上一镜没带抉择就自动接线（带了抉择则提示需要手动连）。
- `src/views/InteractiveFileDialog.tsx`：分析卡片数字行改成「5 关 · 6 镜 · 5 个抉择点 · 5 个结局 · 4 关有玩法 · 4 镜有提示词」。
- `src/types.ts`：`stats.shots`、`design.shots`。
- 实测：《白骨》策划文档 5 关（第 1 关 2 条提示词）→ 5 关 6 镜，`01` 雨夜工地 → `01.2` 手机弹幕特写（限时 QTE 8 秒 + 3 个抉择）→ 第 2 关，26 节点；截图 `28-分析卡片-一关多镜.png`、`29-画布-一关多镜与加一镜.png`。

## 未发布 — 2026-12-22（本轮 · 画面生产三段）

**互动影游生产台补齐短剧那边的剩下三段：尾帧承接 / 掐一段重抽 / 超分**

- `server/games.mjs`：
  - 尾帧承接：新增 `prevNodeOf()`（谁 `next` 指向本节点，否则找 choices 指向它的）与 `tailFrameOf()`（抽尾帧 → `copyIntoGame` 存成 `<编号>-<标题>-尾帧.jpg`）。出片成功后自动抽尾帧写进节点 `tailRel`；`generate` 的首帧支持 `firstFrameRel:"@prev-tail"`，解析成上一关的 `tailRel`。
  - 掐段重抽：新增 `POST .../nodes/:nid/segment` `{start,end,prompt,aspect}`——`extractFrame(start+0.05)` 抽段首帧 → 只生成这一段（段长夹 3–15 秒，提示词追加「这一段是整条里第 X–Y 秒…」）→ ffmpeg 用 `fps=24,scale=W:H,setsar=1` 把「原片前半 + 新段 + 原片后半」归一后 `concat` 拼回，重算 `durationMs`、重抽尾帧，段首帧另存成 `<标题>-第N秒首帧.png` 当封面。
  - 超分：新增 `POST .../nodes/:nid/upscale` `{scale:2..4}`——先 `tela.killDaemon()` 独占显存，再 relayvsr 超分，产物存 `<标题>-超分2x.mp4` 并重抽尾帧，返回 `{size, wallSec}`。
  - 中间产物不再落 `%TEMP%`：tela 的 CLI 写不了带 8.3 短名的 Temp 路径（`cannot create output file …\ADMINI~1\…`），改落数据目录 `data/out`。
  - 出片 / 掐段前补 `tela.ensureServe()`：超分会把 daemon 掐掉，不补这一句下一次出片会直接 `ECONNREFUSED 127.0.0.1:8765`。
  - 出片响应加 `firstFrame` 回执（「接上一关尾帧：… / 用本关画面：… / 现场出了首帧：…」），排查首帧到底用了哪张。
- `server/interactive.mjs`：`normalizeStory` 白名单补 `tailRel`。
- `src/views/InteractiveView.tsx`：首帧下拉新增「接上一关尾帧（文件名）」「本关尾帧：…」；新增工具行（起止秒 + 「掐这一段重抽」+「超分 2×」）；`genBusy` 扩到 `segment` / `upscale` 各有进度文案；`runSegment()` / `runUpscale()`。
- `src/api.ts`：`regenerateSegmentNode` / `upscaleNode`；`src/types.ts`：`IStoryNode.tailRel`；`src/interactive.css`：`.iv-gen-tools`。
- 实测（16:9、110 字提示词）：6 秒片 202 秒且尾帧自动落盘；掐 0–3 秒重抽并拼回整条 86 秒（拼回 5.9 秒、丢音轨）；1312×736 → 2624×1472 超分 36 秒。
- `docs/互动影游.md`：第五节补三行口径、实测与两个代价（拼回丢音轨、超分打断短剧出片），接口表补 `segment` / `upscale`。

## 未发布 — 2026-12-22（上两轮）

**互动影游的画面生成改成和短剧「视频生产」一套**（此前只有一段提示词和一个复制按钮，想去出片得回短剧项目搬文件）

- `server/games.mjs`：新增 `POST /api/interactive/games/:gid/nodes/:nid/generate`。`mode=image` 出一张定帧；`mode=video` 走图生视频（首帧优先级：手选的图 → 节点当前那张图 → 现场按提示词出一张）；参考图按清单顺序传给 tela，首帧固定排第一位；产物用 `copyIntoGame` 拷进作品 `media/` 并直接写回节点 `media`（视频带真实 `durationMs`），返回新 story / 校验 / 素材清单。
- `server/interactive.mjs`：节点白名单加 `promptRefs`（最多 8 张，顺序即 `<Picture 1..N>`）。
- `src/views/InteractiveView.tsx`：检查器「画面」区改成生产式面板——工具条（画幅 · 画面类型 · 提示词字数 → 投给模型 · 时长 3–15 秒 · 出定帧 / 出片）、大提示词框、参考图清单（chip 可摘、从作品素材加图）、首帧选择、生成耗时回执；原来的「挂已有素材 / 片源路径 / 片长」挪到下面「或者直接挂已有素材」，导入来的片源照样能换。出片期间按钮锁住并提示「本机 tela 在出片，几分钟一条」。
- `src/api.ts`：`interactiveGames.generateNode`；`src/types.ts`：`IStoryNode.promptRefs`。
- `src/interactive.css`：`.iv-gen-*` 全套（工具条、提示词框、参考图 chip、首帧行、回执条）。
- 实测：16:9 / 110 字提示词，定帧 47.8 秒；3 秒片从点下到挂好 84.6 秒，预览直接能放。
- `docs/互动影游.md`：新增第五节「画面生成（和短剧视频生产一个口径）」，接口表补 generate；截图 `26-画面生成-生产式面板.png`。

## 未发布 — 2026-12-22（上一轮）

**完整策划文档现在能认出「节点玩法」和「分镜提示词」**（此前玩法被当成普通文字、提示词混进画面描述后还会被 600 字截断）

- `server/ingest.mjs`：新增 `GAMEPLAY_LINE`（玩法 / 关卡玩法 / 交互形式 / 核心机制…）、`PROMPT_LINE`（分镜提示词 / 画面提示词 / 出图提示词…）、`FIELD_KEY_LINE`（提示词到下一个字段名为止）与 `detectGameplay()`。玩法按关键词 + 秒数判成 QTE / 探索 / 解谜，QTE 直接落成真节点并自动配时限（1–30 秒夹紧，默认 8 秒）与「超时去向」；探索 / 解谜先记在节点 `gameplay` 字段（空热点会卡死试玩）。提示词单独收集，支持跨行，上限 6000 字。画面描述上限 600 → 900。
- `server/interactive.mjs`：`normalizeStory` 白名单补 `prompt` / `gameplay`，否则存盘时会被丢掉。
- `server/games.mjs`：分析摘要多报「N 关有玩法 / M 段提示词」，预览行带玩法类型与提示词片段；提示文案点明几关 QTE 已生效、几关等补热点。
- `src/views/InteractiveFileDialog.tsx`：分析卡片数字行加「· 4 关有玩法 · 3 段提示词」，每关预览带【限时 QTE / 移动探索 / 道具解谜】【提示词】标签。
- `src/views/InteractiveView.tsx`：检查器「画面」区新增「文档里写的玩法」黄条 + 「按玩法做成探索 / 解谜节点」按钮（一键切类型、塞一个居中热点、出口接下一关），以及独立的「分镜提示词（出图 / 出片用）」多行框 + 「复制提示词」。
- `src/types.ts`：`IStoryNode` 加 `prompt` / `gameplay`，分析摘要类型加 `gameplay` / `qte` / `prompts` 与预览的 `play` / `prompt`。
- `docs/互动影游.md`：策划文档抽取表补玩法与提示词两行，新增「玩法与提示词在编辑器里长什么样」小节；截图 `24-分析卡片-玩法与提示词.png`。

## 未发布 — 2026-12-22

**点进作品后，资产库 / 分镜编辑台跟着切到作品**（此前点作品卡只换了编辑器，另外两个页还挂着上一部短剧的数据）

- `src/App.tsx`：新增作品上下文。顶栏显示 `/ 互动影游 / 作品名` 并多一个「回短剧项目」；作品上下文下隐藏「打开文件夹 / 导出 zip」（那两个走的是短剧项目 id），3D 导演台 / 生产台 / 创作流程改为一句话说明 + 两个出口，不再显示别的项目的数据。新增 `gameFocus`，从节点表点进编辑器时直接选中那一个节点。
- `src/views/GameNodesView.tsx`（新）：作品的「分镜编辑台」。作品没有章和镜，分镜就是节点树 —— 列成 # / 场 / 节点·台词 / 类型 / 选项数 / 片源，起点与结局带标记，可按「全部 / 有抉择 / 结局」筛，点一行跳编辑器并选中。
- `src/views/GameAssetsView.tsx`（新）：作品的「资产库」。作品概况 + 本作品片源网格 + 「节点片源挂载」清单（哪个节点挂了哪个文件，点了直接跳过去）；没片源时给「去编辑器导入分镜」的引导，而不是一句空的 0。
- `src/views/InteractiveMediaShelf.tsx`：加 `lockTo`（只列某一件作品、默认展开、隐藏 chip、分组头改「片源」）；锁定态下视频直接用 `<video preload="metadata">` 取一帧当封面。
- `src/views/InteractiveView.tsx`：加 `focusNodeId`，加载完成后校验节点是否存在再选中，不存在则退回起点。
- `src/interactive-hub.css`：`.gx-*` 全套（表头/列宽/省略/起点与结局徽标/挂载清单），窄窗口时表格横向滚动不破版。

## 未发布 — 2026-12-22

**设置里新增「工作台更新」：先跟 GitHub 对比，再决定怎么更新**

- `server/appupdate.mjs`（新）：读本机 `package.json` 版本 + git 提交（分支 / 短哈希 / 未提交改动，自动排除 `data/`、`dist/`、`release/` 这类本机产物），拉 GitHub 最新 Release（`api.github.com` 不通就走 `ghfast.top` / `gh-proxy.com`），再 `git fetch` 跟 `origin/<分支>` 比提交与变更文件，5 条接口挂在 `/api/app/update` 下。
- 两条更新通道：**安装版**下 Release 里的 `Setup.exe`（断点续传、按体积校验、`data/updates/` 落盘，下载完只拉起 NSIS 向导，装完重开工作台）；**源码版**走 `git pull --ff-only` → 依赖变了才 `npm install` → 前端变了才 `npm run build`，有未提交改动直接拒绝，免得冲掉正在写的东西。
- `src/views/SettingsDialog.tsx`：设置新增第一个 tab「工作台更新」，显示本机版本 / 安装版还是源码版 / 提交、GitHub 最新版本与发布时间、落后几个提交（列前 6 条提交）、未提交改动清单，带下载进度、日志和失败原因，还能展开看发布说明。
- `src/App.tsx`：启动时对一次 GitHub，有新版只在左下「设置」按钮上点个亮（每 30 分钟复查一次），不弹窗打断干活。

## 未发布 — 2026-12-21

**互动影游改成独立入口：跟短剧项目解耦**

- 互动影游不再挂在「项目 / 章 / 镜头」下面：新增独立作品库，一件作品 = 自己的剧情 + 自己的素材库，数据在 `data/interactive/<gid>/`（`game.json` / `story.json` / `media/`），跟短剧项目并存但互不依赖。
- `server/games.mjs`（新）：作品 CRUD、连素材整份复制、从短剧导入分镜、同步片源、排版、作品素材静态服务、试玩页、离线包导出，13 条接口挂在 `/api/interactive` 下；媒体走 `/interactive-media/<gid>/<rel>`。
- 短剧降级为素材来源：「导入分镜」选项目 + 口径（重建整部 / 接在后面）+ 片源版本（自动 / 预览 / 成片 / 超分），片源**复制**进作品自己的 `media/shots/`，文件名带 `章-镜-镜头名`，同名不同内容自动加序号不覆盖；节点保留 `shotId/chapterId/sourceProjectId` 以便「同步片源」重新取最新出片。
- `src/views/InteractiveHubView.tsx`（新）：作品库列表（封面 / 简介 / 节点·选项·结局数 / 总时长 / 修改时间）、新建、编辑、试玩、复制、删除。
- 编辑器改绑作品：`InteractiveView` 从 `project` 换成 `game`，「生成骨架」换成「导入分镜」弹窗，片源下拉从「项目里的镜头」换成「作品里的素材」（带体积），左上「‹ 作品」回列表。
- 导航 rail 的「互动影游」不再要求先选项目（加进 standalone），没项目也能直接进作品库。
- 早期挂在项目下的 `/api/projects/:id/interactive` 保留但不再出现在 UI 上，只为兼容 `data/projects/<pid>/interactive/` 里的旧数据。

**互动影游：把 OpenTV 的互动影游搬进 H3**

- 新增导航 tab「互动影游（分支剧情 / 多结局 / 离线网页包）」：一把项目里的镜头变成可点着玩的互动影游，不用另外渲染。
- `server/interactive.mjs`（新）：story 读写与容错清洗、校验、统计、按分镜建骨架（时长走 ffprobe）、层级自动排版、试玩页、离线包导出，7 条接口挂在 `/api/projects/:id/interactive` 下；数据单独存 `data/projects/<pid>/interactive/story.json`，不跟着 project.json 每次重写。
- `public/interactive/player.js` + `player.css`（新）：在线试玩与导出包**共用同一份播放器**——标题页、字幕、选项（条件锁 / 隐藏路线 / 只能选一次）、QTE 倒计时、移动探索（WASD / 点击行走 / 热点靠近提示 / 空格确认）、道具拖拽（指针拖拽 + 点选两步）、五类结局卡、剧情树覆盖层、localStorage 存档与结局解锁、回上次选择。
- `src/views/InteractiveView.tsx`（新）：SVG 贝塞尔连线画布（按出口类型分色、节点拖拽、平移缩放、`适应` 一屏看全）、生成骨架 / 同步片源 / 自动排版 / 校验 / 导出 / 试玩浮层，右侧检查器四个 tab（节点、变量·道具、结局、校验）。
- 导出包结构：`index.html`（内嵌 story）、`player.js`、`player.css`、`story.json`、`assets/001-xxx.mp4`、`README.txt`；在线是 `/media/<pid>/<rel>`，导出时改写成 `./assets/...`，播放器不用改。
- 修：手写/导入的 story 没有坐标时所有节点叠在一点——服务端读到「全部同坐标」会自动按层级排一次。
- 修：编辑器时长输入改成 0.05 步长并保留两位小数，3.75 秒不会再显示成 3.8。
- 修：结局卡上残留的「跳过 ›」按钮、选项挡住台词条、道具托盘压住字幕、剧情树半透明漏底与节点挤在一起——一并处理。
- 修：探索行走除了 `requestAnimationFrame` 再加定时器兜底，动画/渲染被浏览器节流时也能走；入场动画改成只做位移不做透明度，避免被节流时内容停在透明态。

## 未发布 — 2026-12-22

**互动影游：作品和作品素材在项目管理 / 素材管理里也能看到**

- 项目管理（创作流程第一屏）的项目卡片末尾接着排「互动影游」卡片：画幅角标、节点 / 选项 / 结局数、最后修改时间，点卡片直接进这件作品的编辑器；卡片下面有「去作品库新建 / 从文件建」。
- 新增 `GET /api/interactive/media`：汇总所有作品的素材（按作品分组，带 `kind`），供界面罗列。
- 新增「互动影游素材」折叠区，放在项目管理底部和素材管理（资产库）页顶部：显示「N 个 · M 件作品 · 多大」，按作品分组，图片出缩略图、视频标类型给文件名和体积，点开看原文件；chip 可按作品筛选，作品名可点进编辑器，右上「刷新」重扫目录。
- 没选短剧项目时，「素材管理」不再只显示「还没有选项目」，而是直接列出互动影游素材。

**互动影游：策划文档的抉择识别全了（11 关 11 个抉择全部认出）**

- 修：`是否X——A则…，B则…` 写法里单字动作（「抢则…」「接则…」「交则…」）被「标签至少 2 字」的过滤丢掉，导致整关只剩 1 个方向、被判成「没写核心抉择」。11 关里 8 关因此被补了「继续 / 另一条路」。
- `splitChoiceLabels` 重写：允许多字/单字动作；只写清一个方向时用「不X / X」补出相反那条路（掉包 → 不掉包，不抢 → 抢）。
- 选项文案改成「动作（结果）」：`抢（暴露自己在场）`、`上交（牵连无辜）`，结果来自破折号后「则…」的后果；截断时不会把引号切一半。
- `核心抉择` 行识别放宽：支持 `核心抉择（三选一）：`、`核心抉择 —— …` 这类写法。
- 实测《8624》策划文档：11 关 / 11 个抉择 / 5 结局，生成 41 节点 / 13 个选择节点，「8 关没写到核心抉择」的警告不再出现。

**互动影游：策划文档也能出框架（不再把立项文档切成散文段）**

- 新增文档类型判定 `isDesignDoc`：有 `关卡N` / `第N关` 标题 ≥3、含「关卡设计 / 结局清单 / 抉择 / 判定逻辑」这类策划词、且几乎没对白 → 判为**策划文档（立项级）**，走 `parseDesign`；否则按剧本切。
- `parseDesign`：关卡标题 → 剧情节点（钩子 / 碎片 / 代价原文进「画面描述」）；`核心抉择：A / B / C` 与 `核心抉择：是否X——做则…，不做则…` 两种写法都能拆成选项（破折号后按分句取「则」前的动词）；`结局清单` 表格或 `结局A：…` 列表 → 多结局，类型按名字判（真结局 / 悬案死胡同 / 隐藏 / 普通）。
- `buildStory` 支持 `endingSpecs`：多结局时自动插「结局判定 · 走到哪一条」节点，把结局挂成选项（上限 4 个，超出的再挂一层「还有 N 个结局」）。
- 关卡没写核心抉择时补「继续（原主线）/ 另一条路（待补）」，并在警告里写明补了几关；最后一关后面接结局判定，不再重复加一层选项。
- 修：markdown 的 `#` / `## 1.2 产品定位` 曾被当成「场次标记」，一份立项策划文档被切成 43 段线性节点（0 选项 / 1 结局）——现在章节标题只有写了「场 / 幕」才算分场。
- analysis 新增 `design: {levels, branches, endings}`，上传统计显示「N 关 · M 个抉择点 · K 个结局」，不再显示「0 句台词 · 0 个选项」。
- 实测：《8624》策划文档 → 11 关 / 5 结局 / 31 节点 / 26 选项；剧本、字幕、分镜表仍走原切法（2 场 2 选项 / 1 场 / 4 镜）。

**互动影游：上传项目文件，自动分析成剧情骨架**

- `server/ingest.mjs`（新）：不引第三方库，自己解 zip 读 XML——`docx` 抽 `word/document.xml` 文本、`xlsx` 读 `xl/sharedStrings.xml` + `xl/worksheets/sheetN.xml` 按 A1 坐标对齐；另有 `csv`（引号感知、自动判 `\t` `,` `;` `|`）、`srt` / `vtt`、`txt` / `md`，以及 `json`（含 `nodes+startNodeId` 当 story、含 `chapters` 当 project）。编码 UTF-8 优先，出现替换字符再按 gb18030 兜底。
- 结构分析：场次标记（`第N集` / `场N` / `场景` / `SCENE` / `INT.` / `EXT.` / `#` / `N.`）、元信息行（时间地点景别，外加日期 / 金额 / 联系人 / 工期 / 甲方乙方 / 报价等业务字段）、`角色：台词` 说话人、旁白 / 画外音 / OS / VO、以及 `A.` `①` `选项1` `分支A` 这类并列选项行；分镜表按表头映射（镜号 / 场次 / 时长 / 画面 / 台词 / 角色 / 景别 / 标题），认不出表头就按「镜号 / 画面 / 台词」硬解并给警告。
- 三档分支策略：`auto`（按文件里的选项行造真分支，每个选项挂一个「〈待补分支〉」节点再接回主线）、`linear`、`checkpoint`（每 N 场埋一个「继续 / 另一条路」的选择点）。
- `server/games.mjs` 新增三条接口：`POST /api/interactive/analyze`（只分析不落盘）、`POST /api/interactive/games/from-file`（上传即建作品）、`POST /api/interactive/games/:gid/import-file`（追加进现有作品，`replace` / `append`）；multer 内存上传，文件名 latin1→UTF-8 还原中文。
- 追加会把新节点插在「原来指向结局的那个节点」与结局之间，编号按已有最大号顺延、结局跟着重编；找不到明确尾巴就接在无出口节点后面。中途失败先在内存拼好再建作品，保存剧情失败则回滚删掉刚建的空壳。
- 前端：新增 `src/views/InteractiveFileDialog.tsx`（拖拽 / 选文件 → 自动分析 → 识别类型 + 场·台词·选项数 + 角色 + 警告 + 前 6 场预览 → 作品名 / 画幅 / 导进口径 / 分支策略 → 提交），作品库顶部加「从文件建作品」，编辑器「导入分镜」弹窗底部加「没有分镜？上传剧本 / 分镜表」入口。
- 节点新增 `note`（画面描述）：从文件带进来的原文（时间 / 地点 / 动作）存这里，检查器里可看可改；`normalizeStory` 之前会剥掉未登记字段，一并保留。
- 修：分镜表「台词」列自带 `角色：台词` 前缀、又填了「角色」列时，生成出「老周：老周：……」，现在解析时拆掉前缀当说话人，拼台词也不再重复加。
- 修：报价单类文档里「报价日期：…」这类行被当成台词——扩了元信息关键词表。
- 实测：剧本文本 2 场 4 句 2 选项 → `auto` 5 节点 / 2 选项 / 0 error；`checkpoint(2)` 4 节点；24KB Word 报价单抽出 1658 字 15 场；真实 Excel 分镜归并表 592 行建出 592 场、试玩页 200、导出 zip 正常；空文件返回「这个文件里没读到剧情内容」且不留作品；追加后链路 `04 → 05(新) → 06 → 07(结局)` 正确。

**语音合成接入 VoiceStudio 服务**

- 新增第三个试音引擎 `voicestudio`：工作台的「声音素材库」直接调机上的 VoiceStudio 后端（`http://127.0.0.1:3900`，OpenAI 兼容 `POST /v1/audio/speech`），音色用 VoiceStudio 里建的音色档案，语速跟资产档位映射。新增 `server/voicestudio.mjs` 与 `GET /api/voicestudio/status`、`GET /api/voicestudio/voices`。
- 引擎选择顺序改为 `voicestudio → cosy → spark`（不传 engine 时的自动挑法）；角色选过的音色存进 `asset.voice.vsVoice`，下次默认沿用。
- 资产详情页引擎下拉变成三档，选 VoiceStudio 时多一个音色档案下拉；样音会标出引擎与音色档案名。
- 实测：冷启一句 2.7 秒台词 41 秒（含 OmniVoice 进显存），热态 2.6 秒台词 2.3 秒出；VoiceStudio 没开时自动退回 CosyVoice / Spark。

**设置里能罗列 AI 副驾、删掉不要的**

- 设置 · AI 副驾页新增副驾列表：一条一行，标出在线 / 断开、pid、工具数、最后心跳，内置通道（直连模型 / 豆包）标「内置」不可删。
- 「删除」把那条从列表里屏蔽：`agent-link.json` 里记 `hidden.keys` / `hidden.names`（同名的一批 pid 一起屏蔽），已报到的记录同时清掉；被删的客户端之后再来心跳也直接忽略，列表不会自己长回来。
- 新增 `POST /api/agent/clients/hide`、`POST /api/agent/clients/unhide`；列表右上「取消屏蔽」可以放回来（下次接入才重新出现）。黑名单只留最近 30 条。
- `agentdoc.status()` 自带隐藏过滤，副驾面板下拉与顶栏接入状态跟着同一份数据走；设置里删完立即回灌 `App` 的 link 状态。
- 豆包 / 直连模型不管是从哪条路径报到的，都按内置处理，避免误删后对话通道还在、列表里却看不到。

**图像视图支持图生视频**

- 图像视图拆成「出图 / 改图」与「图生视频」两种模式，同一个页面里垫一张图当首帧就能直接出片，不用再进项目建镜头。
- 新增 `POST /api/gen/video`（同步等渲染）：`refs` 第一张当首帧、后面最多 3 张当人物/场景参考，`seconds` 3–15 秒按内容给，`aspect` 缺省跟首帧走；产物 `vid_*.mp4` 落 `data/out`，与出图共用 `/api/gen/file/:file`。
- `server/gen.mjs` 新增 `video()`：走 tela 的 `/v1/videos`，采样器默认 lcm 4 步（euler 回落到 25 步），片长经 `tela.framesFor()` 就近取档，返回真实片长与渲染耗时。
- 前端：首帧图自动纠正画幅（竖图不会被压成横片）、上传图先缩到长边 1600 再发（请求体不爆）、出片过程带已等秒数；产出区任何一张图悬停即可「做成视频」，视频格子悬停自动试播、点击看片。
- `GET /api/gen/library` 现在连 `mp4` 一起返回，并带 `kind`（`image` / `video`），产出区按「出片历史 / 出图历史」分栏。
- 产出区加了「打开文件夹」：新增 `POST /api/gen/reveal`，不带 `file` 直接打开 `data/out`，带 `file` 就用 `explorer /select,` 在目录里把那个文件选亮（路径只允许落在 `data/out` 内）；每格右上角和看片弹窗里都能直接定位文件。

## 未发布 — 2026-12-20

**素材的声音生成接入 VoiceStudio**

- 资产（素材）里的「声音素材库」现在可选用 VoiceStudio 的 CosyVoice3-0.5B 出试音：`POST /api/projects/:id/assets/:aid/sound` 新增 `engine`（`cosy` / `spark`），不传时按可用性自动选（VoiceStudio 装好就走它，否则退回 Spark-TTS）。
- 四个档位（性别 / 年龄 / 音高 / 语速）加音色描述会拼成自然语言指令喂给 CosyVoice，语速档位映射成 `speed`（慢 0.9 / 自然 1.0 / 快 1.12）；资产上已设参考音时，自动拿那段 wav 走零样本克隆，克隆结果音色随参考音。
- 试音产物直接落进该资产自己的目录（`data/projects/<pid>/assets/<aid>/snd_*.wav`），照样能「设为参考音」，出片时给 H3 用。
- 资产详情页加了引擎选择与 VoiceStudio 状态提示，声音列表标出「VoiceStudio / 克隆」；`server/cosy.mjs` 的 `speak()` 支持指定 `outPath`，并新增 `candidates()` / `instructFromVoice()`。
- **修「设了男声却出女声」**：CosyVoice3 无内置音色，不垫参考音时一律落到权重自带的女声提示音（实测 267 Hz），指令改不了性别。现在没设参考音时按 `性别-年龄-音高` 用 Spark-TTS 现造底声并缓存到 `data/voice-bases/`（实测男声底声 107 Hz、输出 102 Hz），Spark 缺失才按性别退回自带男/女提示音；样音上标「克隆 / 底声 / 示例音」，接口返回 `refSource` 与 `baseVoice`。

**tela 0.5.24/0.5.25 的新加速开关接通**

- `.tela/config.json` 新增 `stepCache` / `spectral` / `videoCodec` / `videoPreset` 四项，`server/tela.mjs` 起 daemon 时按值拼 `--step-cache` / `--spectral` / `--video-codec` / `--video-preset`；默认 `liteca` + `off` + `auto`，等于不开也能跑，开了才进命令行。
- `liteca` 只在「≥10 步 + 确定性采样器（euler / dpmpp_2m / res_multistep / piflow）」生效，6 步 Pika、lcm、SDE 系列由 tela 自动跳过，所以快档不受影响；25 步 Base H3 才是它的收益区（作者实测 DiT 1.7–1.9 倍）。
- 新增 `GET/POST /api/tela/runtime`：白名单校验后写回 `.tela/config.json`，并停掉旧 daemon，下次出片按新参数重起。
- 设置 · 模型服务里加「加速」一行：采样缓存 / spectral / 编码器三个下拉 + 「应用（重启引擎）」，会二次确认正在渲染的任务会失败。
- 模型清单补上 RefVSR 的一对权重（`latent_upscale_models/upsampler.safetensors`、`loras/adapter.safetensors`，「更新并补齐模型」能识别缺失并下载）。
- 超分接上 RefVSR：`tela.upscale()` 收到 `upscaler: "refvsr"` 时走 `refvsrUpscale()` ——`--canvas 源片 + --latent-upscaler upsampler:x2 + --lora adapter:1.0:branch + --audio 源片`，基座固定 `Ref2VA int8`（RefVSR 只挂 Ref2VA）。分镜台超分按钮旁加了 RelayVSR 2× / RefVSR 2K 下拉。
- 坑：适配器 LoRA 不能挂 `:ref`，本机 int8_convrot 基座上 416 个张量一个都匹配不上（`0 adapter tensors matched`），必须 `:branch`（208 组因子对）。已实测：480×272 · 22 帧 → 960×544，58.7 s，音轨保留。

**tela 引擎升级到 0.5.26**

- 包：`tela-windows-x86_64-cu134.zip`（463 MB，SHA-256 与官方 `2c7bd3c4…3fd8e` 一致），本机驱动 621.24 / RTX 5060 Ti (sm_120) 走 cu134 分支。
- 旧的 `bin` / `lib` / `assets` / `presets` / `include` 整体备份成 `*.v0.5.25`，可随时回滚。
- 新增 `idleUnloadSec` 配置（默认 0 = 不卸），起 daemon 时按 `atLeast("0.5.26")` 决定要不要传 `--idle-unload-seconds`——老引擎不认这个参数会直接起不来。当前配置为 180 秒。
- `runtimeConfig()` / `status()` 增加 `version` / `idleUnloadSec`，设置面板底部显示当前引擎版本。
- 冷启实测：`tela v0.5.26 ready in 26.5 s`，`int8.base.mma_fp8.mma_fp8`，5 帧 736×416 冒烟出片通过（`weight_spill reason=tight_host_ram`，主机内存偏紧时会走 NVMe 流式，加载 35.8 s）。

## v2.0.0 — 2026-12-16

AI 副驾重做 + 剧本创作流程 + 技能包体系 + 翻译/分镜体验升级 + Windows 桌面安装包。

**AI 副驾（不再自带模型配置）**

- 去掉「设置」里自配的 OpenAI 兼容接口，右侧 AI 副驾的对话统一交给当前接入的 agent 执行：支持 DSH（自动拉起无头模式）与豆包桌面端桥接，并保留任意支持 MCP 的 agent 接入说明。
- 新增 `server/agentchat.mjs`、`server/doubao.mjs`、`server/doubao_bridge.ps1`；MCP 工具表与接入说明同源（`server/agentdoc.mjs`）。
- 右侧副驾面板恢复，带接入状态、agent 选择、当前镜头上下文芯片；发送时自动带入当前选中的分镜 / 资产范围。
- 改动改为「先生成预览 → 点『应用』才写入」：分镜提示词与资产字段均可预览对比，应用后左侧立即刷新；预览期间服务端禁用直接写入工具。
- 豆包桥改为后台驱动窗口输入与轨迹回读，长文本分块粘贴、输入校验、不抢占焦点；增加运行锁、超时和明确错误提示。
- 接入状态与引导修复：状态心跳、历史接入不卡「断开」、连接引导可关闭。

**翻译**

- 恢复「翻译成英文」：统一走当前 AI 副驾按 H3 官方提示词规则改写，先预览后应用，批量翻译同样走预览流程。
- `<d>` 台词与旁白保留中文原文（占位符保护 + 译后校验），不再把旁白转述翻成英文；修复译文乱码、只翻一半、占位符残留等问题。
- 英文版写入 `promptEn` / `promptEnSrc`，一键切换英文出片。

**创作流程与技能包**

- 新增「创作流程」栏目：导入剧本，按「选题 → 创作大纲 → 分集剧本 → 审核」四步生成与修改，支持项目速览、单集查看和导入到分镜台。
- 新增技能包体系：内置导演大师 80 个 skill 原文与 15 个 AI 环节槽位（选题、大纲、剧本、审核、分镜表、分镜提示词、资产分析/补全等），可在「技能包」栏目换绑、还原或直接编辑模板。
- 新增 `server/storyline.mjs`、`server/storyboard.mjs`、`server/skillpack.mjs` 与 `server/skills/`（chain + pack）。

**分镜、资产与出片**

- 分镜词引用修复：新增/移除参考图时自动补齐正文里的 `<Picture N>` 引用，不再出现「加入新图后其余图不显示」。
- 参考图编号归一（`server/refplan.mjs`）；`<Picture N>` / `<Audio N>` 引用与参考图清单、断链提示、旁白/台词 `<d>` 结构统一校验。
- 资产库新增「定妆 · 人设卡」能力：智能分析、补全信息、无图出定妆图、复制资产（`server/assetshelf.mjs`）。
- 试音改为本机 Spark-TTS 常驻 worker（`server/tts.mjs` + `server/spark_worker.py`），空闲自动释放显存。
- 引擎统一到 tela：移除 ComfyUI 工作流、参数绑定与引擎切换链路；出片 / 出图 / 超分全部走本机 tela。设置里的「模型服务」可检查本机 tela、按 GPU 自动匹配并下载缺失模型。
- 任务队列落盘，服务重启后自动接回未完成任务；生成失败展示明确原因。

**桌面端与发布**

- 新增 Electron 桌面端（`electron/main.mjs`）：单窗口启动、动态空闲端口、生产模式直接托管前端；安装包用 NSIS 生成，附带启动器。
- 一键启动脚本、自检与 README 按 v2.0.0 更新；`.gitignore` 忽略 `release/`、`.tts/`、`ab-listen/` 与本地调试脚本。

## v1.1.0 — 2026-12-07

双引擎 + 素材画布：tela 专跑 H3 视频，ComfyUI 管图/超分/试音，素材能在画布上二次创作。

- 新增第二引擎 tela（`server/tela.mjs`）：H3 视频专用，比 ComfyUI 快 2–3 倍，但要独占显存。接口 `GET /api/tela/status`、`POST /api/tela/free`（把显存吐回来）。tela 只读状态、不预先拉起，选它出片时才热起 daemon。
- 新增「引擎模式」一键切（顶栏，`POST /api/engine/mode`）：切 tela 先把 ComfyUI 连进程带端口停干净（`engine.stopAny()`，外部实例按 `netstat` 找 PID 再 `taskkill`）再后台预热 tela；切回先让 tela 释放显存再拉起 ComfyUI。模式落 `data/engine-mode.json`，重启后沿用。
- 新增素材画布（`src/views/AssetsCanvas.tsx` + `src/assetsCanvas.css`）：角色 / 场景 / 道具按类型排成可拖拽画布，能向上下左右延展画布、就地写二次创作要求。
- 新增通用图生图（`server/i2i.mjs` + 内置工作流 `h3desk-i2i-qwen`）：一张参考图 + 一句改写要求出一张新图（512–1664，16 对齐），画布的「位置延展 / 二次创作」都走它；接口 `POST /api/projects/:id/assets/:aid/img2img`，产物存成资产新变体，不覆盖母版。
- 资产落盘抽成 `server/assets.mjs`：HTTP 路由与 MCP 共用一份命名与落盘逻辑（单文件 64MB、单次 200 个）。MCP 新增 `asset_list`、`asset_add`（一次给一批路径或链接，按 sha1 去重，断了直接重试）。
- 角色卡新增三视图（内置工作流 `charcard-three-minimax`，MiniMax H3 Image，和 tela 展示页那张工作室角色卡同一套模型）：横排三联「正面去头身体 / 180° 背面去头身体 / 正面脸特写」，左右两格不画头只定比例与服装；默认 4608×3072（约 3 分钟），可降到 3840×2560 / 3072×2048 / 2304×1536。四视图仍走 `charcard-fourref`（Qwen-Image 2.1）。造型室下拉可选三视图 / 四视图，尺寸档位与 `server/portrait.mjs` 的 `THREE_VIEW_SIZES` 对齐。
- 新增设置面板（`src/views/WorkflowSettings.tsx`）：翻译接口与工作流参数绑定集中到一处，可把「提示词 / 宽 / 高 / 帧数 / 采样步数 / 首帧图 / 输出前缀」指到工作流里具体的节点字段；映射用 `PATCH /api/workflows/:key` 保存。
- 分镜台：分镜词改成 contenteditable，`<Picture N>` / `<Audio N>` 在正文里就地渲染成缩略图 chip，底层仍是纯文本（存库、翻译、出片都不变）；预览下方新增「本镜素材」条（图 + 音色，拖卡片到分镜词插号，× 只从这一镜摘掉不删资产），并把「缺图 / 正文引用了但没入清单 / 清单里有但资产库没有」三种断链都标出来；加图弹窗支持从电脑导入并直接加进本镜。
- 分镜台出片失败不再只给一句「已排队」：镜头和预览区直接写明上一次失败原因；可以取消正在跑的任务（tela 掐 daemon，ComfyUI 发中断）；一键预览会按当前引擎模式走 tela 或对应 ComfyUI 工作流。
- 服务断开可见：App 加心跳探测 + SSE `open` 对账，服务进程没了就把「运行中」标成「已断开 · 生产已中止」，不再永远挂着；服务重启后没跑完的任务自动接回队列并提示一次。断线重连时顺手对一次项目产物的账。
- ComfyUI 报错不再只有一句「Prompt outputs failed validation」：把 `node_errors` 里的节点、输入和原因一起带出来；`comfy.history` 支持自定义超时（大尺寸采样时 HTTP 长时间不应答，8 秒默认超时会误判失败），角色卡生成超时放宽到 20 分钟，并加引擎存活探测——连续查不到又探不到引擎就直说「多半是尺寸太大爆显存」。
- `comfy.free()`（换引擎前卸模型、还显存）与 `comfy.hasInputFile()`（只读 1 字节判断 ComfyUI 里有没有这张图）。
- 翻译：译稿把源稿的「参考图清单」整行吞掉时自动补回，避免图号断掉导致这一镜一张参考图都投不进去。
- 清理：`pruneMissingMedia` 把生产台合并出来的项目级成片（`project.merges`）也纳入缺失文件清理。
- 仓库：`.gitignore` 补 `.tmp/`、`_probe.json` 与本机私人的 `御米油*` 工程 / 分镜文档；修复末尾那条被写坏编码的 tela 注释。

## v1.0.8 — 2026-12-01

造型室收口：只留一条。

- 删除 `h3-sixview-16step`（不吃原图、提示词内置古风人物，脸会漂）、`charcard-qwen-api`（不吃原图）、`charcard-qwen-ref`（版式是四格双帧，不是正脸+后脑）。
- 造型室的工作流下拉改成只列造型类（`charcard-fourref` 一条），不再把分段/超分/试音和一堆导入件都塞进来。
- 选中四视图角色卡时不再显示「出图张数 / 造型提示词 / state_json / 变体标签 / 生成」这些不适用的控件，只留「用原图出四视图」。

## v1.0.7 — 2026-12-01

分镜台的「本镜的声音」修好：资产库传了参考音，这里一定能看到、能加。

- 解析重写：原来只认 `<Audio N>=角色名` 一种写法，`<Audio 1> 是 林澈 的音色参考`、`<Audio 1> 是 <Subject 1> 的音色参考`、`<Audio 1>: reference - …` 都读不出来（还会把 `reference` 当人名）。
  - 现在按行打分选最佳声明行（参考图清单那行会降权），再从行内找角色名；认不出名字时用 `<Subject N>` → `<Picture M>` → 参考图清单 → 资产 这条链兜底。
  - 名字匹配加了归一化（`R01_妈妈` = `妈妈`），且只认「角色」类型，避免把场景名当成人。
- 新增「已绑参考音、这镜还没用」的角色快捷按钮：点一下就把 `<Audio N>` 声明补进这一镜；一镜里还没有任何配音声明时，会提示 H3 会自己现编声音。

## v1.0.6 — 2026-12-01

造型室的「四视图」改成**一张图四格**：正脸头肩 / 后脑头肩 / 无头身体正面 / 无头身体背面。

- 新增内置工作流 `charcard-fourref`：Qwen-Image 2.1 图生图，原照片当 `<Picture 1>`，版式（2×2，格子内容与去头规则）直接写在提示词里。
  - 之前两条路子都不对：H3 的 sheet 工作流不吃原图（脸靠文字重画，会漂）；角色卡的插件版式是六格 / 三列，关掉两格后版式文字仍写「六格」，模型会画成六格、下排被挤成只剩腿。
- 新接口 `POST /api/projects/:id/assets/:aid/fourview`（原图取「本次上传 > 选中变体 > 封面」），产物存成一个变体，约 1–3 分钟（实测 86 秒 / 1920×1280）。
- 界面：造型室「用原图出四视图角色卡（一张图四格）」按钮，说明四格内容与「下面两格故意不画头」的原因。
- 旧的四张分开出图接口（`/views`）保留但界面不再走，避免老数据以后打不开。

## v1.0.5 — 2026-12-01

启动自检：缺模型、缺节点、缺 ffmpeg、翻译没配，开机就告诉你，还给下载位置。

- 新增 `server/precheck.mjs`，项：ComfyUI 连得上 / ffmpeg / ffprobe / 数据目录可写 / 翻译配置 / 内置工作流要的节点 / 内置工作流要的模型文件。
  - 节点与模型的判定不是猜的：拉 ComfyUI 的 `/object_info`，把每个内置工作流里写死的节点类型和「文件枚举」输入值（模型名、采样器等）逐条比对；缺的那个直接写出**该放哪个目录**（本机 ComfyUI 路径会在你能读到的位置给出）。
  - 「你正在用的工作流缺东西」算 error（会挡住出片），只是内置但没被项目引用的算 warn，不吓人。
  - 每个问题都写明「现在用到它的：<项目> · <槽位>」，并给临时解法（换成 `h3-sequence-api`）。
- `GET /api/precheck?refresh=1` 给界面用（缓存 2 分钟）；启动时也会跑一遍打到控制台。
- 界面：右上角新增「环境」按钮（通过显 ✓，不通过显项数）；启动后若有 error 会自动弹一次自检面板，面板里可「重新检查」、也可「连通过的也看」。
- 命令行：`npm run precheck`（等价 `node scripts/precheck.mjs`），有问题时退出码 1，方便放进脚本/CI。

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


## 2026-12-27 白骨-验证 按 8624 文档重建
- 清空 18 张素材与 25 镜提示词、删 5 个脏章节（备份 data/backup-purge-*）
- 按《8624》互动影游_分镜提示词.md 重建 11 关 + 5 结局：12 章 18 镜，段名独占行、六段齐全、<d>[Chinese]、16:9、时长=段长×24 帧
- 素材库重建 30 张卡（28 张文档卡 + 老杜/陈丽），暂无图
- 9 个角色绑参考音（本机无音色引擎，借用同机已有音色垫音，referenceSoundId 已设）
- 脚本：scripts/purge-baigu.mjs、import-baigu-8624.mjs、polish-baigu-import.mjs、bind-baigu-voices.mjs、check-baigu-import.mjs

## 2026-12-27 角色卡取景口径改成硬约束
- games.mjs 新增 ensureCharacterTail：角色卡提示词写入(updateAsset/createAsset)与出图(generateAssetImage)两处强制补回「头肩大特写（头顶到锁骨）·纯浅灰无缝背景·正面平视·右后侧边缘光·竖版9:16·写实质感·无字幕」，并清掉旧写法避免叠加
- index.mjs 项目素材 PATCH 同步强制
- 白骨-验证 9 张角色卡统一为 9:16 头肩口径；已同步安装版并重启实测：写入「全身站姿…」会被自动改回带口径

## 2026-12-27 角色卡出图改为三视图口径
- 角色卡默认直接出「横向三联三视图」3:2：左=正面无头身体、中=180°背面无头身体、右=正面头肩特写（头顶到锁骨），纯浅灰背景、棚拍柔光、格间细线、无文字
- games.mjs 新增 ensureCharacterCard（替代 ensureCharacterTail），createAsset/updateAsset/generateAssetImage 三处强制；ASPHECTS 增加 3:2
- index.mjs 项目素材 PATCH 同步；白骨-验证 9 张角色卡已切 3:2 三视图口径
- 已同步安装版并重启实测：写「头肩大特写…」或「全身…」都会被改回三视图口径
