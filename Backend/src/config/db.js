const mongoose = require('mongoose');

const connectDB = async () => {
  const uri = process.env.MONGO_URI || 'mongodb://localhost:27017/autocare360';
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const conn = await mongoose.connect(uri, {
        serverSelectionTimeoutMS: 20000,
        connectTimeoutMS: 20000,
      });
      console.log(`[MongoDB Connected]: ${conn.connection.host}`);
      return conn;
    } catch (error) {
      console.error(`[MongoDB Connection Error] (attempt ${attempt}/${maxAttempts}): ${error.message}`);
      if (attempt === maxAttempts) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
};

mongoose.connection.on('disconnected', () => {
  console.warn('[MongoDB Event]: Database connection disconnected.');
});

mongoose.connection.on('reconnected', () => {
  console.log('[MongoDB Event]: Database connection reconnected.');
});

mongoose.connection.on('error', (err) => {
  console.error('[MongoDB Event Error]:', err.message);
});

module.exports = connectDB;

