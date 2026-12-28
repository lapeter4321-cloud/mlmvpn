import 'reflect-metadata';
import { URL } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import request from 'supertest';
import { DatabaseService } from '../../dist/db/database.service.js';
import { ReferralService } from '../../dist/referrals/referrals.service.js';
import { createAuthTestApp } from '../auth/helpers/app.mjs';
import { CookieJar } from '../auth/helpers/cookies.mjs';
import {
  migrateAuthDatabase,
  startAuthDatabase,
  truncateAuthTables,
} from '../auth/helpers/database.mjs';
import { startAuthValkey } from '../auth/helpers/valkey.mjs';

class FakeFundingFactPort {
  constructor() {
    this.paid = new Set();
  }

  setPaid(accountId, paid) {
    if (paid) {
      this.paid.add(accountId);
    } else {
      this.paid.delete(accountId);
    }
  }

  async hasActivePaidPeriod(accountId) {
    return this.paid.has(accountId);
  }
}

describe('M2-04 qualification integration', () => {
  let database;
  let valkey;
  let authApp;
  let server;
  let mailbox;
  let dbService;
  let referralService;
  const funding = new FakeFundingFactPort();

  beforeAll(async () => {
    database = await startAuthDatabase();
    await migrateAuthDatabase(database.url);
    valkey = await startAuthValkey();
    authApp = await createAuthTestApp({
      databaseUrl: database.url,
      telegramIssuer: 'https://issuer.invalid',
      valkeyUrl: valkey.url,
      fundingFactPort: funding,
    });
    server = authApp.app.getHttpServer();
    mailbox = authApp.mailbox;
    dbService = authApp.app.get(DatabaseService);
    referralService = authApp.app.get(ReferralService);
  }, 180_000);

  afterAll(async () => {
    await authApp?.close();
    await valkey?.stop();
    await database?.stop();
  }, 120_000);

  beforeEach(async () => {
    await truncateAuthTables(dbService.pool);
    mailbox.clear();
    funding.paid.clear();
  });

  function authHeaders(jar) {
    return jar.header() ? { Cookie: jar.header() } : {};
  }

  function get(path, jar, headers = {}) {
    let req = request(server).get(path);
    for (const [name, value] of Object.entries({
      ...authHeaders(jar),
      ...headers,
    })) {
      req = req.set(name, value);
    }
    return req.then((response) => jar.collect(response));
  }

  function post(path, jar, body, headers = {}) {
    let req = request(server).post(path).send(body);
    if (headers['Sec-Fetch-Site'] === undefined && headers.Origin === undefined) {
      req = req.set('Sec-Fetch-Site', 'same-origin');
    }
    for (const [name, value] of Object.entries({
      ...authHeaders(jar),
      ...headers,
    })) {
      req = req.set(name, value);
    }
    return req.then((response) => jar.collect(response));
  }

  async function login(jar, email) {
    const requestResponse = await post('/auth/magic-link', jar, { email });
    expect(requestResponse.status).toBe(202);
    const mail = mailbox.mails
      .filter((item) => item.to.some((address) => address.address === email))
      .at(-1);
    if (!mail) {
      throw new Error(`No magic-link mail was sent to ${email}`);
    }
    const token = new URL(mail.link('/sign-in/magic').href).searchParams.get(
      'token',
    );
    const consume = await post('/auth/magic-link/consume', jar, { token });
    expect(consume.status).toBe(200);
    const me = await get('/auth/me', jar);
    expect(me.status).toBe(200);
    return me.body;
  }

  async function issueLink(jar) {
    const response = await post('/referrals/links', jar, {});
    expect(response.status).toBe(200);
    return response.body;
  }

  async function attach(jar, token) {
    const response = await post('/referrals/attach', jar, { token });
    expect(response.status).toBe(200);
    return response.body;
  }

  async function qualification(accountId) {
    const result = await dbService.pool.query(
      `SELECT qualified, reason, paid_active, qualified_direct_referrals
         FROM account_qualification
        WHERE account_id = $1`,
      [accountId],
    );
    return result.rows[0];
  }

  async function parentId(accountId) {
    const result = await dbService.pool.query(
      'SELECT parent_id FROM referral_edges WHERE account_id = $1',
      [accountId],
    );
    return result.rows[0]?.parent_id ?? null;
  }

  test('three paid direct referrals qualify their parent', async () => {
    const parentJar = new CookieJar();
    const parent = await login(parentJar, 'q-parent@example.test');
    const parentLink = await issueLink(parentJar);
    const children = [];
    for (let index = 0; index < 3; index += 1) {
      const childJar = new CookieJar();
      const child = await login(
        childJar,
        `q-child-${index}@example.test`,
      );
      funding.setPaid(child.id, true);
      await attach(childJar, parentLink.token);
      children.push(child);
    }

    for (const child of children) {
      expect(await qualification(child.id)).toMatchObject({
        qualified: true,
        reason: 'paid_period',
      });
    }
    expect(await qualification(parent.id)).toMatchObject({
      qualified: true,
      reason: 'qualified_referrals',
      qualified_direct_referrals: 3,
    });
  });

  test('reparent recalculates both the old and the new parent', async () => {
    const parentJar = new CookieJar();
    const parent = await login(parentJar, 'q-old-parent@example.test');
    const parentLink = await issueLink(parentJar);
    const newParentJar = new CookieJar();
    const newParent = await login(
      newParentJar,
      'q-new-parent@example.test',
    );
    const newParentLink = await issueLink(newParentJar);
    const childJar = new CookieJar();
    const child = await login(childJar, 'q-moving-child@example.test');
    funding.setPaid(child.id, true);
    await attach(childJar, parentLink.token);

    const extraJars = [];
    for (let index = 0; index < 2; index += 1) {
      const jar = new CookieJar();
      const extra = await login(jar, `q-extra-${index}@example.test`);
      funding.setPaid(extra.id, true);
      await attach(jar, parentLink.token);
      extraJars.push(jar);
    }
    expect(await qualification(parent.id)).toMatchObject({
      qualified: true,
      qualified_direct_referrals: 3,
    });

    await attach(childJar, newParentLink.token);

    expect(await parentId(child.id)).toBe(newParent.id);
    expect(await qualification(parent.id)).toMatchObject({
      qualified: false,
      qualified_direct_referrals: 2,
    });
    expect(await qualification(newParent.id)).toMatchObject({
      qualified: false,
      qualified_direct_referrals: 1,
    });
  });

  test('deleting a qualified account recalculates its old parent and roots its children', async () => {
    const grandparentJar = new CookieJar();
    const grandparent = await login(
      grandparentJar,
      'q-grandparent@example.test',
    );
    const grandparentLink = await issueLink(grandparentJar);
    const parentJar = new CookieJar();
    const parent = await login(parentJar, 'q-deleted-parent@example.test');
    funding.setPaid(parent.id, true);
    await attach(parentJar, grandparentLink.token);
    const childJar = new CookieJar();
    const child = await login(childJar, 'q-deleted-child@example.test');
    funding.setPaid(child.id, true);
    const parentLink = await issueLink(parentJar);
    await attach(childJar, parentLink.token);

    for (let index = 0; index < 2; index += 1) {
      const jar = new CookieJar();
      const sibling = await login(jar, `q-sibling-${index}@example.test`);
      funding.setPaid(sibling.id, true);
      await attach(jar, grandparentLink.token);
    }
    expect(await qualification(grandparent.id)).toMatchObject({
      qualified: true,
      qualified_direct_referrals: 3,
    });

    const deleted = await request(server)
      .delete('/auth/account')
      .set('Cookie', parentJar.header())
      .set('Sec-Fetch-Site', 'same-origin');
    expect(deleted.status).toBe(204);

    expect(await qualification(parent.id)).toBeUndefined();
    expect(await qualification(grandparent.id)).toMatchObject({
      qualified: false,
      qualified_direct_referrals: 2,
    });
    expect(await parentId(child.id)).toBeNull();
    expect(await qualification(child.id)).toMatchObject({ qualified: true });
  });

  test('concurrent qualified attaches converge without losing a child', async () => {
    const parentJar = new CookieJar();
    const parent = await login(parentJar, 'q-concurrent-parent@example.test');
    const parentLink = await issueLink(parentJar);
    const children = [];
    for (let index = 0; index < 3; index += 1) {
      const childJar = new CookieJar();
      const child = await login(
        childJar,
        `q-concurrent-child-${index}@example.test`,
      );
      funding.setPaid(child.id, true);
      children.push({ child, jar: childJar });
    }

    const responses = await Promise.all(
      children.map(({ jar }) => post('/referrals/attach', jar, { token: parentLink.token })),
    );
    for (const response of responses) {
      expect(response.status).toBe(200);
    }
    expect(await qualification(parent.id)).toMatchObject({
      qualified: true,
      qualified_direct_referrals: 3,
    });
    for (const { child } of children) {
      expect(await parentId(child.id)).toBe(parent.id);
    }
  });

  test('backfill populates qualification for active accounts', async () => {
    const paidJar = new CookieJar();
    const paid = await login(paidJar, 'q-backfill-paid@example.test');
    funding.setPaid(paid.id, true);
    const freeJar = new CookieJar();
    const free = await login(freeJar, 'q-backfill-free@example.test');
    await dbService.pool.query('DELETE FROM account_qualification');

    const processed = await referralService.backfillQualifications();
    expect(processed).toBeGreaterThanOrEqual(2);
    expect(await qualification(paid.id)).toMatchObject({
      qualified: true,
      reason: 'paid_period',
    });
    expect(await qualification(free.id)).toMatchObject({
      qualified: false,
      reason: 'no_qualified_basis',
    });
  });

  test('funding-fact hook recalculates the account and its parent chain', async () => {
    const parentJar = new CookieJar();
    const parent = await login(parentJar, 'q-funding-parent@example.test');
    const parentLink = await issueLink(parentJar);
    const children = [];
    for (let index = 0; index < 3; index += 1) {
      const childJar = new CookieJar();
      const child = await login(
        childJar,
        `q-funding-child-${index}@example.test`,
      );
      await attach(childJar, parentLink.token);
      children.push(child);
    }
    expect(await qualification(parent.id)).toMatchObject({
      qualified: false,
      qualified_direct_referrals: 0,
    });

    for (const child of children) {
      funding.setPaid(child.id, true);
      await referralService.recalculateForFundingChange(child.id);
    }
    expect(await qualification(parent.id)).toMatchObject({
      qualified: true,
      reason: 'qualified_referrals',
      qualified_direct_referrals: 3,
    });
  });
});
