# LayerPeek Web

在瀏覽器檢視 Illustrator 畫板、圖層、群組、文字和影像。Docker 只提供靜態檔案，圖稿由瀏覽器內的 Web Worker 解析。無需 Illustrator、Mac App、登入或雲端儲存服務。

## Docker Compose

安裝並啟動 Docker 及 Docker Compose v2 或更新版本。在包含 `compose.yaml` 的資料夾執行以下指令。

```sh
docker compose up -d --build --wait
```

開啟 [http://127.0.0.1:8787](http://127.0.0.1:8787)。首次建置需要下載 Node、Nginx 映像和套件。執行時不依賴外部 CDN。容器健康檢查為 `GET /health`，服務會在 Docker 重啟後自動運行，除非你已手動停止服務。

- 查看狀態可執行 `docker compose ps`。
- 停止及移除本專案的容器可執行 `docker compose down`。
- 更改連接埠可執行 `LAYERPEEK_PORT=8899 docker compose up -d`，然後開啟 [http://127.0.0.1:8899](http://127.0.0.1:8899)。
- 預設只綁定 127.0.0.1。若需在受信任的區域網絡使用，可將 `LAYERPEEK_BIND` 設為主機的區域網絡 IP。服務不含帳戶或 TLS，請勿直接暴露於互聯網。

## 預建 Linux ARM64 映像

如已取得 `LayerPeek-Web-linux-arm64.tar.gz`，在 Apple Silicon Mac 或其他 Linux ARM64 Docker 主機可省略建置步驟。使用這個方法時不要同時佔用同一連接埠。

```sh
docker load -i LayerPeek-Web-linux-arm64.tar.gz
docker run -d --name layerpeek --restart unless-stopped --read-only --tmpfs /tmp:size=32m,noexec,nosuid,nodev --cap-drop ALL --security-opt no-new-privileges:true -p 127.0.0.1:8787:8080 layerpeek-web:local
```

若使用 Compose 目錄，也可在 `docker load` 後執行 `docker compose up -d --no-build --wait`。一般 Intel 或 AMD 電腦請用上面的 Docker Compose 建置方法。

## 開檔

1. 點「試用範例」即可用內置的八層海景插畫試用圖層切換。
2. 單一圖稿可以直接拖入，或按「開啟檔案」。支援 .ai、.ait、PDF 及部分舊式 PostScript 圖稿。
3. 若圖稿有連結圖片，按「開啟資料夾」選取包含 .ai 與 Links 子目錄的上層資料夾。亦可把圖稿和圖片一併拖入。當有多個圖稿時，從清單選擇想看的檔案。右上角會顯示已配對的連結影像數量。
4. 用下方縮圖切換畫板。點眼睛顯示或隱藏項目。按住 Option 或 Alt 點眼睛可獨立檢視。按 Esc 離開。拖曳畫布平移，滾輪縮放，雙擊回到適合視窗的大小。小螢幕可用左上角的按鈕展開圖層。
5. 選擇「文字」搜尋及複製可讀取的原生文字。已轉為輪廓的文字會視作路徑。只有 PDF 畫面或縮圖的檔案未必能列出原生圖層。

瀏覽器可能將選擇本機資料夾描述為「上傳」。網頁只會讀取選定的圖稿及配對圖片，沒有上傳 API。Nginx 只接受 GET 及 HEAD，未掛載本機檔案，也不會將圖稿寫到容器。關閉圖稿或重新整理網頁即清除這次的檔案選擇。

## 相容性

建議使用近期版本的桌面 Chrome 或 Edge。支援常見 RGB／CMYK 8-bit PSD 合成圖（未壓縮或 PackBits）、部分 TIFF、EPS 內嵌的 ASCII85 JPEG，以及瀏覽器支援的點陣圖。EPS 中的 PostScript 指令不會執行。未能配對時優先使用檔內預覽。未完整支援所有遮罩、色彩管理、透明混合或字體。色彩以螢幕預覽為準，不宜作印刷校樣。

主檔上限 512 MiB，原生資料解壓上限 384 MiB。實際可用大小視瀏覽器記憶體而定。大圖稿及大量連結圖片會分階段載入。連結圖按放置大小縮小，並限制總解碼像素。

## 開發

建置及測試需要 Node.js 24。使用 Docker Compose 時已自動完成以下步驟。

```sh
cd Browser
npm ci --omit=optional --ignore-scripts
node build.mjs
node test.mjs
```

由 HTTP 伺服器提供 `Browser/dist`，不要直接以 file:// 開啟。Web 與 Mac 共用 `Web/parse.js` 和 `Web/ui.js`。網頁版使用 pdf-lib、PDF.js、fzstd、fflate，以及隨 PDF.js 發佈的 qcms、字體、字元映射與色彩設定檔。建置輸出在 `lib/` 內保留第三方授權。
