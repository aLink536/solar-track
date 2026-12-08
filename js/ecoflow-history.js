// EcoFlow Cloud API V3 history client. UNTESTED: written from the V3 docs
// (sections 3.A signing, 7.14–7.15 history) before API keys were available.
//
// Things to check once keys arrive (use Settings → "Test history API"):
//   • Whether the PowerStream (HW51…) is supported by these endpoints at all.
//   • Whether V3 wants a separate App ID / App Secret or accepts the access/secret key.
//   • Whether the query string is signed URL-encoded (as here) or raw.
//   • Whether the API allows browser requests (CORS).
(() => {
  const S = window.Solar;
  const enc = new TextEncoder();
  const BASE = '/portal/v3';

  async function hmacBase64(secret, message) {
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
    return btoa(String.fromCharCode(...sig));
  }

  const credentials = (cfg) => ({
    appId: cfg.appId || cfg.accessKey,
    secret: cfg.appSecret || cfg.secretKey,
  });

  // Signed GET. Sign string = METHOD \n PATH \n QUERY \n BODY \n TIMESTAMP \n NONCE
  async function get(cfg, path, params = {}) {
    const { appId, secret } = credentials(cfg);
    if (!appId || !secret) throw new Error('No API keys set');
    if (!cfg.sn) throw new Error('No serial number set');

    const query = Object.keys(params)
      .sort()
      .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`)
      .join('&');
    const timestamp = String(Date.now());
    const nonce = crypto.randomUUID().replace(/-/g, '');
    const signature = await hmacBase64(secret, ['GET', path, query, '', timestamp, nonce].join('\n'));

    const res = await fetch(`${cfg.host}${path}${query ? `?${query}` : ''}`, {
      headers: { 'X-App-Id': appId, 'X-Timestamp': timestamp, 'X-Nonce': nonce, 'X-Signature': signature },
    });
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text.slice(0, 500) };
    }
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}: ${body.message || body.code || body.raw || 'request failed'}`);
      err.status = res.status;
      err.body = body;
      throw err;
    }
    return body;
  }

  const devicePath = (cfg, rest) => `${BASE}/devices/${encodeURIComponent(cfg.sn)}${rest}`;
  const isoDay = (date) => `${date}T00:00:00Z`;

  // Daily solar generation between two dates (YYYY-MM-DD, max 365 days apart).
  async function dailyGeneration(cfg, from, to) {
    const rows = [];
    for (let page = 1; ; page++) {
      const body = await get(cfg, devicePath(cfg, '/history/energy/timeseries'), {
        from: isoDay(from),
        to: isoDay(to),
        interval: 'PT1Day',
        metrics: 'pvGenerationWh',
        page,
        pageSize: 500,
      });
      const items = body?.data?.items ?? [];
      for (const item of items) {
        const wh = item.value ?? item.pvGenerationWh ?? item.metrics?.pvGenerationWh;
        if (item.timestamp && wh != null) rows.push({ date: item.timestamp.slice(0, 10), wh: Number(wh) });
      }
      if (!body?.meta?.hasMore) break;
    }
    return rows;
  }

  S.ecoflowHistory = {
    MAX_DAYS_BACK: 730, // EcoFlow keeps about 2 years

    // Fill the archive from EcoFlow: from the last synced day (or 2 years ago) to today.
    async sync(cfg, onProgress = () => {}) {
      const today = S.dayKey();
      const earliest = S.addDays(today, -this.MAX_DAYS_BACK + 1);
      const last = S.archive.lastDateWith('ecoflow');
      let from = last && last > earliest ? S.addDays(last, -1) : earliest; // re-fetch last day: it may have been partial
      const end = S.addDays(today, 1);
      let count = 0;

      while (from < end) {
        const to = [S.addDays(from, 365), end].sort()[0];
        onProgress(`Fetching ${from} → ${to}…`);
        for (const row of await dailyGeneration(cfg, from, to)) {
          S.archive.recordEcoFlow(row.date, row.wh);
          count++;
        }
        from = to;
      }
      S.archive.save();
      return count;
    },

    // One small request for the Settings test button. Never throws.
    async test(cfg) {
      const yesterday = S.addDays(S.dayKey(), -1);
      try {
        const body = await get(cfg, devicePath(cfg, '/history/energy/summary'), {
          from: isoDay(yesterday),
          to: isoDay(S.dayKey()),
        });
        return { ok: true, message: `Success: yesterday's summary for ${cfg.sn}`, body };
      } catch (err) {
        const hint = err.message === 'Failed to fetch' ? ' (network or CORS: the API may not allow browser requests)' : '';
        return { ok: false, message: err.message + hint, body: err.body ?? null };
      }
    },
  };
})();
