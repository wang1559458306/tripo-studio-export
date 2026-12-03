@echo off
REM ============================================================
REM  debug-edge.bat  ——  用调试端口启动 Edge（保留登录态）
REM
REM  为什么要先关 Edge：
REM    同一个 user-data-dir 同时只能有一个进程持有，
REM    已经开着的 Edge 会忽略 --remote-debugging-port，
REM    导致 9222 端口起不来。
REM
REM  为什么要用原始 profile（不复制 Cookies）：
REM    Edge 新版本对 Cookies 启用了 App-Bound Encryption，
REM    复制到别的 profile 目录后密钥对不上，登录态直接失效。
REM    只有用原始 user-data-dir 才能保留登录。
REM
REM  ⚠ 这个脚本会关掉你当前所有 Edge 窗口。
REM    如果正在填验证码 / 登录中，请先等它完成。
REM ============================================================
setlocal
set "PORT=%~1"
if "%PORT%"=="" set "PORT=9222"
set "STARTURL=%~2"
if "%STARTURL%"=="" set "STARTURL=https://studio.tripo3d.com/workspace/generate"

echo.
echo  [1/3] 关闭现有 Edge ...
taskkill /IM msedge.exe /F >nul 2>&1
timeout /t 5 /nobreak >nul

echo  [2/3] 启动带调试端口的 Edge (port=%PORT%) ...
set "EDGE="
if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if "%EDGE%"=="" (
  echo  [ERROR] 找不到 msedge.exe
  pause
  exit /b 1
)

start "" "%EDGE%" ^
  --remote-debugging-port=%PORT% ^
  --user-data-dir="%LOCALAPPDATA%\Microsoft\Edge\User Data" ^
  --profile-directory=Default ^
  --no-first-run ^
  --no-default-browser-check ^
  --restore-last-session ^
  "%STARTURL%"

echo  [3/3] 等待调试端口就绪 ...
for /l %%i in (1,1,15) do (
  timeout /t 2 /nobreak >nul
  node -e "require('http').get({host:'127.0.0.1',port:%PORT%,path:'/json/version',timeout:2000},r=>{r.on('data',()=>{});r.on('end',()=>{console.log('OK');process.exit(0)})}).on('error',()=>process.exit(1))" >nul 2>&1
  if not errorlevel 1 (
    echo.
    echo  [OK] 调试端口已就绪: http://127.0.0.1:%PORT%
    echo.
    echo  接下来：
    echo    node grab.js list
    echo    node grab.js get ^<uuid^>
    echo.
    pause
    exit /b 0
  )
)

echo.
echo  [FAIL] 调试端口没起来。检查：
echo     - 是否还有 msedge 进程没退干净（任务管理器结束掉）
echo     - 端口 %PORT% 是否被占用
echo.
pause
endlocal
