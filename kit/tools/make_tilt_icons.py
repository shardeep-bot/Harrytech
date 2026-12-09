#!/usr/bin/env python3
"""Turns the owner's steering wheel drawing (art/ht_xdrive_steering_wheel.jpg) and his side and rear line drawings of the X5 (art/ht_xdrive_side_rear_views.jpg, white lines on black, side view at the
left with the nose at the left, rear view at the right) into apps/ht_xdrive/tilticons.js as VECTORS for the pitch and roll gauges:
  paths  = the lines, thinned to their centre and traced as polylines (x, y pairs)
  spans  = the inside of the outline as horizontal runs [y, x0, x1] (the dark paint)
  ground = the y of the lowest tyre point (the car stands there)
The steering wheel's thin lines (stitching, dashed seams, small lettering) are opened away first, so its main shapes stay.
  python3 kit/tools/make_tilt_icons.py [source.jpg]
Only the main lines are kept (the gauges show the car about 130 px wide): lines shorter than MIN_LEN and the lines inside the wheels
(spokes) are dropped; the rim circles stay.
"""
import base64, json, os, sys, zlib
import numpy as np, cv2
from PIL import Image
from scipy import ndimage as ndi
from skimage.morphology import skeletonize

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'art', 'ht_xdrive_side_rear_views.jpg')
WHEEL_SRC = os.path.join(ROOT, 'art', 'ht_xdrive_steering_wheel.jpg')
RS_SRC = os.path.join(ROOT, 'art', 'ht_xdrive_rear_steer_icon.jpg')
# the rear steering icon (car from above, front at the top): its two turned rear wheels and the arrow are taken out, the app draws the
# wheels itself, turned by the live angle. Wheel centre x, y, width, length (centre of its line), tilt in the drawing (degrees, clockwise)
RS_WHEELS = [(682, 1468, 108, 252, 15), (1365, 1490, 108, 252, 15)]
RS_ARROW = (470, 1250, 600, 1492)
WIDTHS = {'side': 240, 'rear': 240, 'wheel': 240, 'rearSteer': 120}
MIN_LEN = {'side': 9, 'rear': 8, 'wheel': 10, 'rearSteer': 3}                                       # in traced units (the car is 240 wide)
HUBS = {'side': [(330, 930, 112), (1232, 930, 112)], 'rear': [], 'wheel': [], 'rearSteer': []}           # wheel centre and tyre radius in the source
BOXES = {'side': (60, 300, 1590, 1200), 'rear': (1630, 300, 2560, 1200)}   # x0, y0, x1, y1 in the source: below the labels
S = 3
N8 = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]

full = np.array(Image.open(src).convert('L'))

def trace(a, TW, name):
    ys, xs = np.where(a > 90)
    M = 6
    x0, x1, y0, y1 = xs.min() - M, xs.max() + M, ys.min() - M, ys.max() + M
    cw, ch = x1 - x0 + 1, y1 - y0 + 1
    k = TW / cw
    w, h = int(round(cw * k)), int(round(ch * k))
    lines = a > 90
    closed = ndi.binary_dilation(lines, iterations=6)
    lab, _ = ndi.label(~closed)
    inside = ndi.binary_fill_holes(~(lab == lab[0, 0]))
    crop = lambda arr, size, interp: cv2.resize(arr[y0:y1 + 1, x0:x1 + 1], size, interpolation=interp)
    I = crop(inside.astype(np.uint8) * 255, (w, h), cv2.INTER_AREA) > 127
    spans = []
    for y in range(h):
        d = np.flatnonzero(np.diff(np.concatenate(([0], I[y].astype(np.int8), [0]))))
        spans += [[y, int(s), int(e)] for s, e in zip(d[0::2], d[1::2])]
    Lm = crop(lines.astype(np.uint8) * 255, (w * S, h * S), cv2.INTER_AREA) > 100
    pts = set(zip(*np.nonzero(skeletonize(Lm))))
    nb = lambda p: [(p[0] + dy, p[1] + dx) for dy, dx in N8 if (p[0] + dy, p[1] + dx) in pts]
    deg = {p: len(nb(p)) for p in pts}
    seen, paths = set(), []
    def walk(start, nxt):
        path = [start, nxt]; seen.add(frozenset((start, nxt))); prev, cur = start, nxt
        while deg[cur] == 2:
            n = [q for q in nb(cur) if q != prev and frozenset((cur, q)) not in seen]
            if not n: break
            prev, cur = cur, n[0]; seen.add(frozenset((prev, cur))); path.append(cur)
        return path
    for p in [p for p in pts if deg[p] != 2] + list(pts):
        for q in nb(p):
            if frozenset((p, q)) not in seen: paths.append(walk(p, q))
    out = []
    for path in paths:
        c = np.array([[x, y] for y, x in path], np.float32)
        if len(c) < 3: continue
        if len(c) >= 9:
            ker = np.ones(7) / 7; pad = np.pad(c, ((3, 3), (0, 0)), mode='edge')
            sm = np.stack([np.convolve(pad[:, i], ker, mode='valid') for i in range(2)], 1); sm[0], sm[-1] = c[0], c[-1]; c = sm
        ap = cv2.approxPolyDP(c.reshape(-1, 1, 2).astype(np.float32), 0.8, False).reshape(-1, 2) / S
        src_pts = c / S / k + [x0, y0]
        if any((np.hypot(src_pts[:, 0] - hx, src_pts[:, 1] - hy) < 0.72 * hr).all() for hx, hy, hr in HUBS[name]): continue
        if len(ap) >= 2 and np.sum(np.hypot(*np.diff(c / S, axis=0).T)) >= MIN_LEN[name]:
            out.append([round(float(v), 1) for q in ap for v in q])
    ground = round(float((ys.max() - y0) * k), 1)
    return {'w': w, 'h': h, 'ground': ground, 'paths': out, 'spans': spans, 'k': k, 'x0': int(x0), 'y0': int(y0)}

res = {}
for name, (bx0, by0, bx1, by1) in BOXES.items():
    a = np.zeros_like(full); a[by0:by1, bx0:bx1] = full[by0:by1, bx0:bx1]
    res[name] = trace(a, WIDTHS[name], name)
wa = np.array(Image.open(WHEEL_SRC).convert('L'))
wa = np.where(ndi.binary_opening(wa > 90, structure=np.ones((4, 4))), 255, 0).astype(np.uint8)
res['wheel'] = trace(wa, WIDTHS['wheel'], 'wheel')
ra = np.array(Image.open(RS_SRC).convert('L'))
for cx, cy, ww, ll, ang in RS_WHEELS:                       # take the turned wheels out (a little larger than their outline)
    box = cv2.boxPoints(((cx, cy), (ww + 44, ll + 44), ang)).astype(np.int32)
    cv2.fillPoly(ra, [box], 0)
ra[RS_ARROW[1]:RS_ARROW[3], RS_ARROW[0]:RS_ARROW[2]] = 0
r = trace(ra, WIDTHS['rearSteer'], 'rearSteer')
r['wheels'] = [[round((cx - r['x0']) * r['k'], 1), round((cy - r['y0']) * r['k'], 1), round(ww * r['k'], 1), round(ll * r['k'], 1)] for cx, cy, ww, ll, _ in RS_WHEELS]
r['line'] = round(18 * r['k'], 2)                          # the drawing's line width, scaled
res['rearSteer'] = r
for v in res.values():
    for key in ('k', 'x0', 'y0'): v.pop(key, None)
blob = base64.b64encode(zlib.compress(json.dumps(res, separators=(',', ':')).encode(), 9)).decode()
outp = os.path.join(ROOT, 'apps', 'ht_xdrive', 'tilticons.js')
with open(outp, 'w') as f:
    f.write("'use strict';\n// generated by kit/tools/make_tilt_icons.py from the owner's side and rear line drawings; do not edit.\n")
    f.write("module.exports = %s;\n" % json.dumps({'data': blob}))
for n, r in res.items():
    print('%s: %dx%d, ground %.1f, %d paths, %d points, %d spans' % (n, r['w'], r['h'], r['ground'], len(r['paths']), sum(len(p) // 2 for p in r['paths']), len(r['spans'])))
print('tilticons.js %.0f KB' % (os.path.getsize(outp) / 1024))
