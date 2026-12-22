# 10 — Deployment & Maintenance Guide

## 1. Recommended Production Architecture
- **Frontend Hosting:** Static SPA hosting with HTTPS and SPA rewrite rules (`/* -> /index.html`), e.g. Vercel, Netlify, Cloudflare Pages, or Nginx serving `Frontend/dist/`.
- **Backend Hosting:** Managed Node.js container/PaaS (Render, Railway, Google Cloud Run, AWS ECS, or Azure App Service) running `npm start` (`node src/server.js`) behind TLS termination with `TRUST_PROXY=true`.
- **Database:** MongoDB Atlas dedicated or shared production cluster with IP allowlisting / VPC peering and automated daily snapshots.
- **Outbound Email:** Authenticated transactional SMTP provider (SendGrid, Amazon SES, Postmark, Mailgun, or Workspace SMTP relay) — preferred over personal Gmail SMTP for higher sending limits and SPF/DKIM/DMARC deliverability.

## 2. Production Environment Variables

### Backend
```env
NODE_ENV=production
PORT=5000
MONGO_URI=mongodb+srv://<prod_user>:<prod_password>@<prod_cluster>/autocare360?retryWrites=true&w=majority
JWT_SECRET=<unique-64-plus-hex-char-production-secret>
JWT_EXPIRES_IN=7d
FRONTEND_URL=https://<your-production-domain>
FRONTEND_URLS=https://<your-production-domain>,https://www.<your-production-domain>
TRUST_PROXY=true
ENABLE_DEV_DNS_FALLBACK=false

SMTP_HOST=<production-smtp-host>
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=<production-smtp-user>
SMTP_PASS=<production-smtp-secret>
SMTP_FROM="AutoCare 360" <noreply@<your-domain>>
```
*(In production, `NODE_ENV=production` disables `devCode` in password recovery, disables `/api/admin/seed-dummy-users`, restricts CORS strictly to `FRONTEND_URL`/`FRONTEND_URLS`, enables HSTS on HTTPS, hides internal DB host details on `GET /`, and sanitizes error responses.)*

### Frontend
```env
VITE_API_BASE_URL=https://<your-api-domain>/api
```
Build with `cd Frontend && npm run build` and deploy `Frontend/dist/`.

## 3. HTTPS, CORS & Reverse Proxy
- Terminate TLS at your hosting edge/load balancer and redirect all HTTP traffic to HTTPS.
- Set `TRUST_PROXY=true` in Backend env so `req.ip` (rate limiting & audit logs) and `x-forwarded-proto` (HSTS header) resolve accurately behind the reverse proxy.
- Verify `FRONTEND_URL` matches the exact production origin (scheme + domain, no trailing slash).

## 4. File Storage & Cloud Migration Recommendation
- **Current Implementation:** Local disk storage under `Backend/uploads/{vehicles,profile,documents}` with UUID naming, MIME/magic-byte verification, and authenticated delivery for private documents.
- **Production Consideration:** Ephemeral container filesystems (e.g., Cloud Run, Render free tier, Heroku) lose local disk files on redeploy/restart.
- **Recommended Next Step for Cloud Scale:** Migrate Multer storage to managed object storage (AWS S3, Google Cloud Storage, or Cloudflare R2) with private buckets for `documents/` and short-lived signed URLs or authenticated backend streaming.

## 5. Database Backups & Recovery
- Enable **MongoDB Atlas Automated Backups** (continuous or daily snapshots with point-in-time recovery).
- Periodically test snapshot restoration into a staging cluster before relying on it for production disaster recovery.
- Never run `seed_*.js` development scripts against a production cluster.

## 6. Monitoring, Logging & Error Tracking
- Monitor `GET /` uptime (HTTP `200` and `"database": "connected"`).
- Aggregate stdout/stderr logs in your hosting platform (Cloud Logging, Datadog, Logtail) and alert on spikes in `500`/`503` responses, `[MongoDB Connection Error]`, `[Auth] Password reset email delivery failed`, and `[Email Service (...)]` warnings.
- Optionally integrate Sentry (or similar APM) for unhandled exception visibility without logging request bodies containing passwords or JWTs.

## 7. Credential & Secret Rotation Procedures
- **MongoDB Credential Rotation:** Create a new Atlas DB user (or update password), update `MONGO_URI` in secret manager/env, restart backend, verify `GET /` returns `database: "connected"`, then revoke the old credential.
- **JWT Secret Rotation:** Generate a fresh 96-hex-char secret (`crypto.randomBytes(48).toString('hex')`), update `JWT_SECRET`, and redeploy. Active users will cleanly re-authenticate on their next request (`401` handled centrally by `api.ts`).
- **SMTP / Gmail App Password Replacement:** Revoke the old App Password in Google Account → Security → App Passwords (or rotate SMTP API key), update `SMTP_PASS` in env/secret manager, restart backend, and send one safe verification email to an internal inbox.

## 8. Troubleshooting Guide

| Area | Check | Resolution |
|---|---|---|
| **Database Connection** | Inspect startup logs & `GET /` `readyState` | Verify Atlas Network Access IP allowlist, credentials, and cluster pause status. `db.js` retries 3 times with 20s timeouts; restart after fixing network access. |
| **Email Not Arriving** | Check backend warnings (`[Email Service ...]`), check Spam folder, verify `isSmtpConfigured()` | Confirm `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE` are set; verify Gmail App Password validity or SMTP provider quota. |
| **Duplicate Expiry Alerts** | Query `notifications` for `dedupKey` & `emailSentAt` | Confirm sparse index `{ userId: 1, dedupKey: 1 }` exists and `Vehicle` expiry dates are valid ISO dates. |
| **401 / Cross-Tab Issues** | Check browser DevTools `localStorage` & `/api/auth/me` | Confirm clock sync, valid `JWT_SECRET`, and unchanged `tokenVersion`. |

## 9. Maintenance Schedule
- **Weekly:** Review backend error logs, SMTP bounce/failure logs, and pending garage verifications.
- **Monthly:** Run `npm --prefix Backend audit --omit=dev` and `npm --prefix Frontend audit --omit=dev`; apply patched dependencies and re-run `npm --prefix Backend run test:regression` + Frontend `build`/`lint`/`tsc`.
- **Quarterly:** Rotate production secrets (`MONGO_URI` password, SMTP credentials) and verify MongoDB Atlas backup restoration.

## 10. Known Production Considerations
- In-memory rate limiters (`rateLimitMiddleware.js`) are per Node process; introduce a Redis-backed rate-limit store before scaling to multiple backend replicas.
- Compliance expiry reminders currently evaluate on-demand during `GET /api/notifications`; for proactive reminders to inactive users who do not open the app, add a scheduled daily worker invoking `checkAndGenerateExpiryNotifications` across active owners.

---

## New Developer First-Day Checklist
- [ ] Clone repository and switch to the active branch (`Ayuni-2`)
- [ ] Verify Node.js (v20+) and npm installed locally
- [ ] Run `npm install` in both `Backend/` and `Frontend/`
- [ ] Create local untracked `Backend/.env` and `Frontend/.env` from `.env.example` templates
- [ ] Confirm current IP is whitelisted in MongoDB Atlas Network Access
- [ ] Start Backend (`cd Backend && npm run dev`) and verify `GET http://localhost:5000/` returns `database: "connected"`
- [ ] Start Frontend (`cd Frontend && npm run dev`) and open `http://localhost:5173/`
- [ ] Run `npm --prefix Backend run test:regression` and confirm `14/14 PASS`
- [ ] Run Frontend `npm run build`, `npm run lint`, and `npx tsc --noEmit` and confirm `0` errors
- [ ] Read `docs/README.md` and `docs/09_Security_and_Configuration_Guide.md` before writing code
