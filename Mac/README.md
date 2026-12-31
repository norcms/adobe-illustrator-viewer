# Illustrator File Viewer for macOS

Apple Silicon Mac 應用程式，適用於 macOS 13 或更新版本。安裝後可離線使用，無需 Docker、瀏覽器伺服器、Node.js 或 Adobe Illustrator。App 為唯讀檢視器，採用 Swift、AppKit、PDFKit、ImageIO、Core Text 和內置 WebKit。

## 使用

- 拖入圖稿或資料夾。按 ⌘O 開檔，按 ⇧⌘O 選擇資料夾。可在「檔案」選單重開最近文件、清除記錄、在 Finder 顯示原檔或按 ⌘R 重新讀取。
- 打開圖稿時會尋找同一層目錄下的 Links 和 Fonts。只在 App 內載入名稱符合的 OTF 或 TTF 字體，不會安裝到系統。字體缺失時會使用替代字體。
- 用眼睛圖示切換可見狀態，按住 Option 點眼睛可獨立檢視。按 Esc 退出。要查看畫板外的項目，取消「目前畫板的物件」。參考線與無填色、無描邊的開放路徑預設隱藏，可以開啟查看示意線。
- ⌘F 搜尋、⌘0 符合視窗、⌘1 原尺寸、⌘[ 和 ⌘] 切換畫板。右下角的資訊面板列出畫板、字體、連結影像及原生資料。
- 有可用的 PDF 頁面時可用 PDFKit 顯示。若對應原生畫板的頁數和尺寸相符，可切換預覽模式。切換圖層會使用原生資料重組。

## 本機建置

請在配備 Xcode 或 Command Line Tools、Node.js 24 的 Apple Silicon Mac 上，從儲存庫根目錄執行下列指令。Mac 建置不需要下載 npm 套件。

```sh
./Mac/build.sh
open "outputs/Illustrator File Viewer.app"
```

腳本只讀取共用的 Browser 原始檔，將需要的本機資源、獨立檔案控制器與解壓函式庫封裝到 App。建置產物以 ad hoc 方式簽署，未經 Apple 公證。不會改變 Finder 的預設應用程式。

測試版可以將獨立渲染的結果存入 work/mac/tests。測試輸出可能包含圖稿內容，請留在本機。

```sh
node tests/test.cjs
./Mac/build.sh --test
IFV_TEST=sample ./work/mac/ViewerTest.app/Contents/MacOS/IllustratorFileViewer "$PWD/tests/multilayer.ai"
```

## 支援範圍

主檔案上限 1 GiB，解壓後的私有資料上限 384 MiB。支援部分以 PDF 封裝的 AI 私有資料、舊式 AI、PDF 及部分連結 EPS 的內嵌圖片。未執行圖稿中的 PostScript。連結圖片只會在圖稿相鄰的 Links 資料夾中按名稱配對，並按預覽尺寸縮小。檔案中的展開外觀、陰影與實際可編輯物件並非一一對應。畫面適合檢視，不能替代印刷校樣。

色彩預覽在建置時用 ColorSync 將通用 CGATS 001 CMYK 設定檔取樣為查表資料。設定檔來自 pdfjs-dist 的 CGATS001Compat-v2-micro.icc，授權見 vendor/LICENSE-ICC.txt。Zstandard 1.5.7 授權見 vendor/LICENSE-zstd.txt。應用程式不包含或載入 Adobe Illustrator 的任何程式模組。

## 顏色及混合模式

Viewer 會按圖稿的透明度指令混合底色與漸層，並將帶有透明度、隔離或挖空設定的群組先繪到獨立畫布。柔光預覽會檢查系統畫布的混色曲線，必要時對小範圍向量填色採用標準柔光運算。在支援的 CMYK PSD 或 TIFF 底圖上，檢視器會保留 C、M、Y 版，再更新疊印的 K 版。無法取得原始墨色或圖層結構過於複雜時，會用螢幕混色近似。複雜的混合效果和印刷分色仍可能與原稿有差異。


## 細節預覽

1.2.2 支援漸層描邊和不對稱漸層中點。細小的輪廓群組會先在較高解像度繪製，再按像素覆蓋率縮小，避免同一條不透明邊緣重複加深。原有向量和圖層仍可逐項隱藏或選取。這是顯示補償，不會改寫字體或原稿路徑。
