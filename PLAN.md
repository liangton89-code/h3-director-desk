# 彻底卸掉 ComfyUI（方案 A）

用户 2026-12-12 决定：先救试音，再全删。目标 = 工作台不再有任何 ComfyUI 代码/文件依赖，`D:\ComfyUI` 可整盘删除（释放约 296 GB），试音功能保留。

## 阶段一：救试音（把 Spark-TTS 挪出 D:\ComfyUI）
- [ ] 1. 复制 `D:\ComfyUI\venv` → `D:\director\.tts\venv`（4.71 GB）
- [ ] 2. 复制 `D:\ComfyUI\models\tts\Spark-TTS-0.5B` → `D:\director\.tts\models\Spark-TTS-0.5B`（3.75 GB）
- [ ] 3. 复制 `D:\ComfyUI\custom_nodes\comfyui-AICG3D\aicg3d_sparktts` → `D:\director\.tts\lib\aicg3d_sparktts`（5.2 MB）
- [ ] 4. 改 `server/tts.mjs`：PYTHON → `D:\director\.tts\venv\Scripts\python.exe`；模型默认路径 → `.tts\models\Spark-TTS-0.5B`
- [ ] 5. 改 `server/spark_worker.py`：`AICG3D_SPARK_TTS_MODEL` 默认值 + `sys.path` → `D:\director\.tts\lib`
- verify：`POST /api/projects/:id/assets/:aid/sound` 出 wav，且 `D:\ComfyUI` 改名后可复现

## 阶段二：摘代码依赖
- [ ] 6. 图生图 `server/i2i.mjs` → 改走 `tela.image({ refs: [stageInput(buffer)] })`，variant.source 改 `tela`
- [ ] 7. 造型室 `POST /assets/:aid/generate` → 去掉 ComfyUI 分支，复用 `makeCardSheet`（tela 三/四视图）
- [ ] 8. 工作流栏目下线：`/api/flows*` 路由 + `src/views/WorkflowsView.tsx` + 导航项
- [ ] 9. 引擎托管下线：`/api/engine*`、`/api/comfy/*` 路由 + `server/engine.mjs`
- [ ] 10. MCP 工具摘掉 `workflow_list` / `workflow_run` / `engine_status`
- [ ] 11. `server/precheck.mjs` 去掉 ComfyUI 检查项
- [ ] 12. `server/gen.mjs` 去掉 comfy 分支，只留 tela
- [ ] 13. `server/jobs.mjs`：确认 UI 只能选 `TELA_WORKFLOWS` 后，删掉 comfy 出片分支
- [ ] 14. 前端：comfy 状态灯、引擎选择器、COMFY_BYPASS_OFF 置灰、过期文案全清
- verify：`npm run build` 通过 + `/api/health` 无 comfy 字段 + 全仓 grep `comfy` 只剩历史注释

## 阶段三：删盘
- [ ] 15. 停掉外部 ComfyUI 进程
- [ ] 16. 删 `D:\ComfyUI`
- [ ] 17. `一键启动工作台.bat` 去掉拉起 ComfyUI 的那段
- verify：重启工作台 → 出片/出图/超分/四视图/试音 全通；`dir D:\ComfyUI` 不存在

## 已知坑
- `D:\ComfyUI\venv` 的 base python 是豆包 sandbox runtime（`pyvenv.cfg` 里写死），复制 venv 后仍依赖该 base 存在。
- `aicg3d_sparktts` 只 import `folder_paths`（在 `model_status.py` 的函数内、有 try 保护），不 import `comfy`，可独立。
- ComfyUI 当前正在跑（`owner=external`），复制 venv 时它在用；只读复制不受影响。

## 桌面安装包（2026-12-14 完成）
- 目标：H3 导演工作台打包为可安装 Windows exe，桌面窗口运行，不再浏览器打开。
- 已完成：`electron/main.mjs`（内嵌服务 + BrowserWindow，单端口 freePort，数据目录复用 D:\director\data 或 userData，引擎复用 D:\director\.tela/.tts）、`build/icon.ico`、package.json 的 main/desktop/dist:exe 与 electron-builder 配置（asar:false，白名单 files）。
- 产物：`D:\director\release\H3导演工作台-Setup-1.1.0.exe`（约 121 MB，未签名）；`release\win-unpacked\H3导演工作台.exe` 可直接运行。
- 验证：已实跑 unpacked 与静默安装后启动（窗口标题 H3 导演工作台，server 正常），静默卸载成功；数据/模型不打包，安装包不包含 data/.tela/.tts。
- 重新打包：`$env:PATH="C:\Program Files\nodejs;$env:PATH"; cd D:\director; npm run dist:exe`（组件下载可用 ELECTRON_MIRROR / ELECTRON_BUILDER_BINARIES_MIRROR 指向 npmmirror）。
