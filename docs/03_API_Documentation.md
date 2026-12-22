# 03 — Complete API Documentation

Base URL (local development): `http://localhost:5000`  
All authenticated requests use header: `Authorization: Bearer <jwt_token>`  
All `/api/*` routes return HTTP `503` if MongoDB is disconnected (`readyState !== 1`).

---

## 1. System / Health

### `GET /`
- **Authentication:** None (Public)
- **Allowed Roles:** Public
- **Purpose:** Verify API availability and MongoDB connection status.
- **Success Status:** `200 OK`
- **Success Example (Development):**
  ```json
  {
    "status": "ok",
    "service": "AutoCare 360 Backend API",
    "database": "connected",
    "readyState": 1,
    "host": "<cluster-host>",
    "name": "autocare360"
  }
  ```
- **Notes:** In `NODE_ENV=production`, `readyState`, `host`, and `name` are omitted.

---

## 2. Authentication (`/api/auth`)

| Method | Path | Auth | Roles | Purpose | Rate Limited |
|---|---|---|---|---|---|
| `POST` | `/api/auth/register` | Public | Public | Register `owner` (active) or `garage` (starts `pending`) account | `authLoginRateLimiter` |
| `POST` | `/api/auth/login` | Public | Public | Authenticate email + password and issue JWT | `authLoginRateLimiter` |
| `GET` | `/api/auth/me` | JWT | `owner`, `garage`, `admin` | Hydrate authenticated user profile | General |
| `POST` | `/api/auth/forgot-password` | Public | Public | Issue 6-digit recovery code (stored SHA-256 hashed) | `passwordRecoveryRateLimiter` |
| `POST` | `/api/auth/verify-code` | Public | Public | Verify 6-digit OTP (max 5 attempts) and issue one-time reset token | `passwordRecoveryRateLimiter` |
| `POST` | `/api/auth/resend-code` | Public | Public | Re-issue 6-digit recovery code (uniform HTTP 200) | `passwordRecoveryRateLimiter` |
| `POST` | `/api/auth/reset-password` | Public | Public | Reset password with one-time token & increment `tokenVersion` | `passwordRecoveryRateLimiter` |

- **Register Request Body:** `{ fullName, email, phone, password, role ("owner"|"garage"), displayName?, workshopName?, businessRegNumber?, accreditationNumber?, city?, country? }` (`admin` self-registration blocked).
- **Login Request Body:** `{ email, password }`. Success `200`: `{ success: true, data: { token: "<jwt>", user: { ... } } }`.
- **Forgot / Resend Password:** Always returns uniform `200` `{ "success": true, "message": "If an account exists for this email, a reset code has been sent." }` (production never leaks account existence or `devCode`).
- **Common Errors:** `400` validation/invalid OTP, `401` invalid credentials or invalidated JWT, `403` suspended account, `409` duplicate email, `429` rate limit exceeded.
- **Database Entities:** `User`, `PasswordReset`.

---

## 3. Profile (`/api/auth`)

| Method | Path | Auth | Roles | Purpose |
|---|---|---|---|---|
| `PATCH` | `/api/auth/profile` | JWT | `owner`, `garage`, `admin` | Update allowed profile fields (`fullName`, `displayName`, `phone`, `city`, `country`, `preferredLanguage`, `timezone`, `workshopName`, etc.) |
| `POST` | `/api/auth/profile/image` | JWT | `owner`, `garage`, `admin` | Upload profile avatar (`profileImage`, `image`, or `avatar` multipart field; JPG/PNG/WEBP, max 5 MB) |
| `POST` | `/api/auth/profile-image` | JWT | `owner`, `garage`, `admin` | Alias for profile image upload |
| `GET` | `/api/auth/profile-image/:filename` | Public | Public | Serve validated profile image file safely |

- **Common Errors:** `400` invalid MIME/magic bytes/path, `401` unauthenticated, `413` file > 5 MB.
- **Database Entities:** `User`.

---

## 4. Vehicles (`/api/vehicles`)

| Method | Path | Auth | Roles | Purpose |
|---|---|---|---|---|
| `GET` | `/api/vehicles/images/:filename` | Public | Public | Serve uploaded vehicle image with path-traversal protection |
| `GET` | `/api/vehicles/public-search` | Public | Public | Rate-limited non-PII vehicle summary lookup by plate/VIN |
| `POST` | `/api/vehicles/upload-image` | JWT | `owner` | Upload vehicle photo (multipart JPG/PNG/WEBP, max 5 MB) |
| `POST` | `/api/vehicles/:id/image` | JWT | `owner` | Upload/replace photo for owned vehicle |
| `GET` | `/api/vehicles/lookup` | JWT | `owner`, active `garage`, `admin` | Lookup vehicle by `registrationNumber` or `vin` query |
| `POST` | `/api/vehicles` | JWT | `owner` | Create Vehicle Digital Passport (supports JSON or multipart with photo) |
| `GET` | `/api/vehicles` | JWT | `owner` | List vehicles owned by authenticated owner |
| `GET` | `/api/vehicles/:id` | JWT | `owner`, active `garage`, `admin` | Get single vehicle detail (owner-isolated; garage PII minimized) |
| `PATCH` | `/api/vehicles/:id` | JWT | `owner` | Update owned vehicle fields/compliance dates |

- **Create Vehicle Request Body:** `{ registrationNumber, vin (17-char alphanumeric no I/O/Q), vehicleType, manufacturer, model, manufacturingYear, currentMileage, fuelType?, transmission?, color?, engineNumber?, registrationJurisdiction?, insuranceExpiryDate?, insuranceCompany?, revenueLicenseExpiryDate?, emissionTestExpiryDate?, emissionTestCompany? }`.
- **Success Status:** `201 Created` (`POST`), `200 OK` (`GET`/`PATCH`).
- **Common Errors:** `400` invalid VIN/year/mileage, `403` non-owner or inactive garage, `404` vehicle not found, `409` duplicate VIN.
- **Database Entities:** `Vehicle`, `AuditLog`.

---

## 5. Vehicle Health (`/api/vehicles/:id/health-score`)

### `GET /api/vehicles/:id/health-score`
- **Authentication:** JWT | **Allowed Roles:** `owner` (own vehicle), active `garage` (related vehicle only), `admin`
- **Path Parameters:** `id` (Vehicle ObjectId)
- **Purpose:** Compute algorithmic Vehicle Trust Score (`0–100`) and diagnostic checks from real service chronology, verified ratio, and valid documents.
- **Success Status:** `200 OK` (`{ success: true, data: { trustScore, checks, ... } }`)
- **Common Errors:** `400` invalid ID, `403` unauthorized tenant/unrelated garage, `404` vehicle not found.
- **Database Entities:** `Vehicle`, `ServiceRecord`, `VehicleDocument`, `Quotation`, `GarageInvoice`.

---

## 6. Vehicle Audit Logs (`/api/vehicles/:id/audit-logs`)

### `GET /api/vehicles/:id/audit-logs`
- **Authentication:** JWT | **Allowed Roles:** `owner` (own vehicle), `admin`
- **Path Parameters:** `id` (Vehicle ObjectId)
- **Purpose:** Retrieve chronological audit events recorded for a vehicle.
- **Success Status:** `200 OK` (`{ success: true, data: { logs: [...] } }`)
- **Database Entities:** `AuditLog`, `Vehicle`.

---

## 7. Services (`/api/services` & `/api/vehicles/:vehicleId/services`)

| Method | Path | Auth | Roles | Purpose |
|---|---|---|---|---|
| `POST` | `/api/services/upload` | JWT | `owner`, active `garage`, `admin` | Upload service invoice PDF & component photos (multipart, max 10 files, 10 MB each) |
| `POST` | `/api/services/vehicle/manual-entry` | JWT | `owner`, active `garage`, `admin` | Create service record (owner creates `self_reported`) |
| `POST` | `/api/services` | JWT | `owner`, active `garage`, `admin` | Create service record (`verified_garage` for active garage; auto-syncs `Expense`, `Notification`, email, optional `GarageInvoice`/`VehicleDocument`) |
| `GET` | `/api/services` | JWT | `owner`, active `garage`, `admin` | List records by `vehicleId` query/param (`owner` sees all for own vehicle; `garage` sees strictly `garageId === req.user._id`) |
| `GET` | `/api/services/:id` | JWT | `owner`, active `garage`, `admin` | Fetch single service record (tenant-isolated) |
| `PATCH` | `/api/services/:id` | JWT | `owner`, active `garage`, `admin` | Update permitted record fields (garage: own verified only; owner: own self-reported only) |

- **Create Body:** `{ vehicleId, serviceDate, mileage, serviceType, workPerformed, partsReplaced?, labourCost?, partsCost?, totalCost?, technicianName?, garageName?, invoiceUrl?, serviceImages?, notes? }`.
- **Success Example (`GET /api/services?vehicleId=<id>`):** `{ success: true, count: 2, data: { records: [...] } }`.
- **Database Entities:** `ServiceRecord`, `Vehicle`, `Expense`, `GarageInvoice`, `VehicleDocument`, `Notification`, `AuditLog`.

---

## 8. Expenses (`/api/expenses` & `/api/vehicles/:vehicleId/expenses`)

| Method | Path | Auth | Roles | Purpose |
|---|---|---|---|---|
| `GET` | `/api/expenses/summary` | JWT | `owner`, active `garage`, `admin` | Vehicle expense summary (requires `?vehicleId=<id>`) |
| `GET` | `/api/expenses/summary/:vehicleId` | JWT | `owner`, active `garage`, `admin` | Vehicle expense summary via path param |
| `POST` | `/api/expenses` | JWT | `owner`, `admin` | Create manual expense for owned vehicle |
| `GET` | `/api/expenses` | JWT | `owner`, active `garage`, `admin` | List expenses (supports `vehicleId`, `category`, date filters; tenant-isolated) |
| `GET` | `/api/expenses/:id` | JWT | `owner`, active `garage`, `admin` | Fetch single expense |
| `PATCH` | `/api/expenses/:id` | JWT | `owner`, active `garage`, `admin` | Update manual expense |
| `DELETE` | `/api/expenses/:id` | JWT | `owner`, active `garage`, `admin` | Delete manual expense (service-linked protected) |

- **Summary Response (`200 OK`):** `{ success: true, data: { summary: { totalExpense, totalExpenses, serviceExpenseTotal, manualExpenseTotal, expenseCount, categoryBreakdown, monthlyBreakdown } } }`.
- **Database Entities:** `Expense`, `Vehicle`.

---

## 9. Documents (`/api/documents` & `/api/vehicles/:vehicleId/documents`)

| Method | Path | Auth | Roles | Purpose |
|---|---|---|---|---|
| `POST` | `/api/documents` (or `/api/vehicles/:vehicleId/documents`) | JWT | `owner`, active `garage`, `admin` | Upload private vehicle document (multipart field `document` required; PDF/JPG/PNG, max 10 MB; syncs compliance expiry to `Vehicle`) |
| `GET` | `/api/documents` (or `/api/vehicles/:vehicleId/documents`) | JWT | `owner`, active `garage`, `admin` | List documents for authorized vehicle |
| `GET` | `/api/documents/:id` | JWT | `owner`, active `garage`, `admin` | Get single document metadata |
| `PATCH` | `/api/documents/:id` | JWT | `owner`, active `garage`, `admin` | Update safe metadata only (file references/ownership immutable) |
| `DELETE` | `/api/documents/:id` | JWT | `owner`, active `garage`, `admin` | Delete document record and safely unlink stored file |
| `GET` | `/api/documents/:id/file` | JWT | `owner`, active `garage`, `admin` | Authorized private file download/view by document ID |
| `GET` | `/api/documents/files/:filename` | JWT | `owner`, active `garage`, `admin` | Authorized private file download/view by stored filename |

- **Multipart Fields (`POST`):** `document` (file, required), `vehicleId` (if not in path), `documentType`, `title`, `description?`, `issueDate?`, `expiryDate?`, `provider?`, `notes?`.
- **Common Errors:** `400` missing file or forged `fileName`/`fileUrl`, `401` unauthenticated, `403` cross-tenant access, `413` > 10 MB.
- **Database Entities:** `VehicleDocument`, `Vehicle`, `AuditLog`.

---

## 10. Notifications (`/api/notifications`)

| Method | Path | Auth | Roles | Purpose |
|---|---|---|---|---|
| `GET` | `/api/notifications/unread-count` | JWT | All authenticated | Return count of active unread notifications |
| `PATCH` | `/api/notifications/mark-all-read` | JWT | All authenticated | Mark all unread inbox notifications as read |
| `POST` | `/api/notifications` | JWT | `owner` | Create manual owner reminder (`source: 'manual'`) |
| `GET` | `/api/notifications` | JWT | All authenticated | Evaluate deduplicated compliance expiry reminders & list inbox (`?status=&priority=&type=&vehicleId=&includeDismissed=`) |
| `GET` | `/api/notifications/:id` | JWT | All authenticated | Get single owned notification |
| `PATCH` | `/api/notifications/:id/read` | JWT | All authenticated | Mark notification read |
| `PATCH` | `/api/notifications/:id/unread` | JWT | All authenticated | Mark notification unread |
| `PATCH` | `/api/notifications/:id/dismiss` | JWT | All authenticated | Dismiss notification |
| `DELETE` | `/api/notifications/:id` | JWT | All authenticated | Delete manual notification only (`403` for system/service alerts) |
| `POST/GET` | `/api/notifications/drafts` | JWT | All authenticated | Create / list creator-owned notification drafts |
| `GET/PATCH/DELETE` | `/api/notifications/drafts/:id` | JWT | All authenticated | Manage single notification draft |

- **Supported Filter `type` Values:** `service`, `quotation`, `invoice`, `service_import`, `transfer`, `garage_verification`, `account_status`, `insurance_expiry`, `revenue_license_expiry`, `emission_test_expiry`, `Service reminder`, `Other message`, `System notice`.
- **Database Entities:** `Notification`, `Vehicle`, `User`.

---

## 11. Notification Settings (`/api/notifications/settings`)

| Method | Path | Auth | Roles | Purpose |
|---|---|---|---|---|
| `GET` | `/api/notifications/settings` | JWT | All authenticated | Retrieve user's 8 persisted in-app & email notification preferences |
| `PATCH` | `/api/notifications/settings` | JWT | All authenticated | Update boolean preferences (rejects unsupported keys such as SMS/Push with `400`) |

- **Canonical Keys:** `inAppNotifications`, `serviceReminders`, `documentExpiryAlerts`, `emailNotifications`, `serviceEmails`, `documentExpiryEmails`, `quotationEmails`, `transferEmails`.
- **Database Entities:** `User`.

---

## 12. Quotations (`/api/garage/quotations` & `/api/vehicles/:id/quotations`)

| Method | Path | Auth | Roles | Purpose |
|---|---|---|---|---|
| `POST` | `/api/garage/quotations` | JWT | active `garage`, `admin` | Create quotation (`draft` or `sent`; `sent` notifies & emails Owner) |
| `GET` | `/api/garage/quotations` | JWT | active `garage`, `admin` | List garage's own quotations (admin sees all) |
| `GET` | `/api/vehicles/:id/quotations` | JWT | `owner`, active `garage`, `admin` | List quotations for a specific vehicle |
| `PATCH` / `PUT` | `/api/vehicles/quotations/:id/status` | JWT | `owner`, active `garage`, `admin` | Update quotation status (`owner`: `accepted`/`declined` only; `garage`: `draft`/`sent`/`cancelled`/`expired` only) |
| `PATCH` / `PUT` | `/api/garage/quotations/:id/status` | JWT | active `garage`, `admin` | Garage status update route (same authorization rules) |

- **Database Entities:** `Quotation`, `Vehicle`, `Notification`, `AuditLog`.

---

## 13. Invoices (`/api/garage/invoices`)

| Method | Path | Auth | Roles | Purpose |
|---|---|---|---|---|
| `POST` | `/api/garage/invoices` | JWT | active `garage`, `admin` | Create standalone or service-linked invoice; notifies & emails Owner |
| `GET` | `/api/garage/invoices` | JWT | active `garage`, `admin` | List invoices created by authenticated garage |

- **Create Body:** `{ vehicleId, serviceRecordId?, serviceDate, mileage, serviceType, workPerformed, partsReplaced?, technicianName?, items?, labourCost?, partsCost?, taxAmount?, discountAmount?, totalAmount, dueDate?, notes? }`.
- **Common Errors:** `400` invalid/negative numbers, `409` `serviceRecordId` already linked to another invoice.
- **Database Entities:** `GarageInvoice`, `Vehicle`, `Notification`, `AuditLog`.

---

## 14. Service Import (`/api/service-import`)

| Method | Path | Auth | Roles | Purpose | Rate Limited |
|---|---|---|---|---|---|
| `POST` | `/api/service-import/tokens` | JWT | active `garage` | Generate opaque one-time import token for garage's own invoice (`expiresAt` default 7d) | General |
| `GET` | `/api/service-import/preview/:token` | JWT | `owner` | Validate token & preview invoice/garage/vehicle details | `publicEndpointRateLimiter` |
| `POST` | `/api/service-import/confirm` | JWT | `owner` | Atomically claim token, create or link verified `ServiceRecord`, sync `Expense`, notify/email Garage | `publicEndpointRateLimiter` |

- **Common Errors:** `400` invalid token/incomplete invoice fields, `403` vehicle not owned by caller or garage inactive, `404` unavailable, `409` already imported, `410` expired or revoked.
- **Database Entities:** `ServiceImportToken`, `GarageInvoice`, `ServiceRecord`, `Vehicle`, `Expense`, `Notification`, `AuditLog`.

---

## 15. Transfers (`/api/transfers`)

| Method | Path | Auth | Roles | Purpose |
|---|---|---|---|---|
| `POST` | `/api/transfers` | JWT | `owner` | Initiate vehicle transfer (`recipientEmail` required; notifies & emails recipient) |
| `GET` | `/api/transfers/outgoing` | JWT | `owner` | List outgoing transfer requests (pre-acceptance recipient PII masked) |
| `GET` | `/api/transfers/incoming` | JWT | Authenticated | List incoming transfer requests addressed to user |
| `GET` | `/api/transfers/:id` | JWT | Sender or Recipient | View single transfer request |
| `PATCH` | `/api/transfers/:id/accept` | JWT | Intended active `owner` | Complete ownership transfer, update `Vehicle`/`VehicleDocument`/`Expense` `ownerId`, revoke active `ShareLink`s, notify/email sender |
| `PATCH` | `/api/transfers/:id/reject` | JWT | Intended recipient | Reject pending transfer & notify/email sender |
| `PATCH` | `/api/transfers/:id/cancel` | JWT | Original sender | Cancel pending transfer & notify/email recipient |

- **Common Errors:** `400` self-transfer / non-owner recipient / non-pending status, `403` unauthorized actor, `409` duplicate pending transfer for same vehicle.
- **Database Entities:** `TransferRequest`, `Vehicle`, `VehicleDocument`, `Expense`, `ShareLink`, `Notification`, `AuditLog`.

---

## 16. Secure Sharing (`/api/share-links`)

| Method | Path | Auth | Roles | Purpose |
|---|---|---|---|---|
| `GET` | `/api/share-links/public/:token` | Public | Public | Rate-limited public buyer view returning only allowed non-PII vehicle/service/document data |
| `POST` | `/api/share-links` | JWT | `owner` | Create expiring share link (`expiresAt` required; returns `rawToken` once) |
| `GET` | `/api/share-links` | JWT | `owner` | List owner's share links (never returns raw token or hash) |
| `GET` | `/api/share-links/:id` | JWT | `owner` | Get single share link metadata |
| `PATCH` | `/api/share-links/:id/revoke` | JWT | `owner` | Revoke active share link immediately |
| `DELETE` | `/api/share-links/:id` | JWT | `owner` | Delete share link record |

- **Create Body:** `{ vehicleId, permissionLevel ("full"|"limited"|"selected"), allowedSections? (["services","documents"]), expiresAt (future ISO date), recipientName?, recipientEmail?, purpose?, maxViews?, notes? }`.
- **Common Errors:** `400` missing/past `expiresAt` or invalid `allowedSections`, `403` revoked link or non-owner, `404` unknown token, `410` expired or max views reached.
- **Database Entities:** `ShareLink`, `Vehicle`, `ServiceRecord`, `VehicleDocument`, `AuditLog`.

---

## 17. Garage (`/api/garage`)
All endpoints require `protect`, `authorize('garage', 'admin')`, and `requireActiveGarage`.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/garage/dashboard-stats` | Garage-scoped KPIs, revenue, recent entries, and records (`garageId === req.user._id`) |
| `GET` | `/api/garage/my-records` | Verified service records belonging strictly to authenticated garage |
| `GET` | `/api/garage/customer-vehicles` | Batched query returning only vehicles serviced, quoted, or invoiced by this garage |
| `POST` / `GET` | `/api/garage/quotations` | Create / list garage quotations |
| `PATCH` / `PUT` | `/api/garage/quotations/:id/status` | Update garage quotation status (`draft`/`sent`/`cancelled`/`expired`) |
| `POST` / `GET` | `/api/garage/invoices` | Create / list garage invoices |
| `POST` / `GET` | `/api/garage/expenses` | Create / list garage-scoped operational expenses |
| `GET` | `/api/garage/documents` | List verified documents uploaded by this garage |
| `GET` | `/api/garage/share-links` | List share links associated with garage scope |
| `PATCH` | `/api/garage/share-links/:id/revoke` | Revoke garage-scoped share link |
| `GET` | `/api/garage/audit-logs` | Real garage-scoped audit log entries |
| `GET` / `PUT` | `/api/garage/profile` | Retrieve / update garage workshop profile |

---

## 18. Admin (`/api/admin`)
All endpoints require `protect` and `authorize('admin')`.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/admin/stats` | System counts (users, owners, garages, pendingGarages, vehicles, serviceRecords, auditLogs) |
| `GET` | `/api/admin/garages` | List garages with optional `?status=pending|active|suspended&search=` |
| `PATCH` | `/api/admin/garages/:id/verify` | Approve/activate garage (`status='active'`, sets `verifiedAt`, sends critical notification & approval email) |
| `PATCH` | `/api/admin/garages/:id/status` | Update garage status (`active`/`pending`/`suspended`) with optional real `rejectionReason`; sends critical notification & email |
| `GET` | `/api/admin/audit-logs` | Paginated system audit logs (`?action=&vehicleId=&page=&limit=`) |
| `GET` | `/api/admin/users` | Paginated users with validated `?role=&status=&search=&sort=&page=&limit=` + vehicle counts |
| `POST` | `/api/admin/users` | Admin-provisioned user creation (requires password >= 8 chars) |
| `PATCH` | `/api/admin/users/:id/status` | Suspend/reactivate user (self-suspension blocked); sends critical notification & account status email |
| `PATCH` | `/api/admin/users/:id/role` | Update user role (self-demotion protected) |
| `DELETE` | `/api/admin/users/:id` | Delete user (self-deletion protected) |
| `GET` | `/api/admin/user-analytics` | Platform user breakdown analytics |
| `POST` | `/api/admin/seed-dummy-users` | Development-only helper (route not mounted when `NODE_ENV=production`) |
