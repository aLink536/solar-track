// Logic tests for the browser scripts (archive, compare, Octopus sync).
// Runs the real js/*.js files in a sandbox with fake localStorage and fetch.
//   node tests/run.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const store = {};
const calls = [];
let routes = [];
const ctx = {
  console, Date, Math, JSON, Object, Array, Number, String, Set, Map, Promise, Error, Infinity, isFinite, encodeURIComponent, URLSearchParams,
  btoa: (s) => Buffer.from(s).toString('base64'),
  CustomEvent: class { constructor(t) { this.type = t; } },
  HTMLElement: class {},
  localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } },
  document: { dispatchEvent() {} },
  fetch: async (url, opts = {}) => {
    calls.push({ url, auth: opts.headers?.Authorization });
    const r = routes.find(([re]) => re.test(url));
    if (!r) return { ok: false, status: 404, json: async () => ({ detail: `not mocked ${url}` }) };
    return { ok: true, status: 200, json: async () => r[1](url) };
  },
};
ctx.window = ctx;
vm.createContext(ctx);
for (const f of ['core', 'archive', 'store', 'octopus', 'compare', 'weather', 'demo']) {
  vm.runInContext(fs.readFileSync(path.join(root, 'js', `${f}.js`), 'utf8'), ctx, { filename: `${f}.js` });
}
const S = ctx.Solar;
let failed = 0;
const ok = (c, m) => (c ? console.log('ok  ', m) : (failed++, console.error('FAIL', m)));
const near = (a, b, e = 1e-6) => Math.abs(a - b) < e;

// ---------- 1. Archive rollover + half-hour slots ----------
const yesterday = S.addDays(S.dayKey(), -1);
const base = new Date(`${yesterday}T12:00:00`).getTime();
const samples = Array.from({ length: 121 }, (_, i) => ({ ts: base + i * 30000, pv1W: 200, pv2W: 100, outW: 285 }));
store['solar-track:history'] = JSON.stringify({ day: yesterday, samples });
S.archive.init();
S.history.init({ persist: true });
const e = S.archive.days[yesterday];
ok(e?.local && near(e.local.hours, 1), 'yesterday archived with 1h coverage');
ok(near(e.local.slots[24], 142.5, 0.05) && near(e.local.slots[25], 142.5, 0.05), '12:00 and 12:30 slots = 142.5 Wh each');
ok(near(e.local.slots.reduce((a, b) => a + b), e.local.outWh, 0.1), 'slots sum to outWh');

// ---------- 2. Demo overlay is shown but never saved ----------
S.archive.init({ overlay: S.demo.days() });
ok(S.archive.entries().length >= 650, 'demo overlay visible in entries');
S.archive.save();
ok(Object.keys(JSON.parse(store['solar-track:days'])).length === 1, 'overlay not persisted');
ok(!JSON.parse(S.archive.exportJSON()).days.some((d) => d.octopus), 'export excludes demo data');

// ---------- 3. Compare maths ----------
const slotsWh = Array(48).fill(0);
slotsWh[24] = 200;
slotsWh[25] = 300;
const imp = Array(48).fill(0.1);
imp[25] = 0; // ~0 import while producing at 12:30 → likely spill
const entry = { date: '2026-06-01', local: { hours: 24, slots: slotsWh, outWh: 500 }, octopus: { importSlots: imp, exportSlots: null, rateSlots: Array(48).fill(20) } };
const d = S.compare.day(entry, 25);
ok(near(d.importKWh, 4.7), `import 4.7 kWh (got ${d.importKWh})`);
ok(near(d.solarUsedKWh, 0.5) && near(d.homeKWh, 5.2), 'solar 0.5 + home 5.2');
ok(near(d.savedP, 10), `saved 10p (got ${d.savedP})`);
ok(d.spillSlots === 1 && d.estimated && d.halfHourly, 'one spill slot, estimated, half-hourly');
const exportSlots = Array(48).fill(0);
exportSlots[25] = 0.1;
const dx = S.compare.day({ ...entry, octopus: { ...entry.octopus, exportSlots } }, 25);
ok(near(dx.solarUsedKWh, 0.4) && !dx.estimated && dx.spillSlots === 0, 'export meter: used = solar − export, not estimated');
const daily = S.compare.day({ date: '2026-06-02', ecoflow: { pvWh: 2000 }, octopus: { importSlots: Array(48).fill(0.1), exportSlots: null, rateSlots: Array(48).fill(null) } }, 25);
ok(!daily.halfHourly && near(daily.solarUsedKWh, 1.9) && near(daily.savedP, 1.9 * 25), 'daily fallback: EcoFlow × 0.95 at fallback rate');

// ---------- 4. Octopus sync against a mocked API ----------
S.archive.init();
const day1 = S.addDays(S.dayKey(), -2);
const startMs = new Date(`${day1}T00:00:00`).getTime();
const consumption = Array.from({ length: 96 }, (_, i) => ({
  consumption: 0.25,
  interval_start: new Date(startMs + i * 1800000).toISOString(),
  interval_end: new Date(startMs + (i + 1) * 1800000).toISOString(),
}));
const param = (url, k) => Date.parse(decodeURIComponent(url.match(new RegExp(`${k}=([^&]+)`))[1]));
routes = [
  [/\/accounts\/A-TEST\//, () => ({ properties: [{ moved_out_at: null, electricity_meter_points: [
    { mpan: '111', is_export: false, meters: [{ serial_number: 'OLD' }, { serial_number: 'NEW' }],
      agreements: [{ tariff_code: 'E-1R-VAR-22-11-01-C', valid_from: '2020-01-01T00:00:00Z', valid_to: null }] },
  ] }] })],
  [/meters\/NEW\/consumption\/\?page_size=1$/, () => ({ count: 500, results: [] })],
  [/meters\/OLD\/consumption\/\?page_size=1$/, () => ({ count: 0, results: [] })],
  [/meters\/NEW\/consumption\/\?period_from/, (url) => {
    const from = param(url, 'period_from');
    const to = param(url, 'period_to');
    const rows = consumption.filter((r) => Date.parse(r.interval_start) >= from && Date.parse(r.interval_start) < to);
    return { count: rows.length, next: null, results: rows };
  }],
  [/\/products\/VAR-22-11-01\/electricity-tariffs\/E-1R-VAR-22-11-01-C\/standard-unit-rates\//, () => ({ next: null, results: [
    { value_inc_vat: 99, valid_from: '2020-01-01T00:00:00Z', valid_to: null, payment_method: 'NON_DIRECT_DEBIT' },
    { value_inc_vat: 24.5, valid_from: '2020-01-01T00:00:00Z', valid_to: null, payment_method: 'DIRECT_DEBIT' },
  ] })],
];
const cfg = { octopusKey: 'sk_test', octopusAccount: 'A-TEST' };
const n = await S.octopus.sync(cfg);
const got = S.archive.days[day1]?.octopus;
ok(n >= 2, `synced ${n} days`);
ok(got && got.importSlots.every((v) => v === 0.25), 'all 48 import slots filled');
ok(got?.rateSlots.every((v) => v === 24.5), 'direct-debit rate chosen (24.5p)');
ok(got?.exportSlots === null, 'no export meter → exportSlots null');
const basic = `Basic ${Buffer.from('sk_test:').toString('base64')}`;
ok(calls.filter((c) => c.url.includes('/accounts/')).every((c) => c.auth === basic), 'Basic auth with key as username');
ok(JSON.parse(store['solar-track:octopus-meta']).import.serial === 'NEW', 'picked newest meter with data');
ok(!calls.some((c) => c.url.includes('/products/') && c.auth), 'tariff calls sent without the key');
const t = await S.octopus.test(cfg);
ok(t.ok && t.body.tariff === 'E-1R-VAR-22-11-01-C', `test(): ${t.message}`);

// ---------- 5. Weather: expected output maths ----------
const wcfg = { lat: '51.5012', lon: '-0.1234', tilt: 35, azimuth: 0, panelWp: 1000, inverterW: 800 };
const gti = Array(24).fill(0);
gti[12] = 500;
const slotsX = S.weather.expectedSlots({ gti, temp: Array(24).fill(20) }, wcfg, 0.85);
// cell 20 + 0.03×500 = 35 °C → 4% loss; 1 kWp × 500 × 0.85 × 0.96 = 408 W → 204 Wh per half-hour
ok(near(slotsX[24], 204, 0.01) && near(slotsX[25], 204, 0.01) && slotsX[23] === 0, 'expected 408 W at 12:00–13:00 (temperature derated)');
gti[12] = 1100;
ok(near(S.weather.expectedSlots({ gti, temp: Array(24).fill(0) }, wcfg, 1)[24], 400), 'clipped at 800 W inverter limit');

// ---------- 6. Weather: calibration ----------
S.weather.init(wcfg);
const calEntries = [];
for (let i = 1; i <= 8; i++) {
  const date = S.addDays(S.dayKey(), -i);
  const g = Array(24).fill(0);
  g[11] = g[12] = g[13] = 400;
  S.weather.days[date] = { gti: g, temp: Array(24).fill(10) };
  const ideal = S.weather.expectedSlots(S.weather.days[date], wcfg, 1).reduce((a, b) => a + b);
  calEntries.push({ date, ecoflow: { pvWh: (ideal * 0.8) / 0.95 } }); // actual AC = 80% of ideal
}
const cal = S.weather.calibrate(calEntries, wcfg);
ok(cal.calibrated && near(cal.pr, 0.8, 1e-9) && cal.days === 8, `calibrated PR 0.80 from 8 days (got ${cal.pr})`);
ok(!S.weather.calibrate(calEntries.slice(0, 3), wcfg).calibrated, 'needs 5+ days to calibrate');

// ---------- 7. Weather: Open-Meteo sync against a mocked API ----------
const hourly = (dates, valueFor) => {
  const time = [];
  const g = [];
  const t = [];
  for (const date of dates) for (let h = 0; h < 24; h++) {
    time.push(`${date}T${String(h).padStart(2, '0')}:00`);
    g.push(valueFor(date, h));
    t.push(10);
  }
  return { hourly: { time, global_tilted_irradiance: g, temperature_2m: t }, daily: { time: dates, sunshine_duration: dates.map(() => 5 * 3600) } };
};
const range = (a, b) => { const out = []; for (let d = a; d <= b; d = S.addDays(d, 1)) out.push(d); return out; };
const urls = [];
routes = [
  [/api\.open-meteo\.com\/v1\/forecast/, (url) => {
    urls.push(url);
    const today = S.dayKey();
    return hourly(range(S.addDays(today, -14), S.addDays(today, 2)), (_, h) => (h === 13 ? 100 : 0)); // 13:00 value = 12:00–13:00 mean
  }],
  [/archive-api\.open-meteo\.com\/v1\/archive/, (url) => {
    urls.push(url);
    const q = new URL(url).searchParams;
    return hourly(range(q.get('start_date'), q.get('end_date')), () => 0);
  }],
];
S.weather.init(wcfg);
const wn = await S.weather.sync(wcfg);
const yday = S.weather.days[S.addDays(S.dayKey(), -1)];
ok(wn > 20, `synced ${wn} weather days`);
ok(yday?.gti[12] === 100 && yday.gti[13] === 0, 'radiation shifted to hour START (13:00 value → 12:00 slot)');
ok(yday?.sunshineH === 5 && yday.tMean === 10, 'sunshine hours + temperature parsed');
ok(S.weather.days[S.addDays(S.dayKey(), -20)]?.source === 'archive', 'older days backfilled from the historical API');
ok(urls.every((u) => u.includes('latitude=51.50') && u.includes('longitude=-0.12')), 'location rounded to 2 decimals in requests');
ok(urls.every((u) => u.includes('tilt=35') && u.includes('azimuth=0')), 'panel tilt + direction sent');
const fc = S.weather.forecast(wcfg, 0.85, Array(48).fill(50)); // 85 W expected vs 50 W usual use
ok(fc.length === 3 && fc[1].slots && fc[1].best?.start <= 24 && fc[1].best?.end >= 25, 'forecast: best window covers the sunny hour');
ok(fc[1].surplusWh != null && fc[1].surplusWh > 0, 'forecast: surplus over usual home use');
const wt = await S.weather.test(wcfg);
ok(wt.ok, `weather test(): ${wt.message}`);

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exitCode = failed ? 1 : 0;
