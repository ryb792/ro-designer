# -*- coding: utf-8 -*-
"""FastAPI 后端入口：仿真 API + 元件库 + 方案存取 + PDF 报告 + 静态托管前端"""
import json
import os
import sys
from datetime import datetime
from pathlib import Path
from threading import Event, Lock
from urllib.parse import quote
from uuid import UUID, uuid4

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel, Field

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))

import solver  # noqa: E402
import dynamics  # noqa: E402
from model_catalog import ModelCatalog  # noqa: E402

DATA_DIR = BASE / "data"
SCHEMES_DIR = Path(os.environ.get("RO_DESIGNER_SCHEMES_DIR") or DATA_DIR / "schemes")
SCHEMES_DIR.mkdir(parents=True, exist_ok=True)
STATIC_DIR = BASE / "static"
SCHEMES_LOCK = Lock()
DYNAMIC_RUNS_LOCK = Lock()
DYNAMIC_RUNS: dict[UUID, Event] = {}
UNSAFE_FILENAME_CHARS = '\\/:*?"<>|'
WINDOWS_DEVICE_NAMES = {"CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"} | {
    f"{prefix}{digit}" for prefix in ("COM", "LPT") for digit in "123456789¹²³"
}

LIB = json.loads((DATA_DIR / "components.json").read_text(encoding="utf-8"))
MODELS = ModelCatalog(DATA_DIR / "component_models.json", SCHEMES_DIR.parent / "user_component_models.json", LIB)

app = FastAPI(title="净水器设计器 API", version="1.3.1")


class GraphModel(BaseModel):
    nodes: list[dict] = Field(default_factory=list)
    edges: list[dict] = Field(default_factory=list)


@app.get("/api/components")
def get_components():
    return LIB


@app.get("/api/component-models")
def get_component_models():
    try:
        return MODELS.list()
    except (OSError, ValueError) as error:
        raise HTTPException(500, f"无法读取本机元件库：{error}") from error


@app.put("/api/component-models")
def save_component_models(payload: dict):
    try:
        return MODELS.upsert(payload.get("models"))
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    except OSError as error:
        raise HTTPException(500, "无法保存本机元件库，请检查数据目录权限") from error


@app.delete("/api/component-models/{identifier}")
def delete_component_model(identifier: str):
    try:
        return MODELS.delete(identifier)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    except OSError as error:
        raise HTTPException(500, "无法保存本机元件库，请检查数据目录权限") from error


@app.post("/api/simulate")
def simulate(graph: GraphModel):
    try:
        result = solver.solve({"nodes": graph.nodes, "edges": graph.edges}, LIB)
    except Exception as e:  # noqa: BLE001
        return JSONResponse(status_code=500, content={
            "ok": False, "error": f"求解器异常：{type(e).__name__}: {e}",
            "warnings": [], "checks": [], "nodes": [], "elements": [], "summary": {}})
    return result


@app.post("/api/calibration")
def calibrate(payload: dict):
    from calibration import evaluate

    try:
        return evaluate(payload, LIB)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


@app.post("/api/simulate/dynamic")
def simulate_dynamic(payload: dict):
    request = {key: value for key, value in payload.items() if key != "run_id"}
    supplied_id = payload.get("run_id")
    try:
        run_id = UUID(supplied_id) if isinstance(supplied_id, str) else None
        if "run_id" in payload and run_id is None:
            raise ValueError("run_id")
    except ValueError as exc:
        raise HTTPException(422, "动态运行 ID 必须为 UUID") from exc
    if run_id is None:
        return dynamics.simulate(request, LIB)
    cancelled = Event()
    with DYNAMIC_RUNS_LOCK:
        if run_id in DYNAMIC_RUNS:
            raise HTTPException(409, "此动态运行 ID 正在使用")
        DYNAMIC_RUNS[run_id] = cancelled
    try:
        return dynamics.simulate(request, LIB, cancel=cancelled.is_set)
    finally:
        with DYNAMIC_RUNS_LOCK:
            DYNAMIC_RUNS.pop(run_id)


@app.delete("/api/simulate/dynamic/{run_id}")
def cancel_dynamic(run_id: UUID):
    with DYNAMIC_RUNS_LOCK:
        active = DYNAMIC_RUNS.get(run_id)
        if active is not None:
            active.set()
    return {"cancelled": active is not None}


# ---------- 方案存取（JSON 文件，不上数据库） ----------
def clean_filename(name: str) -> str:
    return "".join(ch for ch in name if ord(ch) >= 32 and ch not in UNSAFE_FILENAME_CHARS).strip()


def scheme_path(name: str) -> Path:
    if not name.strip(".") or name != clean_filename(name):
        raise HTTPException(400, "方案名包含文件系统不支持的字符")
    if name.split(".", 1)[0].rstrip().upper() in WINDOWS_DEVICE_NAMES:
        raise HTTPException(400, "请选择其他方案名，该名称由 Windows 保留")
    return SCHEMES_DIR / f"{name}.json"


@app.get("/api/schemes")
def list_schemes():
    items = []
    with SCHEMES_LOCK:
        for f in SCHEMES_DIR.glob("*.json"):
            try:
                data = json.loads(f.read_text(encoding="utf-8"))
                items.append((f.stat().st_mtime, {"name": f.stem, "saved_at": data.get("saved_at", ""),
                                                  "node_count": len(data.get("graph", {}).get("nodes", []))}))
            except (OSError, ValueError, AttributeError, TypeError):
                continue
    return [item for _, item in sorted(items, key=lambda record: record[0], reverse=True)]


@app.post("/api/schemes/{name}")
def save_scheme(name: str, payload: dict):
    safe = clean_filename(name)
    if not safe:
        raise HTTPException(400, "方案名不能为空")
    path = scheme_path(safe)
    saved = {**payload, "saved_at": datetime.now().strftime("%Y-%m-%d %H:%M")}
    temp_path = SCHEMES_DIR / f".{uuid4().hex}.tmp"
    try:
        with temp_path.open("x", encoding="utf-8") as file:
            json.dump(saved, file, ensure_ascii=False, indent=2, allow_nan=False)
        with SCHEMES_LOCK:
            temp_path.replace(path)
    except ValueError as exc:
        raise HTTPException(422, "方案含有无法保存的数值") from exc
    except OSError as exc:
        raise HTTPException(500, "无法写入方案，请检查保存目录和文件权限") from exc
    finally:
        temp_path.unlink(missing_ok=True)
    return {"ok": True, "name": safe}


@app.get("/api/schemes/{name}")
def load_scheme(name: str):
    try:
        with SCHEMES_LOCK:
            return json.loads(scheme_path(name).read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise HTTPException(404, "方案不存在") from exc
    except (OSError, ValueError) as exc:
        raise HTTPException(422, "方案文件无法读取") from exc


@app.delete("/api/schemes/{name}")
def delete_scheme(name: str):
    try:
        with SCHEMES_LOCK:
            scheme_path(name).unlink(missing_ok=True)
    except OSError as exc:
        raise HTTPException(500, "无法删除方案，请检查文件权限") from exc
    return {"ok": True}


# ---------- PDF 报告 ----------
def download_file(contents, content_type, filename):
    suffix = Path(filename).suffix
    return Response(contents, media_type=content_type, headers={
        "Content-Disposition": f"attachment; filename=\"RO-Designer{suffix}\"; filename*=UTF-8''{quote(filename)}",
    })


@app.post("/api/report")
def make_report(payload: dict):
    from report import build_report  # 延迟导入
    try:
        pdf_bytes = build_report(payload, LIB)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(500, f"报告生成失败：{type(e).__name__}: {e}")
    safe = clean_filename(str(payload.get("title") or "净水器设计方案")) or "report"
    return download_file(pdf_bytes, "application/pdf", f"{safe}.pdf")


@app.post("/api/design-export")
def design_export(payload: dict):
    from design_export import build_design_export

    title = clean_filename(str(payload.get("title") or ""))[:100].rstrip(". ") or "净水器设计方案"
    if title.split(".", 1)[0].rstrip().upper() in WINDOWS_DEVICE_NAMES:
        title = f"RO-{title}"
    try:
        filename, content_type, contents = build_design_export(payload, LIB, title)
    except ValueError as reason:
        raise HTTPException(422, str(reason)) from reason
    except Exception as reason:
        raise HTTPException(500, f"资料生成失败：{reason}") from reason
    return download_file(contents, content_type, filename)


# ---------- 前端静态托管 ----------
@app.get("/")
def index():
    index_html = STATIC_DIR / "index.html"
    if index_html.exists():
        return FileResponse(index_html)
    return JSONResponse(status_code=503, content={
        "msg": "前端尚未构建：请运行 frontend 构建命令（见 README），或直接使用 backend/static 下预构建产物"})


@app.get("/{path:path}")
def static_files(path: str):
    if path == "api" or path.startswith("api/"):
        raise HTTPException(404)
    f = (STATIC_DIR / path).resolve()
    if not f.is_relative_to(STATIC_DIR.resolve()):
        raise HTTPException(404)
    if f.is_file():
        return FileResponse(f)
    if path.startswith("assets/"):
        raise HTTPException(404)
    index_html = STATIC_DIR / "index.html"
    if index_html.exists():
        return FileResponse(index_html)  # SPA fallback
    raise HTTPException(404)
