import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';

/**
 * Tiny loopback stand-in for Resend's POST /emails. The real @nestjs/mail
 * ResendTransport is used unchanged; only the HTTP endpoint is local.
 */
export async function startResendMock() {
  const requests = [];
  let failure = null;

  const server = createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/emails') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ name: 'not_found', message: 'not found' }));
      return;
    }

    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {
        body = raw;
      }
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });

      if (failure) {
        const headers = { 'content-type': 'application/json' };
        if (failure.retryAfter) {
          headers['retry-after'] = failure.retryAfter;
        }
        res.writeHead(failure.status, headers);
        res.end(JSON.stringify({ name: failure.name, message: failure.message }));
        return;
      }

      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: `mock-email-${requests.length}` }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Resend mock did not bind to a TCP port');
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    setFailure(next) {
      failure = next;
    },
    clear() {
      requests.length = 0;
      failure = null;
    },
    async stop() {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}
