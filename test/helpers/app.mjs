import 'reflect-metadata';
import process from 'node:process';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../dist/app.module.js';
import { configureApp } from '../../dist/app.setup.js';

const testEnv = {
  HOST: '127.0.0.1',
  PORT: '3000',
  DATABASE_URL: 'postgresql://mlmvpn:mlmvpn@127.0.0.1:5433/mlmvpn',
  VALKEY_URL: 'redis://127.0.0.1:6380',
  AUTH_SECRET: '0123456789abcdef0123456789abcdef',
};

export async function createTestApp(options = {}) {
  const { nodeEnv = 'test', ...configureOptions } = options;
  const env = { ...testEnv, NODE_ENV: nodeEnv };
  const previousEnv = {};
  for (const [key, value] of Object.entries(env)) {
    previousEnv[key] = process.env[key];
    process.env[key] = value;
  }

  try {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = moduleRef.createNestApplication();
    app.useLogger(false);
    configureApp(app, configureOptions);
    await app.init();
    return app;
  } finally {
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}
