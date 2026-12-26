"""Assemble the selected design files for a local download."""

import base64
import binascii
import io
import json
import re
import struct
from zipfile import ZIP_DEFLATED, ZipFile

from report import build_report
from simulation_export import dynamic_csv, selected_runs


FILE_TYPES = {"pdf", "project", "cuts", "bom", "simulation", "views"}
VIEW_NAMES = {
    "iso": "等轴总览", "front": "正视图", "top": "俯视图",
    "right": "右视图", "current": "当前视角",
}
PNG_PREFIX = "data:image/png;base64,"
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, allow_nan=False, indent=2) + "\n").encode("utf-8")


def image_bytes(view):
    data_url = view.get("data_url", "")
    if (not isinstance(data_url, str) or not data_url.startswith(PNG_PREFIX)
            or len(data_url) > 6 * 1024 * 1024):
        raise ValueError("三维视图数据无效")
    try:
        data = base64.b64decode(data_url[len(PNG_PREFIX):], validate=True)
    except (ValueError, binascii.Error) as reason:
        raise ValueError("无法读取三维视图") from reason
    if len(data) < 33 or data[:8] != PNG_SIGNATURE or data[12:16] != b"IHDR":
        raise ValueError("三维视图需要 PNG 图像")
    width, height = struct.unpack(">II", data[16:24])
    if not 0 < width <= 4000 or not 0 < height <= 4000:
        raise ValueError("三维视图尺寸超出范围")
    return data


def prepare_views(payload, required):
    entries = payload.get("assembly_views") or []
    if not isinstance(entries, list) or len(entries) > len(VIEW_NAMES):
        raise ValueError("三维视图选择无效")
    if required and not entries:
        raise ValueError("请至少选择一个三维视图")
    seen = set()
    output = []
    for view in entries:
        if not isinstance(view, dict):
            raise ValueError("三维视图数据无效")
        key = view.get("id")
        if not isinstance(key, str) or key not in VIEW_NAMES or key in seen:
            raise ValueError("三维视图选择无效")
        seen.add(key)
        output.append((VIEW_NAMES[key], image_bytes(view)))
    return output


def csv_bytes(payload, key, error_message):
    value = payload.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ValueError(error_message)
    return value.encode("utf-8")


def simulation_files(payload, lib, title):
    runs = selected_runs(payload)
    if runs is None:
        result = payload.get("result")
        if not isinstance(result, dict):
            raise ValueError("请先运行当前方案的仿真")
        yield f"{title}-仿真.json", "application/json", json_bytes({
            "title": title, "mode": payload.get("simulation_mode"), "result": result,
        })
        return
    if not runs:
        raise ValueError("请至少勾选一项要导出的仿真结果")
    for index, run in enumerate(runs, 1):
        label = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "", run["name"]).strip(" .")[:56].rstrip(" .")
        stem = f"{title}-{index:02d}-{label or '仿真'}"
        if run["kind"] == "steady":
            yield f"{stem}-稳态仿真.json", "application/json", json_bytes({"title": title, **run})
        else:
            timeseries, events = dynamic_csv(run, lib)
            yield f"{stem}-动态时序.csv", "text/csv; charset=utf-8", timeseries
            yield f"{stem}-动态事件.csv", "text/csv; charset=utf-8", events


def build_design_export(payload, lib, title):
    requested = payload.get("files")
    if (not isinstance(requested, list) or not requested
            or any(not isinstance(key, str) or key not in FILE_TYPES for key in requested)):
        raise ValueError("请至少选择一种有效的导出资料")
    files = set(requested)
    sections = payload.get("sections")
    if "pdf" in files and (not isinstance(sections, list) or not sections):
        raise ValueError("请至少选择一个 PDF 章节")
    required_views = "views" in files or ("pdf" in files and "assembly" in sections)
    images = prepare_views(payload, required_views) if required_views else []
    documents = []
    if "pdf" in files:
        documents.append((f"{title}.pdf", "application/pdf", build_report(payload, lib)))
    if "project" in files:
        source = payload.get("project_data")
        if not isinstance(source, dict) or not isinstance(source.get("graph"), dict):
            raise ValueError("没有可导出的方案数据")
        documents.append((f"{title}-方案.json", "application/json", json_bytes(source)))
    if "cuts" in files:
        documents.append((f"{title}-裁管清单.csv", "text/csv; charset=utf-8",
                          csv_bytes(payload, "cut_csv", "没有可导出的裁管清单")))
    if "bom" in files:
        documents.append((f"{title}-材料清单.csv", "text/csv; charset=utf-8",
                          csv_bytes(payload, "bom_csv", "没有可导出的材料清单")))
    if "simulation" in files:
        documents.extend(simulation_files(payload, lib, title))
    if "views" in files:
        for name, image in images:
            documents.append((f"{title}-{name}.png", "image/png", image))

    if len(documents) == 1:
        return documents[0]
    archive = io.BytesIO()
    with ZipFile(archive, "w", compression=ZIP_DEFLATED, compresslevel=3) as bundle:
        for filename, _, contents in documents:
            bundle.writestr(filename, contents)
    return f"{title}-设计资料.zip", "application/zip", archive.getvalue()
