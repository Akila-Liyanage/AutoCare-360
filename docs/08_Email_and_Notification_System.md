# 08 — Email & Notification System

AutoCare 360 uses a **single unified notification and email architecture** — zero duplicate notification models and zero parallel email senders.

---

## 1. Architecture Components
1. **Notification Model (`Backend/src/models/Notification.js`):** Stores in-app alerts, compliance expiry reminders, and creator-owned drafts for all roles (`owner`, `garage`, `admin`). Includes `relatedEntity`, `metadata`, `dedupKey` (sparse index `{ userId: 1, dedupKey: 1 }`), and `emailSentAt`.
2. **Central Notification Service (`Backend/src/services/notificationService.js`):**
   - `createUserNotification(...)` — evaluates user preferences, optional `dedupKey`, and creates MongoDB `Notification` records.
   - `shouldCreateNotification(userId, category, userDoc)` & `shouldSendEmailNotification(userId, emailCategory, userDoc)` — preference evaluators with mandatory critical override.
   - `dispatchEmailSafely(sendFn, contextLabel)` — executes outbound informational emails inside `try/catch` so SMTP errors never crash or roll back primary business transactions and never log secrets.
3. **Email Service (`Backend/src/services/emailService.js`):**
   - Uses **Nodemailer** (`nodemailer ^10.6.4`) over configured SMTP transport (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_SECURE`).
   - Preserves `sendResetCodeEmail` (development console fallback only when `NODE_ENV === 'development'`; production never prints OTPs and never fakes delivery).
   - Provides HTML escaping (`escapeHtml`), header newline sanitization (`sanitizeHeaderText`), safe CTA link resolution (`resolveSafeFrontendUrl`), and branded AutoCare 360 HTML + plain-text templates (`#0056A2`, `#50B748`, `#00B4EB`, footer `"This is an automated notification from AutoCare 360."`, zero external tracking pixels).

---

## 2. SMTP Configuration & Gmail App Password
Configured strictly via untracked `Backend/.env` (placeholders in `Backend/.env.example`):

```env
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=<your-gmail-address>
SMTP_PASS=<your-16-char-google-app-password>
SMTP_FROM="AutoCare 360" <<your-gmail-address>>
```
- `isSmtpConfigured()` requires `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, and `SMTP_PASS`.
- If `SMTP_SECURE` is omitted, TLS defaults to `true` only when `SMTP_PORT === 465`, else `false` (STARTTLS on port `587`).
- Never use a main Gmail account password — enable 2-Step Verification and generate a dedicated **Google App Password**.

---

## 3. User Preferences & Critical Notification Override
Persisted on `User.notificationPreferences` and exposed via `GET /api/notifications/settings` & `PATCH /api/notifications/settings` (`Frontend/src/pages/notifications/NotificationSettingsPage.tsx`):

| Preference Key | Channel | Default | Controls |
|---|---|---|---|
| `inAppNotifications` | In-App | `true` | Master toggle for optional in-app notifications |
| `serviceReminders` | In-App | `true` | Service, quotation, invoice, and QR import alerts |
| `documentExpiryAlerts` | In-App | `true` | Insurance, Revenue Licence, and Emission Test expiry alerts |
| `emailNotifications` | Email | `true` | Master toggle for optional outbound emails |
| `serviceEmails` | Email | `true` | Verified service records, invoices, and QR import confirmation emails |
| `quotationEmails` | Email | `true` | Quotation issued and quotation accepted/declined emails |
| `transferEmails` | Email | `true` | Ownership transfer request and status update emails |
| `documentExpiryEmails` | Email | `true` | Deduplicated compliance expiry reminder emails |

- **Unsupported Channels Rejected:** Submitting non-canonical keys (e.g., `smsNotifications`, `pushNotifications`) returns HTTP `400`.
- **Critical Override:** Categories `critical`, `system`, `security`, `account_status`, and `garage_verification` **cannot be muted** — `shouldCreateNotification` and `shouldSendEmailNotification` always return `true` for them.

---

## 4. Document Expiry Deduplication (`dedupKey` & `emailSentAt`)
Triggered on `GET /api/notifications` (`checkAndGenerateExpiryNotifications` in `Backend/src/controllers/notificationController.js`):
1. Evaluates `Vehicle.insuranceExpiryDate`, `revenueLicenseExpiryDate`, and `emissionTestExpiryDate` (automatically synced when Owners upload compliance documents via `POST /api/documents`).
2. When `daysLeft <= 30`, assigns reminder window:
   - `daysLeft < 0` → `expired`
   - `daysLeft === 0` → `due_today`
   - `daysLeft <= 7` → `7d`
   - `daysLeft <= 30` → `30d`
3. Constructs deterministic key: `expiry:<vehicleId>:<type>:<YYYY-MM-DD>:<windowTag>`.
4. Checks `Notification.findOne({ userId, dedupKey })` (plus a 3-day recent fallback). If already present, skips **both** duplicate notification creation and duplicate email sending.
5. On new reminder creation + successful email dispatch, stamps `Notification.emailSentAt = new Date()`.

---

## 5. Email CTA URL Generation & Failure Isolation
- `resolveSafeFrontendUrl(pathSegment)` builds absolute links strictly from `process.env.FRONTEND_URL` (`http:` or `https:` only) mapped to real React routes:
  - Auth / Account / Garage status → `/login`
  - Service records & Invoices → `/service-history`
  - Owner Quotations → `/vehicles`
  - Garage Quotations → `/garage/quotations`
  - Garage Invoices (QR confirm) → `/garage/invoices`
  - Ownership Transfers → `/vehicles/transfer`
  - Document Expiry → `/vehicles/<vehicleId>/documents` (fallback `/vehicles`)
- **Failure Isolation:** All business-event emails execute through `dispatchEmailSafely`. If SMTP times out or refuses connection, the API logs a sanitized warning (zero secrets) and returns the primary HTTP `200`/`201` response intact.
- **No Sensitive Leakage:** Service/invoice/QR emails never include raw QR tokens, private `/api/documents/files/...` bypass links, passwords, JWTs, or OTPs.

---

## 6. Complete Business Event Matrix

| Event | Recipient | In-App Notification | Email Function | Preference Category | Controller / Service |
|---|---|---|---|---|---|
| **Garage Approval** | Garage | Yes (`garage_verification`, `"Garage account approved"`) | `sendGarageApprovedEmail` | Critical (mandatory) | `adminController.js` (`verifyGarage`, `updateGarageStatus`) |
| **Garage Rejection / Suspension** | Garage | Yes (`garage_verification`, real `rejectionReason` if given) | `sendGarageRejectedEmail` | Critical (mandatory) | `adminController.js` (`updateGarageStatus`, `updateUserStatus`) |
| **Account Suspension** | User (`owner`/`garage`) | Yes (`account_status`) | `sendAccountStatusEmail` / `sendGarageRejectedEmail` | Critical (mandatory) | `adminController.js` (`updateUserStatus`) |
| **Account Reactivation** | User (`owner`/`garage`) | Yes (`account_status`) | `sendAccountStatusEmail` | Critical (mandatory) | `adminController.js` (`updateUserStatus`, `updateGarageStatus`) |
| **Verified Service Record** | Owner | Yes (`service`) | `sendServiceNotificationEmail` | `serviceReminders` / `serviceEmails` | `serviceController.js` (`createServiceRecord`) |
| **Quotation Issued (`sent`)** | Owner | Yes (`quotation`; skipped for `draft`) | `sendQuotationEmail` | `serviceReminders` / `quotationEmails` | `garageController.js` (`createQuotation`) |
| **Quotation Accepted** | Garage | Yes (`quotation`) | `sendQuotationStatusEmail` | `serviceReminders` / `quotationEmails` | `vehicleController.js` (`updateQuotationStatus`) |
| **Quotation Declined** | Garage | Yes (`quotation`) | `sendQuotationStatusEmail` | `serviceReminders` / `quotationEmails` | `vehicleController.js` (`updateQuotationStatus`) |
| **Service Invoice Issued** | Owner | Yes (`invoice`) | `sendInvoiceEmail` | `serviceReminders` / `serviceEmails` | `garageController.js` (`createInvoice`) |
| **Service Import Confirmed (QR)** | Garage | Yes (`service_import`) | `sendServiceImportConfirmedEmail` | `serviceReminders` / `serviceEmails` | `serviceImportController.js` (`confirmServiceImport`) |
| **Transfer Requested** | Recipient Owner | Yes (`transfer`, if registered) | `sendTransferRequestEmail` | `inAppNotifications` / `transferEmails` | `transferController.js` (`createTransferRequest`) |
| **Transfer Accepted / Rejected** | Sender Owner | Yes (`transfer`) | `sendTransferStatusEmail` | `inAppNotifications` / `transferEmails` | `transferController.js` (`accept`/`rejectTransferRequest`) |
| **Transfer Cancelled** | Recipient Owner | Yes (`transfer`, if registered) | `sendTransferStatusEmail` | `inAppNotifications` / `transferEmails` | `transferController.js` (`cancelTransferRequest`) |
| **Insurance Expiry** | Owner | Yes (`insurance_expiry`, deduped) | `sendDocumentExpiryEmail` | `documentExpiryAlerts` / `documentExpiryEmails` | `notificationController.js` (`checkAndGenerateExpiryNotifications`) |
| **Revenue Licence Expiry** | Owner | Yes (`revenue_license_expiry`, deduped) | `sendDocumentExpiryEmail` | `documentExpiryAlerts` / `documentExpiryEmails` | `notificationController.js` (`checkAndGenerateExpiryNotifications`) |
| **Emission Test Expiry** | Owner | Yes (`emission_test_expiry`, deduped) | `sendDocumentExpiryEmail` | `documentExpiryAlerts` / `documentExpiryEmails` | `notificationController.js` (`checkAndGenerateExpiryNotifications`) |
| **Password Reset OTP** | Requesting User | No | `sendResetCodeEmail` | Security (mandatory) | `authController.js` (`forgotPassword`, `resendCode`) |

---

## 7. Notification UI Integration
- **Owner (`NotificationsPage.tsx`, `NotificationSettingsPage.tsx`, `Navbar.tsx`):** Displays real MongoDB notifications, unread badge synced via `NOTIFICATIONS_UPDATED_EVENT`, server-side filters (including `quotation`, `invoice`, `transfer`, `account_status`, expiry types), read/unread/dismiss/mark-all-read actions, drafts, and both In-App & Email preference sections.
- **Garage (`GarageNotificationsPage.tsx`, `GarageLayout.tsx`):** Displays real MongoDB notifications (verification status, customer quotation decisions, QR import confirmations) with read/unread/dismiss actions.
- **Admin (`AdminNotificationsPage.tsx`):** Displays real MongoDB admin notifications with read/unread/mark-all-read/dismiss actions.
