# 把插件图标（信封 + 勾选）画成 180x180 的 PNG，供插件市场卡片使用。
# 不依赖 SVG 渲染器：用 Pillow 的多边形与线条直接绘制。
from PIL import Image, ImageDraw

S = 180          # 输出边长
K = S / 36.0     # 逻辑画布 36x36
ACCENT = (217, 119, 87, 255)   # #D97757
PAPER = (255, 255, 255, 235)   # 信封折线（略带透明）

img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)


def P(x, y):
    return (x * K, y * K)


# 信封主体：7,7 -> 27,25 的圆角矩形
body = [P(7, 7), P(27, 25)]
d.rounded_rectangle(body, radius=2.2 * K, fill=ACCENT)

# 信封“封口”折线：从上边两个角斜向中心，形成一个 V 形。
# 只画两条粗线（而不是填充三角），这样保留下半部分的信封轮廓，看起来才是信封。
V_APEX = (17.0, 17.6)          # V 形的最低点
for dx in (-0.35, 0, 0.35):
    for dy in (-0.35, 0, 0.35):
        d.line([P(7 + dx, 7.6 + dy), P(V_APEX[0] + dx, V_APEX[1] + dy)], fill=PAPER, width=int(1.5 * K))
        d.line([P(27 + dx, 7.6 + dy), P(V_APEX[0] + dx, V_APEX[1] + dy)], fill=PAPER, width=int(1.5 * K))
# V 形最低点的圆头
d.ellipse([P(V_APEX[0] - 0.8, V_APEX[1] - 0.8), P(V_APEX[0] + 0.8, V_APEX[1] + 0.8)], fill=PAPER)

# 勾选标记：位于信封右下方
for dx in (-0.25, 0, 0.25):
    for dy in (-0.25, 0, 0.25):
        d.line([P(21.2 + dx, 25.2 + dy), P(23.8 + dx, 27.8 + dy)], fill=ACCENT, width=int(2.6 * K))
        d.line([P(23.8 + dx, 27.8 + dy), P(28.8 + dx, 22.2 + dy)], fill=ACCENT, width=int(2.6 * K))
for (cx, cy) in ((21.2, 25.2), (23.8, 27.8), (28.8, 22.2)):
    r = 1.3
    d.ellipse([P(cx - r, cy - r), P(cx + r, cy + r)], fill=ACCENT)

out = r"C:\Users\xinyuan.bai\Documents\deepseek-harness\default-workspace\dsh-received-ack\assets\icon-180.png"
img.save(out, "PNG")
print("written:", out, img.size)
