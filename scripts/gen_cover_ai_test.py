#!/usr/bin/env python3
"""生成《软件 AI 自动化测试》封面（Bauhaus 风格 SVG → HTML → Chrome 截图）。

用法：在项目根目录执行 `python3 scripts/gen_cover_ai_test.py`，
产物写入 blogs/assets/images/ai-automated-testing-cover.png。依赖本机 Google Chrome。
"""
import os
import subprocess

W, H = 2560, 1440
CREAM = "#F2EEE3"
INK = "#12110F"
RED = "#E8402A"
BLUE = "#1B3BFF"
YELLOW = "#F5C518"
MUTE = "#6B675E"

FONT = '"Helvetica Neue", "PingFang SC", "Microsoft YaHei", Arial, sans-serif'

# ---------- 左侧：闭环流水线（生成 → 审查 → 执行 → 反馈） ----------
pipe_y = 930
pipe_size = 84
pipe_xs = [162, 318, 474, 630]
pipe_colors = [RED, BLUE, YELLOW, INK]
pipe_labels = ["生成", "审查", "执行", "反馈"]

pipe_blocks = []
for cx, color in zip(pipe_xs, pipe_colors):
    pipe_blocks.append(
        f'<rect x="{cx - pipe_size / 2:.0f}" y="{pipe_y}" width="{pipe_size}" height="{pipe_size}" '
        f'rx="4" fill="{color}" stroke="{INK}" stroke-width="4"/>'
    )
for i in range(len(pipe_xs) - 1):
    x1 = pipe_xs[i] + pipe_size / 2 + 10
    x2 = pipe_xs[i + 1] - pipe_size / 2 - 10
    pipe_blocks.append(
        f'<line x1="{x1:.0f}" y1="{pipe_y + pipe_size / 2:.0f}" x2="{x2:.0f}" y2="{pipe_y + pipe_size / 2:.0f}" '
        f'stroke="{INK}" stroke-width="4" marker-end="url(#arrowInk)"/>'
    )
for cx, label in zip(pipe_xs, pipe_labels):
    pipe_blocks.append(
        f'<text x="{cx}" y="{pipe_y + pipe_size + 52}" font-size="28" font-weight="600" '
        f'fill="{INK}" text-anchor="middle">{label}</text>'
    )

# ---------- 右侧：测试金字塔 ----------
cx = 1800
bars = [
    (960, 720, BLUE, CREAM, "UNIT 60–70%"),
    (816, 520, RED, CREAM, "INTEGRATION 20–30%"),
    (672, 320, YELLOW, INK, "E2E 5–10%"),
]
pyramid = "\n".join(
    f'<rect x="{cx - width / 2:.0f}" y="{y}" width="{width}" height="120" rx="4" '
    f'fill="{fill}" stroke="{INK}" stroke-width="4"/>'
    f'<text x="{cx}" y="{y + 79}" font-size="40" font-weight="800" fill="{text}" '
    f'text-anchor="middle" letter-spacing="2">{label}</text>'
    for y, width, fill, text, label in bars
)

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">
  <defs>
    <marker id="arrowInk" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
      <path d="M0,0 L10,5 L0,10 z" fill="{INK}"/>
    </marker>
  </defs>

  <rect width="{W}" height="{H}" fill="{CREAM}"/>
  <rect x="14" y="14" width="{W - 28}" height="{H - 28}" fill="none" stroke="{INK}" stroke-width="10"/>
  <line x1="1280" y1="60" x2="1280" y2="{H - 60}" stroke="{INK}" stroke-width="4"/>

  <g font-family='{FONT}'>
    <!-- 左侧标题区 -->
    <text x="120" y="170" font-size="30" font-weight="700" fill="{MUTE}" letter-spacing="10">SOFTWARE QUALITY / 2026</text>
    <text x="118" y="330" font-size="132" font-weight="900" fill="{INK}" letter-spacing="-2">AI AUTOMATED</text>
    <text x="118" y="470" font-size="132" font-weight="900" fill="{INK}" letter-spacing="-2">TESTING</text>
    <line x1="120" y1="536" x2="900" y2="536" stroke="{INK}" stroke-width="6"/>
    <text x="122" y="616" font-size="56" font-weight="700" fill="{INK}">软件 AI 自动化测试</text>
    <text x="122" y="686" font-size="30" font-weight="400" fill="{MUTE}">从测试分层到测试 Agent：判据 · 环境 · 闭环</text>

    <!-- 左侧：闭环流水线 -->
    <text x="121" y="856" font-size="26" font-weight="700" fill="{MUTE}" letter-spacing="6">CLOSED LOOP / 夜间生成 · 白天审核</text>
    {''.join(pipe_blocks)}

    <!-- 左侧：几何装饰 -->
    <circle cx="790" cy="1128" r="112" fill="{BLUE}" stroke="{INK}" stroke-width="6"/>
    <rect x="866" y="1052" width="80" height="80" rx="4" fill="{YELLOW}" stroke="{INK}" stroke-width="4"/>

    <!-- 右侧：金字塔说明 -->
    <g text-anchor="end">
      <text x="{W - 120}" y="190" font-size="30" font-weight="700" fill="{MUTE}" letter-spacing="8">TEST PYRAMID</text>
      <text x="{W - 120}" y="272" font-size="40" font-weight="700" fill="{INK}">越往上越少，越往上越贵</text>
      <line x1="{W - 720}" y1="312" x2="{W - 120}" y2="312" stroke="{INK}" stroke-width="5"/>
    </g>

    {pyramid}

    <g text-anchor="middle">
      <text x="{cx}" y="1150" font-size="28" font-weight="600" fill="{INK}">判据确定 → Agent 自主裁决</text>
      <text x="{cx}" y="1200" font-size="28" font-weight="400" fill="{MUTE}">判据模糊 → 人工裁决</text>
    </g>

    <!-- 底部条 -->
    <text x="{W / 2}" y="{H - 72}" font-size="26" font-weight="600" fill="{MUTE}" text-anchor="middle" letter-spacing="10">SEED · FIXTURE · PLAYWRIGHT · AGENT</text>
  </g>
</svg>'''

html_doc = f'''<!doctype html><html><head><meta charset="utf-8"><style>
html,body{{margin:0;padding:0;background:{CREAM};}}
svg{{display:block;}}
</style></head><body>{svg}</body></html>'''

project_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
svg_path = "/tmp/ai-test-cover.svg"
html_path = "/tmp/ai-test-cover.html"
out_path = os.path.join(project_root, "blogs", "assets", "images", "ai-automated-testing-cover.png")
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
