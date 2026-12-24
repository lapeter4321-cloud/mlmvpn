import process from 'node:process';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import request from 'supertest';
import { createTestApp } from './helpers/app.mjs';

describe('OpenAPI document', () => {
  let app;
  let document;

  beforeAll(async () => {
    app = await createTestApp({ swagger: true });
    const res = await request(app.getHttpServer()).get('/docs-json').expect(200);
    document = res.body;
  });

  afterAll(async () => {
    await app?.close();
  });

  test('publishes the document info', () => {
    expect(document.openapi).toMatch(/^3\./);
    expect(document.info.title).toBe('mlmvpn API');
  });

  test('documents the health endpoint', () => {
    expect(document.paths['/health']?.get).toBeDefined();
  });

  test('documents the echo request schema from Zod', () => {
    const schema = document.paths['/echo']?.post?.requestBody?.content?.['application/json']?.schema;
    expect(schema?.type).toBe('object');
    expect(schema?.properties?.message).toMatchObject({
      type: 'string',
      minLength: 1,
      maxLength: 200,
    });
    expect(schema?.required).toContain('message');
    expect(schema?.additionalProperties).toBe(false);
  });

  test('documents the echo response schema from Zod', () => {
    const schema =
      document.paths['/echo']?.post?.responses?.['200']?.content?.['application/json']?.schema;
    expect(schema?.properties?.message).toMatchObject({ type: 'string' });
  });

  test('serves the Swagger UI', async () => {
    const res = await request(app.getHttpServer()).get('/docs').expect(200);
    expect(res.text).toContain('Swagger UI');
  });

  test('is hermetic to an ambient NODE_ENV=production', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    let ambientApp;
    try {
      ambientApp = await createTestApp();
      await request(ambientApp.getHttpServer()).get('/docs-json').expect(200);
    } finally {
      await ambientApp?.close();
      if (previous === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = previous;
      }
    }
  });
});
