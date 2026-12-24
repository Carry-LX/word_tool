"""Read-only API and browser checks for the local demonstration interface."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path

from playwright.sync_api import sync_playwright

from demo_runtime import PROJECT_DIR, configuration, write_json
from run_demo_dashboard import create_app

OUTPUT = PROJECT_DIR / "outputs/web_demo_validation"
BROWSER_CHANNEL = os.environ.get("REPORT_DEMO_BROWSER_CHANNEL", "msedge" if os.name == "nt" or
                                 Path("/Applications/Microsoft Edge.app").is_dir() else "chrome")


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    client = create_app().test_client()
    bootstrap = client.get("/api/bootstrap").json
    for page_path in ("/overview", "/generate", "/charts", "/reports"):
        page_response = client.get(page_path)
        assert page_response.status_code == 200 and "学科报告 Agent" in page_response.get_data(as_text=True)
    latest = bootstrap.get("latest_job")
    stage_results = bool(latest and latest.get("status") == "success" and latest.get("report") and all(node.get("result") for node in latest["stages"]))
    editor_payload = None
    artifact_rows = latest.get("artifacts", []) if latest else []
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
        assert page.locator(".nav-item").count() == 4
        assert page.locator(".overview-stat").count() == 4
        assert not page.locator("#subject").is_visible()
        page.wait_for_function("document.querySelectorAll('.sample-card').length === 3")
        page.screenshot(path=str(OUTPUT / "overview-desktop.png"), full_page=True)

        page.locator(".nav-item[data-route='generate']").click()
        page.wait_for_url("**/generate")
        assert page.locator(".app-page[data-page='generate']").is_visible()
        assert page.locator(".overview-page").is_hidden()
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
            assert page.locator(".artifact-item").count() == len(artifact_rows)
            page.locator(".artifact-item").first.click()
            page.wait_for_function("""() => {
                const image = document.getElementById('artifact-image');
                return image && !image.hidden && image.complete && image.naturalWidth > 0;
            }""")
            page.screenshot(path=str(OUTPUT / "charts-desktop.png"), full_page=True)

        page.locator(".nav-item[data-route='reports']").click()
        page.wait_for_url("**/reports")
        assert page.locator(".app-page[data-page='reports']").is_visible()
        page.locator("#preview").wait_for(state="visible")
        page.wait_for_function("!document.getElementById('preview').disabled && document.querySelectorAll('.sample-card').length === 3")
        if stage_results:
            page.locator("#edit-docx").click()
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
            page.screenshot(path=str(OUTPUT / "word-editor.png"))
            page.locator("#close-editor").click()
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
        before = page.locator(".sample-card").evaluate_all("rows => rows.map(row => row.dataset.reportId)")
        page.locator("#sample").click()
        page.wait_for_function("old => {const ids = Array.from(document.querySelectorAll('.sample-card')).map(row => row.dataset.reportId); return ids.length === 3 && ids.every(id => !old.includes(id));}", arg=before)

        # Deep links must render the selected page directly.
        page.goto(f"{base}/charts", wait_until="networkidle")
        page.wait_for_function("document.querySelector('.app-page:not([hidden])').dataset.page === 'charts'")
        if stage_results:
            page.wait_for_function("document.querySelectorAll('.artifact-item').length > 0")
        page.goto(f"{base}/overview", wait_until="networkidle")
        page.wait_for_function("document.querySelector('.app-page:not([hidden])').dataset.page === 'overview'")

        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_function("document.getElementById('report-count').textContent !== '—'")
        for route in ("overview", "generate", "charts", "reports"):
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
        assert not errors, errors
        browser.close()
    write_json(OUTPUT / "smoke_checks.json", {"status": "pass", "report_count": len(rows), "sample_pool_count": first["pool_size"],
                                              "subject_count": len(bootstrap["subjects"]), "browser_errors": errors, "stage_results_checked": bool(stage_results),
                                              "checks": ["six_esi_bindings", "excluded_two_esi_topics", "input_validation", "cross_origin_guard",
                                                         "random_sampling_and_exclusion", "download_bytes", "real_page_preview", "page_and_chart_navigation",
                                                         "per_artifact_nodes", "artifact_preview", "word_editor_true_pagination",
                                                         "multi_page_navigation", "deep_links", "mobile_width"]})
    print(json.dumps({"status": "pass", "output": str(OUTPUT)}, ensure_ascii=True))


if __name__ == "__main__":
    main()
