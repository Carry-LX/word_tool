"""Build the ESI top-one-per-mille report set, including the top-0.1-per-mille engineering report."""
from __future__ import annotations

import hashlib
import json
import re
import shutil
import zipfile
from datetime import datetime
from pathlib import Path

import fitz
from docx import Document
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt
from lxml import etree as ET

import audit_word_report
import build_esi_integrated_reports as esi_builder
import report_editorial as editorial
import report_fonts
from update_word_fields import update_word_fields


PROJECT_DIR = Path(__file__).resolve().parent.parent
OUTPUT_DIR = PROJECT_DIR / "outputs" / "esi_top1pm_20261106"
WORD_DIR = OUTPUT_DIR / "Word"
QA_DIR = OUTPUT_DIR / "QA"
ENGINEERING_PROFILE = PROJECT_DIR / "configs" / "esi_trend" / "engineering_profile.json"
FULL_REPORT_ORDER = ["0830", "0805", "0703", "0812", "1002", "1007"]
TOPIC_REPORT_ORDER = ["geosciences", "social_sciences_general"]


def read_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def set_cell_shading(cell, fill: str) -> None:
    properties = cell._tc.get_or_add_tcPr()
    shading = properties.find(qn("w:shd"))
    if shading is None:
        shading = OxmlElement("w:shd")
        properties.append(shading)
    shading.set(qn("w:fill"), fill)


def add_engineering_table(document: Document, metrics: dict[str, str]) -> None:
    table = document.add_table(rows=1, cols=2)
    table.style = "Table Grid"
    table.autofit = True
    headers = ["指标", "数值"]
    for index, header in enumerate(headers):
        cell = table.rows[0].cells[index]
        cell.text = ""
        paragraph = cell.paragraphs[0]
        editorial.set_text(paragraph, header, size=10.5)
        paragraph.runs[0].bold = True
        cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
        set_cell_shading(cell, "D9EAF7")
    for name, value in metrics.items():
        cells = table.add_row().cells
        for index, text in enumerate([name, value]):
            cells[index].text = ""
            paragraph = cells[index].paragraphs[0]
            editorial.set_text(paragraph, text, size=10.5)
            paragraph.paragraph_format.space_after = Pt(0)
            cells[index].vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER


def build_engineering_report(output_root: Path) -> dict:
    profile = read_json(ENGINEERING_PROFILE)
    source = PROJECT_DIR / profile["source_docx"]
    if sha256(source) != profile["source_sha256"]:
        raise ValueError("ESI source report hash does not match engineering profile")
    directory = output_root / "engineering"
    directory.mkdir(parents=True, exist_ok=True)
    document = Document()
    section = document.sections[0]
    section.page_width, section.page_height = Cm(21), Cm(29.7)
    section.top_margin, section.bottom_margin = Cm(1.8), Cm(1.8)
    section.left_margin, section.right_margin = Cm(2.2), Cm(2.2)
    title = document.add_paragraph(style="Title")
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    editorial.set_text(title, "同济大学ESI工程学发展分析", size=16)
    intro = document.add_paragraph()
    editorial.set_text(
        intro,
        f"本报告采用ESI“工程学”学科口径，数据截至{profile['as_of']}。"
        f"同济大学工程学处于{profile['tier']}。",
        size=10.5,
    )
    intro.paragraph_format.space_after = Pt(6)

    heading = document.add_paragraph(style="Heading 1")
    editorial.set_text(heading, "一、学科位次与阈值", size=14)
    add_engineering_table(document, profile["metrics"])
    narrative = document.add_paragraph()
    editorial.set_text(narrative, profile["narrative"], size=10.5, highlight=True)
    narrative.paragraph_format.line_spacing = 1.5
    narrative.paragraph_format.first_line_indent = Cm(0.74)
    narrative.paragraph_format.space_before = Pt(8)
    narrative.paragraph_format.space_after = Pt(6)
    narrative.paragraph_format.keep_with_next = True

    heading = document.add_paragraph(style="Heading 1")
    editorial.set_text(heading, "二、全球前万分之一机构对比", size=14)
    image_path = PROJECT_DIR / profile["figure"]["path"]
    image = document.add_paragraph()
    image.alignment = WD_ALIGN_PARAGRAPH.CENTER
    image.paragraph_format.line_spacing = 1
    image.paragraph_format.space_after = Pt(0)
    image.paragraph_format.keep_with_next = True
    image.add_run().add_picture(str(image_path), width=Cm(12.0))
    caption = document.add_paragraph()
    editorial.set_text(caption, profile["figure"]["caption"], size=10.5)
    caption.alignment = WD_ALIGN_PARAGRAPH.CENTER
    caption.paragraph_format.space_after = Pt(8)

    heading = document.add_paragraph(style="Heading 1")
    editorial.set_text(heading, "三、发展判断及建议", size=14)
    for text in profile["recommendations"]:
        paragraph = document.add_paragraph()
        editorial.set_text(paragraph, text, size=10.5)
        paragraph.paragraph_format.line_spacing = 1.5
        paragraph.paragraph_format.space_after = Pt(5)

    heading = document.add_paragraph(style="Heading 1")
    editorial.set_text(heading, "四、指标口径说明", size=14)
    for text in [
        "总被引是ESI学科层级判断的核心依据。工程学2026年7月总被引479,581，"
        "高于前万分之一阈值342,232约40.1%，说明当前位次不是阈值边缘状态。",
        "全球前万分之一机构共29个，同济大学位列全球第16位；按国内机构排序为第11位，"
        "按国内高校排序为第10位。三个位次分别对应全球、国内机构和国内高校三种比较范围。",
        "源表“万分位”为0.53，表示总被引相对前万分之一阈值的万分位口径；"
        "该数值与工程学已进入前万分之一的事实一致，阅读时不要与“前千分位”混用。",
    ]:
        paragraph = document.add_paragraph()
        editorial.set_text(paragraph, text, size=10.5)
        paragraph.paragraph_format.line_spacing = 1.5
        paragraph.paragraph_format.first_line_indent = Cm(0.74)
        paragraph.paragraph_format.space_after = Pt(4)

    note = document.add_paragraph()
    editorial.set_text(
        note,
        "数据来源：同济大学ESI参考报告（2026年10月14日快照）及表6“学校ESI学科总体情况”。",
        size=9,
    )
    note.paragraph_format.space_before = Pt(8)
    document.core_properties.title = "同济大学ESI工程学发展分析"
    out = directory / "同济大学ESI工程学_发展分析专题报告.docx"
    document.save(out)
    shutil.copy2(image_path, directory / "engineering_source_figure.png")
    result = {
        "report_id": "engineering",
        "report_type": "esi_topic_report",
        "subject": "工程学",
        "tier": profile["tier"],
        "docx_path": str(out),
        "source_docx": str(source),
        "source_sha256": profile["source_sha256"],
        "figure": profile["figure"],
        "narrative": profile["narrative"],
        "recommendations": profile["recommendations"],
    }
    write_json(directory / "revision_manifest.json", result)
    return result


def validate_report(report: dict) -> dict:
    path = Path(report["docx_path"])
    fields = update_word_fields(path)
    font_result = report_fonts.normalize_docx_fonts(path)
    report_fonts.write_font_policy_receipt(path, font_result)
    qa = audit_word_report.audit_docx(path, path.parent / "qa", render=True)
    document = Document(path)
    text = "\n".join(paragraph.text for paragraph in document.paragraphs)
    if report["report_type"] == "full_subject_report":
        if "ESI前千分之一学科发展趋势" not in text:
            raise RuntimeError(f"ESI section missing for {report['report_id']}")
    elif "千分位" not in text and "前万分之一" not in text:
        raise RuntimeError(f"ESI narrative missing for {report['report_id']}")
    toc = verify_toc(path, Path(qa["render"]["render_dir"])) if report["report_type"] == "full_subject_report" else {
        "entries": 0, "all_match": True
    }
    result = {
        "field_update": fields,
        "font_policy": font_result,
        "qa": {
            "overall_status": qa.get("overall_status"),
            "page_count": qa.get("render", {}).get("page_count"),
            "font_status": qa.get("fonts", {}).get("status"),
            "font_mismatch_count": qa.get("fonts", {}).get("mismatch_count"),
            "blank_pages": qa.get("render", {}).get("blank_pages", []),
            "sparse_pages": qa.get("render", {}).get("sparse_pages", []),
            "warnings": qa.get("warnings", []),
            "render_dir": qa.get("render", {}).get("render_dir"),
        },
        "content_check": {"status": "pass"},
        "toc": toc,
    }
    if fields.get("status") != "ok":
        raise RuntimeError(f"Field update failed for {report['report_id']}: {fields}")
    if font_result.get("status") != "ok":
        raise RuntimeError(f"Font policy failed for {report['report_id']}: {font_result}")
    if qa.get("overall_status") == "fail":
        raise RuntimeError(f"Word QA failed for {report['report_id']}: {qa.get('warnings')}")
    report["validation"] = result
    write_json(path.parent / "revision_manifest.json", report)
    return report


def verify_toc(docx_path: Path, render_dir: Path) -> dict:
    pdf_path = next(render_dir.glob("*.pdf"))
    pdf = fitz.open(pdf_path)
    compact = lambda value: re.sub(r"\s+", "", value)
    page_text = [compact(page.get_text()) for page in pdf]
    with zipfile.ZipFile(docx_path) as archive:
        root = ET.fromstring(archive.read("word/document.xml"))
    namespace = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    entries = []
    position = (2, 0)
    offset = 1
    for paragraph in root.findall(f".//{namespace}sdt//{namespace}p"):
        text = "".join(node.text or "" for node in paragraph.iter(namespace + "t"))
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
        if found is None:
            raise RuntimeError(f"TOC heading missing in PDF: {title}")
        actual_page = found[0] + 1 - offset
        if cached_page != actual_page:
            raise RuntimeError(f"TOC page mismatch for {title}: cached={cached_page}, actual={actual_page}")
        position = found
        entries.append({"heading": title, "cached_page": cached_page, "pdf_page": found[0] + 1})
    pdf.close()
    return {"entries": len(entries), "all_match": True, "details": entries}


def delivery_name(report: dict, index: int) -> str:
    subject = report.get("esi_subject") or report["subject"]
    subject = str(subject).replace("/", "-").replace("\\", "-")
    path = Path(report["docx_path"])
    return f"{index:02d}_{subject}_{path.name}"


def main() -> dict:
    if OUTPUT_DIR.exists():
        shutil.rmtree(OUTPUT_DIR)
    WORD_DIR.mkdir(parents=True)
    QA_DIR.mkdir(parents=True)
    policy = editorial.load_policy()
    build_root = OUTPUT_DIR / "build"
    build_root.mkdir(parents=True)
    reports: list[dict] = []
    for code in FULL_REPORT_ORDER:
        report = esi_builder.build_full_report(code, policy, build_root)
        report["category"] = "前千分之一"
        report["esi_subject"] = report.get("esi_section", {}).get("esi_subject") or report["subject"]
        reports.append(report)
    for key in TOPIC_REPORT_ORDER:
        report = esi_builder.build_topic_report(key, policy, build_root)
        report["category"] = "前千分之一"
        report["esi_subject"] = report["subject"]
        reports.append(report)
    engineering = build_engineering_report(build_root)
    engineering["category"] = "前万分之一（含前千分之一）"
    engineering["esi_subject"] = engineering["subject"]
    reports.append(engineering)

    for report in reports:
        validate_report(report)

    word_entries = []
    for index, report in enumerate(reports, start=1):
        source = Path(report["docx_path"])
        target = WORD_DIR / delivery_name(report, index)
        shutil.copy2(source, target)
        word_entries.append({
            "index": index,
            "report_id": report["report_id"],
            "subject": report["subject"],
            "esi_subject": report.get("esi_subject", report["subject"]),
            "esi_tier": report.get("category", ""),
            "docx": str(target),
            "sha256": sha256(target),
            "page_count": report["validation"]["qa"]["page_count"],
            "qa_status": report["validation"]["qa"]["overall_status"],
            "font_status": report["validation"]["qa"]["font_status"],
        })
        write_json(QA_DIR / f"{index:02d}_{report['report_id']}.json", report["validation"])

    manifest = {
        "generated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "status": "pass",
        "scope": {
            "top_one_per_mille_subjects": 8,
            "top_one_per_ten_thousand_subjects": 1,
            "total": 9,
            "note": "工程学已进入前万分之一，仍属于前千分之一集合；源报告表3将同济前千分之一学科数记为9（含前万分之一）。",
        },
        "font_policy": report_fonts.font_policy(),
        "reports": word_entries,
    }
    write_json(OUTPUT_DIR / "generation_manifest.json", manifest)
    readme = [
        "同济大学 ESI 前千分之一学科 Word 报告",
        "",
        "本文件夹共 9 份 Word：",
        "- 8 个 ESI 前千分之一学科；",
        "- 工程学 1 份，已进入 ESI 前万分之一，同时属于前千分之一集合。",
        "",
        "所有 Word 已统一为中文宋体、字母数字 Times New Roman，并完成目录更新和逐份渲染检查。",
        f"生成日期：{manifest['generated_at']}",
        "",
        "文件清单见 generation_manifest.json；每份 QA 结果见 QA 文件夹。",
    ]
    (OUTPUT_DIR / "README.txt").write_text("\n".join(readme) + "\n", encoding="utf-8", newline="\n")
    package = PROJECT_DIR / "outputs" / "同济大学ESI前千分之一学科Word报告_20261106.zip"
    with zipfile.ZipFile(package, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.write(OUTPUT_DIR / "README.txt", "README.txt")
        archive.write(OUTPUT_DIR / "generation_manifest.json", "generation_manifest.json")
        for entry in word_entries:
            path = Path(entry["docx"])
            archive.write(path, f"Word/{path.name}")
        for path in sorted(QA_DIR.glob("*.json")):
            archive.write(path, f"QA/{path.name}")
    manifest["package"] = str(package)
    manifest["package_sha256"] = sha256(package)
    write_json(OUTPUT_DIR / "generation_manifest.json", manifest)
    shutil.rmtree(build_root)
    print(json.dumps({
        "status": manifest["status"],
        "report_count": len(word_entries),
        "folder": str(OUTPUT_DIR),
        "package": str(package),
        "package_sha256": manifest["package_sha256"],
    }, ensure_ascii=False, indent=2))
    return manifest


if __name__ == "__main__":
    main()
