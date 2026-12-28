import { Buffer } from 'node:buffer';
import type { IncomingMessage, ServerResponse } from 'node:http';
import process from 'node:process';
import { StandardSchemaValidationPipe, type INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { readTrustedOrigins } from './auth/auth.config.js';

const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024;

interface RawWebhookRequest extends IncomingMessage {
  rawBody?: Buffer;
  body?: unknown;
  _body?: boolean;
}

/**
 * Lava signs the exact request bytes. This route must therefore not be parsed
 * by the global JSON parser before signature verification. Buffering happens
 * before Nest registers its parsers; the parser then sees `_body` and skips.
 */
function installRawWebhookBodyCapture(app: INestApplication): void {
  app
    .getHttpAdapter()
    .getInstance()
    .use(
      '/webhooks/lava',
      (
        req: RawWebhookRequest,
        res: ServerResponse,
        next: (error?: unknown) => void,
      ) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let finished = false;
        req.on('data', (chunk: Buffer | string) => {
          if (finished) {
            return;
          }
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += buffer.length;
          if (size > MAX_WEBHOOK_BODY_BYTES) {
            finished = true;
            res.writeHead(413, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'webhook body too large' }));
            req.resume();
            return;
          }
          chunks.push(buffer);
        });
        req.on('end', () => {
          if (finished) {
            return;
          }
          const rawBody = Buffer.concat(chunks);
          req.rawBody = rawBody;
          req.body = rawBody;
          req._body = true;
          next();
        });
        req.on('error', (error) => {
          if (!finished) {
            finished = true;
            next(error);
          }
        });
      },
    );
}

export interface ConfigureAppOptions {
  swagger?: boolean;
}

export function configureApp(app: INestApplication, options: ConfigureAppOptions = {}): void {
  const trustProxy = Number(process.env.TRUST_PROXY ?? '1');
  if (!Number.isInteger(trustProxy) || trustProxy < 0 || trustProxy > 10) {
    throw new Error('TRUST_PROXY must be an integer between 0 and 10');
  }
  app.getHttpAdapter().getInstance().set('trust proxy', trustProxy);
  installRawWebhookBodyCapture(app);
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.enableCsrfProtection({ trustedOrigins: readTrustedOrigins() });

  const swaggerEnabled = options.swagger ?? process.env.NODE_ENV !== 'production';
  if (!swaggerEnabled) {
    return;
  }

  const config = new DocumentBuilder()
    .setTitle('mlmvpn API')
    .setDescription('mlmvpn backend API contract')
    .setVersion('0.0.0')
    .build();

  const documentFactory = () => SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('docs', app, documentFactory);
}
