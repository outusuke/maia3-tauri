# development

## assets

`scripts/fetch_assets.py` fills `src-tauri/resources/{models,ort,stockfish}/` (all gitignored). It also writes `src/opening-theory.js` from a pinned lichess-org/chess-openings commit, which needs `pip install chess==1.11.2`.

```sh
python3 scripts/fetch_assets.py --models maia3-5m maia3-23m   # pick other models
```

`ORT_DYLIB_PATH` overrides the bundled ONNX Runtime and `STOCKFISH_PATH` the bundled Stockfish. `STOCKFISH_TAG` pins the Windows release (default: latest).

Desktop runs Stockfish as a child process over UCI: a lite build (needs `g++`) on Linux, the official binary on Windows. Android loads it in-process.

## build

CI does the compiling: run **Models** once, then **Windows**, **AppImage**, **Flatpak** or **Android**. Each takes a `models` input (default: the `MODELS` file). Flatpak needs `flatpak-builder` locally.

```sh
python3 scripts/fetch_assets.py
cargo tauri build --bundles nsis   # windows installer
cargo tauri build                  # local appimage/deb
```

## release

Run **Models** once, bump `VERSION`, then publish a GitHub release tagged with that version. The four build workflows attach their files to it.

## android

Stockfish, ONNX Runtime and the models are packed into the APK. Nothing is downloaded or extracted at runtime. Stockfish 19 (small embedded NNUE, from [dart-multistockfish](https://github.com/lichess-org/dart-multistockfish)) and ONNX Runtime load from `lib/`. Models are read from `assets/models/`.

CI signing secrets (optional): `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`. Without them CI uses a throwaway key, which can't update across keys.

Local build (Android Studio, `NDK_HOME` set, `rustup target add aarch64-linux-android`):

```sh
cargo tauri android init
# git clone https://github.com/lichess-org/dart-multistockfish, then build its light flavor with the NDK:
#   cmake -S dart-multistockfish/pkgs/multistockfish_light/android -B sf-build \
#     -DCMAKE_TOOLCHAIN_FILE=$NDK_HOME/build/cmake/android.toolchain.cmake \
#     -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-24 -DCMAKE_BUILD_TYPE=Release
#   cmake --build sf-build --parallel
# take jni/arm64-v8a/libonnxruntime.so from the onnxruntime-android AAR
python3 scripts/patch_android.py sf-build/libmultistockfish_light.so arm64-v8a \
  --ort path/to/libonnxruntime.so --model path/to/maia3-5m.onnx
cargo tauri android build --apk --target aarch64   # or: cargo tauri android dev
```

`patch_android.py` keeps `.onnx` assets uncompressed and installs the launcher icon from `src-tauri/icons/android/`. Regenerate it with `python3 scripts/gen_android_icons.py` (needs Pillow).

## layout

- `src/`: plain HTML/CSS/JS, no build step
- `src-tauri/src/`: `game.rs`, `engine.rs` (UCI), `analysis.rs`, `pgn.rs`, `bundled.rs` (models, ONNX Runtime, Stockfish), `process_stockfish.rs`
- `src-tauri/maia-core/`: Rust port of the Maia UCI engine (ONNX via `ort`). Standalone: `cargo run --release -p maia-core --bin maia-uci -- --onnx maia3-5m.onnx`
