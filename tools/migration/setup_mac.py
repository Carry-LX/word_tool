"""Initialize macOS using explicit settings; never downloads Windows tools."""
from __future__ import annotations

import os
import json
import platform
import shutil
import subprocess
import sys
from pathlib import Path

from common import ROOT, PROFILE, save_json

RUNTIME_DATA_DIRECTORY = ROOT.parent / "word_tool-runtime"
RESTORE_RUNTIME_DATA = True
RUNTIME_DEPENDENCIES = Path.home() / ".cache/codex-runtimes/codex-primary-runtime/dependencies"
LIBREOFFICE = RUNTIME_DEPENDENCIES / "bin/override/soffice"
POPPLER_BIN = RUNTIME_DEPENDENCIES / "bin/override"
FULL_LIBREOFFICE = ROOT / ".local/tools/LibreOffice.app/Contents/MacOS/soffice"
CHINESE_FONT = Path("/System/Library/Fonts/Supplemental/Songti.ttc")


def main():
    if sys.platform != "darwin" or sys.version_info[:2] != (3, 12):
        raise RuntimeError("Run with the project Python 3.12 environment on macOS.")
    if shutil.disk_usage(ROOT).free < 12 * 1024**3:
        raise RuntimeError("At least 12 GiB free space is required.")
    local_path = ROOT / PROFILE["local_runtime_path"]
    local = json.loads(local_path.read_text(encoding="utf-8")) if local_path.is_file() else {}
    data_directory = Path(local.get("runtime_data_directory", RUNTIME_DATA_DIRECTORY)).expanduser()
    for name in ("processed", "external_data", "outputs"):
        target = data_directory / name
        target.mkdir(parents=True, exist_ok=True)
        link = ROOT / name
        if link.is_symlink():
            if link.resolve() != target.resolve():
                raise RuntimeError(f"Preserving existing link: {link}")
        elif link.is_dir():
            continue
        elif link.exists():
            raise RuntimeError(f"Preserving existing file: {link}")
        else:
            link.symlink_to(target, target_is_directory=True)
    if any((ROOT / name).is_dir() and not (ROOT / name).is_symlink()
           for name in ("processed", "external_data", "outputs")):
        raise RuntimeError("Existing in-project data was preserved; move it manually before external-root setup.")
    defaults = dict(temporary_directory="/private/tmp/word_tool",
                    runtime_data_directory=str(data_directory),
                    renderer_bin_directories=[str(POPPLER_BIN)],
                    soffice=str(LIBREOFFICE), field_update_soffice=str(FULL_LIBREOFFICE),
                    chinese_font=str(CHINESE_FONT))
    for key, value in defaults.items():
        local.setdefault(key, value)
    local.update(recommended_python=str(Path(sys.executable).absolute()), machine=platform.machine())
    save_json(local_path, local)
    Path(local["temporary_directory"]).mkdir(parents=True, exist_ok=True)
    sys.path.insert(0, str(ROOT / "scripts"))
    from platform_runtime import executable, chinese_font
    for name in ("soffice", "pdftoppm", "pdfinfo"):
        executable(name)
    chinese_font()
    if not Path(local["field_update_soffice"]).is_file():
        raise FileNotFoundError("Install full native LibreOffice and set field_update_soffice; see docs/MAC_DEPLOYMENT.md")
    if RESTORE_RUNTIME_DATA:
        import restore_runtime
        restore_runtime.RESTORE_WINDOWS_TOOLS = False
        restore_runtime.main()
    subprocess.run([sys.executable, "-B", str(ROOT / "tools/migration/check_portability.py")], check=True)


if __name__ == "__main__":
    main()
