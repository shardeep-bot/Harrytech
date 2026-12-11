#!/usr/bin/env python3
"""Average-speed zones (trajectcontroles) for HT HUD Max / Pro: OpenStreetMap export -> shared/avgzones.js.

The export: Overpass API (https://overpass-turbo.eu or https://overpass-api.de/api/interpreter), this query, saved as JSON:

    [out:json][timeout:240];
    area["ISO3166-1"~"^(NL|BE)$"][admin_level=2]->.a;
    rel(area.a)[type=enforcement][enforcement=average_speed];
    out body geom;

  python3 kit/tools/make_avg_zones.py zones_osm.json

Each relation becomes one zone (one direction): the road from its 'from' node to its 'to' node along the member ways' geometry
(joined end to end), or, without ways, through its 'device' nodes in order. Its limit is maxspeed, with maxspeed:conditional kept for
the app to apply by time of day. Data (c) OpenStreetMap contributors, ODbL.
"""
import json, math, os, sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')


def dist(a, b):
    ky, kx = 111320.0, 111320.0 * math.cos(math.radians((a[0] + b[0]) / 2))
    return math.hypot((a[0] - b[0]) * ky, (a[1] - b[1]) * kx)


def chain(ways, start, info=None):
    """Joins way geometries end to end, starting at the way end nearest `start` (or, with start None, at a loose end).
    info (dict) gets 'fwd' / 'rev': how many ways were taken in their own direction or reversed."""
    ways = [w[:] for w in ways if len(w) >= 2]
    if not ways:
        return []
    fwd = rev = 0
    if start is None:                              # no start point: begin at an end that no other way touches
        ends = [(k, e) for k in range(len(ways)) for e in (0, -1)]
        loose = [(k, e) for k, e in ends if not any(dist(ways[k][e], ways[j][f]) < 30 for j in range(len(ways)) if j != k for f in (0, -1))]
        k, e = loose[0] if loose else (0, 0)
        start = ways[k][e]
    i = min(range(len(ways)), key=lambda k: min(dist(ways[k][0], start), dist(ways[k][-1], start)))
    w = ways.pop(i)
    if dist(w[0], start) <= dist(w[-1], start):
        path = w; fwd += 1
    else:
        path = w[::-1]; rev += 1
    while ways:
        end = path[-1]
        j = min(range(len(ways)), key=lambda k: min(dist(ways[k][0], end), dist(ways[k][-1], end)))
        w = ways[j]
        d0, d1 = dist(w[0], end), dist(w[-1], end)
        if min(d0, d1) > 60:                       # not connected: stop (a stray member)
            break
        ways.pop(j)
        if d0 <= d1:
            fwd += 1
        else:
            rev += 1
        path += (w if d0 <= d1 else w[::-1])[1:]
    if info is not None:
        info['fwd'], info['rev'] = fwd, rev
    return path


def cut(path, a, b):
    """The piece of path between the points nearest a and b."""
    ia = min(range(len(path)), key=lambda k: dist(path[k], a))
    ib = min(range(len(path)), key=lambda k: dist(path[k], b))
    if ia > ib:
        return None
    return [a] + path[ia + 1:ib] + [b]


def simplify(path, tol=6.0):
    """Drops points that lie within tol metres of the line through their neighbours (keeps the shape, fewer points)."""
    if len(path) <= 2:
        return path
    out = [path[0]]
    for k in range(1, len(path) - 1):
        a, p, b = out[-1], path[k], path[k + 1]
        ab = dist(a, b)
        if ab < 1:
            continue
        # area-based distance of p from line a-b
        ky, kx = 111320.0, 111320.0 * math.cos(math.radians(p[0]))
        ax, ay, bx, by, px, py = a[1] * kx, a[0] * ky, b[1] * kx, b[0] * ky, p[1] * kx, p[0] * ky
        d = abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / ab
        if d > tol or dist(a, p) > 800:
            out.append(p)
    out.append(path[-1])
    return out


def num(v):
    try:
        return int(str(v).split(';')[0].strip())
    except ValueError:
        return None


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else 'zones_osm.json'
    els = json.load(open(src))['elements']
    zones, skipped = [], []
    for r in els:
        if r.get('type') != 'relation':
            continue
        t, mem = r.get('tags', {}), r.get('members', [])
        limit = num(t.get('maxspeed')) or num(t.get('average_speed')) or 0   # 0: not mapped (the card shows the average only)
        name = t.get('name') or ('average speed ' + str(r['id']))
        frm = [(m['lat'], m['lon']) for m in mem if m['type'] == 'node' and m.get('role') == 'from' and 'lat' in m]
        to = [(m['lat'], m['lon']) for m in mem if m['type'] == 'node' and m.get('role') == 'to' and 'lat' in m]
        dev = [(m['lat'], m['lon']) for m in mem if m['type'] == 'node' and m.get('role') == 'device' and 'lat' in m]
        ways = [[(g['lat'], g['lon']) for g in m['geometry']] for m in mem if m['type'] == 'way' and m.get('geometry')]
        path = None
        if not frm:
            # no start point: the road pieces in a row; on one-way carriageways OpenStreetMap draws them in the direction of travel,
            # so the row is turned to run the way most of its pieces run. Its ends (or the outer devices on it) are the start and end.
            info = {}
            whole = chain(ways, None, info) if ways else []
            if len(whole) < 2:
                skipped.append(name)
                continue
            if info.get('rev', 0) > info.get('fwd', 0):
                whole = whole[::-1]
            if len(dev) >= 2:
                along = lambda p: min(range(len(whole)), key=lambda k: dist(whole[k], p))
                ds = sorted(dev, key=along)
                path = cut(whole, ds[0], ds[-1]) or whole
            else:
                path = whole
            frm, to = [path[0]], [path[-1]]
        if not (to or dev):
            skipped.append(name)
            continue
        a = frm[0]
        b = to[-1] if to else max(dev, key=lambda p: dist(p, a))
        if not path and ways:
            whole = chain(ways, a)
            if whole and dist(whole[0], a) < 300 and min(dist(p, b) for p in whole) < 300:
                path = cut(whole, a, b)
        if not path:                               # no usable ways: through the devices in order of distance from the start
            path = [a] + sorted([p for p in dev if p != b], key=lambda p: dist(p, a)) + [b]
        path = simplify(path)
        length = sum(dist(path[k], path[k + 1]) for k in range(len(path) - 1))
        if length < 200:
            skipped.append(name)
            continue
        zones.append({'n': name, 'l': limit, 'c': t.get('maxspeed:conditional', ''), 'len': round(length),
                      'p': [[round(p[0], 6), round(p[1], 6)] for p in path]})
    zones.sort(key=lambda z: z['n'])
    out = os.path.join(ROOT, 'shared', 'avgzones.js')
    with open(out, 'w') as f:
        f.write("'use strict';\n// Average-speed zones (Netherlands, Belgium) from OpenStreetMap, data (c) OpenStreetMap contributors, ODbL.\n"
                "// Made by kit/tools/make_avg_zones.py; do not edit by hand.\n")
        f.write('module.exports = ' + json.dumps(zones, separators=(',', ':')) + ';\n')
    print('%d zones, %d skipped (%s), %.0f KB' % (len(zones), len(skipped), ', '.join(skipped[:8]), os.path.getsize(out) / 1024))


if __name__ == '__main__':
    main()
