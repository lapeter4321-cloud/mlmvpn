import 'reflect-metadata';
import { URL } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import request from 'supertest';
import { DatabaseService } from '../../dist/db/database.service.js';
import { createAuthTestApp } from '../auth/helpers/app.mjs';
import { CookieJar } from '../auth/helpers/cookies.mjs';
import {
  migrateAuthDatabase,
  startAuthDatabase,
  truncateAuthTables,
} from '../auth/helpers/database.mjs';
import { startAuthValkey } from '../auth/helpers/valkey.mjs';

describe('M2-02 referral links and explicit attach', () => {
  let database;
  let valkey;
  let authApp;
  let server;
  let mailbox;
  let dbService;

  beforeAll(async () => {
    database = await startAuthDatabase();
    await migrateAuthDatabase(database.url);
    valkey = await startAuthValkey();
    authApp = await createAuthTestApp({
      databaseUrl: database.url,
      telegramIssuer: 'https://issuer.invalid',
      valkeyUrl: valkey.url,
    });
    server = authApp.app.getHttpServer();
    mailbox = authApp.mailbox;
    dbService = authApp.app.get(DatabaseService);
  }, 180_000);

  afterAll(async () => {
    await authApp?.close();
    await valkey?.stop();
    await database?.stop();
  }, 120_000);

  beforeEach(async () => {
    await truncateAuthTables(dbService.pool);
    mailbox.clear();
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
    expect(response.body.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(response.body.url).toBe(
      `http://127.0.0.1:3000/r/${response.body.token}`,
    );
    return response.body;
  }

  async function edges(accountId) {
    const result = await dbService.pool.query(
      'SELECT account_id, parent_id FROM referral_edges WHERE account_id = $1',
      [accountId],
    );
    return result.rows;
  }

  async function history(accountId, actions) {
    const result = await dbService.pool.query(
      `SELECT action, previous_parent_id, new_parent_id
         FROM referral_history
        WHERE account_id = $1 AND action = ANY($2::text[])
        ORDER BY created_at, action`,
      [accountId, actions],
    );
    return result.rows;
  }

  test('issue is idempotent and resolution is public and read-only', async () => {
    const jar = new CookieJar();
    const account = await login(jar, 'links-read-only@example.test');
    const first = await issueLink(jar);
    const second = await issueLink(jar);
    expect(second).toEqual(first);
    expect(await edges(account.id)).toHaveLength(0);

    const resolve = await get(`/referrals/links/${first.token}`, new CookieJar());
    expect(resolve.status).toBe(200);
    expect(resolve.body).toEqual({ valid: true });
    expect(await edges(account.id)).toHaveLength(0);

    const invalid = await get('/referrals/links/not-a-token', new CookieJar());
    expect(invalid.status).toBe(200);
    expect(invalid.body).toEqual({ valid: false });
  });

  test('attach requires a signed-in account and creates history once', async () => {
    const inviterJar = new CookieJar();
    const inviter = await login(inviterJar, 'attach-inviter@example.test');
    const inviterLink = await issueLink(inviterJar);
    const memberJar = new CookieJar();
    const member = await login(memberJar, 'attach-member@example.test');

    const anonymous = await post('/referrals/attach', new CookieJar(), {
      token: inviterLink.token,
    });
    expect(anonymous.status).toBe(401);

    const attached = await post('/referrals/attach', memberJar, {
      token: inviterLink.token,
    });
    expect(attached.status).toBe(200);
    expect(attached.body).toEqual({ changed: true });
    expect(await edges(member.id)).toEqual([
      expect.objectContaining({ parent_id: inviter.id }),
    ]);

    const repeated = await post('/referrals/attach', memberJar, {
      token: inviterLink.token,
    });
    expect(repeated.status).toBe(200);
    expect(repeated.body).toEqual({ changed: false });
    expect(await history(member.id, ['attach'])).toHaveLength(1);
  });

  test('reparent replaces the parent, keeps the subtree and records history', async () => {
    const inviterJar = new CookieJar();
    const inviter = await login(inviterJar, 'reparent-inviter@example.test');
    const inviterLink = await issueLink(inviterJar);
    const secondJar = new CookieJar();
    const second = await login(secondJar, 'reparent-second@example.test');
    const secondLink = await issueLink(secondJar);
    const memberJar = new CookieJar();
    const member = await login(memberJar, 'reparent-member@example.test');
    const memberLink = await issueLink(memberJar);
    const childJar = new CookieJar();
    const child = await login(childJar, 'reparent-child@example.test');

    await post('/referrals/attach', memberJar, { token: inviterLink.token });
    await post('/referrals/attach', childJar, { token: memberLink.token });
    // The member's referrer is now the second inviter; the child remains under
    // the member and is not moved to the second inviter.
    await post('/referrals/attach', memberJar, { token: secondLink.token });
    expect(await edges(member.id)).toEqual([
      expect.objectContaining({ parent_id: second.id }),
    ]);
    expect(await edges(child.id)).toEqual([
      expect.objectContaining({ parent_id: member.id }),
    ]);
    expect(inviter.id).not.toBe(second.id);
    expect(await history(member.id, ['attach', 'reparent'])).toHaveLength(2);
  });

  test('self, descendant and unknown-link operations are rejected', async () => {
    const firstJar = new CookieJar();
    const first = await login(firstJar, 'cycle-first@example.test');
    const firstLink = await issueLink(firstJar);
    const secondJar = new CookieJar();
    const second = await login(secondJar, 'cycle-second@example.test');
    const secondLink = await issueLink(secondJar);

    const self = await post('/referrals/attach', firstJar, {
      token: firstLink.token,
    });
    expect(self.status).toBe(400);

    await post('/referrals/attach', firstJar, { token: secondLink.token });
    const cycle = await post('/referrals/attach', secondJar, {
      token: firstLink.token,
    });
    expect(cycle.status).toBe(409);
    expect(await edges(first.id)).toEqual([
      expect.objectContaining({ parent_id: second.id }),
    ]);
    expect(await edges(second.id)).toHaveLength(0);

    const unknown = await post('/referrals/attach', firstJar, {
      token: 'not-a-token',
    });
    expect(unknown.status).toBe(404);
  });

  test('deleting the inviter removes the link and invalidates it', async () => {
    const inviterJar = new CookieJar();
    const inviter = await login(inviterJar, 'deleted-inviter@example.test');
    const link = await issueLink(inviterJar);
    const memberJar = new CookieJar();
    await login(memberJar, 'deleted-inviter-member@example.test');

    const deleteRequest = await request(server)
      .delete('/auth/account')
      .set('Cookie', inviterJar.header())
      .set('Sec-Fetch-Site', 'same-origin');
    expect(deleteRequest.status).toBe(204);
    const deletedAccount = await dbService.pool.query(
      'SELECT status FROM users WHERE id = $1',
      [inviter.id],
    );
    expect(deletedAccount.rows[0].status).toBe('deleted');

    const resolved = await get(`/referrals/links/${link.token}`, new CookieJar());
    expect(resolved.body).toEqual({ valid: false });
    const attach = await post('/referrals/attach', memberJar, {
      token: link.token,
    });
    expect(attach.status).toBe(404);
    expect(await edges(inviter.id)).toHaveLength(0);
  });
});
