# Tripo Model Export Tool

[中文](README.md) | **English**

The launchers default to [Tripo Studio](https://studio.tripo3d.ai/workspace/generate). Both `studio.tripo3d.ai` and `studio.tripo3d.com` are supported. When the same model is open on both sites, pass the full page URL in quotes to the CLI.

Grab 3D models from [Tripo Studio](https://studio.tripo3d.com) to your local disk — your own generations, and public-asset models shared by others that you opened for preview. Bypasses the web export button's subscription gate. Supports GLB / FBX / rigged versions.

> **Scope**: This tool works on model files your browser has already downloaded while you were viewing them — models generated under your own account, and public-asset models shared by others that you opened. The moment you open a preview, the model file is cached by the browser; the mechanism is identical for your own models and public ones. The tool intercepts files the browser is already downloading; it does not crack the server. For public-asset models, respect the original author's license: personal study and reference are fine; check the license before commercial use or redistribution.

How this differs from similar tools: other approaches export inside the page (browser extensions / userscripts / MCP API calls) and leave once they have a file. This project does two extra things: ① **Cache forensics** — recovers models from the disk cache without a debug port; ② **Fingerprint verification** — matches the GLB accessor counts against the face/vertex numbers shown on the page, so you know you grabbed the model you meant to grab. See [docs/COMPARISON.md](docs/COMPARISON.md) for a detailed comparison.

---

## Why this exists

When Tripo's web app renders a model, **the GLB/FBX file has already been downloaded locally** — the paywall sits on the "Export" button, not on the file itself. So if you watch the browser's network traffic while logged in and intercept the signed `auth_key` direct link, you can download the file directly.

```
Edge (CDP:9222) ──intercept Network.requestWillBeSent──▶ get .glb / .fbx?auth_key=...
      │
      └─▶ Node https download
              │
              ├─▶ [GLB] gltf-transform copy   decode meshopt compression
              │
              └─▶ Blender: export FBX / render preview / decimate (optional)
```

---

## Quick start

### Windows desktop app

The Chinese-language UI uses Edge, Node.js 22+ and the .NET Framework 4.x WPF compiler on 64-bit Windows. Run these commands in PowerShell from the repository root.

```powershell
npm.cmd ci
.\gui\build.ps1
& ".\Tripo 模型下载器.exe"
```

Keep the executable in the repository root. Click **打开 Tripo** to open a separate Edge profile, sign in there and open a model detail page you have permission to save. Tabs with a model UUID appear automatically. Select a tab and click **下载并自动解码** to save a self-contained GLB. Save any pending edits first, as this refreshes the selected page. You can cancel the operation or change the destination. The default is `out/`, and existing files are preserved.

The GUI handles complete GLB previews only. It decodes Meshopt data and checks mesh and texture counts. Use the CLI for other formats. Close the dedicated Edge window when finished.

### macOS desktop app

Same layout and flow as the Windows app (model list, preview, save location, download / cancel). The shell is Electron and reuses `gui/worker.js`; it picks Microsoft Edge, Google Chrome, Chromium, then Brave automatically.

```bash
npm ci
bash gui/macos/build.sh
open "Tripo 模型下载器.app"
```

Requires macOS 12 or later (Apple Silicon or Intel; the script follows your machine, or pass `ELECTRON_ARCH=arm64`). The build downloads and verifies the Electron runtime into `gui/macos/.electron-cache/` and leaves `Tripo 模型下载器.app` in the repository root — it calls the adjacent `gui/worker.js` and `node_modules`, so don't move it to /Applications on its own. No system Node.js is needed (the app bundles its own runtime). Offline builds can pass `ELECTRON_ZIP=/path/to/electron-v45.8.2-darwin-<arch>.zip`.

### Requirements

| Dependency | Version | Notes |
|---|---|---|
| Node.js | **≥ 22** | Required. Uses the global `WebSocket`; below 22 you'd need the `ws` package |
| Edge or Chrome | Any recent version | Used to log in to Tripo |
| Blender | 4.x (optional) | Only for FBX conversion / decimation / previews |
| glTF Transform and meshoptimizer | Pinned in lockfile | Run `npm ci` before decoding or running tests |

### Three steps

```bash
# 1. Launch the browser with a debug port (closes existing windows)
#    Windows:
debug-edge.bat
#    PowerShell:
.\debug-edge.ps1
#    macOS / Linux:
./debug-browser.sh

# 2. In the opened window, confirm you're logged in to Tripo
#    (top-right shows credits, not "Sign up / Log in"),
#    then open the model page you want to export

# 3. Grab it
node grab.js list                      # list pages and their uuids
node grab.js get <first-8-of-uuid> -o ./out     # intercept + download + fingerprint
```

If the downloaded GLB is meshopt-compressed (the fingerprint output will say so), decode it once more:

```bash
node decode-meshopt.js ./out/xxx.glb
```

---

## Commands

### `grab.js` — main tool (CDP interception)

```bash
node grab.js list                       # list all Tripo pages and uuids
node grab.js capture <uuid|keyword>     # intercept links only, no download
node grab.js get <uuid|keyword>         # intercept + download + fingerprint check

Options:
  -o, --out <dir>     output directory (default ./out)
  --wait <ms>         wait time after refresh (default 35000; raise it for slow networks / large models)
  --port <port>       debug port (default 9222)
```

**Five kinds of models can be captured**:

| Prefix | Meaning |
|---|---|
| `tripo_model_<uuid>` | Standard generation |
| `tripo_pbr_model_<uuid>` | PBR version |
| `tripo_rigging_<uuid>` | **Rigged version** (exists only after you rig the model in Tripo) |
| `tripo_texture_<uuid>` | Texture-only package |
| `tripo_convert_<uuid>` | Export bundle (zip packed server-side when you click Export; contains fbx + textures) |

It may also be `.fbx` — **Smart Mesh / retopology** exports FBX, not GLB.

### `grab.js batch` — export every model page in one run

Refreshes each Studio model page in order, intercepts its model URLs and downloads them. Optional keywords filter pages by URL substring.

```bash
node grab.js batch                        # every model detail page
node grab.js batch pbr rigging -o ./out   # only pages whose URL contains pbr / rigging
node grab.js batch --decode               # decode meshopt after downloading
node grab.js batch --concurrency 4        # parallel downloads (default 2, max 8)
node grab.js batch --json > result.json   # JSON summary on stdout, progress on stderr
```

- Pages are refreshed one at a time; links within a page download concurrently, and a URL seen on several pages is fetched once;
- **Resumable downloads**: an existing `.part` resumes with `Range`; if the server ignores it, the file restarts cleanly. Exhausted retries keep `.part` so the next run continues. 403 (`auth_key` expired) is not retried;
- `<out>/manifest.json` is updated atomically after every file (name, uuid, kind, bytes, sha256, verts / tris / images / skins, compression flag, decoded output, error). Re-running only finishes what is missing; existing files are not re-downloaded but still get verified and decoded;
- GLB header length is compared against the real file size — truncated files are reported as failures, never as success. Decoding must keep vertex / triangle / image / skin counts identical or it fails;
- Exit code is 1 if any entry failed.

### `grab.js verify` — offline verification

```bash
node grab.js verify ./out/*.glb
node grab.js verify ./out/tripo_model_xxx.glb --expect 1011552,1930088   # verts,tris
```

Prints size, fingerprint and sha256; exits 1 on truncated files, non-GLB input, or `--expect` mismatch.

### `scan-cache.js` — cache fallback (no debug port)

Use this when the model has already been rendered in the browser and you don't want to restart it:

```bash
node scan-cache.js --out ./out
node scan-cache.js --edge          # scan Edge only
node scan-cache.js --min-bytes 5000000   # keep only files ≥ 5MB (filters fragments)
```

**Limitations** (read these):

- **Finds GLB only, never FBX.** Smart Mesh is FBX; this route is useless for it.
- The cache is LRU-evicted; a model page not opened for a long time is gone.
- Recovered files **can't be attributed to a specific model** — identify them by face count / preview renders manually.
- Cache files currently held by the browser may be unreadable (Windows exclusive locks); the script skips them silently.

### `decode-meshopt.js` — decode meshopt compression

```bash
node decode-meshopt.js input.glb output.glb
node decode-meshopt.js ./out/*.glb          # batch; adds _decoded suffix automatically
```

Dragging a still-compressed file into Blender fails with `EXT_meshopt_compression is not available`.
A ~3.5× size increase after decoding is normal (lossless decompression).

### `inspect-model.py` — model health check

```bash
blender -b --python inspect-model.py -- model.fbx
```

Outputs: face count, vertex count, bounding box, bone count and names, **per-bone weight coverage**, texture list, action list.

It specifically reports "bones that have a vertex group but zero weight" — a known Tripo issue, see below.

### `to-fbx.py` — convert to FBX (optional decimation)

```bash
blender -b --python to-fbx.py -- input.glb output.fbx 20000
blender -b --python to-fbx.py -- input.glb output.fbx        # no decimation
```

### `to-mixamo.py` — prepare a model for direct Mixamo rigging

```bash
blender -b --python to-mixamo.py -- input.glb output.fbx
blender -b --python to-mixamo.py -- input.glb output.fbx -90   # manual rotation
```

---

## Pitfalls (sorted by pain)

### 1. Cookies can't be copied across profiles

**Symptom**: Copy the `Cookies` file to `%TEMP%\edge_prof3`, launch, and the page still shows "Sign up / Log in".

**Cause**: Recent Edge versions use **App-Bound Encryption**; the cookie decryption key is bound to the original profile path. A different directory means the key doesn't match — effectively logged out.

**Fix**: Use the **original** `--user-data-dir`; don't copy. The cost: you must close the running Edge before adding a debug port.

### 2. Matching only `tripo_model_` misses models

Model filenames use four prefixes (table above). Use a wildcard like `tripo_[a-z_]+_<uuid>` to catch them all.

### 3. Smart Mesh exports FBX, not GLB

If your model came from Smart Mesh / retopology, the intercepted file is `.fbx`. Every approach that scans the disk cache for the `glTF` magic number is **permanently useless** for it — this is where many people get stuck.

### 4. `auth_key` expires

Signatures live about 1–2 hours; expired ones return **403**. Download soon after intercepting. Re-intercepting requires refreshing the page.

### 5. `curl` can't reach port 9222

In this environment the system proxy hijacks requests to `127.0.0.1:9222`; `curl http://127.0.0.1:9222/json/list` returns empty.
**Use Node's `http.get`**, or PowerShell's `Invoke-WebRequest -UseBasicParsing`.

### 6. Node can't find the `ws` module

Don't `require('ws')`. Node ≥ 22 ships a global `WebSocket`; use it directly.

### 7. `el.click()` doesn't trigger the 3D preview

Send real `mousePressed` + `mouseReleased` via CDP `Input.dispatchMouseEvent`, with coordinates from the center of `getBoundingClientRect()`.

### 8. Tripo rigs have 11 main bones with zero weight

**Symptom**: `inspect-model.py` shows 41 bones and 41 vertex groups, but `Root / Hip / Pelvis / L_Thigh / L_Calf / L_Upperarm / L_Forearm` (and right-side mirrors) all have zero weight.

**Truth**: Decimation didn't eat them — **they are zero in the original file**. Deformation is carried entirely by the Twist bones (`L_ThighTwist01/02`, etc.) and `Head`.

**Impact**: Animating the main bones won't move the mesh. Either animate around the Twist bones, or use `to-mixamo.py` to strip the rig and re-rig cleanly in Mixamo.

### 9. Decimation ratios aren't one-size-fits-all

Measured (Tripo Chinese building, 1.9M faces originally):

| Target faces | Result |
|---|---|
| 200,000 | Full detail |
| 20,000 | Body intact, roof tiles slightly soft — usable floor for buildings |
| 6,000 | **Holes in walls, shattered eaves — unusable** |

Why: buildings are many independent thin shells (tiles, railings, brackets); too few faces per part and they break. Character models are continuous skinned meshes and fare far better at the same face count.

### 10. Tripo packages smuggle in junk meshes

Some model packages include an 80-face sphere named `棱角球` (no bones, no material) that stretches the bounding box to ±1.0, making previews tiny. `to-fbx.py` deletes it automatically (rule: no vertex groups + fewer than 200 faces).

### 11. Don't overwrite preview camera rotation with `rotation_euler`

GLTF-imported objects carry a `-90°` X rotation. Writing `obj.rotation_euler[2] = angle` overwrites it and the model falls over.
Left-multiply in world space instead:

```python
obj.matrix_world = Matrix.Rotation(math.radians(angle), 4, 'Z') @ obj.matrix_world
```

---

## Mixamo rigging notes

`to-mixamo.py` does these four things (Mixamo's hard requirements):

| Requirement | Handling |
|---|---|
| Single mesh | `join` all parts into one |
| Facing -Y | Rotate around Z (Tripo natively faces +X; needs -90°) |
| Feet at Z=0, centered | Translate, then `transform_apply` |
| No skeleton | Delete the existing Armature and vertex groups |

**Face count**: ≤ 50k is safest. 1.49M faces may time out on upload. Decimate with `to-fbx.py` first if needed.

**After upload**: Mixamo asks you to mark chin, wrists, and knees, then Auto-Rigger generates a 65-bone Mixamo skeleton.

---

## Project layout

```
.
├── grab.js                 # main entry: CDP interception + download + fingerprint
├── scan-cache.js           # cache fallback scan (GLB only)
├── decode-meshopt.js       # decode EXT_meshopt_compression
├── inspect-model.py        # Blender model health check
├── to-fbx.py               # convert to FBX / optional decimation
├── to-mixamo.py            # prepare for Mixamo
├── debug-edge.bat          # Windows: launch debug Edge
├── debug-edge.ps1          # Windows PowerShell version
├── debug-browser.sh        # macOS / Linux
├── lib/
│   ├── cdp.js              # minimal CDP client (zero dependencies)
│   ├── tripo-urls.js       # URL interception and parsing
│   ├── download.js         # Node https download (resume / retries)
│   ├── batch.js            # batch command: bulk export + manifest
│   └── glb.js              # GLB header parsing / fingerprint / embedded chunk scan
├── gui/
│   ├── worker.js           # shared background worker (JSON lines)
│   ├── App.cs / Main.xaml  # Windows UI (WPF)
│   ├── build.ps1           # Windows build
│   └── macos/              # macOS UI (Electron)
│       ├── main.js         # main process: window / worker / browser launch
│       ├── preload.js
│       ├── helpers.js
│       ├── renderer/       # UI (index.html / app.js / styles.css)
│       └── build.sh        # macOS build
└── docs/
    ├── TROUBLESHOOTING.md  # troubleshooting
    ├── HOW-IT-WORKS.md     # how it works
    └── COMPARISON.md       # comparison with similar projects
```

---

## FAQ

**Q: No links captured?**
Check in order: ① the page actually shows the model (click it manually first) ② you're still logged in ③ raise `--wait` to 60000 ④ see `docs/TROUBLESHOOTING.md`.

**Q: Download returns 403?**
The URL may have expired or the request may only work inside the browser. The `get` command first tries to save a completed GLB preview. Check that the model loads in the browser.

**Q: Face count doesn't match the page?**
You grabbed the wrong model. The "faces / vertices" numbers on the page are the only reliable criterion; `grab.js` prints the fingerprint after download for comparison.

**Q: Can I avoid closing the browser?**
The Windows GUI starts a dedicated Edge profile without closing existing windows. The original debug scripts close the browser, so save your work before running them.

---

## Disclaimer

This tool exports 3D models your browser has already downloaded locally (your own generations, and public-asset models you opened for preview). Follow Tripo's terms of service and respect public-asset authors' licenses. The author is not responsible for users' actions.

---

## License

MIT
