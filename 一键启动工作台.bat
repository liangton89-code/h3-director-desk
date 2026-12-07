@echo off
rem ==========================================================================
rem  一键启动：ComfyUI + H3 导演工作台
rem  这个脚本可以放在任何位置（跟着仓库走），路径全部相对自己算，不写死盘符。
rem  可选环境变量：
rem    COMFY_DIR   ComfyUI 目录（默认自动找：D:\ComfyUI / ..\ComfyUI / %USERPROFILE%\ComfyUI）
rem    PORT        工作台端口（默认 8787）
rem    HOST        监听地址（默认 127.0.0.1）
rem    COMFY_URL   ComfyUI 地址（默认 http://127.0.0.1:8188）
rem    H3DESK_NO_BROWSER=1  启动后不自动开浏览器（服务器/自检时用）
rem ==========================================================================
chcp 65001 >nul

rem ---------- 0. 隐身后台运行 ----------
rem  双击后先在一个隐藏窗口的 cmd 里重跑自己（带 --bg），原命令栏随即退出；
rem  两个服务挂在隐藏控制台上，不再有可见窗口。输出看 .run.log / .comfy.log。
if /i "%~1"=="--bg" goto :run

rem  vbs 只用 ASCII，脚本路径作为参数传进去（避免中文路径写进文件后编码错乱）
set "BOOTVBS=%TEMP%\h3desk-boot.vbs"
>"%BOOTVBS%" echo Set sh = CreateObject("WScript.Shell")
>>"%BOOTVBS%" echo sh.Run "cmd /d /c call """ ^& WScript.Arguments(0) ^& """ --bg", 0, False
%SystemRoot%\System32\wscript.exe //nologo "%BOOTVBS%" "%~f0"
del "%BOOTVBS%" >nul 2>&1
exit /b 0

:run
setlocal enabledelayedexpansion
title 一键启动 ComfyUI + H3 导演工作台

set "APP=%~dp0"
if "%APP:~-1%"=="\" set "APP=%APP:~0,-1%"
set "SYS=%SystemRoot%\System32"
set "SPAWN=start "" /min /d "%APP%" cmd /c"

if not defined PORT set "PORT=8787"
if not defined HOST set "HOST=127.0.0.1"
if not defined COMFY_URL set "COMFY_URL=http://127.0.0.1:8188"
set "DESK_URL=http://%HOST%:%PORT%"

echo ==========================================
echo   ComfyUI  +  H3 导演工作台   一键启动
echo ==========================================
echo   工作台目录 : %APP%
echo   工作台地址 : %DESK_URL%
echo   ComfyUI    : %COMFY_URL%
echo.

rem ---------- 0. 找 node ----------
set "NODE="
for /f "delims=" %%i in ('"%SYS%\where.exe" node.exe 2^>nul') do (
  if not defined NODE set "NODE=%%i"
)
if not defined NODE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE (
  echo [!] 没找到 node.exe。请先安装 Node.js 20 或更高版本，并确保它在 PATH 里。
  echo     https://nodejs.org/
  echo.
  call :alert "没找到 node.exe。请先安装 Node.js 20 或更高版本，并确保它在 PATH 里。"
  exit /b 1
)
echo node : %NODE%

rem ---------- 1. 找并启动 ComfyUI ----------
set "COMFY_ROOT="
if defined COMFY_DIR if exist "%COMFY_DIR%\main.py" set "COMFY_ROOT=%COMFY_DIR%"
if not defined COMFY_ROOT if exist "D:\ComfyUI\main.py" set "COMFY_ROOT=D:\ComfyUI"
if not defined COMFY_ROOT if exist "%APP%\..\ComfyUI\main.py" set "COMFY_ROOT=%APP%\..\ComfyUI"
if not defined COMFY_ROOT if exist "%USERPROFILE%\ComfyUI\main.py" set "COMFY_ROOT=%USERPROFILE%\ComfyUI"

"%SYS%\netstat.exe" -ano | "%SYS%\findstr.exe" ":8188" | "%SYS%\findstr.exe" "LISTENING" >nul 2>&1
if not errorlevel 1 (
  echo [1/3] ComfyUI 已在运行，直接用它。
) else (
  if not defined COMFY_ROOT (
    echo [1/3] 没找到 ComfyUI 目录，跳过。工作台照样能开，只是出片/出图这类功能不可用。
    echo       有 ComfyUI 的话，用环境变量 COMFY_DIR 指过去，或把仓库放到 ComfyUI 旁边。
  ) else (
    if not exist "%COMFY_ROOT%\venv\Scripts\python.exe" (
      echo [1/3] %COMFY_ROOT% 里没有 venv\Scripts\python.exe，跳过 ComfyUI。
    ) else (
      echo [1/3] 启动 ComfyUI（%COMFY_ROOT%），首次加载模型约 1-2 分钟 ...
      start "" /b /d "%COMFY_ROOT%" cmd /c "set PYTORCH_ALLOC_CONF=expandable_segments:True&& venv\Scripts\python.exe -s main.py --fast-disk --reserve-vram 1 --port 8188 >> .comfy.log 2>&1"
    )
  )
)

rem ---------- 2. 工作台 ----------
"%SYS%\netstat.exe" -ano | "%SYS%\findstr.exe" ":%PORT%" | "%SYS%\findstr.exe" "LISTENING" >nul 2>&1
if not errorlevel 1 (
  echo [2/3] 工作台已在 %PORT% 上运行，跳过。
) else (
  set "MODE=--prod"
  if not exist "%APP%\dist\index.html" (
    echo [2/3] 还没构建过前端，先构建一次（几十秒）...
    pushd "%APP%"
    "%NODE%" scripts\build-3d.mjs
    if errorlevel 1 (
      echo [!] 3D 子应用构建失败，先以开发模式启动。
      set "MODE="
    ) else (
      "%NODE%" node_modules\vite\bin\vite.js build
      if errorlevel 1 (
        echo [!] 前端构建失败，先以开发模式启动。
        set "MODE="
      )
    )
    popd
  )
  echo [2/3] 启动工作台（!MODE:--prod=生产模式!）...
  start "" /b /d "%APP%" cmd /c "set PORT=%PORT%&& set HOST=%HOST%&& set COMFY_URL=%COMFY_URL%&& "%NODE%" server\index.mjs !MODE! >> .run.log 2>&1"
)

rem ---------- 3. 等就绪，再开浏览器 ----------
echo [3/3] 等工作台就绪，最多 60 秒 ...
powershell -NoProfile -Command "for($i=0;$i -lt 60;$i++){try{$r=Invoke-WebRequest '%DESK_URL%' -UseBasicParsing -TimeoutSec 2;if($r.StatusCode -eq 200){exit 0}}catch{};Start-Sleep -Milliseconds 1000};exit 1"
if errorlevel 1 (
  echo [!] 60 秒内没起来。看这个日志：%APP%\.run.log
  echo.
  call :alert "工作台 60 秒内没起来。日志：%APP%\.run.log"
  exit /b 1
)

if defined H3DESK_NO_BROWSER (
  echo 已就绪（按 H3DESK_NO_BROWSER=1 跳过开浏览器）。
) else (
  echo 已就绪，打开浏览器。
  start "" "%DESK_URL%"
)

echo.
echo 两个服务已在后台隐藏运行，用完直接关机即可。
echo   工作台 : %DESK_URL%
echo   ComfyUI: %COMFY_URL%
echo   日志   : %APP%\.run.log  %APP%\.comfy.log
%SYS%\ping.exe -n 6 127.0.0.1 >nul
exit /b 0

:alert
powershell -NoProfile -WindowStyle Hidden -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show('%~1','H3 导演工作台')"
exit /b 0
