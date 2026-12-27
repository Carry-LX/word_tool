"""Refresh fields and TOCs through a disposable native LibreOffice Basic profile."""
from __future__ import annotations

import json
import os
import signal
import shutil
import subprocess
import sys
import tempfile
from lxml import etree as ET
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from xml.sax.saxutils import escape

from platform_runtime import executable, render_environment, settings
from report_fonts import normalize_docx_fonts

TIMEOUT_SECONDS = 150
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
BASIC = '''
Sub Main
    sourceURL = "__SOURCE_URL__"
    targetURL = "__TARGET_URL__"
    receiptURL = "__RECEIPT_URL__"
    On Error GoTo Failed
    fileNumber = FreeFile
    Open ConvertFromURL(receiptURL) For Output As #fileNumber
    Print #fileNumber, "STARTED"
    Close #fileNumber
    Dim opts(2) As New com.sun.star.beans.PropertyValue
    opts(0).Name = "Hidden"
    opts(0).Value = True
    opts(1).Name = "UpdateDocMode"
    opts(1).Value = 3
    opts(2).Name = "MacroExecutionMode"
    opts(2).Value = 0
    doc = StarDesktop.loadComponentFromURL(sourceURL, "_blank", 0, opts())
    indexes = doc.getDocumentIndexes()
    For pass = 1 To 3
        doc.refresh()
        For i = 0 To indexes.getCount() - 1
            indexes.getByIndex(i).update()
        Next i
    Next pass
    doc.getTextFields().refresh()
    fields = doc.getTextFields().createEnumeration()
    fieldCount = 0
    While fields.hasMoreElements()
        item = fields.nextElement()
        fieldCount = fieldCount + 1
    Wend
    pageCount = doc.CurrentController.PageCount
    indexCount = indexes.getCount()
    Dim storeOptions(1) As New com.sun.star.beans.PropertyValue
    storeOptions(0).Name = "FilterName"
    storeOptions(0).Value = "Office Open XML Text"
    storeOptions(1).Name = "Overwrite"
    storeOptions(1).Value = True
    doc.storeAsURL(targetURL, storeOptions())
    fileNumber = FreeFile
    Open ConvertFromURL(receiptURL) For Output As #fileNumber
    Print #fileNumber, CStr(fieldCount) & "," & CStr(indexCount) & "," & CStr(pageCount)
    Close #fileNumber
    doc.close(True)
    StarDesktop.terminate()
    Exit Sub
Failed:
    fileNumber = FreeFile
    Open ConvertFromURL(receiptURL) For Output As #fileNumber
    Print #fileNumber, "ERROR " & CStr(Err) & " " & Error$
    Close #fileNumber
    StarDesktop.terminate()
End Sub
'''


def inspect_fields(path: Path) -> dict:
    with ZipFile(path) as archive:
        root = ET.fromstring(archive.read("word/document.xml"))
    instructions = [node.text or "" for node in root.iter(W + "instrText")]
    return {"toc_fields": sum("TOC " in value for value in instructions),
            "instructions": instructions}


def native_fonts(source: Path, target: Path) -> None:
    """Use fonts present in both the native and headless macOS renderers."""
    with ZipFile(source) as archive, ZipFile(target, "w", ZIP_DEFLATED) as output:
        for item in archive.infolist():
            data = archive.read(item.filename)
            if item.filename.startswith("word/") and item.filename.endswith(".xml"):
                root = ET.fromstring(data)
                for row in root.iter(W + "tr"):
                    properties = row.find(W + "trPr")
                    if properties is None:
                        properties = ET.SubElement(row, W + "trPr")
                    split = properties.find(W + "cantSplit")
                    if split is None:
                        split = ET.SubElement(properties, W + "cantSplit")
                    split.set(W + "val", "1")
                for fonts in root.iter(W + "rFonts"):
                    fonts.set(W + "eastAsia", "Songti SC")
                    for key in ("eastAsiaTheme", "asciiTheme", "hAnsiTheme"):
                        fonts.attrib.pop(W + key, None)
                    fonts.set(W + "ascii", "Times New Roman")
                    fonts.set(W + "hAnsi", "Times New Roman")
                    fonts.set(W + "cs", "Times New Roman")
                if item.filename == "word/styles.xml":
                    for style in root.iter(W + "style"):
                        if style.get(W + "styleId") not in {"TOC1", "TOC2"}:
                            continue
                        paragraph = style.find(W + "pPr")
                        if paragraph is None:
                            paragraph = ET.SubElement(style, W + "pPr")
                        spacing = paragraph.find(W + "spacing")
                        if spacing is None:
                            spacing = ET.SubElement(paragraph, W + "spacing")
                        for key, value in dict(before="0", after="40", line="260", lineRule="exact").items():
                            spacing.set(W + key, value)
                        snap = paragraph.find(W + "snapToGrid")
                        if snap is None:
                            snap = ET.SubElement(paragraph, W + "snapToGrid")
                        snap.set(W + "val", "0")
                        run = style.find(W + "rPr")
                        if run is None:
                            run = ET.SubElement(style, W + "rPr")
                        for tag in ("sz", "szCs"):
                            size = run.find(W + tag)
                            if size is None:
                                size = ET.SubElement(run, W + tag)
                            size.set(W + "val", "20")
                data = ET.tostring(root, encoding="utf-8", xml_declaration=True)
            output.writestr(item, data)


def update_fields(path: Path) -> dict:
    before = inspect_fields(path)
    local_settings = settings()
    configured_soffice = local_settings.get("field_update_soffice") or local_settings.get("soffice")
    soffice = Path(configured_soffice) if configured_soffice and Path(configured_soffice).is_file() else Path(executable("soffice"))
    temporary_root = "/private/tmp" if sys.platform == "darwin" and Path("/private/tmp").is_dir() else None
    with tempfile.TemporaryDirectory(prefix="word_tool_fields_", dir=temporary_root) as directory:
        temporary = Path(directory)
        profile = temporary / "profile"
        command = [str(soffice), f"-env:UserInstallation={profile.as_uri()}",
                   "--headless", "--invisible", "--norestore", "--nodefault"]
        env = render_environment()
        # First-run initialization otherwise replaces pre-created Basic libraries.
        subprocess.run([*command, "--terminate_after_init"], env=env, check=True,
                       capture_output=True, timeout=30)
        standard = profile / "user/basic/Standard"
        standard.mkdir(parents=True, exist_ok=True)
        target = temporary / "updated.docx"
        receipt = temporary / "receipt.txt"
        source = temporary / "input.docx"
        native_fonts(path, source)
        basic = BASIC.replace("__SOURCE_URL__", source.as_uri()).replace(
            "__TARGET_URL__", target.as_uri()).replace("__RECEIPT_URL__", receipt.as_uri())
        (standard / "script.xlb").write_text(
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<!DOCTYPE library:library PUBLIC "-//OpenOffice.org//DTD OfficeDocument 1.0//EN" "library.dtd">'
            '<library:library xmlns:library="http://openoffice.org/2000/library" library:name="Standard" '
            'library:readonly="false" library:passwordprotected="false">'
            '<library:element library:name="MacFields"/></library:library>', encoding="utf-8")
        (standard / "MacFields.xba").write_text(
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<!DOCTYPE script:module PUBLIC "-//OpenOffice.org//DTD OfficeDocument 1.0//EN" "module.dtd">'
            '<script:module xmlns:script="http://openoffice.org/2000/script" script:name="MacFields" '
            'script:language="StarBasic">' + escape(basic) + '</script:module>', encoding="utf-8")
        with subprocess.Popen([*command, "macro:///Standard.MacFields.Main"], stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, text=True, env=env, start_new_session=True) as process:
            try:
                stdout, stderr = process.communicate(timeout=TIMEOUT_SECONDS)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.communicate()
                evidence = receipt.read_text() if receipt.exists() else "Macro did not start"
                raise RuntimeError(f"LibreOffice field update timed out: {evidence}") from None
        evidence = receipt.read_text().strip() if receipt.is_file() else ""
        if process.returncode or not target.is_file() or not evidence or evidence.startswith("ERROR"):
            raise RuntimeError(f"LibreOffice field update failed: {evidence}; {stderr[-2000:]}")
        fields, indexes, pages = map(int, evidence.split(","))
        after = inspect_fields(target)
        if before["toc_fields"] and (not indexes or not after["toc_fields"]):
            raise RuntimeError("The updated DOCX lost its TOC or no TOC was refreshed.")
        font_result = normalize_docx_fonts(target)
        if font_result.get("status") != "ok":
            raise RuntimeError(f"Could not restore the report font policy after field update: {font_result}")
        # Keep the replacement on the destination filesystem (data may be external).
        replacement = path.with_name(path.name + ".fields.tmp")
        try:
            shutil.copyfile(target, replacement)
            os.replace(replacement, path)
        finally:
            replacement.unlink(missing_ok=True)
        result = dict(status="ok", backend="libreoffice_basic", docx_path=str(path), reason="",
                      fields_updated=fields, tables_of_contents_updated=indexes, writer_page_count_before_export=pages,
                      toc_fields_before=before["toc_fields"], toc_fields_after=after["toc_fields"], update_passes=3,
                      font_policy=font_result)
        result["font_policy"]["docx_path"] = str(path)
        path.with_suffix(".field_update.json").write_text(
            json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return result
