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

## Harry HUD (apps/harry_hud)

An M-style head-up display for the X5 xDrive45e (iDrive 7): a rev rail that climbs then runs flat (0-8), gear over
speed, and small readouts for fuel, battery charge and torque / power. Nothing is drawn behind it, so clear glass
stays clear.

- Drawn as a plain image layer through the Cluster renderer (install it from the MGU Store). No shaders.
- It starts on the **test pattern**: rulers every 40 px and frames at 40 / 80 / 120. Note which lines you see whole
  in the windscreen, set Size and Position, then switch HUD to On. The zone numbers in the code come from a G21,
  not an X5.
- Torque comes from the engine signal, so power is the engine's, not the system's, on the plug-in hybrid.
- Battery charge is read from a signal whose value shape is not confirmed: the first values are written to the
  app's log ("battery charge raw") so the parsing can be checked on the car. Electric range in km is not shown.
- Fuel is litres from the instrument cluster's tank signal. Gear comes from the gearbox signal, else learned.

Not yet tried on a car. Build needs your own oap-sdk (see the kit notes); `python3 kit/tools/build.py --preview-only harry_hud`
then `node kit/tools/preview.js dist/harry_hud` runs it on a PC with demo data.
