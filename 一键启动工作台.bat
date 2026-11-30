@echo off
chcp 65001 >nul
setlocal
title 一键启动 ComfyUI + H3 导演工作台
set "COMFY_ROOT=D:\ComfyUI"
set "COMFY_URL=http://127.0.0.1:8188"
set "DESK_ROOT=D:\director"
set "DESK_URL=http://127.0.0.1:8787"
set "NODE=C:\PROGRA~1\nodejs\node.exe"
set "SYS=%SystemRoot%\System32"

echo ==========================================
echo   ComfyUI  +  H3 导演工作台   一键启动
echo ==========================================
echo.

rem ---------- 1. ComfyUI ----------
"%SYS%\netstat.exe" -ano | "%SYS%\findstr.exe" ":8188" | "%SYS%\findstr.exe" "LISTENING" >nul 2>&1
if not errorlevel 1 (
  echo [1/2] ComfyUI 已在运行，跳过。
) else (
  if not exist "%COMFY_ROOT%\venv\Scripts\python.exe" (
    echo [!] 缺少 %COMFY_ROOT%\venv\Scripts\python.exe ，跳过 ComfyUI。
  ) else (
    echo [1/2] 启动 ComfyUI，首次加载模型约 1-2 分钟 ...
    start "ComfyUI 8188" /min /d "%COMFY_ROOT%" cmd /c "set PYTORCH_ALLOC_CONF=expandable_segments:True&& venv\Scripts\python.exe -s main.py --fast-disk --reserve-vram 1 --port 8188"
  )
)

rem ---------- 2. 导演工作台 ----------
"%SYS%\netstat.exe" -ano | "%SYS%\findstr.exe" ":8787" | "%SYS%\findstr.exe" "LISTENING" >nul 2>&1
if not errorlevel 1 (
  echo [2/2] 导演工作台已在运行，跳过。
) else (
  if not exist "%NODE%" (
    echo [!] 缺少 %NODE% ，跳过导演工作台。
  ) else (
    echo [2/2] 启动导演工作台 ...
    start "H3 导演工作台 8787" /min /d "%DESK_ROOT%" cmd /c "%NODE% server/index.mjs --prod >> .run.log 2>&1"
  )
)

rem ---------- 3. 等工作台就绪再开浏览器 ----------
echo 等待工作台就绪，最多 40 秒 ...
powershell -NoProfile -Command "for($i=0;$i -lt 40;$i++){try{$r=Invoke-WebRequest '%DESK_URL%' -UseBasicParsing -TimeoutSec 2;if($r.StatusCode -eq 200){exit 0}}catch{};Start-Sleep -Milliseconds 1000};exit 1"
if errorlevel 1 (
  echo [!] 40 秒内没起来，请看 D:\director\.run.log 里的报错。
  echo.
  pause
  exit /b 1
)

echo 已就绪，打开浏览器。
start "" "%DESK_URL%"
echo.
echo 两个服务各在自己的最小化窗口里跑，关掉对应窗口即停止。
echo   ComfyUI    : %COMFY_URL%
echo   导演工作台 : %DESK_URL%
echo.
timeout /t 5 >nul
exit /b 0
