# Solar Track

A browser-only Tailwind dashboard for an **EcoFlow PowerStream 800W** micro-inverter with **two 500W solar panels**. It also compares your solar with your **Octopus Energy** smart meter and the **weather**. There is no server or build step.

## Run it

Open `index.html` in your browser. It works straight from disk.

Everything starts as **demo data**. Open **Settings** and fill in whichever sections you have. Each one works on its own:

| Section | What it unlocks | Where to get it |
| --- | --- | --- |
| **EcoFlow: live solar** | Live readings, today's chart, daily archive | <https://developer.ecoflow.com> (approval can take a day or so). Serial starts with `HW51` |
| **EcoFlow: history API** *(optional)* | Up to 2 years of daily totals | Same developer account |
| **Octopus Energy** | Home vs solar: usage, solar share, savings | Octopus account → Personal details → API access, plus your account number (`A-…`) |
| **Weather & panels** | Solar forecast, expected vs actual, temperature | Your latitude/longitude, panel tilt and direction. Uses Open-Meteo: free, no key |

Settings and data are saved in this browser's `localStorage`.

> Your keys are stored in the browser. That's fine for a page you open yourself, but don't host this page publicly with your keys entered.

## History

There are three layers, all shown in the **Energy history** card (30 days / 12 months / years):

1. **Today's detailed readings**, one every 30s, are kept while the page is open. Gaps of more than 30 minutes count as nothing.
2. **Daily archive.** At midnight, or on the next page load, the day's readings are summarised into one entry. The entry includes 48 half-hour slots, for comparing with the meter. It's kept in `localStorage` with no time limit.
3. **EcoFlow history API (V3).** **Sync** fetches daily totals for up to the last **2 years**, which is as far back as EcoFlow keeps them. These replace the partial browser-recorded figures.

Days with no solar data at all are shown as **estimated from the weather**. These estimates aren't counted in the totals.

**Export** downloads your real data (never demo data) as JSON. **Import** merges a file back in. Export regularly: clearing browser data loses the archive, and EcoFlow only keeps 2 years.

> **Untested:** the V3 history client (`js/ecoflow-history.js`) was written from EcoFlow's docs before API keys were available. Use **Settings → Test history API** once you have keys. The open questions are listed at the top of that file.

## Home vs solar (Octopus)

Octopus provides half-hourly grid import from your smart meter, usually by the next day, plus your tariff's unit rates. The meter and tariff are found from your account automatically.

- **Home usage** = grid import + solar used
- **Solar share** = solar used ÷ home usage
- **Saved** = solar used × your unit rate for that half-hour

**These are estimates if you have no export meter.** When the panels make more than the house uses, the surplus flows to the grid unpaid and unmeasured. All solar is then counted as used, so share and savings are upper estimates. Half-hours where grid import was ~0 while the panels were producing are highlighted orange as **likely spill**. With an export tariff, the export data is used instead and the figures are close to exact.

Single-rate tariffs (including Agile) use real rates. Economy 7 and other multi-rate tariffs use the fallback rate set in Settings.

## Weather (Open-Meteo)

Open-Meteo provides hourly sunlight on a surface at your panels' tilt and direction, plus temperature. It's used for:

- **Solar forecast:** expected output for today and the next 2 days, the best 3-hour window, and **likely surplus**. Surplus is the expected output above your usual usage at that time of day, worked out from your recent Octopus data. With no battery, running appliances in that window uses solar that would otherwise spill.
- **Expected vs actual:** a dotted line on the Today and Energy history charts. Tooltips flag days well below expected, which can point to shading, dirt or a fault.
- **Temperature** on the Home vs solar chart, since colder days usually mean higher usage.

The model is: sunlight on the panels × panel watts × system efficiency, reduced when the panels run hot and capped at the inverter limit. The efficiency is **calibrated automatically** from the last 60 days of complete real output (median of actual ÷ ideal, needing at least 5 days). Until then it assumes 85%.

Your location is rounded to 2 decimal places (~1 km) before it is sent. Open-Meteo's free tier is for non-commercial use.

## Structure

```
index.html                  layout: just components and their attributes
js/core.js                  Solar namespace, helpers, shared Tailwind snippets (Solar.ui), base class
js/archive.js               daily archive (+ demo overlay), kWh + half-hour maths, JSON export/import
js/store.js                 settings + today's detailed readings
js/ecoflow.js               live solar: signed EcoFlow API calls (Web Crypto HMAC-SHA256) + field mapping
js/ecoflow-history.js       solar history: EcoFlow V3 API client + sync (untested)
js/octopus.js               grid: Octopus meter discovery, half-hourly consumption, unit rates
js/compare.js               home usage / solar share / savings / spill maths, usual-usage profile
js/weather.js               Open-Meteo fetch + cache, expected output model, calibration, forecast
js/demo.js                  consistent simulated solar, grid and weather data
js/app.js                   polling + sync loop; publishes state to components
js/components/*.js          web components
tests/run.mjs               logic tests (node tests/run.mjs), with mocked APIs
```

### Components

Components use light DOM, so Tailwind classes work inside them. Each one listens for `solar:update` and reads the fields named in its attributes. Shared snippets live in `Solar.ui` in `core.js`: card, heading, segmented toggle, total, pill and buttons.

| Element | Example |
| --- | --- |
| `<stat-card>` | `<stat-card label="Inverter output" field="outW" unit="W" max="800" color="#34d399" hint="{pct}% of 800 W limit">` |
| `<panel-card>` | `<panel-card name="Panel 1" prefix="pv1" color="#38bdf8" max="500">` |
| `<mini-stat>` | `<mini-stat label="Volts" field="pv1V" unit="V" decimals="1">` |
| `<progress-bar>` | `<progress-bar value="420" max="800" color="#34d399">` |
| `<power-chart>` | wraps `<chart-series field="pv1W" label="Panel 1" color="#38bdf8" stacked>` children. `from="expected"` plots the weather-based expectation |
| `<solar-forecast>` | `<solar-forecast height="13rem">`: today / tomorrow / day after, best window, surplus |
| `<energy-history>` | `<energy-history range="30d" height="16rem">`: daily / monthly / yearly bars, expected line, sync / export / import |
| `<home-vs-solar>` | `<home-vs-solar range="30d" height="16rem">`: grid vs solar, totals, temperature, half-hourly day view (click a bar) |
| `<status-bar>` | demo/error badges + last updated time |
| `<settings-dialog>` | Settings button + modal with a test button for each service |
| `<ui-card>` | plain card wrapper for any content |

The `hint` attribute accepts `{field}` or `{field:decimals}` placeholders.

### Available fields

`pv1W` `pv2W` `pv1V` `pv2V` `pv1A` `pv2A` `pv1Temp` `pv2Temp` `outW` `invTemp` `solarW` `pv1KWh` `pv2KWh` `todayKWh` `peakW` `expectedTodayKWh`

## Values showing "–"?

PowerStream key names can vary by firmware. Open DevTools and run `Solar.ecoflow.lastRaw` to see the raw API response. Then update the `FIELDS` map in `js/ecoflow.js`.
