import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function copyIfMissing(sourceRel, targetRel, transform) {
  const sourcePath = path.join(rootDir, sourceRel);
  const targetPath = path.join(rootDir, targetRel);
  if (fs.existsSync(targetPath)) {
    console.log(`[setup] Keeping existing ${targetRel}`);
    return;
  }
  const raw = fs.readFileSync(sourcePath, 'utf8');
  const next = transform ? transform(raw) : raw;
  fs.writeFileSync(targetPath, next, 'utf8');
  console.log(`[setup] Created ${targetRel}`);
}

copyIfMissing('frontend/.env.example', 'frontend/.env.local');
copyIfMissing('backend/.env.example', 'backend/.env', (content) => {
  const secret = crypto.randomBytes(32).toString('base64url');
  return content.replace(/^JWT_SECRET=.*$/m, `JWT_SECRET=${secret}`);
});

console.log('[setup] Local environment files are ready.');
console.log(
  '[setup] Note: AI_PROVIDER defaults to "demo" until you configure GEMINI_API_KEY in backend/.env.',
);
