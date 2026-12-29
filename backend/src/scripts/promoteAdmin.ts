import { Types } from 'mongoose';
import { loadConfig } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { connectMongo, disconnectMongo } from '../config/mongo.js';
import { SessionModel } from '../models/Session.js';
import { UserModel } from '../models/User.js';
import { AuditService } from '../services/auditService.js';

async function main(): Promise<void> {
  const userIdArg = process.argv[2];
  if (!userIdArg || !Types.ObjectId.isValid(userIdArg)) {
    console.error('Usage: npm run admin:promote -- <immutable-user-object-id>');
    process.exit(1);
  }

  const config = loadConfig();
  const logger = createLogger('info');
  const auditService = new AuditService(logger);
  await connectMongo(config.mongodbUri, logger);
  try {
    const user = await UserModel.findById(new Types.ObjectId(userIdArg))
      .select('_id emailVerifiedAt role +passkeys')
      .lean()
      .exec();

    if (!user) {
      console.error('No account found for the provided user ID.');
      process.exitCode = 1;
      return;
    }

    if (config.isProduction && (!user.emailVerifiedAt || (user.passkeys?.length ?? 0) === 0)) {
      console.error(
        'Promotion refused: production admin accounts must have a verified email and at least one enrolled passkey.',
      );
      process.exitCode = 1;
      return;
    }

    const updated = await UserModel.findOneAndUpdate(
      { _id: user._id },
      { $set: { role: 'admin' }, $inc: { credentialVersion: 1 } },
      { new: true },
    )
      .select('_id role')
      .lean()
      .exec();

    if (!updated) {
      process.exitCode = 1;
      return;
    }

    // Revoke all old sessions so privileged access requires a fresh MFA login.
    await SessionModel.updateMany(
      { userId: updated._id, revokedAt: null },
      { $set: { revokedAt: new Date() } },
    ).exec();

    auditService.record({
      event: 'admin.role_promoted',
      outcome: 'ok',
      actorUserId: updated._id.toHexString(),
    });
    console.log(
      `Promoted user ${updated._id.toHexString()} to role: ${updated.role}. Old sessions revoked.`,
    );
  } finally {
    await disconnectMongo(logger);
  }
}

main().catch((err) => {
  console.error(
    'Admin promotion failed. Check configuration and service availability.',
    typeof err,
  );
  process.exit(1);
});
