#!/usr/bin/env python3
"""Speed cameras for HT HUD Max / Pro (the TCA element): OpenStreetMap export -> shared/cameras_data.js.

Export (https://overpass-turbo.eu, Run, Export, raw OSM data):

    [out:json][timeout:300];
    area["ISO3166-1"~"^(NL|BE)$"][admin_level=2]->.a;
    (node(area.a)[highway=speed_camera];
     node(area.a)["enforcement"];);
    out body;

  python3 kit/tools/make_speed_cameras.py export.json

Points within 15 m of each other are one camera; maxspeed (km/h) is kept where mapped. Data (c) OpenStreetMap contributors, ODbL.
"""
import json, math, os, re, sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')


def b36(n):
    s, neg = '', n < 0
    n = abs(n)
    while True:
        n, r = divmod(n, 36)
        s = '0123456789abcdefghijklmnopqrstuvwxyz'[r] + s
        if n == 0:
            break
    return ('-' if neg else '') + s


def limit_of(tags):
    v = tags.get('maxspeed') or tags.get('maxspeed:forward') or tags.get('maxspeed:backward') or ''
    m = re.match(r'^\s*(\d{2,3})\s*$', v)
    return int(m.group(1)) if m else None


def main(src):
    data = json.load(open(src, encoding='utf-8'))
    pts = []
    for e in data.get('elements', []):
        if e.get('type') != 'node' or 'lat' not in e:
            continue
        t = e.get('tags', {})
        if not (t.get('highway') == 'speed_camera' or 'enforcement' in t):
            continue
        if not (49.0 < e['lat'] < 54.5 and 2.0 < e['lon'] < 7.5):
            continue
        pts.append((e['lat'], e['lon'], limit_of(t)))
    out = []
    for la, lo, lim in sorted(pts):
        ky, kx = 111320.0, 111320.0 * math.cos(math.radians(la))
        near = next((o for o in out[-50:] if math.hypot((o[0] - la) * ky, (o[1] - lo) * kx) <= 15), None)
        if near:
            if near[2] is None and lim:
                near[2] = lim
            continue
        out.append([la, lo, lim])
    out.sort(key=lambda p: (round(p[0], 1), p[1]))
    parts, pla, plo = [], 0, 0
    for la, lo, lim in out:
        a, b = round(la * 1e5), round(lo * 1e5)
        parts.append(b36(a - pla) + ',' + b36(b - plo) + (',' + b36(lim) if lim else '')); pla, plo = a, b
    js = ("'use strict';\n// Fixed speed cameras (Netherlands, Belgium) from OpenStreetMap, data (c) OpenStreetMap contributors, ODbL.\n"
          "// " + str(len(out)) + " cameras (" + str(sum(1 for o in out if o[2])) + " with their speed). Made by kit/tools/make_speed_cameras.py; do not edit by hand.\n"
          "module.exports = '" + ';'.join(parts) + "';\n")
    open(os.path.join(ROOT, 'shared', 'cameras_data.js'), 'w').write(js)
    print(len(pts), 'points ->', len(out), 'cameras,', sum(1 for o in out if o[2]), 'with a limit,', len(js), 'bytes')
    note_refresh('cameras', len(out), len(pts), data)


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
