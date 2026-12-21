# HT IPTV for LG webOS

Sideload (LG Developer Mode on, TV registered with `ares-setup-device`, name e.g. `tv`):

    curl -LO https://github.com/shardeep-bot/Harrytech/raw/main/webos/com.harrytech.iptv_0.1.0_all.ipk
    npm i -g @webos-tools/cli
    ares-install -d tv com.harrytech.iptv_0.1.0_all.ipk
    ares-launch -d tv com.harrytech.iptv
