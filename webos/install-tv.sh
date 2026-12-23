#!/bin/bash
# HT IPTV for LG webOS: fetch the latest build and put it on the TV, then open it.
# Your settings (login, favourites, hidden categories) are saved from the TV before the update and put back if an update ever loses them.
# Run on the Mac, with the Mac and the TV on the same Wi-Fi and Developer Mode on the TV:
#   curl -fsSL https://raw.githubusercontent.com/shardeep-bot/Harrytech/main/webos/install-tv.sh | bash
# TV address: TV_IP=192.168.178.45 (default below). Nothing is sent anywhere but to the TV; the backup stays in ~/.ht-iptv/ on this Mac.
set -e
TV_IP="${TV_IP:-192.168.178.45}"
RAW="https://raw.githubusercontent.com/shardeep-bot/Harrytech/main/webos"
IPK_URL="https://github.com/shardeep-bot/Harrytech/releases/download/webos-latest/ht-iptv-tv.ipk"
HOME_DIR="$HOME/.ht-iptv"; mkdir -p "$HOME_DIR"; chmod 700 "$HOME_DIR"
DIR="$(mktemp -d)"; BK="$HOME_DIR/backup.json"
command -v ares-install >/dev/null 2>&1 || { echo "The webOS tools are missing. Run once: sudo npm i -g @webos-tools/cli"; exit 1; }
if ! ares-setup-device --list 2>/dev/null | grep -q '^tv '; then
  ares-setup-device --add tv -i "host=$TV_IP" -i "port=9922" -i "username=prisoner"
else
  ares-setup-device --modify tv -i "host=$TV_IP" >/dev/null
fi
if ! nc -z -w 3 "$TV_IP" 9922 2>/dev/null; then echo "The TV at $TV_IP does not answer. Check: same Wi-Fi, Developer Mode app open on the TV, address correct (TV_IP=...)."; exit 1; fi

# the small helper that saves and restores the app's settings
if [ ! -d "$HOME_DIR/node_modules/ws" ]; then (cd "$HOME_DIR" && npm i --no-audit --no-fund ws >/dev/null 2>&1) || echo "(could not install the backup helper; updating without a backup)"; fi
curl -fsSL -o "$HOME_DIR/ht-storage.js" "$RAW/tools/ht-storage.js" || true
storage() {   # dump | restore  (talks to the running app page through the TV's inspector)
  [ -f "$HOME_DIR/ht-storage.js" ] && [ -d "$HOME_DIR/node_modules/ws" ] || return 1
  ares-inspect -d tv com.harrytech.iptv > "$DIR/insp.log" 2>&1 &
  local IP=$!; sleep 7
  local PORT WS OUT
  PORT=$(grep -o 'localhost:[0-9]*' "$DIR/insp.log" | head -1 | cut -d: -f2)
  WS=$(curl -s "localhost:$PORT/json" | grep -o 'ws://[^"]*' | head -1)
  if [ -z "$WS" ]; then kill $IP 2>/dev/null; return 1; fi
  OUT=$(cd "$HOME_DIR" && node ht-storage.js "$WS" "$@" 2>/dev/null) || true
  kill $IP 2>/dev/null; wait $IP 2>/dev/null || true
  printf '%s' "$OUT"
}
echo "Saving your settings from the TV..."
ares-launch -d tv com.harrytech.iptv >/dev/null 2>&1 || true; sleep 3
SAVED="$(storage dump || true)"
if echo "$SAVED" | grep -q '"ht.acc"'; then (umask 077; printf '%s' "$SAVED" > "$BK"); echo "Settings saved on this Mac."; else echo "(nothing to save yet)"; fi

echo "Downloading the latest HT IPTV..."
curl -fL --progress-bar -o "$DIR/ht-iptv-tv.ipk" "$IPK_URL"
echo "Installing on the TV..."
ares-install -d tv "$DIR/ht-iptv-tv.ipk" || { echo "If it asks for a key: run  ares-novacom --device tv --getkey  (passphrase is in the TV's Developer Mode app), then run this again."; exit 1; }
ares-launch -d tv com.harrytech.iptv; sleep 3
NOW="$(storage dump || true)"
if ! echo "$NOW" | grep -q '"ht.acc"' && [ -f "$BK" ]; then echo "The update lost the settings: putting them back..."; storage restore "$BK" >/dev/null || echo "(could not restore; log in again)"; fi
rm -rf "$DIR"
echo "Done. HT IPTV is open on the TV."
