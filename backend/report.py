# -*- coding: utf-8 -*-
"""Generate a paginated design hand-off from the selected RO report sections."""

import base64
import binascii
import io
import json
import math
import os
import re
from datetime import datetime
from pathlib import Path
from xml.sax.saxutils import escape

from PIL import Image as PillowImage
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfbase.ttfonts import TTFont, TTFError
from reportlab.platypus import (BaseDocTemplate, CondPageBreak, Frame, Image, KeepTogether, NextPageTemplate,
                                PageBreak, PageTemplate, Paragraph, Spacer, Table, TableStyle)

from report_diagrams import WireCircuitLegend, build_schematic, valid_wire_circuits
from report_dynamic_charts import dynamic_chart_rows
from simulation_export import MODE_LABELS, STATUS_LABELS, event_label, event_state, run_labels, selected_runs


def _register_font(name, paths):
    for font_path in paths:
        if font_path.is_file():
            try:
                font = TTFont(name, str(font_path))
                if all(ord(character) in font.face.charWidths for character in "净水器设计"):
                    pdfmetrics.registerFont(font)
                    return font.fontName
            except (OSError, TTFError):
                continue
    return None


WINDOWS_FONTS = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
FONT = _register_font("ROSansCN", (WINDOWS_FONTS / "msyh.ttc", Path("/usr/share/fonts/truetype/noto/NotoSansSC-Regular.ttf")))
if not FONT:
    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    FONT = "STSong-Light"
BOLD_FONT = _register_font("ROSansCNBold", (WINDOWS_FONTS / "msyhbd.ttc",
                                           Path("/usr/share/fonts/truetype/noto/NotoSansSC-Bold.ttf"))) or FONT
INK = colors.HexColor("#152C43")
MUTED = colors.HexColor("#526679")
ACCENT = colors.HexColor("#007D78")
LINE = colors.HexColor("#DBE6EC")
LIGHT = colors.HexColor("#F2F7F9")
TEAL_WASH = colors.HexColor("#EDF7F5")
CAUTION = colors.HexColor("#874820")

BODY_WIDTH = 177 * mm
SIDE_MARGIN = 14 * mm
TOP_MARGIN = 23 * mm
BOTTOM_MARGIN = 20 * mm
FRAME_PADDING = 6
PAGE_SIZES = {"portrait": A4, "landscape": landscape(A4)}
ASSEMBLY_VIEW_IDS = ("iso", "front", "top", "right", "current")
SCHEMATIC_VIEW_TITLES = {"combined": "水电总图", "water": "水路图", "electric": "电路图"}
CUT_SPEC = ("outerDiameter", "innerDiameter", "minBendRadius")
REFERENCE_PIPE_PRICES = {(6.35, 4.318, 25.4): 1, (9.525, 6.35, 31.75): 2}
SECTION_TITLES = {
    "overview": "项目总览",
    "assembly": "三维装配视图",
    "schematic": "方案原理图",
    "hydraulic": "水路原理图",
    "electrical": "电气接线图",
    "components": "元件与安装数据",
    "tubes": "裁管清单",
    "checks": "装配与仿真检查",
    "simulation": "稳态仿真结果",
    "bom": "材料清单与估算",
}
_CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def _style(name, size, leading, color=INK, **kwargs):
    return ParagraphStyle(name, fontName=kwargs.pop("fontName", FONT), fontSize=size, leading=leading,
                          textColor=color, wordWrap="CJK", **kwargs)


S_TITLE = _style("title", 29, 40, fontName=BOLD_FONT, spaceAfter=5, keepWithNext=True)
S_HEADING = _style("heading", 21, 30, fontName=BOLD_FONT, spaceBefore=2, spaceAfter=6)
S_SUBHEAD = _style("subhead", 12, 18, fontName=BOLD_FONT, spaceBefore=11, spaceAfter=5)
S_EYEBROW = _style("eyebrow", 9, 13, ACCENT, spaceAfter=5, keepWithNext=True)
S_BODY = _style("body", 10, 15, spaceAfter=7)
S_SMALL = _style("small", 9, 13, MUTED, spaceAfter=5)
S_WARNING = _style("warning", 10, 15, CAUTION, spaceAfter=7)
S_CAPTION = _style("caption", 10, 15, ACCENT, fontName=BOLD_FONT, spaceAfter=5, keepWithNext=True)
S_CELL = _style("cell", 9, 12.5)
S_TABLE_HEAD = _style("table-head", 9, 13, colors.white, fontName=BOLD_FONT)
S_METRIC_LABEL = _style("metric-label", 8.5, 13, ACCENT)
S_METRIC_VALUE = _style("metric-value", 16, 23, fontName=BOLD_FONT)


def _mapping(value):
    return value if isinstance(value, dict) else {}


def _records(value):
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def _text(value):
    return _CONTROL_CHARS.sub("", str(value)).replace("−", "-").replace("‑", "-")


def _para(value, style=S_BODY):
    return Paragraph(escape(_text(value)).replace("\n", "<br/>"), style)


def _subheading(value):
    return [CondPageBreak(66), _para(value, S_SUBHEAD)]


def _table(rows, widths, *, header=True, total=False):
    cells = [[_para(value, S_TABLE_HEAD if header and i == 0 else S_CELL) for value in row]
             for i, row in enumerate(rows)]
    table = Table(cells, colWidths=[width * mm for width in widths], repeatRows=int(header),
                  splitByRow=1, splitInRow=1, hAlign="LEFT", spaceAfter=9)
    style = [
        ("ROWBACKGROUNDS", (0, 0), (-1, -1), (colors.white, LIGHT)),
        ("LINEBELOW", (0, 0), (-1, -1), 0.35, LINE),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 7),
        ("RIGHTPADDING", (0, 0), (-1, -1), 7),
        ("TOPPADDING", (0, 0), (-1, -1), 4.8),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4.8),
    ]
    if header:
        style.append(("BACKGROUND", (0, 0), (-1, 0), INK))
    if total:
        style.append(("BACKGROUND", (0, -1), (-1, -1), TEAL_WASH))
    table.setStyle(TableStyle(style))
    return table


def _numbers(value, size=3):
    return isinstance(value, (tuple, list)) and len(value) == size and all(_finite(number) for number in value)


def _finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def _number(value, unit=""):
    if not _finite(value):
        return "-"
    return f"{value:.6g}{(' ' + unit) if unit else ''}"


def _coordinates(value, symbol=" / "):
    return symbol.join(_number(number if abs(number) > 1e-7 else 0) for number in value) if _numbers(value) else "-"


def _assembly_cut(data):
    if not isinstance(data, dict):
        return None
    draft = data.get("draftCount")
    draft_count = draft if type(draft) is int and draft >= 0 else 0
    locked = data.get("lockedConflictCount")
    locked_count = min(locked, draft_count) if type(locked) is int and locked >= 0 else 0
    rows = []
    for route in _records(data.get("routes")):
        fields = (*CUT_SPEC, "cutLength")
        if (route.get("valid") is False or not all(_finite(route.get(field)) and route[field] > 0 for field in fields)
                or route["innerDiameter"] >= route["outerDiameter"]
                or route["minBendRadius"] <= route["outerDiameter"] / 2):
            draft_count += 1
            locked_count += int(route.get("locked") is True)
            continue
        rows.append({**{field: route[field] for field in fields}, "id": route.get("id"),
                     "tag": route.get("tag") or "-", "from": route.get("from") or "-",
                     "to": route.get("to") or "-", "locked": route.get("locked") is True})
    return rows, draft_count, locked_count


def _logical_graph(payload, definitions):
    saved = payload.get("logical_graph")
    graph = saved if isinstance(saved, dict) else _mapping(payload.get("graph"))
    nodes = [node for node in _records(graph.get("nodes")) if node.get("component_id") in definitions and node.get("id")]
    edges = _records(graph.get("edges"))
    if isinstance(saved, dict):
        return {"nodes": nodes, "edges": edges}
    virtual = {node["id"] for node in nodes
               if node["component_id"] == "pipe" and _mapping(node.get("params")).get("assembly_route") is True}
    if not virtual:
        return {"nodes": nodes, "edges": edges}
    incoming = {edge["to_node"]: edge for edge in edges if edge.get("to_node") in virtual}
    outgoing = {edge["from_node"]: edge for edge in edges if edge.get("from_node") in virtual}
    visible = [edge for edge in edges if edge.get("to_node") not in virtual and edge.get("from_node") not in virtual]
    for pipe_id, source in incoming.items():
        target = outgoing.get(pipe_id)
        if target:
            visible.append({**source, "to_node": target.get("to_node"), "to_port": target.get("to_port")})
    return {"nodes": [node for node in nodes if node["id"] not in virtual], "edges": visible}


def _pipe_labels(graph, rows):
    tags = {row["id"]: row["tag"] for row in rows if isinstance(row.get("id"), str)}
    nodes = _records(graph.get("nodes"))
    edges = _records(graph.get("edges"))
    virtual = {node["id"] for node in nodes if isinstance(node.get("id"), str)
               and _mapping(node.get("params")).get("assembly_route") is True}
    incoming = {edge["to_node"]: edge for edge in edges if isinstance(edge.get("to_node"), str) and edge["to_node"] in virtual}
    outgoing = {edge["from_node"]: edge for edge in edges if isinstance(edge.get("from_node"), str) and edge["from_node"] in virtual}
    labels = {}
    for pipe_id in incoming.keys() & outgoing.keys():
        start, end = incoming[pipe_id], outgoing[pipe_id]
        edge_id = json.dumps([start.get("from_node"), start.get("from_port"), end.get("to_node"), end.get("to_port")],
                             ensure_ascii=False, separators=(",", ":"))
        if edge_id in tags:
            labels[pipe_id] = tags[edge_id]
    return labels


def _png_assets(value, roles, *, dimension_limit=4096, pixel_limit=4096 ** 2):
    images = []
    ids = set()
    for view in _records(value)[:len(roles)]:
        image_id = view.get("id")
        data_url = view.get("data_url")
        if (not isinstance(image_id, str) or image_id not in roles or image_id in ids
                or not isinstance(data_url, str) or not data_url.startswith("data:image/png;base64,")
                or len(data_url) > 10_000_000):
            continue
        try:
            raw = base64.b64decode(data_url.split(",", 1)[1], validate=True)
            with PillowImage.open(io.BytesIO(raw)) as image:
                width, height = image.size
                if (image.format != "PNG" or not (1 <= width <= dimension_limit and 1 <= height <= dimension_limit)
                        or width * height > pixel_limit):
                    continue
                image.verify()
        except (OSError, ValueError, binascii.Error, PillowImage.DecompressionBombError):
            continue
        ids.add(image_id)
        label = roles[image_id] if isinstance(roles, dict) else view.get("label") or image_id
        images.append((label, raw, width, height))
    return images


def _schematic_assets(value):
    images = _png_assets(value, SCHEMATIC_VIEW_TITLES, dimension_limit=8192, pixel_limit=36_000_000)
    if not images or len(images) != len(value):
        raise ValueError("原理图图像无效，请确认已选择要导出的图层并重试")
    return images


def _image_flowable(asset, max_width, max_height):
    _, raw, width, height = asset
    ratio = min(max_width / width, max_height / height)
    view = Image(io.BytesIO(raw), width=width * ratio, height=height * ratio)
    view.hAlign = "CENTER"
    return view


def _param_text(value):
    if type(value) is bool:
        return "是" if value else "否"
    if isinstance(value, (list, tuple)):
        return " / ".join(_param_text(part) for part in value)
    return "-" if value is None or value == "" else str(value)


def _parameter_rows(definition, values):
    values = _mapping(values)
    rows = []
    for field in _records(definition.get("params")):
        key = field.get("key")
        if key:
            value = _param_text(values.get(key, field.get("default")))
            rows.append(f"{field.get('label') or key}　{value} {field.get('unit') or ''}".rstrip())
    fields = {field.get("key") for field in _records(definition.get("params"))}
    rows.extend(f"{key}　{_param_text(value)}" for key, value in values.items() if key not in fields)
    return rows


class DesignReport:
    def __init__(self, payload, library):
        self.payload = payload
        self.definitions = {entry["id"]: entry for entry in library.get("components", [])}
        self.graph = _logical_graph(payload, self.definitions)
        self.wire_circuits = valid_wire_circuits(self.graph, self.definitions, payload.get("wire_circuits"))
        self.nodes = self.graph["nodes"]
        self.node_codes = {node["id"]: f"C{index:02d}" for index, node in enumerate(self.nodes, 1)}
        self.assembly_details = _mapping(payload.get("assembly_details"))
        self.details = {item["id"]: item for item in _records(self.assembly_details.get("components")) if item.get("id")}
        self.names = {node["id"]: self.details.get(node["id"], {}).get("label")
                      or self.definitions[node["component_id"]].get("name") or node["component_id"]
                      for node in self.nodes}
        cut = _assembly_cut(payload.get("assembly_cut"))
        self.has_cuts = cut is not None
        self.cuts, self.draft_count, self.locked_conflict_count = cut or ([], 0, 0)
        self.pipe_labels = _pipe_labels(_mapping(payload.get("graph")), self.cuts)
        self.images = _png_assets(payload.get("assembly_views"), ASSEMBLY_VIEW_IDS)
        self.schematic_images = None
        self.runs = selected_runs(payload)
        self.result = {} if self.draft_count or self.runs is not None else _mapping(payload.get("result"))
        self.meta = _mapping(payload.get("report_meta"))
        self.title = _text(payload.get("title") or "净水器设计方案")
        self.generated_at = datetime.now()
        self.sections = self._sections(payload.get("sections"))
        if "schematic" in self.sections:
            self.schematic_images = _schematic_assets(payload.get("schematic_views"))
        self.cover_hero = (bool(self.images) and "overview" in self.sections and "assembly" in self.sections
                           and self.sections.index("overview") < self.sections.index("assembly"))

    def _sections(self, selected):
        if selected is not None:
            if not isinstance(selected, list):
                raise ValueError("报告章节应为列表")
            keys = list(dict.fromkeys(key for key in selected if isinstance(key, str) and key in SECTION_TITLES))
            if not keys:
                raise ValueError("请至少选择一个报告章节")
            return keys
        keys = ["overview"]
        if self.images:
            keys.append("assembly")
        if self.payload.get("schematic_views"):
            keys.append("schematic")
        elif self.nodes:
            keys.append("hydraulic")
        if "schematic" not in keys and self._has_circuit():
            keys.append("electrical")
        if self.nodes:
            keys.append("components")
        keys.append("bom")
        if self.has_cuts:
            keys.append("tubes")
        if self.draft_count or self.assembly_details.get("diagnostics") or self.result.get("checks"):
            keys.append("checks")
        if self.runs or (self.runs is None and self.result.get("ok")):
            keys.append("simulation")
        return keys

    def _has_circuit(self):
        types = {node["id"]: self.definitions[node["component_id"]] for node in self.nodes}
        electrical = {(node_id, port["id"]) for node_id, definition in types.items()
                      for port in _records(definition.get("ports")) if port.get("id") and port.get("elec")}
        return any((edge.get("from_node"), edge.get("from_port")) in electrical for edge in self.graph["edges"])

    def _section_title(self, key):
        if key == "simulation" and self.runs is not None:
            return "仿真结果"
        return SECTION_TITLES[key]

    def _page(self, canvas, doc):
        x = doc.leftMargin + FRAME_PADDING
        page_width, height = doc.pageTemplate.pagesize
        end_x = x + BODY_WIDTH + page_width - A4[0]
        page = doc.page
        canvas.saveState()
        canvas.setFillColor(ACCENT)
        canvas.rect(x, height - 13 * mm, 7 * mm, 1.1 * mm, stroke=0, fill=1)
        canvas.setFillColor(INK)
        canvas.setFont("Helvetica-Bold", 9)
        canvas.drawString(x + 9 * mm, height - 13 * mm, "RO DESIGNER")
        canvas.setFont(FONT, 9)
        canvas.setFillColor(MUTED)
        canvas.drawRightString(end_x, height - 13 * mm, "净水器设计交付")
        canvas.setStrokeColor(LINE)
        canvas.setLineWidth(0.6)
        canvas.line(x, height - 17 * mm, end_x, height - 17 * mm)
        canvas.line(x, 14.5 * mm, end_x, 14.5 * mm)
        canvas.drawString(x, 9.5 * mm, f"导出日期　{self.generated_at:%Y-%m-%d}")
        canvas.setFillColor(INK)
        canvas.drawRightString(end_x, 9.5 * mm, f"第 {page:02d} 页")
        canvas.restoreState()

    def _templates(self, first):
        for orientation in dict.fromkeys((first, *PAGE_SIZES)):
            width, height = PAGE_SIZES[orientation]
            frame = Frame(SIDE_MARGIN, BOTTOM_MARGIN, width - 2 * SIDE_MARGIN,
                          height - TOP_MARGIN - BOTTOM_MARGIN,
                          leftPadding=FRAME_PADDING, rightPadding=FRAME_PADDING,
                          topPadding=FRAME_PADDING, bottomPadding=FRAME_PADDING)
            yield PageTemplate(id=orientation, frames=frame, onPage=self._page, pagesize=PAGE_SIZES[orientation])

    def _schematic_pages(self, index):
        for asset in self.schematic_images:
            header = [_para(self.title, S_SMALL), _para(f"{index:02d}　方案原理图", S_EYEBROW),
                      _para(asset[0], S_HEADING)]
            if self.wire_circuits and asset[0] != SCHEMATIC_VIEW_TITLES["water"]:
                header.append(WireCircuitLegend(self.wire_circuits, FONT))
            fits = []
            for orientation, (page_width, page_height) in PAGE_SIZES.items():
                width = BODY_WIDTH + page_width - A4[0]
                height = page_height - TOP_MARGIN - BOTTOM_MARGIN - 2 * FRAME_PADDING
                reserved = sum(item.wrap(width, height)[1] + item.getSpaceBefore() + item.getSpaceAfter()
                               for item in header)
                available = max(1, height - reserved - 2)
                fits.append((min(width / asset[2], available / asset[3]), orientation, width, available))
            _, orientation, width, height = max(fits, key=lambda fit: fit[0])
            yield orientation, [*header, _image_flowable(asset, width, height)]

    def build(self):
        buf = io.BytesIO()
        diagram_pages = (list(self._schematic_pages(self.sections.index("schematic") + 1))
                         if self.schematic_images else [])
        first = diagram_pages[0][0] if self.sections[0] == "schematic" else "portrait"
        doc = BaseDocTemplate(buf, pagesize=PAGE_SIZES[first], leftMargin=SIDE_MARGIN, rightMargin=SIDE_MARGIN,
                              topMargin=TOP_MARGIN, bottomMargin=BOTTOM_MARGIN,
                              title=self.title, author=_text(self.meta.get("author") or "RO Designer"),
                              subject="净水器设计交付", allowSplitting=1)
        doc.addPageTemplates(list(self._templates(first)))
        story = []
        previous = None
        for index, key in enumerate(self.sections, 1):
            if key == "assembly" and self.cover_hero and len(self.images) == 1:
                continue
            if key == "schematic":
                for orientation, items in diagram_pages:
                    if story:
                        story.extend([NextPageTemplate(orientation), PageBreak()])
                    story.extend(items)
                previous = key
                continue
            if index == 1 and "overview" not in self.sections:
                story.append(_para(self.title, S_SMALL))
            if previous == "schematic":
                story.extend([NextPageTemplate("portrait"), PageBreak()])
            elif previous and (previous == "overview" or key in {"assembly", "hydraulic", "electrical", "components"}
                               or key == "simulation" and self.runs):
                story.append(PageBreak())
            if key != "overview":
                story.extend([CondPageBreak(86), _para(f"{index:02d}　设计资料", S_EYEBROW),
                              _para(self._section_title(key), S_HEADING)])
            story.extend(getattr(self, key)())
            previous = key
        doc.build(story)
        return buf.getvalue()

    def overview(self):
        story = [_para("项目总览", S_EYEBROW), _para(self.title, S_TITLE)]
        data = [f"导出时间　{self.generated_at:%Y-%m-%d %H:%M}"]
        for key, label in (("project", "项目"), ("author", "编制"), ("revision", "版本")):
            if self.meta.get(key):
                data.append(f"{label}　{self.meta[key]}")
        story.append(_para("\n".join(data), S_SMALL))
        if self.cover_hero:
            ordinal = self.sections.index("assembly") + 1
            main = self.images[0]
            story.extend([_para(f"{ordinal:02d}　三维装配视图", S_SUBHEAD), *self.assembly_view_intro(),
                          KeepTogether([_para(f"图 01　{main[0]}", S_CAPTION),
                                        _image_flowable(main, BODY_WIDTH, 91 * mm), Spacer(1, 6)])])
        metrics = [("元件", f"{len(self.nodes)} 件"),
                   ("已校验管段", f"{len(self.cuts)} 段" if self.has_cuts else "-"),
                   ("待复核或待校验", f"{self.draft_count} 段" if self.has_cuts else "-")]
        cards = Table([[_para(label, S_METRIC_LABEL) for label, _ in metrics],
                       [_para(value, S_METRIC_VALUE) for _, value in metrics]],
                      colWidths=[59 * mm] * 3, hAlign="LEFT", spaceBefore=7, spaceAfter=9)
        cards.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), TEAL_WASH),
                                   ("LEFTPADDING", (0, 0), (-1, -1), 9),
                                   ("TOPPADDING", (0, 0), (-1, 0), 8),
                                   ("BOTTOMPADDING", (0, 1), (-1, 1), 8)]))
        story.append(cards)
        if self.meta.get("notes"):
            story.extend([_para("交付说明", S_SUBHEAD), _para(self.meta["notes"])])
        labels = [f"{index:02d}  {self._section_title(key)}" +
                  ("（总览页）" if key == "assembly" and self.cover_hero and len(self.images) == 1 else "")
                  for index, key in enumerate(self.sections, 1) if key != "overview"]
        if labels:
            story.extend([_para("本报告包含", S_SUBHEAD), _para("　".join(labels), S_SMALL)])
        return story

    def assembly_view_intro(self):
        cabinet = _mapping(self.assembly_details.get("cabinet"))
        dims = [cabinet.get(key) for key in ("width", "height", "depth")]
        summary = "柜内净空  宽 × 高 × 深"
        if _numbers(dims):
            summary += f"　{_coordinates(dims, ' × ')} mm"
        else:
            summary = "当前方案的三维装配视图。"
        return [_para(summary, S_BODY)]

    def assembly(self):
        story = self.assembly_view_intro()
        selected_views = self.images[1:] if self.cover_hero else self.images
        if not selected_views:
            return story + [_para("当前导出没有可用的三维视图。", S_SMALL)]
        first_figure = 2 if self.cover_hero else 1
        main, *other = selected_views
        hero_height = 78 if len(other) >= 3 else 103 if other else 122
        hero = _image_flowable(main, BODY_WIDTH, hero_height * mm)
        story.append(KeepTogether([_para(f"图 {first_figure:02d}　{main[0]}", S_CAPTION), hero, Spacer(1, 12)]))
        for offset in range(0, len(other), 2):
            cards = [[_para(f"图 {index:02d}　{asset[0]}", S_CAPTION),
                      _image_flowable(asset, 84 * mm, (44 if len(other) >= 3 else 50) * mm)]
                     for index, asset in enumerate(other[offset:offset + 2], offset + first_figure + 1)]
            cards.extend([[]] * (2 - len(cards)))
            pair = Table([cards], colWidths=[BODY_WIDTH / 2] * 2, hAlign="LEFT", spaceAfter=9)
            pair.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"),
                                       ("LEFTPADDING", (0, 0), (-1, -1), 3),
                                       ("RIGHTPADDING", (0, 0), (-1, -1), 3)]))
            story.append(pair)
        return story

    def hydraulic(self):
        return build_schematic(self.graph, self.definitions, "water", self.names, FONT, BODY_WIDTH)

    def electrical(self):
        return build_schematic(self.graph, self.definitions, "electric", self.names, FONT, BODY_WIDTH,
                               wire_circuits=self.wire_circuits)

    def components(self):
        if not self.nodes:
            return [_para("方案中尚无元件。", S_SMALL)]
        rows = [["元件", "参考外形与安装位置", "规格和工况参数"]]
        for node in self.nodes:
            node_id = node["id"]
            definition = self.definitions[node["component_id"]]
            detail = self.details.get(node_id, {})
            label = self.names[node_id]
            original = detail.get("catalog_name") or definition.get("name")
            identifier = f"{self.node_codes[node_id]}　{label}"
            if original and original != label:
                identifier += f"\n{original}"
            if detail.get("model"):
                identifier += f"\n{detail['model']}"
            pose = []
            for value, note in (("size", "外形"), ("position", "位置"), ("rotation", "旋转")):
                if _numbers(detail.get(value)):
                    unit = "°" if value == "rotation" else "mm"
                    pose.append(f"{note}　{_coordinates(detail[value])} {unit}")
            params = _parameter_rows(definition, detail.get("params") or node.get("params"))
            rows.append([identifier, "\n".join(pose) or "-", "\n".join(params) or "-"])
        story = [_para("外形按宽 / 高 / 深记录。位置与旋转使用装配坐标系的 X / Y / Z。", S_SMALL),
                 _table(rows, [49, 52, 76])]
        port_rows = [["元件和接口", "介质或接头", "外径 / 插入 / 直线段 (mm)", "位置与朝向"]]
        for node in self.nodes:
            node_id = node["id"]
            for port in _records(self.details.get(node_id, {}).get("ports")):
                kind = "电气" if port.get("medium") == "electric" else "水路"
                fitting = {"push_fit": "快接", "thread": "螺纹", "pushfit": "快接",
                           "quick": "快接", "push-fit": "快接"}.get(port.get("fitting"), port.get("fitting"))
                if fitting:
                    kind = f"{kind}　{fitting}"
                sizes = " / ".join(_number(port.get(key)) for key in ("outerDiameter", "insertionDepth", "straightLength"))
                location = f"位置　{_coordinates(port.get('position'))} mm\n朝向　{_coordinates(port.get('normal'))}"
                port_name = port.get("label") or port.get("id") or "-"
                port_rows.append([f"{self.node_codes[node_id]}　{self.names[node_id]}\n{port_name}", kind, sizes, location])
        if len(port_rows) > 1:
            story.extend([*_subheading("接口数据"), _table(port_rows, [55, 24, 44, 54])])
        obstructions = _records(self.assembly_details.get("obstructions"))
        if obstructions:
            obstruction_rows = [["柜内障碍物", "外形 (mm)", "位置 (mm)"]]
            for item in obstructions:
                obstruction_rows.append([item.get("name") or "障碍物", _coordinates(item.get("size")),
                                         _coordinates(item.get("position"))])
            story.extend([*_subheading("柜内障碍物"), _table(obstruction_rows, [63, 57, 57])])
        return story

    def _cut_notices(self):
        notes = []
        if self.draft_count:
            notes.append(_para(f"{self.draft_count} 段水管待调整。裁管和材料统计取已校验的管段。", S_WARNING))
        if self.locked_conflict_count:
            notes.append(_para(f"其中 {self.locked_conflict_count} 段已锁定水管待复核。原裁切尺寸可在三维工作台查看。", S_WARNING))
        return notes

    def tubes(self):
        story = self._cut_notices()
        if not self.cuts:
            return story + [_para("当前方案暂无通过校验的裁管数据。", S_SMALL)]
        story.append(_para("长度包含两端插入量。尺寸单位为 mm。", S_SMALL))
        rows = [["管段编号", "起点", "终点", "外径", "内径", "最小弯曲半径", "裁管长度"]]
        for row in self.cuts:
            tag = f"{row['tag']} · 已锁定" if row["locked"] else row["tag"]
            rows.append([tag, row["from"], row["to"], *(_number(row[field]) for field in CUT_SPEC), f"{row['cutLength']:.1f}"])
        story.append(_table(rows, [36, 36, 36, 14, 14, 21, 20]))
        return story

    def checks(self):
        diagnostics = [item.get("message") for item in _records(self.assembly_details.get("diagnostics")) if item.get("message")]
        fallback = _mapping(self.payload.get("assembly_cut")).get("diagnosticCount")
        rows = [["类别", "检查与结论"]]
        rows += [["装配检查", message] for message in diagnostics]
        if not diagnostics and _finite(fallback) and fallback > 0:
            rows.append(["装配检查", f"{fallback} 项待处理，可在工作台检查面板定位。"])
        results = [(None, self.result)] if self.runs is None else [
            (run["name"], run["result"]) for run in self.runs if run["kind"] == "steady"
        ]
        for name, result in results:
            prefix = f"{name} · " if name else ""
            for record in _records(result.get("checks")):
                rows.append([prefix + str(record.get("name") or "仿真检查"),
                             "\n".join(str(record[key]) for key in ("state", "detail") if record.get(key))])
            warnings = result.get("warnings")
            if isinstance(warnings, list):
                rows.extend([prefix + "仿真提示", message] for message in warnings if isinstance(message, str) and message)
        notes = self._cut_notices() if "tubes" not in self.sections else []
        if len(rows) > 1:
            return notes + [_table(rows, [39, 138])]
        return notes + [_para("当前导出暂无需要列出的检查项。", S_SMALL)]

    def simulation(self):
        if self.runs is None:
            return self._steady_simulation(self.result, self.payload.get("simulation_mode"))
        if not self.runs:
            return [_para("本次导出未选入仿真结果。", S_SMALL)]
        story = []
        for ordinal, run in enumerate(self.runs, 1):
            if ordinal > 1:
                story.append(PageBreak())
            kind = "动态" if run["kind"] == "dynamic" else "稳态"
            story.append(_para(f"{ordinal:02d}　{run['name']} · {kind}", S_SUBHEAD))
            caption = f"{MODE_LABELS[run['mode']]} · 计算输入快照"
            if run.get("created_at"):
                caption = f"{caption} · {run['created_at']}"
            story.append(_para(caption, S_SMALL))
            if run["kind"] == "dynamic":
                story.extend(self._dynamic_simulation(run))
            else:
                story.extend(self._steady_simulation(run["result"], None, run))
        return story

    def _steady_simulation(self, result, mode, snapshot=None):
        if not result.get("ok"):
            message = "完成管路复核后可生成匹配当前装配的稳态仿真。" if snapshot is None and self.draft_count else (
                result.get("error") or "当前方案尚未保存可用的仿真结果。")
            return [_para(message, S_SMALL)]
        if snapshot is None:
            names, node_codes, pipe_labels = self.names, self.node_codes, self.pipe_labels
        else:
            names = run_labels(snapshot, {"components": self.definitions.values()})
            snapshot_nodes = _records(_mapping(snapshot.get("graph")).get("nodes"))
            real_ids = [node["id"] for node in snapshot_nodes if isinstance(node.get("id"), str)
                        and _mapping(node.get("params")).get("assembly_route") is not True]
            node_codes = {node_id: f"C{index:02d}" for index, node_id in enumerate(real_ids, 1)}
            pipe_labels = _pipe_labels(_mapping(snapshot.get("graph")), self.cuts)
        s = _mapping(result.get("summary"))
        rows = [["指标", "稳态结果"]]
        for label, key, unit in (
            ("产水流量", "perm_flow_lmin", "L/min"), ("废水流量", "conc_flow_lmin", "L/min"),
            ("产水 TDS", "perm_tds_ppm", "ppm"), ("浓水 TDS", "conc_tds_ppm", "ppm"),
            ("废水比（废 / 纯）", "waste_ratio", ""), ("回收率", "recovery_pct", "%"),
            ("膜进水压力", "mem_in_p_bar", "bar"), ("龙头流量", "faucet_flow_lmin", "L/min"),
            ("泵流量", "pump_q_lmin", "L/min"), ("泵压差", "pump_dp_bar", "bar"),
        ):
            rows.append([label, _number(s.get(key), unit)])
        story = []
        if mode:
            story.append(_para(mode, S_SMALL))
        story.append(_table(rows, [59, 118]))
        story.append(_para("结果基于输入参数和稳态工况，可用于设计比较和同工况实测对照。", S_SMALL))
        elements = [["元件 / 路径", "流量 (L/min)", "压差 (bar)"]]
        for entry in _records(result.get("elements")):
            element_id = entry.get("id")
            if not isinstance(element_id, str):
                element_id = None
            name = pipe_labels.get(element_id) or names.get(element_id) or entry.get("name") or element_id or "-"
            if element_id in node_codes:
                name = f"{node_codes[element_id]}　{name}"
            label = f"{name} · {entry['role']}" if entry.get("role") else name
            elements.append([label, _number(entry.get("q_lmin")), _number(entry.get("dp_bar"))])
        if len(elements) > 1:
            story.extend([*_subheading("元件流量与压差"), _table(elements, [117, 30, 30])])
        nodes = [["水路节点", "压力 (bar)", "TDS (ppm)"]]
        for entry in _records(result.get("nodes")):
            members = []
            for member in entry.get("members") if isinstance(entry.get("members"), list) else []:
                element_id, _, port_id = str(member).rpartition(":")
                code = pipe_labels.get(element_id) or node_codes.get(element_id)
                if code:
                    members.append(f"{code} · {port_id}")
            label = " / ".join(members) or entry.get("label")
            nodes.append([label or "-", _number(entry.get("pressure_bar")), _number(entry.get("tds_ppm"))])
        if len(nodes) > 1:
            story.extend([*_subheading("节点压力与 TDS"), _table(nodes, [117, 30, 30])])
        control = _mapping(result.get("control"))
        actions = control.get("actions") or []
        if actions:
            story.extend([_para("控制响应", S_SUBHEAD), *(_para(action, S_SMALL) for action in actions)])
        return story

    def _dynamic_simulation(self, run):
        result = run["result"]
        totals = _mapping(result.get("totals"))
        status = result.get("status")
        status_label = STATUS_LABELS.get(status, "状态未记录") if isinstance(status, str) else "状态未记录"
        progress = f"{_number(result.get('elapsed_s'), 's')} / {_number(result.get('duration_s'), 's')}"
        story = [_para(f"{status_label} · 计算时段 {progress}", S_BODY if status == "completed" else S_WARNING)]
        fields = (
            ("首次充满", "first_full_s", "s"), ("取水后回充", "recovery_s", "s"),
            ("进水量", "inlet_l", "L"), ("膜产水量", "membrane_l", "L"),
            ("龙头取水量", "faucet_l", "L"), ("排水量", "waste_l", "L"),
            ("冲洗流经水量", "flush_l", "L"), ("泵运行时间", "pump_runtime_s", "s"),
            ("泵启动次数", "pump_starts", ""), ("泵停止次数", "pump_stops", ""),
            ("水量平衡误差", "water_balance_error_l", "L"), ("桶盐量平衡误差", "tank_salt_balance_error_mg", "mg"),
        )
        rows = [["指标", "计算值", "指标", "计算值"]]
        cells = [(label, ("时限内未达到" if totals.get(key) is None and key in ("first_full_s", "recovery_s")
                          else _number(totals.get(key), unit))) for label, key, unit in fields]
        rows.extend([*cells[index], *cells[index + 1]] for index in range(0, len(cells), 2))
        story.append(_table(rows, [50, 38.5, 50, 38.5]))

        quality = _mapping(result.get("quality"))
        if quality:
            story.extend(_subheading("动态水质预测"))
            story.append(_para("按当前工况、管路滞留容积和扩散参数计算。TDS 预测不能代替实际饮用水检测。", S_SMALL))
            metrics = (
                ("首杯平均 TDS", "first_cup_avg_tds_ppm", "ppm"), ("首杯峰值 TDS", "first_cup_peak_tds_ppm", "ppm"),
                ("首杯已取水量", "first_cup_collected_l", "L"), ("首杯体积设定", "first_cup_l", "L"),
                ("达标用时（自取水起）", "time_to_target_s", "s"), ("分析目标 TDS", "target_tds_ppm", "ppm"),
                ("达目标前累计排水", "drain_to_target_l", "L"), ("达目标前累计取水", "draw_to_target_l", "L"),
                ("冲洗前膜纯水侧 TDS", "flush_start_tds_ppm", "ppm"), ("冲洗后膜纯水侧 TDS", "flush_end_tds_ppm", "ppm"),
                ("冲洗前膜进水侧 TDS", "flush_feed_start_tds_ppm", "ppm"), ("冲洗后膜进水侧 TDS", "flush_feed_end_tds_ppm", "ppm"),
                ("水量守恒误差", "water_balance_error_l", "L"), ("溶质守恒误差", "solute_balance_error_mg", "mg"),
            )
            values = [(label, _number(quality.get(key), unit)) for label, key, unit in metrics]
            story.append(_table([["水质指标", "计算值", "水质指标", "计算值"],
                                *([*values[i], *values[i + 1]] for i in range(0, len(values), 2))], [50, 38.5, 50, 38.5]))
            if quality.get("first_cup_complete") is False:
                story.append(_para("仿真时段内未取满设定的首杯水量。已取水范围内的 TDS 指标供比较。", S_SMALL))

        samples = result["samples"]
        if samples:
            snapshot_nodes = _records(_mapping(run.get("graph")).get("nodes"))
            flush_valves = {node["id"] for node in snapshot_nodes if isinstance(node.get("id"), str)
                            and node.get("component_id") in ("flush_kit", "flush_valve_2way")}
            if not flush_valves:
                flush_valves = {key for row in samples for key in _mapping(row.get("flush_source_tds_ppm"))}
            story.extend(_subheading("时序曲线"))
            story.extend(dynamic_chart_rows(samples, BODY_WIDTH, FONT, flush_valves))
        for item in _records(result.get("diagnostics")):
            if item.get("message"):
                story.append(_para(f"{_number(item.get('time_s'), 's')} · {item['message']}", S_WARNING))
        events = result["events"]
        if events:
            labels = run_labels(run, {"components": self.definitions.values()})
            event_intro = [_para("关键事件", S_SUBHEAD)]
            if len(events) > 28:
                event_intro.append(_para(f"共 {len(events)} 条事件，报告列出首尾 28 条。完整记录见事件 CSV。", S_SMALL))
                events = [*events[:14], *events[-14:]]
            event_rows = [["时间 (s)", "事件与元件", "切换前", "切换后", "原因"]]
            for event in events:
                node = event.get("component_id")
                name = labels.get(node, node) if isinstance(node, str) else None
                label = event_label(event)
                before, after = (event_state(event.get(key)) for key in ("before", "after"))
                event_rows.append([_number(event["time_s"]), f"{label}\n{name}" if name else label,
                                   before if before != "" else "-", after if after != "" else "-",
                                   event.get("reason") or "-"])
            event_table = _table(event_rows, [19, 40, 30, 30, 58])
            if len(events) <= 6:
                story.append(KeepTogether([*event_intro, event_table]))
            else:
                story.extend([CondPageBreak(86), *event_intro, event_table])
        assumptions = result.get("assumptions")
        if isinstance(assumptions, list) and assumptions:
            story.extend([*_subheading("模型说明"), *(_para(text, S_SMALL) for text in assumptions if isinstance(text, str))])
        if result.get("input_fingerprint"):
            story.append(_para(f"输入指纹　{result['input_fingerprint']}", S_SMALL))
        return story

    def bom(self):
        if isinstance(self.payload.get("material_rows"), list):
            rows = [["配件", "数量", "单价 (元)", "小计 (元)", "参考来源"]]
            total = 0
            for item in _records(self.payload["material_rows"]):
                price, subtotal = item.get("price"), item.get("total")
                if _finite(subtotal):
                    total += subtotal
                name = str(item.get("item") or "-")
                if item.get("note"):
                    name = f"{name}\n{item['note']}"
                rows.append([name, f"{_param_text(item.get('quantity'))} {item.get('unit') or ''}".strip(),
                             _number(price), _number(subtotal), item.get("source") or "-"])
            return self._bom_table(rows, total)
        pipe_lengths = {}
        counts = {}
        for node in self.nodes:
            kind = node["component_id"]
            if kind == "pipe":
                params = _mapping(node.get("params"))
                try:
                    length = float(params.get("length_m", 0.5))
                except (ValueError, TypeError):
                    continue
                size = str(params.get("size", "2分"))
                if 0 < length < math.inf:
                    pipe_lengths[size] = pipe_lengths.get(size, 0) + length
            else:
                counts[kind] = counts.get(kind, 0) + 1
        rows = [["配件", "数量", "单价 (元)", "小计 (元)", "参考来源"]]
        total = 0.0
        for kind, quantity in counts.items():
            material = _mapping(self.definitions[kind].get("bom"))
            if not material:
                continue
            price = material.get("unit_price")
            subtotal = price * quantity if _finite(price) else "-"
            if _finite(subtotal):
                total += subtotal
            material_name = material.get("item") or self.definitions[kind].get("name") or kind
            if material.get("note"):
                material_name = f"{material_name}\n{material['note']}"
            rows.append([material_name, f"{quantity} 个", price if _finite(price) else "-", subtotal,
                         material.get("source") or "-"])
        for size, length in pipe_lengths.items():
            price = 2 if size == "3分" else 1
            subtotal = math.ceil(length) * price
            total += subtotal
            name = f"PE直管 {size}" if self.has_cuts else f"PE管 {size}"
            rows.append([name, f"{length:.3f} m", price, subtotal, "smzdm 250元DIY 行情"])
        cut_lengths = {}
        for route in self.cuts:
            spec = tuple(route[key] for key in CUT_SPEC)
            cut_lengths[spec] = cut_lengths.get(spec, 0) + route["cutLength"]
        for (outer, inner, radius), length_mm in sorted(cut_lengths.items()):
            price = REFERENCE_PIPE_PRICES.get((outer, inner, radius))
            length = length_mm / 1000
            subtotal = math.ceil(length) * price if price is not None else "-"
            if _finite(subtotal):
                total += subtotal
            rows.append([f"PE管 Ø{outer:g} mm", f"{length:.3f} m", price if price is not None else "-", subtotal,
                         f"外径 {outer:g} / 内径 {inner:g} / 最小弯曲半径 {radius:g} mm"])
        return self._bom_table(rows, total)

    def _bom_table(self, rows, total):
        notes = self._cut_notices() if "tubes" not in self.sections and "checks" not in self.sections else []
        if len(rows) == 1:
            return notes + [_para("当前方案暂无材料数量。", S_SMALL)]
        rows.append(["已定价材料小计", "", "", f"{total:.2f}", ""])
        return notes + [_table(rows, [57, 22, 20, 23, 55], total=True),
                        _para("价格为方案估算，采购数量和价格以确认后的采购清单为准。", S_SMALL)]


def build_report(payload: dict, lib: dict) -> bytes:
    return DesignReport(payload, lib).build()
