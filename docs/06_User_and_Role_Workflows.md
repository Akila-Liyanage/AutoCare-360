# 06 — User & Role Workflows

This guide documents end-to-end operational workflows for **Vehicle Owners**, **Verified Garages**, and **System Administrators**, grounded in the live controllers, routes, models, notifications, and email hooks.

---

## 1. Vehicle Owner Workflows

### 1.1 Registration, Login & Profile
- **Actor:** Vehicle Owner (`owner`)
- **Preconditions:** Unauthenticated user with valid email and password (>= 8 chars).
- **Steps:** Register via `/register` → sign in via `/login` → hydrate session → view/edit profile & avatar (`/profile`, `/profile/edit`).
- **API Calls:** `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, `PATCH /api/auth/profile`, `POST /api/auth/profile/image`.
- **Database Changes:** Creates `User` (`role: 'owner'`, `status: 'active'`); updates profile fields/image filename.
- **Notifications / Emails:** None (password recovery uses `sendResetCodeEmail`).
- **Expected Final State:** Authenticated Owner redirected to `/vehicles`; JWT synced across tabs via `AuthContext`.

### 1.2 Add Vehicle, Digital Vehicle Passport & Health Score
- **Actor:** Vehicle Owner (`owner`)
- **Preconditions:** Authenticated active Owner; unique 17-character VIN (excluding `I`, `O`, `Q`).
- **Steps:** Open `/vehicles/add` → submit vehicle details & optional photo → view `/vehicles` → open `/vehicles/:id` Digital Vehicle Passport → inspect health score & audit trail.
- **API Calls:** `POST /api/vehicles`, `GET /api/vehicles`, `GET /api/vehicles/:id`, `PATCH /api/vehicles/:id`, `GET /api/vehicles/:id/health-score`, `GET /api/vehicles/:id/audit-logs`.
- **Database Changes:** Creates/updates `Vehicle` bound to `ownerId: req.user._id`.
- **Notifications / Emails:** None.
- **Expected Final State:** Vehicle appears solely in Owner's garage list; trust score (`0–100`) and compliance cards reflect real DB records.

### 1.3 Upload Compliance Documents & Automated Expiry Reminders
- **Actor:** Vehicle Owner (`owner`)
- **Preconditions:** Authenticated Owner of target vehicle; valid PDF/JPG/PNG file (<= 10 MB).
- **Steps:** Open `/vehicles/:id/documents` → upload Insurance, Revenue Licence, or Emission Test PDF with `expiryDate` → open `/notifications`.
- **API Calls:** `POST /api/vehicles/:vehicleId/documents` (multipart `document`), `GET /api/vehicles/:vehicleId/documents`, `GET /api/documents/:id/file`, `GET /api/notifications`.
- **Database Changes:** Creates `VehicleDocument` (canonical `fileUrl: /api/documents/:id/file`), logs `DOCUMENT_UPLOADED` in `AuditLog`, syncs compliance `expiryDate` onto `Vehicle`, and generates deduplicated `Notification` (`dedupKey`, `emailSentAt`) when expiry is <= 30 days.
- **Notification Generated:** `insurance_expiry`, `revenue_license_expiry`, or `emission_test_expiry` (once per reminder window).
- **Email Generated:** `sendDocumentExpiryEmail` (if `emailNotifications && documentExpiryEmails`, once per reminder window).
- **Expected Final State:** Private file downloadable only via authenticated request; single deduplicated reminder created and emailed without spam on subsequent refreshes.

### 1.4 Owner Manual Service & Viewing Garage Service History
- **Actor:** Vehicle Owner (`owner`)
- **Preconditions:** Authenticated Owner with at least one vehicle.
- **Steps:** Open `/service-history` → view verified Garage records & self-reported records → submit manual entry modal.
- **API Calls:** `GET /api/services?vehicleId=<id>`, `POST /api/services/vehicle/manual-entry`, `PATCH /api/services/:id` (self-reported only).
- **Database Changes:** Creates `ServiceRecord` (`recordSource: 'self_reported'`, `verificationStatus: 'self_reported'`), auto-syncs `Expense` if `totalCost > 0`, updates `Vehicle.currentMileage` monotonically.
- **Notification Generated:** `Service Record Logged` (if `inAppNotifications && serviceReminders`).
- **Email Generated:** None for owner's own manual entry (service emails fire for Garage-created verified records).
- **Expected Final State:** Record appears clearly tagged as `self_reported`; Garages cannot view or edit it.

### 1.5 Expenses
- **Actor:** Vehicle Owner (`owner`)
- **Preconditions:** Authenticated Owner with owned vehicle.
- **Steps:** Open `/expenses` → add manual expense (Fuel, Insurance, Maintenance, etc.) → edit/delete manual entry → inspect vehicle summary charts.
- **API Calls:** `POST /api/expenses`, `GET /api/expenses?vehicleId=<id>`, `GET /api/expenses/summary?vehicleId=<id>`, `PATCH /api/expenses/:id`, `DELETE /api/expenses/:id`.
- **Database Changes:** Creates/updates/deletes manual `Expense` (`garageId: null`, `ownerId: req.user._id`).
- **Notifications / Emails:** None.
- **Expected Final State:** Vehicle totals accurately combine manual and service-linked expenses.

### 1.6 Quotation Review (Accept / Decline)
- **Actor:** Vehicle Owner (`owner`)
- **Preconditions:** Garage has sent a quotation (`status: 'sent'`) for Owner's vehicle.
- **Steps:** Receive quotation alert → open `/vehicles/:id` → review quotation items & total → click Accept or Decline.
- **API Calls:** `GET /api/vehicles/:id/quotations`, `PATCH /api/vehicles/quotations/:id/status` (`{ status: 'accepted' | 'declined' }`).
- **Database Changes:** Updates `Quotation.status`; appends `QUOTATION_ACCEPTED_BY_OWNER` or `QUOTATION_DECLINED_BY_OWNER` to `AuditLog`.
- **Notification Generated:** Garage receives in-app `quotation` notification (`Quotation Accepted/Declined by Customer`).
- **Email Generated:** Garage receives `sendQuotationStatusEmail` (if `emailNotifications && quotationEmails`).
- **Expected Final State:** Quotation status locked to Owner's decision; Garage immediately notified.

### 1.7 Service Bill QR Import
- **Actor:** Vehicle Owner (`owner`)
- **Preconditions:** Active Garage generated a Service Import QR/token for an invoice belonging to Owner's vehicle.
- **Steps:** Open `/service-history` → click Scan Service QR (or open QR deep-link) → inspect verified preview → click Confirm (`Add to My Service History` / `Link Existing Service Record`).
- **API Calls:** `GET /api/service-import/preview/:token`, `POST /api/service-import/confirm`.
- **Database Changes:** Atomically marks `ServiceImportToken.status = 'imported'`; creates or links verified `ServiceRecord` (`invoiceId` 1:1 unique); updates `Vehicle` mileage/lastServiceDate monotonically; creates duplicate-safe `Expense`; logs `SERVICE_RECORD_IMPORTED_VIA_QR`.
- **Notification Generated:** Garage receives `service_import` in-app notification.
- **Email Generated:** Garage receives `sendServiceImportConfirmedEmail` (never includes raw token).
- **Expected Final State:** Verified record appears immediately in Service History; token replay returns `409`.

### 1.8 Secure Sharing (Link & QR)
- **Actor:** Vehicle Owner (`owner`)
- **Preconditions:** Authenticated Owner with owned vehicle.
- **Steps:** Open `/sharing/secure-link` or `/sharing/qr` → choose permission level (`full`, `limited`, `selected`), allowed sections (`services`, `documents`), and future `expiresAt` → copy link or display QR → revoke when done.
- **API Calls:** `POST /api/share-links`, `GET /api/share-links`, `GET /api/share-links/public/:token` (Buyer), `PATCH /api/share-links/:id/revoke`.
- **Database Changes:** Persists `ShareLink` with SHA-256 `tokenHash`; increments `viewCount` on public views; marks `revoked` on revoke; logs `AuditLog`.
- **Notifications / Emails:** None.
- **Expected Final State:** Public buyer sees only permitted non-PII data until expiry or revocation (`403`/`410` afterward).

### 1.9 Ownership Transfer
- **Actor:** Current Owner (`owner`) & Recipient Owner (`owner`)
- **Preconditions:** Both active `owner` accounts (recipient may register later if email not yet registered); no duplicate pending transfer for the vehicle.
- **Steps:** Open `/vehicles/:id/transfer` → submit recipient email → recipient views incoming transfer → accepts, rejects, or sender cancels.
- **API Calls:** `POST /api/transfers`, `GET /api/transfers/outgoing`, `GET /api/transfers/incoming`, `PATCH /api/transfers/:id/accept`, `PATCH /api/transfers/:id/reject`, `PATCH /api/transfers/:id/cancel`.
- **Database Changes:** Creates/updates `TransferRequest`; on **Accept**, transfers `Vehicle.ownerId`, `VehicleDocument.ownerId`, `Expense.ownerId` to recipient and revokes all active `ShareLink` records; logs `TRANSFER_INITIATED` / `TRANSFER_COMPLETED`.
- **Notification Generated:** Receiver (on request & cancel) and Sender (on accept & reject) receive `transfer` in-app notifications.
- **Email Generated:** `sendTransferRequestEmail` (on request) and `sendTransferStatusEmail` (on accept/reject/cancel) if `transferEmails` enabled.
- **Expected Final State:** Ownership changes **only** upon acceptance; former owner loses access (`403`) and prior share links become invalid.

### 1.10 Notifications & Preferences
- **Actor:** Vehicle Owner (`owner`)
- **Steps:** View bell unread badge → open `/notifications` → filter by status/type/priority → mark read/unread/all-read → configure `/notifications/settings`.
- **API Calls:** `GET /api/notifications/unread-count`, `GET /api/notifications`, `PATCH /api/notifications/:id/read`, `PATCH /api/notifications/mark-all-read`, `GET/PATCH /api/notifications/settings`.
- **Database Changes:** Updates `Notification.status`/`readAt` and `User.notificationPreferences`.

---

## 2. Verified Garage Workflows

### 2.1 Registration, Pending Review & Admin Activation
- **Actor:** Garage Partner (`garage`)
- **Steps:** Register via `/register` with `role: 'garage'`, `workshopName`, `businessRegNumber`, `accreditationNumber` → account starts `pending` → redirected to `/garage/verification-pending` (all `/api/garage/*` endpoints blocked with `403`) → wait for Admin approval → sign in to `/garage/dashboard`.
- **API Calls:** `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/garage/dashboard-stats`.
- **Notification & Email Generated (upon Admin decision):** Mandatory `garage_verification` in-app notification + `sendGarageApprovedEmail` (or `sendGarageRejectedEmail`).

### 2.2 Dashboard, Customer Vehicles & Verified Service Record
- **Actor:** Active Verified Garage (`garage`, `status: 'active'`)
- **Steps:** View `/garage/dashboard` KPIs → browse `/garage/vehicles` (strictly vehicles serviced, quoted, or invoiced by this garage) or look up a vehicle by plate/VIN → open `/garage/maintenance/new` → upload optional invoice/photos → submit verified service record.
- **API Calls:** `GET /api/garage/dashboard-stats`, `GET /api/garage/customer-vehicles`, `GET /api/vehicles/lookup`, `POST /api/services/upload`, `POST /api/services`, `GET /api/garage/my-records`.
- **Database Changes:** Creates verified `ServiceRecord` (`garageId: req.user._id`), updates `Vehicle.currentMileage`/`lastServiceDate`, auto-syncs `Expense`, creates `GarageInvoice` and `VehicleDocument` (if uploaded).
- **Notification & Email Generated:** Owner receives `New Certified Service Record` in-app notification + `sendServiceNotificationEmail` (no auth-bypassing attachment URLs).

### 2.3 Quotations, Invoices & Service Import QR Generation
- **Actor:** Active Verified Garage (`garage`, `status: 'active'`)
- **Steps:** Open `/garage/quotations` → select vehicle → create & send quotation (`status: 'sent'`); open `/garage/invoices` → create itemized invoice with structured service fields → click Generate Service QR → display QR to Owner.
- **API Calls:** `POST /api/garage/quotations`, `GET /api/garage/quotations`, `POST /api/garage/invoices`, `GET /api/garage/invoices`, `POST /api/service-import/tokens`.
- **Database Changes:** Persists `Quotation`, `GarageInvoice`, `ServiceImportToken` (hashed only), and `AuditLog`.
- **Notification & Email Generated:** Owner receives `quotation` / `invoice` in-app notification + `sendQuotationEmail` / `sendInvoiceEmail`.

### 2.4 Garage Expenses, Documents, Notifications & Profile
- **Actor:** Active Verified Garage (`garage`, `status: 'active'`)
- **API Calls:** `POST/GET /api/garage/expenses`, `GET /api/garage/documents`, `GET /api/garage/audit-logs`, `GET /api/notifications`, `GET/PUT /api/garage/profile`.
- **Expected Final State:** Strict `garageId === req.user._id` tenant isolation across all garage screens.

---

## 3. System Administrator Workflows

### 3.1 Admin Login, Dashboard & User Management
- **Actor:** System Administrator (`admin`)
- **Steps:** Sign in via `/login` → redirected to `/admin/dashboard` → review platform KPIs → manage users on `/admin/users` (search, role/status filter, create user, change role, suspend/reactivate, delete with self-protection).
- **API Calls:** `POST /api/auth/login`, `GET /api/admin/stats`, `GET /api/admin/users`, `GET /api/admin/user-analytics`, `POST /api/admin/users`, `PATCH /api/admin/users/:id/status`, `PATCH /api/admin/users/:id/role`, `DELETE /api/admin/users/:id`.
- **Database Changes:** Mutates `User`, appends `ADMIN_*` records to `AuditLog`.
- **Notification & Email Generated:** On `status` change (`suspended` / `active`), target user receives mandatory critical `account_status` in-app notification + `sendAccountStatusEmail` (cannot be muted).

### 3.2 Garage Verification (Approve / Reject) & System Audit Logs
- **Actor:** System Administrator (`admin`)
- **Steps:** Open `/admin/garages` → inspect pending garage details (`/admin/garages/:id`) → approve or reject with real `rejectionReason` → inspect `/admin/notifications` & audit trail.
- **API Calls:** `GET /api/admin/garages?status=pending`, `PATCH /api/admin/garages/:id/verify`, `PATCH /api/admin/garages/:id/status`, `GET /api/admin/audit-logs`.
- **Database Changes:** Updates `User.status`, `verifiedAt`, or `rejectionReason`; logs `ADMIN_VERIFY_GARAGE` / `ADMIN_UPDATE_GARAGE_STATUS`.
- **Notification & Email Generated:** Mandatory `garage_verification` in-app notification (`"Garage account approved"` or rejection/suspension notice with real `rejectionReason`) + `sendGarageApprovedEmail` / `sendGarageRejectedEmail`.
