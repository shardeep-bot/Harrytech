#!/usr/bin/env python3
"""shared/exits_data.js: the motorway exits (number and name) of NL, BE and DE, from an Overpass reply.
Data (c) OpenStreetMap contributors, ODbL.  Usage: make_exits.py reply.json"""
import json, re, sys, time

els = json.load(open(sys.argv[1], encoding='utf-8'))['elements']
rows = set()
for e in els:
    t = e.get('tags', {})
    ref, name = t.get('ref', ''), t.get('name', '')
    ref = re.sub(r'\s+', '', ref).upper()
    name = re.sub(r'[\x00-\x1f|]+', ' ', name).strip()[:48]
    if not re.match(r'^\d{1,3}[A-Z]?$', ref) or not name or 'lat' not in e:
        continue
    rows.add('%.4f|%.4f|%s|%s' % (e['lat'], e['lon'], ref, name))
if len(rows) < 3000:
    sys.exit('only %d exits: a broken download' % len(rows))
with open('shared/exits_data.js', 'w', encoding='utf-8') as f:
    f.write('// Motorway exits of NL, BE and DE: "lat|lon|number|name" lines. (c) OpenStreetMap contributors, ODbL. Made by kit/tools/make_exits.py, %s.\n' % time.strftime('%Y-%m-%d'))
    f.write('module.exports = %s;\n' % json.dumps('\n'.join(sorted(rows)), ensure_ascii=False))
print(len(rows), 'exits')
