# AutoCare 360 — Developer Documentation

**Project Status:** READY FOR DEMO WITH REAL DATA (Branch: `Ayuni-2`)  
**Stack Summary:** React 19 + TypeScript + Vite 8 | Node.js + Express 5 | MongoDB Atlas (Mongoose 9) | Nodemailer (Gmail SMTP)  
**Primary Roles:** Vehicle Owner (`owner`), Verified Garage (`garage`), System Administrator (`admin`), plus unauthenticated Public Buyer / Inspector views via expiring hashed tokens.

---

## Where to Start (New Developers)
1. Read [01 — Project Overview & Architecture](./01_Project_Overview_and_Architecture.md) for system context and Mermaid architecture diagrams.
2. Follow [05 — Setup & Installation Guide](./05_Setup_and_Installation_Guide.md) to configure MongoDB Atlas, local `.env` files, Gmail SMTP, and run both servers + automated tests.
3. Review [09 — Security & Configuration Guide](./09_Security_and_Configuration_Guide.md) (`NEVER COMMIT` rules) before making any code changes.

---

## Recommended Reading Order

| Order | Document | Focus |
|---|---|---|
| 1 | [01 — Project Overview & Architecture](./01_Project_Overview_and_Architecture.md) | Purpose, roles, stack, system architecture & 5 Mermaid diagrams |
| 2 | [05 — Setup & Installation Guide](./05_Setup_and_Installation_Guide.md) | Local installation, MongoDB Atlas, `.env`, Gmail App Password & troubleshooting |
| 3 | [02 — Technical Documentation](./02_Technical_Documentation.md) | Repository structure, backend/frontend internals, modules & security controls |
| 4 | [03 — Complete API Documentation](./03_API_Documentation.md) | All real REST endpoints, auth, roles, request/response shapes & errors |
| 5 | [04 — Database Documentation](./04_Database_Documentation.md) | All 13 Mongoose schemas, indexes, constraints, Mermaid ER diagram & tenant rules |
| 6 | [06 — User & Role Workflows](./06_User_and_Role_Workflows.md) | Step-by-step Owner, Garage & Admin flows with DB, notification & email effects |
| 7 | [08 — Email & Notification System](./08_Email_and_Notification_System.md) | Unified `Notification` model, `notificationService`, `emailService`, deduplication & event matrix |
| 8 | [09 — Security & Configuration Guide](./09_Security_and_Configuration_Guide.md) | Auth, `tokenVersion`, tenant isolation, upload safety, token hashing & `NEVER COMMIT` list |
| 9 | [07 — Testing & QA Report](./07_Testing_and_QA_Report.md) | 14 regression suites, live real-data E2E QA results, coverage matrix & limitations |
| 10 | [10 — Deployment & Maintenance Guide](./10_Deployment_and_Maintenance_Guide.md) | Production hosting, HTTPS, secret rotation, backups, monitoring & first-day checklist |
| 11 | [11 — Final Project Status & Release Notes](./11_Final_Project_Status_and_Release_Notes.md) | Completion labels, final 3 E2E fixes & known non-blocking limitations |
| 12 | [12 — Developer Handover Checklist](./12_Developer_Handover_Checklist.md) | Sign-off checklist across source, backend, frontend, DB, security, QA & ops |
