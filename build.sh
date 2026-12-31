#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export MACOSX_DEPLOYMENT_TARGET=13.0
export CLANG_MODULE_CACHE_PATH="$PWD/work/clang"
APP="outputs/LayerPeek.app"
mkdir -p "$APP/Contents/"{MacOS,Resources,Frameworks} work/clang
cp Sources/Info.plist "$APP/Contents/"
cp vendor/libzstd.1.dylib "$APP/Contents/Frameworks/"
cp vendor/LICENSE-zstd.txt Web/* "$APP/Contents/Resources/"
clang -O2 -c Sources/Decoder.c -o work/Decoder.o
swiftc ${FLAGS:-} -swift-version 5 -O -module-cache-path "$CLANG_MODULE_CACHE_PATH" Sources/*.swift work/Decoder.o vendor/libzstd.1.dylib -lz -Xlinker -rpath -Xlinker @executable_path/../Frameworks -o "$APP/Contents/MacOS/LayerPeek"
if [[ ! -f work/LayerPeek.icns || Tools/Icon.swift -nt work/LayerPeek.icns ]]; then
  swiftc -module-cache-path "$CLANG_MODULE_CACHE_PATH" Tools/Icon.swift -o work/Icon
  work/Icon
fi
cp work/LayerPeek.icns "$APP/Contents/Resources/"
codesign --force -s - "$APP/Contents/Frameworks/libzstd.1.dylib"
codesign --force -s - "$APP"
codesign --verify --deep --strict "$APP"
