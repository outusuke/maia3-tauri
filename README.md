# maia chess

Chess app (Tauri v2 + Rust) for playing [Maia-3](https://github.com/CSSLab/maia3) at a chosen Elo. Desktop + Android, fully self-contained.

![screenshot](.github/Screenshot.png)

## usage

- **play** vs Maia-3: side, Elo 600–2600 (changeable mid-game), temperature/top-p, custom FEN
- **analyze** a PGN: Stockfish grades every move; "Engine" toggle for live eval
- **practice**: mistakes become puzzles

## install

From the [latest release](https://github.com/outusuke/maia3-tauri/releases/latest). Models, Stockfish and ONNX Runtime are included.

- [Windows installer](https://github.com/outusuke/maia3-tauri/releases/latest/download/maia3-tauri-setup.exe)
- [Linux AppImage](https://github.com/outusuke/maia3-tauri/releases/latest/download/maia3-tauri.AppImage)
- [Linux Flatpak](https://github.com/outusuke/maia3-tauri/releases/latest/download/maia3-tauri.flatpak)
- [Android APK](https://github.com/outusuke/maia3-tauri/releases/latest/download/maia-chess-arm64.apk) (Android 7+, arm64 only)


**AppImage** (glibc 2.39 or newer):

```sh
chmod +x maia3-tauri.AppImage
./maia3-tauri.AppImage   # without FUSE, add --appimage-extract-and-run
```

**Flatpak** (the GNOME runtime comes from Flathub):

```sh
flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak install --user maia3-tauri.flatpak   # add --reinstall to update
flatpak run dev.maiachess.MaiaChess
```

**Android:** open the APK and allow installs from that source. If an update is refused, uninstall the old version first.

## develop

Needs Rust stable, `cargo install tauri-cli`, Python 3 and a logged-in `gh`. On Windows, also VS Build Tools (C++ workload).

```sh
python3 scripts/fetch_assets.py
cargo tauri dev
```

Test:

```sh
python3 scripts/set_version.py --check
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo test --locked --manifest-path src-tauri/maia-core/Cargo.toml
```

Builds, releases, Android and code layout: [docs/development.md](docs/development.md).

## license

[GPL-3.0](LICENSE).

Move classification adapted from [WintrChess](https://github.com/WintrCat/wintrchess); human insights from [maia-platform-frontend](https://github.com/CSSLab/maia-platform-frontend) (both GPL-3.0). Models by [CSSLab](https://github.com/CSSLab/maia3).
