#!/usr/bin/env python3
"""Which way the road runs at each traffic light: OpenStreetMap export -> shared/light_roads_data.js (HT HUD Max).

The export (Overpass API), saved as JSON:

    [out:json][timeout:600];
    area["ISO3166-1"~"^(NL|BE)$"][admin_level=2]->.a;
    node(area.a)[highway=traffic_signals]->.s;
    .s out skel;
    way(bn.s)[highway];
    out body geom;

For every signal: the direction (0..179 degrees, north 0; a road has no front or back here) of each car road it sits
on, or -1 when it is on no car road (a bicycle, pedestrian or bus-only light). Written as "lat,lon,dir" base-36 with
lat / lon as deltas in 1e-5 degrees. Data (c) OpenStreetMap contributors, ODbL.
"""
import json, math, os, sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
CAR = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'motorway_link', 'trunk_link', 'primary_link',
       'secondary_link', 'tertiary_link', 'unclassified', 'residential', 'living_street', 'service', 'road'}


def b36(n):
    s, neg = '', n < 0
    n = abs(n)
    while True:
        n, r = divmod(n, 36)
        s = '0123456789abcdefghijklmnopqrstuvwxyz'[r] + s
        if n == 0:
            break
    return ('-' if neg else '') + s


def axis(a, b):
    """direction of the line a -> b, folded to 0..179"""
    dy = (b['lat'] - a['lat']) * 111320.0
    dx = (b['lon'] - a['lon']) * 111320.0 * math.cos(math.radians(a['lat']))
    if dx == 0 and dy == 0:
        return None
    return int(round(math.degrees(math.atan2(dx, dy)))) % 180


def rows(data):
    els = data.get('elements', [])
    sig = {e['id']: (e['lat'], e['lon']) for e in els
           if e.get('type') == 'node' and 'lat' in e and 49.0 < e['lat'] < 54.5 and 2.0 < e['lon'] < 7.5}
    dirs = {i: set() for i in sig}
    for w in els:
        if w.get('type') != 'way' or w.get('tags', {}).get('highway') not in CAR:
            continue
        ids, geo = w.get('nodes', []), w.get('geometry', [])
        if len(ids) != len(geo):
            continue
        for k, i in enumerate(ids):
            if i not in sig:
                continue
            a, b = geo[max(0, k - 1)], geo[min(len(geo) - 1, k + 1)]
            d = axis(a, b) if a and b else None
            if d is not None:
                dirs[i].add(d)
    out = set()
    for i, (la, lo) in sig.items():
        for d in (dirs[i] or {-1}):
            out.add((round(la * 1e5), round(lo * 1e5), d))
    return sorted(out)


def main(src):
    out = rows(json.load(open(src, encoding='utf-8')))
    parts, pa, po = [], 0, 0
    for a, o, d in out:
        parts.append(b36(a - pa) + ',' + b36(o - po) + ',' + b36(d))
        pa, po = a, o
    car = sum(1 for r in out if r[2] >= 0)
    print(len(out), 'entries,', car, 'on car roads')
    if len(sys.argv) < 3 and car < 5000:
        sys.exit('too few: looks like a broken download')
    js = ("'use strict';\n// The road's direction at each traffic light (Netherlands, Belgium) from OpenStreetMap,\n"
          "// data (c) OpenStreetMap contributors, ODbL. Made by kit/tools/make_light_roads.py; do not edit by hand.\n"
          "module.exports = '" + ';'.join(parts) + "';\n")
    path = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, 'shared', 'light_roads_data.js')
    open(path, 'w').write(js)


if __name__ == '__main__':
    main(sys.argv[1])
