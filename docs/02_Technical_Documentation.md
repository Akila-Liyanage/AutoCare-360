# 02 — Technical Documentation

## 1. Repository Structure

```text
AutoCare-360/
├── Backend/
│   ├── src/
│   │   ├── server.js                    # Express 5 bootstrap, middleware, route mounting, DB startup
│   │   ├── config/
│   │   │   ├── db.js                    # MongoDB Atlas connectDB() with 20s timeout & 3-attempt retry
│   │   │   ├── env.js                   # Startup JWT_SECRET validation
│   │   │   └── security.js              # CORS, security headers, opt-in dev DNS fallback, error handler
│   │   ├── controllers/                 # 12 domain controllers
│   │   ├── middlewares/                 # authMiddleware, documentUpload, vehicleUpload, rateLimitMiddleware
│   │   ├── models/                      # 13 Mongoose schemas
│   │   ├── routes/                      # 11 Express routers
│   │   ├── services/                    # emailService.js, notificationService.js
│   │   └── utils/                       # serviceImportToken.js, uploadSecurity.js
│   ├── tests/regression/                # 14 offline-safe mocked/static regression suites + run_regression.js
│   ├── uploads/                         # Local runtime upload storage (git-ignored)
│   ├── .env.example                     # Safe environment template (placeholders only)
│   └── package.json
├── Frontend/
│   ├── src/
│   │   ├── App.tsx                      # React Router v7 route definitions & role guards
│   │   ├── context/AuthContext.tsx      # Auth state, /auth/me hydration, cross-tab storage sync
│   │   ├── hooks/useAuth.ts             # Auth context hook
│   │   ├── components/                  # auth guards, layouts, BrandLogo, modals
│   │   ├── pages/                       # auth, home, vehicles, services, expenses, notifications, profile, sharing, garage, admin
│   │   ├── services/                    # api.ts + 10 typed domain Axios services
│   │   ├── styles/                      # Component & page CSS stylesheets
│   │   └── utils/                       # authenticatedAttachment, authSession, imageUrl, recoveryStateStorage, shareDraftStorage
│   ├── .env.example                     # Frontend API base URL template
│   └── package.json
├── docs/                                # Complete developer handover documentation pack
└── README.md
```

## 2. Backend Architecture
`Backend/src/server.js` initializes the Express 5 application in strict order:
1. Loads `.env` and validates `JWT_SECRET` (`config/env.js`).
2. Applies optional dev DNS fallback only if `NODE_ENV === 'development'` and `ENABLE_DEV_DNS_FALLBACK=true` (`config/security.js`).
3. Disables `x-powered-by`, configures `trust proxy` in production, applies `securityHeadersMiddleware`, environment-aware `cors(createCorsOptions())`, JSON/URL-encoded body parsers (`1mb` limit), and `/api` `generalApiRateLimiter`.
4. Exposes `GET /` health endpoint (DB `readyState`, host/name omitted in production).
5. Enforces fail-fast DB guard on `/api/*` returning HTTP `503` whenever `mongoose.connection.readyState !== 1`.
6. Mounts all 11 routers plus static public-image serving (`/uploads/vehicles`, `/uploads/profile`).
7. Terminates with JSON 404 handler and `globalErrorHandler`.

## 3. Frontend Architecture
- Built with React 19, TypeScript, Vite 8, and React Router DOM v7.
- `AuthProvider` (`Frontend/src/context/AuthContext.tsx`) wraps `BrowserRouter` and restores sessions on load via `GET /api/auth/me`.
- `Frontend/src/services/api.ts` attaches `Authorization: Bearer <token>` from `authSession.ts` on every request and dispatches centralized `401` session expiration handling (while leaving `403` authorization errors to component error states without logging users out).

## 4. Routing
- **Public Routes:** `/`, `/login`, `/register`, `/forgot-password`, `/verify-code`, `/reset-password`, `/buyer-qr`, `/shared/vehicle/:token`, `/shared/:token`, `/verify/qr`.
- **Pending Garage Route (`PendingGarageProtectedRoute`):** `/garage/verification-pending`.
- **Owner Routes (`OwnerProtectedRoute`):** `/vehicles`, `/vehicles/add`, `/vehicles/:id`, `/vehicles/:id/documents`, `/vehicles/:id/transfer`, `/vehicles/transfer`, `/service-history`, `/services`, `/expenses`, `/notifications`, `/notifications/create`, `/notifications/settings`, `/sharing/*`, `/profile`, `/profile/edit`.
- **Active Garage Routes (`GarageProtectedRoute`):** `/garage/dashboard`, `/garage/vehicles`, `/garage/vehicles/:id`, `/garage/service-records`, `/garage/maintenance/new`, `/garage/quotations`, `/garage/invoices`, `/garage/documents`, `/garage/sharing`, `/garage/audit`, `/garage/profile`, `/garage/expenses/new`, `/garage/notifications`.
- **Admin Routes (`AdminProtectedRoute`):** `/admin/dashboard`, `/admin/users`, `/admin/garages`, `/admin/garages/:id`, `/admin/notifications`.

## 5. API Integration
All HTTP calls go through typed service modules in `Frontend/src/services/`:
`api.ts`, `authService.ts`, `vehicleService.ts`, `serviceService.ts`, `serviceImportService.ts`, `documentService.ts`, `expenseService.ts`, `notificationService.ts`, `shareLinkService.ts`, `transferService.ts`, and `adminService.ts`.

---

## 6–11. Authentication, Authorization, JWT, Password Hashing, Recovery & Roles
- **Purpose:** Identity verification, session integrity, password recovery, and strict role-based access control.
- **Main files:** `Backend/src/controllers/authController.js`, `Backend/src/middlewares/authMiddleware.js`, `Backend/src/models/User.js`, `Backend/src/models/PasswordReset.js`, `Frontend/src/context/AuthContext.tsx`, `Frontend/src/utils/authSession.ts`.
- **Inputs:** Credentials, registration fields (`workshopName`, `businessRegNumber`, `accreditationNumber` for garages), Bearer JWTs, 6-digit OTPs, and reset tokens.
- **Processing:**
  - `bcryptjs` hashes passwords with 10 salt rounds in `userSchema.pre('save')` (with double-hash guard).
  - Login returns generic authentication errors to reduce account enumeration.
  - JWT embeds `{ id, role, tokenVersion }` signed with `JWT_SECRET` and expires per `JWT_EXPIRES_IN` (default `7d`).
  - Password recovery stores SHA-256 hashes (`codeHash`, `tokenHash`), enforces 5-attempt OTP lockout (`lockedAt`), TTL auto-purge (`expiresAt`), uniform HTTP `200` responses on `forgot-password`/`resend-code`, and increments `User.tokenVersion` on reset to invalidate prior JWTs.
  - Cross-tab synchronization listens to `window` `storage` events and re-hydrates via `/api/auth/me`.
- **Outputs:** Sanitized user JSON (password and `__v` stripped via `toJSON`), JWT token, uniform recovery messages.
- **Database collections:** `users`, `passwordresets`.
- **Relevant endpoints:** `/api/auth/register`, `/api/auth/login`, `/api/auth/me`, `/api/auth/profile`, `/api/auth/profile/image`, `/api/auth/forgot-password`, `/api/auth/verify-code`, `/api/auth/resend-code`, `/api/auth/reset-password`.
- **Allowed roles:** Public (login/register/recovery), Authenticated (`owner`, `garage`, `admin`) for `/me` and profile routes.

---

## 12–14. Vehicle Management, Digital Vehicle Passport & Health Score
- **Purpose:** Manage VIN-unique vehicle profiles, compliance dates, photos, audit logs, and algorithmic trust scores.
- **Main files:** `Backend/src/controllers/vehicleController.js`, `Backend/src/controllers/healthController.js`, `Backend/src/routes/vehicleRoutes.js`, `Backend/src/models/Vehicle.js`, `Frontend/src/pages/vehicles/*`, `Frontend/src/services/vehicleService.ts`.
- **Inputs:** Registration number, 17-char VIN (`^[A-HJ-NPR-Z0-9]{17}$`), manufacturer, model, year, mileage, fuel/transmission, compliance dates, optional vehicle photo upload.
- **Processing:** Enforces unique VIN, owner-scoped creation/updates, strict garage relationship check for `GET /api/vehicles/:id` and `GET /api/vehicles/:id/health-score` (minimizing Owner PII for garage viewers), and calculates trust score from odometer progression, verified record ratio, and valid documents.
- **Outputs:** Vehicle passport JSON, health score breakdown (`trustScore`, `checks`), audit trail, vehicle quotations.
- **Database collections:** `vehicles`, `servicerecords`, `vehicledocuments`, `quotations`, `garageinvoices`, `auditlogs`.
- **Relevant endpoints:** `/api/vehicles`, `/api/vehicles/:id`, `/api/vehicles/:id/health-score`, `/api/vehicles/:id/audit-logs`, `/api/vehicles/:id/quotations`, `/api/vehicles/lookup`, `/api/vehicles/public-search`, `/api/vehicles/upload-image`, `/api/vehicles/:id/image`.
- **Allowed roles:** `owner` (CRUD on own vehicles), active `garage` (lookup & related vehicle read/health), `admin` (read), public (minimal non-PII `public-search`).

---

## 15. Service Records
- **Purpose:** Maintain chronological vehicle maintenance history distinguishing verified garage records from owner self-reported logs.
- **Main files:** `Backend/src/controllers/serviceController.js`, `Backend/src/routes/serviceRoutes.js`, `Backend/src/models/ServiceRecord.js`, `Frontend/src/pages/services/ServiceHistoryPage.tsx`, `Frontend/src/pages/garage/AddMaintenanceRecordPage.tsx`.
- **Inputs:** `vehicleId`, `serviceDate`, `mileage`, `serviceType`, `workPerformed`, `partsReplaced`, `labourCost`, `partsCost`, `totalCost`, optional verified uploaded `invoiceUrl`/`serviceImages`.
- **Processing:**
  - Active garages create `recordSource: 'verified_garage'`, `verificationStatus: 'verified'`, auto-sync `Expense` (when `totalCost > 0`), auto-create a linked `GarageInvoice` and `VehicleDocument` (if invoice file uploaded), notify & email the owner.
  - Owners create `recordSource: 'self_reported'`, `verificationStatus: 'self_reported'`.
  - `GET /api/services` returns all records for an owner's vehicle, but strictly scopes garage callers to `{ garageId: req.user._id }`.
  - `PATCH /api/services/:id` prevents garages from editing owner self-reported or competitor records, and prevents owners from editing verified garage records.
- **Outputs:** Service record list (`data.records`) and individual record JSON.
- **Database collections:** `servicerecords`, `expenses`, `garageinvoices`, `vehicledocuments`, `notifications`, `auditlogs`.
- **Relevant endpoints:** `POST/GET /api/services`, `POST /api/services/vehicle/manual-entry`, `POST /api/services/upload`, `GET/PATCH /api/services/:id`, `/api/vehicles/:vehicleId/services`.
- **Allowed roles:** `owner`, active `garage`, `admin`.

---

## 16. Expenses
- **Purpose:** Track vehicle maintenance, fuel, insurance, and operational costs with category/monthly analytics.
- **Main files:** `Backend/src/controllers/expenseController.js`, `Backend/src/routes/expenseRoutes.js`, `Backend/src/models/Expense.js`, `Frontend/src/pages/expenses/ExpenseTrackingPage.tsx`.
- **Inputs:** `vehicleId`, `category`, `title`, `amount`, `expenseDate`, `vendor`, `paymentMethod`, `notes`.
- **Processing:** Isolates owner expenses (`garageId: null`, owned vehicles) from garage operational expenses (`garageId: req.user._id`); supports summary aggregation per `vehicleId` (`totalExpense`, `serviceExpenseTotal`, `manualExpenseTotal`, `categoryBreakdown`, `monthlyBreakdown`). Service-linked expenses cannot be manually deleted directly.
- **Outputs:** Expense list, summary analytics object, mutated expense record.
- **Database collections:** `expenses`, `vehicles`.
- **Relevant endpoints:** `POST/GET /api/expenses`, `GET/PATCH/DELETE /api/expenses/:id`, `GET /api/expenses/summary`, `GET /api/expenses/summary/:vehicleId`, `/api/vehicles/:vehicleId/expenses`.
- **Allowed roles:** `owner`, active `garage` (own garage expenses), `admin`.

---

## 17. Documents
- **Purpose:** Secure storage and retrieval of private vehicle compliance certificates and invoices.
- **Main files:** `Backend/src/controllers/documentController.js`, `Backend/src/routes/documentRoutes.js`, `Backend/src/middlewares/documentUpload.js`, `Backend/src/models/VehicleDocument.js`, `Frontend/src/pages/vehicles/VehicleDocumentsPage.tsx`.
- **Inputs:** Multipart field `document` (PDF/JPG/PNG, max 10 MB, magic-byte checked), `documentType`, `title`, `description`, `issueDate`, `expiryDate`, `provider`, `notes`.
- **Processing:** Rejects client-supplied `fileName`/`fileUrl`/disk paths on create and PATCH (preventing IDOR). Stores canonical authorized URL `/api/documents/:id/file`. Synchronizes `expiryDate` onto `Vehicle.insuranceExpiryDate`, `revenueLicenseExpiryDate`, or `emissionTestExpiryDate` when compliance documents are uploaded. Deletes files safely within `uploads/documents`.
- **Outputs:** Document metadata JSON; authenticated file stream on download routes.
- **Database collections:** `vehicledocuments`, `vehicles`, `auditlogs`.
- **Relevant endpoints:** `POST/GET /api/documents`, `POST/GET /api/vehicles/:vehicleId/documents`, `GET/PATCH/DELETE /api/documents/:id`, `GET /api/documents/:id/file`, `GET /api/documents/files/:filename`.
- **Allowed roles:** `owner`, active `garage`, `admin`.

---

## 18–19. Quotations & Invoices
- **Purpose:** Enable garages to issue itemized quotations for owner approval and structured service invoices.
- **Main files:** `Backend/src/controllers/garageController.js`, `Backend/src/controllers/vehicleController.js`, `Backend/src/models/Quotation.js`, `Backend/src/models/GarageInvoice.js`, `Frontend/src/pages/garage/GenerateQuotationPage.tsx`, `Frontend/src/pages/garage/InvoiceGeneratorPage.tsx`.
- **Inputs:** `vehicleId`, line `items`, labour/parts/tax/discount, `totalAmount`, `validUntil` (quotations), structured service metadata (`serviceDate`, `mileage`, `serviceType`, `workPerformed`, `partsReplaced`, `technicianName`) for invoices.
- **Processing:** Garages cannot self-accept/decline quotations (restricted to `draft`/`sent`/`cancelled`/`expired`); owners can only set `accepted` or `declined` on their own vehicles. Sending quotations (`status !== 'draft'`) and creating invoices trigger owner in-app notifications + emails; owner accept/decline triggers garage notification + email + audit log.
- **Outputs:** Quotation and Invoice documents with server-generated numbers (`QT-...`, `INV-...`).
- **Database collections:** `quotations`, `garageinvoices`, `notifications`, `auditlogs`.
- **Relevant endpoints:** `POST/GET /api/garage/quotations`, `PATCH/PUT /api/garage/quotations/:id/status`, `GET /api/vehicles/:id/quotations`, `PATCH/PUT /api/vehicles/quotations/:id/status`, `POST/GET /api/garage/invoices`.
- **Allowed roles:** Active `garage` (create/manage own), `owner` (view & accept/decline own vehicle quotations), `admin`.

---

## 20. QR Service Import
- **Purpose:** Allow verified garages to issue a scannable QR/deep-link from an invoice so the vehicle owner can preview and confirm import into verified Service History.
- **Main files:** `Backend/src/controllers/serviceImportController.js`, `Backend/src/routes/serviceImportRoutes.js`, `Backend/src/models/ServiceImportToken.js`, `Backend/src/utils/serviceImportToken.js`, `Frontend/src/components/modals/ScanServiceQrModal.tsx`, `Frontend/src/services/serviceImportService.ts`.
- **Inputs:** `invoiceId` (Garage token creation), opaque `token` (Owner preview/confirm).
- **Processing:** Generates 32-byte hex raw token, stores only SHA-256 `tokenHash`, revokes prior active tokens for the same invoice. Owner preview verifies vehicle ownership and active garage status. Confirm atomically marks token `imported`, links existing `ServiceRecord` (`alreadyLinked: true`) or creates a new verified `ServiceRecord` (`alreadyLinked: false`), updates `Vehicle` mileage/lastServiceDate monotonically, syncs `Expense` duplicate-safely, logs audit event, and notifies/emails the garage (never exposing raw token).
- **Outputs:** Raw token + `expiresAt` (create), structured preview payload (preview), `{ success, alreadyLinked, serviceRecord }` (confirm).
- **Database collections:** `serviceimporttokens`, `garageinvoices`, `servicerecords`, `vehicles`, `expenses`, `notifications`, `auditlogs`.
- **Relevant endpoints:** `POST /api/service-import/tokens`, `GET /api/service-import/preview/:token`, `POST /api/service-import/confirm`.
- **Allowed roles:** Active `garage` (`POST /tokens`), `owner` (`GET /preview/:token`, `POST /confirm`).

---

## 21. Ownership Transfer
- **Purpose:** Transfer legal digital passport ownership between verified Owner accounts with privacy protection and clean share-link revocation.
- **Main files:** `Backend/src/controllers/transferController.js`, `Backend/src/routes/transferRoutes.js`, `Backend/src/models/TransferRequest.js`, `Frontend/src/pages/vehicles/TransferVehiclePage.tsx`.
- **Inputs:** `vehicleId`, `recipientEmail`, optional `recipientName`, `transferReason`, `message`, `notes`.
- **Processing:** Prevents self-transfer, duplicate pending transfers (`409`), and non-owner/inactive recipients. Masks unaccepted recipient PII. On acceptance, updates `Vehicle.ownerId`, `VehicleDocument.ownerId`, `Expense.ownerId`, and revokes all active `ShareLink` records (using Mongoose transaction with safe sequential fallback). Dispatches in-app notifications + emails across request, accept, reject, and cancel.
- **Outputs:** Privacy-sanitized transfer requests and updated vehicle ownership.
- **Database collections:** `transferrequests`, `vehicles`, `vehicledocuments`, `expenses`, `sharelinks`, `notifications`, `auditlogs`.
- **Relevant endpoints:** `POST /api/transfers`, `GET /api/transfers/outgoing`, `GET /api/transfers/incoming`, `GET /api/transfers/:id`, `PATCH /api/transfers/:id/accept`, `PATCH /api/transfers/:id/reject`, `PATCH /api/transfers/:id/cancel`.
- **Allowed roles:** `owner` (sender/recipient as authorized).

---

## 22–24. Notifications, Preferences & Gmail SMTP Email
- **Purpose:** Deliver real-time MongoDB in-app alerts, automated compliance expiry reminders, and branded SMTP emails.
- **Main files:** `Backend/src/controllers/notificationController.js`, `Backend/src/services/notificationService.js`, `Backend/src/services/emailService.js`, `Backend/src/routes/notificationRoutes.js`, `Backend/src/models/Notification.js`, `Frontend/src/pages/notifications/*`, `Frontend/src/pages/garage/GarageNotificationsPage.tsx`, `Frontend/src/pages/admin/AdminNotificationsPage.tsx`.
- **Processing:** Evaluates 8 persisted user preferences (`inAppNotifications`, `serviceReminders`, `documentExpiryAlerts`, `emailNotifications`, `serviceEmails`, `documentExpiryEmails`, `quotationEmails`, `transferEmails`), enforces non-mutable critical alerts, deduplicates document expiry reminders per reminder window (`dedupKey` + `emailSentAt`), and isolates SMTP errors.
- **Database collections:** `notifications`, `users`, `vehicles`.
- **Relevant endpoints:** `/api/notifications`, `/api/notifications/unread-count`, `/api/notifications/mark-all-read`, `/api/notifications/settings`, `/api/notifications/drafts`, `/api/notifications/:id/{read,unread,dismiss}`.
- **Allowed roles:** Authenticated `owner`, `garage`, `admin` (manual creation & drafts owner-scoped).

---

## 25. Secure Sharing
- **Purpose:** Share verified vehicle records via expiring, revocable links and QR codes without exposing private owner contact information.
- **Main files:** `Backend/src/controllers/shareLinkController.js`, `Backend/src/routes/shareLinkRoutes.js`, `Backend/src/models/ShareLink.js`, `Frontend/src/pages/sharing/*`.
- **Processing:** Stores SHA-256 `tokenHash`, returns raw token once, validates expiration and `maxViews`, filters sections (`full`, `limited`, `selected` with `services`/`documents`), strips owner PII, and logs views/revocations to `AuditLog`.
- **Database collections:** `sharelinks`, `vehicles`, `servicerecords`, `vehicledocuments`, `auditlogs`.
- **Relevant endpoints:** `POST/GET /api/share-links`, `GET/DELETE /api/share-links/:id`, `PATCH /api/share-links/:id/revoke`, `GET /api/share-links/public/:token`.
- **Allowed roles:** `owner` (management), Public (rate-limited `GET /public/:token`).

---

## 26–28. Audit Logs, Admin Operations & Garage Operations
- **Admin Module (`adminController.js`, `adminRoutes.js`):** Platform stats, garage listing/approval/status updates (persisting real `rejectionReason`), user listing with strict query validation, user creation, status/role updates (self-lockout protection), user deletion, user analytics, audit logs, and dev-only seed route (`NODE_ENV !== 'production'`).
- **Garage Module (`garageController.js`, `garageRoutes.js`):** Strictly `garageId === req.user._id` scoped dashboard KPIs, service records, customer vehicles (3 batched queries — no N+1 or platform-wide scan), quotations, invoices, garage expenses, documents, share links, audit logs, and garage profile.

---

## 29–33. File Uploads, Error Handling, DB Retry, CORS & Security Controls
- **File Uploads (`uploadSecurity.js`, `documentUpload.js`, `vehicleUpload.js`, `serviceRoutes.js`, `authRoutes.js`):** UUID filenames (never trusting `originalname`), MIME + extension allowlist, file size limits (5 MB images, 10 MB documents), magic-byte signature validation (`validateFileSignature`), path-traversal rejection (`resolveSafeStoredFilePath`), and safe deletion (`safeUnlink`).
- **Error Handling (`config/security.js`):** `globalErrorHandler` strips stack traces and internal paths/Mongo URIs in production, maps Mongoose buffering timeouts to `503`, oversized payloads to `413`, and malformed JSON to `400`.
- **Database Connection & Retry (`config/db.js`):** `connectDB()` connects with `serverSelectionTimeoutMS: 20000`, `connectTimeoutMS: 20000`, and up to 3 bounded attempts (2s backoff) without logging `MONGO_URI`.
- **CORS (`config/security.js`):** Explicit origin allowlist from `FRONTEND_URL`/`FRONTEND_URLS` (plus local Vite dev ports in development only); wildcard `*` rejected when credentials are enabled.
- **Security Controls:** Baseline HTTP security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, production `HSTS`), fixed-window rate limiters (`generalApiRateLimiter`, `authLoginRateLimiter`, `passwordRecoveryRateLimiter`, `publicEndpointRateLimiter`), and regex escaping on all search filters.
