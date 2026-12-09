// App: reads settings, polls EcoFlow (or demo data), syncs EcoFlow, Octopus and
// weather history, and publishes state to components.
//
// Solar (EcoFlow), grid (Octopus) and weather are independent: each can be
// real while the others are still demo data.
(() => {
  const S = window.Solar;
  const SYNC_EVERY_MS = 6 * 3_600_000;
  let pollTimer = null;
  let syncTimer = null;
  let error = null;
  const live = { solar: false, octopus: false, weather: false };
  const status = { ecoflow: {}, octopus: {}, weather: {} };

  function publish() {
    const cfg = S.settings.load();
    const unitRateP = Number(cfg.unitRateP) || 25;
    const h = S.history;
    const latest = h.latest();
    const today = h.summary();
    const todayEntry = { date: h.day, local: today };
    const entries = S.archive.entries(todayEntry);
    // Real data only: demo solar must never calibrate or be judged against real weather.
    const realEntries = S.archive.entries(live.solar ? todayEntry : null, { real: true });

    // Weather: calibrate against real output, then forecast against typical home use.
    const calibration = S.weather.calibrate(realEntries, cfg);
    const profileW = S.compare.profile(realEntries, unitRateP) ?? S.compare.profile(entries, unitRateP);
    const forecast = S.weather.forecast(cfg, calibration.pr, profileW);
    const todaySlots = forecast[0]?.slots;
    const midnight = new Date().setHours(0, 0, 0, 0);

    const view = {
      ...latest,
      solarW: latest ? (latest.pv1W || 0) + (latest.pv2W || 0) : null,
      pv1KWh: today.pv1Wh / 1000,
      pv2KWh: today.pv2Wh / 1000,
      todayKWh: today.outWh / 1000,
      peakW: today.peakW,
      expectedTodayKWh: todaySlots ? forecast[0].totalWh / 1000 : null,
    };

    S.publish({
      demo: !live.solar,
      solarSource: S.settings.source(cfg),
      bluetooth: S.ecoflowWebBLE.status(),
      error,
      updated: latest?.ts ?? null,
      view,
      samples: h.samples,
      // Today's expected output, as points at each half-hour's midpoint (W).
      expected: todaySlots ? todaySlots.map((wh, i) => ({ ts: midnight + (i + 0.5) * 1_800_000, value: wh * 2 })) : [],
      days: S.archive.list(todayEntry),
      entries,
      sync: status.ecoflow,
      octopus: { live: live.octopus, sync: status.octopus, unitRateP },
      weather: {
        live: live.weather,
        sync: status.weather,
        calibration,
        daily: S.weather.daily(realEntries, cfg, calibration.pr),
        forecast,
        profileW,
      },
    });
  }

  async function tick() {
    const cfg = S.settings.load();
    try {
      const source = S.settings.source(cfg);
      const read = { webble: () => S.ecoflowWebBLE.read(cfg), cloud: () => S.ecoflow.read(cfg) }[source];
      S.history.add(read ? await read() : S.demo.sample());
      error = null;
    } catch (err) {
      error = err.message === 'Failed to fetch' ? 'Cannot reach EcoFlow API' : err.message;
      if (!err.quiet) console.error('[solar-track]', err);
    }
    publish();
  }

  // Run one sync job with status reporting.
  async function runSync(key, label, job) {
    if (status[key].state === 'syncing') return;
    const update = (state, message) => {
      status[key] = { state, message, at: Date.now() };
      publish();
    };
    try {
      update('syncing', `Syncing ${label}…`);
      const count = await job(S.settings.load(), (msg) => update('syncing', msg));
      update('ok', `Synced ${count} days from ${label}`);
    } catch (err) {
      console.error(`[solar-track] ${label} sync`, err);
      update('error', `${label}: ${err.message === 'Failed to fetch' ? 'cannot reach API' : err.message}`);
    }
  }

  const syncEcoFlow = () => S.settings.source(S.settings.load()) === 'cloud' && runSync('ecoflow', 'EcoFlow', (cfg, p) => S.ecoflowHistory.sync(cfg, p));
  const syncOctopus = () => live.octopus && runSync('octopus', 'Octopus', (cfg, p) => S.octopus.sync(cfg, p));
  const syncWeather = () => live.weather && runSync('weather', 'Open-Meteo', (cfg, p) => S.weather.sync(cfg, p));

  // EcoFlow and Octopus first: the weather backfill range depends on the archive.
  async function syncAll() {
    await Promise.allSettled([syncEcoFlow(), syncOctopus()]);
    await syncWeather();
  }

  function start() {
    clearInterval(pollTimer);
    clearInterval(syncTimer);
    const cfg = S.settings.load();
    live.solar = S.settings.isLive(cfg);
    live.octopus = S.octopus.isConfigured(cfg);
    live.weather = S.weather.isConfigured(cfg);
    error = null;
    const source = S.settings.source(cfg);
    status.ecoflow = source === 'webble' ? { state: 'local', message: 'Bluetooth mode: recording locally; cloud history sync disabled' } : live.solar ? {} : { state: 'demo', message: 'Demo history: EcoFlow sync is off until keys are added' };
    if (source === 'webble') S.ecoflowWebBLE.resume(cfg);
    else S.ecoflowWebBLE.disconnect();
    status.octopus = live.octopus ? {} : { state: 'demo', message: 'Demo grid data: add your Octopus key in Settings' };
    status.weather = live.weather ? {} : { state: 'demo', message: 'Demo weather: add your location in Settings' };

    // Archive first: history.init() may archive yesterday's readings into it.
    const needsDemo = !live.solar || !live.octopus;
    S.archive.init({ overlay: needsDemo ? S.demo.days({ solar: !live.solar, octopus: !live.octopus }) : {} });
    S.history.init(live.solar ? { persist: true } : { persist: false, seed: S.demo.backfill() });
    S.weather.init(cfg, { overlay: live.weather ? {} : S.demo.weather() });
    publish();
    tick();
    pollTimer = setInterval(tick, Math.max(10, Number(cfg.pollSeconds) || 30) * 1000);

    syncAll();
    syncTimer = setInterval(syncAll, SYNC_EVERY_MS);
  }

  document.addEventListener('solar:settings', start);
  // Direct Bluetooth: show link changes at once, and record the first reading without waiting for the poll.
  let bleComplete = false;
  S.ecoflowWebBLE.onStatus((ble) => {
    const complete = S.streamTelemetry.complete(ble.values);
    if (complete && !bleComplete && S.settings.source(S.settings.load()) === 'webble') tick();
    else publish();
    bleComplete = complete;
  });
  document.addEventListener('solar:ble-connect', async () => {
    try {
      await S.ecoflowWebBLE.connect(S.settings.load());
    } catch (err) {
      if (err.name !== 'NotFoundError') console.error('[solar-track] Bluetooth', err);
    }
    publish();
  });
  document.addEventListener('solar:sync-history', syncEcoFlow);
  document.addEventListener('solar:sync-octopus', syncOctopus);
  document.addEventListener('solar:sync-weather', syncWeather);
  document.addEventListener('solar:archive-changed', publish);
  document.addEventListener('solar:clear-history', () => {
    S.history.clear();
    publish();
  });
  start();
})();
