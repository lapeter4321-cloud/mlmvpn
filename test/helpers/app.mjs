import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../dist/app.module.js';
import { configureApp } from '../../dist/app.setup.js';

export async function createTestApp(options) {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication();
  app.useLogger(false);
  configureApp(app, options);
  await app.init();
  return app;
}
