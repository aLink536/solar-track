// Compare: combine Octopus grid import with solar output to estimate home
// usage, solar share and savings.
//
//   home usage = grid import + solar used
//   solar used = solar − export          (if there's an export meter)
//              ≈ solar                   (otherwise: an upper estimate, because
//                                         surplus solar spills to the grid unmetered)
//
// A half-hour is flagged as "likely spill" when the panels were producing but
// grid import was ~0: the house was probably using less than the panels made.
(() => {
  const S = window.Solar;

  const SPILL_IMPORT_KWH = 0.01; // < ~20 W average import over a half-hour
  const SPILL_MIN_SOLAR_KWH = 0.005;
  const INVERTER_EFFICIENCY = 0.95; // EcoFlow daily totals are panel (DC) output
  const FULL_DAY_HOURS = 20; // browser recordings shorter than this aren't used half-hourly

  const sum = (arr) => (arr || []).reduce((t, v) => t + (v || 0), 0);
  const mean = (arr) => {
    const vals = (arr || []).filter((v) => v != null);
    return vals.length ? sum(vals) / vals.length : null;
  };

  // Half-hour solar slots (kWh) if this day has a near-complete browser recording.
  const solarSlots = (e) =>
    e.local?.slots && (e.local.hours >= FULL_DAY_HOURS || !e.ecoflow) ? e.local.slots.map((wh) => wh / 1000) : null;

  // Daily solar (AC kWh) when there are no usable slots.
  const solarDaily = (e) => {
    if (e.ecoflow) return (e.ecoflow.pvWh / 1000) * INVERTER_EFFICIENCY;
    if (e.local) return e.local.outWh / 1000;
    return 0;
  };

  // Per-half-hour detail for one day (null if no Octopus data).
  function slots(e, fallbackP) {
    const o = e?.octopus;
    if (!o) return null;
    const solar = solarSlots(e);
    const hasExport = Boolean(o.exportSlots);
    return o.importSlots.map((imp, i) => {
      const s = solar ? solar[i] || 0 : null;
      const exp = hasExport ? o.exportSlots[i] || 0 : null;
      const used = s == null ? null : hasExport ? Math.max(0, s - exp) : s;
      return {
        slot: i,
        importKWh: imp,
        solarKWh: s,
        exportKWh: exp,
        solarUsedKWh: used,
        rateP: o.rateSlots?.[i] ?? fallbackP,
        spill: !hasExport && imp != null && s != null && s > SPILL_MIN_SOLAR_KWH && imp < SPILL_IMPORT_KWH,
      };
    });
  }

  // Daily summary (null if no Octopus data).
  function day(e, fallbackP) {
    const o = e?.octopus;
    if (!o || !o.importSlots.some((v) => v != null)) return null;
    const hasExport = Boolean(o.exportSlots);
    const detail = slots(e, fallbackP);
    const halfHourly = detail.some((d) => d.solarKWh != null);

    let importKWh = 0;
    let exportKWh = 0;
    let solarKWh = 0;
    let usedKWh = 0;
    let savedP = 0;
    let spillSlots = 0;

    if (halfHourly) {
      for (const d of detail) {
        if (d.importKWh == null) continue;
        importKWh += d.importKWh;
        exportKWh += d.exportKWh || 0;
        solarKWh += d.solarKWh;
        usedKWh += d.solarUsedKWh;
        savedP += d.solarUsedKWh * d.rateP;
        if (d.spill) spillSlots++;
      }
    } else {
      importKWh = sum(o.importSlots);
      exportKWh = hasExport ? sum(o.exportSlots) : 0;
      solarKWh = solarDaily(e);
      usedKWh = hasExport ? Math.max(0, solarKWh - exportKWh) : solarKWh;
      savedP = usedKWh * (mean(o.rateSlots) ?? fallbackP);
    }

    const homeKWh = importKWh + usedKWh;
    return {
      date: e.date,
      importKWh,
      exportKWh,
      solarKWh,
      solarUsedKWh: usedKWh,
      homeKWh,
      share: homeKWh ? usedKWh / homeKWh : 0,
      savedP,
      spillSlots,
      halfHourly,
      hasExport,
      estimated: !hasExport,
    };
  }

  // Sum daily rows.
  function total(rows) {
    const t = rows.reduce(
      (acc, r) => {
        for (const k of ['importKWh', 'exportKWh', 'solarKWh', 'solarUsedKWh', 'homeKWh', 'savedP', 'spillSlots']) acc[k] += r[k];
        return acc;
      },
      { importKWh: 0, exportKWh: 0, solarKWh: 0, solarUsedKWh: 0, homeKWh: 0, savedP: 0, spillSlots: 0 },
    );
    t.share = t.homeKWh ? t.solarUsedKWh / t.homeKWh : 0;
    t.days = rows.length;
    t.estimated = rows.some((r) => r.estimated);
    return t;
  }

  // Complete-day solar AC output in Wh, or null if the day wasn't fully captured.
  function actualDailyWh(e) {
    if (e.ecoflow) return e.ecoflow.pvWh * INVERTER_EFFICIENCY;
    if (e.local && e.local.hours >= FULL_DAY_HOURS) return e.local.outWh;
    return null;
  }

  // Typical home usage per half-hour (average W) over recent days with meter data.
  // Uses import + solar where half-hourly solar exists, else import alone (a slight underestimate).
  function profile(entries, fallbackP, days = 14) {
    const recent = entries.filter((e) => e.octopus).slice(-days);
    if (!recent.length) return null;
    const totals = Array(48).fill(0);
    const counts = Array(48).fill(0);
    for (const e of recent) {
      for (const r of slots(e, fallbackP)) {
        if (r.importKWh == null) continue;
        totals[r.slot] += r.importKWh + (r.solarUsedKWh || 0);
        counts[r.slot]++;
      }
    }
    return totals.map((kWh, i) => (counts[i] ? (kWh / counts[i]) * 2000 : 0)); // kWh per half-hour → W
  }

  S.compare = { day, slots, total, actualDailyWh, profile, SPILL_IMPORT_KWH };
})();
