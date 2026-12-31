import io
import sys
import unittest
from collections import Counter
from pathlib import Path
from unittest.mock import patch

from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.platypus import SimpleDocTemplate, Table


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from report_diagrams import WireCircuitLegend, _WaterStrip, _WireStrip, build_schematic, valid_wire_circuits  # noqa: E402
from test_circuit import LIB
from test_pure_flush import pure_flush_graph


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

    def test_water_strips_show_every_branch_and_start_at_feed_even_with_flush_loop(self):
        graph = pure_flush_graph()
        graph['nodes'].reverse()
        definitions = {item['id']: item for item in LIB['components']}
        report = build_schematic(graph, definitions, 'water', font_name=FONT, available_width=502)
        strips = [item for item in report if isinstance(item, _WaterStrip)]
        drawn = [link for strip in strips for link in strip.links]
        self.assertEqual(drawn[0]['source'], 'n1')
        self.assertEqual(drawn[0]['target'], 'n2')
        self.assertTrue(any('续接' in strip.title for strip in strips))
        self.assertTrue(any(strip.title == 'RO 纯水出口' for strip in strips))
        self.assertTrue(any(strip.title == '冲洗支路' for strip in strips))
        self.assertEqual(len(drawn), len(graph['edges']) - 4)
        self.assertEqual(set(Counter(link['code'] for link in drawn).values()), {1})

    def test_wires_group_only_exact_common_terminal_and_preserve_jumpers(self):
        electric = [{'id': port, 'label': port, 'elec': True} for port in ('DC+', 'COM', 'NO', 'E+')]
        catalog = {'relay': {'name': '时间继电器', 'ports': electric}, 'load': {'name': '冲洗阀', 'ports': electric}}
        graph = {'nodes': [{'id': 'timer', 'component_id': 'relay'},
                           {'id': 'first', 'component_id': 'load'}, {'id': 'second', 'component_id': 'load'}],
                 'edges': [connection('timer', 'NO', 'first', 'E+'), connection('timer', 'NO', 'second', 'E+'),
                           connection('timer', 'DC+', 'timer', 'COM')]}
        report = build_schematic(graph, catalog, 'electric', font_name=FONT, available_width=502)
        shared, jumper = [item for item in report if isinstance(item, _WireStrip)]
        self.assertEqual([wire[side + '_key'] for wire, side, _ in shared.group], ['NO', 'NO'])
        wire, common, other = jumper.group[0]
        self.assertEqual((wire[common], wire[other]), ('timer', 'timer'))
        self.assertEqual((wire[common + '_key'], wire[other + '_key']), ('DC+', 'COM'))

    def test_wires_render_each_branch_color_and_group_mixed_trunk_neutrally(self):
        ports = [{'id': 'e', 'label': 'E+', 'elec': True}]
        catalog = {'terminal': {'name': '端子', 'ports': ports}}
        graph = {"nodes": [{"id": id, "component_id": "terminal"} for id in ("s", "a", "b")],
                 "edges": [connection("s", "e", "a", "e"), connection("s", "e", "b", "e")]}
        circuits = valid_wire_circuits(graph, catalog, {
            '["s","e","a","e"]': {"label": "泵控制", "color": "#005288", "dash": [2, 4]},
            '["s","e","b","e"]': {"label": "冲洗 & 阀", "color": "#221144"},
        })
        story = build_schematic(graph, catalog, "electric", font_name=FONT, available_width=480,
                                wire_circuits=circuits)
        legend = next(item for item in story if isinstance(item, WireCircuitLegend))
        self.assertEqual(legend.items, [("泵控制", "#005288", (2, 4)), ("冲洗 & 阀", "#221144", None)])
        self.assertTrue(any("冲洗 & 阀" in item for item in table_texts(story)))
        strip = next(item for item in story if isinstance(item, _WireStrip))
        from reportlab.pdfgen.canvas import Canvas
        with (patch.object(strip, "_line", wraps=strip._line) as stroke,
              patch.object(Canvas, "setDash", autospec=True, side_effect=Canvas.setDash) as dash):
            output = io.BytesIO()
            SimpleDocTemplate(output).build(story)
        self.assertTrue(output.getvalue().startswith(b"%PDF"))
        self.assertEqual([call.kwargs["color"] for call in stroke.call_args_list],
                         ["#647486", "#005288", "#221144"])
        self.assertEqual([call.kwargs["dash"] for call in stroke.call_args_list], [None, (2, 4), None])
        dash_values = [call.args[1:] for call in dash.call_args_list]
        self.assertEqual(dash_values.count((2, 4)), 2)  # the legend and the corresponding lead

    def test_bad_wire_dash_falls_back_without_losing_valid_color_and_label(self):
        catalog = {'terminal': {'ports': [{'id': 'e', 'elec': True}]}}
        graph = {"nodes": [{"id": node, "component_id": "terminal"} for node in ("a", "b")],
                 "edges": [connection("a", "e", "b", "e")]}
        key = '["a","e","b","e"]'
        for invalid in ([0, 1], [1, 1, 1], [True, 3], [5, -1], [float("inf"), 2], [40, 2], ["5", 1], "5 1"):
            with self.subTest(dash=invalid):
                circuits = valid_wire_circuits(graph, catalog, {
                    key: {"label": "公共电源", "color": "#AE4017", "dash": invalid},
                })
                self.assertEqual(circuits, {key: ("公共电源", "#ae4017", None)})


if __name__ == "__main__":
    unittest.main()
