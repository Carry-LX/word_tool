"""Read-only API and browser checks for the local demonstration interface."""
from __future__ import annotations

import hashlib
import base64
import json
import os
import urllib.request
import zipfile
from pathlib import Path
from unittest.mock import patch

from playwright.sync_api import sync_playwright

from demo_runtime import PROJECT_DIR, configuration, job_root, write_json
from run_demo_dashboard import create_app

OUTPUT = PROJECT_DIR / "outputs/web_demo_validation"
BROWSER_CHANNEL = os.environ.get("REPORT_DEMO_BROWSER_CHANNEL", "msedge" if os.name == "nt" or
                                 Path("/Applications/Microsoft Edge.app").is_dir() else "chrome")


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    client = create_app().test_client()
    bootstrap = client.get("/api/bootstrap").json
    previous_ai_key = os.environ.pop("DEEPSEEK_API_KEY", None)
    previous_ai_notice = os.environ.get("AI_KEY_NOTICE")
    try:
        ai_status = client.get("/api/ai/status")
        assert ai_status.status_code == 200 and ai_status.json.get("configured") is False
        assert ai_status.json.get("notice") == ""
        ai_empty = client.post("/api/ai/chat", json={"message": "   "})
        assert ai_empty.status_code == 400
        ai_chat = client.post("/api/ai/chat", json={
            "message": "这份报告的核心结论是什么？",
            "history": [],
            "context": {"page": "reports", "job_id": "", "report_id": "", "artifact_id": "", "word_selection": ""},
        })
        assert ai_chat.status_code == 200 and ai_chat.json.get("status") == "unavailable"
        assert "DEEPSEEK_API_KEY" in ai_chat.json.get("reason", "")
    finally:
        if previous_ai_key is not None:
            os.environ["DEEPSEEK_API_KEY"] = previous_ai_key
        if previous_ai_notice is None:
            os.environ.pop("AI_KEY_NOTICE", None)
        else:
            os.environ["AI_KEY_NOTICE"] = previous_ai_notice
    for page_path in ("/overview", "/generate", "/charts", "/reports"):
        page_response = client.get(page_path)
        assert page_response.status_code == 200 and "学科报告 Agent" in page_response.get_data(as_text=True)
    latest = bootstrap.get("latest_job")
    stage_results = bool(latest and latest.get("status") == "success" and latest.get("report") and all(node.get("result") for node in latest["stages"]))
    editor_payload = None
    artifact_rows = latest.get("artifacts", []) if latest else []
    word_image_metadata = None
    if stage_results and artifact_rows:
        raw_state = json.loads((job_root() / latest["id"] / "state.json").read_text(encoding="utf-8"))
        docx_path = Path(raw_state["report"]["docx"])
        with zipfile.ZipFile(docx_path) as archive:
            media_names = [name for name in archive.namelist() if name.startswith("word/media/") and name.lower().endswith(".png")]
            media_rows = [(name, archive.read(name)) for name in media_names[:14]]
        for _name, image_bytes in media_rows:
            image_response = client.post(f"/api/jobs/{latest['id']}/report/word-selection-image", json={
                "src": "data:image/png;base64," + base64.b64encode(image_bytes).decode("ascii"),
                "width": 0,
                "height": 0,
            })
            assert image_response.status_code == 200, image_response.get_json()
            candidate = image_response.json
            word_image_metadata = candidate
            if candidate.get("matched_artifact"):
                break
        assert word_image_metadata and word_image_metadata.get("matched_artifact"), word_image_metadata
        image_asset = client.get(word_image_metadata["url"])
        assert image_asset.status_code == 200 and image_asset.mimetype == "image/png"
        captured_prompt = {}
        previous_key = os.environ.get("DEEPSEEK_API_KEY")
        previous_notice = os.environ.get("AI_KEY_NOTICE")
        os.environ["DEEPSEEK_API_KEY"] = "test-key"
        os.environ["AI_KEY_NOTICE"] = "测试：当前使用共享额度，请尽快添加个人 Key。"
        try:
            configured_status = client.get("/api/ai/status").json
            assert configured_status["configured"] is True
            assert configured_status["notice"] == os.environ["AI_KEY_NOTICE"]
            def fake_chat(_settings, messages, _api_key):
                captured_prompt["system"] = messages[0]["content"]
                return {"model": "test-model", "choices": [{"message": {"content": "当前图表展示了 3 个榜单的口径差异。"}}]}

            with patch("report_assistant._call_chat", side_effect=fake_chat):
                grounded = client.post("/api/ai/chat", json={
                    "message": "请结合图表解释这段文字。",
                    "history": [],
                    "context": {
                        "page": "reports",
                        "job_id": latest["id"],
                        "report_id": latest["report"]["id"],
                        "artifact_id": artifact_rows[0]["id"],
                        "word_selection": "这是一段从 Word 中选中的测试文字。",
                        "word_image": {"asset_id": word_image_metadata["asset_id"]},
                    },
                })
            assert grounded.status_code == 200 and grounded.json.get("status") == "ready", grounded.json
            assert grounded.json["context_used"]["chart"] == (artifact_rows[0].get("label") or "")
            assert grounded.json["context_used"]["has_word_selection"] is True
            assert grounded.json["context_used"]["word_image"] is True
            assert grounded.json["context_used"]["word_image_match"] == word_image_metadata["matched_artifact"]["label"]
            assert grounded.json["context_used"]["has_report"] is True
            assert (artifact_rows[0].get("label") or "") in captured_prompt["system"]
            assert "这是一段从 Word 中选中的测试文字" in captured_prompt["system"]
            assert word_image_metadata["matched_artifact"]["label"] in captured_prompt["system"]
        finally:
            if previous_key is None:
                os.environ.pop("DEEPSEEK_API_KEY", None)
            else:
                os.environ["DEEPSEEK_API_KEY"] = previous_key
            if previous_notice is None:
                os.environ.pop("AI_KEY_NOTICE", None)
            else:
                os.environ["AI_KEY_NOTICE"] = previous_notice
    if stage_results:
        for node in latest["stages"]:
            assert not node["result"].get("preview_error")
            for item in node["result"].get("images", []):
                assert "path" not in item and item["url"].startswith(f"/api/jobs/{latest['id']}/outputs/")
                assert client.get(item["url"]).status_code == 200
        assert client.get(f"/api/jobs/{latest['id']}/outputs/unknown").status_code == 404
        assert artifact_rows, "successful job should expose per-artifact nodes"
        for item in artifact_rows:
            assert "path" not in item and "ai" in item and item["order"] >= 1
            if item.get("preview_url"):
                assert client.get(item["preview_url"]).status_code == 200
        assert client.get(f"/api/jobs/{latest['id']}/artifacts/not-valid/preview").status_code == 404
        editor_response = client.get(f"/api/jobs/{latest['id']}/report/editor")
        assert editor_response.status_code == 200
        editor_payload = editor_response.get_json()
        assert editor_payload["blocks"] and editor_payload["stats"]["paragraphs"] > 10
    assert bootstrap["subjects"] and bootstrap["sample_pool_count"] > 3
    rows = client.get("/api/reports").json["reports"]
    assert not {"geosciences", "social_sciences_general"} & {row["code"] for row in rows}
    assert len([row for row in rows if row["has_esi"] and row["origin"] == "history"]) == 6
    assert client.post("/api/jobs", json={"subject_code": "invalid"}).status_code == 400
    assert client.post("/api/jobs", json=[]).status_code == 400
    assert client.post("/api/sample", json={"count": 0}).status_code == 400
    assert client.post("/api/sample", json={"count": True}).status_code == 400
    assert client.post("/api/sample", json={"count": 999}).status_code == 400
    assert client.post("/api/jobs", json={"subject_code": "0830"}, headers={"Origin": "http://example.com"}).status_code == 403
    assert client.get("/api/jobs/not-a-job").status_code == 404
    first = client.post("/api/sample", json={"count": 3}).json
    second = client.post("/api/sample", json={"count": 3, "exclude": [row["id"] for row in first["reports"]]}).json
    assert not {row["id"] for row in first["reports"]} & {row["id"] for row in second["reports"]}
    for row in first["reports"] + second["reports"]:
        assert row["report_type"] == "full_subject_report" and len(row["sources"]) >= 3
        detail = client.get(f"/api/reports/{row['id']}").json
        assert len(detail["pages"]) == row["page_count"]
        assert client.get(detail["pages"][0]).status_code == 200
        assert client.get(f"/api/files/{row['id']}/page/9999").status_code == 404
        with client.get(detail["docx_url"]) as downloaded:
            assert downloaded.status_code == 200 and downloaded.data.startswith(b"PK")
            assert "attachment" in downloaded.headers["Content-Disposition"]
    config = configuration()
    office_settings = config.get("onlyoffice") if isinstance(config.get("onlyoffice"), dict) else {}
    office_up = False
    if office_settings.get("enabled", True) is not False:
        try:
            with urllib.request.urlopen(str(office_settings.get("document_server_url", "http://127.0.0.1:8088")).rstrip("/") + "/healthcheck", timeout=2) as office_response:
                office_up = office_response.status == 200 and office_response.read().strip().lower() == b"true"
        except Exception:
            office_up = False
    if office_up and stage_results:
        office_config = client.get(f"/api/jobs/{latest['id']}/report/office/config")
        assert office_config.status_code == 200 and office_config.json.get("available") is True
        plugins = office_config.json["config"]["editorConfig"].get("plugins") or {}
        assert plugins.get("autostart") == ["asc.{3E5D8F7A-6B42-4C91-9A73-5F2D8E4B1C66}"]
        assert any("ai-sidebar-bridge-v3/config.json" in url for url in plugins.get("pluginsData") or [])
        with urllib.request.urlopen(plugins["pluginsData"][0], timeout=5) as plugin_response:
            assert plugin_response.status == 200 and b"AI Sidebar Selection Bridge" in plugin_response.read()
        plugin_js_url = str(plugins["pluginsData"][0]).replace("config.json", "plugin.js")
        with urllib.request.urlopen(plugin_js_url, timeout=5) as plugin_js_response:
            plugin_js = plugin_js_response.read()
            assert b"GetImageDataFromSelection" in plugin_js and b"GetSelectionType" in plugin_js
    errors = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel=BROWSER_CHANNEL, headless=True)
        page = browser.new_page(viewport={"width": 1440, "height": 1050}, device_scale_factor=1)
        page.on("pageerror", lambda error: errors.append(str(error)))
        base = f"http://{config['host']}:{config['port']}"
        page.goto(base, wait_until="networkidle")
        page.wait_for_url("**/overview")
        page.wait_for_function("document.getElementById('report-count').textContent !== '—'")
        assert page.locator(".app-page:not([hidden])").get_attribute("data-page") == "overview"
        assert page.locator(".nav-item").count() == 5
        assert page.locator(".overview-stat").count() == 4
        assert page.locator(".workspace-header").count() == 0
        assert page.locator("#sidebar-collapse").is_visible()
        workspace_before = page.locator(".workspace-shell").bounding_box()["width"]
        page.locator("#sidebar-collapse").click()
        page.wait_for_function("document.querySelector('.app-shell').classList.contains('left-collapsed')")
        assert page.locator("#left-sidebar").is_hidden() and page.locator("#sidebar-expand").is_visible()
        workspace_after = page.locator(".workspace-shell").bounding_box()["width"]
        assert workspace_after - workspace_before >= 180
        page.screenshot(path=str(OUTPUT / "left-sidebar-collapsed.png"), full_page=False)
        page.locator("#sidebar-expand").click()
        page.wait_for_function("!document.querySelector('.app-shell').classList.contains('left-collapsed')")
        assert page.locator("#left-sidebar").is_visible() and page.locator("#sidebar-expand").is_hidden()
        assert page.locator("#overview-chat-form").is_visible()
        assert page.locator("#ai-sidebar").is_hidden() and page.locator("#ai-sidebar-toggle").is_hidden()
        assert not page.locator("#subject").is_visible()
        page.wait_for_function("document.querySelectorAll('.word-library-item').length > 40")
        page.screenshot(path=str(OUTPUT / "overview-desktop.png"), full_page=True)

        page.locator(".nav-item[data-route='generate']").click()
        page.wait_for_url("**/generate")
        assert page.locator(".app-page[data-page='generate']").is_visible()
        assert page.locator(".overview-page").is_hidden()
        assert page.locator("#ai-sidebar").is_visible()
        assert page.locator("#ai-report-select").is_visible()
        assert page.locator("#ai-sidebar").bounding_box()["width"] >= 300
        ai_workspace_before = page.locator(".workspace-shell").bounding_box()["width"]
        page.locator("#ai-sidebar-collapse").click()
        page.wait_for_function("document.querySelector('.app-shell').classList.contains('ai-collapsed')")
        assert page.locator("#ai-sidebar").is_hidden() and page.locator("#ai-sidebar-toggle").is_visible()
        ai_workspace_after = page.locator(".workspace-shell").bounding_box()["width"]
        assert ai_workspace_after - ai_workspace_before >= 300
        page.locator("#ai-sidebar-toggle").click()
        page.wait_for_function("!document.querySelector('.app-shell').classList.contains('ai-collapsed')")
        assert page.locator("#ai-sidebar").is_visible()
        page.wait_for_function("!document.getElementById('subject').disabled")
        assert page.locator(".node").count() == 6
        assert page.locator("#subject option").count() == len(bootstrap["subjects"])
        if stage_results:
            page.locator(".node[data-stage='data']").click()
            assert page.locator(".stage-table tbody tr").count() == 7
            assert page.locator("#follow-stage").get_attribute("aria-pressed") == "false"
            page.locator(".node[data-stage='sources']").click()
            assert page.locator(".stage-table tbody tr").count() == 4
            page.locator(".node[data-stage='artifacts']").click()
            assert page.locator(".stage-jump-button").count() == 1
            page.screenshot(path=str(OUTPUT / "generate-desktop.png"), full_page=True)
            page.locator(".stage-jump-button").click()
            page.wait_for_url("**/charts")
            assert page.locator(".app-page[data-page='charts']").is_visible()
            assert page.locator("#artifact-explorer").is_visible()
            assert page.locator("#artifact-select option").count() == len(artifact_rows)
            assert page.locator(".artifact-item").count() == 0
            if len(artifact_rows) > 1:
                page.locator("#artifact-next").click()
                assert page.locator("#artifact-select").input_value() == artifact_rows[1]["id"]
                page.locator("#artifact-prev").click()
                assert page.locator("#artifact-select").input_value() == artifact_rows[0]["id"]
            page.wait_for_function("""() => {
                const image = document.getElementById('artifact-image');
                return image && !image.hidden && image.complete && image.naturalWidth > 0;
            }""")
            chart_chip = page.locator(".ai-context-chip[data-kind='chart']")
            chart_chip.wait_for(state="visible")
            assert (artifact_rows[0].get("label") or artifact_rows[0]["id"]) in chart_chip.inner_text()
            page.screenshot(path=str(OUTPUT / "charts-desktop.png"), full_page=True)

        if stage_results:
            # Sidebar entry opens the editor; every subsequent selection syncs automatically.
            page.locator("#ai-word-open").click()
            page.wait_for_url("**/reports")
            page.wait_for_function("!document.getElementById('office-workspace').hidden || !document.getElementById('editor-dialog').hidden", timeout=30000)
            assert page.locator("#ai-word-open").is_hidden() and page.locator("#ai-word-sync-status").is_visible()
            assert page.locator("#office-capture-selection").count() == 0 and page.locator("#editor-capture-selection").count() == 0
            if office_up:
                page.wait_for_function("document.getElementById('office-status').innerText.includes('已就绪') || document.getElementById('office-status').innerText.includes('错误') || document.getElementById('office-status').innerText.includes('无法')", timeout=60000)
                assert "已就绪" in page.locator("#office-status").inner_text(), page.locator("#office-status").inner_text()
                assert page.locator(".office-workspace .auto-sync-pill").is_visible()
                assert page.locator("#office-workspace").is_visible() and page.locator("#review").is_hidden()
                assert page.locator("#office-workspace iframe").count() >= 1
                office_box = page.locator("#office-workspace").bounding_box()
                sidebar_box = page.locator("#ai-sidebar").bounding_box()
                assert office_box["height"] >= page.viewport_size["height"] - 30
                assert page.locator(".workspace-footer").is_hidden()
                assert office_box["x"] + office_box["width"] <= sidebar_box["x"] + 1
                for _ in range(20):
                    if any("ai-sidebar-bridge-v3/index.html" in frame.url for frame in page.frames):
                        break
                    page.wait_for_timeout(250)
                assert any("ai-sidebar-bridge-v3/index.html" in frame.url for frame in page.frames), [frame.url for frame in page.frames]
                editor_frame = next(frame for frame in page.frames if "documenteditor/main/index.html" in frame.url)
                editor_frame.locator("#id_viewer_overlay").click(position={"x": 320, "y": 90})
                page.keyboard.press("Control+A")
                word_chip = page.locator(".ai-context-chip[data-kind='word']")
                word_chip.wait_for(state="visible", timeout=10000)
                assert "OnlyOffice 选区" in word_chip.inner_text()
                first_word_text = word_chip.inner_text()
                editor_frame.locator("#id_viewer_overlay").click(position={"x": 320, "y": 145})
                page.keyboard.press("Control+Home")
                page.keyboard.down("Shift")
                for _ in range(12):
                    page.keyboard.press("ArrowRight")
                page.keyboard.up("Shift")
                page.wait_for_function("old => document.querySelector(\".ai-context-chip[data-kind='word']\")?.innerText !== old", arg=first_word_text, timeout=10000)
                assert "OnlyOffice 选区" in word_chip.inner_text()

                page.evaluate("meta => setAiWordImageContext(meta, 'OnlyOffice')", word_image_metadata)
                image_chip = page.locator(".ai-context-chip[data-word-type='image']")
                image_chip.wait_for(state="visible", timeout=5000)
                assert word_image_metadata["matched_artifact"]["label"] in image_chip.inner_text()
                page.wait_for_function("() => {const img = document.querySelector('.ai-context-chip-thumb'); return img && img.complete && img.naturalWidth > 0;}")
                assert "解释这张 Word 图片" in page.locator("#ai-suggestions").inner_text()

                page.route("**/api/ai/chat", lambda route: route.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps({"status": "unavailable", "reason": "AI 助手尚未配置模型 Key（环境变量 DEEPSEEK_API_KEY）。配置后重启工作台即可使用。"}, ensure_ascii=False),
                ))
                page.locator("#ai-input").fill("这张图的核心结论是什么？")
                page.locator("#ai-send").click()
                page.wait_for_function("document.querySelector('.ai-message.assistant .ai-message-body')?.innerText.includes('尚未配置模型 Key')")
                assert "这张图的核心结论是什么" in page.locator(".ai-message.user .ai-message-body").last.inner_text()
                page.unroute("**/api/ai/chat")
                page.screenshot(path=str(OUTPUT / "onlyoffice-editor.png"))
                page.locator("#office-close").click()
                page.wait_for_function("document.getElementById('office-workspace').hidden && !document.getElementById('review').hidden")
                page.evaluate("openDocumentEditor()")
                page.wait_for_function("!document.getElementById('editor-dialog').hidden")
                page.wait_for_function("document.querySelectorAll('#editor-blocks textarea.doc-text').length > 10")
                assert page.locator("#editor-dialog").bounding_box()["height"] >= page.viewport_size["height"] - 30
                assert page.locator(".inline-editor .auto-sync-pill").is_visible()
            else:
                page.wait_for_function("!document.getElementById('editor-dialog').hidden")
                page.wait_for_function("document.querySelectorAll('#editor-blocks textarea.doc-text').length > 10")
            assert page.locator("#editor-blocks table").count() == editor_payload["stats"]["tables"]
            assert page.locator("#editor-block-summary").inner_text().find(str(editor_payload["stats"]["inline_shapes"])) >= 0
            page.wait_for_function("""() => {
                const image = document.getElementById('editor-page-image');
                return image && image.complete && image.naturalWidth > 0;
            }""")
            assert page.locator("#editor-page-indicator").inner_text() == f"1 / {editor_payload['page_count']}"
            page.locator("#editor-next").click()
            assert page.locator("#editor-page-indicator").inner_text() == f"2 / {editor_payload['page_count']}"
            page.evaluate("""() => {
                const area = Array.from(document.querySelectorAll('#editor-blocks textarea.doc-text')).find(item => !item.readOnly && item.value.length > 12);
                area.focus(); area.setSelectionRange(0, Math.min(12, area.value.length));
                area.dispatchEvent(new Event('mouseup', {bubbles: true}));
            }""")
            page.locator(".ai-context-chip[data-kind='word']").wait_for(state="visible", timeout=8000)
            assert "Word 选区" in page.locator(".ai-context-chip[data-kind='word']").inner_text()
            fallback_first_text = page.locator(".ai-context-chip[data-kind='word']").inner_text()
            page.evaluate("""() => {
                const area = Array.from(document.querySelectorAll('#editor-blocks textarea.doc-text')).find(item => !item.readOnly && item.value.length > 12);
                area.focus(); area.setSelectionRange(0, 6);
                area.dispatchEvent(new Event('mouseup', {bubbles: true}));
            }""")
            page.wait_for_function("old => document.querySelector(\".ai-context-chip[data-kind='word']\")?.innerText !== old", arg=fallback_first_text, timeout=5000)
            page.screenshot(path=str(OUTPUT / "word-editor.png"))
            page.locator("#close-editor").click()
            page.wait_for_function("document.getElementById('editor-dialog').hidden && !document.getElementById('review').hidden")
        else:
            page.locator(".nav-item[data-route='reports']").click()
            page.wait_for_url("**/reports")
        assert page.locator(".app-page[data-page='reports']").is_visible()
        page.locator("#preview").wait_for(state="visible")
        page.wait_for_function("!document.getElementById('preview').disabled && !document.getElementById('edit-docx').disabled && document.querySelectorAll('.word-library-item').length > 40")
        assert page.locator("#edit-docx").is_visible() and page.locator("#edit-docx").is_enabled()
        page.screenshot(path=str(OUTPUT / "reports-desktop.png"), full_page=True)
        page.locator("#preview").click()
        page.wait_for_function("document.getElementById('page-image').complete && document.getElementById('page-image').naturalWidth > 0")
        page.locator("#last-page").click()
        page.wait_for_function("document.getElementById('page-number').value === document.getElementById('page-number').max")
        page.screenshot(path=str(OUTPUT / "report-last-page.png"))
        if page.locator("#charts-tab").is_enabled():
            page.locator("#charts-tab").click()
            page.wait_for_function("document.getElementById('charts-tab').getAttribute('aria-selected') === 'true'")
        page.locator("#close-viewer").click()
        before = page.locator(".word-library-item.active").get_attribute("data-report-id")
        page.locator("#sample").click()
        page.wait_for_function("old => {const id = document.querySelector('.word-library-item.active')?.dataset.reportId; return !!id && id !== old;}", arg=before)
        assert page.locator("#ai-report-select").input_value() == page.locator(".word-library-item.active").get_attribute("data-report-id")
        if stage_results and bootstrap.get("latest_job", {}).get("report"):
            latest_report_id = bootstrap["latest_job"]["report"]["id"]
            page.locator("#ai-report-select").select_option(latest_report_id)
            page.wait_for_function("id => document.querySelector('.word-library-item.active')?.dataset.reportId === id", arg=latest_report_id)

        # Deep links must render the selected page directly.
        page.goto(f"{base}/charts", wait_until="networkidle")
        page.wait_for_function("document.querySelector('.app-page:not([hidden])').dataset.page === 'charts'")
        if stage_results:
            page.wait_for_function("document.querySelectorAll('#artifact-select option').length > 0")
        page.goto(f"{base}/overview", wait_until="networkidle")
        page.wait_for_function("document.querySelector('.app-page:not([hidden])').dataset.page === 'overview'")
        page.locator("#ai-grab-chart").click()
        page.wait_for_url("**/charts")
        page.wait_for_function("document.querySelector('.app-page:not([hidden])').dataset.page === 'charts'")
        if stage_results:
            page.locator(".ai-context-chip[data-kind='chart']").wait_for(state="visible")
        page.goto(f"{base}/overview", wait_until="networkidle")
        page.wait_for_function("document.querySelector('.app-page:not([hidden])').dataset.page === 'overview'")

        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_function("document.getElementById('report-count').textContent !== '—'")
        assert page.locator("#overview-chat-input").is_visible()
        assert page.locator("#ai-sidebar-toggle").is_hidden()
        page.locator(".nav-item[data-route='reports']").click()
        page.locator("#ai-sidebar").wait_for(state="hidden", timeout=3000)
        page.locator("#ai-sidebar-toggle").click()
        page.locator("#ai-sidebar").wait_for(state="visible")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.locator("#ai-grab-chart").click()
        page.wait_for_url("**/charts")
        page.locator("#ai-sidebar").wait_for(state="hidden", timeout=3000)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        for route in ("overview", "generate", "charts", "reports", "settings"):
            page.locator(f".nav-item[data-route='{route}']").click()
            page.wait_for_function(f"document.querySelector('.app-page:not([hidden])').dataset.page === '{route}'")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"Mobile horizontal overflow on {route}"
        page.locator(".nav-item[data-route='charts']").click()
        page.wait_for_function("document.querySelector('.app-page:not([hidden])').dataset.page === 'charts'")
        if stage_results:
            page.wait_for_function("""() => {
                const image = document.getElementById('artifact-image');
                return image && !image.hidden && image.complete && image.naturalWidth > 0;
            }""")
        page.screenshot(path=str(OUTPUT / "dashboard-mobile.png"), full_page=True)
        # A task picker choice opens an isolated workspace without starting a job.
        page.locator(".nav-item[data-route='generate']").click()
        initial = page.locator("#subject").input_value()
        code = next(row["code"] for row in rows if row["code"] != initial)
        allowed = {row["id"] for row in rows if row["code"] == code}
        page.locator("#subject").select_option(code)
        page.wait_for_url(f"**/subject/{code}")
        assert page.locator("#left-sidebar").is_hidden()
        assert code in page.locator("#subject-chat-scope").inner_text()
        for route in ("charts", "reports", "generate"):
            page.locator(f".subject-nav [data-route='{route}']").click()
            assert page.url == f"{base}/{route}?subject={code}"
            assert page.locator("#subject-switch-select").input_value() == code
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.reload(wait_until="networkidle")
        assert page.locator("#ai-report-select").input_value() in allowed
        assert set(page.locator(".word-library-item").evaluate_all("els => els.map(e => e.dataset.reportId)")) == allowed
        page.locator("#subject-back").click()
        assert page.locator("#left-sidebar").is_visible()
        assert not errors, errors
        browser.close()
    write_json(OUTPUT / "smoke_checks.json", {"status": "pass", "report_count": len(rows), "sample_pool_count": first["pool_size"],
                                              "subject_count": len(bootstrap["subjects"]), "browser_errors": errors, "stage_results_checked": bool(stage_results),
                                              "checks": ["six_esi_bindings", "excluded_two_esi_topics", "input_validation", "cross_origin_guard",
                                                         "random_sampling_and_exclusion", "download_bytes", "real_page_preview", "page_and_chart_navigation",
                                                         "per_artifact_nodes", "artifact_preview", "multi_page_navigation", "deep_links",
                                                         "word_object_library", "selected_word_edit_button", "word_object_picker_sync", "random_word_selection",
                                                         "onlyoffice_available" if office_up else "onlyoffice_fallback",
                                                         "unified_ai_sidebar", "sidebar_direct_flow", "chart_ai_context", "word_selection_bridge", "ai_chat_api",
                                                         "automatic_selection_no_buttons", "word_selection_live_refresh", "word_image_reference", "editor_full_height",
                                                         "left_sidebar_collapse", "ai_sidebar_collapse", "artifact_selector", "no_top_header",
                                                         "word_editor_true_pagination", "mobile_width"]})
    print(json.dumps({"status": "pass", "output": str(OUTPUT)}, ensure_ascii=True))


if __name__ == "__main__":
    main()
