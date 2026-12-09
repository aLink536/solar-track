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
  console, URL, Uint8Array, DataView, crypto: globalThis.crypto, atob, setTimeout, clearTimeout, setInterval, clearInterval, Date, Math, JSON, Object, Array, Number, String, Set, Map, Promise, Error, Infinity, isFinite, encodeURIComponent, URLSearchParams,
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
for (const f of ['core', 'archive', 'store', 'ecoflow-keydata', 'ecoflow-webble', 'ecoflow-stream-telemetry', 'octopus', 'compare', 'weather', 'demo']) {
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

ok(S.settings.source({ solarSource: 'webble', accessKey: 'a', secretKey: 's', sn: 'n' }) === 'webble', 'explicit Bluetooth overrides cloud keys');
ok(S.settings.source({ accessKey: 'a', secretKey: 's', sn: 'n' }) === 'cloud' && S.settings.source({}) === 'demo', 'legacy auto selection preserved');
ok(S.settings.source({ solarSource: 'auto', efUserId: '123', sn: 'BK01X', accessKey: 'a', secretKey: 's' }) === 'webble'
  && S.settings.source({ solarSource: 'auto', efUserId: '123' }) === 'demo', 'auto picks Bluetooth once user ID and serial are set');

// Plaintext telemetry decoder: synthetic authorized payloads, independent of BLE auth.
function protoVarint(value) {
  const bytes = [];
  while (value >= 128) { bytes.push((value % 128) + 128); value = Math.floor(value / 128); }
  bytes.push(value);
  return bytes;
}
function protoFloat(tag, value) {
  const float = Buffer.alloc(4); float.writeFloatLE(value);
  return [...protoVarint(tag * 8 + 5), ...float];
}
const plaintext = Uint8Array.from([
  ...protoFloat(361, 123.5), ...protoFloat(70, 0),
  ...protoFloat(380, 34.5), ...protoFloat(442, 35),
  ...protoFloat(381, 3.5), ...protoFloat(71, 0),
  ...protoFloat(616, 120.5), ...protoFloat(613, 230.5),
  ...protoVarint(619 * 8), 3,
  ...protoVarint(100 * 8 + 2), 3, 1, 2, 3, // unknown future field
]);
const decoded = S.streamTelemetry.decode(plaintext);
const streamSample = S.streamTelemetry.sample(decoded, 123456);
ok(streamSample.pv1W === 123.5 && streamSample.pv2W === 0 && streamSample.pv2A === 0, 'STREAM decoder: panel readings, including real zeros');
ok(streamSample.outW === 120.5 && streamSample.ts === 123456 && decoded.gridV === 230.5 && decoded.gridStatus === 3, 'STREAM decoder: AC output and grid telemetry');
ok(streamSample.invTemp === null, 'STREAM decoder: unsupported temperature remains unknown');
let incomplete = false, truncated = false;
try { S.streamTelemetry.sample(S.streamTelemetry.decode(Uint8Array.from(protoFloat(361, 25)))); } catch { incomplete = true; }
try { S.streamTelemetry.decode(plaintext.subarray(0, 3)); } catch { truncated = true; }
ok(incomplete && truncated, 'STREAM decoder distinguishes missing and malformed data');
const tempSample = S.streamTelemetry.decode(Uint8Array.from([...protoFloat(361, 12), ...protoVarint(371 * 8), 12]));
const negTemp = S.streamTelemetry.decode(Uint8Array.from([...protoVarint(371 * 8), 0xfb, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01])); // -5
const oddTemp = S.streamTelemetry.decode(Uint8Array.from([...protoVarint(371 * 8 + 5), 1, 2, 3, 4, ...protoFloat(361, 3)]));
const allFields = S.streamTelemetry.fields(Uint8Array.from([...protoFloat(361, 12.5), ...protoVarint(9999 * 8), 42, ...protoVarint(100 * 8 + 2), 2, 7, 7]));
ok(allFields[361].name === 'pv1W' && allFields[361].float === 12.5 && allFields[9999].name === null && allFields[9999].int === 42 && allFields[100].length === 2,
  'STREAM field listing: known and unknown fields with values');
ok(tempSample.invTemp === 12 && negTemp.invTemp === -5 && !('invTemp' in oddTemp) && oddTemp.pv1W === 3, 'STREAM decoder: inverter temperature (field 371), negative values, unexpected encoding skipped');

// ---------- Direct Web Bluetooth: handshake replayed from ha-ef-ble ----------
// tests/fixtures/ecoflow-ble-vectors.json is produced by gen_ecoflow_ble_vectors.py,
// which plays the inverter side with ha-ef-ble's own packet and crypto code.
const V = JSON.parse(fs.readFileSync(path.join(root, 'tests', 'fixtures', 'ecoflow-ble-vectors.json'), 'utf8'));
const BLE = S.ecoflowWebBLE;
const I = BLE._internal;
const appPriv = BigInt('0x' + V.appPriv);
const settle = () => new Promise((r) => setTimeout(r, 50));
ok(I.hex(I.md5(new Uint8Array(0))) === 'd41d8cd98f00b204e9800998ecf8427e'
  && I.hex(I.md5(new TextEncoder().encode('The quick brown fox jumps over the lazy dog'))) === '9e107d9d372bb6826bd81d3542a419d6'
  && I.hex(I.md5(new Uint8Array(56).fill(97))) === '3b0c8ac703f828b04c6c197006d17218', 'MD5 matches reference digests');
ok(I.hex(I.publicKey(appPriv)) === V.appPub, 'secp160r1 public key matches ha-ef-ble');

function fakeInverter({ name = 'EF-BK01TEST', replies = V.replies } = {}) {
  const sent = [];
  const notify = {
    addEventListener: (t, f) => { notify.f = f; },
    removeEventListener() {},
    async startNotifications() {},
    push: (bytes) => notify.f({ target: { value: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) } }),
  };
  const write = {
    properties: { write: true },
    async writeValueWithResponse(bytes) {
      sent.push(I.hex(bytes));
      const reply = replies[sent.length - 1];
      if (reply) setTimeout(() => notify.push(I.fromHex(reply)), 0);
    },
  };
  const gatt = {
    connected: false,
    async connect() { gatt.connected = true; return gatt; },
    disconnect() { gatt.connected = false; device.onGone?.(); },
    async getPrimaryService(uuid) {
      if (!uuid.startsWith('00000001-')) throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
      return { getCharacteristic: async (c) => (c.startsWith('00000002-') ? write : notify) };
    },
  };
  const device = {
    name, gatt,
    addEventListener: (t, f) => { device.onGone = f; },
    removeEventListener: () => { device.onGone = null; },
  };
  const bluetooth = { requestDevice: async (options) => { bluetooth.options = options; return device; } };
  return { device, sent, notify, bluetooth };
}

const cfgW = { solarSource: 'webble', efUserId: V.userId, bleSn: V.sn, pollSeconds: 30 };
ok(S.settings.source(cfgW) === 'webble', 'settings: direct Bluetooth source');
let idleError = '', idleQuiet = false;
try { BLE.read(cfgW); } catch (err) { idleError = err.message; idleQuiet = err.quiet; }
ok(idleError.includes('Connect inverter') && idleQuiet, 'Web Bluetooth: read() before connecting asks for the Connect button, without logging an error');
let credError = '';
try { await BLE.connect({ ...cfgW, efUserId: 'me@example.com' }, fakeInverter().bluetooth); } catch (err) { credError = err.message; }
ok(credError.includes('user ID'), 'Web Bluetooth: non-numeric user ID rejected before any Bluetooth prompt');

const inv = fakeInverter();
await BLE.connect(cfgW, inv.bluetooth, { privateKey: appPriv });
ok(inv.bluetooth.options.filters.some((f) => f.namePrefix === 'EF-BK') && inv.bluetooth.options.filters.some((f) => f.namePrefix === 'EF-HW'), 'Web Bluetooth: chooser limited to STREAM and PowerStream');
ok(inv.sent.length === 4 && inv.sent.every((frame, i) => frame === V.sent[i]), 'Web Bluetooth: key exchange, session key and login frames byte-identical to ha-ef-ble');
ok(BLE.status().status === 'live', 'Web Bluetooth: authenticated');

const streamFrame = I.fromHex(V.streamData);
inv.notify.push(Uint8Array.of(0x00, 0x5a, 0x13)); // stray bytes before a frame
inv.notify.push(streamFrame.subarray(0, 7));
inv.notify.push(streamFrame.subarray(7));
await settle();
const live1 = BLE.read(cfgW);
ok(near(live1.pv1W, 212.5) && live1.pv2W === 0 && near(live1.pv1V, 36.5) && near(live1.pv1A, 5.75) && near(live1.outW, 198), 'Web Bluetooth: STREAM telemetry decrypted and decoded across split notifications');
ok(BLE.status().values.gridStatus === 3 && near(BLE.status().values.gridV, 241.5), 'Web Bluetooth: grid status and voltage kept');
inv.notify.push(I.fromHex(V.streamUpdate));
await settle();
const live2 = BLE.read(cfgW);
ok(near(live2.pv1W, 180) && near(live2.outW, 170.5) && near(live2.pv1V, 36.5), 'Web Bluetooth: partial updates merged into the running state');
inv.device.gatt.disconnect();
ok(BLE.status().status === 'reconnecting', 'Web Bluetooth: dropped link schedules a reconnect');
BLE.disconnect();
ok(BLE.status().status === 'idle', 'Web Bluetooth: disconnect stops reconnecting');

const rejected = fakeInverter({ replies: [...V.replies.slice(0, 3), V.authRejected] });
let authError = '';
try { await BLE.connect(cfgW, rejected.bluetooth, { privateKey: appPriv }); } catch (err) { authError = err.message; }
ok(authError.includes('Wrong EcoFlow user ID') && BLE.status().status === 'error' && !rejected.device.gatt.connected, 'Web Bluetooth: rejected login reported, link closed, no retry loop');
BLE.disconnect();

const ps = fakeInverter({ name: 'EF-HW51TEST' });
await BLE.connect({ ...cfgW, bleSn: 'HW51ZOH4ZE6H0001' }, ps.bluetooth, { privateKey: appPriv });
ps.notify.push(I.fromHex(V.powerstreamData));
await settle();
const psSample = BLE.read(cfgW);
ok(near(psSample.pv1W, 212.5) && near(psSample.pv2W, 101) && near(psSample.outW, 295) && near(psSample.pv1A, 5.8), 'Web Bluetooth: PowerStream heartbeat decoded from tenths');
ok(near(psSample.pv1Temp, -3.5) && near(psSample.invTemp, 45.5), 'Web Bluetooth: PowerStream temperatures, including negative values');
BLE.disconnect();

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exitCode = failed ? 1 : 0;
