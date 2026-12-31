# Illustrator File Viewer

在 Mac App 或瀏覽器開啟 Illustrator 圖稿，逐頁查看畫板、展開圖層和群組，或搜尋及複製可讀取的文字。圖稿在本機解析，無需安裝 Illustrator 或上傳設計檔。

## Mac App

Apple Silicon Mac 可以使用[獨立 App](Mac/README.md)。支援從 Finder 開啟圖稿、自動配對 Links 圖片及隨附字體、最近文件和離線檢視。從儲存庫根目錄執行 `./Mac/build.sh` 可建置 `outputs/Illustrator File Viewer.app`。

## 網頁版

需要 Docker 和 Docker Compose v2 或更新版本。在專案根目錄執行以下指令。

```sh
docker compose up -d --build --wait
```

開啟 [http://127.0.0.1:8787](http://127.0.0.1:8787)。點「試用範例」可用八層海景插畫試用圖層功能。

- **單一檔案**　直接拖入圖稿，或按「開啟檔案」。支援 .ai、.ait、PDF 及部分 EPS。
- **連結圖片**　按「開啟資料夾」選取包含 .ai 與 Links 子目錄的資料夾。也可把圖稿和圖片一併拖入。選取多份圖稿時，從清單選擇要看的檔案。
- **圖層檢視**　點選畫面中的物件以定位圖層。按眼睛顯示或隱藏項目。按住 Option 或 Alt 再點眼睛，可獨立檢視該項目。按 Esc 離開。
- **畫板及縮放**　點縮圖或按左右方向鍵切換畫板。拖動畫面平移、用滾輪縮放、雙擊回到適合視窗的大小。
- **文字**　用搜尋欄搜尋整份圖稿。轉為輪廓的文字會顯示為路徑，無法直接搜尋。

瀏覽器可能將選取資料夾描述為「上傳」。程式只讀取選定的圖稿及配對影像，沒有上傳 API，不會將檔案寫入容器。關閉圖稿或重新整理頁面即清除檔案選擇。

## 網頁版部署與開發

Docker 只提供靜態檔案。也可使用 Node.js 24 建置，將 `Browser/dist` 部署到靜態網站服務。詳見[建置、部署及相容性說明](Browser/README.md)。

```sh
npm ci --prefix Browser --omit=optional --ignore-scripts
npm run build --prefix Browser
npm test --prefix Browser
node tests/test.cjs
node tests/gradients.cjs
node tests/outlines.cjs
node tests/overprint.cjs
```

原生圖層可用程度視乎檔案版本及儲存設定。部分檔案只能顯示 PDF 頁面或內嵌縮圖。色彩、字體及透明效果可能與原稿不同，請勿用作印刷校樣。

本專案為獨立開發的檢視器，與 Adobe 無隸屬關係。
