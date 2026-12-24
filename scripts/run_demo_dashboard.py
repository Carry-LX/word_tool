"""Local dashboard. Configuration lives in the runtime profile, without CLI flags."""
from __future__ import annotations

import copy
import ctypes
import os
import re
import shutil
import subprocess
import threading
import uuid
from pathlib import Path

from flask import Flask, abort, jsonify, request, send_file, send_from_directory

from demo_artifacts import analyze_artifact, artifact_preview_path, public_artifacts
from demo_catalog import catalog, public_report, report_record, sample_reports, subjects
from demo_document_editor import apply_document_edits, document_payload
from demo_runtime import PROJECT_DIR, configuration, job_root, now, read_json, write_json

FRONTEND = PROJECT_DIR / "frontend/demo"
AUTO_OPEN_BROWSER = os.environ.get("REPORT_DEMO_OPEN_BROWSER", "0") == "1"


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
        state = read_json(state_path)
        if state and state["status"] in {"pending", "running"}:
            process = self.processes.get(identifier)
            live = process.poll() is None if process else process_alive(state.get("pid", 0))
            if not live:
                # Read once more after process exit: its final atomic write may have won the race.
                state = read_json(state_path)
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

    def start(self, subject: dict) -> dict:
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


def create_app() -> Flask:
    app = Flask(__name__, static_folder=None)
    app.json.ensure_ascii = False
    jobs = Jobs()
    historical = catalog()
    choices = subjects()
    config = configuration()

    def reports():
        fresh = [state["report"] for state in jobs.all() if state.get("status") == "success" and state.get("report")]
        return fresh + historical

    def find_report(identifier):
        row = next((row for row in reports() if row["id"] == identifier), None)
        if not row:
            abort(404)
        return row

    @app.before_request
    def local_origin():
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
    def index():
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
        latest = next(iter(jobs.all()), None)
        runtime = read_json(PROJECT_DIR / "configs/runtime/agent_runtime_profile.json")
        policy = read_json(PROJECT_DIR / runtime["word_pipeline"]["editorial_policy_path"])
        return jsonify(university=config["university"], subjects=choices, default_subject_code=config["default_subject_code"], esi_subject_codes=list(policy["bindings"]),
                       stages=config["stages"], report_count=len(rows), sample_pool_count=pool_size,
                       sample_count=config["default_sample_count"], latest_job=public_job(latest) if latest else None)

    @app.get("/api/health")
    def health():
        return jsonify(app_id="subject-report-demo", version=2)

    @app.get("/api/reports")
    def report_list():
        return jsonify(reports=[public_report(row) for row in reports()])

    @app.get("/api/reports/<identifier>")
    def report_detail(identifier):
        row = find_report(identifier)
        return jsonify(**public_report(row), pages=[f"/api/files/{identifier}/page/{index}" for index in range(len(row["pages"]))],
                       charts=[f"/api/files/{identifier}/chart/{index}" for index in range(len(row["charts"]))],
                       docx_url=f"/api/files/{identifier}/docx/0", pdf_url=f"/api/files/{identifier}/pdf/0" if row["pdf"] else None)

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
        result = jobs.start(subject)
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
            analysis = analyze_artifact(identifier, state, artifact_id, force=force)
        except LookupError:
            abort(404)
        except Exception as error:
            return jsonify(error=f"AI 解读失败：{error}"), 502
        return jsonify(analysis=analysis, job=public_job(jobs.read(identifier)))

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
