import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import request from 'supertest';
import { createTestApp } from './helpers/app.mjs';

describe('POST /echo', () => {
  let app;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app?.close();
  });

  test('returns the validated message', async () => {
    const res = await request(app.getHttpServer())
      .post('/echo')
      .send({ message: 'hello' })
      .expect(200);
    expect(res.body).toEqual({ message: 'hello' });
  });

  test('rejects an empty message', async () => {
    const res = await request(app.getHttpServer())
      .post('/echo')
      .send({ message: '' })
      .expect(400);
    expect(res.body.statusCode).toBe(400);
    expect(Array.isArray(res.body.message)).toBe(true);
    expect(res.body.message.join(' ')).toContain('message');
  });

  test('rejects unknown properties', async () => {
    const res = await request(app.getHttpServer())
      .post('/echo')
      .send({ message: 'hello', extra: true })
      .expect(400);
    expect(res.body.message.join(' ')).toMatch(/Unrecognized key/);
  });

  test('rejects a request without a body', async () => {
    await request(app.getHttpServer()).post('/echo').expect(400);
  });
});
