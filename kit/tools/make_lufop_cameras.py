#!/usr/bin/env python3
"""make_lufop_cameras.py - Belgium's fixed speed cameras from Lufop, as shared/cameras_lufop.js (HT HUD Max 0.7.26).

Lufop (api.lufop.net, data CC BY-SA 4.0, credit "Lufop") has many more fixed speed cameras in Belgium than OpenStreetMap.
The free plan returns at most 200 cameras per request and 10 requests a minute, so Belgium is fetched in squares of about
20 x 20 km (Lufop's m=100), a square that comes back full is split in four; about 185 requests, some 20 minutes.
Only fixed speed cameras are kept (type names "Radar Fixe BE <limit>"), with their limit; red-light cameras and Lufop's
section control start / end points are left out (they carry no road between them and rarely a limit; the HUD's
average-speed zones stay OpenStreetMap's). The HUD merges these with OpenStreetMap's cameras and drops any within 60 m of
one it already has.

  LUFOP_KEY=... python3 kit/tools/make_lufop_cameras.py            fetch and write shared/cameras_lufop.js
  python3 kit/tools/make_lufop_cameras.py --from tiles_dir          write it from squares fetched earlier (JSON lists)
The key: LUFOP_KEY, else the one in shared/lufop.js (since HT HUD Max 0.7.27, the owner chose to keep it in the app).
"""
import datetime, json, os, re, subprocess, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, 'shared', 'cameras_lufop.js')


def get(key, lat, lon, m):
    u = 'https://api.lufop.net/api?key=%s&format=json&nbr=200&q=%.4f,%.4f&m=%d' % (key, lat, lon, m)
    for _ in range(3):
        r = subprocess.run(['curl', '-sS', '-m', '40', '-A', 'Harrytech-HUD/1.0 (+https://github.com/shardeep-bot/Harrytech)', u], capture_output=True)
        try:
            return json.loads(r.stdout or b'null') or []
        except ValueError:
            time.sleep(10)
    return None


def fetch(key):
    found, calls, queue, lat = {}, 0, [], 49.55
    while lat < 51.55:
        lon = 2.6
        while lon < 6.45:
            queue.append((round(lat, 3), round(lon, 3), 100))
            lon += 0.26
        lat += 0.17
    while queue:
        lat, lon, m = queue.pop(0)
        d = get(key, lat, lon, m)
        calls += 1
        if d is None:
            print('no answer for', lat, lon, m)
        else:
            for x in d:
                found[x['ID']] = x
            if len(d) >= 200 and m >= 30:
                for a in (-1, 1):
                    for b in (-1, 1):
                        queue.append((round(lat + a * 0.0425 * m / 100, 4), round(lon + b * 0.065 * m / 100, 4), m // 2))
        if calls >= 190:
            print('stopped at the free plan\'s daily limit')
            break
        time.sleep(6.3)
    print(calls, 'requests,', len(found), 'cameras')
    return list(found.values())


def b36(n):
    s, neg, n = '', n < 0, abs(n)
    while True:
        n, r = divmod(n, 36)
        s = '0123456789abcdefghijklmnopqrstuvwxyz'[r] + s
        if not n:
            break
    return ('-' if neg else '') + s


def write(rows, old=0):
    pts = []
    for x in rows:
        if x.get('pays') != 'BE':
            continue
        m = re.match(r'^(?:BE )?Radar Fixe BE (\d{2,3})$', x.get('name', '').strip())
        if not m:
            continue
        pts.append((float(x['lat']), float(x['lng']), int(m.group(1))))
    pts.sort()
    keep = []
    for p in pts:                                    # the same camera twice (within 15 m): keep one
        if keep and abs(keep[-1][0] - p[0]) < 0.00015 and abs(keep[-1][1] - p[1]) < 0.0002:
            continue
        keep.append(p)
    if old and len(keep) < 0.8 * old:
        sys.exit('only %d cameras against %d before: kept the old list' % (len(keep), old))
    pa = po = 0
    parts = []
    for la, lo, lim in keep:
        a, o = round(la * 1e5), round(lo * 1e5)
        parts.append(b36(a - pa) + ',' + b36(o - po) + ',' + b36(lim))
        pa, po = a, o
    today = datetime.date.today().isoformat()
    with open(OUT, 'w') as f:
        f.write("'use strict';\n")
        f.write('// Fixed speed cameras in Belgium from Lufop (api.lufop.net), data (c) Lufop, CC BY-SA 4.0.\n')
        f.write('// %d cameras, all with their limit, fetched %s. Made by kit/tools/make_lufop_cameras.py; do not edit by hand.\n' % (len(keep), today))
        f.write("module.exports = { count: %d, fetched: '%s', data: '%s' };\n" % (len(keep), today, ';'.join(parts)))
    print('wrote', OUT, len(keep), 'cameras')
    return len(keep)


if __name__ == '__main__':
    if len(sys.argv) > 2 and sys.argv[1] == '--from':
        rows = {}
        for n in os.listdir(sys.argv[2]):
            if n.endswith('.json'):
                for x in json.load(open(os.path.join(sys.argv[2], n))) or []:
                    rows[x['ID']] = x
        rows = list(rows.values())
    else:
        key = os.environ.get('LUFOP_KEY', '').strip()
        if not key:                                  # since HUD Max 0.7.27 the key is in shared/lufop.js (the owner's choice)
            m = re.search(r"key:\s*'([0-9a-f]+)'", open(os.path.join(ROOT, 'shared', 'lufop.js')).read())
            key = m.group(1) if m else ''
        if not key:
            sys.exit('LUFOP_KEY is not set')
        rows = fetch(key)
    old = 0
    try:
        old = int(re.search(r'count: (\d+)', open(OUT).read()).group(1))
    except (OSError, AttributeError):
        pass
    if not rows:
        sys.exit('nothing fetched: kept the old list')
    write(rows, old)
