# 即時英翻中（iPhone 語音翻譯 PWA）

專為 iPhone Safari「加入主畫面」設計的純靜態即時英翻中語音翻譯 PWA。採用 **BYOK（自填 `GEMINI_API_KEY`）＋ 瀏覽器直連 Gemini Live API WebSocket ＋ 本機離線歷史紀錄**，無需後端伺服器、無執行期第三方套件，可直接免費部署至 GitHub Pages 或 Cloudflare Pages 取得 HTTPS。

## 核心特色

- **極速台灣繁體中文翻譯**：支援單一英文字（可選並列電腦／工程常用義）、逐字拼寫自動拼回（如 `s-u-b-t-l-e`）、片語／連續單詞、完整英文句子，以及中文追問（解釋一下、舉例、怎麼拼、再說一次）。
- **一鍵切換「同步唸出／只看大字」**：同一條 WebSocket 連線即時靜音或恢復播放，不需重連；「只看大字」模式下仍可點「唸出」重播。
- **自填 `GEMINI_API_KEY`（BYOK）**：支援僅存本次記憶體或記住於本機 `localStorage`，支援遮罩顯示與一鍵清除，金鑰僅由瀏覽器直連 `generativelanguage.googleapis.com`。
- **iPhone Safari 最佳化**：手勢內同步解鎖 `AudioContext`、先取麥克風再建連線、`AudioWorklet`（附 `ScriptProcessorNode` 備援）即時降採樣至 16 kHz PCM、24 kHz 連續排程播放與插話即停（barge-in）、16px 輸入框防放大、安全區域（safe-area）留白與背景切出自動釋放資源。
- **離線可用歷史紀錄**：本機保存最多 500 筆，支援搜尋、全部／收藏篩選、複製、朗讀、單筆刪除、匯出 UTF-8 CSV 與清空。

## 免費部署（免綁信用卡、自動 HTTPS）

所有資源與 Service Worker 皆採用相對路徑（`./`），支援根路徑或子路徑部署：

### 方案 A：GitHub Pages（最簡單）

> 若使用 GitHub Free 方案啟用 GitHub Pages，請將儲存庫設為 **Public**。

1. 在 GitHub 建立一個 **Public** repository（例如 `live-en-zh-pwa`）。
2. 將本資料夾內的所有檔案（包含 `index.html`、`styles.css`、`manifest.webmanifest`、`sw.js`、`audio-worklet.js`、`js/`、`icons/`、`LICENSE`）推送到 `main` 分支根目錄。
3. 進入該 repo 的 **Settings → Pages → Build and deployment**：
   - Source 選擇 **Deploy from a branch**
   - Branch 選擇 `main` / `/(root)` 並按 **Save**
4. 約 1 分鐘後即可開啟 `https://<你的帳號>.github.io/<repo名稱>/`（自動附 HTTPS）。

### 方案 B：Cloudflare Pages（免綁信用卡、支援 Private repo 或直接拖曳上傳）

1. 登入 [Cloudflare Dashboard](https://dash.cloudflare.com/)（免費方案不需信用卡）。
2. 前往 **Workers & Pages → Create → Pages**。
3. 選擇 **Direct Upload**（直接拖曳整個專案資料夾上傳）或連結 GitHub repo（不須設定建置指令，Output directory 填 `.`）。
4. 部署完成後即獲得 `https://<專案名>.pages.dev` HTTPS 網址。

## iPhone Safari「加入主畫面」實測步驟

1. 用 iPhone 內建 **Safari**（非 Chrome 或 Line 內建瀏覽器）開啟部署好的 HTTPS 網址。
2. 點擊底部工具列中間的 **分享按鈕**（方框向上箭頭）。
3. 往下滑並點選 **「加入主畫面」** → 點右上角 **「新增」**。
4. 回到主畫面點開「即時英翻中」圖示，即可全螢幕使用。
5. 點頂部 **「立即填入」** 貼上從 [Google AI Studio](https://aistudio.google.com/apikey) 取得的免費 `GEMINI_API_KEY`，再點底部中央麥克風按鈕並允許麥克風權限即可開始實測。

## 測試方式

需要 Node.js 20+：

```bash
node --test tests/run-tests.mjs
```

## 個人專案免責聲明與隱私提醒

- 本專案為個人開源學習與工具專案，依 **MIT License** 按「現狀（AS IS）」提供，不附帶任何明示或默示保證。
- 本應用不包含後端伺服器，使用者填入的 `GEMINI_API_KEY` 僅保存在瀏覽器記憶體或本機 `localStorage`，並由瀏覽器直接連線至 Google Gemini API。
- 依據 Google Gemini Developer API 條款，使用免費方案（Free Tier）時，傳送的語音與文字內容可能被 Google 用於改善產品，請勿輸入任何機密、帳號密碼或個人敏感資訊。
- 模型名稱、免費額度與 API 規範以 [Google AI for Developers 官方文件](https://ai.google.dev/gemini-api/docs/live-api) 最新公告為準。
