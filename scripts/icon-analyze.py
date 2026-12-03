"""测量用户参考图标的几何与配色参数，以及当前生成图标的差异。

参考图：用户截图里的 App 图标（桌面快捷方式），需要排除桌面壁纸背景。
做法：找出「接近白色的横条行」和「蓝色区域」，据此反推蓝色、条高、间距、宽度、圆角。
"""
import sys
from PIL import Image

REF = sys.argv[1]
CUR = sys.argv[2]


def analyze(path, label):
    im = Image.open(path).convert("RGB")
    w, h = im.size
    px = im.load()
    print(f"\n=== {label} {w}x{h} ===")

    # 统计最常见的颜色（量化到 8 级）找出主色
    from collections import Counter
    c = Counter()
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            c[(r // 8 * 8, g // 8 * 8, b // 8 * 8)] += 1
    top = c.most_common(6)
    print("最常见颜色:", top)

    # 白色条：R,G,B 都 > 235
    rows = []
    for y in range(h):
        cnt = 0
        for x in range(w):
            r, g, b = px[x, y]
            if r > 235 and g > 235 and b > 235:
                cnt += 1
        rows.append(cnt)

    bars = []
    inbar = False
    start = 0
    for y, cnt in enumerate(rows):
        if cnt > w * 0.25 and not inbar:
            inbar = True
            start = y
        elif cnt <= w * 0.25 and inbar:
            inbar = False
            bars.append((start, y - 1, y - start))
    if inbar:
        bars.append((start, h - 1, h - start))
    print("白色横条行区间(y0,y1,高度):", bars)

    # 蓝色区域的包围盒
    minx, miny, maxx, maxy = w, h, -1, -1
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            if b > 90 and b > r + 25 and g > r:  # 偏蓝
                minx = min(minx, x); maxx = max(maxx, x)
                miny = min(miny, y); maxy = max(maxy, y)
    if maxx > minx:
        bw, bh = maxx - minx + 1, maxy - miny + 1
        print(f"蓝色包围盒: x {minx}..{maxx} ({bw}), y {miny}..{maxy} ({bh})")
        # 蓝色采样（避开白条与边缘）
        from collections import Counter as C2
        cc = C2()
        for y in range(miny + 2, maxy - 1):
            for x in range(minx + 2, maxx - 1):
                r, g, b = px[x, y]
                if not (r > 200 and g > 200 and b > 200):
                    cc[(r, g, b)] += 1
        print("蓝色最常见:", cc.most_common(3))
        if bars:
            bwid = max(bw, 1)
            print(f"相对尺寸: 条高/方块高 = {[round(bh_ / bh, 3) for _, _, bh_ in bars]}")
            print(f"          间距/方块高 = {[round((bars[i+1][0]-bars[i][1]-1)/bh, 3) for i in range(len(bars)-1)]}")
            print(f"          首条上边距/方块高 = {round((bars[0][0]-miny)/bh, 3)}")
            print(f"          末条下边距/方块高 = {round((maxy-bars[-1][1])/bh, 3)}")


analyze(REF, "用户参考图")
analyze(CUR, "当前生成的图标")
