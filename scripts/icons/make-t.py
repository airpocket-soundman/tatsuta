#!/usr/bin/env python3
"""Writes tatsuta-t.svg, the app icon: a "T" drawn as one pen stroke with two arches and curled ends.

Run after editing the curves below: python3 make-t.py
The Dockerfile renders the SVG; it does not run this script.
"""
import math
from pathlib import Path

# (cubic segments, thin width, thick width, length of the tapered start, of the tapered end)
STROKES = [
    ([((66, 214), (98, 218), (100, 158), (152, 150)), ((152, 150), (190, 144), (228, 158), (256, 178))], 34, 58, 95, 1),
    ([((256, 178), (284, 158), (322, 144), (360, 150)), ((360, 150), (412, 158), (414, 218), (446, 208))], 34, 58, 1, 95),
    ([((256, 176), (260, 240), (246, 312), (256, 362)), ((256, 362), (266, 412), (306, 420), (346, 384))], 40, 70, 1, 90),
]
PEN = math.radians(-35)


def bez(p, t):
    u = 1 - t
    return tuple(u**3 * p[0][i] + 3*u*u*t * p[1][i] + 3*u*t*t * p[2][i] + t**3 * p[3][i] for i in (0, 1))


def ease(x):
    return math.sin(min(x, 1) * math.pi / 2)


def outline(segments, thin, thick, start, end, steps=90):
    points = [bez(s, i / steps) for k, s in enumerate(segments) for i in range(1 if k else 0, steps + 1)]
    length = [0]
    for a, b in zip(points, points[1:]):
        length.append(length[-1] + math.dist(a, b))
    halves = []
    for i in range(len(points)):
        a, b = points[max(i - 3, 0)], points[min(i + 3, len(points) - 1)]
        angle = math.atan2(b[1] - a[1], b[0] - a[0])
        width = thin + (thick - thin) * abs(math.sin(angle - PEN))
        width *= 0.16 + 0.84 * min(ease(length[i] / start), ease((length[-1] - length[i]) / end))
        halves.append(width / 2)
    # The stroke is the union of round dabs along the curve, so tight bends stay smooth.
    # Round the radius first: a diameter that disagrees with it would shift the centre of the arcs.
    return ''.join(f'M{x - r:.2f} {y:.2f}a{r} {r} 0 0 0 {2 * r:.2f} 0a{r} {r} 0 0 0 {-2 * r:.2f} 0z'
                   for (x, y), r in zip(points, (round(h, 1) for h in halves)))


paths = '\n'.join(f'    <path d="{outline(*s)}"/>' for s in STROKES)
# White full-bleed ground: every corner of the PNGs stays white, and the OS applies its own mask.
# The T takes the orange of the former ground (3.7:1 on white).
# The Dockerfile edits <g id="art"> to make the maskable variant.
Path(__file__).with_name('tatsuta-t.svg').write_text(f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="#FFFFFF"/>
  <g id="art">
  <g fill="#C5701F">
{paths}
  </g>
  <path fill="#48684F" d="M362 112C360 74 390 58 430 62C430 98 402 122 362 112Z"/>
  </g>
</svg>
''')
