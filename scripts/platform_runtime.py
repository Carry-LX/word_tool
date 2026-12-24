"""Machine-specific renderer and font settings, without changing report policy."""
from __future__ import annotations

import json
import os
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LOCAL_PATH = ROOT / "configs/runtime/local_runtime.json"


def settings() -> dict:
    return json.loads(LOCAL_PATH.read_text(encoding="utf-8")) if LOCAL_PATH.is_file() else {}


def render_environment() -> dict[str, str]:
    env = os.environ.copy()
    local = settings()
    bins = [ROOT / ".local/bin", ROOT / ".local/tools/poppler/bin"]
    bins.extend(Path(value) for value in local.get("renderer_bin_directories", []))
    if os.name == "nt":
        bins.append(Path("E:/tools/codex-bin"))
    current = env.get("PATH", env.get("Path", "")).split(os.pathsep)
    if os.name == "nt":
        current = [part for part in current
                   if part.rstrip("\\/").lower().replace("\\", "/") != "e:/tools/libreoffice/program"]
    env["PATH"] = os.pathsep.join(dict.fromkeys([*(str(p) for p in bins if p.is_dir()), *current]))
    if os.name == "nt":
        env["Path"] = env["PATH"]
    if sys.platform == "darwin":
        env.update(TMPDIR="/private/tmp", TEMP="/private/tmp", TMP="/private/tmp")
        env["FONTCONFIG_FILE"] = str(ROOT / "configs/runtime/macos-fonts.conf")
        env["SAL_FONTPATH"] = os.pathsep.join([
            "/System/Library/Fonts/Supplemental", "/System/Library/Fonts"])
    return env


def executable(name: str) -> str:
    value = settings().get(name)
    if value and Path(value).is_file():
        return str(value)
    found = shutil.which(name + (".exe" if os.name == "nt" else ""), path=render_environment()["PATH"])
    if not found:
        raise FileNotFoundError(f"Configure {name} in {LOCAL_PATH}")
    return found


def chinese_font(bold: bool = False) -> Path:
    local = settings()
    candidates = [
        local.get("chinese_font_bold" if bold else "chinese_font", ""),
        "C:/Windows/Fonts/msyhbd.ttc" if bold else "C:/Windows/Fonts/msyh.ttc",
        "C:/Windows/Fonts/simhei.ttf",
        "C:/Windows/Fonts/simsun.ttc",
        "/System/Library/Fonts/PingFang.ttc",
        *map(str, Path("/System/Library/AssetsV2/com_apple_MobileAsset_Font8").glob("*/AssetData/PingFang.ttc")),
        "/System/Library/Fonts/STHeiti Medium.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    ]
    for value in candidates:
        if value and Path(value).is_file():
            return Path(value)
    raise FileNotFoundError("A Chinese chart font must be configured in local_runtime.json")
