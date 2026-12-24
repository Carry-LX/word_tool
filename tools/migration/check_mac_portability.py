"""Focused platform regressions and a read-only check of the latest Mac report."""
from __future__ import annotations

import json
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile
import xml.etree.ElementTree as ET

from common import ROOT, safe_target, save_json

sys.path.insert(0, str(ROOT / "scripts"))
import agent_runtime
import platform_runtime

CHECK_LATEST_REPORT = True
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


class PortabilityTests(unittest.TestCase):
    def test_windows_project_paths_relocate_through_external_data_links(self):
        for source in (r"E:\projects\water\word_tool\processed\ranking.sqlite",
                       "E:/projects/water/word_tool/processed/ranking.sqlite"):
            self.assertEqual(agent_runtime.resolve_project_path(source), ROOT / "processed/ranking.sqlite")
            self.assertTrue(agent_runtime.resolve_project_path(source).is_file())

    def test_relative_backslashes_and_escaping_old_paths(self):
        self.assertEqual(agent_runtime.resolve_project_path(r"configs\runtime\a.json"),
                         ROOT / "configs/runtime/a.json")
        escaped = agent_runtime.resolve_project_path("E:/word_tool/../../../secret")
        self.assertFalse(escaped.is_absolute())

    def test_restore_rejects_traversal_and_external_symlinks(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for value in ("", ".", "/tmp/escape", "../escape", r"a\..\escape", "C:/escape"):
                with self.subTest(value=value), self.assertRaises(ValueError):
                    safe_target(value, root)
            (root / "outside").symlink_to(root.parent, target_is_directory=True)
            with self.assertRaises(ValueError):
                safe_target("outside/escape", root)
            self.assertEqual(safe_target("safe/file", root), root.resolve() / "safe/file")

    def test_render_path_and_native_font(self):
        env = platform_runtime.render_environment()
        self.assertIn(str(ROOT / ".local/bin") if (ROOT / ".local/bin").is_dir()
                      else platform_runtime.settings()["renderer_bin_directories"][0],
                      env["PATH"].split(os.pathsep))
        self.assertTrue(platform_runtime.chinese_font().is_file())
        for name in ("soffice", "pdftoppm", "pdfinfo"):
            self.assertTrue(Path(platform_runtime.executable(name)).is_file())

    def test_font_mapping_preserves_namespace_declarations(self):
        from libreoffice_fields import native_fonts
        with tempfile.TemporaryDirectory() as directory:
            source, target = Path(directory) / "source.docx", Path(directory) / "target.docx"
            with ZipFile(source, "w") as archive:
                archive.writestr("word/document.xml",
                    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
                    'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" '
                    'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" mc:Ignorable="w14">'
                    '<w:rFonts w:eastAsia="SimSun" w:eastAsiaTheme="minorEastAsia"/></w:document>')
                archive.writestr("word/media/image.png", b"unchanged")
            native_fonts(source, target)
            with ZipFile(target) as archive:
                document = archive.read("word/document.xml")
                self.assertIn(b'xmlns:w14=', document)
                self.assertIn(b'eastAsia="Songti SC"', document)
                self.assertNotIn(b'eastAsiaTheme=', document)
                self.assertEqual(archive.read("word/media/image.png"), b"unchanged")

    def test_non_windows_fields_do_not_import_com(self):
        from update_word_fields import update_word_fields
        with tempfile.NamedTemporaryFile(suffix=".docx") as document:
            with patch("libreoffice_fields.update_fields", return_value={"status": "ok"}) as update:
                self.assertEqual(update_word_fields(Path(document.name))["status"], "ok")
                update.assert_called_once()

    def test_failed_field_update_is_not_reported_as_success(self):
        from update_word_fields import update_word_fields
        with tempfile.NamedTemporaryFile(suffix=".docx") as document:
            with patch("libreoffice_fields.update_fields", side_effect=RuntimeError("probe failure")):
                self.assertEqual(update_word_fields(Path(document.name))["status"], "failed")


def compact(value: str) -> str:
    return re.sub(r"\s+", "", value)


def check_report() -> dict:
    import fitz
    from demo_runtime import job_root, read_json
    from report_fonts import audit_docx_fonts
    states = sorted(job_root().glob("*/state.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    state = read_json(states[0])
    assert state["status"] == "success", state.get("error")
    report = state["report"]
    docx = Path(report["docx"])
    font_policy = audit_docx_fonts(docx)
    assert font_policy["status"] == "pass", font_policy
    pdf = fitz.open(report["pdf"])
    with ZipFile(docx) as archive:
        assert archive.testzip() is None
        document = ET.fromstring(archive.read("word/document.xml"))
        footer_fields = []
        for name in archive.namelist():
            if re.fullmatch(r"word/footer\d+\.xml", name):
                footer = ET.fromstring(archive.read(name))
                footer_fields.extend(node.text or "" for node in footer.iter(W + "instrText"))
    assert any("PAGE" in field for field in footer_fields), "Page number field lost"
    assert len(pdf) == len(report["pages"])
    assert all(Path(path).is_file() for path in report["pages"])
    fonts = {font[3] for page in pdf for font in page.get_fonts()}
    assert any("Songti" in font or "Song" in font for font in fonts), fonts
    # The retained template has an unnumbered cover and starts body numbering at 2.
    offset = 1
    page_text = [compact(page.get_text()) for page in pdf]
    cached_entries = []
    position = (2, 0)
    for paragraph in document.findall(f".//{W}sdt//{W}p"):
        text = "".join(node.text or "" for node in paragraph.iter(W + "t"))
        match = re.fullmatch(r"(.+?)(\d+)", text)
        if not match:
            continue
        title, cached_page = match.group(1), int(match.group(2))
        needle = compact(title)
        found = None
        for page_index in range(position[0], len(pdf)):
            start = position[1] if page_index == position[0] else 0
            index = page_text[page_index].find(needle, start)
            if index >= 0:
                found = (page_index, index + len(needle))
                break
        assert found is not None, f"TOC heading missing in PDF: {title}"
        actual_page = found[0] + 1 - offset
        assert cached_page == actual_page, (title, cached_page, actual_page)
        position = found
        cached_entries.append({"heading": title, "cached_page": cached_page, "pdf_page": found[0] + 1})
    assert len(cached_entries) >= 8, "TOC missing"
    footers = []
    for index in range(2, len(pdf)):
        page = pdf[index]
        expected = str(index)
        numbers = [line.strip() for line in page.get_text().splitlines()]
        assert expected in numbers, f"Missing page field {expected}"
        footers.append({"pdf_page": index + 1, "printed_page": index})
    fields = read_json(docx.with_suffix(".field_update.json"))
    assert fields["status"] == "ok" and fields["tables_of_contents_updated"] > 0
    result = {"status": "pass", "job_id": state["id"], "docx": str(docx),
              "pdf": report["pdf"], "page_count": len(pdf), "toc_entries": cached_entries,
              "font_policy": font_policy,
              "page_fields": footers, "embedded_fonts": sorted(fonts), "field_update": fields}
    save_json(ROOT / "outputs/mac_portability/report_checks.json", result)
    return result


def main():
    result = unittest.TextTestRunner(verbosity=2).run(
        unittest.defaultTestLoader.loadTestsFromTestCase(PortabilityTests))
    if not result.wasSuccessful():
        raise SystemExit(1)
    report = check_report() if CHECK_LATEST_REPORT else {}
    save_json(ROOT / "outputs/mac_portability/regression_checks.json",
              {"status": "pass", "tests": result.testsRun, "report_page_count": report.get("page_count")})
    print(json.dumps({"status": "pass", "tests": result.testsRun,
                      "toc_entries_checked": len(report.get("toc_entries", []))}))


if __name__ == "__main__":
    main()
