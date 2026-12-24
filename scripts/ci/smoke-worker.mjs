import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';

const START_TIMEOUT_MS = 15_000;
const SHUTDOWN_TIMEOUT_MS = 5_000;
const READY_MARKER = 'Worker process ready';
const STOPPED_MARKER = 'Worker stopped';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForExit(child, timeoutMs) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(true);
      return;
    }
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      resolve(false);
    }, timeoutMs);
    child.once('exit', onExit);
  });
}

let output = '';
const child = spawn(process.execPath, ['dist/worker/main.js'], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://mlmvpn:mlmvpn@127.0.0.1:5433/mlmvpn',
    VALKEY_URL: process.env.VALKEY_URL ?? 'redis://127.0.0.1:6380',
    AUTH_SECRET: process.env.AUTH_SECRET ?? randomBytes(32).toString('hex'),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.setEncoding('utf8');
child.stderr.setEncoding('utf8');
child.stdout.on('data', (chunk) => {
  output += chunk;
});
child.stderr.on('data', (chunk) => {
  output += chunk;
});

let failed = false;
try {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!output.includes(READY_MARKER)) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Worker exited before becoming ready.\n${output}`);
    }
    if (Date.now() > deadline) {
      throw new Error(`Worker did not become ready within ${START_TIMEOUT_MS} ms.\n${output}`);
    }
    await delay(100);
  }

  child.kill('SIGTERM');
  if (!(await waitForExit(child, SHUTDOWN_TIMEOUT_MS))) {
    child.kill('SIGKILL');
    await waitForExit(child, SHUTDOWN_TIMEOUT_MS);
    throw new Error(`Worker did not stop within ${SHUTDOWN_TIMEOUT_MS} ms after SIGTERM.\n${output}`);
  }

  if (process.platform === 'win32') {
    // Windows cannot deliver SIGTERM to a child process; graceful shutdown is covered on POSIX CI and in Compose.
    process.stdout.write('Worker smoke passed: started and was terminated (graceful SIGTERM check is POSIX-only).\n');
  } else {
    if (child.exitCode !== 0) {
      throw new Error(`Worker exited with code ${child.exitCode} after SIGTERM.\n${output}`);
    }
    if (!output.includes(STOPPED_MARKER)) {
      throw new Error(`Worker did not log shutdown after SIGTERM.\n${output}`);
    }
    process.stdout.write('Worker smoke passed: started and exited cleanly on SIGTERM.\n');
  }
} catch (error) {
  failed = true;
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await waitForExit(child, SHUTDOWN_TIMEOUT_MS);
  }
}

if (failed) {
  process.exitCode = 1;
}
