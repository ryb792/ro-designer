import base64
import io
import json
import re
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))
import report


LIBRARY = json.loads((BACKEND / "data" / "components.json").read_text(encoding="utf-8"))


def sample_graph():
    return {
        "nodes": [{"id": "refilter", "component_id": "pipe", "params": {"length_m": 1.2}},
                  {"id": "drain", "component_id": "pipe", "params": {"length_m": 2.5}}],
        "edges": [{"from_node": "refilter", "from_port": "out", "to_node": "drain", "to_port": "in"}],
    }


def view(id, label, size=(90, 35)):
    buf = io.BytesIO()
    Image.new("RGB", size, "#174345").save(buf, format="PNG")
    return {"id": id, "label": label, "data_url": "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()}


def page_orientations(pdf):
    boxes = re.findall(rb"/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]", pdf)
    return ["landscape" if float(width) > float(height) else "portrait" for width, height in boxes]


class ReportSectionTests(unittest.TestCase):
    def test_explicit_sections_only_render_selected_content_and_preserve_order(self):
        with patch.object(report, "Paragraph", wraps=report.Paragraph) as paragraphs:
            result = report.build_report({
                "sections": ["bom", "components", "bom"],
                "graph": sample_graph(),
                "assembly_details": {"components": [
                    {"id": "refilter", "label": "第一级超长净水设计实例标签完整显示",
                     "size": [130, 180, 305], "position": [200, 140, 50], "rotation": [0, 45, 0],
                     "ports": [{"id": "in", "label": "进水接口", "position": [1, 2, 3], "normal": [1, 0, 0]}]},
                ]},
            }, LIBRARY)
        self.assertTrue(result.startswith(b"%PDF-"))
        printed = [call.args[0] for call in paragraphs.call_args_list]
        self.assertLess(printed.index("材料清单与估算"), printed.index("元件与安装数据"))
        self.assertNotIn("项目总览", printed)
        self.assertNotIn("水路原理图", printed)
        self.assertTrue(any("第一级超长净水设计实例标签完整显示" in value for value in printed))
        self.assertTrue(any("进水接口" in value for value in printed))

    def test_selected_png_views_keep_aspect_and_omit_invalid_files(self):
        photos = [view("iso", "等轴总览"), {"id": "top", "label": "坏图", "data_url": "data:image/png;base64,YmxhaA=="}]
        with (patch.object(report, "Image", wraps=report.Image) as images,
              patch.object(report, "Paragraph", wraps=report.Paragraph) as paragraphs):
            pdf = report.build_report({"sections": ["assembly"], "assembly_views": photos}, LIBRARY)
        self.assertTrue(pdf.startswith(b"%PDF-"))
        self.assertIn(b"/Subtype /Image", pdf)
        self.assertEqual(len(images.call_args_list), 1)
        shape = images.call_args.kwargs
        self.assertAlmostEqual(shape["width"] / shape["height"], 90 / 35)
        self.assertTrue(any("等轴总览" in call.args[0] for call in paragraphs.call_args_list))
        self.assertFalse(any("坏图" in call.args[0] for call in paragraphs.call_args_list))

    def test_none_selected_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "至少选择"):
            report.build_report({"sections": []}, LIBRARY)

    def test_selected_iso_appears_once_as_cover_hero(self):
        with patch.object(report, "Image", wraps=report.Image) as images:
            pdf = report.build_report({"sections": ["overview", "assembly"],
                                       "assembly_views": [view("iso", "等轴总览")]}, LIBRARY)
        self.assertEqual(len(images.call_args_list), 1)
        self.assertIn(b"/Count 1", pdf)

    def test_canvas_images_keep_aspect_and_choose_a4_fit_independently(self):
        images = [view("combined", "外部标签", (320, 135)), view("water", "另一名称", (110, 270))]
        with (patch.object(report, "Image", wraps=report.Image) as shapes,
              patch.object(report, "Paragraph", wraps=report.Paragraph) as paragraphs):
            pdf = report.build_report({"sections": ["overview", "schematic", "bom"],
                                       "schematic_views": images, "graph": sample_graph()}, LIBRARY)
        self.assertEqual(page_orientations(pdf), ["portrait", "landscape", "portrait", "portrait"])
        self.assertEqual(len(shapes.call_args_list), 2)
        for shape, ratio in zip(shapes.call_args_list, [320 / 135, 110 / 270], strict=True):
            self.assertAlmostEqual(shape.kwargs["width"] / shape.kwargs["height"], ratio)
        titles = [call.args[0] for call in paragraphs.call_args_list]
        self.assertLess(titles.index("水电总图"), titles.index("水路图"))
        self.assertNotIn("外部标签", titles)
        self.assertNotIn("水路原理图", titles)

    def test_schematic_only_starts_in_landscape_without_an_empty_portrait_page(self):
        pdf = report.build_report({"sections": ["schematic"],
                                   "schematic_views": [view("electric", "")], "title": "专用接线图"}, LIBRARY)
        self.assertEqual(page_orientations(pdf), ["landscape"])

    def test_canvas_circuit_legend_uses_only_known_electrical_edges_and_keeps_page_fit(self):
        graph = sample_graph()
        graph["nodes"].extend([{"id": "power", "component_id": "power"},
                               {"id": "board", "component_id": "controller"}])
        graph["edges"].extend([
            {"from_node": "power", "from_port": "e_plus", "to_node": "board", "to_port": "dc_plus"},
            {"from_node": "power", "from_port": "e_minus", "to_node": "board", "to_port": "dc_minus"},
        ])
        supply = '["power","e_plus","board","dc_plus"]'
        payload = {
            "logical_graph": graph, "sections": ["schematic"],
            "schematic_views": [view("combined", "", (300, 100)), view("water", "", (100, 300)),
                                view("electric", "", (80, 240))],
            "wire_circuits": {
                supply: {"id": "power", "label": " 公共电源\t + ", "color": "#AE4017", "dash": [7, 3]},
                '["power","e_minus","board","dc_minus"]': {"label": "格式错误", "color": "red"},
                '["refilter","out","drain","in"]': {"label": "水路", "color": "#005288"},
                '["missing","out","board","dc_minus"]': {"label": "不存在", "color": "#221144"},
            },
        }
        with patch.object(report, "WireCircuitLegend", wraps=report.WireCircuitLegend) as legends:
            pdf = report.build_report(payload, LIBRARY)
        self.assertEqual(page_orientations(pdf), ["landscape", "portrait", "portrait"])
        self.assertEqual(legends.call_count, 2)
        for legend in legends.call_args_list:
            self.assertEqual(legend.args[0], {supply: ("公共电源 +", "#ae4017", (7, 3))})

    def test_schematic_rejects_missing_invalid_or_duplicate_capture(self):
        valid = view("combined", "水电总图")
        broken = {"id": "electric", "data_url": "data:image/png;base64,YmxhaA=="}
        for capture in (None, [], [valid, valid], [valid, broken], [view("bad", "无效")]):
            with self.subTest(capture=capture), self.assertRaisesRegex(ValueError, "原理图图像无效"):
                report.build_report({"sections": ["schematic"], "schematic_views": capture}, LIBRARY)

    def test_simulation_labels_virtual_pipes_with_cut_ids(self):
        graph = {
            "nodes": [{"id": "vp", "component_id": "pipe", "params": {"assembly_route": True}}],
            "edges": [{"from_node": "pump", "from_port": "out", "to_node": "vp", "to_port": "in"},
                      {"from_node": "vp", "from_port": "out", "to_node": "tap", "to_port": "in"}],
        }
        design = report.DesignReport({"graph": graph, "sections": ["simulation"], "assembly_cut": {"routes": [{
            "id": '["pump","out","tap","in"]', "tag": "T-17",
            "outerDiameter": 6.35, "innerDiameter": 4.318, "minBendRadius": 25.4, "cutLength": 810.5,
        }]}}, LIBRARY)
        self.assertEqual(design.pipe_labels, {"vp": "T-17"})


if __name__ == "__main__":
    unittest.main()
