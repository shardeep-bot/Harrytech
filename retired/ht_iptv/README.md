# HT IPTV

Since 0.8.0 the same app as HT IPTV Pro (`apps/ht_iptv_pro`), under its own name and service socket. package `ht_iptv`, needs the
**IPTV service** (`ht-iptv` 0.1.9) and a GPU renderer (mgu-render) from the Store. A player only. Not yet tried on a car.

## Your account stays yours

The app and this repository contain **no server, user name or password**. Install it and you get an empty sign-in
page: you need your own subscription. Sign-in happens once from your phone: the app shows a QR code, the phone
opens a page the head unit serves on the car's own Wi-Fi, and the login goes from the phone to the head unit,
where only the system can read it. Sign out (Settings) deletes it. See `native/ht-iptv/README.md`.

## Picture and sound

The picture shows only while parked (under 1 km/h and in P); there is no setting that changes that. The sound plays either way.

## Credits

The look follows UHF (an iPhone IPTV player). Third-party code in `lib/` keeps its licence (`LICENSE.third-party`):
leschi's MGU Media Client (park check, keyboard, PNG decoder; MIT), jpeg-js (BSD-3-Clause / Apache-2.0), Project
Nayuki's QR code generator (MIT); fonts: Inter (OFL). The sound route (source 287 to the front speakers) is
Moonride's, as aurelmarius' TVH Player uses it. The service is built from aurelmarius' TVH Player service
(GPL-3.0-or-later).

0.7.6: Profiles in the side bar: add one with the QR code, switch, remove (up to 5). Needs IPTV service 0.1.9.
