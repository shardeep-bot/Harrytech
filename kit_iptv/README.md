# kit_iptv

A copy of the `idrive7-apps` kit (github.com/M850i-amn/idrive7-apps, `kit/`) that HT IPTV was written for. Its runtime
differs from `kit/` (full-screen pages, the GPU frame stream, uplink), so `kit/tools/build.py` hands `ht_iptv` to
`kit_iptv/tools/build.py` (the `OWN_KIT` table) and builds every other app with `kit/` as before.

Changes against the original: `KIT` points at this folder, and `build.py` takes `--preview-only` (stage without the BMW SDK).
Licences: `LICENSE.idrive7-apps`, `LICENSE.nickgcode`.
