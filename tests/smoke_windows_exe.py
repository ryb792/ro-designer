"""Verify that the packaged Windows executable can serve the offline designer."""

import argparse
import csv
import io
import json
from pathlib import Path
import re
import struct
import subprocess
import tempfile
import time
from urllib.error import URLError
from urllib.parse import quote
from urllib.request import ProxyHandler, Request, build_opener
from zipfile import ZipFile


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
    required = {"ro_mem", "pump", "inline_restrictor", "drain_outlet"}
    if not required <= {component["id"] for component in catalog["components"]}:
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

    unsupported = json.loads(fetch(url + "api/simulate/dynamic", {"graph": graph, "duration_s": 10}))
    if unsupported["ok"] or unsupported["status"] != "stopped" or unsupported["samples"]:
        raise RuntimeError("Packaged dynamic solver accepted a project without a tank.")


def verify_dynamic(url):
    from test_pure_flush import pure_flush_graph

    graph = pure_flush_graph(冲洗阀开=False)
    scheme_url = url + "api/schemes/" + quote("定时纯水冲洗验收")
    json.loads(fetch(scheme_url, {"graph": graph}))
    saved = json.loads(fetch(scheme_url))["graph"]
    payload = {
        "graph": saved, "mode": "schematic", "duration_s": 13,
        "initial_state": {"pressure_bar": 2.5, "tds_ppm": 12, "contacts": {"n9": False}},
        "events": [
            {"time_s": 2, "component_id": "n24", "parameter": "open", "value": True},
            {"time_s": 9, "component_id": "n24", "parameter": "open", "value": False},
        ],
    }
    dynamic_url = url + "api/simulate/dynamic"
    result = json.loads(fetch(dynamic_url, payload))
    if not result["ok"] or result["status"] != "completed" or result["elapsed_s"] != 13:
        raise RuntimeError(f"Packaged dynamic solver failed: {result['diagnostics']}")
    before, after = [row for row in result["samples"] if row["time_s"] == 2]
    if (before["phase"], after["phase"], before["valves"]["n24"], after["valves"]["n24"]) != (
        "before", "after", False, True,
    ):
        raise RuntimeError("Packaged dynamics failed to record the scheduled valve transition.")
    totals = result["totals"]
    if (totals["flush_l"] <= 0 or totals["pump_runtime_s"] != 0
            or abs(totals["flush_l"] - totals["waste_l"]) > 0.001
            or abs(totals["water_balance_error_l"]) > 0.001):
        raise RuntimeError(f"Packaged pure-water flush failed the water-balance check: {totals}")
    reloaded = json.loads(fetch(scheme_url))["graph"]
    if graph != saved or graph != reloaded:
        raise RuntimeError("Packaged simulation changed the saved project.")
    rerun = json.loads(fetch(dynamic_url, {**payload, "graph": reloaded}))
    if result != rerun:
        raise RuntimeError("Packaged dynamic simulation changed after reopening the project.")

    contents = fetch(url + "api/design-export", {
        "title": "动态资料验收", "files": ["pdf", "simulation"], "sections": ["simulation"],
        "graph": graph, "logical_graph": graph,
        "simulation_runs": [{"id": "flush", "name": "离线定时冲洗", "kind": "dynamic", "mode": "schematic",
                             "graph": graph, "result": result}],
    })
    with ZipFile(io.BytesIO(contents)) as archive:
        files = archive.namelist()
        if len(files) != 3 or archive.testzip() is not None:
            raise RuntimeError("Packaged dynamic export is missing selected files.")
        pdf = next(name for name in files if name.endswith(".pdf"))
        if not archive.read(pdf).startswith(b"%PDF-"):
            raise RuntimeError("Packaged dynamic report could not be opened as a PDF.")
        for suffix, key in (("-动态时序.csv", "samples"), ("-动态事件.csv", "events")):
            path = next(name for name in files if name.endswith(suffix))
            rows = list(csv.reader(io.StringIO(archive.read(path).decode("utf-8-sig"))))
            if len(rows) != len(result[key]) + 1:
                raise RuntimeError(f"Packaged export did not include all dynamic {key}.")


def verify_v130(url):
    from test_pure_flush import pure_flush_graph

    catalog = json.loads(fetch(url + 'api/component-models'))['models']
    membrane = next(row for row in catalog if row['id'] == 'dupont-filmtec-bw60-1812-75')
    if membrane['params']['test_temperature_c'] != 25 or not membrane['builtin']:
        raise RuntimeError('Packaged manufacturer catalog is incomplete.')
    graph = pure_flush_graph(冲洗阀开=False)
    next(node for node in graph['nodes'] if node['id'] == 'n7')['params'].update(membrane['params'])
    calibration = json.loads(fetch(url + 'api/calibration', {'graph': graph, 'action': 'fit',
        'measurements': [{'id': 'synthetic', 'tank_capacity_l': 11, 'source': 'Synthetic smoke-test fixture'}]}))
    if calibration['status'] != 'candidate' or calibration['patches'][0]['params']['capacity_l'] != 11:
        raise RuntimeError(f'Packaged calibration could not form a candidate: {calibration}')
    config = {'enabled': True, 'idle_s': 3600, 'initial_product_tds_ppm': 12, 'initial_feed_tds_ppm': 300,
              'first_cup_l': 0.06, 'faucet_id': 'n14'}
    request = {'graph': graph, 'duration_s': 24, 'initial_state': {'pressure_bar': 2.5, 'tds_ppm': 12},
        'quality': config, 'events': [
            {'time_s': 2, 'component_id': 'n24', 'parameter': 'open', 'value': True},
            {'time_s': 5, 'component_id': 'n14', 'parameter': 'open_pct', 'value': 100},
            {'time_s': 16, 'component_id': 'n24', 'parameter': 'open', 'value': False},
        ]}
    result = json.loads(fetch(url + 'api/simulate/dynamic', request))
    if not result['ok']:
        raise RuntimeError(f'Packaged quality calculation failed: {result["diagnostics"]}')
    quality = result['quality']
    if (quality['first_cup_avg_tds_ppm'] is None or quality['flush_l'] <= 0
            or abs(quality['water_balance_error_l']) > 1e-4 or abs(quality['solute_balance_error_mg']) > 1e-3):
        raise RuntimeError(f'Packaged quality run failed first-cup or conservation checks: {quality}')
    run = {'id': 'quality', 'kind': 'dynamic', 'mode': 'schematic', 'name': '首杯水离线验收',
           'graph': graph, 'config': config, 'result': result}
    scheme_url = url + 'api/schemes/' + quote('首杯水离线验收')
    fetch(scheme_url, {'graph': graph, 'simulation_runs': [run]})
    reloaded = json.loads(fetch(scheme_url))['simulation_runs'][0]
    if reloaded != run:
        raise RuntimeError('Packaged quality run was not preserved when reopening.')
    contents = fetch(url + 'api/design-export', {'title': '首杯水离线验收', 'files': ['pdf', 'simulation'],
        'sections': ['simulation'], 'graph': graph, 'logical_graph': graph, 'simulation_runs': [reloaded]})
    with ZipFile(io.BytesIO(contents)) as archive:
        series = next(name for name in archive.namelist() if name.endswith('-动态时序.csv'))
        rows = list(csv.DictReader(io.StringIO(archive.read(series).decode('utf-8-sig'))))
        if len(rows) != len(result['samples']) or not any(row['取水 TDS (ppm)'] for row in rows):
            raise RuntimeError('Packaged design export is missing water-quality samples.')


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
            url = wait_for_server(process, data / "desktop.log")
            verify_bundle(url)
            verify_dynamic(url)
            verify_v130(url)
        finally:
            if process.poll() is None:
                subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
                process.wait(timeout=10)
    print("Checked Windows x64 offline: frontend, steady and dynamic runs, calibration, models, quality, saved project, PDF and CSV.")


if __name__ == "__main__":
    main()
