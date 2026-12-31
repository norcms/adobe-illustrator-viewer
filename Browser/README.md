# Illustrator File Viewer

在瀏覽器檢視 Illustrator 畫板、圖層、群組、文字和影像。Docker 只提供靜態檔案，無需安裝 Illustrator 或登入雲端服務。2.0 的 Web Worker 會在本機執行與 Mac App 共用的 Rust 引擎。開啟檔案和資料夾都不會上傳圖稿。

## 檢視引擎

- **Rust · WebGPU**　Rust 透過 WebAssembly 解壓及解析 AI 原生資料、判斷點選位置，並在 CPU 繪製可見範圍。WebGPU 負責顯示畫面和縮放平移時重用上一張紋理。停止操作後，Worker 會送回最新位置的清晰畫面。
- **Rust · Canvas**　無法取得 WebGPU 裝置時，改用 Canvas 2D 顯示同一份 Rust 繪製結果。WebGPU 通常需要 HTTPS 或 localhost。
- **JS · Canvas**　無法啟用 Rust 引擎時自動嘗試 JavaScript 相容模式。點右下角的引擎名稱可以切換引擎重新開檔，暫時隱藏的圖層和縮放位置會重設。
- **PDF 預覽**　有相符 PDF 頁面時可直接用 PDF.js 顯示。要查看 Rust 重組的圖稿或自行控制圖層，點右下角「PDF 預覽 ⇄」。

按「開啟資料夾」並選擇圖稿所在目錄，可一併配對 `Links/` 的同名圖片。Rust 模式也會從 `Fonts/` 和 `Document fonts/` 尋找名稱相符的 OTF、TTF 字體，僅供當前圖稿使用，不會安裝到系統。字形資料不齊全時會使用瀏覽器文字繪製結果，字體缺失時會用替代字體。

## Docker Compose

安裝並啟動 Docker 及 Docker Compose v2 或更新版本。在包含 `compose.yaml` 的資料夾執行以下指令。

```sh
docker compose up -d --build --wait
```

開啟 [http://127.0.0.1:8788](http://127.0.0.1:8788)。首次建置需要下載 Rust、Node 和 Nginx 映像、WebAssembly 編譯目標及套件。執行時不依賴外部 CDN。容器健康檢查為 `GET /health`，服務會在 Docker 重啟後自動運行，除非你已手動停止服務。

- 查看狀態可執行 `docker compose ps`。
- 停止及移除本專案的容器可執行 `docker compose down`。
- 更改連接埠可執行 `VIEWER_PORT=8899 docker compose up -d`，然後開啟 [http://127.0.0.1:8899](http://127.0.0.1:8899)。
- 預設只綁定 127.0.0.1。若需在受信任的區域網絡使用，可將 `VIEWER_BIND` 設為主機的區域網絡 IP。服務不含帳戶或 TLS，請勿直接暴露於互聯網。

## 預建 Linux ARM64 映像

如已取得 `illustrator-file-viewer-2.0.0-linux-arm64.tar.gz`，在 Apple Silicon Mac 或其他 Linux ARM64 Docker 主機可省略建置步驟。使用這個方法時不要同時佔用同一連接埠。

```sh
docker load -i illustrator-file-viewer-2.0.0-linux-arm64.tar.gz
docker run -d --name illustrator-file-viewer-v2 --restart unless-stopped --read-only --tmpfs /tmp:size=32m,noexec,nosuid,nodev --cap-drop ALL --security-opt no-new-privileges:true -p 127.0.0.1:8788:8080 illustrator-file-viewer:2.0.0
```

若使用 Compose 目錄，也可在 `docker load` 後執行 `docker compose up -d --no-build --wait`。一般 Intel 或 AMD 電腦請用上面的 Docker Compose 建置方法。

## 靜態網站

請在安裝 rustup、穩定版 Rust 及 Node.js 24 的環境，從專案根目錄執行下列建置指令。

```sh
rustup target add wasm32-unknown-unknown
npm ci --prefix Browser --omit=optional --ignore-scripts
npm run wasm --prefix Browser
npm run build --prefix Browser
npm test --prefix Browser
```

使用 Cloudflare Pages 時，將 `Browser/dist` 內的靜態檔案發佈即可，無需部署後端或掛載素材資料夾。若透過 Git 連接自動建置，請保留專案根目錄以便讀取 `Engine/`，將上列指令以 `&&` 串連，輸出選擇 `Browser/dist`。若建置環境沒有 Rust，可在本機或 CI 預先建置整個 `dist`。已有相符版本的引擎檔時，可設定 `IFV_WASM` 為該檔案的絕對路徑，省略 Rust 編譯步驟。

請以 HTTP 或 HTTPS 提供檔案，直接從 file:// 開啟會限制 Web Worker 和模組載入。建置輸出包含本機解碼器、範例及第三方授權。使用其他主機時，請確保 .mjs 和 .wasm 檔案的 MIME 類型分別為 text/javascript 和 application/wasm。

## 相容性

建議使用近期版本的桌面 Chrome 或 Edge。支援常見 RGB／CMYK 8-bit PSD 合成圖（未壓縮或 PackBits）、部分 TIFF、EPS 內嵌的 ASCII85 JPEG，以及瀏覽器支援的點陣圖。EPS 中的 PostScript 指令不會執行。未能配對時優先使用檔內預覽。未完整支援所有遮罩、色彩管理、透明混合或字體。色彩以螢幕預覽為準，不宜作印刷校樣。

主檔上限 512 MiB，原生資料解壓上限 384 MiB。實際可用大小視瀏覽器記憶體而定。大圖稿及大量連結圖片會分階段載入。連結圖按放置大小縮小，並限制總解碼像素。Rust 模式每次只繪製可見範圍，單次畫面最長邊最多 4096 px，目標約 800 萬像素以內。大量圖片、文字或大尺寸螢幕仍可能需要較多時間和記憶體。

## 開發及測試

入口頁為 `index.html`，`ui.js` 處理預覽及圖層操作，`browser.js` 管理本機檔案和載入狀態。`read-worker.js` 讀取 PDF 封裝，`engine-worker.js` 串接 `Engine/` 的 WebAssembly 模組，`viewport.js` 管理顯示裝置及畫面排程。`image-worker.js` 和 `print-color.js` 負責連結影像和印刷色彩轉換。`parse.js` 保留相容模式。測試時可用 `?noGPU` 強制使用 Canvas 顯示，或用 `?engine=js` 指定原有的相容引擎。

建置後從專案根目錄執行測試。

```sh
npm test --prefix Browser
node tests/test.cjs
node tests/gradients.cjs
node tests/outlines.cjs
node tests/overprint.cjs
```

Docker 建置時會自動執行瀏覽器 Worker 測試。網頁使用 pdf-lib、PDF.js、fzstd、fflate，以及隨 PDF.js 發佈的 qcms、字體、字元映射與色彩設定檔。建置輸出在 `lib/` 內保留第三方授權。
