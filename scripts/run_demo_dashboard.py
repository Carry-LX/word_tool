"""Local dashboard. Configuration lives in the runtime profile, without CLI flags."""
from __future__ import annotations

import copy
import ctypes
import base64
import hashlib
import io
import json
import os
import re
import secrets
import shutil
import subprocess
import threading
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile
from pathlib import Path

from flask import Flask, abort, jsonify, request, send_file, send_from_directory

from demo_artifacts import analyze_artifact, artifact_preview_path, inspect_artifact, public_artifacts, public_report_artifacts
from demo_catalog import catalog, public_report, report_record, sample_reports, subjects
from demo_document_editor import apply_document_edits, document_payload
from demo_runtime import PROJECT_DIR, configuration, job_root, now, read_json, write_json
from report_assistant import answer_report_question, assistant_status, build_scope_context

FRONTEND = PROJECT_DIR / "frontend/demo"
AUTO_OPEN_BROWSER = os.environ.get("REPORT_DEMO_OPEN_BROWSER", "0") == "1"
OFFICE_AI_PLUGIN_GUID = "asc.{3E5D8F7A-6B42-4C91-9A73-5F2D8E4B1C66}"
OFFICE_AI_PLUGIN_DIR = "ai-sidebar-bridge-v3"
OFFICE_AI_PLUGIN_PATH = f"sdkjs-plugins/{OFFICE_AI_PLUGIN_DIR}/config.json"


def process_alive(pid: int) -> bool:
    if not pid:
        return False
    if os.name == "nt":
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.restype = ctypes.c_void_p
        handle = kernel.OpenProcess(0x1000, False, int(pid))
        if not handle:
            return False
        code = ctypes.c_ulong()
        try:
            kernel.GetExitCodeProcess(ctypes.c_void_p(handle), ctypes.byref(code))
            return code.value == 259
        finally:
            kernel.CloseHandle(ctypes.c_void_p(handle))
    try:
        os.kill(int(pid), 0)
        return True
    except (OSError, ValueError):
        return False


def _rebase_job_path(value: str, job_id: str, root: Path) -> str:
    if not isinstance(value, str) or not value.strip() or not job_id:
        return value
    normalized = value.replace("\\", "/")
    parts = Path(normalized).parts
    if job_id not in parts:
        return value
    index = parts.index(job_id)
    suffix = parts[index + 1:]
    if not suffix:
        return value
    candidate = (root / Path(*suffix)).resolve()
    try:
        candidate.relative_to(root.resolve())
    except ValueError:
        return value
    return str(candidate)


def _rebase_state_paths(state: dict, job_id: str) -> dict:
    if not state:
        return state
    root = job_root() / job_id
    path_keys = {"path", "docx", "pdf", "run_dir", "artifact_run_dir"}
    list_keys = {"pages", "charts"}

    def walk(node):
        if isinstance(node, dict):
            for key, value in list(node.items()):
                if key in path_keys and isinstance(value, str):
                    node[key] = _rebase_job_path(value, job_id, root)
                elif key in list_keys and isinstance(value, list):
                    node[key] = [_rebase_job_path(item, job_id, root) if isinstance(item, str) else item for item in value]
                elif isinstance(value, (dict, list)):
                    walk(value)
        elif isinstance(node, list):
            for item in node:
                if isinstance(item, (dict, list)):
                    walk(item)

    walk(state)
    return state


class Jobs:
    def __init__(self):
        self.lock = threading.RLock()
        self.processes: dict[str, subprocess.Popen] = {}

    def read(self, identifier: str) -> dict:
        with self.lock:
            return self._read(identifier)

    def _read(self, identifier: str) -> dict:
        if len(identifier) != 32 or any(char not in "0123456789abcdef" for char in identifier):
            return {}
        state_path = job_root() / identifier / "state.json"
        state = _rebase_state_paths(read_json(state_path), identifier)
        if state and state["status"] in {"pending", "running"}:
            process = self.processes.get(identifier)
            live = process.poll() is None if process else process_alive(state.get("pid", 0))
            if not live:
                # Read once more after process exit: its final atomic write may have won the race.
                state = _rebase_state_paths(read_json(state_path), identifier)
                if state["status"] in {"pending", "running"}:
                    state.update(status="error", error="生成进程已结束，请查看运行日志。", finished_at=now())
                    for node in state["stages"]:
                        if node["status"] == "running":
                            node.update(status="error", message=state["error"])
                    write_json(state_path, state)
        return state

    def all(self) -> list[dict]:
        if not job_root().is_dir():
            return []
        rows = [self.read(path.parent.name) for path in job_root().glob("*/state.json")]
        return sorted([row for row in rows if row], key=lambda row: row["created_at"], reverse=True)

    def start(self, subject: dict, api_key_override: str = "") -> dict:
        with self.lock:
            active = next((row for row in self.all() if row["status"] in {"pending", "running"}), None)
            if active:
                return {"conflict": active}
            config = configuration()
            identifier = uuid.uuid4().hex
            directory = job_root() / identifier
            directory.mkdir(parents=True)
            runtime = read_json(PROJECT_DIR / "configs/runtime/agent_runtime_profile.json")
            scoped_request = copy.deepcopy(read_json(PROJECT_DIR / runtime["active_subject_request_path"]))
            scoped_request["request"].update(target_subject=subject["name"], target_subject_code=subject["code"],
                                              target_college=subject["college"])
            scoped_request["generated_at"] = now()
            write_json(directory / "request.json", scoped_request)
            state = {"id": identifier, "status": "pending", "created_at": now(), "updated_at": now(),
                     "subject": subject, "university": config["university"], "events": [], "artifacts": [],
                     "stages": [dict(node, status="pending", message="等待执行", metrics={}) for node in config["stages"]]}
            write_json(directory / "state.json", state)
            env = dict(os.environ, REPORT_DEMO_JOB_DIR=str(directory), PYTHONIOENCODING="utf-8", PYTHONUNBUFFERED="1")
            if api_key_override:
                env["DEEPSEEK_API_KEY"] = api_key_override
            try:
                with (directory / "worker.log").open("wb") as log:
                    process = subprocess.Popen([config["python"], "-B", str(PROJECT_DIR / "scripts/demo_worker.py")],
                                               cwd=PROJECT_DIR, env=env, stdout=log, stderr=subprocess.STDOUT,
                                               creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
                self.processes[identifier] = process
            except Exception as error:
                state.update(status="error", error=str(error), finished_at=now())
                write_json(directory / "state.json", state)
                raise
            return state


def public_job(state: dict) -> dict:
    result = copy.deepcopy({key: value for key, value in state.items() if key not in {"pid", "artifact_run_dir"}})
    for node in result.get("stages", []):
        for item in node.get("result", {}).get("images", []):
            item.pop("path", None)
            item["url"] = f"/api/jobs/{state['id']}/outputs/{item['id']}"
    try:
        result["artifacts"] = public_artifacts(state["id"], state)
    except Exception:
        result["artifacts"] = []
    if result.get("report"):
        result["report"] = public_report(result["report"])
    return result


def _decode_selection_image(src: str, max_bytes: int = 8 * 1024 * 1024) -> tuple[bytes, str]:
    match = re.match(r"^data:image/(png|jpe?g);base64,(.+)$", str(src or "").strip(), re.S | re.I)
    if not match:
        raise ValueError("图片选区数据格式不正确。")
    try:
        data = base64.b64decode(match.group(2), validate=True)
    except Exception as error:
        raise ValueError("图片选区数据无法解码。") from error
    if not data or len(data) > max_bytes:
        raise ValueError("图片选区为空或超过 8MB 限制。")
    mime = "image/png" if match.group(1).lower() == "png" else "image/jpeg"
    return data, mime


def _image_fingerprint(data: bytes) -> dict | None:
    try:
        from PIL import Image
        with Image.open(io.BytesIO(data)) as image:
            width, height = image.size
            gray = image.convert("L").resize((9, 8))
            pixels = list(gray.getdata())
    except Exception:
        return None
    bits = 0
    position = 0
    for row in range(8):
        for column in range(8):
            if pixels[row * 9 + column] > pixels[row * 9 + column + 1]:
                bits |= 1 << position
            position += 1
    return {"width": width, "height": height, "aspect": width / max(height, 1), "dhash": bits}


def _matched_artifact_image(identifier: str, state: dict, data: bytes) -> dict | None:
    try:
        artifacts = public_artifacts(identifier, state)
    except Exception:
        return None
    digest = hashlib.sha256(data).hexdigest()
    selected_fp = _image_fingerprint(data)
    candidates: list[tuple[int, dict, str]] = []
    for item in artifacts:
        if item.get("status") != "generated" or not item.get("preview_url"):
            continue
        try:
            preview_path = artifact_preview_path(identifier, state, item["id"])
            preview_bytes = preview_path.read_bytes()
        except Exception:
            continue
        if hashlib.sha256(preview_bytes).hexdigest() == digest:
            return {
                "id": item.get("id"),
                "label": item.get("label") or item.get("id"),
                "artifact_type": item.get("artifact_type") or "chart",
                "match_method": "exact_sha256",
                "match_distance": 0,
            }
        if not selected_fp:
            continue
        preview_fp = _image_fingerprint(preview_bytes)
        if not preview_fp:
            continue
        aspect_gap = abs(selected_fp["aspect"] - preview_fp["aspect"]) / max(selected_fp["aspect"], preview_fp["aspect"], 1e-6)
        if aspect_gap > 0.18:
            continue
        distance = int(selected_fp["dhash"] ^ preview_fp["dhash"]).bit_count()
        candidates.append((distance, item, "perceptual_dhash"))
    if candidates:
        distance, item, method = min(candidates, key=lambda row: row[0])
        if distance <= 10:
            return {
                "id": item.get("id"),
                "label": item.get("label") or item.get("id"),
                "artifact_type": item.get("artifact_type") or "chart",
                "match_method": method,
                "match_distance": distance,
            }
    return None


def create_app() -> Flask:
    app = Flask(__name__, static_folder=None)
    app.json.ensure_ascii = False
    jobs = Jobs()
    historical = catalog()
    choices = subjects()
    config = configuration()

    deleted_registry = job_root() / "_metadata" / "deleted_reports.json"

    def report_workspace_id(identifier: str) -> str:
        return hashlib.sha256(f"report-workspace:{identifier}".encode("utf-8")).hexdigest()[:32]

    def deleted_report_ids() -> set[str]:
        data = read_json(deleted_registry, default={})
        rows = (data.get("report_ids") or []) if isinstance(data, dict) else []
        return {str(row) for row in rows if isinstance(row, str) and row}

    def set_report_deleted(identifier: str, deleted: bool) -> None:
        identifiers = deleted_report_ids()
        if deleted:
            identifiers.add(identifier)
        else:
            identifiers.discard(identifier)
        write_json(deleted_registry, {"report_ids": sorted(identifiers), "updated_at": now()})

    def reports():
        """Return every selectable Word object, overlaying edited workspaces on the catalog."""
        deleted = deleted_report_ids()
        fresh, workspaces = [], {}
        for state in jobs.all():
            report = state.get("report") if isinstance(state, dict) else None
            if not isinstance(report, dict) or state.get("status") != "success":
                continue
            if state.get("workspace_kind") == "report_workspace":
                source_id = str(state.get("workspace_source_report_id") or report.get("id") or "")
                if source_id:
                    row = copy.deepcopy(report)
                    row["workspace_job_id"] = str(state.get("id") or "")
                    row["editable"] = True
                    row["edited"] = int(state.get("document_version") or 0) > 0 or bool(row.get("edited"))
                    workspaces[source_id] = row
                continue
            row = copy.deepcopy(report)
            if row.get("id") in deleted:
                continue
            row["workspace_job_id"] = str(state.get("id") or "")
            row["editable"] = True
            fresh.append(row)
        seen = {row.get("id") for row in fresh}
        for source in historical:
            identifier = str(source.get("id") or "")
            if not identifier or identifier in deleted or identifier in seen:
                continue
            if identifier in workspaces:
                row = copy.deepcopy(workspaces[identifier])
            else:
                row = copy.deepcopy(source)
                row["workspace_job_id"] = ""
                row["edited"] = False
            row["editable"] = True
            fresh.append(row)
            seen.add(identifier)
        return fresh

    def find_report(identifier):
        row = next((row for row in reports() if row["id"] == identifier), None)
        if not row:
            abort(404)
        return row

    def ensure_report_workspace(identifier: str):
        """Map any report to a managed job directory where OnlyOffice can edit a copy."""
        with jobs.lock:
            selected = next((row for row in reports() if row.get("id") == identifier), None)
            if not selected:
                abort(404)
            existing_id = str(selected.get("workspace_job_id") or "")
            if re.fullmatch(r"[0-9a-f]{32}", existing_id):
                state = jobs.read(existing_id)
                report = (state or {}).get("report") or {}
                docx_path = Path(str(report.get("docx") or "")).resolve()
                root = (job_root() / existing_id).resolve()
                if state and docx_path.is_file() and docx_path.is_relative_to(root):
                    return existing_id, report
            source = next((row for row in historical if row.get("id") == identifier), None)
            if not source:
                abort(404)
            source_docx = Path(str(source.get("docx") or "")).resolve()
            if not source_docx.is_file():
                abort(404)
            workspace_id = report_workspace_id(identifier)
            directory = (job_root() / workspace_id).resolve()
            report_dir = directory / "report"
            report_dir.mkdir(parents=True, exist_ok=True)
            target = report_dir / source_docx.name
            if not target.is_file() or target.stat().st_size != source_docx.stat().st_size:
                shutil.copy2(source_docx, target)
            report = copy.deepcopy(source)
            report["docx"] = str(target)
            report["workspace_job_id"] = workspace_id
            report["editable"] = True
            report["edited"] = False
            state = {
                "id": workspace_id,
                "status": "success",
                "workspace_kind": "report_workspace",
                "workspace_source_report_id": identifier,
                "created_at": now(),
                "updated_at": now(),
                "finished_at": now(),
                "subject": {"code": report.get("code", ""), "name": report.get("name", ""), "college": ""},
                "university": config["university"],
                "events": [],
                "artifacts": [],
                "stages": [],
                "report": report,
                "document_version": 0,
            }
            write_json(directory / "state.json", state)
            return workspace_id, report

    def request_api_key() -> str:
        key = request.headers.get("X-User-API-Key", "").strip()
        if not key:
            return ""
        if len(key) > 512 or any(ch.isspace() for ch in key):
            raise ValueError("个人模型 Key 格式不正确。")
        return key

    @app.before_request
    def local_origin():
        if request.path.startswith("/api/office/callback/"):
            return None
        if request.method == "POST":
            origin = request.headers.get("Origin")
            if origin and origin != request.host_url.rstrip("/"):
                return jsonify(error="请从本机演示页面操作。"), 403
            if not request.is_json:
                return jsonify(error="需要JSON请求。"), 415

    @app.after_request
    def headers(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        if request.path == "/" or request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/")
    @app.get("/overview")
    @app.get("/generate")
    @app.get("/charts")
    @app.get("/reports")
    @app.get("/settings")
    @app.get("/subject/<subject_code>")
    def index(subject_code=None):
        # Always return the local dashboard HTML. Conditional GET on a reused
        # localhost port can otherwise keep a previous app's cached page alive.
        return send_from_directory(FRONTEND, "index.html", conditional=False, max_age=0)

    @app.get("/assets/<path:filename>")
    def assets(filename):
        return send_from_directory(FRONTEND, filename)

    @app.get("/api/bootstrap")
    def bootstrap():
        rows = reports()
        _, pool_size = sample_reports(rows, config["default_sample_count"])
        generated_jobs = [state for state in jobs.all() if state.get("workspace_kind") != "report_workspace"]
        latest = generated_jobs[0] if generated_jobs else None
        runtime = read_json(PROJECT_DIR / "configs/runtime/agent_runtime_profile.json")
        policy = read_json(PROJECT_DIR / runtime["word_pipeline"]["editorial_policy_path"])
        return jsonify(university=config["university"], subjects=choices, default_subject_code=config["default_subject_code"], esi_subject_codes=list(policy["bindings"]),
                       stages=config["stages"], report_count=len(rows), sample_pool_count=pool_size,
                       sample_count=config["default_sample_count"], latest_job=public_job(latest) if latest else None)

    @app.get("/api/health")
    def health():
        return jsonify(app_id="subject-report-demo", version=2)

    @app.get("/api/ai/status")
    def ai_status():
        return jsonify(assistant_status())

    @app.post("/api/ai/chat")
    def ai_chat():
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            return jsonify(error="请求格式不正确。"), 400
        message = body.get("message")
        if not isinstance(message, str) or not message.strip():
            return jsonify(error="问题不能为空。"), 400
        if len(message) > 4000:
            return jsonify(error="问题过长，请控制在 4000 字以内。"), 400
        history = body.get("history") if isinstance(body.get("history"), list) else []
        context = body.get("context") if isinstance(body.get("context"), dict) else {}
        scope = str(context.get("scope") or "").strip()
        subject_code = str(context.get("subject_code") or "").strip()
        if scope == "subject" and not any(row.get("code") == subject_code for row in choices):
            return jsonify(error="当前学科不存在。"), 400
        job_id = str(context.get("job_id") or "").strip()
        state = jobs.read(job_id) if job_id else {}
        if job_id and not state:
            return jsonify(error="当前报告任务不存在。"), 404
        report_rows = reports()
        report_id = str(context.get("report_id") or "").strip()
        selected_report = next((row for row in report_rows if row["id"] == report_id), None) if report_id else None
        if report_id and not selected_report:
            return jsonify(error="当前报告不存在。"), 404
        if scope == "subject":
            if selected_report and str(selected_report.get("code") or "") != subject_code:
                return jsonify(error="当前报告不属于所选学科。"), 400
            state_subject_code = str((state.get("subject") or {}).get("code") or "") if state else ""
            if state_subject_code and state_subject_code != subject_code:
                return jsonify(error="当前任务不属于所选学科。"), 400
        if selected_report and not state:
            state = {
                "id": "",
                "university": config["university"],
                "subject": {"code": selected_report.get("code", ""), "name": selected_report.get("name", "")},
                "report": selected_report,
            }
        scope_context = None
        if scope in {"all_subjects", "subject"}:
            runtime = read_json(PROJECT_DIR / "configs/runtime/agent_runtime_profile.json")
            policy = read_json(PROJECT_DIR / runtime["word_pipeline"]["editorial_policy_path"])
            scope_context = build_scope_context(
                scope,
                subject_code,
                choices,
                report_rows,
                config["university"],
                list(policy.get("bindings") or []),
            )
        try:
            api_key_override = request_api_key()
        except ValueError as error:
            return jsonify(error=str(error)), 400
        result = answer_report_question(
            message,
            history,
            context,
            state,
            job_id,
            selected_report=selected_report,
            api_key_override=api_key_override,
            scope_context=scope_context,
        )
        return jsonify(result)

    @app.get("/api/reports")
    def report_list():
        return jsonify(reports=[public_report(row) for row in reports()])

    @app.get("/api/reports/<identifier>")
    def report_detail(identifier):
        row = find_report(identifier)
        return jsonify(**public_report(row), pages=[f"/api/files/{identifier}/page/{index}" for index in range(len(row["pages"]))],
                       charts=[f"/api/files/{identifier}/chart/{index}" for index in range(len(row["charts"]))],
                       artifacts=public_report_artifacts(identifier, row),
                       docx_url=f"/api/files/{identifier}/docx/0", pdf_url=f"/api/files/{identifier}/pdf/0" if row["pdf"] else None)

    @app.get("/api/reports/<identifier>/artifacts/<artifact_id>/preview")
    def report_artifact_preview(identifier, artifact_id):
        row = find_report(identifier)
        run_value = str(row.get("run_dir") or "").strip()
        if not run_value or not re.fullmatch(r"[A-Za-z0-9_.-]+", str(artifact_id or "")):
            abort(404)
        run_dir = Path(run_value).resolve()
        artifact_dir = (run_dir / "artifacts" / artifact_id).resolve()
        try:
            artifact_dir.relative_to(run_dir)
        except ValueError:
            abort(404)
        if not artifact_dir.is_dir():
            abort(404)
        info = inspect_artifact(artifact_dir)
        if not info.get("has_preview") or not info.get("preview_file"):
            abort(404)
        path = Path(str(info["preview_file"])).resolve()
        if not path.is_relative_to(run_dir) or not path.is_file():
            abort(404)
        return send_file(path)

    @app.post("/api/reports/<identifier>/workspace")
    def open_report_workspace(identifier):
        workspace_id, report = ensure_report_workspace(identifier)
        return jsonify(report_id=identifier, workspace_job_id=workspace_id, report=public_report(report))

    @app.post("/api/reports/<identifier>/delete")
    def delete_report(identifier):
        with jobs.lock:
            target = next((row for row in reports() if row.get("id") == identifier), None)
            if not target:
                abort(404)
            workspace_id = str(target.get("workspace_job_id") or "")
            state = jobs.read(workspace_id) if re.fullmatch(r"[0-9a-f]{32}", workspace_id) else {}
            if state.get("status") in {"pending", "running"}:
                return jsonify(error="正在运行的报告任务不能删除。"), 409
            if state.get("workspace_kind") == "report_workspace":
                set_report_deleted(identifier, True)
                shutil.rmtree((job_root() / workspace_id).resolve(), ignore_errors=True)
            elif state:
                # A generated job owns its whole report directory, including editable versions.
                shutil.rmtree((job_root() / workspace_id).resolve(), ignore_errors=True)
            else:
                # Historical catalog entries are hidden with a tombstone; source runtime data stays intact.
                set_report_deleted(identifier, True)
            cleanup_id = report_workspace_id(identifier)
            if cleanup_id != workspace_id:
                cleanup_dir = (job_root() / cleanup_id).resolve()
                cleanup_state = read_json(cleanup_dir / "state.json", default={})
                if isinstance(cleanup_state, dict) and cleanup_state.get("workspace_kind") == "report_workspace":
                    shutil.rmtree(cleanup_dir, ignore_errors=True)
            return jsonify(deleted=True, report_id=identifier, remaining=len(reports()))

    @app.get("/api/files/<identifier>/<role>/<int:index>")
    def file(identifier, role, index):
        row = find_report(identifier)
        if role in {"page", "chart"}:
            paths = row["pages" if role == "page" else "charts"]
            if index < 0 or index >= len(paths):
                abort(404)
            path = Path(paths[index])
        elif role in {"docx", "pdf"} and index == 0 and row[role]:
            path = Path(row[role])
        else:
            abort(404)
        if not path.is_file():
            abort(404)
        return send_file(path, as_attachment=role in {"docx", "pdf"}, download_name=path.name)

    @app.post("/api/sample")
    def sample():
        body = request.get_json()
        if not isinstance(body, dict):
            return jsonify(error="请求格式不正确。"), 400
        count = body.get("count", config["default_sample_count"])
        excluded = body.get("exclude", [])
        if isinstance(count, bool) or not isinstance(count, int) or not 1 <= count <= config["maximum_sample_count"]:
            return jsonify(error="抽查数量超出范围。"), 400
        if not isinstance(excluded, list) or any(not isinstance(value, str) for value in excluded):
            return jsonify(error="排除列表格式不正确。"), 400
        selected, pool = sample_reports(reports(), count, set(excluded))
        return jsonify(reports=[public_report(row) for row in selected], pool_size=pool,
                       rule=f"完整报告，至少覆盖{config['minimum_sample_source_count']}个榜单，已通过页面检查")

    @app.post("/api/jobs")
    def start_job():
        body = request.get_json()
        subject = next((row for row in choices if row["code"] == body.get("subject_code")), None) if isinstance(body, dict) else None
        if not subject:
            return jsonify(error="请选择列表中的学科。"), 400
        try:
            api_key_override = request_api_key()
        except ValueError as error:
            return jsonify(error=str(error)), 400
        result = jobs.start(subject, api_key_override=api_key_override)
        if "conflict" in result:
            return jsonify(error="已有报告正在生成。", job=public_job(result["conflict"])), 409
        return jsonify(job=public_job(result)), 202

    @app.get("/api/jobs/<identifier>")
    def job_state(identifier):
        state = jobs.read(identifier)
        if not state:
            abort(404)
        return jsonify(job=public_job(state))

    @app.get("/api/jobs/<identifier>/log")
    def job_log(identifier):
        if not jobs.read(identifier):
            abort(404)
        return send_file(job_root() / identifier / "worker.log", as_attachment=True, download_name="generation.log")

    @app.get("/api/jobs/<identifier>/outputs/<file_id>")
    def stage_output(identifier, file_id):
        state = jobs.read(identifier)
        if not state:
            abort(404)
        items = [item for node in state["stages"] for item in node.get("result", {}).get("images", [])]
        item = next((item for item in items if item["id"] == file_id), None)
        if not item:
            abort(404)
        path = Path(item["path"]).resolve()
        if not path.is_relative_to((job_root() / identifier).resolve()) or not path.is_file():
            abort(404)
        return send_file(path)

    @app.get("/api/jobs/<identifier>/artifacts/<artifact_id>/preview")
    def artifact_preview(identifier, artifact_id):
        state = jobs.read(identifier)
        if not state:
            abort(404)
        try:
            path = artifact_preview_path(identifier, state, artifact_id)
        except LookupError:
            abort(404)
        return send_file(path)

    @app.post("/api/jobs/<identifier>/artifacts/<artifact_id>/analyze")
    def artifact_analyze(identifier, artifact_id):
        state = jobs.read(identifier)
        if not state:
            abort(404)
        body = request.get_json(silent=True)
        force = bool(body.get("force")) if isinstance(body, dict) else False
        try:
            api_key_override = request_api_key()
            analysis = analyze_artifact(identifier, state, artifact_id, force=force, api_key_override=api_key_override)
        except LookupError:
            abort(404)
        except Exception as error:
            return jsonify(error=f"AI 解读失败：{error}"), 502
        return jsonify(analysis=analysis, job=public_job(jobs.read(identifier)))

    @app.post("/api/jobs/<identifier>/report/word-selection-image")
    def report_word_selection_image(identifier):
        state, _report, _docx_path = current_editor_job(identifier)
        body = request.get_json(silent=True)
        if not isinstance(body, dict) or not isinstance(body.get("src"), str):
            return jsonify(error="图片选区格式不正确。"), 400
        try:
            data, mime = _decode_selection_image(body["src"])
        except ValueError as error:
            return jsonify(error=str(error)), 400
        digest = hashlib.sha256(data).hexdigest()
        selection_root = (job_root() / identifier / "word_selections").resolve()
        selection_root.mkdir(parents=True, exist_ok=True)
        metadata_path = selection_root / f"{digest}.json"
        cached = read_json(metadata_path, default={})
        if not cached or not (selection_root / str(cached.get("filename") or "")).is_file():
            fingerprint = _image_fingerprint(data) or {}
            extension = ".png" if mime == "image/png" else ".jpg"
            filename = f"{digest}{extension}"
            (selection_root / filename).write_bytes(data)
            matched = _matched_artifact_image(identifier, state, data)
            cached = {
                "asset_id": digest,
                "filename": filename,
                "mime": mime,
                "width": int(fingerprint.get("width") or 0),
                "height": int(fingerprint.get("height") or 0),
                "created_at": now(),
                "matched_artifact": matched,
            }
            write_json(metadata_path, cached)
        return jsonify(
            kind="image",
            asset_id=digest,
            url=f"/api/jobs/{identifier}/word-selections/{digest}",
            width=cached.get("width") or 0,
            height=cached.get("height") or 0,
            matched_artifact=cached.get("matched_artifact"),
        )

    @app.get("/api/jobs/<identifier>/word-selections/<asset_id>")
    def word_selection_asset(identifier, asset_id):
        if not re.fullmatch(r"[0-9a-f]{64}", str(asset_id or "")) or not re.fullmatch(r"[0-9a-f]{32}", str(identifier or "")):
            abort(404)
        selection_root = (job_root() / identifier / "word_selections").resolve()
        metadata = read_json(selection_root / f"{asset_id}.json", default={})
        filename = str((metadata or {}).get("filename") or "")
        if not filename:
            abort(404)
        path = (selection_root / filename).resolve()
        if not path.is_relative_to(selection_root) or not path.is_file():
            abort(404)
        return send_file(path, mimetype=metadata.get("mime") or "image/png")

    def report_page_urls(report: dict) -> list[str]:
        return [f"/api/files/{report['id']}/page/{index}" for index in range(len(report.get("pages") or []))]

    def current_editor_job(identifier):
        state = jobs.read(identifier)
        if not state:
            abort(404)
        report = state.get("report") or {}
        docx_value = report.get("docx")
        if not docx_value:
            return state, None, None
        docx_path = Path(docx_value).resolve()
        root = (job_root() / identifier).resolve()
        if not docx_path.is_relative_to(root) or not docx_path.is_file():
            abort(404)
        return state, report, docx_path

    office_settings = config.get("onlyoffice") if isinstance(config.get("onlyoffice"), dict) else {}
    office_enabled_default = office_settings.get("enabled", True) is not False
    office_enabled_env = os.environ.get("ONLYOFFICE_ENABLED")
    office_enabled = office_enabled_default if office_enabled_env is None else office_enabled_env.strip().lower() not in {"0", "false", "no", "off"}
    office_internal_url = str(os.environ.get("ONLYOFFICE_INTERNAL_URL") or office_settings.get("document_server_url") or "http://127.0.0.1:8088").rstrip("/")
    office_public_url = str(os.environ.get("ONLYOFFICE_PUBLIC_URL") or office_internal_url).rstrip("/")
    office_container_base = str(os.environ.get("ONLYOFFICE_CALLBACK_BASE") or office_settings.get("container_host_base") or "http://host.docker.internal:8776").rstrip("/")
    office_health_path = str(office_settings.get("health_path") or "/healthcheck")
    office_command_path = str(office_settings.get("command_path") or "/coauthoring/CommandService.ashx")
    office_http = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def office_health() -> tuple[bool, str]:
        if not office_enabled:
            return False, "OnlyOffice 在配置中未启用。"
        try:
            with office_http.open(office_internal_url + office_health_path, timeout=3) as response:
                body = response.read(128).decode("utf-8", errors="ignore").strip().lower()
                if response.status == 200 and body == "true":
                    return True, ""
                return False, f"OnlyOffice 健康检查返回 {response.status}: {body[:80]}"
        except Exception as error:
            return False, f"OnlyOffice 文档服务不可用：{error}"

    def office_session_paths(identifier: str, session_id: str) -> tuple[Path, Path]:
        if not re.fullmatch(r"[0-9a-f]{32}", str(identifier or "")) or not re.fullmatch(r"[0-9a-f]{32}", str(session_id or "")):
            abort(404)
        root = (job_root() / identifier / "office_sessions").resolve()
        directory = (root / session_id).resolve()
        if not directory.is_relative_to(root):
            abort(404)
        return directory, directory / "meta.json"

    def office_download(url: str) -> bytes:
        parsed = urllib.parse.urlsplit(url)
        docs = urllib.parse.urlsplit(office_internal_url)
        candidates = [url]
        if parsed.netloc and parsed.netloc != docs.netloc:
            candidates.append(urllib.parse.urlunsplit((docs.scheme, docs.netloc, parsed.path, parsed.query, parsed.fragment)))
        last_error: Exception | None = None
        for candidate in dict.fromkeys(candidates):
            try:
                with office_http.open(candidate, timeout=90) as response:
                    return response.read()
            except Exception as error:
                last_error = error
        raise RuntimeError(f"下载 OnlyOffice 保存结果失败：{last_error}")

    def receive_onlyoffice_document(identifier: str, session_id: str, body: dict) -> None:
        session_dir, meta_path = office_session_paths(identifier, session_id)
        meta = read_json(meta_path, default={})
        if not isinstance(meta, dict) or not meta:
            raise LookupError("office session not found")
        status = body.get("status")
        if meta.get("ignore_final_callbacks") and status in {2, 6}:
            return
        if status in {3, 7}:
            meta["last_error"] = {"at": now(), "status": status, "message": "OnlyOffice 保存错误"}
            write_json(meta_path, meta)
            return
        url = str(body.get("url") or "").strip()
        if not url:
            meta["last_save"] = {"at": now(), "changed": False, "status": status}
            write_json(meta_path, meta)
            return
        data = office_download(url)
        incoming_hash = hashlib.sha256(data).hexdigest()
        if meta.get("last_uploaded_hash") == incoming_hash:
            return
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                if "word/document.xml" not in archive.namelist():
                    raise ValueError("returned file is not a DOCX")
        except Exception as error:
            meta["last_error"] = {"at": now(), "status": status, "message": str(error)}
            write_json(meta_path, meta)
            raise
        with jobs.lock:
            state = jobs.read(identifier)
            report = (state or {}).get("report") or {}
            if not report or not report.get("docx"):
                raise LookupError("report not found")
            current_docx = Path(report["docx"]).resolve()
            if current_docx.is_file() and hashlib.sha256(current_docx.read_bytes()).hexdigest() == hashlib.sha256(data).hexdigest():
                meta["last_save"] = {"at": now(), "changed": False, "status": status}
                write_json(meta_path, meta)
                return
            version = int(state.get("document_version") or 0) + 1
            versions_dir = current_docx.parent if current_docx.parent.name == "versions" else current_docx.parent / "document_editor" / "versions"
            versions_dir.mkdir(parents=True, exist_ok=True)
            base_stem = re.sub(r"_edited_v\d+$", "", current_docx.stem)
            target = versions_dir / f"{base_stem}_edited_v{version}.docx"
            while target.exists():
                version += 1
                target = versions_dir / f"{base_stem}_edited_v{version}.docx"
            temporary = session_dir / "received.docx"
            temporary.write_bytes(data)
            os.replace(temporary, target)
            import report_fonts
            font_result = report_fonts.normalize_docx_fonts(target)
            if font_result.get("status") != "ok":
                raise RuntimeError(f"OnlyOffice 返回文档的字体规范写入失败：{font_result.get('status')}")
            fast_report = copy.deepcopy(report)
            fast_report["docx"] = str(target)
            fast_report["qa_status"] = "updating"
            state["document_version"] = version
            state["report"] = fast_report
            state["editor_finalize"] = {"version": version, "status": "updating", "started_at": now(), "source": "onlyoffice"}
            state["updated_at"] = now()
            write_json(job_root() / identifier / "state.json", state)
            meta["last_save"] = {"at": now(), "changed": True, "version": version, "status": status}
            meta["last_uploaded_hash"] = incoming_hash
            write_json(meta_path, meta)
            run_dir = Path(fast_report.get("run_dir")) if fast_report.get("run_dir") else None
            worker = threading.Thread(
                target=finalize_editor_version,
                args=(identifier, version, target, state["subject"]["code"], state["subject"]["name"], run_dir),
                daemon=True,
                name=f"office-finalize-{identifier[:8]}-v{version}",
            )
            worker.start()

    def finalize_editor_version(job_id: str, version: int, target: Path, code: str, name: str, run_dir: Path | None):
        state_path = job_root() / job_id / "state.json"
        work_dir = target.parent / f".v{version}_finalize"
        work_copy = work_dir / target.name
        try:
            work_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(target, work_copy)
            import audit_word_report
            import report_fonts
            from update_word_fields import update_word_fields
            if config.get("update_word_fields"):
                field_result = update_word_fields(work_copy)
                if field_result.get("status") != "ok":
                    raise RuntimeError(f"Word 目录更新失败：{field_result.get('reason') or 'unknown'}")
            report_fonts.normalize_docx_fonts(work_copy)
            os.replace(work_copy, target)
            qa_dir = target.parent.parent / f"v{version}_qa"
            qa = audit_word_report.audit_docx(target, qa_dir, render=True)
            if qa.get("overall_status") == "fail":
                raise RuntimeError("编辑后的报告未通过页面与格式检查。")
            if qa.get("render", {}).get("sparse_pages"):
                raise RuntimeError("编辑后的报告出现内容过少的页面，请减少删改后重试。")
            new_report = report_record(target, qa, code, name, run_dir, origin="current")
            if not new_report:
                raise RuntimeError("编辑后的报告预览未生成。")
            with jobs.lock:
                state = read_json(state_path)
                if int(state.get("document_version") or 0) != version:
                    return
                prior = state.get("report") if isinstance(state.get("report"), dict) else {}
                if prior:
                    new_report["id"] = prior.get("id") or new_report.get("id")
                    for key in ("origin", "charts", "sources", "report_type", "has_esi", "workspace_job_id"):
                        if key in prior:
                            new_report[key] = copy.deepcopy(prior[key])
                new_report["edited"] = True
                new_report["workspace_job_id"] = job_id
                if "charts" in new_report:
                    new_report["chart_count"] = len(new_report.get("charts") or [])
                state["report"] = new_report
                state["editor_finalize"] = {"version": version, "status": "ready", "finished_at": now()}
                state["updated_at"] = now()
                write_json(state_path, state)
        except Exception as error:
            with jobs.lock:
                state = read_json(state_path)
                if int(state.get("document_version") or 0) == version:
                    state["editor_finalize"] = {"version": version, "status": "error", "error": str(error), "finished_at": now()}
                    state["updated_at"] = now()
                    write_json(state_path, state)
        finally:
            shutil.rmtree(work_dir, ignore_errors=True)

    @app.get("/api/jobs/<identifier>/report/editor")
    def report_editor_data(identifier):
        state, report, docx_path = current_editor_job(identifier)
        if not report:
            return jsonify(error="报告尚未生成，暂时不能编辑。"), 409
        payload = document_payload(docx_path)
        payload.update(
            version=int(state.get("document_version") or 0),
            report=public_report(report),
            page_urls=report_page_urls(report),
            page_count=len(report.get("pages") or []),
            finalize=state.get("editor_finalize") or {"status": "idle"},
        )
        return jsonify(payload)

    @app.post("/api/jobs/<identifier>/report/editor/save")
    def report_editor_save(identifier):
        body = request.get_json(silent=True)
        edits = body.get("edits") if isinstance(body, dict) else None
        if not isinstance(edits, list) or not edits:
            return jsonify(error="请至少修改一处内容后再保存。"), 400
        with jobs.lock:
            state, report, docx_path = current_editor_job(identifier)
            if not report:
                return jsonify(error="报告尚未生成，暂时不能编辑。"), 409
            version = int(state.get("document_version") or 0) + 1
            versions_dir = docx_path.parent if docx_path.parent.name == "versions" else docx_path.parent / "document_editor" / "versions"
            versions_dir.mkdir(parents=True, exist_ok=True)
            base_stem = re.sub(r"_edited_v\d+$", "", docx_path.stem)
            target = versions_dir / f"{base_stem}_edited_v{version}.docx"
            while target.exists():
                version += 1
                target = versions_dir / f"{base_stem}_edited_v{version}.docx"
            try:
                result = apply_document_edits(docx_path, target, edits)
                import report_fonts
                font_result = report_fonts.normalize_docx_fonts(target)
                if font_result.get("status") != "ok":
                    raise RuntimeError(f"字体规范写入失败：{font_result.get('status')}")
                # Fast path: make the edited DOCX available for download immediately. Keep
                # the existing rendered pages and report id until the background finalize
                # finishes TOC refresh, full rendering and QA.
                fast_report = copy.deepcopy(report)
                fast_report["docx"] = str(target)
                fast_report["qa_status"] = "updating"
                state["document_version"] = version
                state["report"] = fast_report
                state["editor_finalize"] = {"version": version, "status": "updating", "started_at": now()}
                state["updated_at"] = now()
                write_json(job_root() / identifier / "state.json", state)
                editor = document_payload(target)
                editor.update(
                    version=version,
                    report=public_report(fast_report),
                    page_urls=report_page_urls(fast_report),
                    page_count=len(fast_report.get("pages") or []),
                    finalize=state["editor_finalize"],
                )
                run_dir = Path(report.get("run_dir")) if report.get("run_dir") else None
                worker = threading.Thread(
                    target=finalize_editor_version,
                    args=(identifier, version, target, state["subject"]["code"], state["subject"]["name"], run_dir),
                    daemon=True,
                    name=f"editor-finalize-{identifier[:8]}-v{version}",
                )
                worker.start()
                return jsonify(job=public_job(state), document=editor, changes=result, fast_saved=True)
            except (ValueError, FileNotFoundError) as error:
                return jsonify(error=str(error)), 400
            except Exception as error:
                return jsonify(error=f"保存失败：{error}"), 500

    @app.get("/api/jobs/<identifier>/report/office/config")
    def report_office_config(identifier):
        state, report, docx_path = current_editor_job(identifier)
        if not report:
            return jsonify(error="报告尚未生成，暂时不能编辑。"), 409
        available, reason = office_health()
        if not available:
            return jsonify(available=False, reason=reason)
        job_id = identifier
        session_id = secrets.token_hex(16)
        session_dir = (job_root() / job_id / "office_sessions" / session_id).resolve()
        session_dir.mkdir(parents=True, exist_ok=True)
        draft_path = session_dir / "document.docx"
        shutil.copy2(docx_path, draft_path)
        version = int(state.get("document_version") or 0)
        key = f"wt-{job_id[:10]}-{version}-{secrets.token_hex(4)}"
        meta = {
            "session_id": session_id,
            "job_id": job_id,
            "key": key,
            "version": version,
            "source_docx": str(docx_path),
            "created_at": now(),
            "file_name": docx_path.name,
            "last_save": None,
        }
        write_json(session_dir / "meta.json", meta)
        sessions_root = job_root() / job_id / "office_sessions"
        old_sessions = sorted((path for path in sessions_root.iterdir() if path.is_dir()), key=lambda path: path.stat().st_mtime, reverse=True)
        for old in old_sessions[12:]:
            shutil.rmtree(old, ignore_errors=True)
        config_payload = {
            "document": {
                "fileType": "docx",
                "key": key,
                "title": docx_path.name,
                "url": f"{office_container_base}/api/office/files/{job_id}/{session_id}",
                "permissions": {"edit": True, "download": True, "print": True, "review": False, "comment": False},
            },
            "documentType": "word",
            "editorConfig": {
                "callbackUrl": f"{office_container_base}/api/office/callback/{job_id}/{session_id}",
                "lang": "zh-CN",
                "mode": "edit",
                "user": {"id": "local-user", "name": "本地用户"},
                "customization": {
                    "autosave": True,
                    "forcesave": True,
                    "compactHeader": True,
                    "compactToolbar": False,
                    "hideRightMenu": True,
                    "uiTheme": "theme-light",
                },
                "plugins": {
                    "autostart": [OFFICE_AI_PLUGIN_GUID],
                    "pluginsData": [f"{office_public_url}/{OFFICE_AI_PLUGIN_PATH}"],
                },
            },
            "width": "100%",
            "height": "100%",
        }
        return jsonify(
            available=True,
            api_js=f"{office_public_url}/web-apps/apps/api/documents/api.js",
            config=config_payload,
            session_id=session_id,
            key=key,
            version=version,
        )

    @app.get("/api/office/files/<identifier>/<session_id>")
    def office_file(identifier, session_id):
        session_dir, meta_path = office_session_paths(identifier, session_id)
        if not meta_path.is_file() or not (session_dir / "document.docx").is_file():
            abort(404)
        return send_file(session_dir / "document.docx", as_attachment=False, mimetype="application/vnd.openxmlformats-officedocument.wordprocessingml.document")

    @app.post("/api/office/callback/<identifier>/<session_id>")
    def office_callback(identifier, session_id):
        session_dir, meta_path = office_session_paths(identifier, session_id)
        if not meta_path.is_file():
            abort(404)
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            return jsonify(error=1), 400
        try:
            with (session_dir / "callbacks.jsonl").open("a", encoding="utf-8") as handle:
                safe = {key: body.get(key) for key in ("status", "key", "changesurl", "forcesavetype") if key in body}
                safe["has_url"] = bool(body.get("url"))
                handle.write(json.dumps(safe, ensure_ascii=False) + "\n")
            if body.get("status") in {2, 6}:
                receive_onlyoffice_document(identifier, session_id, body)
            elif body.get("status") in {3, 7}:
                receive_onlyoffice_document(identifier, session_id, body)
            return jsonify(error=0)
        except Exception as error:
            return jsonify(error=1, message=str(error)), 500

    @app.post("/api/jobs/<identifier>/report/office/forcesave")
    def report_office_forcesave(identifier):
        body = request.get_json(silent=True) or {}
        session_id = str(body.get("session_id") or "")
        _session_dir, meta_path = office_session_paths(identifier, session_id)
        meta = read_json(meta_path, default={})
        key = str((meta or {}).get("key") or "")
        if not key:
            return jsonify(error="OnlyOffice 编辑会话不存在。"), 404
        request_payload = json.dumps({"c": "forcesave", "key": key}).encode("utf-8")
        request_obj = urllib.request.Request(
            office_internal_url + office_command_path,
            data=request_payload,
            headers={"Content-Type": "application/json", "Accept": "application/json"},
            method="POST",
        )
        try:
            with office_http.open(request_obj, timeout=15) as response:
                command_result = json.loads(response.read().decode("utf-8", errors="ignore") or "{}")
        except Exception as error:
            return jsonify(error=f"OnlyOffice 保存命令失败：{error}"), 502
        return jsonify(ok=True, command=command_result)

    @app.get("/api/jobs/<identifier>/report/office/session/<session_id>")
    def report_office_session(identifier, session_id):
        _session_dir, meta_path = office_session_paths(identifier, session_id)
        meta = read_json(meta_path, default={})
        if not meta:
            abort(404)
        return jsonify(
            session_id=session_id,
            key=meta.get("key"),
            version=meta.get("version"),
            last_save=meta.get("last_save"),
            last_error=meta.get("last_error"),
        )

    @app.post("/api/jobs/<identifier>/report/office/session/<session_id>/finish")
    def report_office_finish(identifier, session_id):
        _session_dir, meta_path = office_session_paths(identifier, session_id)
        meta = read_json(meta_path, default={})
        if not meta:
            abort(404)
        meta["ignore_final_callbacks"] = True
        write_json(meta_path, meta)
        return jsonify(ok=True)

    app.extensions["demo_jobs"] = jobs
    return app


if __name__ == "__main__":
    config = configuration()
    url = f"http://{config['host']}:{config['port']}"
    print(f"Local report dashboard: {url}", flush=True)
    import urllib.error
    import urllib.request
    try:
        with urllib.request.urlopen(url + "/api/health", timeout=2) as response:
            import json
            existing = json.loads(response.read())
        if existing.get("app_id") == "subject-report-demo":
            if AUTO_OPEN_BROWSER:
                import webbrowser
                webbrowser.open(url)
            print("The local dashboard is already running.", flush=True)
            raise SystemExit(0)
    except (OSError, ValueError):
        pass
    if AUTO_OPEN_BROWSER:
        import webbrowser
        threading.Timer(1.5, lambda: webbrowser.open(url)).start()
    create_app().run(host=config["host"], port=config["port"], debug=False, threaded=True)
