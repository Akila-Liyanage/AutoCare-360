# 04 — Database Documentation

AutoCare 360 uses **MongoDB Atlas** (`autocare360` database) accessed via **Mongoose 9** (`Backend/src/models/`). All 13 models enable `{ timestamps: true }` (`createdAt`, `updatedAt`).

---

## 1. Entity Relationship Diagram

```mermaid
erDiagram
    User ||--o{ Vehicle : "owns (ownerId)"
    User ||--o{ ServiceRecord : "certifies (garageId)"
    User ||--o{ Quotation : "issues (garageId)"
    User ||--o{ GarageInvoice : "issues (garageId)"
    User ||--o{ Notification : "receives (userId)"
    User ||--o{ ShareLink : "creates (ownerId)"
    User ||--o{ TransferRequest : "initiates/receives"
    User ||--o{ AuditLog : "acts (actorId)"

    Vehicle ||--o{ ServiceRecord : "has (vehicleId)"
    Vehicle ||--o{ VehicleDocument : "stores (vehicleId)"
    Vehicle ||--o{ Expense : "incurs (vehicleId)"
    Vehicle ||--o{ Quotation : "quoted for (vehicleId)"
    Vehicle ||--o{ GarageInvoice : "billed for (vehicleId)"
    Vehicle ||--o{ TransferRequest : "transferred via (vehicleId)"
    Vehicle ||--o{ ShareLink : "shared via (vehicleId)"
    Vehicle ||--o{ Notification : "relates to (vehicleId)"

    GarageInvoice ||--o| ServiceRecord : "1:1 linked (invoiceId / serviceRecordId)"
    GarageInvoice ||--o{ ServiceImportToken : "generates QR (invoiceId)"
    ServiceRecord ||--o| Expense : "auto-syncs (serviceRecordId)"
```

---

## 2. Mongoose Model Reference

### 2.1 `User` (`Backend/src/models/User.js`)
Stores Vehicle Owners, Garage Partners, and System Administrators.

| Field | Type | Required / Default | Constraints / Enum / Notes |
|---|---|---|---|
| `fullName` | String | Required | `trim`, `minlength: 2` |
| `email` | String | Required | `unique`, `lowercase`, `trim`, email regex |
| `phone` | String | Required | `trim` |
| `password` | String | Required | `minlength: 8`; hashed via `bcryptjs` pre-save; stripped in `toJSON` |
| `role` | String | Default `'owner'` | Enum: `['owner', 'garage', 'admin']` |
| `status` | String | Dynamic default | Enum: `['active', 'pending', 'suspended']`; `'pending'` if `role === 'garage'`, else `'active'` |
| `tokenVersion` | Number | Default `0` | Incremented on password reset to invalidate active JWTs |
| `displayName`, `workshopName`, `businessRegNumber`, `accreditationNumber`, `rejectionReason` | String | Default `''` | Workshop & verification metadata |
| `verifiedAt` | Date | Default `null` | Set when Admin verifies/activates a garage |
| `preferredLanguage`, `timezone`, `city`, `country`, `profileImage` | String | Defaults set | User profile & avatar URL |
| `notificationPreferences` | Subdoc | All default `true` | `inAppNotifications`, `serviceReminders`, `documentExpiryAlerts`, `emailNotifications`, `serviceEmails`, `documentExpiryEmails`, `quotationEmails`, `transferEmails` |

---

### 2.2 `Vehicle` (`Backend/src/models/Vehicle.js`)
Digital Vehicle Passport core record.

| Field | Type | Required / Default | Constraints / Indexes |
|---|---|---|---|
| `ownerId` | ObjectId (`User`) | Required | Indexed |
| `registrationNumber` | String | Required | `trim`, `uppercase` |
| `vin` | String | Required | `unique`, indexed, `uppercase`, regex `/^[A-HJ-NPR-Z0-9]{17}$/` |
| `engineNumber` | String | Default `''` | `uppercase` |
| `vehicleType` | String | Required, `'Sedan'` | Enum: `Sedan`, `SUV`, `Hatchback`, `Van`, `Pickup Truck`, `Coupe`, `Motorcycle`, `Wagon`, `Convertible`, `Other` |
| `manufacturer`, `model` | String | Required | `trim` |
| `manufacturingYear` | Number | Required | `1900` to `currentYear + 1` |
| `currentMileage` | Number | Required | `min: 0` |
| `fuelType` | String | Default `'Petrol'` | Enum: `Petrol`, `Diesel`, `Hybrid`, `Electric`, `Plug-in Hybrid`, `Other` |
| `transmission` | String | Default `'Automatic'` | Enum: `Automatic`, `Manual`, `CVT`, `Dual-Clutch`, `Other` |
| `color`, `registrationJurisdiction`, `imageUrl` | String | Defaults set | Vehicle metadata & photo path |
| `insuranceExpiryDate`, `revenueLicenseExpiryDate`, `emissionTestExpiryDate` | Date | Default `null` | Compliance dates (synced automatically on compliance document upload) |
| `insuranceCompany`, `emissionTestCompany` | String | Optional | Insurer / emission test center names |
| `lastServiceDate`, `nextServiceMileage` | Date / Number | Default `null` | Monotonically updated on service/QR import |
| `status` | String | Default `'Active'` | Enum: `['Active', 'In Service', 'Archived']` |

---

### 2.3 `ServiceRecord` (`Backend/src/models/ServiceRecord.js`)
Verified garage maintenance entries and owner self-reported logs.

- **Key Fields:** `vehicleId` (ref `Vehicle`, required, indexed), `garageId` (ref `User`, default `null`, indexed), `garageName`, `technicianName`, `serviceDate` (required), `mileage` (`min: 0`, required), `serviceType` (required), `workPerformed` (required), `partsReplaced` (`[String]`), `labourCost`, `partsCost`, `totalCost` (`min: 0`), `invoiceId` (ref `GarageInvoice`, default `null`), `invoiceNumber`, `invoiceUrl`, `serviceImages` (`[String]`), `notes`.
- **Enums:** `recordSource`: `['verified_garage', 'self_reported']` (default `'verified_garage'`); `verificationStatus`: `['verified', 'pending', 'self_reported']` (default `'pending'`).
- **Indexes:** `{ vehicleId: 1, serviceDate: -1 }`; **partial unique index** `{ invoiceId: 1 }` with `partialFilterExpression: { invoiceId: { $type: 'objectId' } }` enforcing 1:1 invoice-to-service linkage.

---

### 2.4 `VehicleDocument` (`Backend/src/models/VehicleDocument.js`)
Metadata for private vehicle documents stored in `Backend/uploads/documents/`.

- **Key Fields:** `vehicleId` (ref `Vehicle`, required, indexed), `ownerId` (ref `User`, required, indexed), `documentType` (required), `title` (`minlength: 2`, required), `description`, `fileName` (required), `originalName`, `fileUrl` (required, canonical `/api/documents/:id/file`), `mimeType`, `fileSize` (`min: 0`), `issueDate`, `expiryDate` (custom validator: `>= issueDate`), `uploadedBy` (ref `User`, required), `notes`.
- **Enums:** `source`: `['owner_upload', 'verified_garage']`; `verificationStatus`: `['self_reported', 'pending', 'verified']`.
- **Indexes:** `{ vehicleId: 1, createdAt: -1 }`, `{ expiryDate: 1 }` (sparse).

---

### 2.5 `Expense` (`Backend/src/models/Expense.js`)
Owner vehicle expenses (manual + auto-synced from service records) and garage operational expenses.

- **Key Fields:** `vehicleId` (ref `Vehicle`, indexed), `ownerId` (ref `User`, indexed), `garageId` (ref `User`, default `null`, indexed), `serviceRecordId` (ref `ServiceRecord`, default `null`), `category` (required), `title` (required), `description`, `amount` (`min: 0`, required), `expenseDate` (required), `vendor`, `paymentMethod`, `receiptUrl`, `notes`.
- **Enum:** `source`: `['service_record', 'manual']` (default `'manual'`).
- **Indexes:** `{ vehicleId: 1, expenseDate: -1 }`, `{ ownerId: 1, expenseDate: -1 }`, `{ garageId: 1, expenseDate: -1 }`, `{ serviceRecordId: 1 }` (sparse).

---

### 2.6 `Notification` (`Backend/src/models/Notification.js`)
Unified in-app notification & draft collection for all user roles.

- **Key Fields:** `userId` (ref `User`, required, indexed), `vehicleId` (ref `Vehicle`, default `null`, indexed), `title`, `message`, `type` (required unless `deliveryStatus === 'draft'`), `deliveryStatus` (`['draft', 'sent']`, default `'sent'`, indexed), `createdBy` (ref `User`, indexed), `draftMetadata` (`recipient`, `channels`, `scheduledTime`, `recurrence`), `priority` (`['low', 'medium', 'high']`), `status` (`['unread', 'read']`), `reminderDate`, `dueDate`, `source` (`['manual', 'service', 'document', 'system']`), `relatedServiceRecordId`, `relatedDocumentId`, `relatedEntity` (`{ kind, id }`), `metadata` (Mixed), `dedupKey` (String), `emailSentAt` (Date), `isDismissed` (Boolean), `readAt` (Date).
- **Indexes:** `{ userId: 1, createdAt: -1 }`, `{ userId: 1, status: 1 }`, `{ createdBy: 1, deliveryStatus: 1, updatedAt: -1 }`, `{ vehicleId: 1, reminderDate: 1 }`, `{ dueDate: 1 }` (sparse), `{ userId: 1, dedupKey: 1 }` (sparse).

---

### 2.7 `Quotation` (`Backend/src/models/Quotation.js`)
Garage-issued service estimates awaiting Owner decision.

- **Key Fields:** `garageId` (ref `User`, required, indexed), `vehicleId` (ref `Vehicle`, required, indexed), `quotationNumber` (required, `unique`), `items` (`[{ description, quantity >= 1, unitPrice >= 0, total >= 0 }]`), `estimatedLabour`, `estimatedParts`, `totalAmount` (`min: 0`, required), `validUntil` (required), `notes`.
- **Enum:** `status`: `['draft', 'sent', 'accepted', 'declined', 'expired', 'cancelled']` (default `'draft'`, indexed).
- **Indexes:** `{ garageId: 1, createdAt: -1 }`, `{ vehicleId: 1, createdAt: -1 }`.

---

### 2.8 `GarageInvoice` (`Backend/src/models/GarageInvoice.js`)
Garage-issued service bills (standalone or linked 1:1 with `ServiceRecord`).

- **Key Fields:** `garageId` (ref `User`, required, indexed), `vehicleId` (ref `Vehicle`, required, indexed), `serviceRecordId` (ref `ServiceRecord`, default `null`), `serviceDate`, `mileage` (`min: 0`), `serviceType`, `technicianName`, `workPerformed`, `partsReplaced` (`[String]`), `invoiceNumber` (required, `unique`), `items`, `labourCost`, `partsCost`, `taxAmount`, `discountAmount`, `totalAmount` (`min: 0`, required), `paymentStatus` (`['unpaid', 'paid', 'partially_paid', 'cancelled']`, default `'unpaid'`, indexed), `issueDate`, `dueDate`, `notes`.
- **Indexes:** `{ garageId: 1, createdAt: -1 }`, `{ vehicleId: 1, createdAt: -1 }`, **partial unique index** `{ serviceRecordId: 1 }` where `serviceRecordId` is `objectId`.

---

### 2.9 `TransferRequest` (`Backend/src/models/TransferRequest.js`)
Vehicle ownership handover requests.

- **Key Fields:** `vehicleId` (ref `Vehicle`, required, indexed), `fromOwnerId` (ref `User`, required, indexed), `toOwnerId` (ref `User`, default `null`, indexed), `recipientEmail` (required, lowercase, email regex), `recipientName`, `transferReason`, `message`, `status` (`['pending', 'accepted', 'rejected', 'cancelled', 'completed']`, default `'pending'`), `requestedAt`, `respondedAt`, `completedAt`, `verificationCodeHash`, `verificationExpiresAt`, `notes`.
- **Indexes:** `{ vehicleId: 1, createdAt: -1 }`, `{ fromOwnerId: 1, createdAt: -1 }`, `{ toOwnerId: 1, createdAt: -1 }`, `{ recipientEmail: 1, status: 1 }`.

---

### 2.10 `ShareLink` (`Backend/src/models/ShareLink.js`)
Expiring, revocable third-party vehicle access tokens.

- **Key Fields:** `vehicleId` (ref `Vehicle`, required, indexed), `ownerId` (ref `User`, required, indexed), `tokenHash` (required, `unique`, indexed — raw token never stored), `recipientName`, `recipientEmail`, `purpose`, `permissionLevel` (`['full', 'limited', 'selected']`, default `'limited'`), `allowedSections` (`[String]`, canonical `['services', 'documents']`), `expiresAt` (required, indexed), `status` (`['active', 'revoked', 'expired']`, default `'active'`, indexed), `passcodeHash`, `maxViews` (`min: 1`), `viewCount` (`min: 0`), `lastAccessedAt`, `createdBy` (ref `User`, required), `revokedAt`, `notes`.
- **Indexes:** `{ vehicleId: 1, createdAt: -1 }`, `{ ownerId: 1, createdAt: -1 }`, `{ recipientEmail: 1, status: 1 }`.

---

### 2.11 `PasswordReset` (`Backend/src/models/PasswordReset.js`)
Single-use hashed OTP and password-reset token records.

- **Key Fields:** `email` (required, lowercase, indexed), `codeHash` (required), `tokenHash` (default `null`, indexed), `attempts` (default `0`), `maxAttempts` (default `5`), `isVerified` (default `false`), `lockedAt`, `usedAt`, `expiresAt` (required).
- **TTL Index:** `{ expiresAt: 1 }` with `{ expireAfterSeconds: 0 }` automatically purges expired documents.

---

### 2.12 `AuditLog` (`Backend/src/models/AuditLog.js`)
Append-only operational and security activity trail.

- **Key Fields:** `action` (required, indexed), `vehicleId` (ref `Vehicle`, indexed), `actorId` (ref `User`, indexed), `actorRole` (`['owner', 'garage', 'admin', 'guest', 'system']`, indexed), `actorName`, `shareLinkId` (ref `ShareLink`, indexed), `recipientInfo`, `ipAddress`, `userAgent`, `status` (`['success', 'denied', 'failed']`, indexed), `details` (Mixed).
- **Indexes:** `{ createdAt: -1 }`, `{ vehicleId: 1, createdAt: -1 }`, `{ action: 1, createdAt: -1 }`.

---

### 2.13 `ServiceImportToken` (`Backend/src/models/ServiceImportToken.js`)
One-time-use hashed QR tokens linking a Garage Invoice to an Owner Service Record import.

- **Key Fields:** `tokenHash` (required, `unique`, indexed), `invoiceId` (ref `GarageInvoice`, required, indexed), `serviceRecordId` (ref `ServiceRecord`, default `null`), `vehicleId` (ref `Vehicle`, required, indexed), `garageId` (ref `User`, required, indexed), `status` (`['active', 'imported', 'revoked', 'expired']`, default `'active'`, indexed), `expiresAt` (required, indexed), `usedAt`, `usedBy` (ref `User`).
- **Index:** `{ invoiceId: 1, status: 1, createdAt: -1 }`.

---

## 3. Data Governance & Integrity Rules
- **Data Ownership & Tenant Isolation:** Every vehicle-scoped resource validates `vehicle.ownerId === req.user._id` for Owners and `garageId === req.user._id` (plus `status === 'active'`) for Garages.
- **Ownership Transfer Cleanup:** Accepting a `TransferRequest` atomically (or sequentially if standalone Mongo) updates `Vehicle.ownerId`, `VehicleDocument.ownerId`, and `Expense.ownerId` to the new owner (preserving `garageId` provenance untouched) and revokes all active `ShareLink` documents for that vehicle.
- **Notification Deduplication (`dedupKey` & `emailSentAt`):** Compliance expiry reminders construct `expiry:<vehicleId>:<type>:<YYYY-MM-DD>:<window>` (`30d`, `7d`, `due_today`, `expired`). Existing matches skip both duplicate MongoDB insertion and duplicate SMTP email delivery. Successful email delivery stamps `emailSentAt`.
- **User Notification Preferences:** `User.notificationPreferences` governs optional in-app and email alerts while critical/system events (`garage_verification`, `account_status`, security) bypass suppression.
