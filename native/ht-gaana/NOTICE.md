# HT Gaana service

Copyright (c) 2026 Harrytech, MIT (LICENSE).

Parts from pllanaio's MGU Browser runtime 0.16.1, MIT, Copyright (c) 2026 Leon Pllana:

- `browser-launch` (`src/browser_launch.c`), unchanged
- `audio-bridge` (`src/audio_bridge.c`), changed: a music mode with about a second of sound in reserve
- `gaana-launch` (`src/gaana_launch.c`), written after its backend launcher; linked with musl (LICENSE.musl)

Fonts: Inter Display (`fonts/`, SIL Open Font License).

This is not a Gaana product and is not connected with Gaana. It opens gaana.com's own web player with the owner's own
account and presses its buttons. It does not download, store or decode songs itself, and it does not change what the
account may play.
