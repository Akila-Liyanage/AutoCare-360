const dns = require('dns');

const DEV_ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174',
];

const normalizeOrigin = (rawOrigin) => {
  if (typeof rawOrigin !== 'string') return null;
  const trimmed = rawOrigin.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === '*') return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
};

const parseAllowedOrigins = ({
  nodeEnv = process.env.NODE_ENV || 'development',
  frontendUrls = process.env.FRONTEND_URLS || '',
  frontendUrl = process.env.FRONTEND_URL || '',
} = {}) => {
  const isProd = nodeEnv === 'production';
  const configuredRaw = [frontendUrls, frontendUrl]
    .filter((value) => typeof value === 'string' && value.trim().length > 0)
    .join(',');

  const parsedConfigured = configuredRaw
    .split(',')
    .map((entry) => normalizeOrigin(entry))
    .filter(Boolean);

  if (isProd) {
    return Array.from(new Set(parsedConfigured));
  }

  return Array.from(new Set([...parsedConfigured, ...DEV_ALLOWED_ORIGINS]));
};

const createCorsOptions = (options = {}) => {
  const allowedOrigins = parseAllowedOrigins(options);
  const allowedOriginSet = new Set(allowedOrigins);

  return {
    allowedOrigins,
    origin: (requestOrigin, callback) => {
      // Allow non-browser server-to-server/CLI requests that omit Origin
      if (!requestOrigin) {
        return callback(null, true);
      }

      const normalized = normalizeOrigin(requestOrigin);
      if (normalized && allowedOriginSet.has(normalized)) {
        return callback(null, true);
      }

      const corsError = new Error('CORS policy: Origin not allowed.');
      corsError.statusCode = 403;
      corsError.isCorsError = true;
      return callback(corsError);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    optionsSuccessStatus: 204,
  };
};

/**
 * Restricts public DNS fallback strictly to an explicit, opt-in development
 * troubleshooting flag. Production ALWAYS uses host/system DNS untouched.
 */
const configureOptionalDevDnsFallback = ({
  nodeEnv = process.env.NODE_ENV || 'development',
  enableDevDnsFallback = process.env.ENABLE_DEV_DNS_FALLBACK || 'false',
  dnsModule = dns,
} = {}) => {
  if (nodeEnv === 'production') {
    return { applied: false, reason: 'production_uses_system_dns' };
  }

  if (nodeEnv !== 'development' || String(enableDevDnsFallback).toLowerCase() !== 'true') {
    return { applied: false, reason: 'default_system_dns' };
  }

  try {
    dnsModule.setServers(['8.8.8.8', '1.1.1.1']);
  } catch {
    return { applied: false, reason: 'dns_set_servers_failed' };
  }

  if (!dnsModule.__autocareDevFallbackApplied) {
    const originalLookup = dnsModule.lookup;
    dnsModule.lookup = function autocareDevDnsLookup(hostname, options, callback) {
      if (typeof options === 'function') {
        callback = options;
        options = {};
      }
      originalLookup(hostname, options, (err, address, family) => {
        if (err && (err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN')) {
          dnsModule.resolve4(hostname, (resErr, addresses) => {
            if (!resErr && addresses && addresses.length > 0) {
              if (options && options.all) {
                return callback(null, addresses.map((a) => ({ address: a, family: 4 })));
              }
              return callback(null, addresses[0], 4);
            }
            return callback(err, address, family);
          });
        } else {
          return callback(err, address, family);
        }
      });
    };
    dnsModule.__autocareDevFallbackApplied = true;
  }

  return { applied: true, reason: 'dev_opt_in_dns_fallback' };
};

/**
 * Conservative, non-breaking baseline security headers (without strict CSP
 * that could break Vite assets or cross-origin public vehicle/profile images).
 */
const securityHeadersMiddleware = (req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');

  if (
    process.env.NODE_ENV === 'production' &&
    (req.secure || req.headers['x-forwarded-proto'] === 'https')
  ) {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  }

  next();
};

const SENSITIVE_ERROR_PATTERNS = [
  /mongodb(\+srv)?:\/\//i,
  /[a-zA-Z]:\\[^\s]+/,
  /\/(var|etc|home|usr|root|opt|srv|tmp)\/[^\s]+/i,
  /node_modules/i,
  /JWT_SECRET|MONGO_URI|MONGODB_URI/i,
  /\bat\s+[^\n]+\([^)]+:\d+:\d+\)/,
  /\b(ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EACCES|ENOENT)\b/,
];

const containsSensitiveInternals = (text) => {
  if (typeof text !== 'string' || !text) return false;
  return SENSITIVE_ERROR_PATTERNS.some((pattern) => pattern.test(text));
};

const getSafeErrorMessage = (statusCode, rawMessage, isProd) => {
  if (isProd) {
    if (statusCode >= 500) {
      return 'Internal server error. Please try again later.';
    }
    if (!rawMessage || typeof rawMessage !== 'string' || containsSensitiveInternals(rawMessage)) {
      return statusCode === 403
        ? 'Access denied.'
        : statusCode === 401
          ? 'Authentication required.'
          : 'Request could not be processed.';
    }
    return rawMessage;
  }

  return rawMessage || 'Internal Server Error';
};

const globalErrorHandler = (err, req, res, _next) => {
  const isProd = process.env.NODE_ENV === 'production';

  if (isProd) {
    console.error(`[Unhandled Error] ${req.method} ${req.originalUrl}:`, err.message);
  } else {
    console.error('[Unhandled Error]:', err.stack || err.message);
  }

  if (err.isCorsError) {
    return res.status(403).json({
      success: false,
      message: 'CORS policy: Origin not allowed.',
    });
  }

  // Fail-safe protection against Mongoose buffering timeout leaks
  if (err.name === 'MongooseError' && typeof err.message === 'string' && err.message.includes('buffering timed out')) {
    return res.status(503).json({
      success: false,
      message: 'Database service is temporarily unavailable. Please try again.',
    });
  }

  // Graceful handling of oversized payloads (413 Payload Too Large)
  if (err.type === 'entity.too.large' || err.status === 413 || err.statusCode === 413) {
    return res.status(413).json({
      success: false,
      message: 'The submitted request payload is too large. Please reduce the size or choose another file.',
    });
  }

  // Graceful handling of malformed JSON body
  if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid JSON request payload.',
    });
  }

  const rawStatus = Number(err.statusCode || err.status || (res.statusCode >= 400 ? res.statusCode : 500));
  const statusCode = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 500;
  const safeMessage = getSafeErrorMessage(statusCode, err.message, isProd);

  return res.status(statusCode).json({
    success: false,
    message: safeMessage,
    ...(process.env.NODE_ENV === 'development' && { stack: err.stack }),
  });
};

module.exports = {
  DEV_ALLOWED_ORIGINS,
  normalizeOrigin,
  parseAllowedOrigins,
  createCorsOptions,
  configureOptionalDevDnsFallback,
  securityHeadersMiddleware,
  containsSensitiveInternals,
  getSafeErrorMessage,
  globalErrorHandler,
};
