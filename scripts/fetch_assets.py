#!/usr/bin/env python3
"""Pulls everything the desktop build bundles: ONNX Runtime, the Maia models and the Stockfish binary.

usage: fetch_assets.py [--ort] [--stockfish] [--openings] [--models ID ...]   (no flags = all four)
Models come from the "models" release; gh needs GH_TOKEN, set automatically in Actions.
"""
import argparse
import csv
import hashlib
import io
import json
import os
import pathlib
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
MODELS_DIR = ROOT / "src-tauri" / "resources" / "models"
ORT_DIR = ROOT / "src-tauri" / "resources" / "ort"
SF_DIR = ROOT / "src-tauri" / "resources" / "stockfish"

OPENINGS_JS = ROOT / "src" / "openings.js"
THEORY_JS = ROOT / "src" / "opening-theory.js"
OPENINGS_COMMIT = "48a8c0e733facfdc9a3723fe882e51ec28014074"

ORT_VERSION = os.environ.get("ORT_VERSION", "1.32.0")
SF_TAG = os.environ.get("STOCKFISH_TAG")

# Lichess's Stockfish 19 with a ~1 MB net; official releases only ship the full-size one
LITE_REPO = "https://github.com/lichess-org/dart-multistockfish"
LITE_COMMIT = "94b39d644267e0c5599569d8f7a0dae37d3f2c9f"
LITE_SOURCES = "pkgs/multistockfish_light/ios/multistockfish_light/Sources/multistockfish_light"
LITE_NET = "nn-61e7af4bb97d.nnue"
LITE_NET_SHA256 = "61e7af4bb97d51eeeb25d322916f86513b5cd3a827ce189c98c6e31946f99e5b"


def get(url: str) -> bytes:
    print(f"GET {url}")
    req = urllib.request.Request(url, headers={"User-Agent": "maia-chess-build"})
    with urllib.request.urlopen(req, timeout=300) as r:
        return r.read()


def clear(dest: pathlib.Path, keep: str = "README.txt") -> None:
    dest.mkdir(parents=True, exist_ok=True)
    for f in dest.iterdir():
        if f.is_file() and f.name != keep:
            f.unlink()


def fetch_ort() -> None:
    machine = platform.machine().lower()
    arm = machine in ("arm64", "aarch64")
    system = platform.system()
    if system == "Windows":
        tag, libs = ("win_arm64" if arm else "win_amd64"), ("onnxruntime.dll", "onnxruntime_providers_shared.dll")
    elif system == "Linux":
        tag, libs = ("manylinux_2_28_aarch64" if arm else "manylinux_2_28_x86_64"), ("libonnxruntime.so.",)
    else:
        sys.exit(f"no ONNX Runtime package wired up for {system}")

    # GitHub release assets for 1.31.0 are gone; the PyPI wheel carries the same shared library
    meta = json.loads(get(f"https://pypi.org/pypi/onnxruntime/{ORT_VERSION}/json"))
    wheel = next((u for u in meta["urls"] if u["filename"].endswith(f"-cp312-cp312-{tag}.whl")), None)
    if wheel is None:
        sys.exit(f"no onnxruntime {ORT_VERSION} cp312 wheel for {tag} on PyPI")
    data = get(wheel["url"])
    if hashlib.sha256(data).hexdigest() != wheel["digests"]["sha256"]:
        sys.exit(f"checksum mismatch for {wheel['filename']}")

    clear(ORT_DIR)
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for member in z.namelist():
            base = pathlib.PurePosixPath(member).name
            if member.startswith("onnxruntime/capi/") and base.startswith(libs):
                (ORT_DIR / base).write_bytes(z.read(member))
    if not any(f.name.startswith(("onnxruntime.dll", "libonnxruntime.so")) for f in ORT_DIR.iterdir()):
        sys.exit(f"no ONNX Runtime library found in {wheel['filename']}")
    print("ORT:", sorted(f.name for f in ORT_DIR.iterdir()))


def fetch_models(ids: list[str]) -> None:
    clear(MODELS_DIR)
    for model in ids:
        # repo-root copy takes priority over the release
        local = ROOT / f"{model}.onnx"
        if local.is_file():
            shutil.copy2(local, MODELS_DIR / local.name)
            print(f"using {local}")
            continue
        r = subprocess.run(
            ["gh", "release", "download", "models", "--pattern", f"{model}.onnx", "--dir", str(MODELS_DIR), "--clobber"]
        )
        if r.returncode:
            sys.exit(f"couldn't download {model}.onnx; run the Models workflow first and make sure it published")
    print("models:", sorted(f.name for f in MODELS_DIR.iterdir()))


def build_lite_stockfish(arm: bool) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        work = pathlib.Path(tmp)
        git = ["git", "-C", str(work)]
        subprocess.run(git + ["init", "-q"], check=True)
        subprocess.run(git + ["fetch", "-q", "--depth", "1", LITE_REPO, LITE_COMMIT], check=True)
        subprocess.run(git + ["checkout", "-q", "FETCH_HEAD"], check=True)

        net = get(f"https://tests.stockfishchess.org/api/nn/{LITE_NET}")
        if hashlib.sha256(net).hexdigest() != LITE_NET_SHA256:
            sys.exit(f"checksum mismatch for {LITE_NET}")
        # incbin looks for the net in the compiler's working directory
        (work / LITE_NET).write_bytes(net)

        root = work / LITE_SOURCES
        engine = root / "StockfishLight" / "src"
        sources = [str(p) for p in engine.rglob("*.cpp") if "universal" not in p.parts]
        simd = ["-DUSE_NEON=8"] if arm else ["-msse4.1", "-mpopcnt", "-DUSE_SSE41", "-DUSE_SSSE3", "-DUSE_SSE2"]
        clear(SF_DIR)
        out = SF_DIR / "stockfish"
        print("building lite Stockfish, takes about a minute")
        subprocess.run(
            ["g++", "-std=c++17", "-O3", "-DNDEBUG", "-DIS_64BIT", "-DUSE_POPCNT", "-DUSE_PTHREADS", "-pthread",
             *simd, *sources, str(root / "sfio.cpp"), "-o", str(out)],
            cwd=work, check=True,
        )
    print("stockfish:", sorted(f.name for f in SF_DIR.iterdir()))


def fetch_stockfish() -> None:
    system = platform.system()
    arm = platform.machine().lower() in ("arm64", "aarch64")
    if system == "Linux":
        return build_lite_stockfish(arm)
    arch = "arm64" if arm else "x86-64"
    if system == "Windows":
        name, ext = f"stockfish-windows-{arch}-universal", "zip"
    else:
        sys.exit(f"no Stockfish package wired up for {system}")

    base = "releases/latest/download" if not SF_TAG else f"releases/download/{SF_TAG}"
    data = get(f"https://github.com/official-stockfish/Stockfish/{base}/{name}.{ext}")

    # the archive also holds docs and sources, so take the biggest file that looks like the engine
    exe = "stockfish.exe" if system == "Windows" else "stockfish"
    is_engine = lambda n: n.lower().startswith("stockfish") and (n.lower().endswith(".exe") if system == "Windows" else "." not in n)
    best, best_size = None, -1
    if ext == "zip":
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            for info in z.infolist():
                if is_engine(pathlib.PurePosixPath(info.filename).name) and info.file_size > best_size:
                    best, best_size = z.read(info), info.file_size
    else:
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as t:
            for member in t.getmembers():
                if member.isfile() and is_engine(pathlib.PurePosixPath(member.name).name) and member.size > best_size:
                    best, best_size = t.extractfile(member).read(), member.size
    if best is None:
        sys.exit(f"no Stockfish executable found in {name}.{ext}")

    clear(SF_DIR)
    (SF_DIR / exe).write_bytes(best)
    (SF_DIR / exe).chmod(0o755)
    print("stockfish:", sorted(f.name for f in SF_DIR.iterdir()))


def fetch_openings() -> None:
    try:
        import chess
        import chess.pgn
    except ImportError:
        sys.exit("opening theory needs python-chess: pip install chess==1.11.2")

    key = lambda board: " ".join(board.fen().split()[:3])
    named = {line.split("|")[2] for line in OPENINGS_JS.read_text(encoding="utf-8").split("`")[1].split("\n")}
    seen = set()
    for volume in "abcde":
        data = get(f"https://raw.githubusercontent.com/lichess-org/chess-openings/{OPENINGS_COMMIT}/{volume}.tsv")
        for row in csv.DictReader(io.StringIO(data.decode("utf-8")), delimiter="\t"):
            board = chess.Board()
            for move in chess.pgn.read_game(io.StringIO(row["pgn"])).mainline_moves():
                board.push(move)
                seen.add(key(board))
    through = "\n".join(sorted(seen - named))
    THEORY_JS.write_text(f"const OPENING_THROUGH = `{through}`;\n", encoding="utf-8", newline="\n")
    print(f"openings: {len(seen - named)} unnamed theory positions")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ort", action="store_true")
    ap.add_argument("--stockfish", action="store_true")
    ap.add_argument("--openings", action="store_true")
    ap.add_argument("--models", nargs="*")
    args = ap.parse_args()
    everything = not (args.ort or args.stockfish or args.openings or args.models is not None)

    if args.openings or everything:
        fetch_openings()
    if args.ort or everything:
        fetch_ort()
    if args.stockfish or everything:
        fetch_stockfish()
    if args.models is not None or everything:
        listed = (ROOT / "MODELS").read_text().split()
        fetch_models(args.models or os.environ.get("MODELS", "").split() or listed)
    return 0


if __name__ == "__main__":
    shutil.which("gh") or print("warning: gh not found, model download will fail")
    sys.exit(main())
