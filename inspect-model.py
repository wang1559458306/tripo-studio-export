#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
inspect-model.py —— 体检：面数 / 骨骼 / 贴图 / 权重覆盖率

用途：拿到模型后先跑这个，确认：
  1. 面数是否和页面上显示的一致（防止抓错模型）
  2. 有没有骨骼、多少根
  3. 贴图几张、分辨率多少
  4. 权重是否真的绑上了（Tripo 有"骨架建了但主骨权重为 0"的坑）

用法：
  blender -b --python inspect-model.py -- <模型文件.fbx|.glb|.gltf>

注意：必须用 Blender 自带的 Python，不能用系统 Python（bpy 只在 Blender 里）。
"""

import sys
import os

import bpy
from mathutils import Vector


def main():
    argv = sys.argv
    if "--" not in argv:
        print("用法: blender -b --python inspect-model.py -- <模型文件>")
        return 1
    args = argv[argv.index("--") + 1:]
    if not args:
        print("缺少模型文件参数")
        return 1

    src = args[0]
    if not os.path.exists(src):
        print("文件不存在:", src)
        return 1

    bpy.ops.wm.read_factory_settings(use_empty=True)
    ext = os.path.splitext(src)[1].lower()
    print("=" * 60)
    print("文件:", os.path.basename(src))
    print("格式:", ext)
    print("=" * 60)

    if ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=src)
    else:
        bpy.ops.import_scene.gltf(filepath=src)

    total_poly = total_verts = 0
    mesh_count = 0
    armatures = []

    for obj in bpy.context.scene.objects:
        if obj.type == "ARMATURE":
            armatures.append(obj)
        elif obj.type == "MESH":
            mesh_count += 1
            total_poly += len(obj.data.polygons)
            total_verts += len(obj.data.vertices)

    print("\n--- 网格 ---")
    print("部件数:", mesh_count)
    print("总面数:", total_poly)
    print("总顶点:", total_verts)

    # 包围盒
    mn = Vector((1e9,) * 3)
    mx = Vector((-1e9,) * 3)
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        for corner in obj.bound_box:
            w = obj.matrix_world @ Vector(corner)
            mn = Vector((min(mn.x, w.x), min(mn.y, w.y), min(mn.z, w.z)))
            mx = Vector((max(mx.x, w.x), max(mx.y, w.y), max(mx.z, w.z)))
    if mx.x > mn.x:
        size = (mx.x - mn.x, mx.y - mn.y, mx.z - mn.z)
        print("包围盒: X[%.3f, %.3f] Y[%.3f, %.3f] Z[%.3f, %.3f]" % (mn.x, mx.x, mn.y, mx.y, mn.z, mx.z))
        print("尺寸: %.3f x %.3f x %.3f" % size)

    print("\n--- 骨骼 ---")
    if not armatures:
        print("无骨骼（静态网格）")
    for arm in armatures:
        bones = [b.name for b in arm.data.bones]
        print("骨架:", arm.name, "共", len(bones), "根")
        print("  骨名:", ", ".join(bones[:40]) + (" ..." if len(bones) > 40 else ""))

    print("\n--- 权重 ---")
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH" or not obj.vertex_groups:
            continue
        weighted = 0
        for v in obj.data.vertices:
            if any(g.weight > 1e-6 for g in v.groups):
                weighted += 1
        pct = 100.0 * weighted / max(1, len(obj.data.vertices))
        print("%s: %d 个顶点组, %d/%d 顶点有权重 (%.1f%%)"
              % (obj.name[:32], len(obj.vertex_groups), weighted, len(obj.data.vertices), pct))

        # 逐骨统计，找出"有组但无权重"的主骨
        counts = {}
        for v in obj.data.vertices:
            for g in v.groups:
                if g.weight > 1e-6:
                    nm = obj.vertex_groups[g.group].name
                    counts[nm] = counts.get(nm, 0) + 1
        empty = [g.name for g in obj.vertex_groups if counts.get(g.name, 0) == 0]
        if empty:
            print("  注意: 以下骨骼权重为 0（转动它们不会带动网格）:")
            print("   ", ", ".join(empty[:20]))

    print("\n--- 贴图 ---")
    imgs = [(i.name, i.size[0], i.size[1]) for i in bpy.data.images if i.size[0] > 0]
    print("贴图数:", len(imgs))
    for name, w, h in imgs[:10]:
        print("  %s  %dx%d" % (name[:48], w, h))
    if len(imgs) > 10:
        print("  ... 另有", len(imgs) - 10, "张")

    print("\n--- 动画 ---")
    acts = [a.name for a in bpy.data.actions]
    print("动作数:", len(acts))
    for a in acts[:10]:
        print(" ", a)

    print("\n" + "=" * 60)
    return 0


if __name__ == "__main__":
    sys.exit(main())
