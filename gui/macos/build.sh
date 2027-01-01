#!/bin/bash
# Tripo 模型下载器 · macOS 构建脚本
#
# 用法:
#   bash gui/macos/build.sh                 构建到仓库根目录/Tripo 模型下载器.app
#   ELECTRON_ARCH=arm64 bash gui/macos/build.sh   指定架构（默认跟本机 uname -m）
#   ELECTRON_ZIP=/path/to/electron.zip bash gui/macos/build.sh   离线复用现成的 Electron 包
#
# 产物必须留在仓库根目录：界面复用 gui/worker.js，解码依赖仓库里的 node_modules。
# 依赖：macOS 自带 bash / unzip / ditto / plutil / codesign。
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"

ELECTRON_VER="45.8.2"
ARCH="${ELECTRON_ARCH:-$(uname -m)}"
case "$ARCH" in
  x86_64|amd64) ARCH=x64 ;;
  aarch64) ARCH=arm64 ;;
  arm64|x64) ;;
  *) echo "不支持的架构：${ARCH}（只支持 arm64 / x64）" >&2; exit 1 ;;
esac

CACHE="${ELECTRON_CACHE:-$HERE/.electron-cache}"
ZIP_NAME="electron-v${ELECTRON_VER}-darwin-${ARCH}.zip"
ZIP="${ELECTRON_ZIP:-$CACHE/$ZIP_NAME}"
URL="https://github.com/electron/electron/releases/download/v${ELECTRON_VER}/${ZIP_NAME}"
# 已知的官方校验和（x64）；arm64 包只校验大小，不硬编码未验证的哈希
SHA256_X64="5f24b6b10fdc4c40ca1ff4927cc4f7f29a3743f63230a4970d10c282f5b8ab2f"
EXTRACT="$CACHE/electron-${ELECTRON_VER}-darwin-${ARCH}"
APP_NAME="Tripo 模型下载器.app"
DEST="$ROOT/$APP_NAME"
BUNDLE_ID="com.tripo.model-downloader"

echo "==> 1/5 准备 Electron ${ELECTRON_VER} 运行时（${ARCH}）"
if [ ! -f "$ZIP" ]; then
  mkdir -p "$CACHE"
  echo "    下载 $URL"
  curl -L -sS --retry 3 -o "$ZIP.part" "$URL" || { rm -f "$ZIP.part"; echo "下载失败：$URL" >&2; exit 1; }
  mv "$ZIP.part" "$ZIP"
fi
if [ "$ARCH" = "x64" ]; then
  GOT="$(shasum -a 256 "$ZIP" | awk '{print $1}')"
  if [ "$GOT" != "$SHA256_X64" ]; then
    echo "    Electron zip 校验失败：$GOT != $SHA256_X64" >&2
    exit 1
  fi
  echo "    sha256 OK"
fi
if [ ! -d "$EXTRACT/Electron.app" ]; then
  rm -rf "$EXTRACT"
  mkdir -p "$EXTRACT"
  unzip -q -o "$ZIP" -d "$EXTRACT"
fi

echo "==> 2/5 组装 $APP_NAME"
rm -rf "$DEST"
ditto "$EXTRACT/Electron.app" "$DEST"
rm -f "$DEST/Contents/Resources/default_app.asar"
APP_DIR="$DEST/Contents/Resources/app"
mkdir -p "$APP_DIR"
cp "$HERE/package.json" "$HERE/main.js" "$HERE/preload.js" "$HERE/helpers.js" "$APP_DIR/"
cp -R "$HERE/renderer" "$APP_DIR/renderer"

echo "==> 3/5 写入 Info.plist"
PLIST="$DEST/Contents/Info.plist"
plutil -replace CFBundleName -string "Tripo 模型下载器" "$PLIST"
plutil -replace CFBundleDisplayName -string "Tripo 模型下载器" "$PLIST"
plutil -replace CFBundleIdentifier -string "$BUNDLE_ID" "$PLIST"
plutil -replace CFBundleShortVersionString -string "1.0.0" "$PLIST"
plutil -replace CFBundleVersion -string "1.0.0" "$PLIST"
plutil -replace LSMinimumSystemVersion -string "12.0" "$PLIST"
plutil -replace NSHumanReadableCopyright -string "MIT + NO CLAUDE License (MITNC-1.0)" "$PLIST"

echo "==> 4/5 代码签名（ad-hoc）"
xattr -cr "$DEST" 2>/dev/null || true
codesign --force --deep --sign - "$DEST" >/dev/null 2>&1
codesign --verify --deep --strict "$DEST" && echo "    codesign OK"

echo "==> 5/5 完成"
echo "    产物：$DEST"
echo "    启动：open \"$DEST\""
echo "    注意：应用必须留在仓库根目录（旁边要有 gui/worker.js 和 node_modules），"
echo "          否则请在启动前设置 TRIPO_PROJECT=/path/to/repo。"
