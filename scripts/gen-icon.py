# -*- coding: utf-8 -*-
"""
AiBAR 应用图标生成器（零依赖：手写 PNG 编码器）

产出：
  build/icon.png   512x512  曜石光环（球造型 A）应用/安装包图标
  build/tray.png     32x32  系统托盘图标（同造型）
  build/tray@2x.png  64x64  高分屏托盘备用

设计还原自 AiBAR-UI-Mockups.html「A · 曜石光环」（2026-10-17 重做版）：
  .ball  56px 圆，radial-gradient(120% 120% at 32% 26%, #2E333C, #20232A 55%, #191C22)
         border 1px rgba(255,255,255,.10)，inset 0 1px 0 rgba(255,255,255,.12)
  内嵌 26x26 svg：circle r=9 stroke 2.2 主色 #B9893F，dasharray 42.4/14.1（270° 弧 + 90° 缺口），
         stroke-linecap round，rotate(115)，弧尾（115°）彗点 r=1.9 主色实心
所有比例按「占球半径的比例」缩放，任意尺寸一致。
"""
import math
import os
import struct
import zlib

# —— 设计 token（与 mockups 一致） ——
ACCENT = (0xB9 / 255.0, 0x89 / 255.0, 0x3F / 255.0)          # #B9893F 琥珀金
SPH_STOPS = (                                                # 球体径向渐变三停
    (0x2E / 255.0, 0x33 / 255.0, 0x3C / 255.0),
    (0x20 / 255.0, 0x23 / 255.0, 0x2A / 255.0),
    (0x19 / 255.0, 0x1C / 255.0, 0x22 / 255.0),
)

ARC_START = 115.0        # 弧起点角度（度，屏幕坐标：0=右 90=下 180=左 270=上）
ARC_SPAN = 270.0         # 弧跨度（顺时针）
RIM_A = 0.10             # 边缘亮（border rgba(255,255,255,.10)）
HL_A = 0.12              # 顶部内高光（inset 0 1px 0 rgba(255,255,255,.12)）


def clamp01(v):
    return 0.0 if v < 0.0 else (1.0 if v > 1.0 else v)


def smoothstep(e0, e1, x):
    t = clamp01((x - e0) / (e1 - e0))
    return t * t * (3.0 - 2.0 * t)


def lerp3(a, b, t):
    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)


def sphere_color(t):
    """球体径向渐变：0 -> #2E333C，0.55 -> #20232A，1 -> #191C22。"""
    if t <= 0.55:
        return lerp3(SPH_STOPS[0], SPH_STOPS[1], t / 0.55)
    return lerp3(SPH_STOPS[1], SPH_STOPS[2], (t - 0.55) / 0.45)


def arc_mask(a, start, span, aa_w=0.55):
    """角度掩码：弧内为 1、缺口为 0，边界 ~1.1° 范围内线性过渡（抗锯齿）。
    返回带符号边界距离经 smoothstep 的结果。"""
    aa = (a - start) % 360.0
    if aa <= span:
        dist = min(aa, span - aa)                 # 弧内：到较近弧端的距离
    else:
        dist = -min(aa - span, 360.0 - aa)        # 缺口：到较近弧端的距离（负）
    return smoothstep(0.0, aa_w * 2.0, dist)


def over(o_rgb, o_a, c, a):
    """直通 alpha 的 over 合成：返回 (新直色, 新alpha)。
    权重：顶部 a/new_a，底部 o_a*(1-a)/new_a；顶部不透明时顶部色完全胜出。"""
    if a <= 0.0:
        return o_rgb, o_a
    new_a = o_a + a * (1.0 - o_a)
    if new_a <= 0.0:
        return o_rgb, o_a
    wt = a / new_a
    wb = o_a * (1.0 - a) / new_a
    return (
        c[0] * wt + o_rgb[0] * wb,
        c[1] * wt + o_rgb[1] * wb,
        c[2] * wt + o_rgb[2] * wb,
    ), new_a


def render(size):
    R = size * 0.462                 # 球半径（直径占画布 92.4%）
    arc_r = R * (9.0 / 28.0)         # 琥珀弧半径（mockup: r=9 / 球半径 28）
    stroke = R * (2.2 / 28.0)        # 弧线宽（mockup: 2.2 / 28）
    dot_r = R * (1.9 / 28.0)         # 彗点半径（mockup: 1.9 / 28）
    cap_r = stroke * 0.5             # 圆帽半径
    cx = cy = size / 2.0
    lx, ly = cx - 0.36 * R, cy - 0.48 * R     # 光源中心（32% 26%）
    grad_r = 1.2 * R                          # 120% 渐变半径
    start_a = math.radians(ARC_START)
    end_a = math.radians(ARC_START + ARC_SPAN)    # 弧终点（385° = 25°）
    cap_x = cx + arc_r * math.cos(start_a)
    cap_y = cy + arc_r * math.sin(start_a)
    end_x = cx + arc_r * math.cos(end_a)
    end_y = cy + arc_r * math.sin(end_a)
    dot_x, dot_y = cap_x, cap_y               # 彗点与弧起点重合

    px = bytearray(size * size * 4)
    for y in range(size):
        row = y * size * 4
        for x in range(size):
            fx, fy = x + 0.5, y + 0.5
            dx, dy = fx - cx, fy - cy
            d = math.hypot(dx, dy)

            o_rgb = (0.0, 0.0, 0.0)
            o_a = 0.0

            # —— 1) 曜石球体（径向渐变 + 边缘抗锯齿） ——
            if d < R + 1.0:
                t = clamp01(math.hypot(fx - lx, fy - ly) / grad_r)
                o_rgb, o_a = over(o_rgb, o_a, sphere_color(t), 1.0 - smoothstep(R - 1.0, R + 1.0, d))

            # —— 2) 顶部内高光 + 边缘亮（仅球体范围内） ——
            if d < R - 0.5:
                hl = (1.0 - smoothstep(R - 5.0, R - 1.0, d)) * HL_A
                hl *= 1.0 - smoothstep(R * 0.55, R * 0.85, abs(dx))
                if dy < 0:
                    o_rgb, o_a = over(o_rgb, o_a, (1.0, 1.0, 1.0), hl)
                rim = (1.0 - smoothstep(1.5, 4.5, abs(d - (R - 2.5)))) * RIM_A
                o_rgb, o_a = over(o_rgb, o_a, (1.0, 1.0, 1.0), rim)

            # —— 3) 270° 琥珀弧（圆帽 + 角度抗锯齿） ——
            rd = abs(d - arc_r)
            ring = 1.0 - smoothstep(cap_r - 0.5, cap_r + 0.5, rd)
            ang = math.degrees(math.atan2(dy, dx)) % 360.0
            arc_a = ring * arc_mask(ang, ARC_START, ARC_SPAN)
            # 两端圆帽（stroke-linecap: round，帽体超出弧端半个帽径）
            cd = math.hypot(fx - cap_x, fy - cap_y)
            arc_a = max(arc_a, 1.0 - smoothstep(cap_r - 0.5, cap_r + 0.5, cd))
            ed = math.hypot(fx - end_x, fy - end_y)
            arc_a = max(arc_a, 1.0 - smoothstep(cap_r - 0.5, cap_r + 0.5, ed))
            if arc_a > 0.0:
                o_rgb, o_a = over(o_rgb, o_a, ACCENT, arc_a)

            # —— 4) 弧尾彗点 ——
            dd = math.hypot(fx - dot_x, fy - dot_y)
            dot_a = 1.0 - smoothstep(dot_r - 0.5, dot_r + 0.5, dd)
            if dot_a > 0.0:
                o_rgb, o_a = over(o_rgb, o_a, ACCENT, dot_a)

            i = row + x * 4
            px[i] = int(round(clamp01(o_rgb[0]) * 255))
            px[i + 1] = int(round(clamp01(o_rgb[1]) * 255))
            px[i + 2] = int(round(clamp01(o_rgb[2]) * 255))
            px[i + 3] = int(round(clamp01(o_a) * 255))
    return px


def write_png(path, size, px):
    def chunk(typ, data):
        return (
            struct.pack(">I", len(data))
            + typ
            + data
            + struct.pack(">I", zlib.crc32(typ + data) & 0xFFFFFFFF)
        )

    raw = bytearray()
    stride = size * 4
    for y in range(size):
        raw.append(0)  # filter: None
        raw.extend(px[y * stride : (y + 1) * stride])
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n")
        f.write(chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)))
        f.write(chunk(b"IDAT", zlib.compress(bytes(raw), 9)))
        f.write(chunk(b"IEND", b""))


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    build_dir = os.path.join(here, "..", "build")
    os.makedirs(build_dir, exist_ok=True)

    write_png(os.path.join(build_dir, "icon.png"), 512, render(512))
    write_png(os.path.join(build_dir, "tray.png"), 32, render(32))
    write_png(os.path.join(build_dir, "tray@2x.png"), 64, render(64))
    print("OK: build/icon.png (512), build/tray.png (32), build/tray@2x.png (64)")


if __name__ == "__main__":
    main()
