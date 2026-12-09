"""
Auto-select the right board on upload.

Both LOLIN boards show up with the same USB vendor ID, so Windows cannot tell
them apart. On `pio run -t upload` this script asks every Espressif USB port
which chip it is (esptool chip_id) and:
  - uploads the c3 build to the ESP32-C3 port and the s3 build to the ESP32-S3 port;
  - skips an environment whose board is not connected (no error).
An explicit upload_port (platformio.ini or --upload-port) is always respected.
"""
import json
import os
import re
import subprocess
import time

from SCons.Script import COMMAND_LINE_TARGETS  # noqa: F401

Import("env")  # noqa: F821

ESPRESSIF_VID = 0x303A
CACHE_SECONDS = 120


def _log(msg):
    print("[slip] " + msg)


def _esptool():
    pkg = env.PioPlatform().get_package_dir("tool-esptoolpy") or ""  # noqa: F821
    return os.path.join(pkg, "esptool.py")


def _probe(port):
    cmd = [env.subst("$PYTHONEXE"), _esptool(), "--port", port,  # noqa: F821
           "--before", "default_reset", "--after", "hard_reset", "chip_id"]
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=25).stdout
    except Exception as exc:  # noqa: BLE001
        _log("could not probe %s: %s" % (port, exc))
        return None
    m = re.search(r"Chip is (ESP32-[A-Z0-9]+)", out) or re.search(r"Detecting chip type\.*\s*(ESP32-[A-Z0-9]+)", out)
    return m.group(1).replace("-", "").lower() if m else None  # "esp32c3" / "esp32s3"


def _chip_map():
    cache_file = os.path.join(env.subst("$PROJECT_DIR"), ".pio", "slip_ports.json")  # noqa: F821
    try:
        with open(cache_file) as fh:
            cache = json.load(fh)
        if time.time() - cache.get("ts", 0) < CACHE_SECONDS:
            return cache["ports"]
    except Exception:  # noqa: BLE001
        pass

    from serial.tools import list_ports
    ports = {}
    for p in list_ports.comports():
        if p.vid == ESPRESSIF_VID:
            chip = _probe(p.device)
            _log("%s -> %s" % (p.device, chip or "unknown"))
            if chip:
                ports[p.device] = chip
    os.makedirs(os.path.dirname(cache_file), exist_ok=True)
    with open(cache_file, "w") as fh:
        json.dump({"ts": time.time(), "ports": ports}, fh)
    return ports


if "upload" in COMMAND_LINE_TARGETS and not env.subst("$UPLOAD_PORT"):  # noqa: F821
    wanted = env.BoardConfig().get("build.mcu")  # noqa: F821
    match = [port for port, chip in _chip_map().items() if chip == wanted]
    if match:
        _log("%s: uploading to %s" % (env["PIOENV"], match[0]))  # noqa: F821
        env.Replace(UPLOAD_PORT=match[0])  # noqa: F821
    else:
        _log("%s: no %s connected, skipping upload" % (env["PIOENV"], wanted))  # noqa: F821
        env.Replace(  # noqa: F821
            UPLOAD_PORT="none",
            UPLOADCMD='"$PYTHONEXE" -c "print(\'[slip] upload skipped\')"',
        )
