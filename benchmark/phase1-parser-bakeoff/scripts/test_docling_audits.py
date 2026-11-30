#!/usr/bin/env python3
"""Unit tests for format-specific Docling ground-truth audits."""
from __future__ import annotations

import io
import tempfile
import unittest
import zipfile
from pathlib import Path

from run_docling import audit_csv, audit_docx_table_truth, audit_nested_archive


class DoclingAuditTests(unittest.TestCase):
    def test_docx_table_requires_exact_shape_and_all_expected_cells(self):
        truth = {"table_cells": [["A", "B"], ["C", "D"]]}
        exact = [{"rows": 2, "columns": 2, "cell_texts": ["A", "B", "C", "D"]}]
        audit = audit_docx_table_truth(exact, truth)
        self.assertTrue(audit["all_cells_found"])
        self.assertTrue(audit["table_shape_matches"])

        oversized = [{"rows": 3, "columns": 2, "cell_texts": ["A", "B", "C", "D"]}]
        audit = audit_docx_table_truth(oversized, truth)
        self.assertTrue(audit["all_cells_found"])
        self.assertFalse(audit["table_shape_matches"])

    def test_csv_audit_checks_row_count_and_markers(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.csv"
            path.write_text("name,value\nХмельницький,42\n", encoding="utf-8")
            audit = audit_csv(path, {
                "row_count": 2,
                "required_text": ["Хмельницький", "42"],
            })
        self.assertEqual(audit["status"], "read")
        self.assertEqual(audit["row_count_including_header"], 2)
        self.assertTrue(all(check["found"] for check in audit["required_markers"]))

    def test_nested_archive_audit_distinguishes_outer_and_nested_entries(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "nested.zip"
            inner_buffer = io.BytesIO()
            with zipfile.ZipFile(inner_buffer, "w") as inner:
                inner.writestr("data.csv", "id,value\n1,ok\n")
            with zipfile.ZipFile(path, "w") as outer:
                outer.writestr("readme.txt", "ARCHIVE-ROOT-SONNE")
                outer.writestr("level1/inner-one.zip", inner_buffer.getvalue())
            audit = audit_nested_archive(path, {
                "archive_entries": ["readme.txt", "level1/inner-one.zip"],
                "required_text": ["ARCHIVE-ROOT-SONNE"],
            })
        self.assertEqual(audit["status"], "audited-separately-from-document-parser")
        self.assertEqual(audit["expected_entries_missing"], [])
        self.assertEqual(audit["nested_entries"]["level1/inner-one.zip"], ["data.csv"])
        self.assertTrue(audit["required_text_checks"][0]["found"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
