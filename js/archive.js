// Archive: one entry per day, kept indefinitely in localStorage, and
// exportable to / importable from a JSON file.
//
// A day entry can hold:
//   local   — summary of readings this browser recorded (may be partial), incl. 48 half-hour slots
//   ecoflow — daily solar total from EcoFlow's history API (complete)
//   octopus — 48 half-hour slots of grid import (+ export, unit rate) from Octopus
//
// Demo data is held in a separate overlay that is shown but never saved, so
// real data (e.g. Octopus) can be stored while the solar side is still demo.
(() => {
  const S = window.Solar;
  const KEY = 'solar-track:days';
  const FORMAT = { app: 'solar-track', version: 2 };
  const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

  S.dayKey = (ts = Date.now()) => new Date(ts).toLocaleDateString('en-CA'); // YYYY-MM-DD, local time
  S.addDays = (date, n) => {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  // Half-hour slot 0–47 in local time.
  S.slotOf = (ts) => {
    const d = new Date(ts);
    return Math.min(47, d.getHours() * 2 + (d.getMinutes() >= 30 ? 1 : 0));
  };
  S.slotLabel = (i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`;

  // Integrate readings into Wh. Gaps over 30 min (page closed) count as nothing.
  // slots = AC output Wh per half-hour, for comparing with the grid meter.
  S.summarise = (samples) => {
    const out = { pv1Wh: 0, pv2Wh: 0, outWh: 0, peakW: 0, hours: 0, slots: Array(48).fill(0) };
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1];
      const b = samples[i];
      const h = (b.ts - a.ts) / 3_600_000;
      if (h <= 0 || h > 0.5) continue;
      out.hours += h;
      for (const f of ['pv1', 'pv2', 'out']) out[`${f}Wh`] += (((a[`${f}W`] || 0) + (b[`${f}W`] || 0)) / 2) * h;
      out.slots[S.slotOf((a.ts + b.ts) / 2)] += (((a.outW || 0) + (b.outW || 0)) / 2) * h;
    }
    for (const s of samples) out.peakW = Math.max(out.peakW, s.outW || 0);
    for (const k of ['pv1Wh', 'pv2Wh', 'outWh', 'peakW', 'hours']) out[k] = round(out[k]);
    out.slots = out.slots.map((v) => round(v, 1));
    return out;
  };

  // Flatten an entry for the energy history chart.
  const view = (e) => {
    const localWh = e.local ? e.local.pv1Wh + e.local.pv2Wh : 0;
    return {
      date: e.date,
      source: e.ecoflow ? 'ecoflow' : 'local',
      kWh: (e.ecoflow ? e.ecoflow.pvWh : localWh) / 1000,
      hours: e.local?.hours ?? null,
      peakW: e.local?.peakW ?? null,
    };
  };

  S.archive = {
    days: {}, // real data, saved: { 'YYYY-MM-DD': { date, local?, ecoflow?, octopus? } }
    overlay: {}, // demo data, never saved

    init({ overlay = {} } = {}) {
      this.overlay = overlay;
      try {
        this.days = JSON.parse(localStorage.getItem(KEY)) || {};
      } catch {
        this.days = {};
      }
    },

    save() {
      localStorage.setItem(KEY, JSON.stringify(this.days));
    },

    entry(date) {
      return (this.days[date] ||= { date });
    },

    // Keep whichever local summary covers more of the day.
    recordLocal(date, summary) {
      const e = this.entry(date);
      if (!e.local || summary.hours >= e.local.hours) e.local = summary;
      this.save();
    },

    recordEcoFlow(date, pvWh) {
      this.entry(date).ecoflow = { pvWh: round(pvWh), syncedAt: Date.now() };
    },

    recordOctopus(date, data) {
      this.entry(date).octopus = { ...data, fetchedAt: Date.now() };
    },

    lastDateWith(source) {
      return Object.values(this.days)
        .filter((e) => e[source])
        .map((e) => e.date)
        .sort()
        .at(-1);
    },

    // Merged raw entries (demo overlay under real data, plus today's live summary), oldest first.
    // real: true leaves out demo data, for calibration and anything compared against real weather.
    entries(today, { real = false } = {}) {
      const merged = {};
      for (const src of real ? [this.days] : [this.overlay, this.days]) {
        for (const [date, e] of Object.entries(src)) merged[date] = { ...merged[date], ...e };
      }
      if (today?.local) {
        const e = (merged[today.date] = { date: today.date, ...merged[today.date] });
        if (!e.local || today.local.hours >= e.local.hours) e.local = today.local;
      }
      return Object.values(merged).sort((a, b) => a.date.localeCompare(b.date));
    },

    // Display rows for the energy history chart (days with solar data only).
    list(today) {
      return this.entries(today)
        .filter((e) => e.local || e.ecoflow)
        .map(view);
    },

    // Real data only (never demo). Pass today's live summary to include the day so far.
    exportJSON(today) {
      const all = { ...this.days };
      if (today?.local.hours) all[today.date] = { ...all[today.date], date: today.date, local: today.local };
      const days = Object.values(all).sort((a, b) => a.date.localeCompare(b.date));
      return JSON.stringify({ ...FORMAT, exportedAt: new Date().toISOString(), days }, null, 2);
    },

    // Merge a previously exported file. Returns the number of days added or improved.
    importJSON(text) {
      const data = JSON.parse(text);
      if (data?.app !== FORMAT.app || !Array.isArray(data.days)) throw new Error('Not a Solar Track history file');
      let changed = 0;
      for (const d of data.days) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d?.date)) continue;
        const e = this.entry(d.date);
        let touched = false;
        if (d.local && (!e.local || d.local.hours > e.local.hours)) {
          e.local = d.local;
          touched = true;
        }
        for (const src of ['ecoflow', 'octopus']) {
          const stamp = src === 'ecoflow' ? 'syncedAt' : 'fetchedAt';
          if (d[src] && (!e[src] || d[src][stamp] > e[src][stamp])) {
            e[src] = d[src];
            touched = true;
          }
        }
        if (touched) changed++;
      }
      this.save();
      return changed;
    },
  };
})();
