import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))
import report


class ReportCutListTests(unittest.TestCase):
    def test_pdf_counts_valid_cuts_once_and_omits_stale_simulation_with_drafts(self):
        library = json.loads((BACKEND / "data" / "components.json").read_text(encoding="utf-8"))
        assembly_cut = {
            "draftCount": 1,
            "routes": [
                {"tag": "T-0000000000001", "from": "泵 · 出水", "to": "快接阀 · 进水",
                 "outerDiameter": 6.35, "innerDiameter": 4.318, "minBendRadius": 25.4, "cutLength": 800},
                {"tag": "T-0000000000002", "from": "快接阀 · 出水", "to": "龙头 · 进水",
                 "outerDiameter": 6.35, "innerDiameter": 4.0, "minBendRadius": 29, "cutLength": 200},
            ],
        }
        graph = {"nodes": [
            {"id": "route-virtual", "component_id": "pipe",
             "params": {"size": "2分", "length_m": 15, "assembly_route": True}},
            {"id": "original-straight", "component_id": "pipe", "params": {"size": "3分", "length_m": 0.4}},
        ], "edges": []}
        with patch.object(report, "_table", wraps=report._table) as tables:
            pdf = report.build_report({
                "graph": graph, "assembly_cut": assembly_cut,
                "result": {"ok": True},  # Deliberately stale and incomplete.
            }, library)
        self.assertTrue(pdf.startswith(b"%PDF-"))
        report_rows = [call.args[0] for call in tables.call_args_list]
        self.assertEqual([table[0][0] for table in report_rows], ["元件", "配件", "管段编号"])
        self.assertEqual([row[1:4] for row in report_rows[1][1:-1]],
                         [["0.400 m", 2, 2], ["0.200 m", "—", "—"], ["0.800 m", 1, 1]])
        self.assertEqual([row[-1] for row in report_rows[2][1:]], ["800.0", "200.0"])

    def test_legacy_pipe_without_cut_payload_still_appears_in_cost_table(self):
        library = json.loads((BACKEND / "data" / "components.json").read_text(encoding="utf-8"))
        graph = {"nodes": [{"id": "tube", "component_id": "pipe", "params": {"length_m": 0.6}}]}
        with patch.object(report, "_table", wraps=report._table) as tables:
            pdf = report.build_report({"graph": graph}, library)
        self.assertTrue(pdf.startswith(b"%PDF-"))
        self.assertIn(["PE管 2分", "0.600 m", 1, 1, "smzdm 250元DIY 行情"], tables.call_args.args[0])

    def test_pdf_flags_conflicted_locks_and_counts_only_ready_locks(self):
        library = json.loads((BACKEND / "data" / "components.json").read_text(encoding="utf-8"))
        ready = {"tag": "T-READY", "locked": True, "from": "泵", "to": "快接阀",
                 "outerDiameter": 6.35, "innerDiameter": 4.318, "minBendRadius": 25.4, "cutLength": 800}
        conflict = {**ready, "tag": "T-REVIEW", "valid": False, "cutLength": 2100}
        with (patch.object(report, "_table", wraps=report._table) as tables,
              patch.object(report, "Paragraph", wraps=report.Paragraph) as paragraphs):
            pdf = report.build_report({
                "assembly_cut": {"draftCount": 1, "lockedConflictCount": 1, "routes": [ready, conflict]},
            }, library)
        self.assertTrue(pdf.startswith(b"%PDF-"))
        report_rows = {call.args[0][0][0]: call.args[0] for call in tables.call_args_list}
        self.assertIn("0.800 m", report_rows["配件"][1])
        self.assertEqual(report_rows["管段编号"][1][0], "T-READY · 已锁定")
        self.assertNotIn("T-REVIEW", str(report_rows))
        self.assertTrue(any("2 段已锁定水管待复核" in call.args[0] for call in paragraphs.call_args_list))


if __name__ == "__main__":
    unittest.main()
