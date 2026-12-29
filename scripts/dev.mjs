import { spawn } from 'node:child_process';

const isWindows = process.platform === 'win32';
const npmCmd = isWindows ? 'npm.cmd' : 'npm';

const children = [
  spawn(npmCmd, ['run', 'dev', '-w', '@kairo/backend'], { stdio: 'inherit', shell: isWindows }),
  spawn(npmCmd, ['run', 'dev', '-w', '@kairo/frontend'], { stdio: 'inherit', shell: isWindows }),
];

let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) {
      child.kill(signal);
    }
  }
}

for (const child of children) {
  child.on('exit', (code) => {
    if (!shuttingDown && code !== 0 && code !== null) {
      shutdown('SIGTERM');
      process.exitCode = code;
    }
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
