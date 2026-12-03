#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
to-mixamo.py —— 把模型整理成 Mixamo 能直接吃的样子

Mixamo 的硬性要求（不满足会绑歪或直接失败）：
  1. 单一网格（多个部件先 join，否则只有第一个被绑）
  2. 正面朝 -Y，T-Pose 或 A-Pose
  3. 脚底在 Z=0，模型居中在原点
  4. 无骨骼（Mixamo 自己绑；带骨骼会被忽略甚至报错）

用法：
  blender -b --python to-mixamo.py -- <输入> <输出.fbx> [旋转角度]

  旋转角度：Tripo 原生朝向是 +X 朝前，需要绕 Z 轴转 -90° 才朝 -Y。
           省略则自动检测（按包围盒长轴判断，face 朝哪一侧靠 Y 轴深度猜）。

注意：
  这个脚本不做减面。Mixamo 对 5 万面内的模型最稳，超过 20 万面
  上传可能超时。需要减面请先跑 to-fbx.py。
"""

import sys
import os
import math

import bpy
from mathutils import Vector, Matrix


def auto_rotate(obj):
    """粗判朝向：多数角色正面（脸/胸）比背面（背/头发）离中心更近或更平。"""
    bb = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    xs = [p.x for p in bb]
    ys = [p.y for p in bb]
    # X 跨度明显大于 Y 跨度 → 模型是"侧站"的，需要转 90°
    if (max(xs) - min(xs)) > (max(ys) - min(ys)) * 1.15:
        return -90.0
    return 0.0


def main():
    argv = sys.argv
    if "--" not in argv:
        print("用法: blender -b --python to-mixamo.py -- <输入> <输出.fbx> [旋转角度]")
        return 1

    args = argv[argv.index("--") + 1:]
    if len(args) < 2:
        print("参数不足")
        return 1

    src, dst = args[0], args[1]
    rotz = float(args[2]) if len(args) > 2 else None

    if not os.path.exists(src):
        print("输入不存在:", src)
        return 1

    bpy.ops.wm.read_factory_settings(use_empty=True)
    if src.lower().endswith(".fbx"):
        bpy.ops.import_scene.fbx(filepath=src)
    else:
        bpy.ops.import_scene.gltf(filepath=src)

    # 如果带骨骼，先剥离（Mixamo 只要裸网格）
    for obj in list(bpy.context.scene.objects):
        if obj.type == "ARMATURE":
            print("移除原骨骼:", obj.name)
            bpy.data.objects.remove(obj, do_unlink=True)

    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not meshes:
        print("没有网格")
        return 1

    # 合并成单一网格
    bpy.ops.object.select_all(action="DESELECT")
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        print("合并 %d 个部件 → 1 个网格" % len(meshes))
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active

    # 清掉遗留的顶点组（原骨骼已删，组已无意义）
    while obj.vertex_groups:
        obj.vertex_groups.remove(obj.vertex_groups[0])

    # 旋转：用世界空间左乘，避免覆盖 GLTF 导入时自带的 -90° X 轴旋转
    if rotz is None:
        rotz = auto_rotate(obj)
        print("自动判定旋转: %.0f°" % rotz)
    if abs(rotz) > 1e-6:
        obj.matrix_world = Matrix.Rotation(math.radians(rotz), 4, "Z") @ obj.matrix_world
        bpy.context.view_layer.update()

    # 应用变换
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # 居中 + 落地
    bb = [Vector(c) for c in obj.bound_box]
    obj.location.x -= (min(p.x for p in bb) + max(p.x for p in bb)) / 2
    obj.location.y -= (min(p.y for p in bb) + max(p.y for p in bb)) / 2
    obj.location.z -= min(p.z for p in bb)
    bpy.ops.object.transform_apply(location=True, rotation=False, scale=False)

    bb = [Vector(c) for c in obj.bound_box]
    sx = max(p.x for p in bb) - min(p.x for p in bb)
    sz = max(p.z for p in bb) - min(p.z for p in bb)
    print("最终: %d 面, 居中 X ±%.3f, 高 %.3f" % (len(obj.data.polygons), sx / 2, sz))
    print("包围盒: X[%.3f, %.3f] Y[%.3f, %.3f] Z[%.3f, %.3f]" % (
        min(p.x for p in bb), max(p.x for p in bb),
        min(p.y for p in bb), max(p.y for p in bb),
        min(p.z for p in bb), max(p.z for p in bb)))

    bpy.ops.export_scene.fbx(
        filepath=dst,
        use_selection=False,
        embed_textures=True,
        path_mode="COPY",
        add_leaf_bones=False,
        bake_anim=False,
        axis_forward="-Z",
        axis_up="Y",
    )
    print("已导出: %s (%.2f MB)" % (dst, os.path.getsize(dst) / 1048576))
    return 0


if __name__ == "__main__":
    sys.exit(main())
