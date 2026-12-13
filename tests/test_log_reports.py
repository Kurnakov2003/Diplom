"""Regression checks: python3 -m unittest discover -s tests -p 'test_log_reports.py'."""

import csv
import importlib
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python/log_analyzer"))
from demo_deliveries import seed_demo_deliveries
from reports import analytics, export_csv, export_html


class LogReportTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.old_db = os.environ.get("LOG_ANALYZER_DB_PATH")
        os.environ["LOG_ANALYZER_DB_PATH"] = str(Path(self.temp.name) / "test.sqlite3")
        import cli
        self.cli = importlib.reload(cli)
        self.conn = self.cli.connect()
        self.conn.execute("DELETE FROM events")
        self.conn.execute("DELETE FROM notifications")
        self.conn.commit()

    def tearDown(self):
        self.conn.close()
        if self.old_db is None:
            os.environ.pop("LOG_ANALYZER_DB_PATH", None)
        else:
            os.environ["LOG_ANALYZER_DB_PATH"] = self.old_db
        self.temp.cleanup()

    def insert(self, timestamp="2026-11-17T10:00:00Z", level="error",
               source="auth", message="Session error", name="sample.log"):
        self.conn.execute(
            "INSERT INTO events(timestamp,level,source,message,file_name,line_number) VALUES(?,?,?,?,?,1)",
            (timestamp, level, source, message, name),
        )
        self.conn.commit()

    def test_demo_is_idempotent_and_does_not_change_real_history(self):
        self.conn.execute("DELETE FROM app_meta WHERE key='demo_deliveries_v1'")
        self.conn.execute(
            """INSERT INTO notifications(rule_name,message,status,event_count,created_at)
               VALUES('Real rule','Real message','queued',1,'2026-11-17T10:00:00Z')"""
        )
        self.conn.commit()
        seed_demo_deliveries(self.conn)
        seed_demo_deliveries(self.conn)
        rows = self.conn.execute("SELECT * FROM notifications").fetchall()
        self.assertEqual(len(rows), 13)
        demos = [row for row in rows if row["rule_name"].startswith("[ДЕМО]")]
        self.assertEqual(len(demos), 12)
        self.assertEqual({row["status"] for row in demos}, {"sent", "queued", "failed"})
        self.assertTrue(all(row["rule_id"] is None for row in demos))
        self.assertEqual(rows[0]["message"], "Real message")

    def test_analytics_filters_totals_and_zero_intervals(self):
        self.insert()
        self.insert("2026-11-17T12:00:00Z")
        self.insert(level="info")
        result = analytics(self.conn, {
            "from": "2026-11-17T10:00:00Z", "to": "2026-11-17T12:00:00Z",
            "level": "error", "source": "AUTH", "search": "session",
        })
        self.assertEqual(result["stats"]["total"], 2)
        self.assertEqual([row["count"] for row in result["timeline"]], [1, 0, 1])
        self.assertEqual(result["sources"], [{"name": "auth", "count": 2}])

    def test_empty_and_daily_analytics(self):
        result = analytics(self.conn, {})
        self.assertEqual(result["stats"]["total"], 0)
        self.assertEqual(result["timeline"], [])
        self.insert("2026-11-10T12:00:00Z")
        self.insert("2026-11-17T12:00:00Z")
        result = analytics(self.conn, {})
        self.assertEqual(result["granularity"], "day")
        self.assertEqual(len(result["timeline"]), 8)
        self.assertEqual(sum(row["count"] for row in result["timeline"]), 2)

    def test_source_ranking_is_explicitly_top_ten(self):
        for index in range(14):
            self.insert(source=f"source-{index}")
        result = analytics(self.conn, {})
        self.assertEqual(result["sourceTotal"], 14)
        self.assertEqual(len(result["sources"]), 10)
        self.assertEqual(result["stats"]["total"], 14)

    def test_extreme_timestamps_do_not_expand_to_millions_of_empty_buckets(self):
        self.insert("2026-11-17T10:00:00Z")
        self.insert("9999-12-31T12:00:00Z")
        result = analytics(self.conn, {})
        self.assertGreater(result["bucketDays"], 1)
        self.assertLessEqual(len(result["timeline"]), 3661)
        self.assertEqual(sum(row["count"] for row in result["timeline"]), 2)

    def test_csv_exports_every_matching_row_not_just_page(self):
        for index in range(137):
            self.insert(message=f"Session {index}")
        self.insert(level="info")
        destination = Path(self.temp.name) / "report.csv"
        export_csv(self.conn, {"level": "error"}, destination)
        with destination.open(encoding="utf-8-sig", newline="") as stream:
            rows = list(csv.reader(stream, delimiter=";"))
        self.assertEqual(len(rows), 138)
        self.assertEqual({row[2] for row in rows[1:]}, {"error"})

    def test_export_escapes_html_and_csv_formula_cells(self):
        self.insert(source='<script>alert("source")</script>',
                    message='  =HYPERLINK("https://example.invalid");\nnext')
        self.insert(source="<img src=x onerror=alert(1)>", message="<b>unsafe</b>")
        csv_file = Path(self.temp.name) / "report.csv"
        html_file = Path(self.temp.name) / "report.html"
        export_csv(self.conn, {}, csv_file)
        export_html(self.conn, {"source": "<", "search": ""}, html_file)
        with csv_file.open(encoding="utf-8-sig", newline="") as stream:
            rows = list(csv.reader(stream, delimiter=";"))
        self.assertTrue(any(row[4].startswith("'  =") for row in rows[1:]))
        self.assertTrue(any("\nnext" in row[4] for row in rows[1:]))
        html = html_file.read_text()
        self.assertNotIn("<script>", html)
        self.assertNotIn("<img src=x", html)
        self.assertIn("&lt;script&gt;", html)
        self.assertIn("<svg", html)
        self.assertNotIn('<script src=', html)
        self.assertIn("Событий: 2", html)


if __name__ == "__main__":
    unittest.main()
