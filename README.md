# 桃園市七會所

管理埔頂一區、埔頂二區、鎮中區、員樹林區、復興區、青少年區、兒童區的新人、久未聚會與福音朋友名單。 [正式網站](https://taoyuan-7.church-district-roster.workers.dev/)

## 功能

### 本區名單

選擇區別並用區域密碼登入後，可以新增、修改或移除本區名單。有效名單預設依最近與會日或接觸日期由新到舊排列，同一天依姓名降冪。切換到日期或姓名欄排序時，先以降冪顯示，再點同一個欄名可反轉順序。各頁籤在使用期間各自保留排序設定。

| 頁籤 | 欄位 |
| --- | --- |
| 新人 | 最近與會日、姓名、接觸者、備註 |
| 久未聚會 | 最近與會日、姓名、接觸者、備註 |
| 福音朋友 | 接觸日期、姓名、類別、情形、敞開程度、接觸者、備註 |

姓名必填，其餘欄位可以之後補填。「福音朋友」支援以下選項。

- **類別**可單選得救一半的家、兒童排、外出福音或其他。
- **情形**可複選青職、大專、青少年、青壯、年長、家有兒童、親友是聖徒。
- **敞開程度**可複選呼求主名、願意讀聖經、可再接觸。

移除時可填寫「移除說明」。記錄會移到本區 **History**，可查看原類別、移除日期與說明。按下「回復」會回到原頁籤，按下「永久移除」並再次確認，會從名單資料清除該筆記錄與說明。

### 全區唯讀

輸入全區唯讀密碼會直接進入全區，適用於登入頁的任何區別。使用區域密碼登入的人，也可從本區切換到「全區」。點「區別」「新人」「久未聚會」「福音朋友」欄名可排序，點各類筆數可查看七區有效名單的唯讀明細。明細沿用本區的排序規則，最左欄的序號會依目前顯示順序更新。

### 變更區域密碼

登入後，可輸入目前的密碼來變更本區密碼。新密碼至少 16 個字元。更新後，本區已登入的裝置需使用新密碼重新登入。工作階段有效八小時。

## 網站如何運作

```text
GitHub Pages 公開入口 → Cloudflare Worker 登入與名單管理 → 私有 R2（每區一份 JSON）
```

GitHub 儲存程式碼，GitHub Pages 只發佈入口和前往登入頁的連結。GitHub Pages 採靜態託管，而且網站通常可公開存取。區域密碼驗證和每次名單讀寫由 Worker 執行，真實名單存放在私有 R2 bucket，無須建立資料庫。 [GitHub Pages 文件](https://docs.github.com/en/pages/getting-started-with-github-pages/securing-your-github-pages-site-with-https) [Cloudflare R2 私有與公開存取](https://developers.cloudflare.com/r2/buckets/public-buckets/)

同區使用者共用同一份名單。儲存採條件寫入，其他人同時修改不同筆資料時可保留兩邊的更新。同一筆有衝突時，頁面會提示重新確認最新內容。

## 本機試用

在本目錄使用 Node.js 22 或以上版本執行。

```bash
npm start
```

用瀏覽器開啟 `http://127.0.0.1:8787`，終端機會列出測試密碼。例如埔頂一區使用 `LocalDemo-2026-1`，全區唯讀使用 `LocalDemo-2026-overview`。本機預覽只供操作測試，關閉程式會清空測試資料與密碼。測試資料請使用虛構姓名。

執行 `npm test` 可驗證登入隔離、變更密碼、同時寫入及 History 回復。

## 第一次上線

需要有權管理目標 GitHub 儲存庫的帳號和 Cloudflare 帳號。先在 Cloudflare 開通 R2，將 bucket 保持私有。Worker 的 CPU 配額依方案而定，R2 依用量計費。 [Workers 執行限制](https://developers.cloudflare.com/workers/platform/limits/) [R2 訂閱與設定](https://developers.cloudflare.com/r2/get-started/)

1. 用 Cloudflare Wrangler 登入、產生初始密碼，再部署 Worker。目前使用已建立的私有 bucket `taoyuan-7`。若改用其他 bucket 或 Worker 名稱，請同步更新 `wrangler.toml`。

   ```bash
   npx wrangler login
   npm run setup:secrets
   npx wrangler deploy --secrets-file .worker-secrets.json
   ```

   初始密碼預設為每區各一組隨機值。若要以同一組密碼初始化各區，可使用 `npm run setup:secrets -- --shared-password-stdin` 並透過標準輸入提供密碼。指令會輸出初始密碼，並將雜湊與服務密鑰寫入本機忽略檔 `.worker-secrets.json`。各區第一次登入後即可自行變更。之後更新程式使用 `npx wrangler deploy` 沿用既有密鑰。 [Cloudflare Secrets 部署文件](https://developers.cloudflare.com/workers/configuration/secrets/)

2. 將本專案的程式放在專用 GitHub 儲存庫的根目錄。需包含 `.github`、`pages`、`public`、`scripts`、`worker`、`.gitignore`、`package.json`、`wrangler.toml` 和本說明。私人筆記、登入密碼與服務密鑰請留在本機。

3. 在 GitHub 儲存庫的 **Settings → Pages → Build and deployment** 選 **GitHub Actions**。推送到 `main`，或在 Actions 手動執行 **Publish GitHub Pages entry**。入口預設連到目前的 Worker 網址。日後若更換 Worker 網址，可用 `WORKER_URL` 覆寫。 [GitHub Pages 部署文件](https://docs.github.com/en/get-started/start-your-journey/deploying-your-website-automatically)

4. 從 GitHub Pages 入口進入 Worker 登入頁。先用虛構名單確認新增、修改、移除與回復，再交給各區使用。

### 設定全區唯讀密碼

使用原本部署時的 `.worker-secrets.json` 產生全區密碼雜湊，並單獨更新 Cloudflare Secret。每次更新後，全區唯讀的使用者需以新密碼登入。

```bash
(
  umask 077
  read -r -s -p '全區密碼 ' overview_password
  printf '\n'
  printf '%s' "$overview_password" | node scripts/setup-secrets.mjs --overview-password-stdin > .worker-overview-secret.json
) && npx wrangler deploy --secrets-file .worker-overview-secret.json
```
