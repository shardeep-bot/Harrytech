#!/usr/bin/env python3
"""Makes webos/ht_iptv_tv/logos.js, a name -> logo address list for channels whose playlist sends no logo.
Source: the public-domain iptv-org database. Run: python3 tools/make_logos.py channels.json logos.json"""
import json, re, sys, unicodedata

OUT = 'webos/ht_iptv_tv/logos.js'

def key(s):                                             # the same reduction as logoKey() in app.js
    s = unicodedata.normalize('NFKD', s).lower()
    s = ''.join(c for c in s if unicodedata.category(c) != 'Mn')
    return re.sub(r'[^a-z0-9+]', '', s.replace('&', 'and'))

channels = {c['id']: c for c in json.load(open(sys.argv[1])) if not c['is_nsfw'] and not c['closed']}
best = {}
for l in json.load(open(sys.argv[2])):
    u = l['url'].replace('/960px-', '/250px-')      # a small picture is enough for a tile
    if l['channel'] not in channels or l['feed'] or not l['in_use'] or l['format'] == 'SVG' or not u.startswith('https://'):
        continue
    wide = (l['width'] or 9999)
    score = (0 if 'i.imgur.com' not in u else 1, abs(wide - 300))
    if l['channel'] not in best or score < best[l['channel']][0]:
        best[l['channel']] = (score, u)

by_country, by_name = {}, {}
for cid, (_, url) in sorted(best.items()):
    c = channels[cid]
    for n in [c['name']] + c['alt_names']:
        k = key(n)
        if len(k) < 2:
            continue
        by_country.setdefault(c['country'].lower() + ':' + k, url)
        by_name.setdefault(k, {})[cid] = url
# and by name alone, for playlists that give no country or one the collection does not have
table = dict(by_country)
# a name that several countries use: the one from the country earliest in this list
ORDER = ['uk', 'us', 'nl', 'in', 'de', 'fr', 'be', 'it', 'es']
rank = lambda cid: (ORDER.index(channels[cid]['country'].lower()) if channels[cid]['country'].lower() in ORDER else len(ORDER), cid)
table.update({k: v[min(v, key=rank)] for k, v in by_name.items()})
# "Stingray Festival 4K" is also found as "Stingray Festival": the app drops quality words from a playlist's names
QUALITY = re.compile(r'\b(U?HD|FHD|SD|4K|8K|HDR)\b|(?<=\d)4K\b', re.I)
for cid, (_, url) in sorted(best.items(), key=lambda x: rank(x[0])):
    c = channels[cid]
    for n in [c['name']] + c['alt_names']:
        short = key(QUALITY.sub(' ', n))
        if len(short) >= 2 and short != key(n):
            table.setdefault(short, url)
            table.setdefault(c['country'].lower() + ':' + short, url)
with open(OUT, 'w') as f:
    f.write('/* made by tools/make_logos.py from the public-domain iptv-org database */\nwindow.HT_LOGOS = ')
    json.dump(table, f, separators=(',', ':'), sort_keys=True)
    f.write(';\n')
print(len(best), 'logos,', len(table), 'names')
