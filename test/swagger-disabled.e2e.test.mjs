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
    const app = await createTestApp({ nodeEnv: 'production' });
    try {
      await request(app.getHttpServer()).get('/docs').expect(404);
      await request(app.getHttpServer()).get('/docs-json').expect(404);
    } finally {
      await app.close();
    }
  });
});
