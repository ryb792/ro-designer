"""Verify that the packaged Windows executable can serve the offline designer."""

import argparse
import json
from pathlib import Path
import re
import struct
import subprocess
import tempfile
import time
from urllib.error import URLError
from urllib.request import ProxyHandler, Request, build_opener


STATIC_DIR = Path(__file__).resolve().parents[1] / "backend" / "static"
LOOPBACK_URL = re.compile(r"http://127\.0\.0\.1:[0-9]+/")
HTTP = build_opener(ProxyHandler({}))


def verify_x64(exe):
    with exe.open("rb") as file:
        if file.read(2) != b"MZ":
            raise ValueError("Packaged file is not a Windows executable.")
        file.seek(0x3C)
        file.seek(struct.unpack("<I", file.read(4))[0])
        if file.read(6) != b"PE\0\0\x64\x86":
            raise ValueError("Packaged file is not a Windows x64 executable.")


def fetch(url, payload=None):
    request = Request(url)
    if payload is not None:
        request.add_header("Content-Type", "application/json")
        request.data = json.dumps(payload).encode("utf-8")
    with HTTP.open(request, timeout=10) as response:
        return response.read()


def wait_for_server(process, log):
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline and process.poll() is None:
        if log.is_file():
            match = LOOPBACK_URL.search(log.read_text(encoding="utf-8"))
            if match:
                try:
                    fetch(match[0] + "api/components")
                except (URLError, TimeoutError, ConnectionError):
                    pass
                else:
                    return match[0]
        time.sleep(0.25)
    details = log.read_text(encoding="utf-8") if log.is_file() else "No startup log was written."
    raise RuntimeError(f"Packaged server failed to start (exit code {process.poll()}).\n{details}")


def verify_bundle(url):
    assets = sorted((STATIC_DIR / "assets").glob("*"))
    if not assets or not any(asset.suffix == ".js" for asset in assets):
        raise RuntimeError("Frontend build assets are missing.")
    for path in [STATIC_DIR / "index.html", *assets]:
        if path.is_file() and fetch(url + path.relative_to(STATIC_DIR).as_posix()) != path.read_bytes():
            raise RuntimeError(f"The packaged web asset differs from the build output: {path.name}")
    catalog = json.loads(fetch(url + "api/components"))
    if not {"ro_mem", "pump", "inline_restrictor"} <= {component["id"] for component in catalog["components"]}:
        raise RuntimeError("Packaged component library is incomplete.")

    graph = {
        "nodes": [
            {"id": "feed", "component_id": "inlet", "params": {"p_in": 2.5}},
            {"id": "tap", "component_id": "faucet", "params": {"open_pct": 100}},
        ],
        "edges": [{"from_node": "feed", "to_node": "tap", "from_port": "out", "to_port": "in"}],
    }
    result = json.loads(fetch(url + "api/simulate", graph))
    if not result.get("ok") or result["summary"]["faucet_flow_lmin"] <= 0:
        raise RuntimeError(f"Packaged solver failed: {result.get('error')}")
    if not fetch(url + "api/design-export", {
        "title": "打包验证", "files": ["pdf"], "sections": ["overview"],
        "graph": graph, "logical_graph": graph,
    }).startswith(b"%PDF-"):
        raise RuntimeError("Packaged designer failed to export a PDF.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("executable", type=Path)
    exe = parser.parse_args().executable.resolve(strict=True)
    verify_x64(exe)
    with tempfile.TemporaryDirectory(prefix="ro-designer-smoke-") as directory:
        data = Path(directory)
        process = subprocess.Popen(
            [str(exe), "--serve-only", "--data-dir", str(data)],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        try:
            verify_bundle(wait_for_server(process, data / "desktop.log"))
        finally:
            if process.poll() is None:
                subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
                process.wait(timeout=10)
    print("Checked the Windows x64 executable, bundled frontend, catalog, simulation and PDF export.")


if __name__ == "__main__":
    main()
