// Protobuf telemetry decoders for EcoFlow inverters over Bluetooth.
// Input is the decrypted payload of one packet from js/ecoflow-webble.js.
// Field numbers come from the public ha-ef-ble schemas
// (https://github.com/rabits/ha-ef-ble, Apache-2.0):
//   STREAM microinverter (BK01/BK02): bk_series.proto DisplayPropertyUpload, floats
//   PowerStream (HW51): wn511_sys.proto inverter_heartbeat, int32 in tenths
// Both devices send only the fields that changed, so callers merge successive
// decodes into one running state (see merge()).
(() => {
  const S = window.Solar;

  const STREAM_FLOATS = {
    361: 'pv1W', 70: 'pv2W',
    380: 'pv1V', 442: 'pv2V',
    381: 'pv1A', 71: 'pv2A',
    616: 'outW', 613: 'gridV', 614: 'gridA', 615: 'gridHz',
  };
  const STREAM_INTS = { 619: 'gridStatus' };
  // Inverter temperature, whole °C. Not in bk_series.proto: field 371 is inv_ntc_temp3 in
  // EcoFlow's shared DisplayPropertyUpload (dev_apl_comm.proto), whose other field numbers
  // all match the STREAM's. Seen on a live BK01 (12 °C on a cool morning). Read loosely so
  // an unexpected encoding is skipped rather than rejecting the packet.
  const STREAM_LOOSE = { 371: 'invTemp' };
  const POWERSTREAM_TENTHS = {
    19: 'pv1W', 24: 'pv2W',
    16: 'pv1V', 21: 'pv2V',
    18: 'pv1A', 23: 'pv2A',
    20: 'pv1Temp', 25: 'pv2Temp',
    38: 'outW', 39: 'invTemp',
  };

  // Walk the top-level protobuf fields. floats: field numbers expected as
  // fixed32 floats; ints: field numbers expected as (int32) varints.
  // loose: varint fields kept when present, skipped (not rejected) if encoded otherwise.
  // all: if given, every top-level field is also recorded there by number (for investigation).
  function scan(payload, floats, ints, loose = {}, all = null) {
    if (!(payload instanceof Uint8Array)) throw new TypeError('Expected a Uint8Array telemetry payload');
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const values = {};
    let pos = 0;
    function skip(n) {
      if (pos + n > payload.length) throw new Error('Truncated telemetry payload');
      pos += n;
    }
    function varint() {
      let result = 0n;
      for (let shift = 0n; shift < 70n; shift += 7n) {
        if (pos >= payload.length) throw new Error('Truncated telemetry varint');
        const byte = payload[pos++];
        if (shift === 63n && byte > 1) throw new Error('Invalid telemetry varint');
        result |= BigInt(byte & 127) << shift;
        if (!(byte & 128)) return result;
      }
      throw new Error('Invalid telemetry varint');
    }
    while (pos < payload.length) {
      const tag = varint();
      const number = Number(tag >> 3n);
      const wire = Number(tag & 7n);
      if (number < 1 || number > 536870911) throw new Error('Invalid telemetry field');
      if ((floats[number] && wire !== 5) || (ints[number] && wire !== 0)) throw new Error('Unexpected telemetry field encoding');
      if (wire === 5) {
        const start = pos;
        skip(4);
        if (all) all[number] = { wire: 'fixed32', float: view.getFloat32(start, true), uint: view.getUint32(start, true) };
        if (floats[number]) {
          const value = view.getFloat32(start, true);
          if (!Number.isFinite(value)) throw new Error('Invalid numerical telemetry value');
          values[floats[number]] = value;
        }
      } else if (wire === 0) {
        const value = varint();
        // int32/enum: negative values are sign-extended to 64 bits on the wire.
        const name = ints[number] || loose[number];
        if (name) values[name] = Number(BigInt.asIntN(64, value));
        if (all) all[number] = { wire: 'varint', int: Number(BigInt.asIntN(64, value)) };
      } else if (wire === 1) {
        const start = pos;
        skip(8);
        if (all) all[number] = { wire: 'fixed64', double: view.getFloat64(start, true) };
      } else if (wire === 2) {
        const length = varint();
        if (length > BigInt(payload.length - pos)) throw new Error('Truncated telemetry payload');
        if (all) all[number] = { wire: 'bytes', length: Number(length) };
        skip(Number(length));
      } else {
        throw new Error('Unsupported telemetry wire type');
      }
    }
    return values;
  }

  // STREAM DisplayPropertyUpload (src 0x02, cmd 0xFE/0x15).
  const decode = (payload) => scan(payload, STREAM_FLOATS, STREAM_INTS, STREAM_LOOSE);
  // Every top-level field by number, named where known: { 361: { wire, float, uint, name }, ... }.
  const NAMES = { ...STREAM_FLOATS, ...STREAM_INTS, ...STREAM_LOOSE };
  function fields(payload) {
    const all = {};
    scan(payload, {}, {}, {}, all);
    for (const [n, f] of Object.entries(all)) f.name = NAMES[n] || null;
    return all;
  }

  // PowerStream inverter_heartbeat (src 0x35, cmd 0x14/0x01): tenths → units.
  function decodePowerStream(payload) {
    const raw = scan(payload, {}, POWERSTREAM_TENTHS);
    return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v / 10]));
  }

  const merge = (state, update) => ({ ...state, ...update });

  const required = ['pv1W', 'pv2W', 'pv1V', 'pv2V', 'pv1A', 'pv2A', 'outW'];
  const optional = ['pv1Temp', 'pv2Temp', 'invTemp'];
  const complete = (values) => required.every((key) => Number.isFinite(values?.[key]));

  function sample(values, ts = Date.now()) {
    if (!complete(values)) {
      throw new Error('Incomplete inverter telemetry; waiting for both panel inputs and grid output');
    }
    return {
      ts,
      ...Object.fromEntries(required.map((key) => [key, values[key]])),
      ...Object.fromEntries(optional.map((key) => [key, Number.isFinite(values[key]) ? values[key] : null])),
    };
  }

  S.streamTelemetry = { decode, decodePowerStream, merge, complete, sample, fields };
})();
