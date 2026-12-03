# 原理详解

## 核心洞察：文件早就在你硬盘上了

Tripo 网页要显示那个 3D 模型，**必须先把模型文件下载到本地**。收费拦的是「导出」这个 UI 动作，不是文件传输本身。

所以问题的本质不是"如何破解导出限制"，而是"如何拿到浏览器已经在下载的那个文件"。

有两条路：

| 路线 | 手段 | 能拿到什么 | 可靠性 |
|---|---|---|---|
| **A. 网络拦截** | CDP 监听 `Network.requestWillBeSent` | GLB / FBX / 带骨骼版，**知道是哪个模型** | 高 |
| **B. 缓存取证** | 扫磁盘按 GLB 魔数还原 | 只有 GLB，**不知道是哪个模型** | 低 |

`grab.js` 是路线 A，`scan-cache.js` 是路线 B。

---

## 路线 A：CDP 网络拦截

### 为什么需要调试端口

Chrome/Edge 的 DevTools 协议（CDP）让你能用 WebSocket 和浏览器内核对话。要开这个通道，浏览器启动时必须带：

```
--remote-debugging-port=9222
```

启动后 `http://127.0.0.1:9222/json/list` 会返回所有页面目标的 WebSocket 地址。

### 为什么必须先关浏览器

同一个 `user-data-dir` 只能被一个进程持有。如果 Edge 已经在跑，你再启动一个带调试端口的实例，**新实例会把命令转发给已有实例然后自己退出** —— 调试端口等于没开。

### 为什么不能复制 Cookies 到临时 profile

老办法（很多教程还在用）：

```powershell
Copy-Item "$src\Network\Cookies" "$dst\Network\Cookies"
```

**这个办法在 2024 年后的 Edge 上失效了。**

原因是 Edge 引入了 **App-Bound Encryption**（应用绑定加密）：Cookies 数据库用的密钥不是固定的，而是绑定到"哪个应用的哪个 profile 路径"派生的。换了 profile 目录，密钥派生不出来，解密失败 → 所有 Cookie 读出来是空的 → 页面显示未登录。

所以现在必须用**原始** `--user-data-dir`。代价是必须关掉现有窗口。

### 拦截流程

```javascript
// 1. 找到目标页面
const pages = await listPages();          // GET /json/list
const page = pages.find(p => p.url.includes(uuid));

// 2. 连上它的 WebSocket
const ws = new WebSocket(page.webSocketDebuggerUrl);

// 3. 开启网络域
await send('Network.enable');

// 4. 监听请求
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.method === 'Network.requestWillBeSent') {
    const url = msg.params.request.url;
    if (/tripo_model|tripo_rigging|\.glb|\.fbx/.test(url)) {
      // 拿到带 auth_key 的直链
    }
  }
};

// 5. 刷新页面触发重新加载
await send('Page.reload', { ignoreCache: true });
```

为什么要刷新？因为模型可能已经在打开页面时加载完了，`Network.enable` 开得晚就错过请求了。刷新强制重新加载。

### 为什么要按四种前缀匹配

Tripo 的文件命名：

```
tripo_model_<uuid>_meshopt.glb      普通生成
tripo_pbr_model_<uuid>_meshopt.glb  PBR 版（贴图更全）
tripo_rigging_<uuid>_meshopt.glb    带骨骼版（点过"绑骨"才有）
tripo_texture_<uuid>_meshopt.glb    纯贴图包
```

**还有 FBX**：智能网格（Smart Mesh）和重拓扑的输出是 `tripo_model_<uuid>.fbx`，不带 `_meshopt` 后缀（FBX 不用 meshopt 压缩）。

只匹配 `tripo_model_` 会漏掉另外三种；只匹配 `.glb` 会漏掉 FBX。

### auth_key 是什么

CDN 直链形如：

```
https://studio.cdn.tripo3d.com/tripo-studio/20261125/89b6582c-.../tripo_model_89b6582c-....fbx
  ?auth_key=1795737600-tmFDLLjG-0-a73fc6aaac826622d46e458165ff4e61
```

`auth_key` 是**每个文件单独签名**的，包含：
- 时间戳（Unix 秒，过期时间）
- 随机串
- HMAC 签名

所以：
- **不能拼接**。给 A 文件的签名对 B 文件无效。
- **会过期**。时间戳到了就返回 403。
- **必须真实拦截**。没法预先构造。

---

## 路线 B：缓存取证

### GLB 的固定结构

GLB 是二进制 glTF，头部 12 字节：

```
偏移 0-3:  magic "glTF"（0x46546C67 小端）
偏移 4-7:  version = 2
偏移 8-11: 文件总长度（字节）
```

紧接 8 字节的 chunk 头：

```
偏移 12-15: JSON chunk 长度
偏移 16-19: chunk 类型 = "JSON"（0x4E4F534A）
偏移 20+:   JSON 内容
```

### 扫描算法

在任意二进制文件里找 `glTF` 字节序列，然后**三层校验**：

1. 版本必须是 2
2. 声明的总长度必须 <= 剩余字节数（否则文件被截断）
3. JSON chunk 长度合理，且能被 `JSON.parse` 解析

三条都过才认为是真 GLB。这样能避免把随机数据误判成模型。

```javascript
function scanBufferForGlb(buf, minBytes) {
  const hits = [];
  let pos = 0;
  while (true) {
    const i = buf.indexOf('glTF', pos, 'ascii');
    if (i < 0) break;
    pos = i + 4;

    const version = buf.readUInt32LE(i + 4);
    const length = buf.readUInt32LE(i + 8);
    if (version !== 2 || length < minBytes) continue;
    if (i + length > buf.length) continue;        // 截断

    const jsonLen = buf.readUInt32LE(i + 12);
    if (jsonLen <= 0 || 20 + jsonLen > length) continue;
    try {
      JSON.parse(buf.slice(i + 20, i + 20 + jsonLen).toString('utf8'));
    } catch { continue; }                          // JSON 不合法

    hits.push({ offset: i, blob: buf.slice(i, i + length) });
  }
  return hits;
}
```

### 为什么要用共享句柄读文件

Windows 上浏览器会对缓存文件加独占锁。`fs.readFile` 直接失败。

Node 的 `fs.openSync(path, 'r')` 在 Windows 上默认用的是"允许共享读"的打开方式，多数情况能读到。真读不到就静默跳过（`readMaybeLocked` 返回 `null`）。

### 为什么这条路找不到 FBX

因为整个算法建立在 **GLB 的固定魔数 `glTF`** 上。FBX 是另一套完全不同的二进制格式（`Kaydara FBX Binary` 头），而且 Tripo 的 FBX 是**服务端按需生成的** —— 你没点导出，服务端根本不会生成那个文件。

这就是为什么智能网格模型必须走路线 A。

---

## 指纹校验：为什么必须做

### 问题

同一个账号下可能有多个外观相似的模型。缓存里也可能同时存在好几个。**抓错模型是真实发生过的**（本工具的开发过程中就踩了这个坑：把混元3D生成的模型当成了 Tripo 的）。

### 判据

Tripo 页面右上角显示：

```
面      1930088
顶点    1011552
```

这两个数字直接来自 GLB 的 accessor 定义：

```
顶点数 = Σ 所有 primitive 的 POSITION accessor.count
面数   = Σ 所有 primitive 的 indices accessor.count / 3
```

所以只要解出 GLB 的 JSON chunk，就能算出和页面显示完全一致的数字。**对上了才是对的模型。**

这就是 `lib/glb.js` 的 `fingerprint()` 干的事。

### 示例

```
面      1937313      ← 页面上显示的
顶点    1028879
```

```
VERTS: 1028879 TRIS: 1937313 SKINS: 0 IMGS: 1
                    ↑ 完全对上
```

---

## meshopt 压缩

### 是什么

`EXT_meshopt_compression` 是 glTF 的一个扩展，用有损量化 + 熵编码压缩顶点数据。Tripo 用它把 50MB 的模型压到 13MB。

### 为什么必须解码

Blender 的 glTF 导入器**不支持**这个扩展，会直接报错：

```
EXT_meshopt_compression is not available
```

### 怎么解

```bash
npx @gltf-transform/cli copy input.glb output.glb
```

`copy` 命令会读入 → 在内存里解压 → 重新写成未压缩的 GLB。

日志里会看到：

```
warn: Decoded EXT_meshopt_compression. Further compression will be lossy.
info: model.glb (12.93 MB) → model_decoded.glb (50.24 MB)
```

体积涨 3.5–4 倍是正常的。解压是**无损**的（量化的损失在压缩时就已经发生了，解压只是还原存储格式）。

---

## Tripo 骨架的特殊性

### 41 根骨的构成

```
Root
├── Hip
│   ├── Pelvis
│   │   ├── L_Thigh ─┬── L_Calf ── L_Foot ── L_ToeBase
│   │   │            ├── L_ThighTwist01
│   │   │            └── L_ThighTwist02
│   │   └── R_Thigh ...（镜像）
│   └── Waist
│       └── Spine01 ── Spine02
│           ├── NeckTwist01 ── NeckTwist02 ── Head
│           ├── L_Clavicle ── L_Upperarm ─┬── L_Forearm ── L_Hand
│           │                             ├── L_UpperarmTwist01
│           │                             └── L_UpperarmTwist02
│           └── R_Clavicle ...（镜像）
```

### 坑：11 根主骨权重为 0

实测（多个模型都一致）：

```
有顶点组但权重为 0 的骨骼：
  Root, Hip, Pelvis,
  L_Thigh, L_Calf, L_Upperarm, L_Forearm,
  R_Thigh, R_Calf, R_Upperarm, R_Forearm
```

**形变实际由 Twist 骨和 Head 承担**。

这不是 bug 也不是减面导致的 —— 原始文件里就是这样。推测 Tripo 的自动绑骨算法把权重全部分配给了"中间层"骨骼。

**影响**：直接拿这套骨架做动画，转动 `L_Thigh` 不会带动大腿。必须：
1. 以 `L_ThighTwist01/02` 为主做动画
2. 或者剥掉骨架用 Mixamo 重绑

### 检查方法

```bash
blender -b --python inspect-model.py -- model.fbx
```

会明确列出权重为 0 的骨骼。

---

## 减面的物理限制

### 为什么建筑减到 6000 面就碎

Tripo 生成的建筑模型不是"一个连续表面"，而是**几百个独立的薄壳件**：
- 每片瓦是一个独立的小曲面
- 栏杆每根柱子是独立圆柱
- 斗拱每个构件是独立块

Decimate 修改器的 `collapse` 模式按全局比例减面。比例 0.3% 时，一个原本 200 面的瓦片只剩 0.6 个面 —— 直接消失或破洞。

### 实测数据

| 原始 | 目标 | 结果 |
|---|---|---|
| 1,883,942 | 199,999 | 细节完整，看不出差别 |
| 1,883,942 | 20,000 | 主体完整，瓦垄变糊，**可用** |
| 1,883,942 | 6,000 | 墙面破洞、飞檐碎裂，**不可用** |

### 角色为什么好一些

角色是**连续蒙皮网格**（一整张皮），没有大量独立薄壳件。减面时面数能均匀分布，2 万面仍能保持轮廓。

但注意：**减面会破坏蒙皮权重**。减到 2 万面时，部分顶点的权重会被合并，可能导致某些骨骼失去影响面。所以角色减面最好在绑骨之前做，或者减面后重新检查权重。

---

## 相关链接

- [Chrome DevTools Protocol 文档](https://chromedevtools.github.io/devtools-protocol/)
- [glTF 2.0 规范](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html)
- [EXT_meshopt_compression](https://github.com/KhronosGroup/glTF/blob/main/extensions/2.0/Vendor/EXT_meshopt_compression/README.md)
- [gltf-transform](https://gltf-transform.dev/)
- [Mixamo](https://www.mixamo.com/)
