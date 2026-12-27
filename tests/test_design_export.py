import base64
import csv
import io
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from design_export import build_design_export
import report


PIXEL = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nJsAAAAASUVORK5CYII="
)
VIEW = {"id": "iso", "label": "等轴总览",
        "data_url": "data:image/png;base64," + base64.b64encode(PIXEL).decode("ascii")}
GRAPH = {"nodes": [], "edges": [], "assembly": {"tubes": {"lock": {"cutLength": 210}}}}


def steady_run():
    return {"id": "steady-1", "name": "两种方案/验收", "kind": "steady", "mode": "assembly",
            "result": {"ok": True, "summary": {"perm_flow_lmin": 0.25}}}


def dynamic_run():
    return {
        "id": "dynamic-1", "name": "两种方案:验收", "kind": "dynamic", "mode": "schematic",
        "created_at": "2026-12-26T09:00:00Z",
        "result": {"ok": False, "status": "cancelled", "duration_s": 30, "elapsed_s": 10, "totals": {"flush_l": 0.04},
                   "samples": [
                       {"time_s": 0, "tank_volume_l": 4.8, "tank_pressure_bar": 2.2, "tank_tds_ppm": None},
                       {"time_s": 2, "phase": "before", "tank_volume_l": 4.8, "tank_pressure_bar": 2.2},
                       {"time_s": 2, "phase": "after", "tank_volume_l": 4.8, "tank_pressure_bar": 2.2,
                        "flows_lmin": {"tank": -0.18, "flush": 0.18}, "pumps": {"n6": False},
                        "valves": {"=n24": True}, "component_flows_lmin": {"n24:main": 0.18}},
                       {"time_s": 10, "tank_volume_l": 4.78, "tank_pressure_bar": 2.15},
                   ],
                   "events": [{"time_s": 2, "kind": "valve_change", "component_id": "=n24",
                               "before": False, "after": True, "reason": '开始计时，阀门"打开"'}],
                   "diagnostics": [{"time_s": 10, "message": "用户取消，结果仅包含已计算时段"}]},
    }


class DesignExportTests(unittest.TestCase):
    def test_a_single_selected_file_downloads_without_an_archive(self):
        name, content_type, data = build_design_export(
            {"files": ["project"], "project_data": {"graph": GRAPH}}, {}, "厨下"
        )
        self.assertEqual(name, "厨下-方案.json")
        self.assertEqual(content_type, "application/json")
        self.assertEqual(json.loads(data)["graph"], GRAPH)

    def test_archive_includes_only_selected_files(self):
        name, content_type, data = build_design_export({
            "files": ["project", "bom", "views"], "sections": ["simulation"],
            "project_data": {"graph": GRAPH}, "bom_csv": "\ufeff材料,数量\r\n接头,2\r\n",
            "cut_csv": "\ufeff未选择", "assembly_views": [VIEW],
        }, {}, "客户方案")
        self.assertEqual((name, content_type), ("客户方案-设计资料.zip", "application/zip"))
        with ZipFile(io.BytesIO(data)) as bundle:
            self.assertEqual(set(bundle.namelist()), {"客户方案-方案.json", "客户方案-材料清单.csv", "客户方案-等轴总览.png"})
            self.assertEqual(bundle.read("客户方案-等轴总览.png"), PIXEL)
            self.assertIn("接头,2", bundle.read("客户方案-材料清单.csv").decode("utf-8-sig"))

    def test_selected_report_chapters_and_views_are_forwarded(self):
        payload = {"files": ["pdf"], "sections": ["assembly", "hydraulic"], "assembly_views": [VIEW]}
        with patch("design_export.build_report", return_value=b"%PDF-stub") as report:
            self.assertEqual(build_design_export(payload, {}, "户型A"),
                             ("户型A.pdf", "application/pdf", b"%PDF-stub"))
            report.assert_called_once_with(payload, {})

    def test_rejects_empty_or_invalid_view_selection(self):
        for views in ([], [{**VIEW, "data_url": "data:image/png;base64,!!"}], [VIEW, VIEW]):
            with self.subTest(views=views), self.assertRaises(ValueError):
                build_design_export({"files": ["views"], "assembly_views": views}, {}, "柜内")

    def test_legacy_single_simulation_keeps_filename_and_json_shape(self):
        payload = {"files": ["simulation"], "simulation_mode": "原理图", "result": steady_run()["result"]}
        name, content_type, data = build_design_export(payload, {}, "柜内")
        self.assertEqual((name, content_type), ("柜内-仿真.json", "application/json"))
        self.assertEqual(json.loads(data), {"title": "柜内", "mode": "原理图", "result": payload["result"]})

    def test_selected_runs_write_steady_json_and_two_complete_dynamic_csvs(self):
        runs = [dynamic_run(), steady_run()]
        payload = {"files": ["simulation"], "simulation_runs": runs}
        name, content_type, data = build_design_export(payload, {}, "客户方案")
        self.assertEqual((name, content_type), ("客户方案-设计资料.zip", "application/zip"))
        with ZipFile(io.BytesIO(data)) as bundle:
            self.assertEqual(bundle.namelist(), [
                "客户方案-01-两种方案验收-动态时序.csv",
                "客户方案-01-两种方案验收-动态事件.csv",
                "客户方案-02-两种方案验收-稳态仿真.json",
            ])
            timeseries, events, steady = [bundle.read(item) for item in bundle.namelist()]
        self.assertTrue(timeseries.startswith(b"\xef\xbb\xbf") and events.startswith(b"\xef\xbb\xbf"))
        rows = list(csv.DictReader(io.StringIO(timeseries.decode("utf-8-sig"))))
        self.assertEqual([row["时间 (s)"] for row in rows], ["0", "2", "2", "10"])
        self.assertEqual([row["采样相位"] for row in rows], ["", "切换前", "切换后", ""])
        self.assertEqual(rows[0]["桶水 TDS (ppm)"], "")
        self.assertEqual(rows[2]["桶净流量 (L/min)"], "-0.18")
        self.assertEqual(rows[2]["流路 n24:main (L/min)"], "0.18")
        event = next(csv.DictReader(io.StringIO(events.decode("utf-8-sig"))))
        self.assertEqual(event["元件 ID"], "'=n24")
        self.assertEqual((event["切换前"], event["切换后"]), ("关", "开"))
        self.assertEqual(event["原因"], '开始计时，阀门"打开"')
        self.assertEqual(json.loads(steady)["result"], runs[1]["result"])

    def test_explicit_empty_and_duplicate_or_invalid_runs_are_rejected(self):
        bad_time = dynamic_run()
        bad_time["result"]["samples"][0]["time_s"] = float("inf")
        for runs in ([], [steady_run(), steady_run()], [bad_time]):
            with self.subTest(runs=runs), self.assertRaisesRegex(ValueError, "仿真"):
                build_design_export({"files": ["simulation"], "simulation_runs": runs}, {}, "柜内")

    def test_pdf_uses_only_selected_runs_and_includes_partial_status_and_events(self):
        with patch.object(report, "Paragraph", wraps=report.Paragraph) as paragraphs:
            _, _, data = build_design_export({"files": ["pdf"], "sections": ["simulation"],
                                              "simulation_runs": [dynamic_run()], "result": steady_run()["result"]}, {}, "柜内")
        self.assertTrue(data.startswith(b"%PDF-"))
        printed = "\n".join(call.args[0] for call in paragraphs.call_args_list)
        for phrase in ("已取消", "两种方案:验收", "时序曲线", "关键事件", "阀门切换", "时限内未达到"):
            self.assertIn(phrase, printed)
        self.assertNotIn("废水比（废 / 纯）", printed)

    def test_quality_run_adds_chart_and_csv_columns_with_unknowns(self):
        run = dynamic_run()
        run['result']['quality'] = {'first_cup_complete': False, 'first_cup_collected_l': 0.1,
                                    'first_cup_l': 0.25, 'first_cup_avg_tds_ppm': 24.75}
        run['result']['samples'][0]['quality'] = {'faucet_tds_ppm': None, 'feed_tds_ppm': 300}
        run['result']['samples'][2]['quality'] = {'faucet_tds_ppm': 24.75, 'faucet_flow_lmin': 0.37,
                                                  'permeate_tds_ppm': 0, 'flush_tds_ppm': 22}
        payload = {'files': ['pdf', 'simulation'], 'sections': ['simulation'], 'simulation_runs': [run]}
        with patch.object(report, 'Paragraph', wraps=report.Paragraph) as paragraphs:
            _, _, data = build_design_export(payload, {}, '水质')
        with ZipFile(io.BytesIO(data)) as bundle:
            pdf = next(name for name in bundle.namelist() if name.endswith('.pdf'))
            csv_name = next(name for name in bundle.namelist() if name.endswith('动态时序.csv'))
            self.assertTrue(bundle.read(pdf).startswith(b'%PDF-'))
            rows = list(csv.DictReader(io.StringIO(bundle.read(csv_name).decode('utf-8-sig'))))
            self.assertEqual(rows[0]['取水 TDS (ppm)'], '')
            self.assertEqual(rows[2]['取水 TDS (ppm)'], '24.75')
            self.assertEqual(rows[2]['膜纯水侧 TDS (ppm)'], '0')
        printed = '\n'.join(call.args[0] for call in paragraphs.call_args_list)
        self.assertIn('动态水质预测', printed)
        self.assertIn('仿真时段内未取满', printed)


if __name__ == "__main__":
    unittest.main()
