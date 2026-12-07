const getJwtSecret = () => {
  const jwtSecret = process.env.JWT_SECRET;
  if (typeof jwtSecret !== 'string' || jwtSecret.trim().length === 0) {
    throw new Error('JWT_SECRET environment variable is required.');
  }
  return jwtSecret;
};

const validateRequiredEnv = () => {
  getJwtSecret();
};

module.exports = {
  getJwtSecret,
  validateRequiredEnv,
};
