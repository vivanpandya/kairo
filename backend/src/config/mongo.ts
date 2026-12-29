import mongoose from 'mongoose';
import type { AppLogger } from './logger.js';

export async function connectMongo(uri: string, logger: AppLogger): Promise<typeof mongoose> {
  mongoose.set('strictQuery', true);
  mongoose.set('autoIndex', false);
  const conn = await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 5000,
    socketTimeoutMS: 20000,
  });
  logger.info('Connected to MongoDB');
  return conn;
}

export async function disconnectMongo(logger: AppLogger): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    logger.info('Disconnected from MongoDB');
  }
}

export async function checkMongoReady(timeoutMs = 2000): Promise<boolean> {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
    return false;
  }
  try {
    const pingPromise = mongoose.connection.db.admin().ping();
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Mongo ping timeout')), timeoutMs),
    );
    await Promise.race([pingPromise, timeoutPromise]);
    return true;
  } catch {
    return false;
  }
}
