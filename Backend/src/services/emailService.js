/**
 * Email Service Abstraction for AutoCare 360
 * - Uses real Nodemailer SMTP transport when SMTP environment variables are configured.
 * - Never fakes delivery (`delivered: true`) if SMTP is unavailable or fails.
 * - Only logs development reset codes when NODE_ENV === 'development'.
 * - Never prints OTP codes, passwords, JWTs, or SMTP credentials in production logs.
 * - All HTML email templates escape user-controlled values and avoid tracking pixels.
 */

const BRAND_PRIMARY = '#0056A2';
const BRAND_SUCCESS = '#50B748';
const BRAND_ACCENT = '#00B4EB';
const BRAND_DANGER = '#DC2626';
const BRAND_WARNING = '#D97706';

const isSmtpConfigured = () =>
  Boolean(
    process.env.SMTP_HOST &&
      process.env.SMTP_PORT &&
      process.env.SMTP_USER &&
      process.env.SMTP_PASS
  );

const escapeHtml = (value) => {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

const sanitizeHeaderText = (value) =>
  String(value === null || value === undefined ? '' : value)
    .replace(/[\r\n]+/g, ' ')
    .trim();

const formatDateDisplay = (value) => {
  if (!value) return '';
  try {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return '';
  }
};

const formatCurrencyLkr = (amount) => {
  const num = Number(amount);
  if (!Number.isFinite(num)) return '';
  return `LKR ${num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
};

const resolveSafeFrontendUrl = (pathSegment = '') => {
  const rawBase = typeof process.env.FRONTEND_URL === 'string' ? process.env.FRONTEND_URL.trim() : '';
  if (!rawBase) return '';
  try {
    const parsed = new URL(rawBase);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    const cleanBase = parsed.origin.replace(/\/+$/, '');
    if (!pathSegment) return cleanBase;
    const cleanPath = String(pathSegment).startsWith('/')
      ? String(pathSegment)
      : `/${String(pathSegment)}`;
    return `${cleanBase}${cleanPath}`;
  } catch {
    return '';
  }
};

const buildBrandedEmailTemplate = ({
  title,
  badgeLabel = '',
  badgeColor = BRAND_PRIMARY,
  greetingName = '',
  intro = '',
  detailsRows = [],
  note = '',
  ctaLabel = '',
  ctaPath = '',
}) => {
  const safeTitle = escapeHtml(title);
  const safeBadge = badgeLabel ? escapeHtml(badgeLabel) : '';
  const safeGreeting = greetingName ? `Hello ${escapeHtml(greetingName)},` : 'Hello,';
  const safeIntro = escapeHtml(intro);
  const safeNote = note ? escapeHtml(note) : '';
  const ctaUrl = ctaLabel ? resolveSafeFrontendUrl(ctaPath) : '';

  const validRows = Array.isArray(detailsRows)
    ? detailsRows.filter((row) => row && row.label && row.value !== undefined && row.value !== null && String(row.value).trim() !== '')
    : [];

  const detailsHtml =
    validRows.length > 0
      ? `
      <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse: collapse; margin: 18px 0; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px;">
        <tbody>
          ${validRows
            .map(
              (row) => `
            <tr>
              <td style="padding: 10px 14px; font-size: 13px; color: #475569; font-weight: 600; border-bottom: 1px solid #e2e8f0; width: 42%; vertical-align: top;">${escapeHtml(row.label)}</td>
              <td style="padding: 10px 14px; font-size: 13px; color: #0f172a; font-weight: 500; border-bottom: 1px solid #e2e8f0; vertical-align: top;">${escapeHtml(row.value)}</td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>`
      : '';

  const ctaHtml =
    ctaUrl && ctaLabel
      ? `
      <div style="margin: 22px 0 8px 0;">
        <a href="${escapeHtml(ctaUrl)}" style="display: inline-block; background: ${BRAND_PRIMARY}; color: #ffffff; text-decoration: none; font-size: 14px; font-weight: 600; padding: 11px 20px; border-radius: 6px;">${escapeHtml(ctaLabel)}</a>
      </div>`
      : '';

  const badgeHtml = safeBadge
    ? `<span style="display: inline-block; background: ${badgeColor}; color: #ffffff; font-size: 11px; font-weight: 700; letter-spacing: 0.4px; text-transform: uppercase; padding: 4px 10px; border-radius: 999px; margin-bottom: 10px;">${safeBadge}</span>`
    : '';

  const html = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
</head>
<body style="margin: 0; padding: 0; background: #f1f5f9; font-family: Arial, Helvetica, sans-serif; color: #0f172a;">
  <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background: #f1f5f9; padding: 24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width: 580px; background: #ffffff; border-radius: 10px; overflow: hidden; border: 1px solid #e2e8f0;">
          <tr>
            <td style="background: ${BRAND_PRIMARY}; padding: 18px 24px; border-bottom: 4px solid ${BRAND_ACCENT};">
              <div style="font-size: 19px; font-weight: 700; color: #ffffff; letter-spacing: 0.2px;">AutoCare <span style="color: ${BRAND_SUCCESS};">360</span></div>
              <div style="font-size: 12px; color: #dbeafe; margin-top: 2px;">Digital Vehicle Passport &amp; Verified Service Platform</div>
            </td>
          </tr>
          <tr>
            <td style="padding: 24px;">
              ${badgeHtml}
              <h2 style="margin: 0 0 12px 0; font-size: 19px; color: #0f172a; line-height: 1.35;">${safeTitle}</h2>
              <p style="margin: 0 0 10px 0; font-size: 14px; color: #334155; line-height: 1.6;">${safeGreeting}</p>
              <p style="margin: 0 0 12px 0; font-size: 14px; color: #334155; line-height: 1.6;">${safeIntro}</p>
              ${detailsHtml}
              ${safeNote ? `<p style="margin: 12px 0; font-size: 13px; color: #475569; line-height: 1.6;">${safeNote}</p>` : ''}
              ${ctaHtml}
            </td>
          </tr>
          <tr>
            <td style="background: #f8fafc; padding: 14px 24px; border-top: 1px solid #e2e8f0;">
              <p style="margin: 0; font-size: 12px; color: #64748b; line-height: 1.5;">This is an automated notification from AutoCare 360.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();

  const textLines = [
    `AutoCare 360 — ${sanitizeHeaderText(title)}`,
    '',
    greetingName ? `Hello ${sanitizeHeaderText(greetingName)},` : 'Hello,',
    '',
    String(intro || '').trim(),
  ];

  if (validRows.length > 0) {
    textLines.push('');
    for (const row of validRows) {
      textLines.push(`${row.label}: ${row.value}`);
    }
  }

  if (note) {
    textLines.push('', String(note).trim());
  }

  if (ctaUrl && ctaLabel) {
    textLines.push('', `${ctaLabel}: ${ctaUrl}`);
  }

  textLines.push('', 'This is an automated notification from AutoCare 360.');

  return {
    html,
    text: textLines.join('\n'),
  };
};

const createSmtpTransporter = (options = {}) => {
  if (options.transporter && typeof options.transporter.sendMail === 'function') {
    return { transporter: options.transporter, error: null };
  }

  let nodemailer = options.nodemailer || null;
  if (!nodemailer) {
    try {
      nodemailer = require('nodemailer');
    } catch {
      return {
        transporter: null,
        error: 'SMTP transport package (nodemailer) is not installed.',
      };
    }
  }

  const port = Number(process.env.SMTP_PORT) || 587;
  const secure =
    typeof process.env.SMTP_SECURE === 'string' && process.env.SMTP_SECURE.trim() !== ''
      ? process.env.SMTP_SECURE.trim().toLowerCase() === 'true'
      : port === 465;

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });

  return { transporter, error: null };
};

const sendEmail = async ({ to, subject, text, html, options = {} }) => {
  const recipient = typeof to === 'string' ? to.trim() : '';
  if (!recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    return {
      success: false,
      delivered: false,
      method: 'invalid-recipient',
      error: 'Valid recipient email address is required.',
    };
  }

  const hasCustomTransporter = Boolean(
    options.transporter && typeof options.transporter.sendMail === 'function'
  );

  if (!hasCustomTransporter && !isSmtpConfigured()) {
    if (process.env.NODE_ENV === 'development') {
      console.info(
        `[Email Service (Dev)]: SMTP not configured; skipped outbound email (${sanitizeHeaderText(subject)}).`
      );
    }
    return {
      success: false,
      delivered: false,
      method: 'unconfigured',
      error: 'SMTP email service is not configured for this environment.',
    };
  }

  const { transporter, error: transportErr } = createSmtpTransporter(options);
  if (!transporter) {
    return {
      success: false,
      delivered: false,
      method: 'smtp',
      error: transportErr || 'SMTP transport unavailable.',
    };
  }

  try {
    const fromAddress = process.env.SMTP_FROM || process.env.SMTP_USER || 'noreply@autocare360.local';
    const info = await transporter.sendMail({
      from: fromAddress,
      to: recipient,
      subject: sanitizeHeaderText(subject),
      text,
      html,
    });

    return {
      success: true,
      delivered: true,
      method: 'smtp',
      messageId: info?.messageId || null,
    };
  } catch (err) {
    return {
      success: false,
      delivered: false,
      method: 'smtp',
      error: err?.message || 'Failed to send email via SMTP.',
    };
  }
};

const buildResetEmailContent = (code, expiryMinutes = 10) => {
  const subject = 'AutoCare 360 — Password Reset Verification Code';
  const text = [
    'AutoCare 360 Password Reset',
    '',
    `Your verification code is: ${code}`,
    '',
    `This code expires in ${expiryMinutes} minutes.`,
    'If you did not request a password reset, you can safely ignore this email.',
  ].join('\n');

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; color: #0f172a;">
      <h2 style="color: #0056A2; margin-bottom: 12px;">AutoCare 360 Password Reset</h2>
      <p>Use the verification code below to reset your AutoCare 360 account password:</p>
      <div style="font-size: 28px; font-weight: 700; letter-spacing: 6px; padding: 14px 20px; background: #f1f5f9; border-radius: 8px; text-align: center; margin: 18px 0;">
        ${escapeHtml(code)}
      </div>
      <p style="font-size: 13px; color: #475569;">This code expires in ${escapeHtml(expiryMinutes)} minutes.</p>
      <p style="font-size: 13px; color: #64748b;">If you did not request a password reset, you can safely ignore this email.</p>
    </div>
  `.trim();

  return { subject, text, html };
};

const sendResetCodeEmail = async (email, code, options = {}) => {
  const expiryMinutes = options.expiryMinutes || 10;

  if (isSmtpConfigured()) {
    const { transporter, error: transportErr } = createSmtpTransporter(options);
    if (!transporter) {
      return {
        success: false,
        delivered: false,
        method: 'smtp',
        error: transportErr || 'SMTP transport package (nodemailer) is not installed.',
      };
    }

    try {
      const { subject, text, html } = buildResetEmailContent(code, expiryMinutes);
      const fromAddress = process.env.SMTP_FROM || process.env.SMTP_USER;

      const info = await transporter.sendMail({
        from: fromAddress,
        to: email,
        subject,
        text,
        html,
      });

      return {
        success: true,
        delivered: true,
        method: 'smtp',
        messageId: info?.messageId || null,
      };
    } catch (err) {
      return {
        success: false,
        delivered: false,
        method: 'smtp',
        error: err?.message || 'Failed to send password reset email via SMTP.',
      };
    }
  }

  // Missing SMTP configuration:
  // Only allow console output strictly in NODE_ENV === 'development'
  if (process.env.NODE_ENV === 'development') {
    console.log('----------------------------------------------------');
    console.log(`[Email Service (Dev)]: Password Reset Code for: ${email}`);
    console.log(`[Email Service (Dev)]: Code: [ ${code} ] (Valid for ${expiryMinutes} minutes)`);
    console.log('----------------------------------------------------');

    return {
      success: true,
      delivered: false,
      method: 'dev-console',
    };
  }

  // Production / non-development without SMTP: NEVER log OTP and NEVER fake delivery
  return {
    success: false,
    delivered: false,
    method: 'unconfigured',
    error: 'SMTP email service is not configured for this environment.',
  };
};

// =========================================================================
// Reusable Business-Event Notification Email Functions
// =========================================================================

const sendGarageApprovedEmail = async ({
  to,
  workshopName = '',
  fullName = '',
  verifiedAt = null,
  options = {},
}) => {
  const displayWorkshop = sanitizeHeaderText(workshopName || fullName || 'your garage');
  const verifiedDateStr = formatDateDisplay(verifiedAt);
  const subject = `AutoCare 360 — Garage Account Approved (${displayWorkshop})`;

  const { html, text } = buildBrandedEmailTemplate({
    title: 'Garage Account Approved',
    badgeLabel: 'Verified Partner',
    badgeColor: BRAND_SUCCESS,
    greetingName: fullName || displayWorkshop,
    intro: `Your garage partner account for ${displayWorkshop} has been verified and approved on AutoCare 360.`,
    detailsRows: [
      { label: 'Workshop Name', value: displayWorkshop },
      { label: 'Account Status', value: 'Active (Verified)' },
      ...(verifiedDateStr ? [{ label: 'Verified Date', value: verifiedDateStr }] : []),
    ],
    note: 'You can now sign in to AutoCare 360 to log verified service records, issue quotations and invoices, and manage customer vehicles.',
    ctaLabel: 'Sign In to AutoCare 360',
    ctaPath: '/login',
  });

  return sendEmail({ to, subject, text, html, options });
};

const sendGarageRejectedEmail = async ({
  to,
  workshopName = '',
  fullName = '',
  status = 'suspended',
  rejectionReason = '',
  options = {},
}) => {
  const displayWorkshop = sanitizeHeaderText(workshopName || fullName || 'your garage');
  const normalizedStatus = String(status || 'suspended').trim();
  const statusLabel =
    normalizedStatus.charAt(0).toUpperCase() + normalizedStatus.slice(1).toLowerCase();
  const subject = `AutoCare 360 — Garage Account Status Update (${displayWorkshop})`;

  const detailsRows = [
    { label: 'Workshop Name', value: displayWorkshop },
    { label: 'Account Status', value: statusLabel },
  ];
  if (rejectionReason && String(rejectionReason).trim()) {
    detailsRows.push({ label: 'Reason', value: String(rejectionReason).trim() });
  }

  const { html, text } = buildBrandedEmailTemplate({
    title: 'Garage Verification & Account Update',
    badgeLabel: statusLabel,
    badgeColor: BRAND_DANGER,
    greetingName: fullName || displayWorkshop,
    intro: `Your AutoCare 360 garage account for ${displayWorkshop} has been updated to "${statusLabel}".`,
    detailsRows,
    note: 'If you believe this status change requires review, please contact the AutoCare 360 administration team.',
    ctaLabel: 'View Account',
    ctaPath: '/login',
  });

  return sendEmail({ to, subject, text, html, options });
};

const sendAccountStatusEmail = async ({
  to,
  fullName = '',
  workshopName = '',
  role = '',
  newStatus = '',
  reason = '',
  options = {},
}) => {
  const normalizedStatus = String(newStatus || '').trim().toLowerCase();
  const statusLabel = normalizedStatus
    ? normalizedStatus.charAt(0).toUpperCase() + normalizedStatus.slice(1)
    : 'Updated';
  const isActivated = normalizedStatus === 'active';
  const subject = `AutoCare 360 — Account Status Changed to ${statusLabel}`;

  const detailsRows = [
    ...(fullName ? [{ label: 'Account Holder', value: fullName }] : []),
    ...(workshopName ? [{ label: 'Workshop', value: workshopName }] : []),
    ...(role ? [{ label: 'Account Role', value: role.charAt(0).toUpperCase() + role.slice(1) }] : []),
    { label: 'New Account Status', value: statusLabel },
  ];
  if (reason && String(reason).trim()) {
    detailsRows.push({ label: 'Administrator Note', value: String(reason).trim() });
  }

  const { html, text } = buildBrandedEmailTemplate({
    title: isActivated ? 'Your Account Is Active' : `Account Status: ${statusLabel}`,
    badgeLabel: isActivated ? 'Account Active' : 'Account Notice',
    badgeColor: isActivated ? BRAND_SUCCESS : BRAND_DANGER,
    greetingName: fullName || workshopName,
    intro: isActivated
      ? 'Your AutoCare 360 account has been reactivated and is ready for use.'
      : `Your AutoCare 360 account status has been changed to "${statusLabel}" by a system administrator.`,
    detailsRows,
    note: isActivated
      ? 'You can sign in to continue using AutoCare 360.'
      : 'If you have questions regarding this change, please contact AutoCare 360 support.',
    ctaLabel: 'Go to AutoCare 360',
    ctaPath: '/login',
  });

  return sendEmail({ to, subject, text, html, options });
};

const sendServiceNotificationEmail = async ({
  to,
  ownerName = '',
  vehicleReg = '',
  vehicleMakeModel = '',
  garageName = '',
  serviceDate = null,
  serviceType = '',
  totalCost = null,
  verificationStatus = 'verified',
  options = {},
}) => {
  const regLabel = sanitizeHeaderText(vehicleReg || 'your vehicle');
  const subject = `AutoCare 360 — Verified Service Record Logged (${regLabel})`;
  const formattedDate = formatDateDisplay(serviceDate);
  const formattedCost =
    totalCost !== null && totalCost !== undefined && Number(totalCost) > 0
      ? formatCurrencyLkr(totalCost)
      : '';
  const statusLabel =
    verificationStatus === 'verified'
      ? 'Verified Garage Record'
      : String(verificationStatus || 'Recorded');

  const detailsRows = [
    ...(vehicleReg ? [{ label: 'Vehicle Registration', value: vehicleReg }] : []),
    ...(vehicleMakeModel ? [{ label: 'Vehicle', value: vehicleMakeModel }] : []),
    ...(garageName ? [{ label: 'Workshop / Garage', value: garageName }] : []),
    ...(serviceType ? [{ label: 'Service Type', value: serviceType }] : []),
    ...(formattedDate ? [{ label: 'Service Date', value: formattedDate }] : []),
    ...(formattedCost ? [{ label: 'Total Cost', value: formattedCost }] : []),
    { label: 'Verification Status', value: statusLabel },
  ];

  const { html, text } = buildBrandedEmailTemplate({
    title: 'New Verified Service Record',
    badgeLabel: 'Verified Service',
    badgeColor: BRAND_SUCCESS,
    greetingName: ownerName,
    intro: `${garageName || 'A verified garage'} has logged a service record for your vehicle (${regLabel}).`,
    detailsRows,
    note: 'Sign in to AutoCare 360 to view the full service details and any attached documents securely.',
    ctaLabel: 'View Service History',
    ctaPath: '/service-history',
  });

  return sendEmail({ to, subject, text, html, options });
};

const sendQuotationEmail = async ({
  to,
  ownerName = '',
  vehicleReg = '',
  vehicleMakeModel = '',
  garageName = '',
  quotationNumber = '',
  totalAmount = null,
  validUntil = null,
  options = {},
}) => {
  const regLabel = sanitizeHeaderText(vehicleReg || 'your vehicle');
  const subject = `AutoCare 360 — New Service Quotation ${quotationNumber ? `(${sanitizeHeaderText(quotationNumber)})` : ''} for ${regLabel}`.replace(/\s+/g, ' ');
  const formattedTotal = totalAmount !== null && totalAmount !== undefined ? formatCurrencyLkr(totalAmount) : '';
  const formattedValidUntil = formatDateDisplay(validUntil);

  const detailsRows = [
    ...(quotationNumber ? [{ label: 'Quotation Number', value: quotationNumber }] : []),
    ...(garageName ? [{ label: 'Workshop / Garage', value: garageName }] : []),
    ...(vehicleReg ? [{ label: 'Vehicle Registration', value: vehicleReg }] : []),
    ...(vehicleMakeModel ? [{ label: 'Vehicle', value: vehicleMakeModel }] : []),
    ...(formattedTotal ? [{ label: 'Quoted Total', value: formattedTotal }] : []),
    ...(formattedValidUntil ? [{ label: 'Valid Until', value: formattedValidUntil }] : []),
  ];

  const { html, text } = buildBrandedEmailTemplate({
    title: 'New Service Quotation Received',
    badgeLabel: 'Quotation',
    badgeColor: BRAND_PRIMARY,
    greetingName: ownerName,
    intro: `${garageName || 'A verified garage'} has sent a service quotation for your vehicle (${regLabel}).`,
    detailsRows,
    note: 'Sign in to AutoCare 360 to review the quotation breakdown and accept or decline it.',
    ctaLabel: 'Review Quotation',
    ctaPath: '/vehicles',
  });

  return sendEmail({ to, subject, text, html, options });
};

const sendQuotationStatusEmail = async ({
  to,
  garageName = '',
  ownerName = '',
  vehicleReg = '',
  vehicleMakeModel = '',
  quotationNumber = '',
  status = '',
  totalAmount = null,
  options = {},
}) => {
  const normalizedStatus = String(status || '').trim().toLowerCase();
  const isAccepted = normalizedStatus === 'accepted';
  const statusLabel = normalizedStatus
    ? normalizedStatus.charAt(0).toUpperCase() + normalizedStatus.slice(1)
    : 'Updated';
  const regLabel = sanitizeHeaderText(vehicleReg || 'vehicle');
  const subject = `AutoCare 360 — Quotation ${quotationNumber ? sanitizeHeaderText(quotationNumber) : ''} ${statusLabel} (${regLabel})`.replace(/\s+/g, ' ');
  const formattedTotal = totalAmount !== null && totalAmount !== undefined ? formatCurrencyLkr(totalAmount) : '';

  const detailsRows = [
    ...(quotationNumber ? [{ label: 'Quotation Number', value: quotationNumber }] : []),
    { label: 'Owner Decision', value: statusLabel },
    ...(ownerName ? [{ label: 'Vehicle Owner', value: ownerName }] : []),
    ...(vehicleReg ? [{ label: 'Vehicle Registration', value: vehicleReg }] : []),
    ...(vehicleMakeModel ? [{ label: 'Vehicle', value: vehicleMakeModel }] : []),
    ...(formattedTotal ? [{ label: 'Quoted Amount', value: formattedTotal }] : []),
  ];

  const { html, text } = buildBrandedEmailTemplate({
    title: `Quotation ${statusLabel} by Vehicle Owner`,
    badgeLabel: statusLabel,
    badgeColor: isAccepted ? BRAND_SUCCESS : BRAND_WARNING,
    greetingName: garageName,
    intro: `${ownerName || 'The vehicle owner'} has ${normalizedStatus || 'updated'} quotation ${quotationNumber || ''} for ${regLabel}.`.replace(/\s+/g, ' '),
    detailsRows,
    note: isAccepted
      ? 'The customer has authorized this quotation. You can proceed with scheduling and recording the service in AutoCare 360.'
      : 'Sign in to AutoCare 360 to view quotation details or prepare a revised quotation if needed.',
    ctaLabel: 'Open Garage Quotations',
    ctaPath: '/garage/quotations',
  });

  return sendEmail({ to, subject, text, html, options });
};

const sendInvoiceEmail = async ({
  to,
  ownerName = '',
  vehicleReg = '',
  vehicleMakeModel = '',
  garageName = '',
  invoiceNumber = '',
  invoiceDate = null,
  dueDate = null,
  totalAmount = null,
  serviceType = '',
  options = {},
}) => {
  const regLabel = sanitizeHeaderText(vehicleReg || 'your vehicle');
  const subject = `AutoCare 360 — Service Invoice Issued ${invoiceNumber ? `(${sanitizeHeaderText(invoiceNumber)})` : ''} for ${regLabel}`.replace(/\s+/g, ' ');
  const formattedDate = formatDateDisplay(invoiceDate);
  const formattedDueDate = formatDateDisplay(dueDate);
  const formattedTotal = totalAmount !== null && totalAmount !== undefined ? formatCurrencyLkr(totalAmount) : '';

  const detailsRows = [
    ...(invoiceNumber ? [{ label: 'Invoice Number', value: invoiceNumber }] : []),
    ...(garageName ? [{ label: 'Workshop / Garage', value: garageName }] : []),
    ...(vehicleReg ? [{ label: 'Vehicle Registration', value: vehicleReg }] : []),
    ...(vehicleMakeModel ? [{ label: 'Vehicle', value: vehicleMakeModel }] : []),
    ...(serviceType ? [{ label: 'Service Type', value: serviceType }] : []),
    ...(formattedDate ? [{ label: 'Invoice Date', value: formattedDate }] : []),
    ...(formattedDueDate ? [{ label: 'Due Date', value: formattedDueDate }] : []),
    ...(formattedTotal ? [{ label: 'Total Amount', value: formattedTotal }] : []),
  ];

  const { html, text } = buildBrandedEmailTemplate({
    title: 'Service Invoice Issued',
    badgeLabel: 'Invoice',
    badgeColor: BRAND_PRIMARY,
    greetingName: ownerName,
    intro: `${garageName || 'A verified garage'} has issued a service invoice for your vehicle (${regLabel}).`,
    detailsRows,
    note: 'Sign in to AutoCare 360 to review your service records or scan the workshop QR code to import the verified service bill into your history.',
    ctaLabel: 'View Service History',
    ctaPath: '/service-history',
  });

  return sendEmail({ to, subject, text, html, options });
};

const sendServiceImportConfirmedEmail = async ({
  to,
  garageName = '',
  ownerName = '',
  vehicleReg = '',
  vehicleMakeModel = '',
  invoiceNumber = '',
  serviceType = '',
  serviceDate = null,
  alreadyLinked = false,
  options = {},
}) => {
  const regLabel = sanitizeHeaderText(vehicleReg || 'vehicle');
  const subject = `AutoCare 360 — Owner Confirmed Service Invoice ${invoiceNumber ? `(${sanitizeHeaderText(invoiceNumber)})` : ''}`.trim();
  const formattedDate = formatDateDisplay(serviceDate);

  const detailsRows = [
    ...(invoiceNumber ? [{ label: 'Invoice Number', value: invoiceNumber }] : []),
    ...(vehicleReg ? [{ label: 'Vehicle Registration', value: vehicleReg }] : []),
    ...(vehicleMakeModel ? [{ label: 'Vehicle', value: vehicleMakeModel }] : []),
    ...(serviceType ? [{ label: 'Service Type', value: serviceType }] : []),
    ...(formattedDate ? [{ label: 'Service Date', value: formattedDate }] : []),
    ...(ownerName ? [{ label: 'Confirmed By', value: ownerName }] : []),
    {
      label: 'Import Result',
      value: alreadyLinked ? 'Linked to existing verified service record' : 'Added to owner verified service history',
    },
  ];

  const { html, text } = buildBrandedEmailTemplate({
    title: 'Service Invoice Imported by Owner',
    badgeLabel: 'QR Verified',
    badgeColor: BRAND_SUCCESS,
    greetingName: garageName,
    intro: `The vehicle owner has confirmed and imported verified service invoice ${invoiceNumber || ''} for ${regLabel} into their AutoCare 360 Service History.`.replace(/\s+/g, ' '),
    detailsRows,
    note: 'No further action is required. The service record is now synchronized with the owner’s Digital Vehicle Passport.',
    ctaLabel: 'Open Garage Invoices',
    ctaPath: '/garage/invoices',
  });

  return sendEmail({ to, subject, text, html, options });
};

const sendTransferRequestEmail = async ({
  to,
  recipientName = '',
  senderName = '',
  vehicleReg = '',
  vehicleMakeModel = '',
  transferReason = '',
  message = '',
  options = {},
}) => {
  const regLabel = sanitizeHeaderText(vehicleReg || 'a vehicle');
  const subject = `AutoCare 360 — Vehicle Ownership Transfer Request (${regLabel})`;

  const detailsRows = [
    ...(vehicleReg ? [{ label: 'Vehicle Registration', value: vehicleReg }] : []),
    ...(vehicleMakeModel ? [{ label: 'Vehicle', value: vehicleMakeModel }] : []),
    ...(senderName ? [{ label: 'Initiated By', value: senderName }] : []),
    ...(transferReason ? [{ label: 'Reason', value: transferReason }] : []),
    ...(message ? [{ label: 'Message', value: message }] : []),
  ];

  const { html, text } = buildBrandedEmailTemplate({
    title: 'Incoming Vehicle Ownership Transfer Request',
    badgeLabel: 'Ownership Transfer',
    badgeColor: BRAND_PRIMARY,
    greetingName: recipientName,
    intro: `${senderName || 'A vehicle owner'} has initiated an AutoCare 360 Digital Vehicle Passport ownership transfer for ${regLabel} to your account.`,
    detailsRows,
    note: 'Sign in to AutoCare 360 to review the transfer details and accept or decline the request.',
    ctaLabel: 'Review Transfer Request',
    ctaPath: '/vehicles/transfer',
  });

  return sendEmail({ to, subject, text, html, options });
};

const sendTransferStatusEmail = async ({
  to,
  recipientName = '',
  actorName = '',
  vehicleReg = '',
  vehicleMakeModel = '',
  status = '',
  notes = '',
  options = {},
}) => {
  const normalized = String(status || '').trim().toLowerCase();
  const statusMap = {
    completed: { label: 'Accepted & Completed', color: BRAND_SUCCESS },
    accepted: { label: 'Accepted & Completed', color: BRAND_SUCCESS },
    rejected: { label: 'Declined', color: BRAND_DANGER },
    cancelled: { label: 'Cancelled', color: BRAND_WARNING },
  };
  const info = statusMap[normalized] || {
    label: normalized ? normalized.charAt(0).toUpperCase() + normalized.slice(1) : 'Updated',
    color: BRAND_PRIMARY,
  };

  const regLabel = sanitizeHeaderText(vehicleReg || 'vehicle');
  const subject = `AutoCare 360 — Ownership Transfer ${info.label} (${regLabel})`;

  const detailsRows = [
    ...(vehicleReg ? [{ label: 'Vehicle Registration', value: vehicleReg }] : []),
    ...(vehicleMakeModel ? [{ label: 'Vehicle', value: vehicleMakeModel }] : []),
    { label: 'Transfer Status', value: info.label },
    ...(actorName ? [{ label: 'Updated By', value: actorName }] : []),
    ...(notes ? [{ label: 'Notes', value: notes }] : []),
  ];

  let intro = `The vehicle ownership transfer request for ${regLabel} has been updated to "${info.label}".`;
  if (normalized === 'completed' || normalized === 'accepted') {
    intro = `Your vehicle ownership transfer for ${regLabel} has been accepted and completed. Ownership and vehicle passport access have been transferred, and previous share links were revoked.`;
  } else if (normalized === 'rejected') {
    intro = `Your vehicle ownership transfer request for ${regLabel} was declined by the recipient. You remain the registered owner of this vehicle.`;
  } else if (normalized === 'cancelled') {
    intro = `The pending vehicle ownership transfer request for ${regLabel} was cancelled by the current owner.`;
  }

  const { html, text } = buildBrandedEmailTemplate({
    title: `Ownership Transfer ${info.label}`,
    badgeLabel: info.label,
    badgeColor: info.color,
    greetingName: recipientName,
    intro,
    detailsRows,
    note: 'Sign in to AutoCare 360 to view your transfer history and vehicle ownership status.',
    ctaLabel: 'View Transfers',
    ctaPath: '/vehicles/transfer',
  });

  return sendEmail({ to, subject, text, html, options });
};

const sendDocumentExpiryEmail = async ({
  to,
  ownerName = '',
  documentType = '',
  vehicleId = '',
  vehicleReg = '',
  vehicleMakeModel = '',
  expiryDate = null,
  daysRemaining = null,
  options = {},
}) => {
  const docLabel = sanitizeHeaderText(documentType || 'Vehicle Document');
  const regLabel = sanitizeHeaderText(vehicleReg || 'your vehicle');
  const formattedExpiry = formatDateDisplay(expiryDate);
  const daysNum = Number(daysRemaining);
  const isExpired = Number.isFinite(daysNum) && daysNum < 0;
  const isUrgent = Number.isFinite(daysNum) && daysNum <= 7;

  let timingText = 'is due for renewal soon';
  if (Number.isFinite(daysNum)) {
    if (daysNum < 0) {
      timingText = `expired ${Math.abs(daysNum)} day${Math.abs(daysNum) === 1 ? '' : 's'} ago`;
    } else if (daysNum === 0) {
      timingText = 'expires today';
    } else {
      timingText = `expires in ${daysNum} day${daysNum === 1 ? '' : 's'}`;
    }
  }

  const subject = `AutoCare 360 — ${docLabel} Reminder (${regLabel})`;

  const detailsRows = [
    { label: 'Document Type', value: docLabel },
    ...(vehicleReg ? [{ label: 'Vehicle Registration', value: vehicleReg }] : []),
    ...(vehicleMakeModel ? [{ label: 'Vehicle', value: vehicleMakeModel }] : []),
    ...(formattedExpiry ? [{ label: 'Expiry Date', value: formattedExpiry }] : []),
    ...(Number.isFinite(daysNum)
      ? [
          {
            label: 'Status',
            value:
              daysNum < 0
                ? `Expired (${Math.abs(daysNum)} day${Math.abs(daysNum) === 1 ? '' : 's'} overdue)`
                : daysNum === 0
                ? 'Expires today'
                : `${daysNum} day${daysNum === 1 ? '' : 's'} remaining`,
          },
        ]
      : []),
  ];

  const { html, text } = buildBrandedEmailTemplate({
    title: `${docLabel} Renewal Reminder`,
    badgeLabel: isExpired ? 'Expired' : isUrgent ? 'Urgent Renewal' : 'Upcoming Renewal',
    badgeColor: isExpired || isUrgent ? BRAND_DANGER : BRAND_WARNING,
    greetingName: ownerName,
    intro: `Your ${docLabel} for ${regLabel} ${timingText}. Please renew and update your records in AutoCare 360 to maintain valid compliance.`,
    detailsRows,
    note: 'Sign in to AutoCare 360 to update your compliance dates or upload renewed documents.',
    ctaLabel: 'Open Vehicle Documents',
    ctaPath: vehicleId ? `/vehicles/${encodeURIComponent(String(vehicleId))}/documents` : '/vehicles',
  });

  return sendEmail({ to, subject, text, html, options });
};

module.exports = {
  isSmtpConfigured,
  escapeHtml,
  buildBrandedEmailTemplate,
  buildResetEmailContent,
  sendEmail,
  sendResetCodeEmail,
  sendGarageApprovedEmail,
  sendGarageRejectedEmail,
  sendAccountStatusEmail,
  sendServiceNotificationEmail,
  sendQuotationEmail,
  sendQuotationStatusEmail,
  sendInvoiceEmail,
  sendServiceImportConfirmedEmail,
  sendTransferRequestEmail,
  sendTransferStatusEmail,
  sendDocumentExpiryEmail,
};
