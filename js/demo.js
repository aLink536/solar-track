// Simulated data, used until real API keys / location are entered.
// Everything is derived from the same per-day model, so solar, grid and
// weather demo data agree with each other.
(() => {
  const S = window.Solar;
  const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

  // Repeatable pseudo-random 0..1 from a string.
  const rand = (str) => {
    let h = 0;
    for (const c of str) h = (h * 31 + c.charCodeAt(0)) | 0;
    const x = Math.sin(h) * 10000;
    return x - Math.floor(x);
  };

  // 0 in late December … 1 in late June.
  const season = (date) => {
    const doy = (new Date(`${date}T00:00:00Z`) - new Date(`${date.slice(0, 4)}-01-01T00:00:00Z`)) / 86_400_000;
    return 0.5 + 0.5 * Math.cos((2 * Math.PI * (doy - 172)) / 365);
  };
  const daylightHalfWidth = (s) => 3.5 + 4 * s; // hours either side of solar noon (~12:45)
  const SOLAR_NOON = 12.75;

  // Per-day model: sunshine factor and panel (DC) output.
  const dayModel = (date) => {
    const s = season(date);
    const sun = rand(date); // 0 = overcast, 1 = clear
    return { season: s, sun, pvWh: (700 + 4600 * s) * (0.3 + 0.7 * sun) };
  };

  // Bell curve over daylight, 0..1, for a time in hours.
  const daylight = (hour, s) => {
    const x = (hour - SOLAR_NOON) / daylightHalfWidth(s);
    return Math.abs(x) < 1 ? Math.cos((x * Math.PI) / 2) : 0;
  };

  // ---------- Live readings ----------
  function sample(ts = Date.now()) {
    const d = new Date(ts);
    const date = S.dayKey(ts);
    const { season: s, sun: clear } = dayModel(date);
    const hour = d.getHours() + d.getMinutes() / 60;
    const sun = daylight(hour, s) * (0.35 + 0.65 * s); // weaker winter sun
    const cloud = (0.4 + 0.6 * clear) * (0.8 + 0.2 * Math.sin(ts / 600000) * Math.cos(ts / 170000));
    const pv1W = round(470 * sun * cloud);
    const pv2W = round(440 * sun * cloud * (0.95 + 0.05 * Math.sin(ts / 90000)));
    const pv1V = pv1W ? round(36 + 3 * sun) : 0;
    const pv2V = pv2W ? round(35.5 + 3 * sun) : 0;
    return {
      ts,
      pv1W, pv2W, pv1V, pv2V,
      pv1A: pv1V ? round(pv1W / pv1V, 2) : 0,
      pv2A: pv2V ? round(pv2W / pv2V, 2) : 0,
      pv1Temp: round(4 + 12 * s + 25 * sun), pv2Temp: round(4 + 12 * s + 24 * sun),
      outW: round(Math.min(800, (pv1W + pv2W) * 0.95)),
      invTemp: round(8 + 12 * s + 30 * sun),
    };
  }

  // Readings from midnight until now, every 5 minutes.
  function backfill(stepMs = 5 * 60 * 1000) {
    const start = new Date().setHours(0, 0, 0, 0);
    const out = [];
    for (let t = start; t < Date.now(); t += stepMs) out.push(sample(t));
    return out;
  }

  // ---------- Daily archive ----------
  // Solar AC output per half-hour (Wh) for a day's total.
  function solarProfile(date, totalWh, s) {
    const raw = Array.from({ length: 48 }, (_, i) => daylight(i / 2 + 0.25, s) * (0.6 + 0.4 * rand(`${date}s${i}`)));
    const scale = totalWh / (raw.reduce((a, b) => a + b, 0) || 1);
    return raw.map((v) => round(Math.min(400, v * scale), 1)); // 800 W cap = 400 Wh per half-hour
  }

  // Household demand per half-hour (kWh): base load, morning and evening peaks, random appliances.
  function loadProfile(date, s) {
    const winter = 1 + 0.25 * (1 - s);
    return Array.from({ length: 48 }, (_, i) => {
      const h = i / 2;
      let kWh = 0.07;
      if (h >= 6.5 && h < 9) kWh += 0.15;
      if (h >= 9 && h < 17) kWh += 0.06;
      if (h >= 17 && h < 22) kWh += 0.22;
      if (h >= 7 && h < 23 && rand(`${date}l${i}`) > 0.9) kWh += 0.3 + 0.4 * rand(`${date}k${i}`); // kettle, oven, washing…
      return kWh * winter;
    });
  }

  // Fake archive entries.
  //   solar:   ~2 years of "EcoFlow" daily totals; the last 60 days also "recorded in browser" with half-hour slots
  //   octopus: a year of half-hourly grid import on a flat 24.5p tariff, no export meter
  function days({ solar = true, octopus = true, count = 730 } = {}) {
    const today = S.dayKey();
    const out = {};
    for (let i = 1; i <= count; i++) {
      const date = S.addDays(today, -i);
      const { season: s, pvWh } = dayModel(date);
      const slots = solarProfile(date, pvWh * 0.95, s);
      const e = { date };
      // A few days a month have no solar data (page closed, no EcoFlow history): weather fills these in.
      const missing = rand(`${date}gap`) > 0.93 && i > 3;

      if (solar && !missing) {
        if (i > 3) e.ecoflow = { pvWh: round(pvWh), syncedAt: Date.now() };
        if (i <= 60) {
          e.local = {
            pv1Wh: round(pvWh * 0.52), pv2Wh: round(pvWh * 0.48), outWh: round(pvWh * 0.95),
            peakW: round(Math.max(...slots) * 2), hours: 24, slots,
          };
        }
      }
      if (octopus && i <= 365) {
        const load = loadProfile(date, s);
        e.octopus = {
          importSlots: load.map((kWh, n) => round(Math.max(0, kWh - (missing ? 0 : slots[n]) / 1000), 3)),
          exportSlots: null,
          rateSlots: Array(48).fill(24.5),
          fetchedAt: Date.now(),
        };
      }
      if (e.ecoflow || e.local || e.octopus) out[date] = e;
    }
    return out;
  }

  // ---------- Weather ----------
  // Hourly tilted irradiance consistent with the solar model (~85% system efficiency),
  // plus temperature and sunshine hours. Includes the next 2 days as a "forecast".
  function weather(count = 730) {
    const today = S.dayKey();
    const out = {};
    for (let i = -2; i <= count; i++) {
      const date = S.addDays(today, -i);
      const { season: s, sun, pvWh } = dayModel(date);
      const insolation = ((pvWh * 0.95) / 0.85) * (0.9 + 0.2 * rand(`${date}w`)); // Wh/m² on the panels
      const shape = Array.from({ length: 24 }, (_, h) => daylight(h + 0.5, s));
      const total = shape.reduce((a, b) => a + b, 0) || 1;
      const gti = shape.map((v) => round((v / total) * insolation));
      const base = 3 + 13 * s + 4 * (rand(`${date}t`) - 0.5);
      const temp = Array.from({ length: 24 }, (_, h) => round(base + (3 + 3 * sun) * Math.sin(((h - 9) / 24) * 2 * Math.PI)));
      out[date] = {
        gti,
        temp,
        sunshineH: round((1 + 9 * s) * sun),
        tMin: Math.min(...temp),
        tMax: Math.max(...temp),
        tMean: round(temp.reduce((a, b) => a + b, 0) / 24),
        source: 'demo',
      };
    }
    return out;
  }

  S.demo = { sample, backfill, days, weather };
})();
