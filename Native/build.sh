#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export MACOSX_DEPLOYMENT_TARGET=13.0
export CLANG_MODULE_CACHE_PATH="$PWD/work/mac/modules"
MODE="${1:-release}"
APP="outputs/Illustrator File Viewer 2.app"
sources=(Native/UI/*.swift)
flags=(-DRUST_CORE)
case "$MODE" in
  --test) APP="work/v2/Benchmark.app"; sources=(Native/Benchmark.swift);;
  --smoke) APP="work/v2/UI.app"; flags+=(-DUI_SMOKE);;
  release) ;;
  *) echo "Usage: $0 [--test|--smoke]" >&2; exit 2;;
esac
mkdir -p "$CLANG_MODULE_CACHE_PATH" "work/v2/demo/dist" "$APP/Contents/"{MacOS,Resources}
res="$APP/Contents/Resources"
cargo build --release --locked --manifest-path Engine/Cargo.toml
cp Mac/Sources/Info.plist "$APP/Contents/"
plutil -replace CFBundleVersion -string 6 "$APP/Contents/Info.plist"
plutil -replace CFBundleShortVersionString -string 2.0.0 "$APP/Contents/Info.plist"
plutil -replace CFBundleIdentifier -string local.illustratorfileviewer.native "$APP/Contents/Info.plist"
if [[ ! -f work/mac/print.rgb || Mac/Tools/Palette.swift -nt work/mac/print.rgb || Mac/vendor/print.icc -nt work/mac/print.rgb ]]; then
  swiftc -O -module-cache-path "$CLANG_MODULE_CACHE_PATH" Mac/Tools/Palette.swift -o work/mac/Palette
  work/mac/Palette
fi
if [[ ! -f work/mac/Viewer.icns || Mac/Tools/Icon.swift -nt work/mac/Viewer.icns ]]; then
  swiftc -module-cache-path "$CLANG_MODULE_CACHE_PATH" Mac/Tools/Icon.swift -o work/mac/Icon
  work/mac/Icon
fi
cp work/mac/print.rgb work/mac/Viewer.icns Mac/vendor/{LICENSE-ICC.txt,print.icc} "$res/"
cp Engine/NOTICES.txt "$res/"
(cd work/v2/demo && node ../../../Browser/demo.mjs)
cp work/v2/demo/dist/sample.ai "$res/Seaside.ai"
cp work/v2/demo/dist/scene.svg "$res/"
swiftc "${flags[@]}" -swift-version 5 -O -parse-as-library -module-cache-path "$CLANG_MODULE_CACHE_PATH" \
    -import-objc-header Native/Engine.h Mac/Sources/{Document,EmbeddedEPS}.swift Native/Engine.swift \
    "${sources[@]}" Engine/target/release/libifv_engine.a -Xlinker -dead_strip \
    -o "$APP/Contents/MacOS/IllustratorFileViewer"
codesign --force -s - "$APP"
codesign --verify --deep --strict "$APP"
echo "$APP"
