import process from 'node:process';
import { StandardSchemaValidationPipe, type INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { readTrustedOrigins } from './auth/auth.config.js';

export interface ConfigureAppOptions {
  swagger?: boolean;
}

export function configureApp(app: INestApplication, options: ConfigureAppOptions = {}): void {
  const trustProxy = Number(process.env.TRUST_PROXY ?? '1');
  if (!Number.isInteger(trustProxy) || trustProxy < 0 || trustProxy > 10) {
    throw new Error('TRUST_PROXY must be an integer between 0 and 10');
  }
  app.getHttpAdapter().getInstance().set('trust proxy', trustProxy);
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
