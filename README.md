# 電腦維修進銷存系統（公開版）

部署在 Render 免費版 + Neon Postgres 的公開版系統，別人能用連結開啟、登入、依權限操作。

## 功能

- 登入頁：帳號、密碼（可顯示／隱藏）、記住帳號、忘記密碼（一次性復原碼重設，或請管理者重設）、新增維修帳號（維修帳號／維修密碼／姓名／地址／手機號碼／E-mail／Line ID，送出資料後建立權限 1 客戶帳號並同步新增客戶資料）
- 登入後依權限分別頁面：權限 9 後臺管理者（全部功能）、權限 1 客戶（只能查看）
- 使用者管理：新增時選擇啟用權限 1 或 9、權限可點選互相切換、兩種權限可自己選擇顯示分頁、第一位使用者固定權限 9、最後一位管理者不能降權或刪除
- 總覽、維修單管理、維修工單、客戶、供應商（獨立分頁）、零件庫存、進貨、銷貨、報表
- 維修單管理分頁：新增維修單按鈕與維修單清單（管理者看全部、權限 1 客戶只看自己的，可點明細看全部欄位與截圖）；權限 1 與 9 都可自己選擇顯示，權限 1 預設顯示總覽／維修單管理／維修工單／零件庫存
- 新增維修單：帳號（客戶自動帶入唯讀，管理者可填客戶帳號或選客戶帶入）、姓名、送修設備、機器序號、地址、電子信箱、公司名稱、公司電話、預約維修日期、問題主旨、維修內容、問題截圖上傳與預覽（最多 6 張）；權限 1 客戶可新增自己的維修單且只看得到自己的，管理者看得到全部欄位與截圖
- 維修單號 `dr` 開頭加 10 位隨機數字，系統自動產生、唯讀
- 工單可從零件庫存選零件（名稱／數量／金額／預覽圖），建立時扣庫存
- 總金額 =（零件金額＋工資＋訂金）× 1.05（含稅金 5%，四捨五入整數），不顯示拆分、無預估費用
- 零件分類／廠牌／名稱／數量／單價、零件圖片上傳預覽、廠牌圖片同廠牌共用 Logo
- 進貨／銷貨明細可上傳零件圖片與預覽，儲存時更新到零件
- 供應商欄位：公司名稱、公司電話、手機號碼、Line ID、公司地址、聯絡人、備註
- 密碼以 scrypt 雜湊儲存，session 使用 HttpOnly cookie，程式碼不含任何密碼

## 部署步驟

### 1. 建立 Neon 免費資料庫

1. 到 https://neon.tech 用 GitHub 或 Email 註冊
2. 建立專案（Project），地區選離台灣近的（例如 Singapore）
3. 在專案頁複製 **Connection string**（格式像 `postgresql://使用者:密碼@主機/資料庫?sslmode=require`）
4. 這串連線資訊等同資料庫密碼，不要貼在聊天或公開的地方

### 2. 把程式碼放上 GitHub

1. 在 GitHub 建立新的 repository（建議選 Private 私人）
2. 把本資料夾所有檔案上傳（`server.js`、`package.json`、`render.yaml`、`public/` 等）
3. 不要上傳 `data.json`（本機測試資料）和 `node_modules`

### 3. 在 Render 部署

1. 到 https://render.com 用 GitHub 帳號登入
2. 按 **New +** → **Blueprint**，選擇剛才的 GitHub repository（Render 會讀 `render.yaml`）
   - 或選 **Web Service**，Build Command 填 `npm install`，Start Command 填 `npm start`，方案選 Free
3. 在環境變數（Environment Variables）設定：
   - `DATABASE_URL` = 第 1 步複製的 Neon Connection string
   - `NODE_ENV` = `production`（用 Blueprint 時已自動設定）
4. 按 Deploy，等待部署完成，會得到公開網址（例如 `https://repair-system-xxxx.onrender.com`）

### 4. 第一次使用

1. 開啟公開網址，依畫面建立第一位後臺管理者（權限 9）
2. 畫面會顯示一次性復原碼，只顯示一次，請抄下來保存
3. 之後在「使用者」分頁新增權限 1 客戶或權限 9 管理者，把網址、帳號、密碼和復原碼交給對方

## 環境變數

| 變數 | 說明 |
| --- | --- |
| `DATABASE_URL` | Neon Postgres 連線字串（部署必填；未設定時改用本機 `data.json`，僅供測試） |
| `NODE_ENV` | 設 `production` 時 session cookie 加上 Secure |
| `PORT` | Render 自動提供，本機預設 3000 |

## 本機測試

```bash
npm install   # 只有連 Postgres 時需要 pg 套件
npm start     # 開啟 http://localhost:3000
```

未設定 `DATABASE_URL` 時資料存在 `data.json`；要連 Neon 測試：

```bash
DATABASE_URL='postgresql://...' npm start
```

## 免費版注意事項

- Render 免費版閒置約 15 分鐘會休眠，下次開啟需等約 1 分鐘喚醒，屬正常現象
- Neon 免費額度適合小店使用；圖片以 base64 存在資料庫，系統會自動縮小圖片，請留意容量
- 管理者密碼請設強一點；復原碼不要傳給別人
- 資料都在 Neon，換伺服器時只要把 `DATABASE_URL` 指到同一個資料庫即可搬移
