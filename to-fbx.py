#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
to-fbx.py —— GLB/FBX 转 FBX，可选减面

用途：
  1. Tripo 给的是 GLB，引擎（UE / Unity 老版本）要 FBX → 转换
  2. 展示级高模（190 万面）进游戏必须减面

用法：
  blender -b --python to-fbx.py -- <输入.glb|.fbx> <输出.fbx> [目标面数]

  目标面数省略或传 0 = 不减面（保持原始几何）

关于减面精度的实测结论（重要）：
  减面比例不能一视同仁。Tripo 的建筑模型由大量独立薄壳件组成
  （瓦片、栏杆、斗拱），每个部件分到的面太少会直接破洞。
  实测：
    20 万面  → 细节完整
    2 万面   → 主体完整，瓦垄略糊（建筑类可用）
    6000 面  → 墙面破洞、飞檐碎裂（不可用）
  角色模型因为是连续蒙皮网格，同等面数下表现好得多：
    2 万面   → 可用（前提：保留骨骼权重）
"""

import sys
import os

import bpy
from mathutils import Vector


def main():
    argv = sys.argv
    if "--" not in argv:
        print("用法: blender -b --python to-fbx.py -- <输入> <输出.fbx> [目标面数]")
        return 1

    args = argv[argv.index("--") + 1:]
    if len(args) < 2:
        print("参数不足")
        return 1

    src, dst = args[0], args[1]
    max_faces = int(args[2]) if len(args) > 2 else 0

    if not os.path.exists(src):
        print("输入不存在:", src)
        return 1

    bpy.ops.wm.read_factory_settings(use_empty=True)
    if src.lower().endswith(".fbx"):
        bpy.ops.import_scene.fbx(filepath=src)
    else:
        bpy.ops.import_scene.gltf(filepath=src)

    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    total = sum(len(o.data.polygons) for o in meshes)
    has_arm = any(o.type == "ARMATURE" for o in bpy.context.scene.objects)
    print("原始: %d 个网格, %d 面, 骨骼=%s" % (len(meshes), total, has_arm))

    # 清理 Tripo 包里夹带的杂项网格（无骨骼、无材质、面数极少的球体）。
    # 保护条件：只在带骨骼的模型上按"无顶点组"删 —— 静态模型本来就
    # 没有顶点组，按这个条件删会误伤合法的小部件。名字明确是垃圾球的
    # （棱角球）任何情况都删。
    for obj in list(bpy.context.scene.objects):
        if obj.type != "MESH" or len(obj.data.polygons) >= 200:
            continue
        is_junk_ball = "棱角球" in obj.name
        unweighted_in_rig = has_arm and len(obj.vertex_groups) == 0
        if is_junk_ball or unweighted_in_rig:
            print("  删除杂项网格:", obj.name, len(obj.data.polygons), "面")
            bpy.data.objects.remove(obj, do_unlink=True)

    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    total = sum(len(o.data.polygons) for o in meshes)

    if max_faces and total > max_faces:
        ratio = max_faces / total
        print("减面: %d → %d (ratio=%.5f)" % (total, max_faces, ratio))
        for obj in meshes:
            # 小于 200 面的部件不动，减了反而破坏形状
            if len(obj.data.polygons) <= 200:
                continue
            mod = obj.modifiers.new(name="Decimate", type="DECIMATE")
            mod.ratio = ratio
            mod.use_collapse_triangulate = True
            bpy.context.view_layer.objects.active = obj
            try:
                bpy.ops.object.modifier_apply(modifier=mod.name)
            except RuntimeError as e:
                print("  减面失败（%s）: %s" % (obj.name, e))
        total = sum(len(o.data.polygons) for o in meshes)
        print("减面后: %d 面" % total)

    # 导出 FBX。add_leaf_bones=False 防止多出一堆叶骨；
    # bake_anim=False 保留原有动画曲线不烘焙（Mixamo 的层级报告也会更干净）
    bpy.ops.export_scene.fbx(
        filepath=dst,
        use_selection=False,
        embed_textures=True,
        path_mode="COPY",
        add_leaf_bones=False,
        bake_anim=False,
    )
    size = os.path.getsize(dst) / 1048576
    print("已导出: %s  (%.2f MB)" % (dst, size))
    return 0


if __name__ == "__main__":
    sys.exit(main())
