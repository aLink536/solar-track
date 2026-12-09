// Direct Web Bluetooth link to an EcoFlow inverter: no cloud, no Home Assistant.
// A browser port of the read-only parts of ha-ef-ble's connection handshake
// (https://github.com/rabits/ha-ef-ble, Apache-2.0):
//   1. ECDH (secp160r1) public-key exchange          → temporary AES key + IV
//   2. key-info request: device sends srand + seed    → session key (MD5 over keydata table)
//   3. auth status (0x35/0x89), then auth (0x35/0x86) with MD5(userId + serial)
//   4. the inverter streams encrypted telemetry packets, decoded in ecoflow-stream-telemetry.js
// Supports the STREAM microinverter (BK01/BK02, "EF-BK…") and PowerStream (HW51, "EF-HW…").
// Nothing is ever written to the inverter beyond the handshake and status requests.
(() => {
  const S = window.Solar;

  // ---------- Byte helpers ----------
  const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  const fromHex = (str) => Uint8Array.from(str.match(/../g) || [], (h) => parseInt(h, 16));
  const concat = (...parts) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let pos = 0;
    for (const p of parts) out.set(p, pos), (pos += p.length);
    return out;
  };
  const ascii = (str) => Uint8Array.from(str, (c) => c.charCodeAt(0) & 0xff);

  // ---------- CRCs (crc8: poly 0x07; crc16: CRC-16/ARC) ----------
  const CRC8 = new Uint8Array(256);
  const CRC16 = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c8 = i;
    let c16 = i;
    for (let j = 0; j < 8; j++) {
      c8 = c8 & 0x80 ? ((c8 << 1) ^ 0x07) & 0xff : (c8 << 1) & 0xff;
      c16 = c16 & 1 ? (c16 >>> 1) ^ 0xa001 : c16 >>> 1;
    }
    CRC8[i] = c8;
    CRC16[i] = c16;
  }
  const crc8 = (data) => data.reduce((crc, b) => CRC8[crc ^ b], 0);
  const crc16 = (data) => data.reduce((crc, b) => CRC16[(crc ^ b) & 0xff] ^ (crc >>> 8), 0);

  // ---------- MD5 (not in Web Crypto) ----------
  const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0);
  const MD5_R = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  function md5(bytes) {
    const n = (((bytes.length + 8) >> 6) + 1) * 64;
    const m = new Uint8Array(n);
    m.set(bytes);
    m[bytes.length] = 0x80;
    const dv = new DataView(m.buffer);
    dv.setUint32(n - 8, (bytes.length * 8) >>> 0, true);
    dv.setUint32(n - 4, Math.floor((bytes.length * 8) / 2 ** 32), true);
    const h = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476];
    for (let off = 0; off < n; off += 64) {
      let [a, b, c, d] = h;
      for (let i = 0; i < 64; i++) {
        let f, g;
        if (i < 16) (f = (b & c) | (~b & d)), (g = i);
        else if (i < 32) (f = (d & b) | (~d & c)), (g = (5 * i + 1) % 16);
        else if (i < 48) (f = b ^ c ^ d), (g = (3 * i + 5) % 16);
        else (f = c ^ (b | ~d)), (g = (7 * i) % 16);
        f = (f + a + MD5_K[i] + dv.getUint32(off + g * 4, true)) | 0;
        const s = MD5_R[(i >> 4) * 4 + (i & 3)];
        a = d;
        d = c;
        c = b;
        b = (b + ((f << s) | (f >>> (32 - s)))) | 0;
      }
      h[0] = (h[0] + a) | 0;
      h[1] = (h[1] + b) | 0;
      h[2] = (h[2] + c) | 0;
      h[3] = (h[3] + d) | 0;
    }
    const out = new DataView(new ArrayBuffer(16));
    h.forEach((v, i) => out.setUint32(i * 4, v, true));
    return new Uint8Array(out.buffer);
  }

  // ---------- secp160r1 ECDH (not in Web Crypto) ----------
  const P = 0xffffffffffffffffffffffffffffffff7fffffffn;
  const A = P - 3n;
  const B = 0x1c97befc54bd7a8b65acf89f81d4d4adc565fa45n;
  const N = 0x0100000000000000000001f4c8f927aed3ca752257n;
  const G = [0x4a96b5688ef573284664698968c38bb913cbfc82n, 0x23a628553168947d59dcc912042351377ac5fb32n];
  const mod = (x) => ((x % P) + P) % P;
  function inv(x) {
    let [r, result, e] = [mod(x), 1n, P - 2n];
    for (; e > 0n; e >>= 1n, r = (r * r) % P) if (e & 1n) result = (result * r) % P;
    return result;
  }
  function add(p, q) {
    if (!p) return q;
    if (!q) return p;
    if (p[0] === q[0] && mod(p[1] + q[1]) === 0n) return null;
    const l = p[0] === q[0] ? mod((3n * p[0] * p[0] + A) * inv(2n * p[1])) : mod((q[1] - p[1]) * inv(q[0] - p[0]));
    const x = mod(l * l - p[0] - q[0]);
    return [x, mod(l * (p[0] - x) - p[1])];
  }
  function mul(k, point) {
    let result = null;
    for (let addend = point; k > 0n; k >>= 1n, addend = add(addend, addend)) if (k & 1n) result = add(result, addend);
    return result;
  }
  const toBytes20 = (x) => fromHex(x.toString(16).padStart(40, '0'));
  const toBig = (bytes) => BigInt('0x' + (hex(bytes) || '0'));
  const onCurve = ([x, y]) => x < P && y < P && mod(y * y - (x * x * x + A * x + B)) === 0n;
  function randomScalar() {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return (toBig(bytes) % (N - 1n)) + 1n;
  }
  const publicKey = (priv) => {
    const [x, y] = mul(priv, G);
    return concat(toBytes20(x), toBytes20(y));
  };
  function sharedSecret(priv, peer) {
    const point = [toBig(peer.subarray(0, 20)), toBig(peer.subarray(20, 40))];
    if (!onCurve(point)) throw new Error('Inverter sent an invalid public key');
    return toBytes20(mul(priv, point)[0]);
  }

  // ---------- AES-128-CBC (Web Crypto), each frame encrypted with the same IV ----------
  const keyCache = new Map();
  function aesKey(raw) {
    const id = hex(raw);
    if (!keyCache.has(id)) keyCache.set(id, crypto.subtle.importKey('raw', raw, 'AES-CBC', false, ['encrypt', 'decrypt']));
    return keyCache.get(id);
  }
  const aesEncrypt = async (key, iv, data) =>
    new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, await aesKey(key), data));
  // Like the firmware: decrypt whole blocks only, strip PKCS#7 padding when valid.
  // Web Crypto insists on valid padding, so append a block that decrypts to a full pad block.
  async function aesDecrypt(key, iv, data) {
    const aligned = data.length - (data.length % 16);
    if (!aligned) return data;
    const k = await aesKey(key);
    const last = data.slice(aligned - 16, aligned);
    const padBlock = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: last }, k, new Uint8Array(16).fill(16)));
    const plain = new Uint8Array(
      await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, k, concat(data.subarray(0, aligned), padBlock.subarray(0, 16))),
    );
    const pad = plain[plain.length - 1];
    const valid = pad >= 1 && pad <= 16 && plain.subarray(plain.length - pad).every((b) => b === pad);
    return valid ? plain.subarray(0, plain.length - pad) : plain;
  }

  // ---------- Session key table (js/ecoflow-keydata.js) ----------
  let keydata = null;
  function sessionKey(seed, srand) {
    keydata ??= Uint8Array.from(atob(S.ecoflowKeydata), (c) => c.charCodeAt(0));
    const pos = seed[0] * 0x10 + ((seed[1] - 1) & 0xff) * 0x100;
    if (pos + 16 > keydata.length) throw new Error('Inverter sent an unknown key seed');
    return md5(concat(keydata.subarray(pos, pos + 16), srand.subarray(0, 16)));
  }

  // ---------- Framing ----------
  // Outer frame: 5A 5A | type<<4 | 01 | len (LE, incl. CRC) | payload | CRC16 (LE).
  // Type 0 = plaintext handshake command, 1 = encrypted protocol packet.
  function frame(type, payload) {
    const head = concat(Uint8Array.of(0x5a, 0x5a, type << 4, 0x01, (payload.length + 2) & 0xff, (payload.length + 2) >> 8), payload);
    const crc = crc16(head);
    return concat(head, Uint8Array.of(crc & 0xff, crc >> 8));
  }

  // Inner packet (V3): AA | ver | len | crc8 | 0D | seq×4 | 00 00 | src dst dsrc ddst cmdSet cmdId | payload | CRC16.
  function encodePacket({ src, dst, cmdSet, cmdId, payload = new Uint8Array(0), version = 3 }) {
    const head = Uint8Array.of(0xaa, version, payload.length & 0xff, payload.length >> 8);
    const body = concat(head, Uint8Array.of(crc8(head), 0x0d, 0, 0, 0, 0, 0, 0, src, dst, 1, 1, cmdSet, cmdId), payload);
    const crc = crc16(body);
    return concat(body, Uint8Array.of(crc & 0xff, crc >> 8));
  }

  function parsePacket(d) {
    if (d.length < 5 || d[0] !== 0xaa || d[1] === 4) return null; // V4 is not used by these inverters
    const version = d[1] & 0x0f;
    const sentinel = (d[1] & 0x10) !== 0;
    if ((version === 2 && d.length < 18) || (version === 3 && d.length < 20) || (version !== 2 && version !== 3)) return null;
    const endsBB = d[d.length - 2] === 0xbb && d[d.length - 1] === 0xbb;
    if (!sentinel && !endsBB && crc16(d.subarray(0, -2)) !== (d[d.length - 2] | (d[d.length - 1] << 8))) return null;
    if (crc8(d.subarray(0, 4)) !== d[4]) return null;
    const length = d[2] | (d[3] << 8);
    const start = version === 2 ? 16 : 18;
    let payload = d.slice(start, start + length);
    // Devices XOR the payload with the first sequence byte.
    if (d[6]) payload = payload.map((b) => b ^ d[6]);
    if (sentinel && payload.length >= 2 && payload[payload.length - 2] === 0xbb && payload[payload.length - 1] === 0xbb) payload = payload.subarray(0, -2);
    return { src: d[12], dst: d[13], cmdSet: d[start - 2], cmdId: d[start - 1], payload };
  }

  const AUTH_ERRORS = {
    1: 'Inverter needs a token refresh: reopen it in the EcoFlow app',
    2: 'Inverter internal error',
    3: 'Inverter is bound to a different EcoFlow account',
    4: 'Bind the inverter in the EcoFlow app first',
    5: 'Inverter rejected the login data',
    6: 'Wrong EcoFlow user ID or serial number',
    7: 'Too many devices connected to the inverter: close the EcoFlow app and try again',
  };
  class AuthError extends Error {}

  // ---------- Handshake + packet stream for one GATT connection ----------
  class Session {
    constructor({ write, userId, sn, onPacket, privateKey, timeoutMs = 20000 }) {
      Object.assign(this, { write, userId, sn, onPacket, privateKey, timeoutMs });
      this.buf = new Uint8Array(0);
      this.queue = Promise.resolve();
      this.stage = 'idle';
    }

    start() {
      this.done = new Promise((resolve, reject) => Object.assign(this, { resolve, reject }));
      this.done.catch(() => {});
      this.priv = this.privateKey ?? randomScalar();
      this.setStage('pubkey');
      this.enqueue(() => this.write(frame(0, concat(Uint8Array.of(1, 0), publicKey(this.priv)))));
      return this.done;
    }

    receive(chunk) {
      this.enqueue(() => this.onChunk(chunk));
    }

    close() {
      clearTimeout(this.timer);
      if (this.stage !== 'live') this.fail(new Error('Bluetooth link closed during login'));
      this.stage = 'closed';
    }

    // Keep-alive used by PowerStream: it reports while the app keeps asking.
    sendStatus() {
      return this.enqueue(() => this.sendPacket(0x89));
    }

    enqueue(job) {
      this.queue = this.queue.then(job).catch((err) => {
        if (this.stage === 'live') console.warn('[solar-track] Bluetooth packet skipped:', err);
        else this.fail(err);
      });
      return this.queue;
    }

    setStage(stage) {
      this.stage = stage;
      clearTimeout(this.timer);
      if (stage !== 'live' && stage !== 'failed' && stage !== 'closed') {
        this.timer = setTimeout(() => this.fail(new Error(`Inverter did not answer (${stage} step timed out)`)), this.timeoutMs);
      }
    }

    fail(err) {
      if (this.stage === 'failed' || this.stage === 'live' || this.stage === 'closed') return;
      this.setStage('failed');
      this.reject?.(err);
    }

    async sendPacket(cmdId, payload) {
      const packet = encodePacket({ src: 0x21, dst: 0x35, cmdSet: 0x35, cmdId, payload });
      await this.write(frame(1, await aesEncrypt(this.key, this.iv, packet)));
    }

    async onChunk(chunk) {
      this.buf = concat(this.buf, chunk);
      for (const f of this.frames()) await this.onFrame(f);
    }

    // Split the byte stream into CRC-valid outer frames, keeping any partial tail.
    frames() {
      const out = [];
      let d = this.buf;
      const prefixAt = (from) => {
        for (let i = from; i < d.length - 1; i++) if (d[i] === 0x5a && d[i + 1] === 0x5a) return i;
        return -1;
      };
      while (d.length) {
        const start = prefixAt(0);
        if (start < 0) {
          d = d[d.length - 1] === 0x5a ? d.subarray(d.length - 1) : d.subarray(d.length);
          break;
        }
        d = d.subarray(start);
        if (d.length < 8) break;
        const end = 6 + (d[4] | (d[5] << 8));
        if (end < 8 || end > 10006) {
          d = d.subarray(2);
          continue;
        }
        if (end > d.length) {
          const next = prefixAt(2);
          if (next < 0) break;
          d = d.subarray(next);
          continue;
        }
        if (crc16(d.subarray(0, end - 2)) !== (d[end - 2] | (d[end - 1] << 8))) {
          d = d.subarray(2);
          continue;
        }
        out.push({ type: d[2] >> 4, payload: d.slice(6, end - 2) });
        d = d.subarray(end);
      }
      this.buf = d.slice();
      return out;
    }

    async onFrame({ type, payload }) {
      if (this.stage === 'pubkey') {
        if (type !== 0 || payload[0] !== 1 || payload.length < 43) return;
        if (payload[2] !== 0) throw new Error(`Unsupported inverter key type ${payload[2]}`);
        const shared = sharedSecret(this.priv, payload.subarray(3, 43));
        this.key = shared.subarray(0, 16);
        this.iv = md5(shared);
        this.setStage('keyinfo');
        await this.write(frame(0, Uint8Array.of(2)));
        return;
      }
      if (this.stage === 'keyinfo') {
        if (type !== 0 || payload[0] !== 2 || payload.length < 33) return;
        const data = await aesDecrypt(this.key, this.iv, payload.subarray(1));
        this.key = sessionKey(data.subarray(16, 18), data.subarray(0, 16));
        this.setStage('status');
        await this.sendPacket(0x89);
        return;
      }
      // Handshake replies are sometimes repeated; only encrypted frames matter now.
      if (type === 0 || !['status', 'auth', 'live'].includes(this.stage)) return;
      const packet = parsePacket(await aesDecrypt(this.key, this.iv, payload));
      if (!packet) return;

      if (packet.src === 0x35 && packet.cmdSet === 0x35) {
        if (this.stage === 'status') {
          this.setStage('auth');
          const token = hex(md5(ascii(this.userId + this.sn))).toUpperCase();
          await this.sendPacket(0x86, ascii(token));
        } else if (this.stage === 'auth' && packet.cmdId === 0x86) {
          const code = packet.payload.length === 1 ? packet.payload[0] : -1;
          if (code !== 0) throw new AuthError(AUTH_ERRORS[code] || `Inverter refused the login (${hex(packet.payload)})`);
          this.authenticated();
        }
        return;
      }
      // Some firmware skips the auth reply and simply starts streaming.
      if (this.stage === 'auth') this.authenticated();
      if (this.stage === 'live') this.onPacket(packet);
    }

    authenticated() {
      this.setStage('live');
      this.resolve();
    }
  }

  // ---------- Device profiles ----------
  const PROFILES = {
    stream: {
      label: 'STREAM microinverter',
      match: (p) => p.src === 0x02 && p.cmdSet === 0xfe && p.cmdId === 0x15,
      decode: (payload) => S.streamTelemetry.decode(payload),
    },
    powerstream: {
      label: 'PowerStream',
      heartbeatMs: 30000,
      match: (p) => p.src === 0x35 && p.cmdSet === 0x14 && p.cmdId === 0x01,
      decode: (payload) => S.streamTelemetry.decodePowerStream(payload),
    },
  };
  function profileFor(sn, name = '') {
    if (/^HW51/i.test(sn) || /^EF-HW/i.test(name)) return 'powerstream';
    if (/^BK0[12]/i.test(sn) || /^EF-BK/i.test(name)) return 'stream';
    throw new Error('Unsupported inverter: serial should start with BK01, BK02 or HW51');
  }

  // ---------- GATT ----------
  const uuid16 = (n) => `0000000${n}-0000-1000-8000-00805f9b34fb`;
  const TRANSPORTS = [
    { service: uuid16(1), write: uuid16(2), notify: uuid16(3) },
    {
      service: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
      write: '6e400002-b5a3-f393-e0a9-e50e24dcca9e',
      notify: '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
    },
  ];
  const FILTERS = [{ namePrefix: 'EF-BK' }, { namePrefix: 'EF-HW' }];

  async function characteristics(server) {
    for (const t of TRANSPORTS) {
      try {
        const service = await server.getPrimaryService(t.service);
        return { write: await service.getCharacteristic(t.write), notify: await service.getCharacteristic(t.notify) };
      } catch (err) {
        if (err.name !== 'NotFoundError') throw err;
      }
    }
    throw new Error('Inverter does not expose the EcoFlow Bluetooth service');
  }
  const writer = (char) => (bytes) =>
    char.properties?.write === false && char.writeValueWithoutResponse
      ? char.writeValueWithoutResponse(bytes)
      : (char.writeValueWithResponse || char.writeValue).call(char, bytes);

  // ---------- Live connection manager ----------
  const state = { status: 'idle', message: 'Not connected', device: null, profile: null, values: {}, updatedAt: null };
  const listeners = new Set();
  let link = null;

  function setStatus(status, message) {
    Object.assign(state, { status, message });
    for (const fn of listeners) fn(snapshot());
  }
  const snapshot = () => ({ ...state, values: { ...state.values } });

  function credentials(cfg) {
    const userId = String(cfg.efUserId || '').trim();
    const sn = String(cfg.bleSn || cfg.sn || '').trim().toUpperCase();
    if (!/^\d+$/.test(userId)) throw new Error('Add your EcoFlow user ID (numbers only) in Settings → Bluetooth');
    if (!/^[A-Z0-9]{8,}$/.test(sn)) throw new Error('Add the inverter serial number in Settings → Bluetooth');
    return { userId, sn };
  }

  async function open(device, cfg, { privateKey } = {}) {
    const { userId, sn } = credentials(cfg);
    const profile = profileFor(sn, device.name);
    if (link && link.device !== device) disconnect();
    const l = link?.device === device ? link : { device, retries: 0 };
    clearTimeout(l.retryTimer);
    clearInterval(l.heartbeat);
    Object.assign(l, { cfg, closed: false, retryTimer: null, privateKey: privateKey ?? l.privateKey });
    link = l;
    if (!l.onDisconnect) {
      l.onDisconnect = () => lost(l);
      device.addEventListener('gattserverdisconnected', l.onDisconnect);
    }
    const name = device.name || 'inverter';
    if (state.profile !== profile) state.values = {};
    Object.assign(state, { device: name, profile });
    setStatus('connecting', `Connecting to ${name}…`);
    try {
      const server = device.gatt.connected ? device.gatt : await device.gatt.connect();
      const { write, notify } = await characteristics(server);
      l.session?.close();
      const session = (l.session = new Session({
        write: writer(write),
        userId,
        sn,
        privateKey: l.privateKey,
        onPacket: (packet) => received(l, packet),
      }));
      if (l.onValue) notify.removeEventListener('characteristicvaluechanged', l.onValue);
      l.onValue = (e) => {
        const v = e.target.value;
        session.receive(new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice());
      };
      notify.addEventListener('characteristicvaluechanged', l.onValue);
      await notify.startNotifications();
      setStatus('authenticating', `Logging in to ${name}…`);
      await session.start();
      l.retries = 0;
      if (PROFILES[profile].heartbeatMs) l.heartbeat = setInterval(() => session.sendStatus(), PROFILES[profile].heartbeatMs);
      setStatus('live', `Connected to ${name}: waiting for readings`);
    } catch (err) {
      if (link !== l || l.closed) throw err;
      if (l.retryTimer) throw err; // already lost and rescheduled
      setStatus('error', err.message);
      if (err instanceof AuthError) l.closed = true; // retrying the same credentials cannot work
      // Drop the link; the disconnect event (or lost() directly) schedules a retry.
      if (device.gatt.connected) device.gatt.disconnect();
      else if (!l.retryTimer) lost(l, err);
      throw err;
    }
  }

  function received(l, packet) {
    if (link !== l) return;
    const profile = PROFILES[state.profile];
    if (!profile.match(packet)) return;
    const wasComplete = S.streamTelemetry.complete(state.values);
    state.values = S.streamTelemetry.merge(state.values, profile.decode(packet.payload));
    state.updatedAt = Date.now();
    if (!wasComplete && S.streamTelemetry.complete(state.values)) setStatus('live', `Receiving readings from ${state.device}`);
    if (state.profile === 'stream') recordFields(packet.payload);
  }

  // Debugging aid: latest value of every STREAM field number, known or not, for
  // Solar.ecoflowWebBLE.fields() in DevTools. Nothing is logged.
  const seenFields = {};
  function recordFields(payload) {
    try {
      for (const [number, field] of Object.entries(S.streamTelemetry.fields(payload))) {
        seenFields[number] = { ...field, at: new Date().toLocaleTimeString() };
      }
    } catch {}
  }

  // GATT dropped: retry with back-off (5 s → 60 s) until the user disconnects.
  function lost(l, err) {
    clearInterval(l.heartbeat);
    if (link !== l || l.closed || l.retryTimer) return;
    const delay = Math.min(60000, 5000 * 2 ** l.retries++);
    const why = err ? `${err.message}. ` : 'Bluetooth link lost: ';
    setStatus('reconnecting', `${why}Retrying in ${Math.round(delay / 1000)} s`);
    l.retryTimer = setTimeout(() => {
      l.retryTimer = null;
      open(l.device, l.cfg).catch(() => {});
    }, delay);
    l.session?.close();
  }

  function disconnect() {
    const l = link;
    link = null;
    if (!l) return;
    l.closed = true;
    clearTimeout(l.retryTimer);
    clearInterval(l.heartbeat);
    l.session?.close();
    if (l.onDisconnect) l.device.removeEventListener('gattserverdisconnected', l.onDisconnect);
    if (l.device.gatt?.connected) l.device.gatt.disconnect();
    setStatus('idle', 'Disconnected');
  }

  // Needs a user gesture: opens the browser's device chooser.
  async function connect(cfg, bluetooth = globalThis.navigator?.bluetooth, options) {
    credentials(cfg);
    if (!bluetooth?.requestDevice) {
      throw new Error('Web Bluetooth is unavailable: use Chrome or Edge, served from localhost or HTTPS');
    }
    const device = await bluetooth.requestDevice({ filters: FILTERS, optionalServices: TRANSPORTS.map((t) => t.service) });
    await open(device, cfg, options);
    return snapshot();
  }

  // Page load: reconnect silently to an inverter this site was already allowed to use
  // (only where the browser supports getDevices()).
  async function resume(cfg, bluetooth = globalThis.navigator?.bluetooth) {
    if (link || !bluetooth?.getDevices) return false;
    try {
      credentials(cfg);
      const device = (await bluetooth.getDevices()).find((d) => FILTERS.some((f) => d.name?.startsWith(f.namePrefix)));
      if (!device) return false;
      await open(device, cfg);
      return true;
    } catch (err) {
      console.warn('[solar-track] Bluetooth resume:', err);
      return false;
    }
  }

  function read(cfg) {
    const maxAge = Math.max(120, 3 * (Number(cfg.pollSeconds) || 30)) * 1000;
    const fresh = state.updatedAt && Date.now() - state.updatedAt < maxAge;
    if (fresh && S.streamTelemetry.complete(state.values)) return S.streamTelemetry.sample(state.values);
    // quiet: an expected wait (not connected yet, logging in, first reading), not a failure.
    const fail = (message, quiet = false) => Object.assign(new Error(message), { quiet });
    if (state.status === 'live') {
      throw state.updatedAt ? fail('No Bluetooth readings for a few minutes') : fail('Bluetooth connected: waiting for the first full reading', true);
    }
    if (state.status === 'idle') throw fail('Bluetooth: press “Connect inverter” to start', true);
    throw fail(state.message, ['connecting', 'authenticating'].includes(state.status));
  }

  // Settings test: connect (or reuse the link) and wait for a full reading.
  async function test(cfg, bluetooth, waitMs = 30000) {
    try {
      if (state.status !== 'live') await connect(cfg, bluetooth);
      const until = Date.now() + waitMs;
      while (!S.streamTelemetry.complete(state.values) && Date.now() < until && state.status === 'live') {
        await new Promise((r) => setTimeout(r, 250));
      }
      if (!S.streamTelemetry.complete(state.values)) {
        return { ok: false, message: 'Logged in, but no full reading yet (panels may be dark)', body: state.values };
      }
      return { ok: true, message: `Live readings from ${state.device}`, body: S.streamTelemetry.sample(state.values) };
    } catch (err) {
      return { ok: false, message: err.name === 'NotFoundError' ? 'No inverter selected or found. Check range and try again.' : err.message };
    }
  }

  S.ecoflowWebBLE = {
    connect,
    resume,
    disconnect,
    read,
    test,
    status: snapshot,
    fields: () => structuredClone(seenFields),
    onStatus(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    // Internals, exposed for tests and debugging.
    _internal: { md5, crc8, crc16, publicKey, sharedSecret, sessionKey, aesEncrypt, aesDecrypt, frame, encodePacket, parsePacket, Session, hex, fromHex },
  };
})();
