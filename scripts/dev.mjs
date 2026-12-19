import { spawn } from 'node:child_process';

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const shell = process.platform === 'win32';

const targets = [
  ['run', 'dev', '-w', '@heximes/api'],
  ['run', 'dev', '-w', '@heximes/web'],
];

const children = targets.map((args) =>
  spawn(npm, args, { stdio: 'inherit', shell, env: process.env }),
);

let closing = false;

function stop(code = 0) {
  if (closing) return;
  closing = true;
  for (const child of children) {
    if (!child.killed) child.kill();
  }
  process.exit(code);
}

for (const child of children) {
  child.on('exit', (code) => {
    if (!closing) stop(code ?? 0);
  });
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
