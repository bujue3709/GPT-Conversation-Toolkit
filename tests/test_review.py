"""Exercise the pager without using a real conversation or writing any files."""
import contextlib
import io
import json
import runpy
import unittest
import zipfile
from pathlib import Path

reader = runpy.run_path(str(Path(__file__).resolve().parents[1]/"codex"/"review.py"))


class PagerTests(unittest.TestCase):
    def setUp(self):
        self.sections = [
            dict(file="Review-active-0001.md", first=1, last=1, continued=False, more=True),
            dict(file="Review-active-0002.md", first=1, last=2, continued=True, more=False),
            dict(file="Review-alternative-0001.md", first=1, last=1, continued=False, more=False),
        ]
        self.text = ["📌 one\n", "two", "different branch"]
        self.manifest = dict(schema=2, review=dict(sections=self.sections),
                             counts=dict(messages=2, alternativeMessages=1, missing=0))
        self.whole = self.text[0]+self.text[1]

    def archive(self):
        fp = io.BytesIO()
        with zipfile.ZipFile(fp, "w") as z:
            z.writestr("Manifest.json", json.dumps(self.manifest))
            z.writestr("Conversation.md", self.whole)
            z.writestr("Alternatives.md", self.text[-1])
            for item, part in zip(self.sections, self.text):
                z.writestr(item['file'], part)
        return zipfile.ZipFile(fp)

    def run_review(self, *args):
        out = io.StringIO()
        with self.archive() as z, contextlib.redirect_stdout(out):
            data, sections = reader["index"](z)
            if args:
                reader["show"](z, sections, *args)
            else:
                reader["audit"](z, data, sections)
        return out.getvalue()

    def test_audit_separates_integrity_from_read(self):
        result = json.loads(self.run_review())
        self.assertEqual(result["sections"], 3)
        self.assertIn("still required", result["integrity"])

    def test_page(self):
        shown = self.run_review(1, 2)
        self.assertIn("📌 one\n", shown)
        self.assertIn("[[END 2/3", shown)
        self.assertNotIn("different branch", shown)
        self.assertIn("different branch", self.run_review(3, 3))

    def test_bounds(self):
        for bounds in [(0, 2), (1, 4), (3, 1)]:
            with self.assertRaisesRegex(ValueError, "range"):
                self.run_review(*bounds)

    def test_missing_file(self):
        self.text.pop()
        with self.assertRaisesRegex(ValueError, "inventory"):
            self.run_review()

    def test_gap(self):
        self.sections[1]["first"] = 2
        with self.assertRaisesRegex(ValueError, "gap"):
            self.run_review()

    def test_changed_content(self):
        self.whole = self.whole.replace("two", "six")
        with self.assertRaisesRegex(ValueError, "mismatch"):
            self.run_review()

    def test_unread_tail(self):
        self.whole += "more"
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            self.run_review()

    def test_unsupported_archive(self):
        self.manifest['schema'] = 1
        with self.assertRaisesRegex(ValueError, "Export again"):
            self.run_review()


if __name__ == "__main__":
    unittest.main()
