# 同类项目对比

> 调研记录于 2026-12-03，star 数与安装量为当时数据，可能已变化。

其他方案大多在页面内导出（浏览器扩展 / 油猴脚本 / MCP 调 API），拿到文件就走。本项目多做了两件事：

1. **缓存取证** —— 不开调试端口，也能按 GLB 魔数扫描磁盘缓存把模型还原出来；
2. **指纹校验** —— 用 accessor count 对上页面显示的面数 / 顶点数，确保抓到的是你以为的那个模型。

## 同类项目速览

### 第一档：功能重叠

- **[Etipufhu/TripoRipper](https://github.com/Etipufhu/TripoRipper)**（9 star，JavaScript）：提取 GLB 并处理 meshopt 解压，兼容 Blender。只有 GLB，无 FBX、无缓存取证、无指纹校验。
- **[kaikochumi/meshport](https://github.com/kaikochumi/meshport)**（3 star，MIT，浏览器扩展）：Tripo + Meshy 多格式导出（STL / OBJ / glTF / GLB / FBX），页面内解码、不上传数据。形态是扩展，与本项目的命令行 + CDP 外部拦截不同。
- **[freeAami/tripo-export](https://github.com/freeAami/tripo-export)**（3 star）：本地导出 GLB / glTF / OBJ / STL / 3MF / FBX / USDZ / blend，另有 Netlify 托管的网页版。

### 第二档：思路不同，目的相同

- **[rrbkabir2/Tripo3D.ai-Model-Downloader-Exporter](https://github.com/rrbkabir2/Tripo3D.ai-Model-Downloader-Exporter)**（1 star）：不拦截网络，直接调用 Three.js 场景的 GLTFExporter 把内存中的模型重新序列化。很巧妙，但不保证与原始文件字节一致。
- **[Neko-Yukari/tripo-studio-mcp](https://glama.ai/mcp/servers/Neko-Yukari/tripo-studio-mcp)**（MCP server，18 个工具）：调用 Tripo 内部 API 直接下载。其文档证实了一个关键细节：FBX 导出实际是在浏览器本地完成的（assimp wasm 转换），服务端 export 接口返回空数据。
- **[Greasy Fork: Tripo3D Model Downloader](https://greasyfork.org/en/scripts/580535-tripo3d-model-downloader)**（油猴脚本，672 次安装）：Fetch + XHR 页面内拦截，本地转换 GLB → STL / OBJ / FBX / 3MF / GLTF。做法与本项目最接近，区别是运行在页面内，本项目是 Node + CDP 在外部运行。

### 第三档：官方或其他定位

- **[Tripo-Developer/Tripo-Studio-MCP](https://github.com/Tripo-Developer/Tripo-Studio-MCP)**（31 star）：官方，OAuth 正规渠道。
- **[GrinZero/tripo-studio-plugin](https://github.com/GrinZero/tripo-studio-plugin)**（24 star）：Codex 插件，MCP + Blender 本地工具。
- **[JemmaBone/tripo-ue-bridge-pipeline](https://github.com/JemmaBone/tripo-ue-bridge-pipeline)**：Tripo → UE5 批量导入管线。
- **[longcheng4855-a11y/dsh-tripo-mcp](https://github.com/longcheng4855-a11y/dsh-tripo-mcp)**：DSH 插件，OAuth 登录，支持 GLB / FBX / OBJ / STL / USDZ / 3MF。
- **[Van1a/Tripo3D-Vulnerability](https://github.com/Van1a/Tripo3D-Vulnerability)**（1 star）：声称绕过付费导出，但没有代码。
- **[Silentzx2/ForMesh3D](https://github.com/Silentzx2/ForMesh3D)**（11 star）：自托管 3D 生成平台，仅提及 Tripo。

## 能力对比

| 能力 | 本项目 | TripoRipper | meshport | 油猴脚本 | MCP |
|---|---|---|---|---|---|
| CDP 外部拦截 | ✅ | ? | ❌（页面内） | ❌（页面内） | ❌（调 API） |
| **缓存磁盘取证** | ✅ | ❌ | ❌ | ❌ | ❌ |
| **面数指纹校验** | ✅ | ❌ | ❌ | ❌ | ❌ |
| FBX 支持 | ✅ | ❌ | ✅ | ✅ | ✅ |
| 带骨骼版本识别 | ✅ | ❌ | ? | ? | ✅ |
| App-Bound Encryption 说明 | ✅ | ❌ | ? | ❌ | ❌ |
| Tripo 骨骼权重为 0 的问题记录 | ✅ | ❌ | ❌ | ❌ | ❌ |
| 减面精度实测数据 | ✅ | ❌ | ❌ | ❌ | ❌ |
| Blender 工具链 | ✅ | ❌ | ❌ | ✅（转换） | ✅ |

## 本项目的差异

真正独有的两个功能：

1. **缓存取证路线**：不开调试端口，按 GLB 魔数扫描磁盘缓存还原模型。调研中未找到同类实现。
2. **面数指纹校验**：用 accessor count 与页面显示的面数 / 顶点数对照，确认没有抓错模型。

其他项目最多做到"能导出来"，本项目解决的是"**确认导对的是哪一个**"。这来自实测教训：曾差点把混元3D的模型当成 Tripo 的交付，指纹校验就是为此而生。
