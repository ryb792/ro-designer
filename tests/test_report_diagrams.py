import io
import sys
import unittest
from pathlib import Path

from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.platypus import SimpleDocTemplate, Table


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from report_diagrams import build_schematic  # noqa: E402


FONT = "STSong-Light"
pdfmetrics.registerFont(UnicodeCIDFont(FONT))


def connection(source, source_port, target, target_port):
    return {"from_node": source, "from_port": source_port, "to_node": target, "to_port": target_port}


def table_texts(flowables):
    return [
        " ".join(paragraph.getPlainText() for row in flowable._cellvalues for paragraph in row)
        for flowable in flowables if isinstance(flowable, Table)
    ]


class ReportDiagramsTests(unittest.TestCase):
    def test_schematic_names_are_complete_and_water_and_electrical_links_are_separate(self):
        label = "左侧加长防滴漏进水过滤组件与独立电控端子"
        catalog = {
            "combined": {"name": label, "ports": [
                {"id": "water_out", "label": "出水快接"},
                {"id": "signal_out", "label": "继电器输出−", "elec": True},
            ]},
            "tank": {"name": "储水元件", "ports": [{"id": "in", "label": "储水口"}]},
            "control": {"name": "控制器", "ports": [{"id": "in", "label": "信号输入", "elec": True}]},
        }
        graph = {
            "nodes": [{"id": "a", "component_id": "combined"}, {"id": "b", "component_id": "tank"},
                      {"id": "c", "component_id": "control"}],
            "edges": [connection("a", "water_out", "b", "in"), connection("a", "signal_out", "c", "in")],
        }
        water = build_schematic(graph, catalog, "water", font_name=FONT, available_width=480)
        electric = build_schematic(graph, catalog, "electric", font_name=FONT, available_width=480)
        water_text, electric_text = (" ".join(table_texts(pages)) for pages in (water, electric))
        self.assertIn(f"C01 · {label}", water_text)
        self.assertIn("W01 C01", water_text)
        self.assertIn("出水快接 C02 · 储水元件 储水口", water_text)
        self.assertNotIn("信号输入", water_text)
        self.assertIn(f"C01 · {label}", electric_text)
        self.assertIn("E01 C01", electric_text)
        self.assertIn("继电器输出- C03 · 控制器 信号输入", electric_text)
        self.assertNotIn("储水口", electric_text)
        output = io.BytesIO()
        SimpleDocTemplate(output).build(water + electric)
        self.assertTrue(output.getvalue().startswith(b"%PDF"))

    def test_long_custom_name_of_unlinked_component_gets_an_untruncated_index(self):
        long_name = "柜内第一排进口侧净水过滤瓶体安装总成" * 12
        graph = {"nodes": [{"id": "filter", "component_id": "cartridge"}]}
        definitions = {"cartridge": {"name": "滤芯", "ports": [{"id": "in", "label": "入口"}]}}
        report = build_schematic(graph, definitions, "water", {"filter": long_name}, FONT, 350)
        self.assertIn(f"C01 {long_name}", " ".join(table_texts(report)))


if __name__ == "__main__":
    unittest.main()
