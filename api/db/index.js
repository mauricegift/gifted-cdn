const mongoose = require('mongoose');
mongoose.set('strictQuery', false);
const config = require('../../config');

const connectDB = async () => {
  if (!config.mongoUri) {
    console.error('MONGO_URI is not set; database features are disabled');
    return;
  }
  mongoose.connection.on('error', (error) => console.error('DB connection error:', error));
  try {
    await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 5000 });
    console.log('Database Connected');
  } catch (err) {
    console.error('Failed to connect to DB:', err.message);
  }
};

module.exports = connectDB;
