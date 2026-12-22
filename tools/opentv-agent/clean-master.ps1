param(
  [string]$ProjectId = 'proj-b7a7f9e3',
  [string]$CanvasId  = 'canvas-1',
  [string[]]$Order   = @('vid-shot-01','vid-shot-02','vid-shot-03','vid-shot-04a-clean','vid-shot-04b2','vid-shot-05a','vid-shot-05b','vid-shot-05c','vid-shot-06'),
  [string]$OutDir,
  [switch]$NoUpscale,
  [switch]$KeepAudio
)

# 干净母版：源片段 → RelayVSR 2x → 填满 1440x2560（无黑边）→ 轻锐化 → CRF16 → 拼接
# 默认静音（本地 H3 生成的音轨是假音床），用 -KeepAudio 保留原声。
$ErrorActionPreference = 'Stop'
$tela   = 'D:\director\.tela'
$exe    = Join-Path $tela 'bin\tela.exe'
$models = Join-Path $tela 'models'
$tmp    = 'D:\director\data\tela\tmp'
$env:TELA_CACHE = Join-Path $tmp 'cache'
$env:TEMP = $tmp; $env:TMP = $tmp
$ffmpeg = (Get-Command ffmpeg -ErrorAction SilentlyContinue).Source
if (-not $ffmpeg) { $ffmpeg = 'D:\opentv\resources\app-server\media\ffmpeg.exe' }  # 8.1.4 自带版会崩，只在没有系统 ffmpeg 时兜底

if (-not $OutDir) { $OutDir = "D:\director\data\out\master-$(Get-Date -Format yyyyMMdd-HHmmss)" }
New-Item -ItemType Directory -Force -Path $OutDir, "$OutDir\up" | Out-Null

$rt  = Get-Content 'C:\Users\Administrator\.opentv\runtime.json' -Raw | ConvertFrom-Json
$hdr = @{ 'X-OpenTV-Token' = $rt.apiToken }
$canvas = (Invoke-RestMethod -Uri "$($rt.origin)/api/projects/$ProjectId/canvases/$CanvasId" -Headers $hdr).canvas
$root = "C:\Users\Administrator\OpenTVProjects\$ProjectId"

$clips = @()
foreach ($id in $Order) {
  $n = $canvas.nodes | Where-Object { $_.id -eq $id }
  if (-not $n) { Write-Host "跳过（节点不存在）: $id" -ForegroundColor DarkYellow; continue }
  $a = $n.data.outputAssets | Select-Object -First 1
  if (-not $a) { Write-Host "跳过（无产物）: $id" -ForegroundColor DarkYellow; continue }
  $p = Join-Path $root ($a.relativePath -replace '/', '\')
  if (-not (Test-Path $p)) { Write-Host "跳过（文件缺失）: $p" -ForegroundColor DarkYellow; continue }
  $clips += [pscustomobject]@{ Id = $id; Path = $p; Dur = $a.durationSec }
}
Write-Host "待处理片段 $($clips.Count) 个" -ForegroundColor Cyan
if ($clips.Count -eq 0) { throw '没有可用片段' }

# 超分要独占显存：先把 tela serve 停掉（桥会在下次生成时自动拉起）
if (-not $NoUpscale) {
  Get-Process tela -ErrorAction SilentlyContinue | ForEach-Object {
    Write-Host "停止 tela serve（pid $($_.Id)）释放显存…" -ForegroundColor DarkGray
    Stop-Process -Id $_.Id -Force
  }
  Start-Sleep -Seconds 4
}

$stage = @()
$i = 0
foreach ($c in $clips) {
  $i++
  $tag = "{0:d2}-{1}" -f $i, $c.Id
  $src = $c.Path
  if (-not $NoUpscale) {
    $up = Join-Path $OutDir "up\$tag-2x.mp4"
    if ((Test-Path $up) -and ((Get-Item $up).Length -gt 100kb)) {
      Write-Host "[$i/$($clips.Count)] 已有超分结果，跳过 $($c.Id)" -ForegroundColor DarkGray
    } else {
      Write-Host "[$i/$($clips.Count)] 超分 $($c.Id) …" -ForegroundColor Yellow
      & $exe render --models $models -i $src --upscaler 'relayvsr_x2_lightx2v_int8_convrot.safetensors' --vram-budget 16gb --spill-dir (Join-Path $tmp 'spill') -o $up 2>&1 | Select-String 'perf|error|Error' | ForEach-Object { "   $_" }
      if (-not (Test-Path $up)) { throw "超分失败：$($c.Id)" }
    }
    $src = $up
  }
  $seg = Join-Path $OutDir "$tag.mp4"
  $vf  = 'scale=1440:2560:force_original_aspect_ratio=increase,crop=1440:2560,unsharp=5:5:0.55:5:5:0.0,setsar=1,fps=24,format=yuv420p'
  $argsSeg = @('-y', '-i', $src, '-vf', $vf, '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p')
  if ($KeepAudio) { $argsSeg += @('-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '2') } else { $argsSeg += @('-an') }
  $argsSeg += $seg
  Write-Host "[$i/$($clips.Count)] 规整 $($c.Id) → 1440x2560 …" -ForegroundColor Yellow
  & $ffmpeg @argsSeg 2> $null
  if (-not (Test-Path $seg)) { throw "编码失败：$($c.Id)" }
  $stage += $seg
}

$list = Join-Path $OutDir 'concat.txt'
($stage | ForEach-Object { "file '$_'" }) -join "`r`n" | Set-Content -Path $list -Encoding ASCII
$master = Join-Path $OutDir 'master-1440x2560.mp4'
$cargs = @('-y', '-f', 'concat', '-safe', '0', '-i', $list, '-c', 'copy', '-movflags', '+faststart', $master)
if (-not $KeepAudio) { $cargs = @('-y', '-f', 'concat', '-safe', '0', '-i', $list, '-c', 'copy', '-an', '-movflags', '+faststart', $master) }
Write-Host '拼接母版 …' -ForegroundColor Yellow
& $ffmpeg @cargs 2> $null

$fi = Get-Item $master
Write-Host ''
Write-Host "✓ 母版: $($fi.FullName)  $([math]::Round($fi.Length/1MB,2)) MB" -ForegroundColor Green
& ffprobe -v error -show_entries stream=codec_type,width,height,r_frame_rate -show_entries format=duration -of default=noprint_wrappers=1 $master
