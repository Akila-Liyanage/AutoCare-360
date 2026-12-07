/**
 * Lightweight, zero-dependency in-memory fixed-window rate limiter for Express.
 * Uses conservative production thresholds and higher development thresholds
 * so normal local QA is never disrupted while production endpoints are protected.
 */

const getClientIdentifier = (req) => {
  if (typeof req.ip === 'string' && req.ip.trim()) {
    return req.ip.trim();
  }
  if (req.socket && typeof req.socket.remoteAddress === 'string' && req.socket.remoteAddress.trim()) {
    return req.socket.remoteAddress.trim();
  }
  return 'unknown';
};

const createRateLimiter = ({
  name = 'api',
  windowMs = 15 * 60 * 1000,
  max = 100,
  devMax = max * 10,
  message = 'Too many requests. Please try again later.',
  keyGenerator = getClientIdentifier,
} = {}) => {
  const hits = new Map();

  // Periodic garbage collection of expired windows (unref so process/tests exit cleanly)
  const cleanupIntervalMs = Math.max(60 * 1000, Math.min(windowMs, 5 * 60 * 1000));
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits.entries()) {
      if (entry.resetTime <= now) {
        hits.delete(key);
      }
    }
  }, cleanupIntervalMs);

  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }

  const middleware = (req, res, next) => {
    // Allow CORS preflight requests without consuming client rate quota
    if (req.method === 'OPTIONS') {
      return next();
    }

    const isProd = process.env.NODE_ENV === 'production';
    const limit = isProd ? max : devMax;

    const now = Date.now();
    const key = `${name}:${keyGenerator(req)}`;
    let entry = hits.get(key);

    if (!entry || entry.resetTime <= now) {
      entry = { count: 1, resetTime: now + windowMs };
      hits.set(key, entry);
    } else {
      entry.count += 1;
    }

    const remaining = Math.max(0, limit - entry.count);
    const resetSeconds = Math.max(1, Math.ceil((entry.resetTime - now) / 1000));

    res.setHeader('RateLimit-Limit', String(limit));
    res.setHeader('RateLimit-Remaining', String(remaining));
    res.setHeader('RateLimit-Reset', String(resetSeconds));

    if (entry.count > limit) {
      res.setHeader('Retry-After', String(resetSeconds));
      return res.status(429).json({
        success: false,
        message,
        retryAfterSeconds: resetSeconds,
      });
    }

    return next();
  };

  middleware.reset = () => {
    hits.clear();
  };

  middleware.config = {
    name,
    windowMs,
    max,
    devMax,
  };

  return middleware;
};

// Conservative production-safe rate limiters (with higher dev ceilings for local QA)
const generalApiRateLimiter = createRateLimiter({
  name: 'general-api',
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 300,
  devMax: 2000,
  message: 'Too many API requests from this client. Please try again later.',
});

const authLoginRateLimiter = createRateLimiter({
  name: 'auth-login',
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 15,
  devMax: 150,
  message: 'Too many authentication attempts. Please wait before trying again.',
});

const passwordRecoveryRateLimiter = createRateLimiter({
  name: 'password-recovery',
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10,
  devMax: 100,
  message: 'Too many password recovery attempts. Please wait before trying again.',
});

const publicEndpointRateLimiter = createRateLimiter({
  name: 'public-endpoint',
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 60,
  devMax: 300,
  message: 'Too many public lookup requests. Please try again shortly.',
});

module.exports = {
  createRateLimiter,
  generalApiRateLimiter,
  authLoginRateLimiter,
  passwordRecoveryRateLimiter,
  publicEndpointRateLimiter,
};
