// Weather: Open-Meteo irradiance on the panels' tilt/direction + temperature,
// turned into expected solar output and calibrated against what the panels
// actually produced. Free, no API key, browser-friendly (CORS: *).
// Docs: https://open-meteo.com/en/docs
//
// Kept in its own cache (not the archive or exports): it can always be re-fetched.
(() => {
  const S = window.Solar;
  const KEY = 'solar-track:weather';
  const FORECAST = 'https://api.open-meteo.com/v1/forecast';
  const ARCHIVE = 'https://archive-api.open-meteo.com/v1/archive';
  const ARCHIVE_LAG_DAYS = 6; // the historical API runs a few days behind
  const DEFAULT_PR = 0.85; // performance ratio before calibration
  const CALIBRATION_DAYS = 60;
  const r1 = (n) => Math.round(n * 10) / 10;
  const sum = (a) => a.reduce((t, v) => t + (v || 0), 0);

  // Location is rounded to ~1 km before leaving the browser.
  const coords = (cfg) => ({ latitude: Number(cfg.lat).toFixed(2), longitude: Number(cfg.lon).toFixed(2) });
  const signature = (cfg) => JSON.stringify({ ...coords(cfg), tilt: Number(cfg.tilt) || 0, azimuth: Number(cfg.azimuth) || 0 });

  function url(base, cfg, extra) {
    const params = new URLSearchParams({
      ...coords(cfg),
      hourly: 'global_tilted_irradiance,temperature_2m',
      daily: 'sunshine_duration',
      tilt: String(Number(cfg.tilt) || 0),
      azimuth: String(Number(cfg.azimuth) || 0), // 0 = south, -90 = east, 90 = west
      timezone: 'auto',
      ...extra,
    });
    return `${base}?${params}`;
  }

  async function fetchJSON(u) {
    const res = await fetch(u);
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.error) throw new Error(`Open-Meteo: ${body.reason || `HTTP ${res.status}`}`);
    return body;
  }

  // Into { date: { gti[24] W/m², temp[24] °C, sunshineH, tMin, tMax, tMean } }, indexed by hour START.
  // Open-Meteo radiation is the mean over the PRECEDING hour: the 13:00 value covers 12:00–13:00.
  function parse(body, source) {
    const out = {};
    const day = (date) => (out[date] ||= { gti: Array(24).fill(null), temp: Array(24).fill(null), sunshineH: null, source, fetchedAt: Date.now() });
    const h = body.hourly || {};
    (h.time || []).forEach((t, i) => {
      const start = new Date(Date.parse(`${t}:00Z`) - 3_600_000).toISOString(); // wall-clock maths, no time zones
      day(start.slice(0, 10)).gti[Number(start.slice(11, 13))] = h.global_tilted_irradiance?.[i] ?? null;
      day(t.slice(0, 10)).temp[Number(t.slice(11, 13))] = h.temperature_2m?.[i] ?? null;
    });
    (body.daily?.time || []).forEach((date, i) => {
      const s = body.daily.sunshine_duration?.[i];
      if (out[date]) out[date].sunshineH = s == null ? null : r1(s / 3600);
    });
    for (const [date, d] of Object.entries(out)) {
      if (d.gti.filter((v) => v != null).length < 20) {
        delete out[date]; // partial day at the edge of the range
        continue;
      }
      const temps = d.temp.filter((v) => v != null);
      d.tMin = temps.length ? Math.min(...temps) : null;
      d.tMax = temps.length ? Math.max(...temps) : null;
      d.tMean = temps.length ? r1(sum(temps) / temps.length) : null;
    }
    return out;
  }

  S.weather = {
    days: {}, // real, cached
    overlay: {}, // demo, never saved
    sig: null,

    isConfigured(cfg) {
      return cfg.lat !== '' && cfg.lon !== '' && isFinite(Number(cfg.lat)) && isFinite(Number(cfg.lon));
    },

    init(cfg, { overlay = {} } = {}) {
      this.overlay = overlay;
      this.sig = signature(cfg);
      try {
        const saved = JSON.parse(localStorage.getItem(KEY));
        this.days = saved?.sig === this.sig ? saved.days : {}; // location or panel angle changed: start over
      } catch {
        this.days = {};
      }
    },

    save() {
      localStorage.setItem(KEY, JSON.stringify({ sig: this.sig, days: this.days }));
    },

    get(date) {
      return this.days[date] ?? this.overlay[date] ?? null;
    },

    dates() {
      return [...new Set([...Object.keys(this.overlay), ...Object.keys(this.days)])].sort();
    },

    // Forecast + last 2 weeks, then backfill older days from the historical API.
    async sync(cfg, onProgress = () => {}) {
      if (!this.isConfigured(cfg)) return 0;
      const today = S.dayKey();
      let count = 0;

      onProgress('Fetching weather forecast…');
      for (const [date, d] of Object.entries(parse(await fetchJSON(url(FORECAST, cfg, { past_days: 14, forecast_days: 3 })), 'forecast'))) {
        if (this.days[date]?.source !== 'archive') {
          this.days[date] = d;
          count++;
        }
      }

      // Backfill from the earliest real solar/grid day (at least 30 days back).
      const firstReal = Object.keys(S.archive.days).sort()[0];
      let from = [firstReal, S.addDays(today, -30)].filter(Boolean).sort()[0];
      from = [from, S.addDays(today, -3650)].sort()[1];
      const until = S.addDays(today, -ARCHIVE_LAG_DAYS);
      const missing = [];
      for (let d = from; d <= until; d = S.addDays(d, 1)) if (this.days[d]?.source !== 'archive') missing.push(d);

      for (let i = 0; i < missing.length; ) {
        const start = missing[i];
        const end = [S.addDays(start, 365), missing.at(-1)].sort()[0];
        onProgress(`Fetching weather history ${start} → ${end}…`);
        const got = parse(await fetchJSON(url(ARCHIVE, cfg, { start_date: start, end_date: end })), 'archive');
        Object.assign(this.days, got);
        count += Object.keys(got).length;
        while (i < missing.length && missing[i] <= end) i++;
      }
      this.save();
      return count;
    },

    // Expected AC output per half-hour (Wh) for one day of weather.
    expectedSlots(w, cfg, pr = DEFAULT_PR) {
      const kWp = (Number(cfg.panelWp) || 1000) / 1000;
      const cap = Number(cfg.inverterW) || 800;
      const out = Array(48).fill(0);
      if (!w) return out;
      for (let h = 0; h < 24; h++) {
        const g = w.gti[h];
        if (!g) continue;
        const cellTemp = (w.temp[h] ?? 15) + 0.03 * g; // panels run hotter than the air in sun
        const tempFactor = 1 - 0.004 * Math.max(0, cellTemp - 25);
        const watts = Math.min(cap, kWp * g * pr * tempFactor);
        out[h * 2] = out[h * 2 + 1] = watts / 2;
      }
      return out;
    },

    // Fit the performance ratio to recent complete days: median of actual ÷ expected.
    calibrate(entries, cfg) {
      const today = S.dayKey();
      const from = S.addDays(today, -CALIBRATION_DAYS);
      const ratios = [];
      for (const e of entries) {
        if (e.date < from || e.date >= today) continue;
        const actual = S.compare.actualDailyWh(e);
        const w = this.get(e.date);
        if (actual == null || !w) continue;
        const ideal = sum(this.expectedSlots(w, cfg, 1));
        if (ideal > 300) ratios.push(actual / ideal);
      }
      if (ratios.length < 5) return { pr: DEFAULT_PR, days: ratios.length, calibrated: false };
      ratios.sort((a, b) => a - b);
      const median = ratios[Math.floor(ratios.length / 2)];
      return { pr: Math.min(1.2, Math.max(0.3, median)), days: ratios.length, calibrated: true };
    },

    // Per-day weather + expected vs actual, for charts.
    daily(entries, cfg, pr) {
      const byDate = new Map(entries.map((e) => [e.date, e]));
      const out = new Map();
      for (const date of this.dates()) {
        const w = this.get(date);
        const expectedWh = sum(this.expectedSlots(w, cfg, pr));
        const actualWh = byDate.has(date) ? S.compare.actualDailyWh(byDate.get(date)) : null;
        out.set(date, {
          date,
          expectedWh,
          actualWh,
          ratio: actualWh != null && expectedWh > 100 ? actualWh / expectedWh : null,
          sunshineH: w.sunshineH,
          tMin: w.tMin,
          tMax: w.tMax,
          tMean: w.tMean,
        });
      }
      return out;
    },

    // Today + next 2 days: expected half-hours, best window, surplus over usual home use.
    forecast(cfg, pr, profileW) {
      const today = S.dayKey();
      return [0, 1, 2].map((n) => {
        const date = S.addDays(today, n);
        const w = this.get(date);
        if (!w) return { date, slots: null };
        const slots = this.expectedSlots(w, cfg, pr);
        const homeWh = profileW ? profileW.map((W) => W / 2) : null;
        let best = null;
        for (let i = 0; i + 6 <= 48; i++) {
          const wh = sum(slots.slice(i, i + 6));
          if (!best || wh > best.wh) best = { start: i, end: i + 6, wh };
        }
        const now = n === 0 ? S.slotOf(Date.now()) : 0;
        return {
          date,
          slots,
          totalWh: sum(slots),
          remainingWh: sum(slots.slice(now)),
          best: best && best.wh > 50 ? { ...best, avgW: best.wh / 3 } : null,
          surplusWh: homeWh ? sum(slots.map((s, i) => Math.max(0, s - homeWh[i]))) : null,
          sunshineH: w.sunshineH,
          tMin: w.tMin,
          tMax: w.tMax,
        };
      });
    },

    // For the Settings test button. Never throws.
    async test(cfg) {
      try {
        if (!this.isConfigured(cfg)) throw new Error('Enter a latitude and longitude');
        const days = parse(await fetchJSON(url(FORECAST, cfg, { forecast_days: 3 })), 'forecast');
        const tomorrow = days[S.addDays(S.dayKey(), 1)];
        const kWh = sum(this.expectedSlots(tomorrow, cfg)) / 1000;
        return {
          ok: true,
          message: `Tomorrow ≈ ${kWh.toFixed(2)} kWh (before calibration)`,
          body: { location: coords(cfg), tilt: Number(cfg.tilt), azimuth: Number(cfg.azimuth), sunshineHours: tomorrow?.sunshineH, tempMin: tomorrow?.tMin, tempMax: tomorrow?.tMax },
        };
      } catch (err) {
        return { ok: false, message: err.message, body: null };
      }
    },
  };
})();
