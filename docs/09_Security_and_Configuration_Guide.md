# 09 — Security & Configuration Guide

This document describes the active security controls implemented in AutoCare 360 (`Backend/src/config/security.js`, `authMiddleware.js`, `uploadSecurity.js`, `rateLimitMiddleware.js`, and domain controllers) and secret-handling policies.

---

## 1. Authentication, Password Hashing & Session Invalidation
- **JWT Signing (`config/env.js`, `authController.js`):** `JWT_SECRET` is mandatory at startup; the backend refuses to start if missing. JWT payloads contain `{ id, role, tokenVersion }` with configurable expiry (`JWT_EXPIRES_IN`, default `7d`).
- **Password Hashing (`models/User.js`):** Passwords require >= 8 characters and are hashed via `bcryptjs` (10 salt rounds) in a pre-save hook with double-hash protection. `User.toJSON` strips `password` and `__v`.
- **Password Recovery (`models/PasswordReset.js`, `authController.js`):**
  - 6-digit recovery codes and one-time reset tokens are stored strictly as **SHA-256 hashes** (`codeHash`, `tokenHash`) — never plaintext.
  - Failed OTP attempts increment `attempts` and lock the request (`lockedAt`) after `maxAttempts` (`5`).
  - `forgot-password` and `resend-code` return identical HTTP `200` responses regardless of email existence or SMTP failure (preventing account enumeration), and failed deliveries immediately delete unusable reset records.
  - Successful password reset marks the request used, deletes active reset codes, and increments `User.tokenVersion`.
- **`tokenVersion` Session Invalidation (`middlewares/authMiddleware.js`):** `protect` compares `decoded.tokenVersion` against the current DB `user.tokenVersion` on every request, returning `401` for pre-reset JWTs.
- **Cross-Tab Session Synchronization (`Frontend/src/context/AuthContext.tsx`):** Listens to `storage` events to re-hydrate `/api/auth/me` whenever another browser tab logs in/out or changes role, eliminating stale cross-role UI.

## 2. Authorization & Role Enforcement
- **Role Middleware:** `authorize('owner' | 'garage' | 'admin')` strictly validates `req.user.role`.
- **Suspended Account Block:** `protect` rejects any user with `status === 'suspended'` (`403`).
- **Active Garage Enforcement:** `requireActiveGarage` and `requireActiveGarageIfGarage` block `pending` or `suspended` garages (`403`) from all operational garage, vehicle lookup, health, document, service, quotation, invoice, and QR token routes.
- **Admin Self-Protection:** Administrators cannot suspend, demote, or delete their own account.

## 3. Tenant Isolation Rules
- **Owner Isolation:** Vehicles, documents, expenses, notifications, transfers, and share links validate `ownerId === req.user._id` on read and write. Cross-owner access returns `403`.
- **Garage Isolation:** Dashboard KPIs, service records, customer vehicles, quotations, invoices, expenses, documents, and audit logs filter strictly by `garageId === req.user._id`. No authorization decision relies on display names (`garageName`) or special-case emails. Garages cannot view or edit Owner `self_reported` service records (`403`) and cannot self-accept/decline quotations (`403`).
- **Admin Isolation:** `/api/admin/*` routes are strictly limited to `role === 'admin'`; non-admin callers receive `403`.

## 4. Input, ObjectId & Regex Validation
- All route `:id` / `vehicleId` parameters are validated with `mongoose.Types.ObjectId.isValid(...)` before querying (returning `400` on invalid IDs).
- Search strings across Admin, Garage, and Vehicle endpoints are passed through `escapeRegex(...)` to prevent regex injection / ReDoS.
- Query enums (`role`, `status`, `sort`, `priority`, `type`, `page`, `limit`) and numeric/date fields are validated against strict allowlists and finite bounds.

## 5. File Upload & Private Document Security
- **Upload Pipeline (`utils/uploadSecurity.js`, `documentUpload.js`, `vehicleUpload.js`, `serviceRoutes.js`, `authRoutes.js`):**
  - Strict MIME + extension allowlists (images: JPG/PNG/WEBP <= 5 MB; documents: PDF/JPG/PNG <= 10 MB).
  - Server-generated UUID filenames (`generateSafeFilename`) — client `originalname` is never used on disk.
  - Magic-byte header verification (`validateFileSignature`) unlinks spoofed files immediately.
  - Path containment (`resolveSafeStoredFilePath`) blocks `..`, null bytes, and encoded separators.
- **Private Documents:** `Backend/uploads/documents/` is never served statically. Files are retrieved only via `GET /api/documents/:id/file` and `GET /api/documents/files/:filename` after full role + tenant authorization, and rendered on the frontend via Axios Blob fetch + `URL.revokeObjectURL` cleanup (`Frontend/src/utils/authenticatedAttachment.ts`).
- **IDOR Prevention:** Client-supplied `fileName`, `fileUrl`, or disk paths are rejected (`400`) on document create/PATCH, profile updates, vehicle image updates, and service attachment links.

## 6. Cryptographic Token Security (ShareLink & ServiceImportToken)
- **Share Links (`shareLinkController.js`):** 32-byte random hex token returned once at creation; stored strictly as SHA-256 `tokenHash`. Public views strip all private Owner PII (email/phone) and enforce `expiresAt`, `maxViews`, and `status === 'active'`.
- **Service Import QR Tokens (`serviceImportController.js`):** 32-byte random hex token stored strictly as SHA-256 `tokenHash`. Claimed atomically via `findOneAndUpdate({ tokenHash, status: 'active', expiresAt: { $gt: now } }, { $set: { status: 'imported', ... } })` — enforcing strict one-time use (`409` on replay). Never embedded in outbound emails.

## 7. Email, Notification Privacy, CORS, Rate Limiting & Error Handling
- **SMTP Secret Handling:** `SMTP_USER` and `SMTP_PASS` are read exclusively from untracked environment variables and never logged, serialized, or returned in API responses.
- **Notification & Transfer Privacy:** Pending transfer requests mask unaccepted recipient emails and omit phone numbers.
- **CORS (`config/security.js`):** Strict origin allowlist derived from `FRONTEND_URL` / `FRONTEND_URLS`; wildcard `*` disallowed with credentials.
- **Security Headers:** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-DNS-Prefetch-Control: off`, `X-Permitted-Cross-Domain-Policies: none`, plus `Strict-Transport-Security` over production HTTPS.
- **Rate Limiting (`rateLimitMiddleware.js`):** Fixed-window limiters protect `/api` (`generalApiRateLimiter`), `/api/auth/login` & `/register` (`authLoginRateLimiter`), password recovery (`passwordRecoveryRateLimiter`), and public share/QR endpoints (`publicEndpointRateLimiter`).
- **Error Sanitization (`globalErrorHandler`):** Strips stack traces, file paths, MongoDB URIs, and internal network error codes in `NODE_ENV=production`.
- **MongoDB Atlas Security & Reconnect (`config/db.js`):** Uses TLS Atlas connection string with 20s timeout and bounded 3-attempt startup retry; never logs `MONGO_URI`.

---

## 8. NEVER COMMIT

The following files and secrets must **NEVER** be committed to Git, pushed to a remote repository, pasted into documentation, or printed in logs:

- `Backend/.env`
- `Frontend/.env`
- `SMTP_PASS` (including Google App Passwords)
- `MONGO_URI` credentials (Atlas username/password)
- `JWT_SECRET`
- User passwords (plaintext or test account passwords)
- Password reset OTP values (`code` / `devCode`)
- Password reset tokens (`resetToken`)
- Live raw `ShareLink` tokens
- Live raw `ServiceImportToken` values
- Runtime uploaded files (`Backend/uploads/**`) and dependencies (`node_modules/**`)
