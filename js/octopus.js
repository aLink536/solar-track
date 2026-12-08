// Octopus Energy REST API client: smart meter half-hourly import/export and unit rates.
// Docs: https://developer.octopus.energy/rest/
// Auth is HTTP Basic with the API key as username and no password.
// Octopus allows browser requests (CORS: *), so no server is needed.
(() => {
  const S = window.Solar;
  const API = 'https://api.octopus.energy/v1';
  const META_KEY = 'solar-track:octopus-meta';
  const META_MAX_AGE = 7 * 86_400_000; // re-check meters/tariffs weekly

  async function get(cfg, url) {
    const headers = cfg.octopusKey ? { Authorization: `Basic ${btoa(`${cfg.octopusKey}:`)}` } : {};
    const res = await fetch(url.startsWith('http') ? url : API + url, { headers });
    if (!res.ok) {
      let detail = '';
      try {
        detail = (await res.json()).detail || '';
      } catch {}
      throw new Error(`Octopus ${res.status}${detail ? `: ${detail}` : ''}`);
    }
    return res.json();
  }

  // Follow "next" links until every page is fetched.
  async function getAll(cfg, url) {
    const out = [];
    for (let next = url; next; ) {
      const page = await get(cfg, next);
      out.push(...(page.results || []));
      next = page.next;
    }
    return out;
  }

  const consumptionUrl = (meter, fromISO, toISO, pageSize = 25000) =>
    `/electricity-meter-points/${meter.mpan}/meters/${encodeURIComponent(meter.serial)}/consumption/` +
    `?period_from=${encodeURIComponent(fromISO)}&period_to=${encodeURIComponent(toISO)}&page_size=${pageSize}&order_by=period`;

  // Find the current property's import (and export) meter and tariff history.
  async function discover(cfg) {
    const account = await get(cfg, `/accounts/${encodeURIComponent(cfg.octopusAccount)}/`);
    const props = account.properties || [];
    const prop = props.find((p) => !p.moved_out_at) || props.at(-1);
    if (!prop) throw new Error('No property found on this account');
    const points = prop.electricity_meter_points || [];

    // A meter point can list old meters too: use the newest one that has data.
    const pickMeter = async (point) => {
      if (!point) return null;
      const meters = [...(point.meters || [])].reverse();
      for (const m of meters) {
        const page = await get(cfg, `/electricity-meter-points/${point.mpan}/meters/${encodeURIComponent(m.serial_number)}/consumption/?page_size=1`);
        if (page.count > 0) return { mpan: point.mpan, serial: m.serial_number };
      }
      return meters[0] ? { mpan: point.mpan, serial: meters[0].serial_number } : null;
    };

    const importPoint = points.find((p) => !p.is_export);
    const exportPoint = points.find((p) => p.is_export);
    const meta = {
      account: cfg.octopusAccount,
      import: await pickMeter(importPoint),
      export: await pickMeter(exportPoint),
      agreements: (importPoint?.agreements || []).map((a) => ({ tariff: a.tariff_code, from: a.valid_from, to: a.valid_to })),
      checkedAt: Date.now(),
    };
    if (!meta.import) throw new Error('No electricity import meter found');
    localStorage.setItem(META_KEY, JSON.stringify(meta));
    return meta;
  }

  async function meta(cfg, { fresh = false } = {}) {
    if (!fresh) {
      try {
        const saved = JSON.parse(localStorage.getItem(META_KEY));
        if (saved?.account === cfg.octopusAccount && Date.now() - saved.checkedAt < META_MAX_AGE) return saved;
      } catch {}
    }
    return discover(cfg);
  }

  // "E-1R-AGILE-24-10-01-C" → "AGILE-24-10-01"
  const productOf = (tariff) => tariff.replace(/^E-\dR-/, '').replace(/-[A-P]$/, '');

  // Unit rates (p/kWh inc VAT) covering a period. Single-rate tariffs only:
  // Economy 7 / multi-rate tariffs fall back to the rate set in Settings.
  async function rates(agreements, fromMs, toMs) {
    const out = [];
    for (const a of agreements) {
      const aFrom = Date.parse(a.from);
      const aTo = a.to ? Date.parse(a.to) : Infinity;
      if (aTo <= fromMs || aFrom >= toMs || !/^E-1R-/.test(a.tariff)) continue;
      const from = new Date(Math.max(aFrom, fromMs)).toISOString();
      const to = new Date(Math.min(aTo, toMs)).toISOString();
      const list = await getAll(
        {},
        `/products/${productOf(a.tariff)}/electricity-tariffs/${a.tariff}/standard-unit-rates/?period_from=${from}&period_to=${to}&page_size=1500`,
      );
      // Some tariffs list direct-debit and non-direct-debit prices: prefer direct debit.
      const dd = list.some((r) => r.payment_method === 'DIRECT_DEBIT');
      for (const r of list) {
        if (dd && r.payment_method && r.payment_method !== 'DIRECT_DEBIT') continue;
        out.push({ from: Date.parse(r.valid_from), to: r.valid_to ? Date.parse(r.valid_to) : Infinity, p: r.value_inc_vat });
      }
    }
    return (ts) => out.find((r) => ts >= r.from && ts < r.to)?.p ?? null;
  }

  const localMidnightISO = (date) => new Date(`${date}T00:00:00`).toISOString();
  const r3 = (n) => Math.round(n * 1000) / 1000;

  S.octopus = {
    FIRST_SYNC_DAYS: 365,
    CHUNK_DAYS: 90,

    isConfigured(cfg) {
      return Boolean(cfg.octopusKey && cfg.octopusAccount);
    },

    // Fetch half-hourly import (+ export) and rates into the archive.
    async sync(cfg, onProgress = () => {}) {
      const m = await meta(cfg);
      const today = S.dayKey();
      const last = S.archive.lastDateWith('octopus');
      // Re-fetch the last few days: Octopus often fills them in late.
      let from = last ? S.addDays(last, -3) : S.addDays(today, -this.FIRST_SYNC_DAYS);
      let count = 0;

      while (from < today) {
        const to = [S.addDays(from, this.CHUNK_DAYS), today].sort()[0];
        onProgress(`Fetching Octopus ${from} → ${to}…`);
        const fromISO = localMidnightISO(from);
        const toISO = localMidnightISO(to);
        const [imports, exports, rateAt] = await Promise.all([
          getAll(cfg, consumptionUrl(m.import, fromISO, toISO)),
          m.export ? getAll(cfg, consumptionUrl(m.export, fromISO, toISO)) : [],
          rates(m.agreements, Date.parse(fromISO), Date.parse(toISO)),
        ]);

        const days = {};
        const day = (ts) =>
          (days[S.dayKey(ts)] ||= {
            importSlots: Array(48).fill(null),
            exportSlots: m.export ? Array(48).fill(null) : null,
            rateSlots: Array(48).fill(null),
          });
        for (const row of imports) {
          const ts = Date.parse(row.interval_start);
          const d = day(ts);
          d.importSlots[S.slotOf(ts)] = r3(row.consumption);
          d.rateSlots[S.slotOf(ts)] = rateAt(ts);
        }
        for (const row of exports) {
          const ts = Date.parse(row.interval_start);
          day(ts).exportSlots[S.slotOf(ts)] = r3(row.consumption);
        }
        for (const [date, data] of Object.entries(days)) {
          S.archive.recordOctopus(date, data);
          count++;
        }
        from = to;
      }
      S.archive.save();
      return count;
    },

    // For the Settings test button. Never throws.
    async test(cfg) {
      try {
        if (!this.isConfigured(cfg)) throw new Error('Enter an API key and account number');
        const m = await meta(cfg, { fresh: true });
        const yesterday = S.addDays(S.dayKey(), -1);
        const rows = await getAll(cfg, consumptionUrl(m.import, localMidnightISO(yesterday), localMidnightISO(S.dayKey()), 100));
        const kWh = rows.reduce((t, r) => t + r.consumption, 0);
        const current = m.agreements.find((a) => !a.to || Date.parse(a.to) > Date.now());
        return {
          ok: true,
          message: `Found meter · ${rows.length} half-hours yesterday (${kWh.toFixed(2)} kWh)`,
          body: {
            importMeter: m.import,
            exportMeter: m.export ?? 'none (no export tariff)',
            tariff: current?.tariff ?? 'unknown',
            ratesFromApi: current ? /^E-1R-/.test(current.tariff) : false,
          },
        };
      } catch (err) {
        return { ok: false, message: err.message, body: null };
      }
    },
  };
})();
