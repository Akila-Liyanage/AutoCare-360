# 01 — Project Overview & Architecture

## 1. Project Name
**AutoCare 360** — Digital Vehicle Passport, Verified Service History & Automotive Lifecycle Management Platform.

## 2. Project Purpose
AutoCare 360 provides a unified, owner-controlled web platform that digitizes a vehicle's lifetime service history, regulatory compliance documents, maintenance expenses, workshop quotations, verified service invoices, secure third-party sharing, and legal ownership transfers.

## 3. Business Problem
Traditional vehicle maintenance tracking relies on paper invoices, isolated workshop systems, and manual spreadsheets. This creates recurring issues:
- **Fragmented records:** Lost receipts and incomplete service logs reduce transparency and resale value.
- **Unverified service claims:** Prospective buyers and insurers cannot distinguish between self-reported entries and workshop-verified maintenance.
- **All-or-nothing sharing:** Sharing vehicle history often exposes sensitive personal contact details or financial records.
- **Broken continuity on sale:** When a vehicle changes ownership, historical records rarely transfer cleanly while revoking old third-party access.
- **Missed compliance deadlines:** Vehicle owners frequently overlook Insurance, Revenue Licence, and Vehicle Emission Test (VET) renewal windows.

## 4. Target Users

| Role | Code Value | Primary Responsibilities |
|---|---|---|
| **Vehicle Owner** | `owner` | Manages vehicles, Digital Vehicle Passports, compliance documents, manual service entries, QR bill imports, expenses, quotation approvals/declines, secure share links/QR codes, ownership transfers, and notification preferences. |
| **Verified Garage** | `garage` | Registers as a workshop partner (initially `pending` until Admin verification), logs verified service records, generates quotations and invoices, issues Service Import QR tokens, tracks workshop expenses/documents, and views customer vehicles it has serviced or quoted. |
| **System Administrator** | `admin` | Reviews and approves/rejects pending Garage registrations, manages user accounts (status/role controls with self-lockout protection), views platform KPIs and analytics, and audits system-wide activity logs. |

*(Unauthenticated prospective buyers/inspectors also interact with read-only public share endpoints using cryptographically random owner-issued tokens.)*

## 5. Major System Capabilities
- **Role-Based Authentication & Recovery:** JWT sessions with `tokenVersion` invalidation, `bcryptjs` hashing, cross-tab session synchronization, and 6-digit OTP password recovery.
- **Digital Vehicle Passport:** VIN-unique vehicle profiles tracking mileage, specifications, compliance dates, documents, service history, expenses, quotations, and audit trail.
- **Algorithmic Vehicle Health & Trust Score:** Real-time calculation from mileage progression chronology, verified-to-total service ratio, and valid compliance documents.
- **Dual-Source Service History:** Clear separation between `verified_garage` records (immutable to owners) and `self_reported` owner entries (immutable to garages).
- **Garage Billing & Service Bill QR Import:** Standalone or linked Garage invoices generate opaque one-time-use QR import tokens that owners preview and confirm to create or link verified service records without duplicates.
- **Expense Tracking & Auto-Sync:** Manual owner/garage expenses plus automatic expense synchronization from logged or QR-imported service records, with vehicle-level summaries.
- **Private Document Vault & Expiry Reminders:** Authenticated multipart uploads with magic-byte validation, automatic Vehicle compliance date synchronization, and deduplicated in-app + Gmail SMTP expiry reminders.
- **Granular Secure Sharing:** Expiring, revocable, hashed-token share links and QR codes supporting `full`, `limited`, and `selected` (`services`, `documents`) visibility without exposing private Owner PII.
- **Ownership Transfer Workflow:** Request, accept, reject, and cancel lifecycle that transfers vehicle ownership, syncs `VehicleDocument.ownerId` and `Expense.ownerId`, and revokes all active `ShareLink` records on acceptance.
- **Unified Notifications & Branded SMTP Email:** Single MongoDB `Notification` model and Nodemailer `emailService.js` supporting user preferences, mandatory critical/system alerts, and SMTP failure isolation.

## 6. Technology Stack

| Layer | Technologies (Verified from `package.json`) |
|---|---|
| **Frontend** | React `19.2.8`, TypeScript `~6.0.2`, Vite `8.3.0`, React Router DOM `7.18.4`, Axios `1.20.0`, Recharts `3.10.1`, Lucide React `1.49.0`, `qrcode.react` `4.2.0`, `jsqr` `1.4.0`, Vanilla CSS |
| **Backend** | Node.js (CommonJS), Express `5.2.1`, Mongoose `9.10.3`, `jsonwebtoken` `9.0.3`, `bcryptjs` `3.0.3`, Multer `2.4.0`, Nodemailer `10.6.4`, `qrcode` `1.5.4`, `cors` `2.8.6`, `dotenv` `18.0.5`, `uuid` `14.0.2` |
| **Database** | MongoDB Atlas (`autocare360` database, Mongoose ODM) |
| **Outbound Email** | Nodemailer SMTP transport (verified with Gmail SMTP `smtp.gmail.com:587` + Google App Password) |
| **Quality & Testing** | Custom offline-safe Node regression runner (14 suites), `node --check`, ESLint `10.10.0`, `tsc --noEmit`, Vite build |

## 7. High-Level Architecture

```mermaid
flowchart LR
    User["User (Owner / Garage / Admin / Buyer)"]
    Frontend["React 19 + TypeScript Frontend (Vite :5173)"]
    API["Express 5 REST API (:5000 /api/*)"]
    Middleware["Security, CORS, Rate Limit, Auth & Role Middleware"]
    Controllers["Domain Controllers (12 modules)"]
    Services["Shared Services (notificationService, emailService)"]
    DB[("MongoDB Atlas (autocare360)")]
    SMTP["SMTP Provider (Gmail SMTP)"]
    FS[("Local Upload Storage (uploads/)")]

    User --> Frontend
    Frontend --> API
    API --> Middleware
    Middleware --> Controllers
    Controllers --> Services
    Controllers --> DB
    Controllers --> FS
    Services --> DB
    Services --> SMTP
```

## 8. Frontend-Backend-Database Relationship
- **Frontend (`Frontend/src`):** Single-page React application communicating exclusively with the backend via a centralized Axios client (`Frontend/src/services/api.ts`) configured by `VITE_API_BASE_URL` (default `http://localhost:5000/api`).
- **Backend (`Backend/src`):** Stateless REST API mounted in `Backend/src/server.js`. Rejects database-dependent `/api/*` requests with HTTP `503` if `mongoose.connection.readyState !== 1`.
- **Database (MongoDB Atlas):** Stores 13 Mongoose collections. Every resource mutation validates ownership/tenant boundaries server-side against `req.user._id`, `req.user.role`, and `req.user.status`.

## 9. Authentication Model

```mermaid
flowchart LR
    Login["POST /api/auth/login"]
    Verify["bcrypt.compare() & User Lookup"]
    JWT["Sign JWT (id, role, tokenVersion)"]
    Client["Client stores token & hydrates via GET /api/auth/me"]
    Protect["protect Middleware (jwt.verify + DB status & tokenVersion check)"]
    Role["authorize(...) & requireActiveGarage"]
    Resource["Protected Controller & Tenant Check"]

    Login --> Verify --> JWT --> Client --> Protect --> Role --> Resource
```

- Passwords are hashed with `bcryptjs` (10 salt rounds) via `User` pre-save hooks.
- JWTs embed `{ id, role, tokenVersion }` signed with `JWT_SECRET` (required at startup via `Backend/src/config/env.js`).
- `protect` middleware (`Backend/src/middlewares/authMiddleware.js`) verifies signature, fetches the current user from MongoDB, blocks `suspended` accounts (`403`), and rejects stale tokens when `decoded.tokenVersion !== user.tokenVersion` (`401`).
- Frontend `AuthContext.tsx` listens to browser `storage` events to re-synchronize sessions across tabs via `/api/auth/me` and prevent cross-role stale UI.

## 10. Authorization and Role Model
- **Backend Guards:** `protect`, `authorize(...roles)`, `requireActiveGarage`, and `requireActiveGarageIfGarage`.
- **Frontend Route Guards:** `OwnerProtectedRoute`, `GarageProtectedRoute`, `PendingGarageProtectedRoute`, and `AdminProtectedRoute` in `Frontend/src/components/auth/`.
- **Tenant Scoping:** Every controller derives actor identity strictly from `req.user._id` (never trusting client-supplied `ownerId`, `garageId`, or `garageName` for authorization).

## 11. MongoDB Data Layer
MongoDB Atlas hosts 13 structured Mongoose models: `User`, `Vehicle`, `ServiceRecord`, `VehicleDocument`, `Expense`, `Notification`, `Quotation`, `GarageInvoice`, `TransferRequest`, `ShareLink`, `PasswordReset`, `AuditLog`, and `ServiceImportToken`. Connection handling in `Backend/src/config/db.js` uses a 20-second `serverSelectionTimeoutMS` and `connectTimeoutMS` with bounded 3-attempt startup retry.

## 12. Notification Architecture
A single centralized MongoDB `Notification` model and `Backend/src/services/notificationService.js` power all roles (`owner`, `garage`, `admin`). Notifications support read/unread states, dismissal, drafts, priority levels, vehicle links, `relatedEntity`, `dedupKey`, and `emailSentAt` timestamps. Critical/system events (`garage_verification`, `account_status`, security alerts) cannot be muted by user preferences.

## 13. Email Architecture

```mermaid
flowchart LR
    Event["Business Event (Admin / Garage / Owner / Expiry Check)"]
    NotifSvc["notificationService.js (Preference & Dedup Evaluation)"]
    MongoNotif[("MongoDB Notification Record")]
    EmailSvc["emailService.js (HTML Escaping & Branded Template)"]
    SMTP["Nodemailer SMTP Transport (Gmail SMTP)"]
    Recipient["Recipient Inbox"]

    Event --> NotifSvc
    NotifSvc --> MongoNotif
    NotifSvc --> EmailSvc
    EmailSvc --> SMTP
    SMTP --> Recipient
```

- `Backend/src/services/emailService.js` provides HTML-escaped, branded AutoCare 360 HTML + plain-text emails with zero external tracking pixels and safe `FRONTEND_URL` links.
- Outbound business-event emails execute through `dispatchEmailSafely(...)` so SMTP outages never crash or roll back database transactions.

## 14. Document / File Architecture
- **Public-safe image directories:** `/uploads/vehicles` and `/uploads/profile` (served with strict filename/path-traversal validation and magic-byte verification).
- **Private documents directory:** `Backend/uploads/documents/` is **never** exposed as static files. Files are served solely through authenticated, ownership-checked endpoints (`GET /api/documents/:id/file` and `GET /api/documents/files/:filename`), consumed on the frontend via Axios `responseType: 'blob'` and revoked Blob URLs (`Frontend/src/utils/authenticatedAttachment.ts`).

## 15. QR / Service-Import Architecture

```mermaid
flowchart LR
    Invoice["Garage Creates Invoice (POST /api/garage/invoices)"]
    Token["Generate Opaque Token (POST /api/service-import/tokens)"]
    Hash[("Store SHA-256 tokenHash in ServiceImportToken")]
    QR["Display QR / Deep-Link to Owner"]
    Preview["Owner Previews (GET /api/service-import/preview/:token)"]
    Confirm["Owner Confirms (POST /api/service-import/confirm)"]
    Record[("Create/Link Verified ServiceRecord + Sync Expense + Notify Garage")]

    Invoice --> Token --> Hash
    Token --> QR --> Preview --> Confirm --> Record
```

- Raw import tokens are cryptographically random (32 bytes hex) and stored **only as SHA-256 hashes**.
- Atomic `findOneAndUpdate` claims tokens as `imported` (single-use; replay returns `409`).
- A partial unique index on `ServiceRecord.invoiceId` prevents duplicate records for the same invoice.

## 16. Secure-Sharing Architecture
- Owners generate share links via `POST /api/share-links` with `permissionLevel` (`full`, `limited`, `selected`), `allowedSections` (`services`, `documents`), and mandatory future `expiresAt`.
- Raw 64-character hex tokens are returned **once** at creation and persisted strictly as `tokenHash` (SHA-256).
- Public buyers access `GET /api/share-links/public/:token` without login, receiving only allowed non-PII vehicle/service/document data while view counts and audit logs are recorded. Revoked or expired links fail cleanly (`403`/`410`).

## 17. Ownership Transfer Architecture

```mermaid
flowchart LR
    OwnerA["Current Owner (Owner A)"]
    Req["POST /api/transfers (status: pending)"]
    OwnerB["Intended Recipient (Owner B)"]
    Decision{"Owner B / Owner A Action"}
    Accept["PATCH /:id/accept -> Update Vehicle, Docs & Expenses ownerId + Revoke Active ShareLinks"]
    Reject["PATCH /:id/reject -> Keep Owner A"]
    Cancel["PATCH /:id/cancel -> Keep Owner A"]
    Notify["Create In-App Notifications & Send SMTP Emails"]

    OwnerA --> Req --> OwnerB --> Decision
    Decision -->|Accept| Accept --> Notify
    Decision -->|Reject| Reject --> Notify
    Decision -->|Cancel| Cancel --> Notify
```

## 18. Audit Logging
`AuditLog` records security-relevant and lifecycle events (vehicle creation, document uploads, service creation, QR imports, quotations, invoices, share link views/revocations, transfer lifecycle, and admin user/garage actions) with actor identity, role, target vehicle, status, and metadata.

## 19. Vehicle Health / Trust Score
`GET /api/vehicles/:id/health-score` (`Backend/src/controllers/healthController.js`) evaluates real database records:
- Odometer chronology consistency across all `ServiceRecord` entries and `Vehicle.currentMileage`
- Ratio of verified garage service records vs. self-reported records
- Non-expired `VehicleDocument` records and compliance state

## 20. Current System Status
- **Status:** **READY FOR DEMO WITH REAL DATA** (verified end-to-end on branch `Ayuni-2` against live Express backend, MongoDB Atlas, live Gmail SMTP, and Vite React frontend).
- **Automated Checks:** Backend regression `14/14 PASS`, Backend JS syntax `48/48 PASS`, Frontend `build`, `lint`, and `tsc --noEmit` all `PASS`.
