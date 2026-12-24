"""Preserve-format text editing for generated report DOCX files."""
from __future__ import annotations

import base64
import copy
import re
import shutil
from pathlib import Path
from typing import Any

from docx import Document
from docx.oxml.ns import qn
from docx.table import Table
from docx.text.paragraph import Paragraph

CAPTION_RE = re.compile(r"^(图|表)\s*\d+\s*[、.．]")
MAX_EDITS = 400
MAX_TEXT_LENGTH = 8000


def _has_drawing(paragraph: Paragraph) -> bool:
    return bool(paragraph._p.xpath(".//w:drawing")) or bool(paragraph._p.xpath(".//w:pict"))


def _has_field(paragraph: Paragraph) -> bool:
    return bool(paragraph._p.xpath(".//w:fldChar")) or bool(paragraph._p.xpath(".//w:instrText"))


def _paragraph_images(paragraph: Paragraph, document: Document) -> list[str]:
    images: list[str] = []
    relationship_ids: list[str] = []
    for blip in paragraph._p.xpath(".//a:blip"):
        relationship_id = blip.get(qn("r:embed")) or blip.get(qn("r:link"))
        if relationship_id:
            relationship_ids.append(relationship_id)
    if not relationship_ids:
        for node in paragraph._p.xpath(".//v:imagedata"):
            relationship_id = node.get(qn("r:id"))
            if relationship_id:
                relationship_ids.append(relationship_id)
    for relationship_id in dict.fromkeys(relationship_ids):
        part = document.part.related_parts.get(relationship_id)
        if part is None or not hasattr(part, "blob"):
            continue
        content_type = getattr(part, "content_type", "") or "image/png"
        encoded = base64.b64encode(part.blob).decode("ascii")
        images.append(f"data:{content_type};base64,{encoded}")
    return images


def _block_class(paragraph: Paragraph, text: str, nonempty_index: int) -> str:
    style = paragraph.style.name if paragraph.style is not None else ""
    if style.startswith("Heading 1"):
        return "heading1"
    if style.startswith("Heading 2"):
        return "heading2"
    if style.startswith("Heading"):
        return "heading2"
    if CAPTION_RE.match(text):
        return "caption"
    if nonempty_index <= 2 and len(text) <= 80:
        return "title"
    return "body"


def document_payload(docx_path: Path, include_images: bool = False) -> dict[str, Any]:
    docx_path = Path(docx_path).resolve()
    document = Document(docx_path)
    blocks: list[dict[str, Any]] = []
    paragraph_index = 0
    table_index = 0
    nonempty_index = 0
    for child in document.element.body.iterchildren():
        if child.tag == qn("w:p"):
            paragraph = Paragraph(child, document)
            text = paragraph.text
            has_drawing = _has_drawing(paragraph)
            images = _paragraph_images(paragraph, document) if include_images and has_drawing else []
            field = _has_field(paragraph)
            if text.strip() or has_drawing:
                nonempty_index += 1
                block_kind = "image" if has_drawing and not text.strip() else _block_class(paragraph, text.strip(), nonempty_index)
                blocks.append({
                    "id": f"p:{paragraph_index}",
                    "kind": block_kind,
                    "paragraph_index": paragraph_index,
                    "text": text,
                    "images": images,
                    "editable": not field and bool(text.strip()),
                    "read_only_reason": "字段内容由目录或表单生成" if field else ("" if text.strip() else "图片保留原样"),
                })
            paragraph_index += 1
        elif child.tag == qn("w:tbl"):
            table = Table(child, document)
            rows: list[list[dict[str, Any]]] = []
            for row_index, row in enumerate(table.rows):
                cells: list[dict[str, Any]] = []
                for column_index, cell in enumerate(row.cells):
                    cells.append({
                        "id": f"t:{table_index}:r{row_index}:c{column_index}",
                        "table_index": table_index,
                        "row": row_index,
                        "column": column_index,
                        "text": cell.text,
                        "editable": True,
                    })
                rows.append(cells)
            blocks.append({
                "id": f"t:{table_index}",
                "kind": "table",
                "table_index": table_index,
                "rows": rows,
                "editable": True,
            })
            table_index += 1
    return {
        "blocks": blocks,
        "stats": {
            "paragraphs": len(document.paragraphs),
            "tables": len(document.tables),
            "inline_shapes": len(document.inline_shapes),
            "editable_blocks": sum(1 for block in blocks if block.get("editable")),
        },
    }


def _replace_paragraph_text(paragraph: Paragraph, text: str) -> None:
    runs = list(paragraph.runs)
    if not runs:
        paragraph.add_run(text)
        return
    runs[0].text = text
    for run in runs[1:]:
        element = run._r
        parent = element.getparent()
        if parent is not None:
            parent.remove(element)


def _replace_cell_text(cell: Any, text: str) -> None:
    paragraphs = list(cell.paragraphs)
    if not paragraphs:
        cell.text = text
        return
    _replace_paragraph_text(paragraphs[0], text.replace("\r\n", "\n").replace("\n", " "))
    for paragraph in paragraphs[1:]:
        element = paragraph._p
        parent = element.getparent()
        if parent is not None:
            parent.remove(element)


def apply_document_edits(source_docx: Path, target_docx: Path, edits: list[dict[str, Any]]) -> dict[str, Any]:
    source_docx = Path(source_docx).resolve()
    target_docx = Path(target_docx).resolve()
    if not source_docx.is_file():
        raise FileNotFoundError("source document not found")
    if source_docx == target_docx:
        raise ValueError("target document must differ from source document")
    if not isinstance(edits, list) or len(edits) > MAX_EDITS:
        raise ValueError("edits 格式不正确或数量过多")
    target_docx.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source_docx, target_docx)
    document = Document(target_docx)
    applied: list[dict[str, Any]] = []
    for edit in edits:
        if not isinstance(edit, dict):
            raise ValueError("每条 edit 必须是对象")
        kind = edit.get("kind")
        text_value = edit.get("text")
        if not isinstance(text_value, str):
            raise ValueError("text 必须是字符串")
        text_value = text_value.replace("\r\n", "\n").replace("\r", "\n")
        if len(text_value) > MAX_TEXT_LENGTH:
            raise ValueError("单段文本超过长度限制")
        if kind == "paragraph":
            try:
                index = int(edit.get("index"))
            except (TypeError, ValueError) as exc:
                raise ValueError("paragraph index 无效") from exc
            if index < 0 or index >= len(document.paragraphs):
                raise ValueError(f"paragraph index 超出范围：{index}")
            paragraph = document.paragraphs[index]
            if _has_field(paragraph):
                raise ValueError("目录或字段段落不能直接编辑")
            before = paragraph.text
            if before == text_value:
                continue
            _replace_paragraph_text(paragraph, text_value)
            applied.append({"kind": "paragraph", "index": index, "before": before[:120], "after": text_value[:120]})
        elif kind == "cell":
            table_value, row_value, column_value = edit.get("table"), edit.get("row"), edit.get("column")
            try:
                table_index, row_index, column_index = int(table_value), int(row_value), int(column_value)
            except (TypeError, ValueError) as exc:
                raise ValueError("表格坐标无效") from exc
            if not (0 <= table_index < len(document.tables)):
                raise ValueError("table index 超出范围")
            table = document.tables[table_index]
            if not (0 <= row_index < len(table.rows)) or not (0 <= column_index < len(table.columns)):
                raise ValueError("表格单元格坐标超出范围")
            cell = table.cell(row_index, column_index)
            before = cell.text
            if before == text_value:
                continue
            _replace_cell_text(cell, text_value)
            applied.append({"kind": "cell", "table": table_index, "row": row_index, "column": column_index, "before": before[:120], "after": text_value[:120]})
        else:
            raise ValueError("不支持的编辑类型")
    document.save(target_docx)
    return {"applied_count": len(applied), "changes": applied}
