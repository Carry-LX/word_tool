"""Per-artifact previews and grounded explanations for the local report workbench."""
from __future__ import annotations

import csv
import json
import os
import re
from pathlib import Path
from typing import Any

import agent_runtime
from demo_runtime import PROJECT_DIR, job_root, now, read_json, write_json

AI_PROMPT_VERSION = "chart-ai-v1"
PREVIEW_NAMES = ("chart.png", "table.png")
DATA_NAMES = ("chart_data.csv", "table_data.csv", "table_matrix.csv")
SPEC_NAMES = ("chart_spec.json", "table_spec.json")
ARTIFACT_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,160}$")
ARTIFACT_CACHE: dict[str, tuple[tuple[int, int], dict[str, Any]]] = {}

COLUMN_LABELS = {
    "ranking_source": "榜单来源",
    "ranking_subject_raw": "榜单学科口径",
    "ranking_subject_display": "榜单学科口径",
    "ranking_subject_or_area": "榜单学科口径",
    "university_name_cn": "高校",
    "university_name_en": "高校英文名",
    "rank_raw": "排名",
    "rank_midpoint": "排名中位值",
    "ranking_year": "排名年度",
    "release_year": "发布年度",
    "indicator_group": "指标类别",
    "indicator_name": "指标",
    "display_indicator_name": "指标",
    "weight_percent": "权重(%)",
    "weight_raw": "原始权重",
    "raw_group": "指标大类",
    "link_value": "权重/数值",
    "period": "统计周期",
    "paper_field": "论文领域",
    "WOS_documents": "WOS 论文数",
    "times_cited": "总被引次数",
    "WOS_documents_relative_rank": "论文数相对排名",
    "times_cited_relative_rank": "总被引相对排名",
    "citation_impact": "篇均被引影响",
    "citation_impact_relative_rank": "篇均被引影响相对排名",
    "CNCI": "CNCI",
    "CNCI_relative_rank": "CNCI 相对排名",
    "documents_top_1": "前 1% 高被引论文数",
    "documents_top_1_relative_rank": "前 1% 高被引论文数相对排名",
    "highly_cited_papers": "高被引论文数",
    "highly_cited_papers_relative_rank": "高被引论文数相对排名",
    "international_documents": "国际合著论文数",
    "international_documents_relative_rank": "国际合著论文数相对排名",
    "pct_international_documents": "国际合著论文占比",
    "pct_international_documents_relative_rank": "国际合著占比相对排名",
    "score": "得分",
    "total_score": "总分",
    "country_or_region": "国家或地区",
    "is_tongji": "是否同济",
    "metric_value": "指标值",
    "metric_rank_midpoint": "指标排名中位值",
    "relative_rank": "相对排名",
    "relative_ratio": "相对比值",
    "paper_count": "论文数",
    "citations": "被引次数",
}


def _safe_artifact_id(artifact_id: str) -> str:
    value = str(artifact_id or "").strip()
    if not ARTIFACT_ID_PATTERN.fullmatch(value):
        raise LookupError("artifact not found")
    return value


def _is_within(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def _job_dir(job_id: str) -> Path:
    if not re.fullmatch(r"[0-9a-f]{32}", str(job_id or "")):
        raise LookupError("job not found")
    return (job_root() / job_id).resolve()


def locate_run_dir(job_id: str, state: dict[str, Any]) -> Path | None:
    root = _job_dir(job_id)
    candidates: list[str] = []
    if state.get("artifact_run_dir"):
        candidates.append(str(state["artifact_run_dir"]))
    report = state.get("report") or {}
    if report.get("run_dir"):
        candidates.append(str(report["run_dir"]))
    for value in candidates:
        path = Path(value).resolve()
        if _is_within(path, root) and path.is_dir():
            return path
    subject_root = root / "subject"
    if subject_root.is_dir():
        rows = [path for path in subject_root.iterdir() if path.is_dir() and (path / "artifacts").is_dir()]
        if rows:
            return max(rows, key=lambda path: path.stat().st_mtime)
    return None


def _readiness_rows(run_dir: Path | None) -> dict[str, dict[str, str]]:
    if not run_dir:
        return {}
    path = run_dir / "artifact_readiness.csv"
    if not path.is_file():
        return {}
    with path.open(encoding="utf-8-sig", newline="") as handle:
        return {str(row.get("artifact_id") or ""): row for row in csv.DictReader(handle)}


def progress_from_disk(run_dir: Path | None) -> list[dict[str, Any]]:
    if not run_dir:
        return []
    readiness = _readiness_rows(run_dir)
    summary = read_json(run_dir / "artifacts" / "artifact_generation_summary.json", default={})
    rows = summary.get("results") if isinstance(summary, dict) else None
    result: list[dict[str, Any]] = []
    if isinstance(rows, list):
        for index, row in enumerate(rows):
            if not isinstance(row, dict) or not row.get("artifact_id"):
                continue
            artifact_id = str(row["artifact_id"])
            info = readiness.get(artifact_id, {})
            status = str(row.get("status") or "generated")
            result.append({
                "id": artifact_id,
                "label": info.get("label") or artifact_id,
                "type": info.get("artifact_type") or ("chart" if artifact_id.startswith("figure_") else "table"),
                "status": status,
                "message": row.get("reason") or ("已生成" if status == "generated" else ""),
                "elapsed_seconds": row.get("elapsed_seconds"),
                "order": index + 1,
            })
        return result
    artifacts_dir = run_dir / "artifacts"
    if not artifacts_dir.is_dir():
        return []
    for index, directory in enumerate(sorted(path for path in artifacts_dir.iterdir() if path.is_dir())):
        artifact_id = directory.name
        info = readiness.get(artifact_id, {})
        has_preview = any((directory / name).is_file() for name in PREVIEW_NAMES)
        result.append({
            "id": artifact_id,
            "label": info.get("label") or artifact_id,
            "type": info.get("artifact_type") or ("chart" if artifact_id.startswith("figure_") else "table"),
            "status": "generated" if has_preview else "skipped",
            "message": "",
            "order": index + 1,
        })
    return result


def _truncate(value: Any, limit: int = 180) -> str:
    text = "" if value is None else str(value).strip()
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _column_label(column: str) -> str:
    return COLUMN_LABELS.get(column, column.replace("_", " "))


def _read_csv(path: Path) -> tuple[list[str], list[dict[str, str]]]:
    with path.open(encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        columns = [str(column) for column in (reader.fieldnames or []) if column]
        rows = [{str(key): ("" if value is None else str(value)) for key, value in row.items()} for row in reader]
    return columns, rows


def _artifact_signature(path: Path) -> tuple[int, int]:
    if not path.is_dir():
        return (0, 0)
    files = [item for item in path.iterdir() if item.is_file() and item.suffix.lower() in {".csv", ".json", ".png"}]
    if not files:
        return (0, 0)
    return (max(int(item.stat().st_mtime_ns) for item in files), sum(int(item.stat().st_size) for item in files))


def _profile_artifact(artifact_dir: Path) -> dict[str, Any]:
    primary = next((artifact_dir / name for name in DATA_NAMES if (artifact_dir / name).is_file()), None)
    spec = next((read_json(artifact_dir / name, default={}) for name in SPEC_NAMES if (artifact_dir / name).is_file()), {})
    artifact_type = spec.get("artifact_type") or ("chart" if artifact_dir.name.startswith("figure_") else "table")
    preview = next((artifact_dir / name for name in PREVIEW_NAMES if (artifact_dir / name).is_file()), None)
    if not primary:
        return {
            "artifact_type": artifact_type,
            "has_preview": bool(preview),
            "preview_file": str(preview) if preview else "",
            "summary": "该素材未生成可用数据表。",
            "highlights": [],
            "data_preview": {"file": "", "columns": [], "rows": [], "row_count": 0},
            "profile": {},
        }
    columns, rows = _read_csv(primary)
    tongji_rows = [
        row for row in rows
        if any("同济" in str(value) or "tongji" in str(value).lower() for value in row.values())
    ]
    preview_rows: list[dict[str, str]] = []
    for row in tongji_rows[:2] + rows[:5]:
        if row not in preview_rows:
            preview_rows.append(row)
        if len(preview_rows) >= 6:
            break
    preview_columns = columns[:5]
    skip_columns = {
        "fact_id", "weight_id", "source_file", "source_sheet", "source_row", "notes", "alias_type",
        "indicator_norm", "ranking_subject_norm", "ranking_subject_alias", "source_ranking_subject_raw",
    }
    def profileable(column: str) -> bool:
        return column not in skip_columns and not column.lower().endswith("_id") and column.lower() != "id"

    category_priority = [
        "ranking_source", "indicator_group", "indicator_name", "ranking_subject_raw",
        "university_name_cn", "period", "country_or_region",
    ]
    category_values: dict[str, list[str]] = {}
    for column in category_priority + [item for item in columns[:18] if item not in category_priority]:
        if not profileable(column):
            continue
        values = list(dict.fromkeys(row.get(column, "").strip() for row in rows if row.get(column, "").strip()))
        if 2 <= len(values) <= 8:
            category_values[column] = values[:8]
        if len(category_values) >= 4:
            break

    measure_tokens = ("percent", "weight", "rank", "score", "rate", "ratio", "value", "count", "documents", "citations", "cited")
    def measure_score(column: str) -> int:
        name = column.lower()
        if name in {"ranking_year", "release_year", "source_row"} or name.endswith("_id"):
            return -100
        return sum(4 for token in measure_tokens if token in name)

    numeric_stats: dict[str, dict[str, float | int]] = {}
    candidate_columns = sorted((item for item in columns if profileable(item)), key=lambda item: (-measure_score(item), columns.index(item)))
    for column in candidate_columns:
        numbers: list[float] = []
        for row in rows[:1500]:
            raw = row.get(column, "").strip().replace(",", "").replace("%", "")
            if not raw or raw.lower() in {"nan", "none", "null"}:
                continue
            try:
                numbers.append(float(raw))
            except ValueError:
                continue
        if len(numbers) >= max(2, len(rows[:1500]) // 2) and measure_score(column) > 0:
            numeric_stats[column] = {
                "n": len(numbers),
                "min": round(min(numbers), 4),
                "max": round(max(numbers), 4),
                "mean": round(sum(numbers) / len(numbers), 4),
            }
        if len(numeric_stats) >= 4:
            break

    highlights: list[str] = [f"数据表共 {len(rows)} 行、{len(columns)} 个字段。"]
    for column, values in list(category_values.items())[:2]:
        highlights.append(f"{_column_label(column)}包括：{'、'.join(_truncate(value, 36) for value in values[:5])}。")
    source_column = next((item for item in ["ranking_source", "source"] if item in columns), None)
    rank_column = next((item for item in ["rank_raw", "world_rank", "rank"] if item in columns), None)
    if source_column and rank_column:
        samples: list[str] = []
        seen_sources: set[str] = set()
        for row in tongji_rows + rows:
            source = row.get(source_column, "").strip()
            rank = row.get(rank_column, "").strip()
            if source and rank and source not in seen_sources:
                seen_sources.add(source)
                samples.append(f"{source} {_truncate(rank, 24)}")
            if len(samples) >= 3:
                break
        if samples:
            highlights.insert(1, "当前位次：" + "、".join(samples) + "。")
    for column, stats in list(numeric_stats.items())[:2]:
        highlights.append(
            f"{_column_label(column)}范围 {stats['min']:g}–{stats['max']:g}，均值 {stats['mean']:g}。"
        )
    summary = " ".join(highlights[:2]).strip()
    profile = {
        "primary_file": primary.name,
        "row_count": len(rows),
        "columns": columns[:16],
        "category_values": category_values,
        "numeric_stats": numeric_stats,
        "sample_rows": [{key: _truncate(value, 140) for key, value in row.items()} for row in rows[:5]],
        "tongji_rows": [{key: _truncate(value, 140) for key, value in row.items()} for row in tongji_rows[:3]],
    }
    return {
        "artifact_type": artifact_type,
        "has_preview": bool(preview),
        "preview_file": str(preview) if preview else "",
        "summary": summary,
        "highlights": highlights[:4],
        "data_preview": {
            "file": primary.name,
            "columns": [_column_label(column) for column in preview_columns],
            "rows": [[_truncate(row.get(column, ""), 80) for column in preview_columns] for row in preview_rows[:4]],
            "row_count": len(rows),
        },
        "profile": profile,
    }


def inspect_artifact(artifact_dir: Path) -> dict[str, Any]:
    key = str(artifact_dir.resolve())
    signature = _artifact_signature(artifact_dir)
    cached = ARTIFACT_CACHE.get(key)
    if cached and cached[0] == signature:
        return cached[1]
    info = _profile_artifact(artifact_dir)
    ARTIFACT_CACHE[key] = (signature, info)
    return info


def _narrative_context(run_dir: Path | None, artifact_id: str) -> dict[str, Any]:
    if not run_dir:
        return {}
    bundle = read_json(run_dir / "narrative_generation" / "narrative_generation_bundle.json", default={})
    tasks = bundle.get("tasks", []) if isinstance(bundle, dict) else []
    matches = [task for task in tasks if str(task.get("artifact_id") or "") == artifact_id]
    if not matches:
        return {}
    first = matches[0]
    decision = first.get("word_assembly_decision") or {}
    return {
        "purpose": first.get("generation_hint") or "",
        "caption": first.get("reference_caption") or "",
        "section": decision.get("section") or "",
        "segment_keys": [str(task.get("segment_key") or "") for task in matches if task.get("segment_key")],
    }


def _public_ai(payload: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(payload, dict) or not payload.get("status"):
        return {"status": "not_requested"}
    allowed = {
        "status", "analysis", "key_points", "cautions", "provider", "model", "generated_at",
        "reason", "prompt_version", "source_file", "grounding_warnings",
    }
    return {key: payload[key] for key in allowed if key in payload}


def public_artifacts(job_id: str, state: dict[str, Any]) -> list[dict[str, Any]]:
    try:
        run_dir = locate_run_dir(job_id, state)
    except LookupError:
        return []
    progress = state.get("artifacts") if isinstance(state.get("artifacts"), list) else []
    if not progress:
        progress = progress_from_disk(run_dir)
    readiness = _readiness_rows(run_dir)
    output: list[dict[str, Any]] = []
    for index, item in enumerate(progress):
        if not isinstance(item, dict):
            continue
        artifact_id = str(item.get("id") or item.get("artifact_id") or "")
        if not artifact_id:
            continue
        artifact_dir = run_dir / "artifacts" / artifact_id if run_dir else None
        info = inspect_artifact(artifact_dir) if artifact_dir and artifact_dir.is_dir() else {
            "artifact_type": "chart" if artifact_id.startswith("figure_") else "table",
            "has_preview": False, "preview_file": "", "summary": "该素材尚未生成预览。",
            "highlights": [], "data_preview": {"file": "", "columns": [], "rows": [], "row_count": 0}, "profile": {},
        }
        label = item.get("label") or readiness.get(artifact_id, {}).get("label") or artifact_id
        if label in {"图表与分析素材", "分析素材"} and artifact_id.endswith("_candidate"):
            label = "US News 权重图（候选）"
        status = item.get("status") or ("generated" if info["has_preview"] else "skipped")
        ai_payload = read_json(artifact_dir / "ai_analysis.json", default={}) if artifact_dir else {}
        output.append({
            "id": artifact_id,
            "order": index + 1,
            "label": label,
            "artifact_type": item.get("type") or info["artifact_type"],
            "status": status,
            "message": _truncate(item.get("message") or ("已生成" if status == "generated" else "已跳过"), 200),
            "elapsed_seconds": item.get("elapsed_seconds"),
            "preview_url": f"/api/jobs/{job_id}/artifacts/{artifact_id}/preview" if info["has_preview"] else None,
            "summary": info["summary"],
            "highlights": info["highlights"],
            "data_preview": info["data_preview"],
            "ai": _public_ai(ai_payload),
        })
    return output


def public_report_artifacts(report_id: str, report: dict[str, Any]) -> list[dict[str, Any]]:
    """Return chart/table nodes for any catalog or generated Word, including historical reports."""
    chart_paths = [Path(value).resolve() for value in (report.get("charts") or []) if value]
    chart_index = {path: index for index, path in enumerate(chart_paths)}
    run_value = str(report.get("run_dir") or "").strip()
    run_dir = Path(run_value).resolve() if run_value else None
    if not run_dir or not run_dir.is_dir():
        return [{
            "id": f"chart_{index + 1:02d}", "order": index + 1,
            "label": path.parent.name or f"分析图表 {index + 1}", "artifact_type": "chart",
            "status": "generated", "message": "已生成", "preview_url": f"/api/files/{report_id}/chart/{index}",
            "summary": "这份 Word 的历史图表节点，可预览并交给右侧 AI 继续分析。",
            "highlights": [], "data_preview": {"file": "", "columns": [], "rows": [], "row_count": 0},
            "ai": {"status": "not_requested"},
        } for index, path in enumerate(chart_paths)]
    progress = progress_from_disk(run_dir)
    readiness = _readiness_rows(run_dir)
    output: list[dict[str, Any]] = []
    for index, item in enumerate(progress):
        artifact_id = str(item.get("id") or item.get("artifact_id") or "")
        if not artifact_id:
            continue
        artifact_dir = run_dir / "artifacts" / artifact_id
        info = inspect_artifact(artifact_dir) if artifact_dir.is_dir() else {
            "artifact_type": "chart" if artifact_id.startswith("figure_") else "table",
            "has_preview": False, "preview_file": "", "summary": "该素材尚未生成预览。",
            "highlights": [], "data_preview": {"file": "", "columns": [], "rows": [], "row_count": 0}, "profile": {},
        }
        label = item.get("label") or readiness.get(artifact_id, {}).get("label") or artifact_id
        if label in {"图表与分析素材", "分析素材"} and artifact_id.endswith("_candidate"):
            label = "US News 权重图（候选）"
        preview_url = None
        if info.get("has_preview") and info.get("preview_file"):
            idx = chart_index.get(Path(str(info["preview_file"])).resolve())
            if idx is not None:
                preview_url = f"/api/files/{report_id}/chart/{idx}"
        status = item.get("status") or ("generated" if preview_url else "skipped")
        ai_payload = read_json(artifact_dir / "ai_analysis.json", default={}) if artifact_dir.is_dir() else {}
        output.append({
            "id": artifact_id, "order": index + 1, "label": label,
            "artifact_type": item.get("type") or info["artifact_type"], "status": status,
            "message": _truncate(item.get("message") or ("已生成" if status == "generated" else "已跳过"), 200),
            "elapsed_seconds": item.get("elapsed_seconds"), "preview_url": preview_url,
            "summary": info["summary"], "highlights": info["highlights"],
            "data_preview": info["data_preview"], "ai": _public_ai(ai_payload),
        })
    if output:
        return output
    return [{
        "id": f"chart_{index + 1:02d}", "order": index + 1,
        "label": path.parent.name or f"分析图表 {index + 1}", "artifact_type": "chart",
        "status": "generated", "message": "已生成", "preview_url": f"/api/files/{report_id}/chart/{index}",
        "summary": "这份 Word 的历史图表节点，可预览并交给右侧 AI 继续分析。",
        "highlights": [], "data_preview": {"file": "", "columns": [], "rows": [], "row_count": 0},
        "ai": {"status": "not_requested"},
    } for index, path in enumerate(chart_paths)]


def artifact_preview_path(job_id: str, state: dict[str, Any], artifact_id: str) -> Path:
    artifact_id = _safe_artifact_id(artifact_id)
    root = _job_dir(job_id)
    run_dir = locate_run_dir(job_id, state)
    if not run_dir:
        raise LookupError("artifact not found")
    artifact_dir = run_dir / "artifacts" / artifact_id
    if not _is_within(artifact_dir, root):
        raise LookupError("artifact not found")
    path = next((artifact_dir / name for name in PREVIEW_NAMES if (artifact_dir / name).is_file()), None)
    if not path:
        raise LookupError("artifact preview not found")
    return path.resolve()


def _numbers(text: str) -> set[str]:
    return set(re.findall(r"(?<![A-Za-z])\d+(?:\.\d+)?%?", text))


def _number_present(token: str, evidence: set[str]) -> bool:
    if token in evidence or token.rstrip("%") in {item.rstrip("%") for item in evidence}:
        return True
    try:
        target = float(token.rstrip("%"))
    except ValueError:
        return False
    for item in evidence:
        try:
            if abs(float(item.rstrip("%")) - target) < 0.0001:
                return True
        except ValueError:
            continue
    return False


def _extract_json(text: str) -> dict[str, Any]:
    value = (text or "").strip()
    if value.startswith("```"):
        value = re.sub(r"^```(?:json)?\s*", "", value)
        value = re.sub(r"\s*```$", "", value)
    start, end = value.find("{"), value.rfind("}")
    if start >= 0 and end > start:
        value = value[start : end + 1]
    payload = json.loads(value)
    if not isinstance(payload, dict):
        raise ValueError("模型返回的 JSON 不是对象")
    return payload


def _call_model(messages: list[dict[str, str]], chart_config: dict[str, Any], provider: str, base_url: str, model: str, api_key: str) -> dict[str, Any]:
    from generate_narrative_with_llm import call_openai_compatible

    return call_openai_compatible(
        base_url=base_url,
        api_key=api_key,
        model=model,
        messages=messages,
        temperature=float(chart_config.get("temperature", 0.2)),
        max_output_tokens=int(chart_config.get("max_output_tokens", 1200)),
        timeout_seconds=int(chart_config.get("timeout_seconds", 60)),
    )


def analyze_artifact(job_id: str, state: dict[str, Any], artifact_id: str, force: bool = False, api_key_override: str = "") -> dict[str, Any]:
    artifact_id = _safe_artifact_id(artifact_id)
    run_dir = locate_run_dir(job_id, state)
    if not run_dir:
        raise LookupError("artifact not found")
    artifact_dir = run_dir / "artifacts" / artifact_id
    if not _is_within(artifact_dir, _job_dir(job_id)) or not artifact_dir.is_dir():
        raise LookupError("artifact not found")
    cache_path = artifact_dir / "ai_analysis.json"
    cached = read_json(cache_path, default={})
    if not force and isinstance(cached, dict) and cached.get("status") == "ready":
        cached["cached"] = True
        return cached

    progress = next((row for row in (state.get("artifacts") or []) if isinstance(row, dict) and (row.get("id") or row.get("artifact_id")) == artifact_id), {})
    readiness = _readiness_rows(run_dir).get(artifact_id, {})
    label = progress.get("label") or readiness.get("label") or artifact_id
    info = inspect_artifact(artifact_dir)
    if not info["has_preview"]:
        result = {"status": "unavailable", "reason": "该素材没有生成预览，无法进行 AI 解读。", "generated_at": now()}
        return result

    runtime = agent_runtime.load_runtime_profile()
    web_config = read_json(PROJECT_DIR / "configs/runtime/web_demo_profile.json", default={})
    chart_config = web_config.get("chart_ai") if isinstance(web_config.get("chart_ai"), dict) else {}
    llm_config = ((runtime.get("word_pipeline") or {}).get("narrative_llm") or {})
    enabled = agent_runtime.coerce_bool(chart_config.get("enabled", True), True)
    provider = str(chart_config.get("provider") or llm_config.get("provider") or "deepseek")
    base_url = str(chart_config.get("base_url") or llm_config.get("base_url") or "https://api.deepseek.com")
    model = str(chart_config.get("model") or llm_config.get("model") or "deepseek-chat")
    api_key_env = str(chart_config.get("api_key_env") or llm_config.get("api_key_env") or "DEEPSEEK_API_KEY")
    api_key = (api_key_override or os.environ.get(api_key_env, "")).strip()
    if not enabled:
        result = {"status": "unavailable", "reason": "图表 AI 解读在配置中已关闭。", "generated_at": now()}
        write_json(cache_path, result)
        return result
    if not api_key:
        result = {
            "status": "unavailable",
            "reason": f"服务尚未配置模型 Key（环境变量 {api_key_env}）。配置后重启工作台即可使用 AI 解读。",
            "generated_at": now(),
        }
        write_json(cache_path, result)
        return result

    subject = state.get("subject") or {}
    context = _narrative_context(run_dir, artifact_id)
    evidence = {
        "university": state.get("university") or "",
        "subject": subject,
        "artifact": {
            "id": artifact_id,
            "label": label,
            "artifact_type": info["artifact_type"],
            "purpose": context.get("purpose") or "",
            "caption": context.get("caption") or "",
            "section": context.get("section") or "",
        },
        "data_profile": info["profile"],
        "deterministic_points": info["highlights"],
    }
    evidence_text = json.dumps(evidence, ensure_ascii=False)
    system = (
        "你是同济大学学科发展分析平台的图表解读助手。只根据用户给出的图表元数据、数据概况和抽样记录，"
        "用中文解释这张图。不要使用外部知识，不要编造数值、学校或结论。输出必须是合法 JSON 对象，字段为："
        "analysis（2到4句连贯中文，先说明图表主题，再说明主要发现与边界）、"
        "key_points（2到4条短句，尽量引用材料中的原数值）、"
        "cautions（0到2条数据范围或口径提示）。不要输出 Markdown，不要输出 JSON 以外的文字。"
    )
    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": "以下是这张图的真实材料：\n" + evidence_text},
    ]
    try:
        response = _call_model(messages, chart_config, provider, base_url, model, api_key)
        content = str(((response.get("choices") or [{}])[0].get("message") or {}).get("content") or "")
        parsed = _extract_json(content)
        analysis = str(parsed.get("analysis") or "").strip()
        key_points = [str(item).strip() for item in parsed.get("key_points", []) if str(item).strip()][:4]
        cautions = [str(item).strip() for item in parsed.get("cautions", []) if str(item).strip()][:2]
        if not analysis:
            raise ValueError("模型没有返回 analysis 字段")
        combined = " ".join([analysis, *key_points, *cautions])
        evidence_numbers = _numbers(evidence_text)
        unsupported = sorted(token for token in _numbers(combined) if not _number_present(token, evidence_numbers))
        if unsupported:
            repair_messages = messages + [
                {"role": "assistant", "content": content},
                {
                    "role": "user",
                    "content": "下列数字没有出现在给定材料中：" + "、".join(unsupported) + "。请删除或改用材料里已有的数字，保持原有 JSON 结构，只返回合法 JSON。",
                },
            ]
            response = _call_model(repair_messages, chart_config, provider, base_url, model, api_key)
            content = str(((response.get("choices") or [{}])[0].get("message") or {}).get("content") or "")
            parsed = _extract_json(content)
            analysis = str(parsed.get("analysis") or "").strip()
            key_points = [str(item).strip() for item in parsed.get("key_points", []) if str(item).strip()][:4]
            cautions = [str(item).strip() for item in parsed.get("cautions", []) if str(item).strip()][:2]
            combined = " ".join([analysis, *key_points, *cautions])
            unsupported = sorted(token for token in _numbers(combined) if not _number_present(token, evidence_numbers))
        if not analysis:
            raise ValueError("模型修正后仍未返回 analysis 字段")
        result = {
            "status": "ready",
            "analysis": analysis,
            "key_points": key_points,
            "cautions": cautions,
            "provider": provider,
            "model": response.get("model") or model,
            "generated_at": now(),
            "prompt_version": AI_PROMPT_VERSION,
            "source_file": info["data_preview"].get("file") or "",
            "grounding_warnings": unsupported,
        }
    except Exception as error:
        result = {
            "status": "error",
            "reason": f"AI 解读失败：{error}",
            "generated_at": now(),
            "prompt_version": AI_PROMPT_VERSION,
        }
    write_json(cache_path, result)
    return result
