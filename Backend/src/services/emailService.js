/**
 * Email Service Abstraction for AutoCare 360
 * - Uses real Nodemailer SMTP transport when SMTP environment variables are configured.
 * - Never fakes delivery (`delivered: true`) if SMTP is unavailable or fails.
 * - Only logs development reset codes when NODE_ENV === 'development'.
 * - Never prints OTP codes in production.
 */

const isSmtpConfigured = () =>
  Boolean(
    process.env.SMTP_HOST &&
      process.env.SMTP_PORT &&
      process.env.SMTP_USER &&
      process.env.SMTP_PASS
  );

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
        ${code}
      </div>
      <p style="font-size: 13px; color: #475569;">This code expires in ${expiryMinutes} minutes.</p>
      <p style="font-size: 13px; color: #64748b;">If you did not request a password reset, you can safely ignore this email.</p>
    </div>
  `.trim();

  return { subject, text, html };
};

const sendResetCodeEmail = async (email, code, options = {}) => {
  const expiryMinutes = options.expiryMinutes || 10;

  if (isSmtpConfigured()) {
    let nodemailer = options.nodemailer || null;
    if (!nodemailer) {
      try {
        nodemailer = require('nodemailer');
      } catch {
        return {
          success: false,
          delivered: false,
          method: 'smtp',
          error: 'SMTP transport package (nodemailer) is not installed.',
        };
      }
    }

    try {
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

module.exports = {
  isSmtpConfigured,
  buildResetEmailContent,
  sendResetCodeEmail,
};
