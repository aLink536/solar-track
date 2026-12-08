// EcoFlow IoT Open API client: signs requests in the browser with Web Crypto.
// Docs: https://developer.ecoflow.com
(() => {
  const S = window.Solar;
  const enc = new TextEncoder();

  async function hmacSha256Hex(secret, message) {
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
    return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  // Sign string = sorted query params, then accessKey, nonce and timestamp.
  async function signedHeaders(cfg, params) {
    const nonce = String(Math.floor(100000 + Math.random() * 900000));
    const timestamp = String(Date.now());
    const parts = Object.keys(params).sort().map((k) => `${k}=${params[k]}`);
    parts.push(`accessKey=${cfg.accessKey}`, `nonce=${nonce}`, `timestamp=${timestamp}`);
    return { accessKey: cfg.accessKey, nonce, timestamp, sign: await hmacSha256Hex(cfg.secretKey, parts.join('&')) };
  }

  async function fetchQuota(cfg) {
    const params = { sn: cfg.sn };
    const url = `${cfg.host}/iot-open/sign/device/quota/all?sn=${encodeURIComponent(cfg.sn)}`;
    const res = await fetch(url, { headers: await signedHeaders(cfg, params) });
    const body = await res.json();
    if (body.code !== '0') throw new Error(`EcoFlow ${body.code}: ${body.message}`);
    S.ecoflow.lastRaw = body.data; // inspect in DevTools: Solar.ecoflow.lastRaw
    return body.data;
  }

  // PowerStream reports most values in tenths. Key names can vary by firmware:
  // if a value shows "–", check Solar.ecoflow.lastRaw in the console and add the key here.
  const FIELDS = {
    pv1W: ['20_1.pv1InputWatts', 'pv1InputWatts'],
    pv2W: ['20_1.pv2InputWatts', 'pv2InputWatts'],
    pv1V: ['20_1.pv1InputVolt', 'pv1InputVolt'],
    pv2V: ['20_1.pv2InputVolt', 'pv2InputVolt'],
    pv1A: ['20_1.pv1InputCur', 'pv1InputCur'],
    pv2A: ['20_1.pv2InputCur', 'pv2InputCur'],
    pv1Temp: ['20_1.pv1Temp', 'pv1Temp'],
    pv2Temp: ['20_1.pv2Temp', 'pv2Temp'],
    outW: ['20_1.invOutputWatts', 'invOutputWatts'],
    invTemp: ['20_1.invTemp', 'invTemp'],
  };
  const SCALE = 10;

  function normalise(raw) {
    const sample = { ts: Date.now() };
    for (const [field, keys] of Object.entries(FIELDS)) {
      const key = keys.find((k) => raw[k] != null);
      sample[field] = key ? Number(raw[key]) / SCALE : null;
    }
    return sample;
  }

  S.ecoflow = {
    lastRaw: null,
    async read(cfg) {
      return normalise(await fetchQuota(cfg));
    },
  };
})();
