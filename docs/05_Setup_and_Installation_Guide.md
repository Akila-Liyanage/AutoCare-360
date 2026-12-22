# 05 — Setup & Installation Guide

This guide enables a new developer to install, configure, run, and verify **AutoCare 360** locally from scratch.

---

## 1. Prerequisites
- **Git** (latest stable)
- **Node.js** v20+ or v24+ (verified on Node.js `v24.13.0`) and **npm**
- **MongoDB Atlas** account (or local MongoDB instance)
- **Gmail account** with 2-Step Verification enabled (for optional live local SMTP email testing via Google App Password)

## 2. Clone Repository
```bash
git clone <repository-url>
cd AutoCare-360
git checkout Ayuni-2
```

## 3. Backend Installation
```bash
cd Backend
npm install
```
*(Key scripts in `Backend/package.json`: `npm run dev`, `npm start`, `npm run test:regression`, `npm test`.)*

## 4. Frontend Installation
```bash
cd ../Frontend
npm install
```
*(Key scripts in `Frontend/package.json`: `npm run dev`, `npm run build`, `npm run lint`, `npm run preview`.)*

## 5. MongoDB Atlas Setup & Network Access
1. Create or select your MongoDB Atlas cluster and database (`autocare360`).
2. Under **Database Access**, create a database user with `readWrite` permissions on `autocare360` and store the username/password securely (never commit it).
3. Under **Network Access**, add your current developer IP address (required — Atlas blocks unlisted IPs).
4. Copy the driver connection string (`mongodb+srv://...` or standard replica-set URI) for `MONGO_URI`.

## 6. Backend Environment Configuration (`Backend/.env`)
Copy the template (never commit `.env`):
```bash
cp Backend/.env.example Backend/.env
```
Populate `Backend/.env` using actual required and optional variables:

```env
NODE_ENV=development
PORT=5000
MONGO_URI=mongodb+srv://<db_username>:<db_password>@<cluster-host>/autocare360?retryWrites=true&w=majority
JWT_SECRET=<generate-64-plus-hex-char-random-secret>
JWT_EXPIRES_IN=7d
FRONTEND_URL=http://localhost:5173
FRONTEND_URLS=
TRUST_PROXY=false
ENABLE_DEV_DNS_FALLBACK=false

# Outbound Email (Nodemailer SMTP — optional in dev; required for live email delivery)
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=<your-gmail-address>
SMTP_PASS=<your-16-char-google-app-password>
SMTP_FROM="AutoCare 360" <<your-gmail-address>>
```

### Generate a Strong `JWT_SECRET`
```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```
Paste the generated output into `JWT_SECRET` in `Backend/.env`. The backend enforces `JWT_SECRET` presence at startup (`Backend/src/config/env.js`).

## 7. Frontend Environment Configuration (`Frontend/.env`)
Copy the template:
```bash
cp Frontend/.env.example Frontend/.env
```
Contents (`Frontend/src/services/api.ts` reads `VITE_API_BASE_URL`):
```env
VITE_API_BASE_URL=http://localhost:5000/api
```

## 8. Gmail SMTP & Google App Password Setup
1. Sign in to the Google Account you will use for local SMTP testing.
2. Enable **2-Step Verification** in Google Account → Security.
3. Open **App Passwords**, create an app password named `AutoCare 360 Local`, and copy the 16-character generated password.
4. Set `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, `SMTP_SECURE=false`, `SMTP_USER=<your-gmail>`, and `SMTP_PASS=<app-password>` inside your **untracked** local `Backend/.env`.
5. **Tip for Safe QA Testing:** Use Gmail `+alias` addresses (`<your-gmail-local>+qa.owner@gmail.com`) so all QA notifications deliver exclusively to your own inbox without emailing external users.

## 9. Running Backend & Frontend

### Start Backend (Terminal 1)
```bash
cd Backend
npm run dev
```
Expected console output:
```text
[AutoCare 360]: Awaiting MongoDB database connection...
[MongoDB Connected]: <cluster-host>
[AutoCare 360]: MongoDB ready on <cluster-host>
Server running on port 5000
```

### Start Frontend (Terminal 2)
```bash
cd Frontend
npm run dev
```
Vite serves the web application at `http://localhost:5173`.

## 10. Health Checks & Common URLs
Verify backend and database status:
```bash
curl http://localhost:5000/
```
Expected response (`200 OK`):
```json
{
  "status": "ok",
  "service": "AutoCare 360 Backend API",
  "database": "connected",
  "readyState": 1
}
```

| Service / Area | Local URL |
|---|---|
| Backend Health | `http://localhost:5000/` |
| Backend REST API | `http://localhost:5000/api` |
| Frontend Web App | `http://localhost:5173/` |
| Login / Register | `http://localhost:5173/login`, `http://localhost:5173/register` |
| Owner Workspace | `http://localhost:5173/vehicles` |
| Garage Workspace | `http://localhost:5173/garage/dashboard` |
| Admin Console | `http://localhost:5173/admin/dashboard` |

## 11. Running Tests, Build, Lint & Typecheck

### Backend Regression Suite (Offline-Safe — Zero DB Writes / Zero Real Emails)
```bash
npm --prefix Backend run test:regression
```
Expected: `PASS=14  FAIL=0  SKIP=0  TOTAL=14`.

### Backend Syntax Verification
```powershell
Get-ChildItem -Path Backend\src -Filter *.js -Recurse | ForEach-Object { node --check $_.FullName }
```

### Frontend Build, Lint & TypeScript Checks
```bash
cd Frontend
npm run build
npm run lint
npx tsc --noEmit
npx tsc -p tsconfig.app.json --noEmit
```

## 12. Troubleshooting

| Symptom | Root Cause | Resolution |
|---|---|---|
| API returns `503 Database service is temporarily unavailable` | MongoDB Atlas rejected connection (IP not whitelisted or DNS issue) | Whitelist your current IP in MongoDB Atlas Network Access; verify `MONGO_URI`; if local ISP blocks SRV DNS in dev only, test with `ENABLE_DEV_DNS_FALLBACK=true`. |
| Backend exits immediately with `JWT_SECRET environment variable is required` | Missing `JWT_SECRET` in `Backend/.env` | Generate a 96-char hex secret and add it to `Backend/.env`. |
| CORS error `Origin not allowed` | Frontend running on an unlisted origin | Set `FRONTEND_URL` (or comma-separated `FRONTEND_URLS`) in `Backend/.env` to match your browser origin. |
| Outbound emails not delivered in dev | Missing SMTP variables or invalid Gmail App Password | Verify `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE=false`; use a Google App Password rather than your main Gmail password. |
| Document upload returns `400` | Wrong multipart field name or invalid file magic bytes | Send the file under multipart field `document` (PDF, JPG, or PNG <= 10 MB with matching file header bytes). |
