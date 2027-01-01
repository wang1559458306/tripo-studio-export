# Tripo 模型导出工具

**中文** | [English](README.en.md)

支持 [Tripo Studio 国际站](https://studio.tripo3d.ai/workspace/generate) 和 `studio.tripo3d.com`。启动脚本默认打开国际站。两个站点同时打开同一模型时，命令行可用带引号的完整页面网址指定站点。

从 [Tripo Studio](https://studio.tripo3d.com) 把 3D 模型抓到本地——自己生成的可以，公开资产里别人分享、你点开预览过的也可以，绕过网页版「导出」按钮的会员限制，支持 GLB / FBX / 带骨骼版本。

> **用途边界**：处理的是浏览器在你浏览时已经下载到本地的模型文件，包括你自己账号生成的，也包括公开资产里别人分享、你点开看过的——只要点开预览，模型文件就会被浏览器缓存下来，原理和自己生成的完全一样。工具做的是"拦住浏览器本来就在下载的文件"，不是破解服务端。抓公开资产的模型请尊重原作者的授权：个人学习、参考没问题，商用或再分发前先确认原作者的许可。

和同类工具的区别：其他方案在页面内导出（浏览器扩展 / 油猴脚本 / MCP 调 API），拿到文件就走。本项目多做了两件事：① **缓存取证** —— 不开调试端口也能从磁盘缓存还原模型；② **指纹校验** —— 用 accessor count 对上页面显示的面数 / 顶点数，确保抓到的是你以为的那个模型。详细对比见 [docs/COMPARISON.md](docs/COMPARISON.md)。

---

## 为什么需要这个

Tripo 网页版把模型渲染出来时，**GLB/FBX 文件已经被下载到本地了** —— 被收费卡住的是「导出」按钮，不是文件本身。所以只要在登录态下监听浏览器的网络请求，把那个带 `auth_key` 签名的直链截下来，就能直接下载。

```
Edge (CDP:9222) ──拦截 Network.requestWillBeSent──▶ 拿到 .glb / .fbx?auth_key=...
      │
      └─▶ Node https 下载
              │
              ├─▶ [GLB] gltf-transform copy   解 meshopt 压缩
              │
              └─▶ Blender: 导出 FBX / 渲染预览 / 减面（可选）
```

---

## 快速开始

### Windows 图形版

在 64 位 Windows 上安装 Node.js 22 或更高版本和 Microsoft Edge。构建使用系统的 .NET Framework 4.x 和 WPF，无需 Visual Studio。在仓库根目录用 PowerShell 运行以下命令。

```powershell
npm.cmd ci
.\gui\build.ps1
& ".\Tripo 模型下载器.exe"
```

此后可直接双击仓库根目录的 **Tripo 模型下载器.exe**，请保留相邻的源文件和依赖目录。

1. 点击「打开 Tripo」，在专用 Edge 窗口打开有权保存的模型。支持 `studio.tripo3d.ai` 和 `studio.tripo3d.com`，登录及网站验证请在该窗口完成。
2. 打开带模型编号的独立详情页，等三维预览加载完成。列表每 4 秒更新，也可以点「刷新」。没有独立地址的空工作台不会出现在列表中。
3. 选中模型，确认保存目录，点击「下载并自动解码」。程序会刷新所选页面，操作期间请保持该页打开。请先保存未提交的网页编辑。
4. 完成后点击「定位文件」。默认保存到项目的 `out` 目录，同名文件自动编号。换目录后程序会记住选择。

图形版只处理完整的 GLB 预览，自动解码 Meshopt，并检查网格与贴图数量。工作台生成的 FBX、ZIP 和不提供完整 GLB 预览的页面不适用。使用后请关闭专用 Edge 窗口。

### macOS 图形版

界面、操作与 Windows 版一致（模型列表 / 预览 / 保存位置 / 下载·取消），外壳用 Electron，后台仍复用 `gui/worker.js`。浏览器按 Microsoft Edge → Google Chrome → Chromium → Brave 的顺序自动选择。

```bash
npm ci
bash gui/macos/build.sh
open "Tripo 模型下载器.app"
```

需要 macOS 12 及以上（Apple Silicon / Intel 均可，默认跟随本机架构；`ELECTRON_ARCH=arm64` 可强制指定）。构建脚本会把 Electron 运行时下载并校验到 `gui/macos/.electron-cache/`，产物 `Tripo 模型下载器.app` 留在仓库根目录——它要调用旁边的 `gui/worker.js` 和 `node_modules`，别单独拖进「应用程序」。不需要系统装 Node（使用应用内置的运行时）；离线可用 `ELECTRON_ZIP=/path/to/electron-v45.8.2-darwin-<arch>.zip` 复用现成的包。

### 环境要求

| 依赖 | 版本 | 说明 |
|---|---|---|
| Node.js | **≥ 22** | 必须。用到全局 `WebSocket`，22 以下要额外装 `ws` |
| Edge 或 Chrome | 任意较新版本 | 用来登录 Tripo |
| Blender | 4.x（可选） | 只在需要 FBX 转换 / 减面 / 预览时用 |
| glTF Transform、meshoptimizer | 见锁文件 | 首次解码或运行测试前在仓库根目录执行 `npm ci` |

### 三步走

```bash
# 1. 启动带调试端口的浏览器（会关掉现有窗口）
#    Windows:
debug-edge.bat
#    PowerShell:
.\debug-edge.ps1
#    macOS / Linux:
./debug-browser.sh

# 2. 在打开的窗口里确认已登录 Tripo（页面右上角显示积分而不是"注册/登录"）
#    然后打开你要导出的模型页面

# 3. 抓取
node grab.js list                      # 看有哪些页面、各自 uuid
node grab.js get <uuid前8位> -o ./out     # 拦截 + 下载 + 报指纹
```

下载下来的 GLB 如果是 meshopt 压缩的（指纹里会提示），再解码一次：

```bash
node decode-meshopt.js ./out/xxx.glb
```

---

## 命令一览

### `grab.js` —— 主工具（CDP 拦截）

```bash
node grab.js list                       # 列出所有 Tripo 页面和 uuid
node grab.js capture <uuid|关键词>       # 只拦截链接，不下载
node grab.js get <uuid|关键词>           # 拦截 + 下载 + 指纹校验

选项：
  -o, --out <目录>    输出目录（默认 ./out）
  --wait <毫秒>       刷新后等待时长（默认 35000，网慢/模型大就加大）
  --port <端口>       调试端口（默认 9222）
```

**能抓到五种模型**：

| 前缀 | 含义 |
|---|---|
| `tripo_model_<uuid>` | 普通生成 |
| `tripo_pbr_model_<uuid>` | PBR 版 |
| `tripo_rigging_<uuid>` | **带骨骼版**（在 Tripo 里点过"绑骨"才有） |
| `tripo_texture_<uuid>` | 纯贴图包 |
| `tripo_convert_<uuid>` | 导出包（点「导出」时服务端打包的 zip，内含 fbx + 贴图） |

也可能是 `.fbx` —— **智能网格（Smart Mesh）/ 重拓扑**导出的是 FBX，不是 GLB。

### `grab.js batch` —— 批量导出多个模型

一次把浏览器里所有带独立地址的模型页按顺序刷新、拦截、下载（`<关键词...>` 按页面 URL 子串过滤）：

```bash
node grab.js batch                        # 所有模型详情页
node grab.js batch pbr rigging -o ./out   # 只处理 URL 含 pbr / rigging 的页面
node grab.js batch --decode               # 下载后顺手解码 meshopt
node grab.js batch --concurrency 4        # 同时下 4 个文件（默认 2，上限 8）
node grab.js batch --json > result.json   # stdout 只输出 JSON 汇总，过程日志走 stderr
```

- 逐页串行刷新，单页内的多条链接并发下载；同一链接跨页只下一次；
- **断点续传**：`.part` 已存在时带 `Range` 续传，服务器不支持就自动从头下；重试耗尽仍失败会保留 `.part`，重跑接着下。403（`auth_key` 过期）不重试；
- 每处理完一个文件就原子更新 `<out>/manifest.json`（文件名、uuid、类型、字节数、sha256、顶点 / 面 / 贴图 / 骨骼、是否压缩、解码产物、失败原因），中断后重跑只补齐没做完的部分；已存在的文件不重下，但仍会补做指纹与解码校验；
- GLB 会核对头里声明的总长与实际大小，截断的文件记失败而不是当成功；解码前后比对顶点 / 面 / 贴图 / 骨骼数，不一致直接报错；
- 有失败条目时退出码为 1。

### `grab.js verify` —— 离线校验

```bash
node grab.js verify ./out/*.glb
node grab.js verify ./out/tripo_model_xxx.glb --expect 1011552,1930088   # 顶点数,面数
```

打印大小、指纹与 sha256；文件截断、不是 GLB 或 `--expect` 对不上时退出码为 1。

### `scan-cache.js` —— 缓存兜底（不开调试端口）

模型已经在浏览器里渲染过，但不想重启浏览器时用：

```bash
node scan-cache.js --out ./out
node scan-cache.js --edge          # 只扫 Edge
node scan-cache.js --min-bytes 5000000   # 只留下 5MB 以上的（过滤掉碎片）
```

**局限**（务必了解）：

- **只能找到 GLB，找不到 FBX**。智能网格是 FBX，这条路对它无效。
- 缓存会被 LRU 淘汰，模型页很久没打开就没了。
- 拿到的文件**无法区分是哪个模型**，只能靠面数/预览图人工辨认。
- 浏览器正在持有的缓存文件可能读不到（Windows 独占锁），脚本会静默跳过。

### `decode-meshopt.js` —— 解 meshopt 压缩

```bash
node decode-meshopt.js input.glb output.glb
node decode-meshopt.js ./out/*.glb          # 批量，自动加 _decoded 后缀
```

不解码直接拖进 Blender 会报 `EXT_meshopt_compression is not available`。
体积涨约 3.5 倍是正常的（无损解压）。

### `inspect-model.py` —— 模型体检

```bash
blender -b --python inspect-model.py -- model.fbx
```

输出：面数、顶点数、包围盒、骨骼数量与骨名、**每个骨骼的权重覆盖率**、贴图清单、动作列表。

`inspect-model.py` 会专门报告「有顶点组但权重为 0 的骨骼」—— 这是 Tripo 的已知问题，见下文。

### `to-fbx.py` —— 转 FBX（可选减面）

```bash
blender -b --python to-fbx.py -- input.glb output.fbx 20000
blender -b --python to-fbx.py -- input.glb output.fbx        # 不减面
```

### `to-mixamo.py` —— 整理成 Mixamo 可直接绑骨的样子

```bash
blender -b --python to-mixamo.py -- input.glb output.fbx
blender -b --python to-mixamo.py -- input.glb output.fbx -90   # 手动指定旋转
```

---

## 踩过的坑（按血泪程度排序）

### 1. Cookies 不能跨 profile 复制

**现象**：把 `Cookies` 文件复制到 `%TEMP%\edge_prof3`，启动后页面仍显示「注册/登录」。

**原因**：Edge 新版本启用了 **App-Bound Encryption**，Cookies 的解密密钥绑定在原始 profile 路径上。换目录后密钥对不上，等于没有登录态。

**解法**：直接用**原始** `--user-data-dir`，不要复制。代价是必须关掉现有 Edge 才能加调试端口。

### 2. 只匹配 `tripo_model_` 会漏模型

模型文件名有四种前缀（见上表）。用 `tripo_[a-z_]+_<uuid>` 这类通配才不漏。

### 3. 智能网格导出的是 FBX，不是 GLB

如果你的模型是「智能网格 / 重拓扑」生成的，拦截到的是 `.fbx`。所有按 `glTF` 魔数扫磁盘缓存的做法对它**永远无效** —— 这是很多人卡住的地方。

### 4. `auth_key` 会过期

签名有效期约 1–2 小时，过期返回 **403**。拦截到就尽快下。重新拦截需要重新刷新页面。

### 5. `curl` 打不通 9222

本机环境里系统代理会劫持 `127.0.0.1:9222` 的请求，`curl http://127.0.0.1:9222/json/list` 返回空。
**用 Node 的 `http.get`**，或者 PowerShell 的 `Invoke-WebRequest -UseBasicParsing`。

### 6. Node 找不到 `ws` 模块

不要 `require('ws')`。Node ≥ 22 自带全局 `WebSocket`，直接用。

### 7. `el.click()` 不触发 3D 预览加载

用 CDP 的 `Input.dispatchMouseEvent` 发真实 `mousePressed` + `mouseReleased`，坐标取 `getBoundingClientRect()` 的中心。

### 8. Tripo 骨架有 11 根主骨权重为 0

**现象**：`inspect-model.py` 显示骨架 41 根、顶点组 41 个，但其中 `Root / Hip / Pelvis / L_Thigh / L_Calf / L_Upperarm / L_Forearm`（及右侧镜像）权重全是 0。

**真相**：这不是减面压没的，**原始文件里就是 0**。形变完全由 Twist 骨（`L_ThighTwist01/02` 等）和 `Head` 承担。

**影响**：直接拿它做骨骼动画时，转动主骨不会带动网格。要么以 Twist 骨为主做动画，要么用 `to-mixamo.py` 剥掉骨架重新在 Mixamo 绑一套干净的。

### 9. 减面比例不能一刀切

实测（Tripo 中式建筑，原始 190 万面）：

| 目标面数 | 效果 |
|---|---|
| 200,000 | 细节完整 |
| 20,000 | 主体完整，瓦垄略糊 —— 建筑可用下限 |
| 6,000 | **墙面破洞、飞檐碎裂，不可用** |

原因：建筑是大量独立薄壳件（瓦片、栏杆、斗拱），每个部件分到的面太少就破。角色模型因为是连续蒙皮网格，同等面数下好得多。

### 10. Tripo 包里会夹带垃圾网格

部分模型包内附一个叫 `棱角球` 的 80 面小球（无骨骼、无材质），会把包围盒撑到 ±1.0，导致预览时模型小得看不清。`to-fbx.py` 会自动删掉它（判断条件：无顶点组 + 面数 < 200）。

### 11. 预览相机别用 `rotation_euler` 覆盖

GLTF 导入的物体自带 `-90°` 的 X 轴旋转。直接写 `obj.rotation_euler[2] = angle` 会把那个旋转一起覆盖掉，模型变躺倒。
正确做法是世界空间左乘：

```python
obj.matrix_world = Matrix.Rotation(math.radians(angle), 4, 'Z') @ obj.matrix_world
```

---

## Mixamo 绑骨要点

`to-mixamo.py` 会做这四件事（Mixamo 的硬性要求）：

| 要求 | 处理 |
|---|---|
| 单一网格 | 多部件 `join` 成一个 |
| 正面朝 -Y | 绕 Z 轴旋转（Tripo 原生是 +X 朝前，需 -90°） |
| 脚底在 Z=0 且居中 | 平移后 `transform_apply` |
| 无骨骼 | 删掉原有 Armature 和顶点组 |

**面数建议**：5 万面内最稳。149 万面传上去可能超时。需要减面先跑 `to-fbx.py`。

**上传后**：Mixamo 会让你标注下巴、手腕、膝盖三个点，然后 Auto-Rigger 自动生成一套 65 骨的 Mixamo 骨架。

---

## 目录结构

```
.
├── grab.js                 # 主入口：CDP 拦截 + 下载 + 指纹校验
├── scan-cache.js           # 缓存兜底扫描（只适用 GLB）
├── decode-meshopt.js       # 解 EXT_meshopt_compression
├── inspect-model.py        # Blender 模型体检
├── to-fbx.py               # 转 FBX / 可选减面
├── to-mixamo.py            # 整理成 Mixamo 可用
├── debug-edge.bat          # Windows: 启动调试 Edge
├── debug-edge.ps1          # Windows PowerShell 版
├── debug-browser.sh        # macOS / Linux
├── lib/
│   ├── cdp.js              # 极简 CDP 客户端（零依赖）
│   ├── tripo-urls.js       # URL 拦截与解析
│   ├── download.js         # Node https 下载（断点续传 / 重试）
│   ├── batch.js            # batch 子命令：批量导出 + manifest
│   └── glb.js              # GLB 头解析 / 指纹 / 内嵌块扫描
├── gui/
│   ├── worker.js           # 界面共用的后台 worker（JSON 行协议）
│   ├── App.cs / Main.xaml  # Windows 界面（WPF）
│   ├── build.ps1           # Windows 构建
│   └── macos/              # macOS 界面（Electron）
│       ├── main.js         # 主进程：窗口 / 启动 worker / 拉起浏览器
│       ├── preload.js
│       ├── helpers.js
│       ├── renderer/       # 界面（index.html / app.js / styles.css）
│       └── build.sh        # macOS 构建
└── docs/
    ├── TROUBLESHOOTING.md  # 故障排查
    ├── HOW-IT-WORKS.md     # 原理详解
    └── COMPARISON.md       # 同类项目对比
```

---

## 常见问题

**Q: 抓不到任何链接？**
按顺序排查：① 页面是否真的显示了模型（先手动点一下）② 是否还登录着 ③ `--wait` 加大到 60000 ④ 看 `docs/TROUBLESHOOTING.md`

**Q: 下载返回 403？**
签名可能过期，也可能只允许浏览器中的预览请求。`get` 优先保存已加载的完整 GLB。如果无法读取，请在浏览器中确认页面能正常预览。

**Q: 面数和页面上显示的不一致？**
抓错模型了。页面上「面 / 顶点」的数字是唯一可靠的判据，`grab.js` 下载后会自动打印指纹供对比。

**Q: 能不能不关浏览器？**
Windows 图形版使用独立的 Edge 配置，不会关闭现有窗口。原有调试脚本会关闭浏览器，运行前请保存工作。

---

## 免责声明

本工具用于导出浏览器已下载到本地的 3D 模型（你自己生成的，以及公开资产中你点开预览过的）。请遵守 Tripo 的服务条款，并尊重公开资产原作者的授权。作者不对使用者的行为负责。

---

## License

MIT
