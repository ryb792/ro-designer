import base64
import io
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from design_export import build_design_export


PIXEL = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nJsAAAAASUVORK5CYII="
)
VIEW = {"id": "iso", "label": "等轴总览",
        "data_url": "data:image/png;base64," + base64.b64encode(PIXEL).decode("ascii")}
GRAPH = {"nodes": [], "edges": [], "assembly": {"tubes": {"lock": {"cutLength": 210}}}}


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


if __name__ == "__main__":
    unittest.main()
