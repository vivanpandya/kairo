import { normalizeEmail } from '@kairo/shared';
import { loadConfig } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { connectMongo, disconnectMongo } from '../config/mongo.js';
import { UserModel } from '../models/User.js';

async function main(): Promise<void> {
  const emailArg = process.argv[2];
  if (!emailArg) {
    console.error('Usage: npm run admin:promote -- <user-email>');
    process.exit(1);
  }

  const normalizedEmail = normalizeEmail(emailArg);
  const config = loadConfig();
  const logger = createLogger('warn');
  await connectMongo(config.mongodbUri, logger);
  try {
    const updated = await UserModel.findOneAndUpdate(
      { normalizedEmail },
      { $set: { role: 'admin' } },
      { new: true },
    )
      .select('_id displayName role')
      .lean()
      .exec();

    if (!updated) {
      console.error('No account found for the provided email.');
      process.exitCode = 1;
      return;
    }

    console.log(
      `Promoted user ${updated._id.toHexString()} (${updated.displayName}) to role: ${updated.role}`,
    );
  } finally {
    await disconnectMongo(logger);
  }
}

main().catch((err) => {
  console.error('Admin promotion failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
