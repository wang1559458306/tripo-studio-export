# 故障排查

按症状查。

---

## 调试端口起不来

### 症状：`node grab.js list` 报「调试端口 9222 无响应」

```bash
# 1. 确认端口有没有在听
netstat -ano | findstr :9222          # Windows
lsof -i :9222                         # macOS / Linux
```

没有输出 → 端口没起来。

```bash
# 2. 确认是不是还有 Edge 残留进程
tasklist | findstr msedge             # Windows
pgrep -fl msedge                      # Linux
```

有残留 → 手动全部结束，再重试 `debug-edge.bat`。

```bash
# 3. 如果端口有在听但 Node 连不上
```

**大概率是代理问题**。系统代理会劫持 `127.0.0.1` 的请求。验证：

```bash
curl http://127.0.0.1:9222/json/version     # 返回空 → 代理劫持
node -e "require('http').get({host:'127.0.0.1',port:9222,path:'/json/version'},r=>console.log('ok')).on('error',e=>console.log('fail',e.message))"
```

Node 能通就说明只是 curl 的问题，工具本身不受影响。

**彻底解法**：给 `127.0.0.1` 和 `localhost` 加代理例外。

---

### 症状：Edge 启动后立刻退出，或调试端口报 `DevToolsActivePort file doesn't exist`

企业策略可能禁用了远程调试。检查注册表：

```
HKEY_LOCAL_MACHINE\SOFTWARE\Policies\Microsoft\Edge\RemoteDebuggingAllowed
```

值为 `0` 就是被禁了，改不了（需要管理员策略权限）。

---

## 拦截不到模型链接

按这个顺序排查：

### 1. 页面真的加载了模型吗

在浏览器里**亲眼看到模型显示出来**（不是缩略图，是 3D 预览转起来）。没显示就不会有网络请求。

### 2. 登录态还在吗

页面右上角：
- 显示**积分数字**（如 `10`）→ 已登录 ✅
- 显示**「注册/登录」**→ 登录态失效 ❌

失效了就**在这个窗口里手动登录一次**。关键 Cookie 是 `ory_kratos_session`。

注意：如果你之前把 Cookies 复制到了别的 profile，那就是 App-Bound Encryption 导致的失效，必须用原始 profile（`debug-edge.bat` 已经这么做了）。

### 3. 等待时间够吗

默认 35 秒。模型大或网慢时不够：

```bash
node grab.js get <uuid> --wait 90000
```

### 4. 页面 URL 匹配对了吗

`grab.js` 用 URL 子串匹配页面。如果传的关键词匹配不到：

```bash
node grab.js list        # 先看实际的 URL
```

从 URL 里挑一段唯一的（UUID 最稳）。

### 5. 是不是请求被 Service Worker 拦截了

少数情况下模型请求由 SW 代理，可能不出现在 `Network.requestWillBeSent`。这时候用 `scan-cache.js` 兜底（但只对 GLB 有效）。

---

## 下载失败

### `HTTP 403`

`auth_key` 过期。签名有效期通常 1–2 小时。

**解法**：重新跑 `grab.js get`，会刷新页面重新拦截到新签名。不要试图复用旧 URL。

### `HTTP 404`

文件在 CDN 上被清理了，或 UUID 拼错。检查 URL 里的日期目录和 UUID 是否和浏览器里一致。

### 下载到一半断开

`download.js` 有 2 次自动重试。仍然失败的话：

1. 检查磁盘空间
2. 关掉 VPN / 代理再试（CDN 走的是国内节点）
3. 手动用浏览器下载：右键那个链接 → 另存为

---

## Blender 相关

### `EXT_meshopt_compression is not available`

没解码。先跑：

```bash
node decode-meshopt.js model.glb
```

然后导入 `model_decoded.glb`。

### 导入后模型是躺倒的 / 朝向不对

GLTF 导入时 Blender 会给物体加 `-90°` 的 X 轴旋转补偿。如果你在脚本里直接写 `obj.rotation_euler`，会把这个补偿覆盖掉。

正确做法：

```python
from mathutils import Matrix
import math
obj.matrix_world = Matrix.Rotation(math.radians(-90), 4, 'Z') @ obj.matrix_world
```

### 减面后模型破洞

减太狠了。参考 README 里的实测数据：

- 建筑类：**不要低于 2 万面**
- 角色类：**不要低于 1.5 万面**
- 简单道具（球、方块、柱子）：可以到几千面

原因：Tripo 生成的模型由大量独立薄壳件组成，每个部件分到的面太少就破。

### 骨骼在但模型不动

典型的「主骨权重为 0」。跑体检确认：

```bash
blender -b --python inspect-model.py -- model.fbx
```

看到这类输出就是中招了：

```
注意: 以下骨骼权重为 0（转动它们不会带动网格）:
    Root, Hip, Pelvis, L_Thigh, L_Calf, L_Upperarm, L_Forearm
```

这是 **Tripo 原始文件就有的问题**，不是减面造成的。

**三条出路**：
1. 以 Twist 骨（`L_ThighTwist01` 等）为主做动画
2. 用 `to-mixamo.py` 剥掉骨架，去 Mixamo 重新绑
3. 在 Blender 里手动重新刷权重（最费时但最可控）

### 预览图一片黑 / 模型很小看不清

两个原因：

1. **垃圾网格撑大包围盒**。Tripo 包里可能夹一个 `棱角球`（80 面，无材质），包围盒被撑到 ±1.0。`to-fbx.py` 会自动删。
2. **灯光不够 + 色彩管理**。用 `sc.view_settings.view_transform = 'Standard'`，灯光能量给到 `sz * 2` 这个量级。

---

## Mixamo 相关

### 上传后绑歪了 / 只有一半身体被绑

**多网格问题**。Mixamo 只处理一个网格，其余会被忽略。先 join：

```bash
blender -b --python to-mixamo.py -- input.glb output.fbx
```

### 上传超时 / 卡在上传中

面数太大。Mixamo 对 **5 万面内**最稳，20 万面以上经常超时。

先减面：

```bash
blender -b --python to-fbx.py -- input.glb lowpoly.fbx 30000
blender -b --python to-mixamo.py -- lowpoly.fbx mixamo_ready.fbx
```

### 绑完动作后模型飞出去 / 变成一坨

原始网格的法线或变换有问题。检查：

1. 脚底是否在 Z=0
2. 是否有非均匀缩放（`to-mixamo.py` 会 `transform_apply` 解决）
3. 是否有残留的顶点组（原骨架的组名和 Mixamo 的对不上会导致权重混乱，`to-mixamo.py` 会清空）

---

## 缓存扫描相关

### `scan-cache.js` 一个都没找到

按顺序：

1. **确认模型在浏览器里渲染过** —— 打开模型页，等 3D 预览转起来，再跑扫描
2. **确认不是 FBX 模型** —— 智能网格是 FBX，缓存扫描只认 GLB。用 `grab.js`
3. **缓存被清了** —— Edge 设置里「清除浏览数据」如果清过缓存，文件就没了
4. **加大上限** —— 默认跳过 600MB 以上的文件，一般不用改

### 扫出来一堆文件但不知道哪个是哪个

`scan-cache.js` 无法知道模型名字。只能：

1. 看文件大小（和页面上显示的模型规模对比）
2. 用 `decode-meshopt.js` 解码后渲染预览图
3. 逐个用 `inspect-model.py` 看面数，和页面上显示的数字对

这正是 `grab.js`（CDP 拦截）比缓存扫描更可靠的原因 —— 它能确认抓到的是哪个模型。
