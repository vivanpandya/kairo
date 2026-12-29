import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';
const npmCmd = isWindows ? 'npm.cmd' : 'npm';
const npxCmd = isWindows ? 'npx.cmd' : 'npx';

const TEST_MONGO_URI = 'mongodb://127.0.0.1:27018/kairo_test';
const TEST_REDIS_URL = 'redis://127.0.0.1:6380';
const BACKEND_PORT = 4100;
const FRONTEND_PORT = 3100;
const BACKEND_ORIGIN = `http://127.0.0.1:${BACKEND_PORT}`;
const FRONTEND_ORIGIN = `http://127.0.0.1:${FRONTEND_PORT}`;

function run(cmd, args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: rootDir,
      stdio: 'inherit',
      shell: isWindows,
      env: { ...process.env, ...env },
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} ${args.join(' ')} exited with code ${code}`));
    });
  });
}

async function waitForUrl(url, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // keep waiting until ready
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function stopChild(child) {
  if (!child || child.killed) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

async function main() {
  let backendProc;
  let frontendProc;
  let testInfraStarted = false;

  try {
    await run(npmCmd, ['run', 'format:check']);
    await run(npmCmd, ['run', 'lint']);
    await run(npmCmd, ['run', 'typecheck']);
    await run(npmCmd, ['run', 'build:shared']);
    await run(npmCmd, ['run', 'build:backend']);

    console.log('[verify] Starting isolated test MongoDB and Redis...');
    await run('docker', ['compose', '-f', 'compose.test.yaml', 'up', '-d', '--wait']);
    testInfraStarted = true;

    const testEnv = {
      NODE_ENV: 'test',
      PORT: String(BACKEND_PORT),
      APP_ORIGIN: FRONTEND_ORIGIN,
      MONGODB_URI: TEST_MONGO_URI,
      REDIS_URL: TEST_REDIS_URL,
      REDIS_PREFIX: 'kairo:verify',
      JWT_SECRET: 'verify-isolated-jwt-secret-at-least-32-chars-long',
      SESSION_TTL_HOURS: '12',
      AI_PROVIDER: 'test',
      AI_USER_RPM: '60',
      AI_PROJECT_RPM: '120',
      AI_PROJECT_DAILY_CAP: '500',
      AI_MAX_CONCURRENT: '4',
      AUTH_IP_LIMIT_MAX: '100',
      AUTH_ACCOUNT_LIMIT_MAX: '100',
      MAINTENANCE_INTERVAL_MS: '60000',
      MAINTENANCE_GRACE_MS: '15000',
      LOG_LEVEL: 'warn',
    };

    await run(npmCmd, ['run', 'test:coverage'], testEnv);

    console.log('[verify] Building frontend against isolated test backend origin...');
    await run(npmCmd, ['run', 'build:frontend'], {
      BACKEND_ORIGIN,
      NEXT_PUBLIC_SOCKET_ORIGIN: BACKEND_ORIGIN,
    });

    console.log('[verify] Running index setup against isolated test DB...');
    await run(process.execPath, ['backend/dist/scripts/createIndexes.js'], testEnv);

    console.log('[verify] Starting backend and built frontend for E2E & a11y checks...');
    backendProc = spawn(process.execPath, ['backend/dist/server.js'], {
      cwd: rootDir,
      stdio: 'inherit',
      env: { ...process.env, ...testEnv },
    });

    await waitForUrl(`${BACKEND_ORIGIN}/api/v1/health/ready`);

    const standaloneServer = path.join(rootDir, 'frontend/.next/standalone/frontend/server.js');
    if (fs.existsSync(standaloneServer)) {
      const staticSrc = path.join(rootDir, 'frontend/.next/static');
      const staticDst = path.join(rootDir, 'frontend/.next/standalone/frontend/.next/static');
      if (fs.existsSync(staticSrc)) {
        fs.cpSync(staticSrc, staticDst, { recursive: true });
      }
      const publicSrc = path.join(rootDir, 'frontend/public');
      const publicDst = path.join(rootDir, 'frontend/.next/standalone/frontend/public');
      if (fs.existsSync(publicSrc)) {
        fs.cpSync(publicSrc, publicDst, { recursive: true });
      }
      frontendProc = spawn(process.execPath, [standaloneServer], {
        cwd: rootDir,
        stdio: 'inherit',
        env: {
          ...process.env,
          NODE_ENV: 'production',
          HOSTNAME: '127.0.0.1',
          PORT: String(FRONTEND_PORT),
          BACKEND_ORIGIN,
          NEXT_PUBLIC_SOCKET_ORIGIN: BACKEND_ORIGIN,
        },
      });
    } else {
      frontendProc = spawn(
        npxCmd,
        ['next', 'start', '-H', '127.0.0.1', '-p', String(FRONTEND_PORT)],
        {
          cwd: path.join(rootDir, 'frontend'),
          stdio: 'inherit',
          shell: isWindows,
          env: {
            ...process.env,
            NODE_ENV: 'production',
            BACKEND_ORIGIN,
            NEXT_PUBLIC_SOCKET_ORIGIN: BACKEND_ORIGIN,
          },
        },
      );
    }

    await waitForUrl(`${FRONTEND_ORIGIN}/login`);

    await run(
      npxCmd,
      ['playwright', 'test', '--project=chromium-desktop', '--project=mobile-chrome'],
      {
        E2E_FRONTEND_ORIGIN: FRONTEND_ORIGIN,
        E2E_BACKEND_ORIGIN: BACKEND_ORIGIN,
        E2E_MONGODB_URI: TEST_MONGO_URI,
        E2E_REDIS_URL: TEST_REDIS_URL,
        E2E_REDIS_PREFIX: 'kairo:verify',
      },
    );

    console.log('[verify] All verification checks passed.');
  } finally {
    await stopChild(frontendProc);
    await stopChild(backendProc);
    if (testInfraStarted) {
      try {
        await run('docker', ['compose', '-f', 'compose.test.yaml', 'down', '-v']);
      } catch (err) {
        console.warn('[verify] Failed to stop test infra:', err);
      }
    }
  }
}

main().catch((err) => {
  console.error('[verify] FAILED:', err instanceof Error ? err.message : err);
  process.exit(1);
});
