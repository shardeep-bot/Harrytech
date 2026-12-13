#!/usr/bin/env python3
"""Traffic lights for HT HUD Max / Pro: OpenStreetMap export -> shared/lights_data.js.

The export: Overpass API (https://overpass-turbo.eu or https://overpass-api.de/api/interpreter), this query, saved as JSON:

    [out:json][timeout:300];
    area["ISO3166-1"~"^(NL|BE)$"][admin_level=2]->.a;
    node(area.a)[highway=traffic_signals];
    out skel;

  python3 kit/tools/make_traffic_lights.py lights_osm.json

The signals of one junction (each approach mapped on its own) are joined into one point when within 40 m (single-link
clustering on a grid), then written as base-36 deltas in 1e-5 degrees. Data (c) OpenStreetMap contributors, ODbL.
"""
import json, math, os, sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
JOIN_M = 40.0


def b36(n):
    s, neg = '', n < 0
    n = abs(n)
    while True:
        n, r = divmod(n, 36)
        s = '0123456789abcdefghijklmnopqrstuvwxyz'[r] + s
        if n == 0:
            break
    return ('-' if neg else '') + s


def main(src):
    data = json.load(open(src, encoding='utf-8'))
    pts = [(e['lat'], e['lon']) for e in data.get('elements', []) if e.get('type') == 'node' and 'lat' in e]
    # cluster: union-find over a 40 m grid
    parent = list(range(len(pts)))
    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]; i = parent[i]
        return i
    cell = {}
    g = 0.0005                                       # about 55 m north-south
    for i, (la, lo) in enumerate(pts):
        cell.setdefault((int(la / g), int(lo / g)), []).append(i)
    for (a, b), lst in cell.items():
        for da in (-1, 0, 1):
            for db in (-1, 0, 1):
                for j in cell.get((a + da, b + db), []):
                    for i in lst:
                        if i < j:
                            la1, lo1 = pts[i]; la2, lo2 = pts[j]
                            ky, kx = 111320.0, 111320.0 * math.cos(math.radians(la1))
                            if math.hypot((la1 - la2) * ky, (lo1 - lo2) * kx) <= JOIN_M:
                                parent[find(i)] = find(j)
    groups = {}
    for i in range(len(pts)):
        groups.setdefault(find(i), []).append(pts[i])
    out = sorted((sum(p[0] for p in v) / len(v), sum(p[1] for p in v) / len(v)) for v in groups.values())
    out.sort(key=lambda p: (round(p[0], 1), p[1]))
    parts, pla, plo = [], 0, 0
    for la, lo in out:
        a, b = round(la * 1e5), round(lo * 1e5)
        parts.append(b36(a - pla) + ',' + b36(b - plo)); pla, plo = a, b
    js = ("'use strict';\n// Traffic lights (Netherlands, Belgium) from OpenStreetMap, data (c) OpenStreetMap contributors, ODbL.\n"
          "// " + str(len(pts)) + " signals joined into " + str(len(out)) + " junction points. Made by kit/tools/make_traffic_lights.py; do not edit by hand.\n"
          "module.exports = '" + ';'.join(parts) + "';\n")
    open(os.path.join(ROOT, 'shared', 'lights_data.js'), 'w').write(js)
    print(len(pts), 'signals ->', len(out), 'points,', len(js), 'bytes')


if __name__ == '__main__':
    main(sys.argv[1])
