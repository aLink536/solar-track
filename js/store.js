// Settings and today's detailed readings, kept in localStorage.
// At midnight the day's readings are summarised into the archive (archive.js).
(() => {
  const S = window.Solar;

  S.settings = {
    KEY: 'solar-track:settings',
    defaults: {
      solarSource: 'auto', // preserve existing API/demo behaviour
      efUserId: '', bleSn: '', // direct Web Bluetooth (bleSn blank = use sn)
      accessKey: '',
      secretKey: '',
      sn: '',
      host: 'https://api-e.ecoflow.com',
      pollSeconds: 30,
      appId: '', // V3 history API; blank = use accessKey
      appSecret: '', // V3 history API; blank = use secretKey
      octopusKey: '',
      octopusAccount: '',
      unitRateP: 25, // p/kWh, used when Octopus rates aren't available (e.g. Economy 7)
      lat: '',
      lon: '',
      tilt: 30, // degrees from horizontal (balcony railings are often 60–90)
      azimuth: 0, // Open-Meteo convention: 0 = south, -90 = east, 90 = west, 180 = north
      panelWp: 1000, // 2 × 500 W
      inverterW: 800,
    },
    load() {
      try {
        return { ...this.defaults, ...JSON.parse(localStorage.getItem(this.KEY)) };
      } catch {
        return { ...this.defaults };
      }
    },
    save(values) {
      localStorage.setItem(this.KEY, JSON.stringify({ ...this.load(), ...values }));
      document.dispatchEvent(new CustomEvent('solar:settings'));
    },
    isLive(cfg) {
      return this.source(cfg) !== 'demo';
    },
    source(cfg) {
      if (['webble', 'cloud', 'demo'].includes(cfg.solarSource)) return cfg.solarSource;
      // Auto: Bluetooth if its login details are filled in, then cloud keys, then demo.
      if (String(cfg.efUserId || '').trim() && String(cfg.bleSn || cfg.sn || '').trim()) return 'webble';
      return cfg.accessKey && cfg.secretKey && cfg.sn ? 'cloud' : 'demo';
    },
  };

  S.history = {
    KEY: 'solar-track:history',
    persist: true,
    day: S.dayKey(),
    samples: [],

    // persist=false (demo mode) keeps samples in memory only.
    init({ persist = true, seed = [] } = {}) {
      this.persist = persist;
      this.day = S.dayKey();
      this.samples = seed;
      if (!persist) return;
      try {
        const saved = JSON.parse(localStorage.getItem(this.KEY));
        if (saved?.day === this.day) this.samples = saved.samples;
        else if (saved?.samples?.length) {
          // Readings from an earlier day: archive them before starting fresh.
          S.archive.recordLocal(saved.day, S.summarise(saved.samples));
          this.save();
        }
      } catch {}
    },
    add(sample) {
      const day = S.dayKey(sample.ts);
      if (day !== this.day) {
        if (this.persist && this.samples.length) S.archive.recordLocal(this.day, S.summarise(this.samples));
        this.day = day;
        this.samples = [];
      }
      this.samples.push(sample);
      this.save();
    },
    clear() {
      this.samples = [];
      this.save();
    },
    save() {
      if (this.persist) localStorage.setItem(this.KEY, JSON.stringify({ day: this.day, samples: this.samples }));
    },
    latest() {
      return this.samples.at(-1) ?? null;
    },
    summary() {
      return S.summarise(this.samples);
    },
  };
})();
