"""Generate reference vectors for js/ecoflow-webble.js from ha-ef-ble's own code.

Usage (needs: pip install ecdsa pycryptodome protobuf):
  python gen_ecoflow_ble_vectors.py /path/to/ha-ef-ble > ecoflow-ble-vectors.json

Plays the device side of the BLE handshake with fixed keys, using ha-ef-ble's
packet/encryption classes, so the JS port can be checked byte-for-byte.
"""
import asyncio, hashlib, importlib.util, json, sys, types
from pathlib import Path

eflib = Path(sys.argv[1]) / "custom_components/ef_ble/eflib"
pkg = types.ModuleType("ef"); pkg.__path__ = [str(eflib)]; sys.modules["ef"] = pkg
pbpkg = types.ModuleType("ef.pb"); pbpkg.__path__ = [str(eflib / "pb")]; sys.modules["ef.pb"] = pbpkg

def load(name):
    spec = importlib.util.spec_from_file_location(f"ef.{name}", eflib / f"{name.replace('.', '/')}.py")
    mod = importlib.util.module_from_spec(spec); sys.modules[f"ef.{name}"] = mod
    spec.loader.exec_module(mod); return mod

crc = load("crc"); encpacket = load("encpacket"); packet = load("packet"); keydata = load("keydata")
encryption = load("encryption"); fa = load("frame_assembler")
bk = load("pb.bk_series_pb2"); wn = load("pb.wn511_sys_pb2")

import ecdsa
Packet = packet.Packet
curve = ecdsa.SECP160r1
APP_PRIV = 0x1234567890ABCDEF1234567890ABCDEF12345678
DEV_PRIV = 0x0FEDCBA9876543210FEDCBA9876543210FEDCBA9
USER_ID, SN = "1234567890123456789", "BK01ZEH4ZE6H0001"
SRAND = bytes(range(0x10, 0x20)); SEED = bytes([0x21, 0x05])

async def main():
    app = ecdsa.SigningKey.from_secret_exponent(APP_PRIV, curve=curve)
    dev = ecdsa.SigningKey.from_secret_exponent(DEV_PRIV, curve=curve)
    app_pub = app.get_verifying_key().to_string(); dev_pub = dev.get_verifying_key().to_string()
    simple = fa.SimplePacketAssembler.encode
    shared = ecdsa.ECDH(curve, app, dev.get_verifying_key()).generate_sharedsecret_bytes()
    iv = hashlib.md5(shared).digest()
    t7 = encryption.Type7Encryption(shared[:16], iv)
    key_info = await t7.encrypt(SRAND + SEED)

    pos = SEED[0] * 0x10 + ((SEED[1] - 1) & 0xFF) * 0x100
    session_key = hashlib.md5(keydata.get8bytes(pos) + keydata.get8bytes(pos + 8) + SRAND).digest()
    asm = fa.EncPacketAssembler(encryption.Type7Encryption(session_key, iv))
    token = "".join(f"{c:02X}" for c in hashlib.md5((USER_ID + SN).encode()).digest()).encode()

    def xored(p, seq0):
        return bytes(c ^ seq0 for c in p)
    stream = bk.DisplayPropertyUpload(pow_get_pv=212.5, pow_get_pv2=0.0, plug_in_info_pv_vol=36.5,
        plug_in_info_pv_amp=5.75, plug_in_info_pv2_vol=0.25, plug_in_info_pv2_amp=0.0,
        grid_connection_power=198.0, grid_connection_vol=241.5, grid_connection_freq=50.0,
        grid_connection_sta=3).SerializeToString()
    stream_update = bk.DisplayPropertyUpload(pow_get_pv=180.0, grid_connection_power=170.5).SerializeToString()
    hb = wn.inverter_heartbeat(pv1_input_watts=2125, pv1_input_volt=365, pv1_input_cur=58, pv1_temp=-35,
        pv2_input_watts=1010, pv2_input_volt=341, pv2_input_cur=29, pv2_temp=412,
        inv_output_watts=2950, inv_temp=455).SerializeToString()

    data_stream = await asm.encode(Packet(0x02, 0x21, 0xFE, 0x15, xored(stream, 0x5C), 1, 1, 0x03, b"\x5c\x01\x00\x00"))
    out = {
        "appPriv": f"{APP_PRIV:040x}", "userId": USER_ID, "sn": SN,
        "appPub": app_pub.hex(), "shared": shared.hex(), "iv": iv.hex(), "sessionKey": session_key.hex(),
        "sent": [
            simple(b"\x01\x00" + app_pub).hex(),
            simple(b"\x02").hex(),
            (await asm.encode(Packet(0x21, 0x35, 0x35, 0x89, b"", 1, 1, 0x03))).hex(),
            (await asm.encode(Packet(0x21, 0x35, 0x35, 0x86, token, 1, 1, 0x03))).hex(),
        ],
        "replies": [
            simple(b"\x01\x00\x00" + dev_pub).hex(),
            simple(b"\x02" + key_info).hex(),
            (await asm.encode(Packet(0x35, 0x21, 0x35, 0x89, b"\x00", 1, 1, 0x03))).hex(),
            (await asm.encode(Packet(0x35, 0x21, 0x35, 0x86, b"\x00", 1, 1, 0x03))).hex(),
        ],
        "authRejected": (await asm.encode(Packet(0x35, 0x21, 0x35, 0x86, b"\x06", 1, 1, 0x03))).hex(),
        "streamData": data_stream.hex(),
        "streamUpdate": (await asm.encode(Packet(0x02, 0x21, 0xFE, 0x15, stream_update, 1, 1, 0x03))).hex(),
        "powerstreamData": (await asm.encode(Packet(0x35, 0x21, 0x14, 0x01, xored(hb, 0x11), 1, 1, 0x03, b"\x11\x00\x00\x00"))).hex(),
    }
    # Sanity: ha-ef-ble decodes its own frames.
    dec = await fa.EncPacketAssembler(encryption.Type7Encryption(session_key, iv)).reassemble(data_stream)
    assert Packet.from_bytes(dec[0], xor_payload=True).payload == stream
    json.dump(out, sys.stdout, indent=1); print()

asyncio.run(main())
