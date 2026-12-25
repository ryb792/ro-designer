# -*- coding: utf-8 -*-
"""FastAPI 后端入口：仿真 API + 元件库 + 方案存取 + PDF 报告 + 静态托管前端"""
import json
import sys
from datetime import datetime
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))

import solver  # noqa: E402

DATA_DIR = BASE / "data"
SCHEMES_DIR = DATA_DIR / "schemes"
SCHEMES_DIR.mkdir(parents=True, exist_ok=True)
STATIC_DIR = BASE / "static"

LIB = json.loads((DATA_DIR / "components.json").read_text(encoding="utf-8"))

app = FastAPI(title="净水器设计器 API", version="1.0")


class GraphModel(BaseModel):
    nodes: list = []
    edges: list = []


@app.get("/api/components")
def get_components():
    return LIB


@app.post("/api/simulate")
def simulate(graph: GraphModel):
    try:
        result = solver.solve(graph.model_dump(), LIB)
    except Exception as e:  # noqa: BLE001
        return JSONResponse(status_code=500, content={
            "ok": False, "error": f"求解器异常：{type(e).__name__}: {e}",
            "warnings": [], "checks": [], "nodes": [], "elements": [], "summary": {}})
    return result


# ---------- 方案存取（JSON 文件，不上数据库） ----------
@app.get("/api/schemes")
def list_schemes():
    items = []
    for f in sorted(SCHEMES_DIR.glob("*.json"), key=lambda x: x.stat().st_mtime, reverse=True):
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
            items.append({"name": f.stem, "saved_at": data.get("saved_at", ""),
                          "node_count": len(data.get("graph", {}).get("nodes", []))})
        except Exception:  # noqa: BLE001
            pass
    return items


@app.post("/api/schemes/{name}")
def save_scheme(name: str, payload: dict):
    safe = "".join(ch for ch in name if ch not in '\\/:*?"<>|').strip()
    if not safe:
        raise HTTPException(400, "方案名不能为空")
    payload["saved_at"] = datetime.now().strftime("%Y-%m-%d %H:%M")
    (SCHEMES_DIR / f"{safe}.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"ok": True, "name": safe}


@app.get("/api/schemes/{name}")
def load_scheme(name: str):
    f = SCHEMES_DIR / f"{name}.json"
    if not f.exists():
        raise HTTPException(404, "方案不存在")
    return json.loads(f.read_text(encoding="utf-8"))


@app.delete("/api/schemes/{name}")
def delete_scheme(name: str):
    f = SCHEMES_DIR / f"{name}.json"
    if f.exists():
        f.unlink()
    return {"ok": True}


# ---------- PDF 报告 ----------
@app.post("/api/report")
def make_report(payload: dict):
    from urllib.parse import quote
    from report import build_report  # 延迟导入
    try:
        pdf_bytes = build_report(payload, LIB)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(500, f"报告生成失败：{type(e).__name__}: {e}")
    name = payload.get("title") or "净水器设计方案"
    safe = "".join(ch for ch in name if ch not in '\\/:*?"<>|').strip() or "report"
    # Content-Disposition 头只能 latin-1：ASCII 回退名 + RFC 5987 percent-encoding
    ascii_name = safe.encode("ascii", "ignore").decode() or "report"
    return Response(pdf_bytes, media_type="application/pdf",
                    headers={"Content-Disposition":
                             f"attachment; filename=\"{ascii_name}\"; "
                             f"filename*=UTF-8''{quote(safe)}.pdf"})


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
    f = STATIC_DIR / path
    if f.is_file():
        return FileResponse(f)
    index_html = STATIC_DIR / "index.html"
    if index_html.exists():
        return FileResponse(index_html)  # SPA fallback
    raise HTTPException(404)
