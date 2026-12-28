import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';

export async function startLavaMock() {
  const requests = [];
  let handler = ({ res }) => {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  };

  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      let body = null;
      if (bodyText.trim() !== '') {
        try {
          body = JSON.parse(bodyText);
        } catch {
          body = null;
        }
      }
      const request = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        bodyText,
        body,
      };
      requests.push(request);
      Promise.resolve(handler({ req, res, request })).catch((error) => {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
        }
        if (!res.writableEnded) {
          res.end(JSON.stringify({ error: String(error) }));
        }
      });
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Lava mock did not get a TCP port');
  }

  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    setHandler(next) {
      handler = next;
    },
    async stop() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
