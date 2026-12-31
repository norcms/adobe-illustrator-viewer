# Illustrator File Viewer

在瀏覽器檢視 Illustrator 畫板、圖層、群組、文字和影像。Docker 只提供靜態檔案，圖稿由瀏覽器內的 Web Worker 解析。無需安裝 Illustrator 或登入雲端服務。

## Docker Compose

安裝並啟動 Docker 及 Docker Compose v2 或更新版本。在包含 `compose.yaml` 的資料夾執行以下指令。

```sh
docker compose up -d --build --wait
```

開啟 [http://127.0.0.1:8787](http://127.0.0.1:8787)。首次建置需要下載 Node、Nginx 映像和套件。執行時不依賴外部 CDN。容器健康檢查為 `GET /health`，服務會在 Docker 重啟後自動運行，除非你已手動停止服務。

- 查看狀態可執行 `docker compose ps`。
- 停止及移除本專案的容器可執行 `docker compose down`。
- 更改連接埠可執行 `VIEWER_PORT=8899 docker compose up -d`，然後開啟 [http://127.0.0.1:8899](http://127.0.0.1:8899)。
- 預設只綁定 127.0.0.1。若需在受信任的區域網絡使用，可將 `VIEWER_BIND` 設為主機的區域網絡 IP。服務不含帳戶或 TLS，請勿直接暴露於互聯網。

## 預建 Linux ARM64 映像

如已取得 `illustrator-file-viewer-linux-arm64.tar.gz`，在 Apple Silicon Mac 或其他 Linux ARM64 Docker 主機可省略建置步驟。使用這個方法時不要同時佔用同一連接埠。

```sh
docker load -i illustrator-file-viewer-linux-arm64.tar.gz
docker run -d --name illustrator-file-viewer --restart unless-stopped --read-only --tmpfs /tmp:size=32m,noexec,nosuid,nodev --cap-drop ALL --security-opt no-new-privileges:true -p 127.0.0.1:8787:8080 illustrator-file-viewer:local
```

若使用 Compose 目錄，也可在 `docker load` 後執行 `docker compose up -d --no-build --wait`。一般 Intel 或 AMD 電腦請用上面的 Docker Compose 建置方法。

## 靜態網站

可從專案根目錄執行下列建置指令，並將 `Browser/dist` 設為發佈目錄。使用 Cloudflare Pages 時也可把根目錄設為 `Browser`，建置指令設為 `npm ci --omit=optional --ignore-scripts && npm run build`，輸出目錄設為 `dist`，Node.js 版本選 24。無需部署後端或掛載素材資料夾。

```sh
npm ci --prefix Browser --omit=optional --ignore-scripts
npm run build --prefix Browser
```

請以 HTTP 或 HTTPS 提供檔案，直接從 file:// 開啟會限制 Web Worker 和模組載入。建置輸出包含本機解碼器、範例及第三方授權。使用其他主機時，請確保 .mjs 和 .wasm 檔案的 MIME 類型分別為 text/javascript 和 application/wasm。

## 相容性

建議使用近期版本的桌面 Chrome 或 Edge。支援常見 RGB／CMYK 8-bit PSD 合成圖（未壓縮或 PackBits）、部分 TIFF、EPS 內嵌的 ASCII85 JPEG，以及瀏覽器支援的點陣圖。EPS 中的 PostScript 指令不會執行。未能配對時優先使用檔內預覽。未完整支援所有遮罩、色彩管理、透明混合或字體。色彩以螢幕預覽為準，不宜作印刷校樣。

主檔上限 512 MiB，原生資料解壓上限 384 MiB。實際可用大小視瀏覽器記憶體而定。大圖稿及大量連結圖片會分階段載入。連結圖按放置大小縮小，並限制總解碼像素。

## 開發及測試

所有網頁程式碼都在 `Browser/`。入口頁為 `index.html`，`ui.js` 處理預覽及圖層操作，`browser.js` 管理本機檔案和載入狀態。`read-worker.js`、`parse.js`、`image-worker.js` 和 `print-color.js` 負責解碼及色彩轉換。

建置後從專案根目錄執行測試。

```sh
npm test --prefix Browser
node tests/test.cjs
node tests/gradients.cjs
node tests/outlines.cjs
node tests/overprint.cjs
```

Docker 建置時會自動執行瀏覽器 Worker 測試。網頁使用 pdf-lib、PDF.js、fzstd、fflate，以及隨 PDF.js 發佈的 qcms、字體、字元映射與色彩設定檔。建置輸出在 `lib/` 內保留第三方授權。
