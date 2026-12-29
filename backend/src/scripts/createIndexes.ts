import { loadConfig } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { connectMongo, disconnectMongo } from '../config/mongo.js';
import { ConversationModel } from '../models/Conversation.js';
import { SessionModel } from '../models/Session.js';
import { TurnModel } from '../models/Turn.js';
import { UserModel } from '../models/User.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);
  await connectMongo(config.mongodbUri, logger);
  try {
    await Promise.all([
      UserModel.createIndexes(),
      SessionModel.createIndexes(),
      ConversationModel.createIndexes(),
      TurnModel.createIndexes(),
    ]);
    logger.info('All Kairo MongoDB indexes created/verified.');
  } finally {
    await disconnectMongo(logger);
  }
}

main().catch((err) => {
  console.error('Index creation failed. Check configuration and service availability.', typeof err);
  process.exit(1);
});
