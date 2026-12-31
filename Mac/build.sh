#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Build the native Swift + Rust app by default. The original WebKit harness
# remains available for local comparisons on this branch.
if [[ "${1:-}" != "--legacy" ]]; then exec ./Native/build.sh "$@"; fi
shift
export MACOSX_DEPLOYMENT_TARGET=13.0
export CLANG_MODULE_CACHE_PATH="$PWD/work/mac/modules"
APP="outputs/Illustrator File Viewer.app"
MODE=release
flags=()
if [[ "${1:-}" == "--test" ]]; then
  APP="work/mac/ViewerTest.app"
  MODE=test
  flags=(-DSMOKE)
fi
mkdir -p "$APP/Contents/"{MacOS,Resources,Frameworks} "$CLANG_MODULE_CACHE_PATH"
cp Mac/Sources/Info.plist "$APP/Contents/"
cp Mac/vendor/libzstd.1.dylib "$APP/Contents/Frameworks/"
cp Mac/vendor/LICENSE-zstd.txt Mac/vendor/LICENSE-ICC.txt Mac/vendor/print.icc "$APP/Contents/Resources/"
if [[ ! -f work/mac/print.rgb || Mac/Tools/Palette.swift -nt work/mac/print.rgb || Mac/vendor/print.icc -nt work/mac/print.rgb ]]; then
  swiftc -O -module-cache-path "$CLANG_MODULE_CACHE_PATH" Mac/Tools/Palette.swift -o work/mac/Palette
  work/mac/Palette
fi
cp work/mac/print.rgb "$APP/Contents/Resources/"
node Mac/Tools/prepare.mjs "$APP/Contents/Resources" "$MODE"
clang -O2 -c Mac/Sources/Decoder.c -o work/mac/Decoder.o
swiftc ${flags[@]+"${flags[@]}"} -swift-version 5 -O -module-cache-path "$CLANG_MODULE_CACHE_PATH" Mac/Sources/*.swift work/mac/Decoder.o Mac/vendor/libzstd.1.dylib -lz -Xlinker -rpath -Xlinker @executable_path/../Frameworks -o "$APP/Contents/MacOS/IllustratorFileViewer"
if [[ ! -f work/mac/Viewer.icns || Mac/Tools/Icon.swift -nt work/mac/Viewer.icns ]]; then
  swiftc -module-cache-path "$CLANG_MODULE_CACHE_PATH" Mac/Tools/Icon.swift -o work/mac/Icon
  work/mac/Icon
fi
cp work/mac/Viewer.icns "$APP/Contents/Resources/"
codesign --force -s - "$APP/Contents/Frameworks/libzstd.1.dylib"
codesign --force -s - "$APP"
codesign --verify --deep --strict "$APP"
