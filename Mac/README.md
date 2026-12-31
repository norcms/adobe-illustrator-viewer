# Illustrator File Viewer 2.0 for macOS

適用於 Apple Silicon、macOS 13 或更新版本。Swift 和 AppKit 負責視窗、圖層樹及檔案操作，Rust 靜態函式庫負責解析與繪製原生圖稿。App 執行時不需要 WebKit、Rust 工具鏈、Node.js、Docker 或 Adobe Illustrator。

## 開啟與操作

- 將檔案或資料夾拖進視窗，或按 ⌘O 開檔、⇧⌘O 選資料夾。⌘R 重新載入，⌘I 查看檔案、字體、配對數量及實際顯示裝置。
- App 在圖稿旁尋找 Links、Fonts 和 Document fonts。已配對的連結圖會在背景取代預覽。隨附字體只用於這份圖稿。缺字時使用 Core Text 後備字體，不會安裝到系統。
- 點按眼睛切換可見狀態，按住 Option 點眼睛可獨立檢視。Esc 結束獨立檢視。取消「目前畫板的物件」可查看畫板外項目。
- ⌘F 搜尋、⌘0 符合視窗、⌘1 原尺寸，⌘[ 和 ⌘] 切換畫板。可使用「顯示」選單切換 Metal 或 Core Graphics 顯示。
- 有可用的對應 PDF 頁面時，可使用右下角的預覽按鈕切換。原生圖層可見性只影響重組預覽。

## 從原始碼建置

需 Xcode 或 Command Line Tools、穩定版 Rust 和 Node.js 24。請在儲存庫根目錄執行下列指令。

```sh
./Mac/build.sh
open "outputs/Illustrator File Viewer 2.app"
```

`Native/build.sh` 編譯 [共用 Rust 引擎](../Engine/)，再經 [C 介面](../Native/Engine.h) 與 [Swift 檔案控制器](../Native/Engine.swift) 連接。原生版使用獨立 Bundle ID，保留 1.2.2。建置產物以 ad hoc 方式簽署，未經 Apple 公證。腳本不會改變 Finder 預設應用程式。

## 本機驗證

```sh
./Mac/build.sh --test
work/v2/Benchmark.app/Contents/MacOS/IllustratorFileViewer tests/multilayer.ai work/v2/check
./Mac/build.sh --smoke
IFV_UI_CAPTURE="$PWD/work/v2/demo.png" IFV_UI_EXERCISE=1 work/v2/UI.app/Contents/MacOS/IllustratorFileViewer "$PWD/tests/multilayer.ai"
```

命令列測試會量度開檔及配對所需時間，按每點一像素繪製各畫板，並輸出 PNG 及 info.json。開檔時間不包括畫板繪製，繪圖時間不包括 PNG 編碼及寫入硬碟。測試視窗可另加 `IFV_UI_PROGRESS=1` 量度首張預覽和完成連結後的畫面。測試輸出可包含原稿，請保留在本機。若需測試舊的 WebKit 架構，可執行 `./Mac/build.sh --legacy --test`。完整 1.2.2 原始碼另見提交 `6eab07e`。

## 渲染與限制

主檔案上限 1 GiB，原生資料上限 384 MiB。只會在圖稿旁的 Links 資料夾中按名稱配對圖片，按放置大小縮圖。可解讀部分 EPS 內嵌圖片。程式不執行 PostScript。

Rust 處理向量路徑、字形、漸層中點及描邊、剪裁、透明群組和部分 CMYK 疊印。透明群組有可確認的單色背景時可先混合墨色再轉換至螢幕。其餘情況使用螢幕色彩近似。細小輪廓會先以較高解像度繪製，並保留原有圖層記錄。CPU 繪製分區並建立縮圖快取，Metal 在拖動和縮放時重用紋理。複雜透明效果、字形、顏色和分色仍可能與 Illustrator 有別。

ColorSync 在建置時取樣 CGATS 001 色彩設定檔，來源為 pdfjs-dist 的 CGATS001Compat-v2-micro.icc。授權見 [ICC 授權](vendor/LICENSE-ICC.txt) 及 [Rust 相依套件聲明](../Engine/NOTICES.txt)。應用程式沒有包含或載入 Adobe Illustrator 的任何模組。
