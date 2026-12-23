#!/bin/bash
# HT IPTV for LG webOS: fetch the latest build and put it on the TV, then open it.
# Run on the Mac, with the Mac and the TV on the same Wi-Fi and Developer Mode on the TV:
#   curl -fsSL https://raw.githubusercontent.com/shardeep-bot/Harrytech/main/webos/install-tv.sh | bash
# TV address: TV_IP=192.168.178.45 (default below). Nothing is sent anywhere but to the TV.
set -e
TV_IP="${TV_IP:-192.168.178.45}"
IPK_URL="https://github.com/shardeep-bot/Harrytech/releases/download/webos-latest/ht-iptv-tv.ipk"
DIR="$(mktemp -d)"
command -v ares-install >/dev/null 2>&1 || { echo "The webOS tools are missing. Run once: sudo npm i -g @webos-tools/cli"; exit 1; }
if ! ares-setup-device --list 2>/dev/null | grep -q '^tv '; then
  ares-setup-device --add tv -i "host=$TV_IP" -i "port=9922" -i "username=prisoner"
else
  ares-setup-device --modify tv -i "host=$TV_IP" >/dev/null
fi
if ! nc -z -w 3 "$TV_IP" 9922 2>/dev/null; then echo "The TV at $TV_IP does not answer. Check: same Wi-Fi, Developer Mode app open on the TV, address correct (TV_IP=...)."; exit 1; fi
echo "Downloading the latest HT IPTV..."
curl -fL --progress-bar -o "$DIR/ht-iptv-tv.ipk" "$IPK_URL"
echo "Installing on the TV..."
ares-install -d tv "$DIR/ht-iptv-tv.ipk" || { echo "If it asks for a key: run  ares-novacom --device tv --getkey  (passphrase is in the TV's Developer Mode app), then run this again."; exit 1; }
ares-launch -d tv com.harrytech.iptv
rm -rf "$DIR"
echo "Done. HT IPTV is open on the TV."
