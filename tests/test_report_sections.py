import base64
import io
import json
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


def view(id, label):
    buf = io.BytesIO()
    Image.new("RGB", (90, 35), "#174345").save(buf, format="PNG")
    return {"id": id, "label": label, "data_url": "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()}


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
