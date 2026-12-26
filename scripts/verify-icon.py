# -*- coding: utf-8 -*-
"""采样 icon.png 关键像素，验证曜石光环各元素是否渲染正确。"""
import math
import struct
import sys
import zlib

path = sys.argv[1] if len(sys.argv) > 1 else "build/icon.png"
data = open(path, "rb").read()
pos = 8
idat = b""
while pos < len(data):
    ln = struct.unpack(">I", data[pos : pos + 4])[0]
    typ = data[pos + 4 : pos + 8]
    if typ == b"IHDR":
        w, h = struct.unpack(">II", data[pos + 8 : pos + 16])
    if typ == b"IDAT":
        idat += data[pos + 8 : pos + 8 + ln]
    pos += 12 + ln
raw = zlib.decompress(idat)
stride = w * 4


def px(x, y):
    row = raw[y * (stride + 1) + 1 : (y + 1) * (stride + 1)]
    return tuple(row[x * 4 : x * 4 + 4])


cx = cy = w / 2.0
R = w * 0.462
arc_r = R * 9 / 28
print(f"file={path} size={w}x{h} R={R:.1f} arc_r={arc_r:.1f}")

# 琥珀 #B9893F = (185,137,63)
def is_amber(c):
    return abs(c[0] - 185) < 40 and abs(c[1] - 137) < 40 and abs(c[2] - 63) < 45 and c[3] > 200

ok = True
# 弧覆盖 [115°, 360°)∪[0°, 25°]：上(270)/左(180)/右(0)/起点(115)/终点(25) 应为琥珀
for deg in (270, 180, 0, 115, 25):
    a = math.radians(deg)
    x = int(cx + arc_r * math.cos(a))
    y = int(cy + arc_r * math.sin(a))
    c = px(x, y)
    hit = is_amber(c)
    ok = ok and hit
    print(f"arc @{deg:3d} ({x:3d},{y:3d}) rgba={c} amber={'OK' if hit else 'MISS'}")

# 缺口 [25°, 115°]：中心 70° 与 90°（正下）应为球体色而非琥珀
for deg in (70, 90):
    a = math.radians(deg)
    x = int(cx + arc_r * math.cos(a))
    y = int(cy + arc_r * math.sin(a))
    c = px(x, y)
    hit = not is_amber(c)
    ok = ok and hit
    print(f"gap @{deg:3d} ({x:3d},{y:3d}) rgba={c} not-amber={'OK' if hit else 'FAIL'}")

c = px(10, 10)  # 画布角落应全透明
ok = ok and c[3] == 0
print(f"corner (10,10) rgba={c} transparent={'OK' if c[3] == 0 else 'FAIL'}")

c = px(int(cx), int(cy))  # 球心应为暗色
ok = ok and c[3] == 255 and c[0] < 90
print(f"center rgba={c} dark={'OK' if c[3] == 255 and c[0] < 90 else 'FAIL'}")

print("RESULT:", "PASS" if ok else "FAIL")
sys.exit(0 if ok else 1)
