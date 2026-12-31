# Illustrator File Viewer 2.0

在 Mac 或瀏覽器離線解析 Illustrator 原生圖稿，逐頁查看畫板、展開圖層、搜尋文字、顯示或隱藏物件。程式只讀取本機檔案，不會上傳圖稿、連結圖片或字體。無需安裝或啟動 Adobe Illustrator。

本分支提供 2.0 的原生 Mac App 和網頁版。1.2.2 的對照版本保留在 Git 提交 `6eab07e`。兩個版本可並行使用。

## Mac App

在配備 Xcode 或 Command Line Tools、Node.js 24 和 Rust 的 Apple Silicon Mac，從儲存庫根目錄執行以下指令。

```sh
./Mac/build.sh
open "outputs/Illustrator File Viewer 2.app"
```

原生版使用 Swift、AppKit 和 Rust，支援 Metal 加速顯示。開檔會先顯示內嵌預覽，再在背景配對同一資料夾內的 Links 圖片和隨附字體。詳見 [Mac 建置與操作](Mac/README.md)。

## 網頁版

安裝 Docker Compose v2 後，從專案根目錄啟動服務。

```sh
docker compose up -d --build --wait
```

開啟 [http://127.0.0.1:8788](http://127.0.0.1:8788)。2.0 使用獨立的 Compose 專案名稱及連接埠，既有的 1.2.2 可繼續在 8787 運行。首次使用可點「試用範例」查看八層海景插畫。

Docker 只提供靜態檔案。瀏覽器在 Web Worker 內執行 Rust WebAssembly，支援 WebGPU 或 Canvas 2D 顯示。伺服器沒有上傳 API。選擇資料夾時，瀏覽器可能使用「上傳」字眼。檔案只供本機頁面讀取。詳細步驟見 [Docker、Cloudflare Pages 與相容模式](Browser/README.md)。

## 檢視圖稿

- **檔案**　拖入 .ai、.ait、PDF 或相容的 EPS。如果圖稿依賴外部素材，請選擇包含主檔、Links 和 Fonts 的資料夾。
- **圖層**　點擊圖稿定位物件。點按眼睛切換顯示，按住 Option 或 Alt 再點眼睛可獨立檢視。按 Esc 退出。
- **畫板**　點選縮圖切換畫板，拖動畫面平移，滾輪縮放，雙擊回到適合視窗的大小。
- **文字**　可搜尋和複製仍有文字記錄的內容。已轉輪廓的文字會顯示為向量路徑。

## 共用引擎

[Engine](Engine/) 以 Rust 解壓 Zstandard 和 zlib 資料，讀取圖層、畫板、向量指令、點陣圖、文字和外觀。兩個平台共用路徑繪製、剪裁、文字輪廓、顏色轉換、混合模式和點選判斷。Mac 經 C ABI 連接靜態函式庫，網頁版載入同一份原始碼產生的 WASM 模組。

目前由 CPU 使用 tiny-skia 分區繪製可見範圍。Mac 可並行處理分區。Metal 和 WebGPU 快取及合成畫面，讓平移、縮放即時回應。PDF 封裝與備用頁面由各平台的 PDF 工具處理。兩邊的色彩設定檔轉換、字體替代和圖片解碼可能有差異。

## 建置和測試

使用近期穩定版 Rust、rustup 和 Node.js 24。以下測試採用合成資料，不需要任何私人圖稿。

```sh
cargo test --locked --manifest-path Engine/Cargo.toml
rustup target add wasm32-unknown-unknown
npm ci --prefix Browser --omit=optional --ignore-scripts
npm run wasm --prefix Browser
npm run build --prefix Browser
npm test --prefix Browser
node tests/test.cjs
node tests/gradients.cjs
node tests/outlines.cjs
node tests/overprint.cjs
node tests/bench-parse.cjs tests/multilayer.ai
```

效能測試會先核對兩個解析器的物件數量、路徑命令、文字及圖片等統計。計時只包含已解壓資料的解析，另列首次和後續五次的中位數。請勿直接將倍數當作完整開檔或繪製速度。Rust 套件授權見 [第三方聲明](Engine/NOTICES.txt)。

原生圖層取決於檔案格式和儲存設定。部分文件只能讀取 PDF 頁面或內嵌縮圖。漸層、透明度、特別色、字形及複雜外觀仍可能與原稿不同。預覽不能取代印刷校樣。本專案為獨立開發的檢視器，與 Adobe 無隸屬關係。
