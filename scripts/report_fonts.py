"""Apply and audit the report-wide Chinese and Latin font policy in DOCX files."""
from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any
from zipfile import BadZipFile, ZipFile

from lxml import etree as ET


PROJECT_DIR = Path(__file__).resolve().parents[1]
RUNTIME_PROFILE_PATH = PROJECT_DIR / "configs" / "runtime" / "agent_runtime_profile.json"
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
DEFAULT_CHINESE_FONT = "\u5b8b\u4f53"
DEFAULT_LATIN_FONT = "Times New Roman"
THEME_FONT_ATTRIBUTES = ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme")
TEXT_PART_PATTERN = re.compile(
    r"^word/(document|styles|stylesWithEffects|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$"
)


def font_policy() -> dict[str, str]:
    policy = {
        "chinese_font": DEFAULT_CHINESE_FONT,
        "latin_font": DEFAULT_LATIN_FONT,
    }
    try:
        payload = json.loads(RUNTIME_PROFILE_PATH.read_text(encoding="utf-8"))
        configured = payload.get("word_pipeline", {}).get("font_policy", {})
    except (OSError, json.JSONDecodeError):
        configured = {}
    if isinstance(configured, dict):
        for key in policy:
            value = str(configured.get(key, "")).strip()
            if value:
                policy[key] = value
    return policy


def text_members(docx_path: Path) -> list[str]:
    with ZipFile(docx_path) as archive:
        return sorted(
            name
            for name in archive.namelist()
            if TEXT_PART_PATTERN.fullmatch(name) or name.startswith("word/glossary/")
        )


def _set_rfonts(fonts: ET._Element, chinese_font: str, latin_font: str) -> bool:
    before = dict(fonts.attrib)
    for key in THEME_FONT_ATTRIBUTES:
        fonts.attrib.pop(W + key, None)
    for key in ("ascii", "hAnsi", "cs"):
        fonts.set(W + key, latin_font)
    fonts.set(W + "eastAsia", chinese_font)
    return before != dict(fonts.attrib)


def _ensure_rfonts(properties: ET._Element, chinese_font: str, latin_font: str) -> bool:
    fonts = properties.find(W + "rFonts")
    if fonts is not None:
        return _set_rfonts(fonts, chinese_font, latin_font)
    fonts = ET.Element(W + "rFonts")
    _set_rfonts(fonts, chinese_font, latin_font)
    position = 1 if len(properties) and properties[0].tag == W + "rStyle" else 0
    properties.insert(position, fonts)
    return True


def _insert_style_properties(style: ET._Element) -> ET._Element:
    properties = style.find(W + "rPr")
    if properties is not None:
        return properties
    properties = ET.Element(W + "rPr")
    position = len(style)
    for index, child in enumerate(style):
        if child.tag in {W + "tblPr", W + "trPr", W + "tcPr", W + "tblStylePr"}:
            position = index
            break
    style.insert(position, properties)
    return properties


def _insert_conditional_properties(conditional: ET._Element) -> ET._Element:
    properties = conditional.find(W + "rPr")
    if properties is not None:
        return properties
    properties = ET.Element(W + "rPr")
    position = len(conditional)
    for index, child in enumerate(conditional):
        if child.tag in {W + "tblPr", W + "trPr", W + "tcPr"}:
            position = index
            break
    conditional.insert(position, properties)
    return properties


def _normalize_styles(root: ET._Element, chinese_font: str, latin_font: str) -> tuple[int, int]:
    added = 0
    changed = 0
    defaults = root.find(W + "docDefaults")
    if defaults is None:
        defaults = ET.Element(W + "docDefaults")
        root.insert(0, defaults)
    rpr_default = defaults.find(W + "rPrDefault")
    if rpr_default is None:
        rpr_default = ET.SubElement(defaults, W + "rPrDefault")
    default_rpr = rpr_default.find(W + "rPr")
    if default_rpr is None:
        default_rpr = ET.SubElement(rpr_default, W + "rPr")
    if _ensure_rfonts(default_rpr, chinese_font, latin_font):
        added += 1
    for style in root.findall(W + "style"):
        properties = _insert_style_properties(style)
        if properties.find(W + "rFonts") is None:
            added += 1
        if _ensure_rfonts(properties, chinese_font, latin_font):
            changed += 1
        for conditional in style.iter(W + "tblStylePr"):
            conditional_properties = _insert_conditional_properties(conditional)
            if conditional_properties.find(W + "rFonts") is None:
                added += 1
            if _ensure_rfonts(conditional_properties, chinese_font, latin_font):
                changed += 1
    return added, changed


def _normalize_member(
    root: ET._Element,
    member: str,
    chinese_font: str,
    latin_font: str,
) -> dict[str, int]:
    fonts_normalized = 0
    added = 0
    for fonts in root.iter(W + "rFonts"):
        if _set_rfonts(fonts, chinese_font, latin_font):
            fonts_normalized += 1
    styles_changed = 0
    if member == "word/styles.xml":
        added, styles_changed = _normalize_styles(root, chinese_font, latin_font)
    return {
        "rfonts_normalized": fonts_normalized,
        "rfonts_added": added,
        "styles_changed": styles_changed,
    }


def normalize_docx_fonts(
    docx_path: Path,
    chinese_font: str | None = None,
    latin_font: str | None = None,
) -> dict[str, Any]:
    policy = font_policy()
    chinese_font = chinese_font or policy["chinese_font"]
    latin_font = latin_font or policy["latin_font"]
    docx_path = Path(docx_path).resolve()
    result: dict[str, Any] = {
        "status": "pending",
        "docx_path": str(docx_path),
        "chinese_font": chinese_font,
        "latin_font": latin_font,
        "changed_members": [],
        "rfonts_normalized": 0,
        "rfonts_added": 0,
        "styles_changed": 0,
    }
    if not docx_path.is_file():
        result["status"] = "missing_docx"
        return result

    temporary = docx_path.with_name(docx_path.name + ".fonts.tmp")
    try:
        with ZipFile(docx_path) as source:
            members = set(source.namelist())
            with ZipFile(temporary, "w") as output:
                for item in source.infolist():
                    data = source.read(item.filename)
                    if item.filename in members and (
                        TEXT_PART_PATTERN.fullmatch(item.filename)
                        or item.filename.startswith("word/glossary/")
                    ):
                        root = ET.fromstring(data)
                        before = ET.tostring(root)
                        counts = _normalize_member(root, item.filename, chinese_font, latin_font)
                        after = ET.tostring(root)
                        if after != before:
                            data = ET.tostring(root, encoding="utf-8", xml_declaration=True)
                            result["changed_members"].append(item.filename)
                        for key, value in counts.items():
                            result[key] += value
                    output.writestr(item, data)
        os.replace(temporary, docx_path)
    except (BadZipFile, ET.XMLSyntaxError, OSError) as exc:
        temporary.unlink(missing_ok=True)
        result.update(status="failed", error=f"{type(exc).__name__}: {exc}")
        return result

    verification = audit_docx_fonts(docx_path, chinese_font, latin_font)
    result["verification"] = verification
    result["status"] = "ok" if verification["status"] == "pass" else "failed"
    return result


def audit_docx_fonts(
    docx_path: Path,
    chinese_font: str | None = None,
    latin_font: str | None = None,
) -> dict[str, Any]:
    policy = font_policy()
    chinese_font = chinese_font or policy["chinese_font"]
    latin_font = latin_font or policy["latin_font"]
    result: dict[str, Any] = {
        "status": "pending",
        "expected_chinese_font": chinese_font,
        "expected_latin_font": latin_font,
        "checked_members": 0,
        "rfonts_count": 0,
        "mismatch_count": 0,
        "missing_default_font": False,
        "styles_without_font": [],
        "mismatch_samples": [],
    }
    try:
        with ZipFile(docx_path) as archive:
            members = [
                name
                for name in archive.namelist()
                if TEXT_PART_PATTERN.fullmatch(name) or name.startswith("word/glossary/")
            ]
            for member in members:
                root = ET.fromstring(archive.read(member))
                result["checked_members"] += 1
                for fonts in root.iter(W + "rFonts"):
                    result["rfonts_count"] += 1
                    actual = (
                        fonts.get(W + "ascii"),
                        fonts.get(W + "hAnsi"),
                        fonts.get(W + "eastAsia"),
                    )
                    theme_attributes = [
                        key for key in THEME_FONT_ATTRIBUTES if fonts.get(W + key) is not None
                    ]
                    if actual != (latin_font, latin_font, chinese_font) or theme_attributes:
                        result["mismatch_count"] += 1
                        if len(result["mismatch_samples"]) < 12:
                            result["mismatch_samples"].append(
                                {
                                    "member": member,
                                    "ascii": actual[0],
                                    "hAnsi": actual[1],
                                    "eastAsia": actual[2],
                                    "theme_attributes": theme_attributes,
                                }
                            )
                if member == "word/styles.xml":
                    defaults = root.find(f"./{W}docDefaults/{W}rPrDefault/{W}rPr/{W}rFonts")
                    result["missing_default_font"] = defaults is None
                    result["styles_without_font"] = [
                        style.get(W + "styleId", "")
                        for style in root.findall(W + "style")
                        if style.find(f"./{W}rPr/{W}rFonts") is None
                    ][:20]
    except (BadZipFile, ET.XMLSyntaxError, OSError) as exc:
        result.update(status="fail", error=f"{type(exc).__name__}: {exc}")
        return result

    failed = bool(
        result["mismatch_count"]
        or result["missing_default_font"]
        or result["styles_without_font"]
        or not result["rfonts_count"]
    )
    result["status"] = "fail" if failed else "pass"
    return result


def write_font_policy_receipt(docx_path: Path, payload: dict[str, Any]) -> Path:
    path = Path(docx_path).with_suffix(".font_policy.json")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    return path
