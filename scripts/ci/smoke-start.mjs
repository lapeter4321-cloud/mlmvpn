import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';

const HEALTH_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 5_000;
const SHUTDOWN_TIMEOUT_MS = 5_000;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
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

async function waitForHealth(port, child, readOutput) {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited with code ${child.exitCode} before becoming healthy.\n${readOutput()}`);
    }
    try {
      const response = await globalThis.fetch(`http://127.0.0.1:${port}/health`, {
        signal: globalThis.AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (response.ok) {
        const body = await response.json();
        if (body.status === 'ok') {
          return;
        }
      }
    } catch {
      // The server is not listening yet.
    }
    await delay(200);
  }
  throw new Error(`Server did not become healthy within ${HEALTH_TIMEOUT_MS} ms.\n${readOutput()}`);
}

function postEcho(port, message) {
  return globalThis.fetch(`http://127.0.0.1:${port}/echo`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message }),
    signal: globalThis.AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

const port = await getFreePort();
let output = '';
const child = spawn(process.execPath, ['dist/main.js'], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: String(port),
    DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://mlmvpn:mlmvpn@localhost:5433/mlmvpn',
    VALKEY_URL: process.env.VALKEY_URL ?? 'redis://localhost:6380',
    AUTH_SECRET: process.env.AUTH_SECRET ?? randomBytes(32).toString('hex'),
    API_BASE_URL: process.env.API_BASE_URL ?? `http://127.0.0.1:${port}`,
    AUTH_TRUSTED_ORIGINS: process.env.AUTH_TRUSTED_ORIGINS ?? `http://127.0.0.1:${port}`,
    TELEGRAM_OIDC_CLIENT_ID: process.env.TELEGRAM_OIDC_CLIENT_ID ?? 'ci-placeholder',
    TELEGRAM_OIDC_CLIENT_SECRET: process.env.TELEGRAM_OIDC_CLIENT_SECRET ?? 'ci-placeholder',
    TELEGRAM_OIDC_ISSUER: process.env.TELEGRAM_OIDC_ISSUER ?? 'https://oauth.telegram.org',
    MAIL_TRANSPORT: process.env.MAIL_TRANSPORT ?? 'file',
    MAIL_FILE_DIRECTORY: process.env.MAIL_FILE_DIRECTORY ?? 'tmp/ci-mail',
    MAIL_FROM: process.env.MAIL_FROM ?? 'no-reply@example.test',
    OUTBOX_STORE: process.env.OUTBOX_STORE ?? 'memory',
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
  await waitForHealth(port, child, () => output);

  const valid = await postEcho(port, 'smoke');
  if (valid.status !== 200) {
    throw new Error(`POST /echo returned ${valid.status} for a valid body.`);
  }

  const invalid = await postEcho(port, '');
  if (invalid.status !== 400) {
    throw new Error(`POST /echo returned ${invalid.status} for an invalid body.`);
  }

  process.stdout.write(`Start smoke passed: /health and /echo on port ${port}.\n`);
} catch (error) {
  failed = true;
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM');
    if (!(await waitForExit(child, SHUTDOWN_TIMEOUT_MS))) {
      child.kill('SIGKILL');
      await waitForExit(child, SHUTDOWN_TIMEOUT_MS);
    }
  }
}

if (failed) {
  process.exitCode = 1;
}
