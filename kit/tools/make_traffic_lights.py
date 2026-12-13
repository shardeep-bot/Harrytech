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
    # only Europe (the export also holds the Caribbean Netherlands)
    pts = [p for p in pts if 49.0 < p[0] < 54.5 and 2.0 < p[1] < 7.5]
    # join the signals of one junction: greedy, each group is the signals within 40 m of its first one, so a road with a
    # signal every 30 m never chains into one long group
    cell = {}
    g = 0.0005                                       # about 55 m north-south
    for i, (la, lo) in enumerate(pts):
        cell.setdefault((int(la / g), int(lo / g)), []).append(i)
    used = [False] * len(pts)
    out, span = [], 0.0
    for i in range(len(pts)):
        if used[i]:
            continue
        la1, lo1 = pts[i]
        ky, kx = 111320.0, 111320.0 * math.cos(math.radians(la1))
        grp = []
        a0, b0 = int(la1 / g), int(lo1 / g)
        for da in (-1, 0, 1):
            for db in (-1, 0, 1):
                for j in cell.get((a0 + da, b0 + db), []):
                    if not used[j] and math.hypot((pts[j][0] - la1) * ky, (pts[j][1] - lo1) * kx) <= JOIN_M:
                        grp.append(j)
        for j in grp:
            used[j] = True
        cla = sum(pts[j][0] for j in grp) / len(grp); clo = sum(pts[j][1] for j in grp) / len(grp)
        span = max(span, max(math.hypot((pts[j][0] - cla) * ky, (pts[j][1] - clo) * kx) for j in grp))
        out.append((cla, clo))
    print('largest distance from a joined point to one of its signals:', round(span), 'm')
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
    note_refresh('lights', len(out), len(pts), data)


def note_refresh(key, count, total, data):
    """Keep shared/data_info.js up to date: when the map data was refreshed, its OpenStreetMap date, how many."""
    import datetime
    path = os.path.join(ROOT, 'shared', 'data_info.js')
    try:
        txt = open(path, encoding='utf-8').read()
        info = json.loads(txt[txt.index('{'):txt.rindex('}') + 1])
    except Exception:
        info = {}
    osm = (data.get('osm3s') or {}).get('timestamp_osm_base', '')[:10]
    info[key] = {'count': count, 'from': total, 'osm': osm, 'refreshed': datetime.date.today().isoformat()}
    open(path, 'w', encoding='utf-8').write("'use strict';\n// When the HUD's map data (OpenStreetMap, NL + BE) was refreshed. Written by kit/tools/make_*.py; read by the app and the release notes.\nmodule.exports = "
                                            + json.dumps(info, indent=2, sort_keys=True) + ";\n")

if __name__ == '__main__':
    main(sys.argv[1])
