# AutoCare 360 — Digital Vehicle Passport & Verified Service Platform

AutoCare 360 is a full-stack automotive lifecycle management web application that connects **Vehicle Owners**, **Verified Garages**, and **System Administrators** around a VIN-unique Digital Vehicle Passport, verified service history, private compliance document storage, quotations, invoices, Service Bill QR imports, secure third-party sharing, ownership transfers, and real-time in-app + SMTP email notifications.

**Current Status:** Ready for Demo with Real Data (`Ayuni-2`)

---

## Technology Stack

- **Frontend:** React 19, TypeScript, Vite 8, React Router DOM v7, Axios, Recharts, Lucide React, `qrcode.react`, `jsqr`
- **Backend:** Node.js, Express 5, Mongoose 9, JWT (`jsonwebtoken`), `bcryptjs`, Multer, Nodemailer
- **Database:** MongoDB Atlas (`autocare360`)
- **Email Delivery:** Nodemailer SMTP (verified with Gmail SMTP + Google App Password)

---

## Documentation

Full architecture, API, database, security, deployment, and QA handover documentation is located in [`docs/README.md`](./docs/README.md):

- **Full Documentation Index:** [`docs/README.md`](./docs/README.md)
- **Backend Setup & Env Guide:** [`docs/05_Setup_and_Installation_Guide.md`](./docs/05_Setup_and_Installation_Guide.md#6-backend-environment-configuration-backendenv)
- **Frontend Setup & Env Guide:** [`docs/05_Setup_and_Installation_Guide.md`](./docs/05_Setup_and_Installation_Guide.md#7-frontend-environment-configuration-frontendenv)
- **API Reference:** [`docs/03_API_Documentation.md`](./docs/03_API_Documentation.md)
- **Security & `NEVER COMMIT` Rules:** [`docs/09_Security_and_Configuration_Guide.md`](./docs/09_Security_and_Configuration_Guide.md)

---

## Quick Start

### 1. Backend (`http://localhost:5000`)
```bash
cd Backend
npm install
cp .env.example .env   # Configure MONGO_URI, JWT_SECRET, FRONTEND_URL, and optional SMTP_*
npm run dev
```

### 2. Frontend (`http://localhost:5173`)
```bash
cd Frontend
npm install
cp .env.example .env   # Default: VITE_API_BASE_URL=http://localhost:5000/api
npm run dev
```

### 3. Health Check
```bash
curl http://localhost:5000/
```

---

## Testing & Verification Commands

### Backend Regression Suite (14 Offline-Safe Suites)
```bash
npm --prefix Backend run test:regression
```

### Frontend Build, Lint & TypeScript Checks
```bash
cd Frontend
npm run build
npm run lint
npx tsc --noEmit
npx tsc -p tsconfig.app.json --noEmit
```

---

## License
ISC License.
