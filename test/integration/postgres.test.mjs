import 'reflect-metadata';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { AppModule } from '../../dist/app.module.js';
import { DatabaseService } from '../../dist/db/database.service.js';
import { runtimeProbe } from '../../dist/db/schema.js';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));
const uuidV7Pattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('PostgreSQL 18.7 runtime integration', () => {
  const envOverrides = {
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    DATABASE_URL: '',
    VALKEY_URL: 'redis://127.0.0.1:6380',
    AUTH_SECRET: '0123456789abcdef0123456789abcdef',
    API_BASE_URL: 'http://127.0.0.1:3000',
    AUTH_TRUSTED_ORIGINS: 'https://trusted.example',
    TELEGRAM_OIDC_CLIENT_ID: 'integration-placeholder',
    TELEGRAM_OIDC_CLIENT_SECRET: 'integration-placeholder',
    TELEGRAM_OIDC_ISSUER: 'https://oauth.telegram.org',
    MAIL_TRANSPORT: 'file',
    MAIL_FILE_DIRECTORY: './tmp/integration-mail',
    MAIL_FROM: 'no-reply@example.test',
  };
  const previousEnv = {};
  let container;
  let app;
  let database;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18.7')
      .withDatabase('mlmvpn')
      .withUsername('mlmvpn')
      .withPassword('mlmvpn')
      .start();
    envOverrides.DATABASE_URL = container.getConnectionUri();

    for (const [key, value] of Object.entries(envOverrides)) {
      previousEnv[key] = process.env[key];
      process.env[key] = value;
    }

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    await app.init();
    database = app.get(DatabaseService);
    await migrate(database.db, { migrationsFolder });
  }, 180_000);

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      try {
        await container?.stop();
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
  }, 120_000);

  test('runs PostgreSQL 18.7', async () => {
    const result = await database.pool.query("SELECT current_setting('server_version') AS version");
    expect(result.rows[0].version).toMatch(/^18\.7\b/);
  });

  test('applies the real Drizzle migration and creates runtime_probe', async () => {
    const migrations = await database.pool.query(
      'SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations',
    );
    expect(migrations.rows[0].count).toBeGreaterThanOrEqual(1);

    const columns = await database.pool.query(
      `SELECT column_name, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'runtime_probe'
        ORDER BY ordinal_position`,
    );
    expect(columns.rows.map((column) => column.column_name)).toEqual([
      'id',
      'name',
      'created_at',
    ]);
    const idColumn = columns.rows.find((column) => column.column_name === 'id');
    expect(idColumn.column_default).toContain('uuidv7()');
  });

  test('inserts and selects a runtime_probe row with a UUIDv7 id', async () => {
    const [inserted] = await database.db
      .insert(runtimeProbe)
      .values({ name: 'runtime-probe' })
      .returning();

    expect(inserted.id).toMatch(uuidV7Pattern);
    expect(inserted.name).toBe('runtime-probe');
    expect(inserted.createdAt).toBeInstanceOf(Date);

    const [selected] = await database.db
      .select()
      .from(runtimeProbe)
      .where(eq(runtimeProbe.id, inserted.id));
    expect(selected).toEqual(inserted);
  });

  test('generates distinct UUIDv7 ids for consecutive inserts', async () => {
    const [first] = await database.db
      .insert(runtimeProbe)
      .values({ name: 'first' })
      .returning({ id: runtimeProbe.id });
    const [second] = await database.db
      .insert(runtimeProbe)
      .values({ name: 'second' })
      .returning({ id: runtimeProbe.id });

    expect(first.id).toMatch(uuidV7Pattern);
    expect(second.id).toMatch(uuidV7Pattern);
    expect(second.id).not.toBe(first.id);
  });
});
