# 07 — Testing & QA Report

## 1. Testing Strategy
AutoCare 360 quality verification combines four independent validation layers:
1. **Offline-Safe Backend Regression Suites (14 suites):** Mocked models & mocked Nodemailer transport — zero live DB writes, zero outbound emails — covering upload security, production hardening, Service Bill QR import, authorization/IDOR protection, cross-tab auth, truthful UI, tenant/transfer integrity, password-reset hardening, and email/notification integration.
2. **Static Code Quality & Build Gates:** Node syntax verification (`node --check`) on every backend source file, Vite production bundle (`tsc -b && vite build`), ESLint, and root/app TypeScript checks (`tsc --noEmit`).
3. **Live Real-Data End-to-End QA:** Executed against the live Express backend (`http://localhost:5000`), live MongoDB Atlas (`autocare360`), live Gmail SMTP (`smtp.gmail.com:587`), and live Vite frontend (`http://localhost:5173`) using dedicated QA accounts (`+qa.*` Gmail aliases) and 3 realistic Sri Lankan QA vehicles without touching or deleting any existing non-QA data.
4. **Negative Security & Performance Audits:** Cross-tenant access checks (`401`/`403`), replay protection (`409`), expiry (`410`), and frontend `useEffect`/duplicate-request review.

---

## 2. Automated Verification Results (Latest Post-Fix Run)

| Check | Command | Exact Result | Status |
|---|---|---|---|
| **Backend Regression Suite** | `npm --prefix Backend run test:regression` | `PASS=14  FAIL=0  SKIP=0  TOTAL=14` | **PASS** |
| **Backend JS Syntax** | `node --check Backend/src/**/*.js` | `48 checked / 0 failed` | **PASS** |
| **Frontend Production Build** | `cd Frontend && npm run build` | `exit=0` (`tsc -b && vite build`, 2,630 modules) | **PASS** |
| **Frontend ESLint** | `cd Frontend && npm run lint` | `exit=0` (0 errors, 0 warnings) | **PASS** |
| **Frontend TypeScript (Root)** | `cd Frontend && npx tsc --noEmit` | `exit=0` | **PASS** |
| **Frontend TypeScript (App)** | `cd Frontend && npx tsc -p tsconfig.app.json --noEmit` | `exit=0` | **PASS** |
| **Real-Data Live E2E QA** | Authoritative HTTP API + MongoDB Atlas + Gmail SMTP | All Owner, Garage, Admin, Email & Security phases verified | **PASS** |

### Registered Backend Regression Suites (`Backend/tests/regression/run_regression.js`)
1. `test_step12b_upload_security.js` — PASS
2. `test_step12c_production_hardening.js` — PASS
3. `test_step14b_service_import.js` — PASS
4. `test_step14c_garage_invoice_qr.js` — PASS
5. `test_step14e_owner_confirm_sync.js` — PASS
6. `test_fix2_document_service_authorization.js` — PASS
7. `test_fix3_cross_tab_auth_routing.js` — PASS
8. `test_fix4_garage_admin_flows.js` — PASS
9. `test_fix5_truthful_ui_cleanup.js` — PASS
10. `test_fix6_tenant_transfer_integrity.js` — PASS
11. `test_fix7_auth_release_hardening.js` — PASS
12. `test_fix8_final_release_patch.js` — PASS
13. `test_fix9_p2_cleanup.js` — PASS
14. `test_email_notifications_integration.js` (15 cases covering notifications, SMTP, CTA routes, `db.js` retry, and compliance sync) — PASS

---

## 3. Feature & Role Verification Matrix (Live Real-Data E2E)

| Feature | Owner | Garage | Admin | Result |
|---|---|---|---|---|
| Registration & Login (`/api/auth/*`) | Tested (`200`) | Tested (`pending` → `active`, `200`) | Tested (existing Admin, `200`) | **PASS** |
| Session `/me`, Profile Update & Password Recovery | Tested (`200`, old JWT `401`) | Tested (`200`) | Tested (`200`) | **PASS** |
| Pending Garage Access Guard | N/A | Blocked (`403`) until approved | Approves/rejects (`200`) | **PASS** |
| Vehicles (Add, List, Detail, Update, Isolation) | 3 QA vehicles added, updated (`200`) | Scoped customer vehicles (`count=1`) | Read access (`200`) | **PASS** |
| Digital Vehicle Passport & Health Score | `trustScore=70` (`200`), audit logs (`200`) | Related vehicles only | Allowed | **PASS** |
| Private Documents (Upload, Auth Download, Isolation) | 3 PDFs uploaded (`201`), auth `200`, unauth `401`, cross-owner `403` | Own verified docs only | Allowed | **PASS** |
| Document Expiry Reminders & Deduplication | 3/3 generated (`dedupKey` + `emailSentAt`), repeat `GET` = 0 duplicates | N/A | N/A | **PASS** |
| Verified Garage Service Record | Visible in history, notified + emailed | Created (`201`), visible in `my-records` | Allowed | **PASS** |
| Owner Self-Reported Manual Service | Created (`201`, `self_reported`) | Hidden (`0`), edit blocked (`403`) | Allowed | **PASS** |
| Expenses (Manual + Auto-Sync + Summary + Edit) | V1 LKR 116,800 (4), V2 LKR 18,000 (2), PATCH `200` | Own garage expenses isolated | Allowed | **PASS** |
| Quotations (Create, Accept, Decline) | Notified + emailed; Accept & Decline (`200`) | Created (`201`); Accept & Decline alerts + emails | Allowed | **PASS** |
| Invoices | Notified + emailed (no raw QR token) | Created (`201`), listed (`200`) | Allowed | **PASS** |
| Service Import QR Flow | Preview (`200`), Confirm (`201`), Replay (`409`), wrong owner (`403`) | Token generated (`201`), confirm alert + email | N/A | **PASS** |
| Ownership Transfers (Request/Reject/Cancel/Accept) | All 4 transitions verified; ShareLink revoked on accept | N/A | N/A | **PASS** |
| Secure Sharing (Create, Public View, Revoke, Expiry) | Created (`201`), public non-PII (`200`), revoke (`403`), 3s TTL expiry (`410`) | Garage share list scoped | N/A | **PASS** |
| Notification Inbox & Preferences | 10 notifications, read/unread/mark-all-read, 8 settings persisted, fake SMS rejected (`400`) | 4 notifications verified | Admin notification UI verified | **PASS** |
| Admin Garage Approve / Reject & User Suspend / Reactivate | Critical alerts & emails fired even when optional alerts muted | Approval & rejection notices + real `rejectionReason` persisted | All endpoints + audit logs (`200`) | **PASS** |
| Negative Security & Tenant Isolation | Cross-owner vehicle/doc `403`; Admin routes `403` | Suspended garage `403`; Admin routes `403` | Self-suspend/demote/delete blocked | **PASS** |

---

## 4. Live Gmail SMTP Email Verification Summary
All 10 business email categories were delivered via live Gmail SMTP (`smtp.gmail.com:587`) to developer-owned `+qa.*` Gmail aliases with verified `@gmail.com` Message-IDs:
- Garage approval (`delivered: true`)
- Garage rejection / suspension (`delivered: true`)
- Account status suspend / reactivate (`delivered: true`)
- Verified service record (`delivered: true`)
- Quotation issued, quotation accepted, and quotation declined (`delivered: true`)
- Service invoice issued (`delivered: true`)
- Service QR import confirmed (`delivered: true`)
- Ownership transfer request & status (`delivered: true`)
- Document expiry reminders — Insurance, Revenue Licence, Emission Test (`3/3` stamped `emailSentAt`, 0 duplicates on repeat fetch)

---

## 5. Coverage Honesty Summary

### Confirmed Working
- Full live API & MongoDB Atlas persistence across all 13 collections
- All 3 roles (`owner`, `garage`, `admin`) and public share links
- Live Gmail SMTP email delivery, HTML escaping, CTA routing, and expiry deduplication
- All 14 automated backend regression suites, 48/48 syntax checks, and Frontend build/lint/TypeScript gates
- Zero existing non-QA records deleted or modified (`22` non-QA users and `5` non-QA vehicles confirmed intact)

### Partially Tested
- **Frontend UI visual/interactive flows:** Verified via Vite production build, ESLint, TypeScript, static `useEffect`/route audits, and live HTTP server availability (`http://localhost:5173` HTTP 200); full headless browser clicking of every screen was not executed in this API-driven E2E pass.
- **Camera QR hardware scanning (`jsqr`):** Live webcam hardware scanning depends on physical browser camera permissions; token preview, confirm, and replay endpoints were verified end-to-end via API and mocked modal tests (`test_step14e_owner_confirm_sync.js`).

### Not Tested
- Production cloud deployment load testing / horizontal scaling (local/Atlas single-node verified only).
- Third-party cloud object storage (S3/GCS) — current implementation uses validated local disk storage under `Backend/uploads/`.

### Known Limitations
- Local file uploads reside on the backend filesystem (`Backend/uploads/`) and should be migrated to managed object storage before multi-instance cloud scaling.
- `Vehicle.js` retains optional default strings on `insuranceCompany` and `emissionTestCompany` only if left blank at vehicle creation; notification/email templates and explicit user inputs use real values only.
- Fixed-window rate limiters (`rateLimitMiddleware.js`) are in-memory per process; multi-instance deployments should use a shared Redis store.
