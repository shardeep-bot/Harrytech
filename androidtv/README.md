# HT IPTV for Google TV / Android TV

The screens are the LG app's own files (`webos/ht_iptv_tv`), shown in a web view; `web/android.js` connects them to
Android's player (Media3 ExoPlayer) underneath. Live streams go through `LiveJoinSource`: it reconnects when the provider
closes the stream and leaves out what is sent twice (`Splicer.java`, the same method as `livebuf.js`).

GitHub Actions builds it on every push and publishes `ht-iptv-androidtv.apk` in the release `androidtv-latest`.
The build's own signature changes every time: sign the .apk again with your own key before installing, so updates keep the login.

Remote: hold OK to add a favourite; down opens the menu while watching.
