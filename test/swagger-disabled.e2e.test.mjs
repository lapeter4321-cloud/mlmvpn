import process from 'node:process';
import { describe, test } from '@jest/globals';
import request from 'supertest';
import { createTestApp } from './helpers/app.mjs';

describe('Swagger disabled', () => {
  test('hides the Swagger UI and document but keeps the API working', async () => {
    const app = await createTestApp({ swagger: false });
    try {
      await request(app.getHttpServer()).get('/docs').expect(404);
      await request(app.getHttpServer()).get('/docs-json').expect(404);
      await request(app.getHttpServer()).get('/health').expect(200);
    } finally {
      await app.close();
    }
  });

  test('hides Swagger by default when NODE_ENV is production', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    let app;
    try {
      app = await createTestApp();
      await request(app.getHttpServer()).get('/docs').expect(404);
      await request(app.getHttpServer()).get('/docs-json').expect(404);
    } finally {
      if (previous === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = previous;
      }
      await app?.close();
    }
  });
});
