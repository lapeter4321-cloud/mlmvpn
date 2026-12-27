import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { URL, URLSearchParams } from 'node:url';

const b64url = (value) => Buffer.from(value).toString('base64url');

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/**
 * Minimal loopback OIDC provider. It deliberately supports the Telegram-shaped
 * numeric `id` claim, which is separate from `sub`. Real Telegram credentials
 * are not used; this exercises the official OIDC client and our resolver.
 */
export async function startOidcMock() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const kid = 'm0-04-test-key';
  const jwk = publicKey.export({ format: 'jwk' });
  const codes = new Map();
  const accessTokens = new Map();
  let nextProfile = {
    sub: 'telegram-sub-default',
    id: 1000000001,
    name: 'Telegram Test',
  };
  let issuer = '';

  const signIdToken = (claims) =>
    (() => {
      const header = {
        alg: 'RS256',
        kid,
        typ: 'JWT',
      };
      const input = `${b64url(JSON.stringify(header))}.${b64url(
        JSON.stringify(claims),
      )}`;
      const signature = sign('RSA-SHA256', Buffer.from(input), privateKey);
      return `${input}.${signature.toString('base64url')}`;
    })();

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, issuer);

      if (req.method === 'GET' && url.pathname === '/.well-known/openid-configuration') {
        sendJson(res, 200, {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          userinfo_endpoint: `${issuer}/userinfo`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          authorization_response_iss_parameter_supported: false,
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/jwks') {
        sendJson(res, 200, {
          keys: [{ ...jwk, kid, alg: 'RS256', use: 'sig' }],
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/authorize') {
        const state = url.searchParams.get('state');
        const nonce = url.searchParams.get('nonce');
        const redirectUri = url.searchParams.get('redirect_uri');
        const code = randomUUID();
        codes.set(code, {
          nonce,
          profile: { ...nextProfile },
        });
        if (!redirectUri || !state) {
          sendJson(res, 400, { error: 'invalid_request' });
          return;
        }
        const callback = new URL(redirectUri);
        callback.searchParams.set('code', code);
        callback.searchParams.set('state', state);
        res.writeHead(302, { location: callback.toString() });
        res.end();
        return;
      }

      if (req.method === 'POST' && url.pathname === '/token') {
        const body = new URLSearchParams(await readBody(req));
        const code = body.get('code');
        const stored = code ? codes.get(code) : undefined;
        if (!stored) {
          sendJson(res, 400, { error: 'invalid_grant' });
          return;
        }
        codes.delete(code);
        const now = Math.floor(Date.now() / 1000);
        const profile = stored.profile;
        const claims = {
          iss: issuer,
          sub: profile.sub,
          aud: body.get('client_id') ?? 'telegram-test-client',
          iat: now,
          exp: now + 300,
          nonce: stored.nonce,
          id: profile.id,
          ...(profile.name ? { name: profile.name } : {}),
          ...(profile.email ? { email: profile.email } : {}),
          ...(profile.email !== undefined
            ? { email_verified: profile.emailVerified === true }
            : {}),
        };
        const accessToken = `mock-access-${randomUUID()}`;
        accessTokens.set(accessToken, profile);
        sendJson(res, 200, {
          access_token: accessToken,
          token_type: 'Bearer',
          expires_in: 300,
          id_token: signIdToken(claims),
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/userinfo') {
        const authorization = req.headers.authorization ?? '';
        const accessToken = authorization.startsWith('Bearer ')
          ? authorization.slice('Bearer '.length)
          : '';
        const profile = accessTokens.get(accessToken);
        if (!profile) {
          sendJson(res, 401, { error: 'invalid_token' });
          return;
        }
        sendJson(res, 200, {
          sub: profile.sub,
          id: profile.id,
          ...(profile.name ? { name: profile.name } : {}),
          ...(profile.email ? { email: profile.email } : {}),
          ...(profile.email !== undefined
            ? { email_verified: profile.emailVerified === true }
            : {}),
        });
        return;
      }

      sendJson(res, 404, { error: 'not_found' });
    } catch (error) {
      sendJson(res, 500, { error: 'mock_error', message: String(error) });
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('OIDC mock did not bind to a TCP port');
  }
  issuer = `http://127.0.0.1:${address.port}`;

  return {
    issuer,
    setProfile(profile) {
      nextProfile = { ...profile };
    },
    async stop() {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}
