# -*- coding: utf-8 -*-
"""ReportLab PDF 报告：方案图 + 仿真结果 + 元件参数 + BOM 成本清单"""
import io
import json
from datetime import datetime

from reportlab.lib.pagesizes import A4
from reportlab.lib import colors
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.platypus import (SimpleDocTemplate, Paragraph, Spacer, Table,
                                TableStyle, Flowable)
from reportlab.lib.styles import ParagraphStyle

pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))

INK = colors.HexColor("#1e293b")
MUTED = colors.HexColor("#64748b")
ACCENT = colors.HexColor("#2563eb")
LINE = colors.HexColor("#cbd5e1")

S_TITLE = ParagraphStyle("t", fontName="STSong-Light", fontSize=18, leading=24, textColor=INK)
S_SUB = ParagraphStyle("s", fontName="STSong-Light", fontSize=9, leading=13, textColor=MUTED)
S_H2 = ParagraphStyle("h2", fontName="STSong-Light", fontSize=13, leading=18,
                      textColor=ACCENT, spaceBefore=10, spaceAfter=4)
S_BODY = ParagraphStyle("b", fontName="STSong-Light", fontSize=9.5, leading=14, textColor=INK)
S_SMALL = ParagraphStyle("sm", fontName="STSong-Light", fontSize=8, leading=11, textColor=MUTED)

CAT_COLORS = {}


def _tbl_style(header=True):
    st = [
        ("FONTNAME", (0, 0), (-1, -1), "STSong-Light"),
        ("FONTSIZE", (0, 0), (-1, -1), 8.5),
        ("TEXTCOLOR", (0, 0), (-1, -1), INK),
        ("GRID", (0, 0), (-1, -1), 0.4, LINE),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ]
    if header:
        st += [("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#eff6ff")),
               ("FONTNAME", (0, 0), (-1, 0), "STSong-Light")]
    return TableStyle(st)


class Schematic(Flowable):
    """方案示意图：按画布坐标绘制节点框与连线"""

    def __init__(self, nodes, edges, defs, width=170 * mm):
        super().__init__()
        self.defs = defs
        self.edges = edges
        self.width = width
        # 缺 position 的节点按网格补齐（如 API 测试直接传入的图）
        for i, n in enumerate(nodes):
            if "position" not in n:
                n["position"] = {"x": 170 * (i % 6), "y": 110 * (i // 6)}
        xs = [n["position"]["x"] for n in nodes] or [0]
        ys = [n["position"]["y"] for n in nodes] or [0]
        self.minx, self.maxx = min(xs), max(xs) + 170
        self.miny, self.maxy = min(ys), max(ys) + 90
        scale = width / max(self.maxx - self.minx, 1)
        self.scale = min(scale, 0.42)
        self.height = (self.maxy - self.miny) * self.scale + 20
        self.nodes = nodes
        self.nw = 150 * self.scale
        self.nh = 58 * self.scale

    def wrap(self, availWidth, availHeight):
        return (self.width, self.height)

    def _node_rect(self, n):
        x = (n["position"]["x"] - self.minx) * self.scale
        y = self.height - (n["position"]["y"] - self.miny) * self.scale - self.nh
        return x, y

    def draw(self):
        c = self.canv
        pos = {n["id"]: self._node_rect(n) for n in self.nodes}
        # 连线
        c.setStrokeColor(colors.HexColor("#94a3b8"))
        c.setLineWidth(0.8)
        for e in self.edges:
            a, b = pos.get(e["from_node"]), pos.get(e["to_node"])
            if not a or not b:
                continue
            x1, y1 = a[0] + self.nw, a[1] + self.nh / 2
            x2, y2 = b[0], b[1] + self.nh / 2
            mid = (x1 + x2) / 2
            c.bezier(x1, y1, mid, y1, mid, y2, x2, y2)
        # 节点
        for n in self.nodes:
            x, y = pos[n["id"]]
            d = self.defs.get(n.get("component_id"), {})
            cat = d.get("category", "")
            color = colors.HexColor(CAT_COLORS.get(cat, "#334155"))
            c.setFillColor(colors.white)
            c.setStrokeColor(color)
            c.setLineWidth(1.1)
            c.roundRect(x, y, self.nw, self.nh, 4, stroke=1, fill=1)
            c.setFillColor(color)
            c.setFont("STSong-Light", 6.8)
            name = d.get("name", n.get("component_id"))
            c.drawString(x + 3, y + self.nh - 9, name[:14])
            # 关键参数一行
            p = n.get("params") or {}
            kvs = []
            for k, v in list(p.items())[:2]:
                if v in (None, "", False):
                    continue
                kvs.append(f"{k}={v}")
            c.setFillColor(MUTED)
            c.setFont("STSong-Light", 6)
            c.drawString(x + 3, y + self.nh - 17, " ".join(kvs)[:26] or "（默认参数）")
            # 结果徽标
            if self.result_map:
                q, pb = self.result_map.get(n["id"], (None, None))
                if q is not None:
                    c.setFillColor(colors.HexColor("#2563eb"))
                    c.drawString(x + 3, y + 4, f"{q:.2f} L/min")
                if pb is not None:
                    c.setFillColor(colors.HexColor("#7c3abd"))
                    c.drawString(x + 3, y + 11, f"{pb:.2f} bar")

    result_map = {}


def build_report(payload: dict, lib: dict) -> bytes:
    global CAT_COLORS
    CAT_COLORS = {c["id"]: c["color"] for c in lib.get("categories", [])}
    defs = {c["id"]: c for c in lib["components"]}
    graph = payload.get("graph") or {}
    nodes = [n for n in graph.get("nodes", []) if n.get("component_id") in defs]
    edges = graph.get("edges", [])
    result = payload.get("result") or {}
    title = payload.get("title") or "净水器设计方案"

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4,
                            leftMargin=14 * mm, rightMargin=14 * mm,
                            topMargin=14 * mm, bottomMargin=14 * mm,
                            title=title)
    story = []

    story.append(Paragraph(title, S_TITLE))
    story.append(Paragraph(
        f"生成时间：{datetime.now().strftime('%Y-%m-%d %H:%M')} · "
        f"家用 RO 净水器稳态水力仿真（Python 内核）· 参数为通用配件典型值，来源见备注", S_SUB))
    story.append(Spacer(1, 6))

    # ---- 方案图 ----
    if nodes:
        story.append(Paragraph("一、水路方案图", S_H2))
        sch = Schematic(nodes, edges, defs)
        if result.get("ok"):
            qmap = {}
            for e in result.get("elements", []):
                qmap.setdefault(e["id"], [None, None])
                qmap[e["id"]][0] = (qmap[e["id"]][0] or 0) + abs(e["q_lmin"])
            # 节点压力：按元件第一个端口找 junction
            jmap = {}
            for jn in result.get("nodes", []):
                for m in jn.get("members", []):
                    nid = m.split(":")[0]
                    jmap.setdefault(nid, jn.get("pressure_bar"))
            sch.result_map = {nid: (qmap.get(nid, [None])[0], jmap.get(nid))
                              for nid in qmap}
        story.append(sch)

    # ---- 仿真结果 ----
    if result.get("ok"):
        s = result["summary"]
        story.append(Paragraph("二、仿真结果（稳态）", S_H2))
        gpd = s["perm_flow_lmin"] / 0.002628 if s["perm_flow_lmin"] else 0
        rows = [
            ["产水流量", f"{s['perm_flow_lmin']} L/min（≈{gpd:.0f} GPD 等效）"],
            ["产水 TDS", f"{s['perm_tds_ppm']} ppm"],
            ["废水流量", f"{s['conc_flow_lmin']} L/min（浓水 TDS {s['conc_tds_ppm']} ppm）"],
            ["废水比（废:纯）", f"{s['waste_ratio']}（回收率 {s['recovery_pct']}%）"],
            ["膜进水压力", f"{s['mem_in_p_bar']} bar"],
            ["龙头流量", f"{s['faucet_flow_lmin']} L/min"],
            ["泵工况", f"{s['pump_q_lmin']} L/min，升压 {abs(s['pump_dp_bar'] or 0)} bar"],
        ]
        t = Table(rows, colWidths=[38 * mm, 132 * mm])
        t.setStyle(_tbl_style(header=False))
        t.setStyle(TableStyle([("FONTNAME", (0, 0), (0, -1), "STSong-Light"),
                               ("BACKGROUND", (0, 0), (0, -1), colors.HexColor("#f8fafc"))]))
        story.append(t)

        if result.get("checks"):
            story.append(Paragraph("检查项", S_H2))
            rows = [["检查项", "状态", "数据"]]
            for c in result["checks"]:
                rows.append([c["name"], c["state"], c["detail"]])
            story.append(Table(rows, colWidths=[30 * mm, 80 * mm, 60 * mm]).setStyle(
                _tbl_style(header=False)))

    # ---- 元件参数 ----
    story.append(Paragraph("三、元件清单与关键参数", S_H2))
    rows = [["元件", "关键参数"]]
    for n in nodes:
        d = defs[n["component_id"]]
        p = n.get("params") or {}
        kv = "；".join(
            f"{pp['label']}={p.get(pp['key'], pp.get('default'))}{pp.get('unit', '')}"
            for pp in d.get("params", [])
            if p.get(pp["key"], pp.get("default")) not in (None, "", False)
        ) or "（默认参数）"
        rows.append([d["name"], kv])
    story.append(Table(rows, colWidths=[52 * mm, 118 * mm]).setStyle(_tbl_style()))

    # ---- BOM ----
    story.append(Paragraph("四、BOM 成本清单", S_H2))
    pipe_len = {"2分": 0.0, "3分": 0.0}
    count = {}
    for n in nodes:
        cid = n["component_id"]
        if cid == "pipe":
            pipe_len[(n.get("params") or {}).get("size", "2分")] += float(
                (n.get("params") or {}).get("length_m", 0))
        else:
            count[cid] = count.get(cid, 0) + 1
    rows = [["配件", "数量", "单价(¥)", "小计(¥)", "来源（2026-12 查询）"]]
    total = 0.0
    for cid, qty in count.items():
        bom = defs[cid].get("bom")
        if not bom:
            continue
        total += bom["unit_price"] * qty
        rows.append([bom["item"] + (f"（{bom['note']}）" if bom.get("note") else ""),
                     f"{qty} 个", bom["unit_price"], bom["unit_price"] * qty, bom["source"]])
    for size, ln in pipe_len.items():
        if ln <= 0:
            continue
        up = 1 if size == "2分" else 2
        cost = int(ln + 0.999) * up
        total += cost
        rows.append([f"PE管 {size}", f"{ln:.1f} m", up, cost,
                     "smzdm 250元DIY 行情"])
    if rows:
        rows.append(["合计（不含运费/工具）", "", "", total, ""])
        t = Table(rows, colWidths=[56 * mm, 16 * mm, 16 * mm, 18 * mm, 64 * mm])
        t.setStyle(_tbl_style())
        t.setStyle(TableStyle([("BACKGROUND", (0, -1), (-1, -1), colors.HexColor("#f8fafc"))]))
        story.append(t)

    story.append(Spacer(1, 10))
    story.append(Paragraph(
        "说明与限制：①元件参数为网上通用配件典型值，脱盐率/泵曲线等厂家标称值为实验室工况，"
        "实际随温度、压力、回收率变化；②泵为理想扬程曲线（ΔP=H0−kQ²），只能判断方向与量级；"
        "③稳态仿真不含压力桶充放等动态过程；④本工具为辅助设计，最终以 TDS 笔和量杯实测为准。",
        S_SMALL))

    doc.build(story)
    return buf.getvalue()
