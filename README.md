# Harrytech

Custom apps for BMW iDrive 7/8 head units (MGU), published as a source for
[mgu-store](https://github.com/robertnisipeanu/mgu-store).

Built on the app kit from [cauliflowermossgrape/idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) (MIT).
Copyright notices are kept in `LICENSE`.

## What is here

| Path | What it is |
| --- | --- |
| `apps/harry_gforce/` | First app: a copy of G-Force under a new id, to learn the layout. Edit `app.json` and `main.js`. |
| `kit/` | The kit's runtime, build tools, preview and emulator (from idrive7-apps). |
| `mgu-repo.json` | Tells the Store how to build `apps/*`. |

Each app needs a **unique** `id` and a unique 4-character `loggingId`
(idrive7-apps uses `OA93`-`OA9F`, this repo `OAH1` and up).
The apps need the `idrive7-renderd` tool, which comes from the idrive7-apps source in the Store.

## Build and preview on your computer

You need Python 3, Node.js 14+ and BMW's SDK extracted from **your own** head unit
(`node kit/tools/extract_sdk.js <x_call app.js>` writes `./oap-sdk/`).
`oap-sdk/` and `dist/` are in `.gitignore`. Never commit them: they contain BMW's code.

```sh
python3 kit/tools/build.py harry_gforce
node kit/tools/preview.js dist/harry_gforce preview wait=10
```

See the idrive7-apps README, section 3, for the full steps.

## Publish and use

1. Push this repo to GitHub as `<you>/Harrytech`.
2. In the Store: Settings, **Add source**, `<you>/Harrytech`, follow a branch (or Tags).
3. Install `Harry G-Force` from the Store, then restart the head unit.

Do not reuse an id from another source: ids are global in the Store.
