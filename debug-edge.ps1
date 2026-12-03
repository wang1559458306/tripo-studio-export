<#
.SYNOPSIS
    用调试端口启动 Edge（保留登录态），供 grab.js 使用。

.DESCRIPTION
    为什么要先关 Edge：
      同一 user-data-dir 只能由一个进程持有，已运行的 Edge 会忽略
      --remote-debugging-port，导致 9222 起不来。

    为什么不复制 Cookies 到临时 profile（老办法）：
      Edge 新版本启用 App-Bound Encryption，Cookies 换了 profile 目录
      后密钥对不上，登录态直接失效 —— 表现为页面仍显示"注册/登录"。
      所以必须用原始 user-data-dir。

.PARAMETER Port
    调试端口，默认 9222

.PARAMETER StartUrl
    启动后打开的页面

.EXAMPLE
    .\debug-edge.ps1
    .\debug-edge.ps1 -Port 9333

.NOTES
    ⚠ 会关闭当前所有 Edge 窗口。若正在登录收验证码，请先等它完成。
#>
param(
    [int]$Port = 9222,
    [string]$StartUrl = "https://studio.tripo3d.com/workspace/generate"
)

$ErrorActionPreference = 'Stop'

Write-Host "`n[1/3] 关闭现有 Edge ..." -ForegroundColor Cyan
Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 5
# 兜底：再扫一遍残留
Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" -ErrorAction SilentlyContinue |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 2
$left = (Get-Process msedge -ErrorAction SilentlyContinue | Measure-Object).Count
Write-Host "      剩余 Edge 进程: $left"

Write-Host "[2/3] 启动带调试端口的 Edge (port=$Port) ..." -ForegroundColor Cyan
$candidates = @(
    "$env:ProgramFiles(x86)\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
)
$edge = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $edge) { throw "找不到 msedge.exe" }

Start-Process -FilePath $edge -ArgumentList @(
    "--remote-debugging-port=$Port",
    "--user-data-dir=$env:LOCALAPPDATA\Microsoft\Edge\User Data",
    "--profile-directory=Default",
    "--no-first-run",
    "--no-default-browser-check",
    "--restore-last-session",
    $StartUrl
) | Out-Null

Write-Host "[3/3] 等待调试端口就绪 ..." -ForegroundColor Cyan
$ready = $false
for ($i = 1; $i -le 15; $i++) {
    Start-Sleep -Seconds 2
    try {
        $r = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/json/version" -TimeoutSec 2 -UseBasicParsing
        if ($r.StatusCode -eq 200) { $ready = $true; break }
    } catch { }
}

if ($ready) {
    Write-Host "`n[OK] 调试端口已就绪: http://127.0.0.1:$Port" -ForegroundColor Green
    Write-Host @"

接下来：
  node grab.js list
  node grab.js get <uuid>

提示：如果 Tripo 页面显示"注册/登录"，在这个窗口里登录一次即可
      （不要另开新窗口，否则 profile 锁会冲突）。
"@ -ForegroundColor Gray
} else {
    Write-Host "`n[FAIL] 调试端口没起来。" -ForegroundColor Red
    Write-Host @"
排查：
  1. 任务管理器里手动结束所有 msedge.exe 再试
  2. 端口 $Port 是否被占用：netstat -ano | findstr :$Port
  3. Edge 是否有企业策略禁用远程调试
"@ -ForegroundColor Yellow
    exit 1
}
