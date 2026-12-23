# HT IPTV for LG webOS

Every push that changes `webos/ht_iptv_tv` is built automatically into the release `webos-latest`.
Sideload (LG Developer Mode on, TV registered with `ares-setup-device` as `tv`):

    curl -L -o ht-iptv-tv.ipk https://github.com/shardeep-bot/Harrytech/releases/download/webos-latest/ht-iptv-tv.ipk
    ares-install -d tv ht-iptv-tv.ipk
    ares-launch -d tv com.harrytech.iptv

## Update the TV in one command

On the Mac (same Wi-Fi as the TV, Developer Mode on):

    curl -fsSL https://raw.githubusercontent.com/shardeep-bot/Harrytech/main/webos/install-tv.sh | bash

It downloads the latest build, installs it and opens it. Another TV address: `TV_IP=192.168.x.x` in front of `bash`.
