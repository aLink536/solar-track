# Solar Track

Dashboard for an EcoFlow STREAM microinverter with two 500 W panels. Shows live output, keeps a daily history, compares it with an Octopus smart meter and forecasts output from the weather. Just HTML and JS in the browser: no server, no build.

## Running it

- **Bluetooth**: live readings straight from the inverter (see below).
- **Octopus**: API key and account number, for home usage vs solar and savings.
- **Weather & panels**: location, tilt and direction, for the forecast (Open-Meteo, no key).
- **EcoFlow cloud** (optional): developer keys from developer.ecoflow.com, as an alternative live source and for up to 2 years of history.

Everything is saved in the browser's localStorage.

## Bluetooth

Connects to the inverter over Web Bluetooth, no cloud needed. Works with the STREAM microinverter (`BK01`/`BK02`, tested on a BK01) and should work with the PowerStream (`HW51`).

1. Bind the inverter to your EcoFlow account in the app, then close the app (it only allows one Bluetooth login at a time).
2. In Settings, enter your EcoFlow user ID and the inverter serial, press **Connect & read**, pick the `EF-…` device and save.
3. After a reload, press **Connect inverter** in the header.

Your user ID isn't shown in the app. Log in at an EcoFlow website and look in DevTools → Application → Cookies → `userInfo` for `userId`.

You get both panels' watts, volts and amps, AC output and an inverter temperature. Bluetooth only gives live data, so keep the page open during daylight to build up history or use the offical API.


## Credits

The Bluetooth protocol is ported from [ha-ef-ble](https://github.com/rabits/ha-ef-ble) (Apache-2.0). See [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES). Not affiliated with EcoFlow.
