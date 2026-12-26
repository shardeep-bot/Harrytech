# HT IPTV for Google TV / Android TV

The screens are the LG app's own files (`webos/ht_iptv_tv`), shown in a web view; `web/android.js` connects them to
Android's player (Media3 ExoPlayer) underneath. Live streams go through `LiveJoinSource`: it reconnects when the provider
closes the stream and leaves out what is sent twice (`Splicer.java`, the same method as `livebuf.js`).

GitHub Actions builds it on every push and publishes `ht-iptv-androidtv.apk` in the release `androidtv-latest`.
The build's own signature changes every time: sign the .apk again with your own key before installing, so updates keep the login.

Remote: hold OK to add a favourite; down opens the menu while watching.

## Licences

The app includes Jellyfin's Media3 FFmpeg decoder (`org.jellyfin.media3:media3-ffmpeg-decoder`, GPL-3.0, source:
https://github.com/jellyfin/jellyfin-androidx-media) with FFmpeg (LGPL-2.1-or-later, https://ffmpeg.org) for sound the device
cannot decode, such as MP2. The built app as a whole is therefore distributed under the GNU General Public License 3.0; the
licence text is in the app as `gpl-3.0.txt` (from `native/ht-iptv/LICENSE`), and this repository is its source code. It also
includes AndroidX Media3 (Apache-2.0).
