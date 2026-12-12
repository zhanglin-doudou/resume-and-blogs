#!/usr/bin/env python3
"""生成 Pi Agent vs DSH 架构对比封面（Bauhaus 风格 SVG → HTML → Chrome 截图）。

用法：在项目根目录执行 `python3 scripts/gen_cover.py`，产物写入
blogs/assets/images/pi-dsh-arch-cover.png。依赖本机安装 Google Chrome。
"""
import subprocess
import os

W, H = 2560, 1440
CREAM = "#F2EEE3"
INK = "#12110F"
RED = "#E8402A"
BLUE = "#1B3BFF"
YELLOW = "#F5C518"
MUTE = "#6B675E"

# 右侧插件树整体下移，避开上方文字区（文字 baseline 止于 y≈404）
TREE_DY = 220

# 右侧插件树节点：(cx, cy, color, size)
# 根节点位于右半区中心偏左下，向上分叉生长
nodes = [
    (1900, 980, BLUE, 56),    # root
    (1640, 820, RED, 48),
    (1760, 680, YELLOW, 48),
    (2060, 780, BLUE, 48),
    (2220, 640, RED, 48),
    (1500, 600, BLUE, 44),
    (1640, 460, RED, 44),
    (1860, 500, YELLOW, 44),
    (2080, 470, BLUE, 44),
    (2280, 420, RED, 44),
    (2420, 540, YELLOW, 44),
    (1420, 380, RED, 40),
    (1580, 300, BLUE, 40),
    (1760, 320, RED, 40),
    (1980, 300, YELLOW, 40),
    (2160, 260, BLUE, 40),
    (2360, 300, RED, 40),
    (2480, 400, BLUE, 40),
    (1340, 760, YELLOW, 44),
    (2380, 820, RED, 44),
    (2140, 940, YELLOW, 44),
    (1700, 900, BLUE, 44),
]
nodes = [(cx, cy + TREE_DY, color, size) for (cx, cy, color, size) in nodes]
# 边（父→子索引），构建树连接
edges = [
    (0,1),(0,2),(0,3),(0,4),
    (1,5),(1,18),(2,6),(2,7),(3,8),(3,19),(4,9),(4,10),
    (5,11),(5,12),(6,12),(7,13),(8,14),(9,15),(10,16),(10,17),
    (0,20),(1,21),
]

def rect(cx, cy, size, fill):
    x = cx - size/2; y = cy - size/2
    return f'<rect x="{x:.0f}" y="{y:.0f}" width="{size}" height="{size}" rx="3" fill="{fill}" stroke="{INK}" stroke-width="3"/>'

def line(a, b):
    x1,y1,_,_ = nodes[a]; x2,y2,_,_ = nodes[b]
    return f'<line x1="{x1:.0f}" y1="{y1:.0f}" x2="{x2:.0f}" y2="{y2:.0f}" stroke="{INK}" stroke-width="3" stroke-linecap="round"/>'

tree_svg = "\n".join([line(*e) for e in edges] + [rect(n[0], n[1], n[3], n[2]) for n in nodes])

# 左侧极简分层条
bar_cx = 640
bar_y0 = 760
bar_w = 540
bar_h = 74
gap = 42
bar_colors = [BLUE, RED, BLUE, YELLOW]
bars = []
for i, c in enumerate(bar_colors):
    y = bar_y0 + i*(bar_h+gap)
    bars.append(f'<rect x="{bar_cx-bar_w/2:.0f}" y="{y}" width="{bar_w}" height="{bar_h}" rx="2" fill="{c}" stroke="{INK}" stroke-width="3"/>')

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">
  <rect width="{W}" height="{H}" fill="{CREAM}"/>
  <!-- 外框 -->
  <rect x="14" y="14" width="{W-28}" height="{H-28}" fill="none" stroke="{INK}" stroke-width="10"/>
  <!-- 中轴分隔线 -->
  <line x1="1280" y1="60" x2="1280" y2="{H-60}" stroke="{INK}" stroke-width="4"/>

  <!-- 左侧：PI AGENT -->
  <g font-family="&quot;Helvetica Neue&quot;, Arial, sans-serif">
    <text x="120" y="200" font-size="120" font-weight="900" fill="{INK}" letter-spacing="2">PI AGENT</text>
    <text x="124" y="262" font-size="40" font-weight="700" fill="{MUTE}" letter-spacing="6">极简内核 · 分层扩展</text>
    <line x1="120" y1="300" x2="560" y2="300" stroke="{INK}" stroke-width="5"/>
    <text x="124" y="356" font-size="34" font-weight="500" fill="{INK}">read · write · edit · bash</text>
    <text x="124" y="404" font-size="30" font-weight="400" fill="{MUTE}">system prompt &lt; 1000 tokens</text>
    {''.join(bars)}
    <text x="{bar_cx}" y="{bar_y0 + 4*(bar_h+gap) + 70}" font-size="32" font-weight="700" fill="{INK}" text-anchor="middle" letter-spacing="4">LEAN KERNEL</text>
    <text x="{bar_cx}" y="{bar_y0 + 4*(bar_h+gap) + 112}" font-size="26" font-weight="400" fill="{MUTE}" text-anchor="middle">每一层只加自己需要的能力，不越界</text>
  </g>

  <!-- 右侧：DEEPSEEK HARNESS -->
  <g font-family="&quot;Helvetica Neue&quot;, Arial, sans-serif" text-anchor="end">
    <text x="{W-120}" y="200" font-size="104" font-weight="900" fill="{INK}" letter-spacing="1">DEEPSEEK HARNESS</text>
    <text x="{W-124}" y="262" font-size="40" font-weight="700" fill="{MUTE}" letter-spacing="6">一切皆插件 · 可重组</text>
    <line x1="{W-560}" y1="300" x2="{W-120}" y2="300" stroke="{INK}" stroke-width="5"/>
    <text x="{W-124}" y="356" font-size="34" font-weight="500" fill="{INK}">model · tool · session · sandbox · loop</text>
    <text x="{W-124}" y="404" font-size="30" font-weight="400" fill="{MUTE}">Cordis 插件图 + 只追加事件流</text>
    {tree_svg}
    <text x="{W-124}" y="{H-150}" font-size="32" font-weight="700" fill="{INK}" letter-spacing="4">PLUGIN TREE</text>
    <text x="{W-124}" y="{H-108}" font-size="26" font-weight="400" fill="{MUTE}">挂上去生效，摘下来恢复</text>
  </g>

  <!-- 底部对比标签 -->
  <g font-family="&quot;Helvetica Neue&quot;, Arial, sans-serif">
    <text x="{W/2}" y="{H-70}" font-size="28" font-weight="600" fill="{INK}" text-anchor="middle" letter-spacing="8">AGENT HARNESS · ARCHITECTURE COMPARISON</text>
  </g>
</svg>'''

html_doc = f'''<!doctype html><html><head><meta charset="utf-8"><style>
html,body{{margin:0;padding:0;background:{CREAM};}}
svg{{display:block;}}
</style></head><body>{svg}</body></html>'''

project_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
svg_path = "/tmp/pi-dsh-cover.svg"
html_path = "/tmp/pi-dsh-cover.html"
out_path = os.path.join(project_root, "blogs", "assets", "images", "pi-dsh-arch-cover.png")
os.makedirs(os.path.dirname(out_path), exist_ok=True)
with open(svg_path, "w", encoding="utf-8") as f:
    f.write(svg)
with open(html_path, "w", encoding="utf-8") as f:
    f.write(html_doc)

chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
cmd = [
    chrome, "--headless=new", "--disable-gpu", "--hide-scrollbars",
    f"--window-size={W},{H}",
    f"--screenshot={out_path}",
    "--default-background-color=00000000",
    f"file://{html_path}",
]
r = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
print("chrome rc:", r.returncode)
if r.returncode != 0:
    print(r.stderr[-2000:])
print("exists:", os.path.exists(out_path), os.path.getsize(out_path) if os.path.exists(out_path) else 0)
