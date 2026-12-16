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

## HT HUD (apps/harry_hud)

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

## HT HUD Pro (apps/ht_hud_simple)

0.10.0: the 0.9.16 look (angled rev bar of cells, torque and power tick dials, cell strip, gear, E red / E green for engine / electric)
in the full 560 x 280 HUD box, built on HT HUD Max's engine: a Configurator on the app screen (move, zoom, colour, switch every part,
SAVE / LOAD 1-3, Glass view), the ETA card with a route progress line, sign-style directions with coloured road numbers, alerts
(they take the ETA card's place while shown), RPM / torque / power as text, and the RPM + torque bars (switching them on switches the rev bar off). Wheel slip only for wheels on the same axle (shared slip.js). Zoom / Move replace Size / Position.

A second, simpler head-up display next to HT HUD. A thin angled bar shows the revs; two round dials (picture 560 x 196) show torque and power
(against the dyno peaks in `config.engine`, 870 Nm / 391.5 kW, each figure held at its peak for 5 s with an amber tick, then
back to live; the highest of the drive is written under each dial). A thin regen / drive strip on top comes from the cluster's
eDRIVE needle. The gear shows its programme (D4, S4, M4), and small readouts show WARM / WARMING / COLD (oil and coolant 80 C,
gearbox oil 60 C), what drives the car (ENGINE, ELECTRIC, HYBRID), the hybrid battery % with kWh (charge x
`config.battery.usableKwh`, an estimate) and 12 V. Five colour themes (setting "Colours": Classic, BMW M, Night, Ice, All white with only the revs in colour). "Start with the car" (on by default) lets the platform start the HUD by itself; E in red is the engine, E in green the electric motor. Since HT HUD Max 0.7.4 / Pro 0.11.4 the car's own sport display is read too (FES statusVehicleDynamicEngine: power and torque in % of the maximum the car sends in statusVehicleDynamicEngineMaxValue, else 600 Nm / 290 kW, `config.sportDisplay`; the same figures as the iDrive sport gauges, as Live Data and Car Vitals read them), and the higher of it and engine + electric is shown. The electric motor is added to torque and power, so they show with the engine off too (ELECTRIC mode): it is measured (shared/ev_power.js): the hybrid battery's own power from the battery unit (SME 0x07, pack voltage DDB4 / DD68 / DD66 / DDEF / E54D x current DD69, read-only, about twice a second, as Redline and eDrive read it on an X5 45e), less 1.2 kW for the rest of the car, gives the motor's kW; its Nm is kW x 9549 / the motor's rpm (the engine's rpm when it runs, else from the speed, the gear, the 8-speed ratios, the 3.15 final drive and the tyre), at most 265 Nm. With no reading from the battery unit it falls back to the eDRIVE needle x 265 Nm / 82 kW (an estimate). Outside temperature (HT HUD Max 0.7.5, Max 3 / Pro 0.11.5, top line; off until switched on: `showOutside`; since 0.7.6 / 0.11.6 written "+5.5 °C" at the warm-up text's size, as the car's own cluster shows it, Max 3 in the status row after 12 V; since 0.7.10 / 0.11.10 in every look, on by default, in the middle of the picture under the dials, moved in the Configurator like any part): EnvironmentalInformation ExteriorTemperature, raw x 0.5 - 40 deg C, 255 = none (as Live Data and Car Vitals read it); blue at 3 deg C or colder, like the car's own ice warning. Since HT HUD Max 0.7.25 the app asks the car nothing over the diagnostic link (battery power, hybrid battery charge, rear steering, blind spot, parking) while the car is in P with the engine off, so the car's modules are not kept awake (the owner had 12 V battery warnings after long parks). Lufop cameras (HT HUD Max 0.7.26): Belgium's fixed speed cameras from Lufop (api.lufop.net, data (c) Lufop, CC BY-SA 4.0) are added to OpenStreetMap's (2,417 in shared/cameras_lufop.js, 1,112 of them not in OpenStreetMap; one within 60 m of an OpenStreetMap camera counts as the same). kit/tools/make_lufop_cameras.py fetches them (free plan: about 185 requests); .github/workflows/refresh-lufop.yml runs it once a month and by hand with the repository secret LUFOP_KEY and commits the list, and the car's weekly map refresh downloads that list from the repository; since HT HUD Max 0.7.27 the owner's key is in shared/lufop.js (his choice) and REFRESH MAP DATA asks the Lufop API itself for Belgium (about 100 requests, some 11 minutes, the free plan's 10 a minute), falling back to the repository's list. Lufop's section control points are not used: they carry no road between start and end and rarely a limit. Front camera and gong (HT HUD Max 0.7.26; shared/cam_lights.js, shared/gong.js, after alexp50's Green Light Alert): the traffic light alert takes the colour the car's own front camera sees (de.bmw.environmentalmodel.TrafficLightRecognitionFrontCameraLegacy.RecognitionTrafficLightCamera; red code 1 and green 3 expected at first; since HT HUD Max 0.7.28 red 3 and green 2, as the owner's X5 showed on 16 Dec 2026 (red lights came as green, green as amber); settable as camRedCode / camGreenCode, other codes shown amber; the camera's light alone shows without a distance when the map knows none), a green GO box comes when a light seen red while standing turns green (at most every 8 s), and the head unit's own gong player (de.bmw.infotainment.gp.gongplayer.IGPCommand.requestGong) gives one short BMW gong for a new speed camera ahead and for GO (settings chimeTca, chimeGo). The Diagnostic page's LIGHT CAMERA line shows every colour code the camera sent and the gong's state. In-car map refresh (HT HUD Max 0.7.18 / Pro 0.11.18; shared/map_refresh.js; since HUD Max 0.7.24 the average-speed zones too, built in the car by shared/avgzones_build.js exactly as kit/tools/make_avg_zones.py does, weekly and with REFRESH MAP DATA; HUD Pro is no longer maintained): over the head unit's internet link (the phone's hotspot, the same link the MGU Store uses) the app itself downloads the traffic lights and speed cameras of the Netherlands and Belgium from the Overpass API (overpass-api.de, kumi.systems, private.coffee, then overpass-api.de over plain http in case the car's certificates are too old), builds the same points as the makers below, refuses a drop of more than 20 %, saves them in the app's data folder (map_data.json) and uses them at once; the data built into the app stays the fallback. Once a week while the car stands still (a failed try waits 6 hours), or now with REFRESH MAP DATA on the Diagnostic page; since 0.7.19 / 0.11.19 both HUD apps ask the Store for that internet link (app.json "internet": true, written by the build as package.json "mguInternet": true, the Store's opt-in; without it 0.7.18 got "name not found"); since 0.7.20 / 0.11.20 names are looked up through the Store's own DNS: the head unit's resolver does not reach the internet, so, as the Store's updater does, the app reads the lease mgu-uplink writes it (uplink.json in its data folder: address, DNS servers, dnsSource), asks those servers itself over UDP 53 (bound to dnsSource when given) and connects from the lease address; the MAP REFRESH line shows the lease, or "no uplink lease"; the page's MAP DATA line shows the counts, the refresh date, the map's date and where the data came from (built into the app / refreshed in the car), and MAP REFRESH the last try and, when it failed, why in plain words (no internet, blocked by the car, a server's answer). Map data refresh on GitHub (since HT HUD Max 0.7.17 / Pro 0.11.17, no longer scheduled since 0.7.18 / 0.11.18, by hand only: Actions, Refresh map data, Run workflow) refreshes the data built into the apps. It downloads the traffic lights and the speed cameras from the Overpass API (overpass-api.de, then kumi.systems, then private.coffee), rebuilds shared/lights_data.js and shared/cameras_data.js with the makers, refuses a drop of more than 20 % (a broken download), and only when the data changed bumps both HUD apps' patch version, commits and starts the release. shared/data_info.js keeps the refresh date, the map's date and the counts; the release notes of both HUD apps show them, and so does the Diagnostic page's MAP DATA line. TCA, speed cameras ahead (HT HUD Max 0.7.16 / Pro 0.11.16; its own part, setting showTca, on by default; shared/cameras.js): the car's GPS position and heading against OpenStreetMap's fixed and red-light cameras of the Netherlands and Belgium (shared/cameras_data.js, made by kit/tools/make_speed_cameras.py from an Overpass export of 13 Dec 2026: 2,561 points, 2,229 cameras after joining those within 15 m, 1,337 with their speed; data (c) OpenStreetMap contributors, ODbL): the nearest camera within 600 m along the heading, drawn as its speed sign (a camera mark when the speed is not mapped) and the distance in 10 m steps. Camera warnings are allowed in the Netherlands and Belgium; the data covers only those, so nothing shows in Germany, where they are not. Mobile checks are not open data. Blind spot (HT HUD Max 0.7.15 / Pro 0.11.15; shared/blindspot.js): BMW gives the head unit's apps no blind spot signals (the LISTEN test found none on the X5), so, as mlurker's HUD signals does on a G05, the state of the lane change warning lamp in each exterior mirror is read from the body domain controller (BDC 0x40, UDS 22 D347, read only, about four times a second while not in P): two bytes, left and right, 0 off, 1 steady (a car in the blind spot), 2..4 flashing (indicator on towards it). Two parts, 'Blind spot left' and 'Blind spot right' (settings showBsLeft / showBsRight, on by default), each switched, moved and zoomed in the Configurator on its own: a glowing amber arc at that edge of the picture, steady or blinking like the lamp; the Diagnostic page's BLIND SPOT line shows the raw answers. Since HT HUD Max 0.7.21 / Pro 0.11.21 the mirrors are read on their own timer, about five times a second (before, each read waited for the battery power readings and came about once a second, too slow for a short blink, as the first drive showed), a warning stays on the HUD at least 2 s after the lamp goes off (blinking for a blinking one), and the Diagnostic page's BS THIS DRIVE lines show per mirror how many warnings were caught (steady, blinking), when the last was, the raw values and their sequence; since 0.7.22 / 0.11.22 a blinking warning (seen on the car as raw 2) is drawn as a thicker bright red arc blinking 0.25 s on / 0.25 s off since 0.7.23 / 0.11.23 (0.4 s was much slower than the mirror; the 0.2 s amber blink of 0.7.21 did not show), while a warning is on the mirrors are read before the battery power, and since 0.7.23 / 0.11.23 above 20 km/h the battery power is read every 1.5 s instead of 0.5 s so the mirrors are read about 3 times a second (the regen / electric fill, the electric power figure and the electric torque estimate update more slowly while driving), and the Diagnostic page counts the blinking frames the HUD really drew; times on the Diagnostic page, in saved layouts and in the estimated arrival time are Dutch time (shared/localtime.js: the head unit's clock is UTC). Alerts in the top row (HT HUD Max 0.7.14 / Pro 0.11.14): the CAM / JAM / CAUTION / limit box moved from the bottom right, where BMW's own HUD warnings appear, to the top status row after 12 V; a box the driver had moved keeps its place (one-time move of its saved offset, setting alertsTop). Traffic lights ahead (same release, setting "Traffic lights ahead", on by default; shared/lights.js): the car's GPS position and heading against OpenStreetMap's traffic signals of the Netherlands and Belgium (shared/lights_data.js, made by kit/tools/make_traffic_lights.py from an Overpass export, the signals of one junction joined within 40 m; data (c) OpenStreetMap contributors, ODbL), no navigation needed: the nearest light within 400 m in a narrow band along the heading shows in the alert box as a traffic-light icon and the distance, and goes once passed. Parking view (HT HUD Max 0.7.5 / Pro 0.11.5, setting "Parking view", on by default; shared/parking.js): it comes up when reverse is selected and stays (into D while manoeuvring) until the car passes 15 km/h or P is selected (0.7.6 / 0.11.6; a part in the Configurator, in the middle of the picture by default, moved and zoomed like any other; parts mostly under it are hidden while it shows; since 0.7.8 / 0.11.8 its box is solid black, so nothing behind shows through, BMW's own HUD content included, and without sensor data it says NO SENSOR DATA; the parking unit gets 1.5 s to answer and the Configurator line shows its last reply or refusal word for word). On the X5 the parking unit answers those DIDs with NRC 31 (not supported), so since 0.7.9 / 0.11.9 it looks for its own, read-only (UDS 22 only, D500..D7FF, once, in reverse) and keeps re-reading the ones that answer; the Diagnostic page lists them, those whose value changed first, so one reverse towards a wall shows which are the distances. The first test drive showed the real cause: the X5 answers D64B with ONE byte (62 D6 4B 57 = 87 cm), not two, so since 0.7.11 / 0.11.11 the reply is read as one byte (two where a unit sends two), and the side sensors it lacks (D65C / D65E, NRC 31) are left out. 0.7.12 / 0.11.12: in reverse only the rear sensors are read, going forward only the front ones (about twice a second each), a silent sensor is given up after 0.6 s instead of 1.5 s, and a reading is kept 4 s, so the line no longer drops out between reads. The lines are steady too: ultrasonic readings flicker while standing still (46, 253, 44...), so each sensor's distance is the median of its last three readings (a nearer new reading is followed at once, which is the safe side), eased over about a third of a second, and drawn again only when it moved 2 cm or more. (0.7.12 / 0.11.12 had a slip that counted every answer as a miss, so after a while the readings paused; fixed in 0.7.13 / 0.11.13.) HT HUD Max 0.7.9 / Pro 0.11.9 also have a Diagnostic button beside Settings: every reading the HUD uses (gear, driving mode, torque and power sources, parking, the listen test, outside temperature, wheels, rear steering, route, GPS, alerts, traffic) and the last 40 log lines, so the Configurator shows only its title and the HUD status: the owner's own top view of the car (shared/car_top.js; since 0.7.8 / 0.11.8 shrunk straight from his drawing by area at 56 x 104, so it keeps its lines, and shown in the Configurator's preview too) with, Tesla style, one smooth line round the front and one round the rear that bends in where something is close: grey where nothing is near, yellow from 65 cm through orange to red; under 45 cm the nearest distance ("33 cm"), at 25 cm or less a red STOP. The 12 sensors are read from the parking unit (PMA 0x2C, 22 D645..D65E, 2 bytes, 20..249 = cm, read-only, as alexp50's Parking & Clearance reads them; rear and side sensors only while reversing, for a faster picture), not yet seen on this car: the Configurator's second top line shows the raw values. The same line takes turns (4 s) with a LISTEN test: blind spot, lane change, side collision and the car ahead (driverassistance.BlindSpot / LaneChange / SideCollision, dass.GapVehicleAhead), names other apps guess; it shows whether any arrives and what it carries, nothing is drawn from them yet. With the engine off (under 400 rpm) the L rev meter (Max 3's M rev counter, Pro's rev bar) switches to the electric motor in the same shape: its drive fills the band in blue (% of the motor's most, from the eDRIVE needle, else the battery's kW / 82 kW), its recuperation a green line along the lower edge (else the battery's kW / 60 kW, `config.electric.maxRegenKw`), marked EV or REGEN, with 25 50 75 100 for the figures; with the engine running it shows the revs as before. The Configurator's top line shows the sport display's figures, the battery's kW, the needle, the car's own torque signal and the motor's rpm, for a photo. shared/misfire.js watches the engine unit's misfire counts (22 F6A2.., read-only, not yet tried on a car) and shows a red MISFIRE alert. shared/slip.js compares the four wheel speeds (Powertrain.ActualValueRPMWheel, from its name only, not yet seen on a car) and, when a wheel or an axle runs more than 8 % (and 4 km/h) off for 0.2 s above 15 km/h, replaces the picture for 10 s with the car from above, each wheel's km/h and the odd wheels in red (setting "Wheel slip alert"). While BMW's navigation or CarPlay guides, a line under the dials gives arrival time, time left and km left (km from the navigation's distance to the destination; the time is an estimate from the km and the average speed, marked ~, after 2 minutes of driving). Setting "Dial size" (100, 95, 90, 85 or 80 %, default 90) sizes the two dials; the smaller they are, the higher they sit, and from 90 % down the route line fits under them. Setting "Rear axle steering angle" (on by default) shows REAR +1.8° under the stripes at the left of the picture and on the app's own screen. It reads the rear steering unit (HSR_G11, 0x2B, 22 DB33, from its SGBD description) about 4 times a second and shows the actual and target angle in degrees on the app's own screen (shared/rear_steer.js, read-only, not yet tried on a car). Every part has its own on / off setting. Turn-by-turn directions (nav.js and hud_nav.js, Redline's, as in HT HUD
Widgets) have a small layer of their own under the picture, bottom right; setting "Directions on the HUD". Read-only. Start on
the test pattern, set Size and Position, then switch the HUD to On. Not yet tried on a car: 12 V, kWh, the S / M programme, the
drive source and the directions. Preview: `python3 kit/tools/build.py --preview-only ht_hud_simple`.

## HT HUD Max (apps/ht_hud_max)

HT HUD Pro's successor, a separate app (use it instead of Pro; the HUD claim lets only one show). Picture 560 x 196. Top: thin
solid regen (green, left) and electric-drive (blue, right) lines from the cluster's eDRIVE needle, then a status row: a dot for the
warm-up state (WARM green, WARMING amber, COLD blue), the hybrid battery with its charge, 12 V dimmed, and on the right the
car's own arrival time, time left and km left (shared/route_eta.js: Apple Maps / Waze on CarPlay or BMW navigation, read-only,
confirmed on the car with Apple Maps; with no figures from the car, an estimate marked ~). Left: the revs as a straight line with
its number (0 to 3000 rpm on 70 % of its length, 3000 to 8000 on the rest, red from the redline), under it the torque and power
dials (setting "Dial size") with the gear (D / S / M and number), the three M stripes, the drive source as dots (red engine, green
electric, both hybrid), the part furthest from its warm temperature while warming (OIL 62), and the rear angle between them. The
right side is rich directions (picture 206 x 148, nav.js and hud_nav.js drawRich): the big turn arrow with the distance, "then" the
turn close behind, the street or junction name, and the lanes (the lanes to be in bright) with BUS / HOV / TOLL / BIKE marks; what
shows depends on what the phone's maps send. Setting "Directions on the HUD". Not yet tried on a car.

Setting "Look" picks one of three pictures (560 x 280, the visible HUD box); each keeps its own Layout-editor positions:
Max 1 is the first look described above. Max 2 is a clean grid like HT HUD Widgets: Barlow SemiCondensed at five sizes only
(13, 15, 24, 34 and a 96 px gear), a 14 px regen / drive bar with REGEN and DRIVE at its ends, the revs as one line, a big gear
between two thin solid torque / power rings (number inside, two label rows under), clear of BMW's own speed and signs. Max 3 is
Max 2 plus extra parts that are all off until switched on (Settings, or the ON/OFF switch in the Configurator): torque line, power
line, torque text, HP text, coolant, oil, and trip figures read from the instrument cluster (KombiIF, same source as the Live Data
app): average consumption 1 and 2, average speed, trip time, trip distance, fuel tank and range. These cluster values are not yet
verified on the car.
Max 3 also has the BMW M style rev counter (L shape, off until switched on): a thin line climbing a short diagonal from the bottom left, bending, and running on across the top, with 0 1 2 3 6 8 along it (0-3000 rpm on 75 % of its length, 3000-8000 on the last 25 %); the revs fill it, thick at the start and thin at the end, red from the rev limit.
Max 3 also has RPM + torque bars (off until switched on): two straight bars, RPM and torque, each with its value on the right.
In Max 2 / Max 3 the route is a small ETA card as HT HUD Pro's (arrival, minutes left in green, km left, and a journey line under it: since Max 0.6.9 / Pro 0.10.8 drawn as Google Maps does, the part driven grey, a red arrow where the car is, the part still to go blue with the traffic alerts the car lists placed on it at their distance, orange slow and red jam, and orange / red from 10 min when the car reports a delay without a located jam; the traffic items are logged once a minute to learn their length and severity; since Max 0.6.10 / Pro 0.10.9 the Configurator also shows, at the bottom of the picture, every alert kind the car's guidance list carried since the app started and the last two traffic items word for word, to photograph) and the directions are a black and white panel (arrow, distance, street, lanes on a lower band) with road numbers found in the street text (A2, N201, E35...) drawn as coloured markers (A red, N yellow, E green, S / M blue). Exit numbers and shields are not drawn: the car's data is not known to carry them.

Warm-up temperatures, since Max 0.7.1 / Pro 0.11.1: while warming, every part not warm yet is listed as the Warm-Up app lists them (OIL, CLT coolant, GBX gearbox in Max, longest wait first; full names in Pro), each with its temperature (blue cold, amber warming) and when it will be ready (since Max 0.7.2 in one row along the bottom of the picture, on black; it was at the far left edge, outside what the HUD shows, and only its own move and zoom saved before, in the layout and in SAVE 1-3, are dropped once; its colour, modes and every other part stay) ("7m" / "in 7 min", "off" with the engine off); before, Max showed only one. The Configurator's picture now shows them too, so the part can be found and moved.

Journey line, since Max 0.7.1 / Pro 0.11.1: a new trip no longer starts at the last trip's progress (one started at 30 %). After a pause in the guidance of over a minute (car off, app restarted, trip ended) the progress carries on only when the km left match where it stopped (within 2 km or 10 %); while guided (since Max 0.7.2 / Pro 0.11.2), the km left jumping up or down by over 2 km or 20 % is another destination (the car names no destination, so one at almost the same distance as what is left cannot be told apart); restarting the same destination carries on. Since Max 0.7.3 / Pro 0.11.3: under 10 km left the margins are 300 m to carry on and 600 m for a jump (short trips started in the middle), and a trip that arrived (under 300 m left) is closed, so the next route starts at 0 and driving without guidance after it no longer counts.

Average-speed zones (trajectcontroles), since Max 0.7.0 / Pro 0.11.0: the app reads the car's GPS (SatellitePositioning's NMEA
sentences, or the navigation's Positioning fields; the first value of each is logged and the Configurator box shows what comes in) and
compares it with OpenStreetMap's average-speed sections of the Netherlands and Belgium (shared/avgzones.js, made by
kit/tools/make_avg_zones.py from an Overpass export; 250 sections, data (c) OpenStreetMap contributors, ODbL). Up to 1 km before a
section's start (driving towards it, its way) the card says AVG ZONE and the distance; inside, the average so far (white up to the
limit, amber up to 3 over, red above), the highest speed for the rest that keeps the average at the limit (amber when driving faster,
OVER in red when it can no longer come down) and the km left; at the end the final average for 8 s. Sections back to back (the A2
Holendrecht-Maarssen has five each way) follow one another; where parallel lanes split from the main carriageway (the A12 at De Meern)
the closer line wins. Night limits like 130 @ (19:00-06:00) apply by the clock; limits that depend on the traffic stay at the base
value, the signs decide. Sections without a mapped limit (some in Belgium) show a ? and the average only. Part "Average speed zone"
(NAVIGATION), setting showAvgZone. In Max it sits in the alerts' place (the alerts step aside while it shows), in Pro bottom left.
Refresh the list: run the query in kit/tools/make_avg_zones.py on overpass-turbo.eu, export the raw data, run the script on it.
Glass rules (0.6.1, Max 2 / 3): no filled cards or dim tracks (on the glass they are haze), empty tracks as thin outlines, text at least 15 px, white values with one blue accent, amber / red only when a limit is reached; HV battery amber below 20 %, 12 V bold red below 12.5 V. Switching on the M rev counter or the bars switches the Rev line off; torque / power as text only (with MAX) sit in their dial's place and switch that dial off.
Warm-up (Max and Pro, 0.6.6 / 0.10.5) follows the Warm-Up app: the oil decides - COLD under 60 C, WARMING from 60 C, WARM at 80 C once the gearbox oil is at 60 C too; coolant is shown but doesn't decide. Max shows the coldest one with its "ready in" time (from the measured rise, typical rates at first; "engine off" for oil / coolant while only the motor runs).
The MGU screen is the Configurator: the HUD picture in its real 2:1 shape on the left 65 % (GLASS, looks, SAVE / LOAD in a column beside it) (zones for status, gauges, navigation and
alerts; grey areas where BMW draws its own speed and signs, which are estimates), and all parts grouped by function on the right
(Engine, Drivetrain, Energy, Navigation, Trip) with an ON/OFF switch each, 52 px rows, five at a time (swipe for more). GLASS VIEW shows the picture as on the glass; RESET ALL needs two taps. Every part can be shown in one or more modes: SPORT (Sport, Sport plus, Sport individual), ELECTRIC (the ELECTRIC driving-mode button), OTHER (Hybrid, Adaptive...); all three by default. The Configurator's top line shows the driving mode the car sends. The page is 1600 x 520 (the HMI hides y < 38 and trims the sides): everything sits in x 30..1580, y 44..512. Tap a part to select it, drag it in the picture, ZOOM -/+,
RESET PART, and pick a colour for it (AUTO keeps the HUD colours). SAVE 1 / 2 / 3 keep the layout for the look in use (place, zoom,
colour, which parts are on) and LOAD 1 / 2 / 3 bring it back.

## HT HUD Widgets (apps/harry_hudwidgets)

A fork of **HUD Widgets** from [bimmer-lab/apps](https://github.com/bimmer-lab/apps) (MIT, copyright 2026 bimmer-lab;
licence in `apps/harry_hudwidgets/LICENSE.bimmer-lab`, upstream notices in its `NOTICE`), taken at its version 0.15.10.
Changes so far, only so it can sit beside the original: id `harry_hudwidgets`, title "HT HUD Widgets", loggingId
`OAH3`, and the cluster-render claim id in `shared/hud.js`. `kit/tools/build.py` got upstream's `"shared"` support
(app.json lists `.js` files from `shared/` that ship next to the app's own code).

Needs the **cluster-render** tool from the Store (0.5.1 or newer). Only one app draws on the HUD at a time, so turn
off the original HUD Widgets, the HUD lyrics app and Redline's HUD before using it. Not yet tried on a car; it builds
as an offline preview and every file loads (`python3 kit/tools/build.py --preview-only harry_hudwidgets`).

**Look of HT HUD Widgets:** BMW's own look. It starts on the **Classic** theme (white, with amber and red only for
warnings) and holiday editions are **off**. The type is Barlow, the closest clean sans in the upstream repo to BMW's own
HUD type; BMW's typeface (BMW Type Next) is proprietary and is not in this repo. The Retro layout keeps its amber
seven-segment type, and Cruise and Retro keep their own colours, as upstream. The M and Night themes are still in the
menu.

**Torque & power layout (HT HUD Widgets):** the default layout. Torque (Nm) and power (HP) as audio-meter bars of 20 cells (5 % each) at the top left,
as a share of the dyno peaks in `app.json` `config.engine` (870 Nm, 525 hp = 391.5 kW; `holdMs` 5000), each coloured green up to 60 %, amber to 85 % and red beyond, held at its
highest for 5 s before it falls back to the live value. The gear is at the top middle. The top right shows WARM only when oil and
coolant are at 80 C and the gearbox oil at 60 C (the Warm-Up app's limits), else COLD (one is over 20 C under) or WARMING, with
a line under it naming each one not yet warm and its temperature. The gearbox oil is read-only from the gearbox unit or the car's
signal (`shared/gearbox_oil.js`, copied from cauliflowermossgrape's Warm-Up, MIT, licence in `LICENSE.cauliflowermossgrape`); a car that
does not tell it is left out of the check. The values come from the engine
unit's torque estimate and the rpm, not from a dyno, so check them against a pull before you trust the percentages.

**Battery bar under the gear (Torque & power layout):** a centre-zero bar in kW, as eDrive draws its own: green regen to the left, white
drive to the right (100 kW to the right end; to the left the battery's own charge limit, else 50 kW). The kW is eDrive's logic
(cauliflowermossgrape/idrive7-apps, MIT; `shared/fastkw.js` copied unchanged): the cluster's eDRIVE needle
(`Efficiencytainment2.statusPowerRelativHybrid`, many times a second) is fitted to the battery unit's own readings (UDS 22, read-only:
pack voltage `DDB4` and current `DD69` from the battery unit 0x07, kW = -V x A / 1000, the charge / discharge limits `DD7D`), so the bar
moves as fast as the needle and the number is real kW. Under the bar: `+64 KW` / `-22 KW`, and this drive's regen energy
(`REGEN 1.23 KWH`, the kW added up while moving; a quiet 10 minutes starts a new drive). eDrive does not have to be installed or open.
Without battery readings the needle's shares alone drive the bar, and with eDrive open its shared file is the last fallback.

## HT xDrive (apps/ht_xdrive)

A centre-screen app (not the HUD): the live torque and power split between the front and rear axle, on a top-down outline of the X5 G05
(drawn from its measures, 4922 x 2004 mm, wheelbase 2975, no BMW artwork). Bars across the axles show each axle's share, big numbers beside
them (%, Nm, kW and HP), peaks since reset, and a two-minute trace of the split. Read-only: it never writes to the car.

Sources (the first with data wins): the transfer case's front axle torque (LMV 0x19, UDS 22 DB32, as car_vitals in cauliflowermossgrape/idrive7-apps
reads it, MIT) against engine torque x gear ratio; else the car's own split, `BasicDataSet` `valueDistributionLongitudinalTorqueRearAxisFrontAxis`
(% to the rear axle). Nm and power per axle are estimates from the DME's engine torque (a plug-in hybrid's electric motor is not in it, and no
drivetrain losses are taken off); the split is the car's or the transfer case's own.

Cross-checked against other read-only xDrive apps: xDrive Studio (alexp50/bmw-apps) reads the same two sources with the same scaling (split raw x 0.01,
valid 1..10000; transfer case front torque raw x 0.25, signed). HT xDrive also reads the transfer case's state word (bytes 9-10 of the same reply,
0x20 / 0x21 = all-wheel drive, 0xE8 = rear-wheel drive, as the xDrive remover (mazzahaker/idrive8-features) and xDrive Control (inotbarnacle/iDriveDeck)
decode it) and shows it under the car. HT xDrive itself never writes: those two apps do (they switch xDrive off) and are not part of it. Since 0.3.6 the rear axle angle shows two decimals; since 0.3.7 it follows the reading once that has been 0.05° or more away from the number for half a second (0.3.6 waited for the angle to stand still, which it never does while turning, so it stayed at 0.00), at once for a change of half a degree, and CRAB MODE needs only 2° at the steering wheel and 0.05° at the rear (was 10° and 0.1°, never reached on a motorway lane change), still at 50 km/h or more, now the same way for half a second (was a whole second). Since 0.3.5 the diagnostic lines at the top are gone (raw steering, pitch, roll, yaw, road gradient; on the left only the drive state stays). Since 0.3.4 the numbers are steady: each value is smoothed, and the number on screen only moves when the reading really changed (a step of at least 3 % / 20 Nm / 4 kW / 3° steering / 0.2° rear / 0.5° tilt that holds for half a second, or three times that at once, which shows straight away).

0.3.0 is one page in two halves (peaks, averages and the New drive button are gone). Left: the live front/rear torque split, the axle
numbers on top and the car with a ring on each driving wheel under them. Right, on top: the steering wheel angle, drawn with the owner's own steering wheel turning (and the front wheels,
about wheel / 15) and the rear axle steering angle (rear steering unit 0x2B, 22 DB33, read-only, with same way / opposite to the front), drawn with the
owner's rear steering icon whose rear wheels turn with the angle (five times larger than real). When the front and rear wheels are
turned the same way (steering wheel over 3 degrees, rear over 0.1), a large red CRAB MODE shows. Since 0.3.3 only when it can be real: at least 50 km/h (BMW's rear steering turns the same way only at speed), the steering wheel at least 10 degrees from centre, a rear reading under a second old, and both the same way for a whole second (unwinding the wheel showed it falsely, the rear reading lagging behind).
Right, below: three dials. PITCH and ROLL turn the owner's own side and rear drawings (traced by kit/tools/make_tilt_icons.py into
tilticons.js) with the ground by the angle, from the acceleration sensors (standing or under 10 km/h), ticks every 10 degrees, amber from
20; YAW shows the turn rate as an arc from 12 o'clock (half a turn = 60 deg/s). Rates from CDS / CDS2 as Live Data reads them. The car's own
road gradient (VehicleModel.LaneSlope) is shown raw (its scaling is not decoded yet, the raw values are logged). Not verified on the car.

## HT xDrive Off (writes to the car)

`apps/ht_xdrive_off` is the only app here that **writes** to the car, and it is a separate app so HT HUD Widgets and HT xDrive stay read-only. It sends one request, `2E DB E1 00` to the stability control unit (DSC, 0x29): the xDrive front drive is switched off (rear-wheel drive) until the ignition is cycled. There is no "on" command; switching the ignition off and on brings xDrive back.

- It sends only when all of these hold right now, and checks them again before every request: DSC 0F2510 and transfer case LMV 0F29E0 (the only versions the write was reported on, read in the last 30 s), xDrive currently on, ignition state 7 (diagnostic mode, Start button three times without the brake), engine under 50 rpm, speed 0, parking brake applied, selector in P.
- Two presses of the button within 6 s, in the same visit of the screen. If the DSC answers "not in this session" it asks for the extended session (`10 03`) once and repeats the write once.
- `kit/runtime/xdrive-off.js` is the link: it accepts exactly five requests (three reads, the write, and `10 03`) and throws on anything else. `node kit/tools/test_xdrive_off.js` checks that.
- The frames come from the public descriptions of mazzahaker_xdrive_remover (GPL-3.0) and xDrive Control (iDriveDeck); the code is written independently, not copied.
- It is untested on a real car. On other unit versions it refuses and shows what it found.

### HT ETA Test (apps/ht_eta)

A separate read-only test app: its screen shows the arrival time, time left and km left that the car's guidance reports while a route runs (Apple Maps on CarPlay, or BMW navigation), read by `shared/route_eta.js` (adapted from arefahmad/idrive7-apps ETA Bar, MIT). It draws nothing on the HUD and is separate from HT HUD Pro on purpose, so that a failure here cannot touch the gauges.
