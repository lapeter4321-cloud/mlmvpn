import 'reflect-metadata';
import process from 'node:process';
import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers';
import { URL, URLSearchParams } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import request from 'supertest';
import { DatabaseService } from '../../dist/db/database.service.js';
import { PendingReferralService } from '../../dist/referrals/pending-referral.service.js';
import { ReferralService } from '../../dist/referrals/referrals.service.js';
import { UsersRepository } from '../../dist/users/users.repository.js';
import { createAuthTestApp } from './helpers/app.mjs';
import { CookieJar } from './helpers/cookies.mjs';
import {
  migrateAuthDatabase,
  startAuthDatabase,
  truncateAuthTables,
} from './helpers/database.mjs';
import { startOidcMock } from './helpers/oidc-mock.mjs';
import { startAuthValkey } from './helpers/valkey.mjs';

class TestFundingFactPort {
  constructor() {
    this.paid = new Set();
    this.failNext = false;
  }

  async hasActivePaidPeriod(accountId) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('simulated funding fact failure');
    }
    return this.paid.has(accountId);
  }
}

const lavaCalls = [];
const lavaCreateCalls = [];
let lavaCancelResult = {
  status: 'success',
  data: { subscription: null },
};
let lavaCreateResult = {
  status: 'success',
  data: {
    id: 'lava-auth-invoice',
    status: 'NEW',
    amountTotal: { currency: 'RUB', amount: 300 },
    paymentUrl: 'https://pay.lava.test/auth-invoice',
  },
};
const fakeLavaClient = {
  async cancelSubscription(providerSubscriptionId) {
    lavaCalls.push(providerSubscriptionId);
    return lavaCancelResult;
  },
  async createInvoice(request) {
    lavaCreateCalls.push(request);
    return lavaCreateResult;
  },
};

describe('M1-02 auth: official Nest authentication/authorization in AppModule', () => {
  let database;
  let valkey;
  let oidc;
  let authApp;
  let server;
  let mailbox;
  let dbService;
  let usersRepository;
  let referralService;
  let pendingReferrals;
  const fundingPort = new TestFundingFactPort();

  beforeAll(async () => {
    database = await startAuthDatabase();
    await migrateAuthDatabase(database.url);
    valkey = await startAuthValkey();
    oidc = await startOidcMock();
    authApp = await createAuthTestApp({
      databaseUrl: database.url,
      telegramIssuer: oidc.issuer,
      valkeyUrl: valkey.url,
      fundingFactPort: fundingPort,
      lavaClient: fakeLavaClient,
    });
    server = authApp.app.getHttpServer();
    mailbox = authApp.mailbox;
    dbService = authApp.app.get(DatabaseService);
    usersRepository = authApp.app.get(UsersRepository);
    referralService = authApp.app.get(ReferralService);
    pendingReferrals = authApp.app.get(PendingReferralService);
  }, 180_000);

  afterAll(async () => {
    await authApp?.close();
    await valkey?.stop();
    await oidc?.stop();
    await database?.stop();
  }, 120_000);

  beforeEach(async () => {
    await truncateAuthTables(dbService.pool);
    mailbox.clear();
    fundingPort.paid.clear();
    fundingPort.failNext = false;
    lavaCalls.length = 0;
    lavaCreateCalls.length = 0;
    lavaCancelResult = {
      status: 'success',
      data: { subscription: null },
    };
    lavaCreateResult = {
      status: 'success',
      data: {
        id: 'lava-auth-invoice',
        status: 'NEW',
        amountTotal: { currency: 'RUB', amount: 300 },
        paymentUrl: 'https://pay.lava.test/auth-invoice',
      },
    };
  });

  function get(path, jar, headers = {}) {
    let req = request(server).get(path);
    if (jar.header()) {
      req = req.set('Cookie', jar.header());
    }
    for (const [name, value] of Object.entries(headers)) {
      req = req.set(name, value);
    }
    return req.then((response) => jar.collect(response));
  }

  function post(path, jar, body, headers = {}) {
    let req = request(server).post(path).send(body);
    if (jar.header()) {
      req = req.set('Cookie', jar.header());
    }
    if (headers['Sec-Fetch-Site'] === undefined && headers.Origin === undefined) {
      req = req.set('Sec-Fetch-Site', 'same-origin');
    }
    for (const [name, value] of Object.entries(headers)) {
      req = req.set(name, value);
    }
    return req.then((response) => jar.collect(response));
  }

  function put(path, jar, body, headers = {}) {
    let req = request(server).put(path).send(body);
    if (jar.header()) {
      req = req.set('Cookie', jar.header());
    }
    if (headers['Sec-Fetch-Site'] === undefined && headers.Origin === undefined) {
      req = req.set('Sec-Fetch-Site', 'same-origin');
    }
    for (const [name, value] of Object.entries(headers)) {
      req = req.set(name, value);
    }
    return req.then((response) => jar.collect(response));
  }

  function del(path, jar, headers = {}) {
    let req = request(server).delete(path);
    if (jar.header()) {
      req = req.set('Cookie', jar.header());
    }
    if (headers['Sec-Fetch-Site'] === undefined && headers.Origin === undefined) {
      req = req.set('Sec-Fetch-Site', 'same-origin');
    }
    for (const [name, value] of Object.entries(headers)) {
      req = req.set(name, value);
    }
    return req.then((response) => jar.collect(response));
  }

  async function requestMagicLink(jar, email, extra = {}) {
    const response = await post('/auth/magic-link', jar, {
      email,
      ...extra,
    });
    expect(response.status).toBe(202);
    const mail = mailbox.mails
      .filter((item) => item.to.some((address) => address.address === email))
      .at(-1);
    if (!mail) {
      throw new Error(`No magic-link mail was sent to ${email}`);
    }
    const code = mail.text?.match(/^Code: (\d{6})$/m)?.[1];
    return { mail, url: mail.link('/sign-in/magic').href, code };
  }

  async function loginWithMagicLink(jar, email, extra = {}) {
    const message = await requestMagicLink(jar, email, extra);
    const token = new URL(message.url).searchParams.get('token');
    const response = await post('/auth/magic-link/consume', jar, { token });
    expect(response.status).toBe(200);
    return { message, response };
  }

  async function loginWithCode(jar, email, extra = {}) {
    const message = await requestMagicLink(jar, email, extra);
    expect(message.code).toMatch(/^\d{6}$/);
    const response = await post('/auth/magic-link/code', jar, {
      email,
      code: message.code,
    });
    expect(response.status).toBe(200);
    return { message, response };
  }

  async function me(jar) {
    const response = await get('/auth/me', jar);
    expect(response.status).toBe(200);
    return response.body;
  }

  async function issueReferralLink(jar) {
    const response = await post('/referrals/links', jar, {});
    expect(response.status).toBe(200);
    return response.body;
  }

  async function parentId(accountId) {
    const result = await dbService.pool.query(
      'SELECT parent_id FROM referral_edges WHERE account_id = $1',
      [accountId],
    );
    return result.rows[0]?.parent_id ?? null;
  }

  async function pendingCount() {
    const result = await dbService.pool.query(
      'SELECT count(*)::int AS count FROM pending_referrals',
    );
    return result.rows[0].count;
  }

  async function startOidcLogin(
    jar,
    { link = false, finishStatus = 302, referralToken } = {},
  ) {
    const query = new URLSearchParams();
    if (link) {
      query.set('link', 'true');
    }
    if (referralToken) {
      query.set('referralToken', referralToken);
    }
    query.set('redirectTo', '/auth/me');
    const path = `/auth/oidc/telegram/login?${query.toString()}`;
    const login = await get(path, jar, { 'Sec-Fetch-Site': 'same-origin' });
    expect(login.status).toBe(302);

    const authorizationUrl = new URL(login.headers.location);
    const authorize = await globalThis.fetch(authorizationUrl, {
      redirect: 'manual',
    });
    expect(authorize.status).toBe(302);
    const callbackLocation = authorize.headers.get('location');
    expect(callbackLocation).toBeTruthy();
    const callback = new URL(callbackLocation);
    const finish = await get(`${callback.pathname}${callback.search}`, jar);
    expect(finish.status).toBe(finishStatus);
    return { login, finish, authorizationUrl };
  }

  test('unauthenticated /auth/me is rejected by the global authentication guard', async () => {
    const jar = new CookieJar();
    const response = await get('/auth/me', jar);
    expect(response.status).toBe(401);
  });

  test('magic link: request, cookie contract, consume, /auth/me and sign-out', async () => {
    const jar = new CookieJar();
    const message = await requestMagicLink(jar, 'link@example.test');
    expect(message.code).toMatch(/^\d{6}$/);

    const linkRequestCookies = jar.raw('__Host-magic_link_tx');
    expect(linkRequestCookies.length).toBe(1);
    expect(linkRequestCookies[0]).toContain('HttpOnly');
    expect(linkRequestCookies[0]).toContain('Secure');
    expect(linkRequestCookies[0]).toContain('SameSite=Lax');
    expect(linkRequestCookies[0]).toContain('Path=/');

    const token = new URL(message.url).searchParams.get('token');
    const consume = await post('/auth/magic-link/consume', jar, { token });
    expect(consume.status).toBe(200);
    const sidCookie = (consume.headers['set-cookie'] ?? []).find((value) =>
      value.startsWith('__Host-sid='),
    );
    expect(sidCookie).toBeTruthy();
    expect(sidCookie).toContain('HttpOnly');
    expect(sidCookie).toContain('Secure');
    expect(sidCookie).toContain('SameSite=Lax');
    expect(sidCookie).toContain('Path=/');

    const user = await me(jar);
    expect(user.verifiedLoginEmail).toBe('link@example.test');
    expect(user.status).toBe('active');

    const signOut = await post('/auth/sign-out', jar, {});
    expect(signOut.status).toBe(204);
    const afterSignOut = await get('/auth/me', jar);
    expect(afterSignOut.status).toBe(401);
  });

  test('magic-link code signs in once and is stored in the Drizzle magicLinkCodes table', async () => {
    const jar = new CookieJar();
    const { message, response } = await loginWithCode(jar, 'code@example.test');
    expect(message.code).toMatch(/^\d{6}$/);
    expect(response.status).toBe(200);
    const user = await me(jar);
    expect(user.verifiedLoginEmail).toBe('code@example.test');

    const second = await post('/auth/magic-link/code', jar, {
      email: 'code@example.test',
      code: message.code,
    });
    expect(second.status).toBe(401);
  });

  test('CSRF: cross-site writes are rejected; trusted origin is accepted', async () => {
    const jar = new CookieJar();
    const crossSite = await post(
      '/auth/magic-link',
      jar,
      { email: 'csrf@example.test' },
      {
        Origin: 'https://evil.example',
        'Sec-Fetch-Site': 'cross-site',
      },
    );
    expect(crossSite.status).toBe(403);

    const trusted = await post(
      '/auth/magic-link',
      jar,
      { email: 'trusted@example.test' },
      { Origin: 'https://trusted.example' },
    );
    expect(trusted.status).toBe(202);
    expect(
      mailbox.mails.some((mail) =>
        mail.to.some((address) => address.address === 'trusted@example.test'),
      ),
    ).toBe(true);
  });

  test('session cookie is ignored for cross-site writes and trusted origin can sign out', async () => {
    const jar = new CookieJar();
    await loginWithMagicLink(jar, 'session-csrf@example.test');
    expect((await me(jar)).verifiedLoginEmail).toBe('session-csrf@example.test');

    const crossSiteSignOut = await post(
      '/auth/sign-out',
      jar,
      {},
      {
        Origin: 'https://evil.example',
        'Sec-Fetch-Site': 'cross-site',
      },
    );
    expect(crossSiteSignOut.status).toBe(403);
    expect((await me(jar)).verifiedLoginEmail).toBe('session-csrf@example.test');

    const trustedSignOut = await post(
      '/auth/sign-out',
      jar,
      {},
      { Origin: 'https://trusted.example' },
    );
    expect(trustedSignOut.status).toBe(204);
    expect((await get('/auth/me', jar)).status).toBe(401);
  });

  test('Telegram OIDC creates an emailless user and stores numeric id separately from sub', async () => {
    const jar = new CookieJar();
    oidc.setProfile({
      sub: 'tg-sub-only',
      id: 1000000001,
      name: 'Telegram Only',
    });
    const { finish } = await startOidcLogin(jar);
    expect(finish.headers.location).toBe('/auth/me');

    const user = await me(jar);
    expect(user.verifiedLoginEmail).toBeNull();
    expect(user.status).toBe('active');

    const identity = await usersRepository.findIdentity(
      'telegram',
      'tg-sub-only',
    );
    expect(identity).toEqual({
      userId: user.id,
      provider: 'telegram',
      subject: 'tg-sub-only',
      externalNumericId: 1000000001,
    });

    const storedUser = await usersRepository.findById(user.id);
    expect(storedUser?.verifiedLoginEmail).toBeNull();
  });

  test('explicit Telegram linking attaches the identity to the signed-in account only', async () => {
    const jar = new CookieJar();
    await loginWithMagicLink(jar, 'explicit-link@example.test');
    const emailUser = await me(jar);

    oidc.setProfile({ sub: 'tg-link-sub', id: 1000000002 });
    const linked = await startOidcLogin(jar, { link: true });
    expect(linked.finish.status).toBe(302);

    const linkedUser = await me(jar);
    expect(linkedUser.id).toBe(emailUser.id);
    expect(linkedUser.verifiedLoginEmail).toBe('explicit-link@example.test');
    expect(
      await usersRepository.findIdentity('telegram', 'tg-link-sub'),
    ).toEqual({
      userId: emailUser.id,
      provider: 'telegram',
      subject: 'tg-link-sub',
      externalNumericId: 1000000002,
    });

    const linkedSessionCookie = jar.get('__Host-sid');
    expect(linkedSessionCookie).toBeTruthy();
    expect(jar.header()).not.toContain('__Host-oidc_tx');

    await post('/auth/sign-out', jar, {});
    const telegramJar = new CookieJar();
    await startOidcLogin(telegramJar);
    const telegramUser = await me(telegramJar);
    expect(telegramUser.id).toBe(emailUser.id);
    expect(telegramUser.verifiedLoginEmail).toBe('explicit-link@example.test');
  });

  test('Telegram OIDC does not auto-merge an account by a matching verified email', async () => {
    const emailJar = new CookieJar();
    await loginWithMagicLink(emailJar, 'no-auto-merge@example.test');
    const emailUser = await me(emailJar);
    await post('/auth/sign-out', emailJar, {});

    oidc.setProfile({
      sub: 'tg-no-auto-merge',
      id: 1000000003,
      email: 'no-auto-merge@example.test',
      emailVerified: true,
    });
    const telegramJar = new CookieJar();
    await startOidcLogin(telegramJar);
    const telegramUser = await me(telegramJar);

    expect(telegramUser.id).not.toBe(emailUser.id);
    expect(telegramUser.verifiedLoginEmail).toBeNull();
    expect(
      await usersRepository.findIdentity('telegram', 'tg-no-auto-merge'),
    ).toMatchObject({ userId: telegramUser.id });
    expect(
      await usersRepository.findByVerifiedLoginEmail('no-auto-merge@example.test'),
    ).toMatchObject({ id: emailUser.id });
    expect(await usersRepository.findById(emailUser.id)).toMatchObject({
      verifiedLoginEmail: 'no-auto-merge@example.test',
    });
  });

  test('explicit link flow without a signed-in session is rejected', async () => {
    const jar = new CookieJar();
    oidc.setProfile({ sub: 'tg-link-without-session', id: 1000000004 });
    const response = await get('/auth/oidc/telegram/login?link=true', jar, {
      'Sec-Fetch-Site': 'same-origin',
    });
    expect(response.status).toBe(401);
  });

  test('deleting a user invalidates the existing session on the next request', async () => {
    const jar = new CookieJar();
    await loginWithMagicLink(jar, 'deleted-session@example.test');
    const user = await me(jar);
    await dbService.pool.query(
      "UPDATE users SET status = 'deleted' WHERE id = $1",
      [user.id],
    );
    const response = await get('/auth/me', jar);
    expect(response.status).toBe(401);
  });

  test('billing email is settable and payment initiation returns the Lava checkout URL', async () => {
    const previous = {
      one: process.env.LAVA_OFFER_ID_ONE_TIME,
      recurring: process.env.LAVA_OFFER_ID_RECURRING,
    };
    process.env.LAVA_OFFER_ID_ONE_TIME = 'offer-api-one-time';
    process.env.LAVA_OFFER_ID_RECURRING = 'offer-api-recurring';
    try {
      const jar = new CookieJar();
      await loginWithMagicLink(jar, 'billing-payment@example.test');
      let profile = await me(jar);
      expect(profile.billingEmail).toBeNull();
      const updated = await put('/auth/me/billing-email', jar, {
        billingEmail: 'billing-payment@example.test',
      });
      expect(updated.status).toBe(200);
      expect(updated.body).toEqual({
        billingEmail: 'billing-payment@example.test',
      });
      profile = await me(jar);
      expect(profile.billingEmail).toBe('billing-payment@example.test');

      const payment = await post(
        '/billing/payments',
        jar,
        { variant: 'one_time' },
        { 'Idempotency-Key': 'auth-payment-1' },
      );
      expect(payment.status).toBe(201);
      expect(payment.body).toMatchObject({
        status: 'pending',
        paymentUrl: 'https://pay.lava.test/auth-invoice',
        replayed: false,
      });
      expect(lavaCreateCalls).toHaveLength(1);
      expect(lavaCreateCalls[0]).toMatchObject({
        email: 'billing-payment@example.test',
        offerId: 'offer-api-one-time',
        periodicity: 'ONE_TIME',
      });
      const replay = await post(
        '/billing/payments',
        jar,
        { variant: 'one_time' },
        { 'Idempotency-Key': 'auth-payment-1' },
      );
      expect(replay.status).toBe(200);
      expect(replay.body.replayed).toBe(true);
      expect(lavaCreateCalls).toHaveLength(1);

      lavaCreateResult = {
        status: 'success',
        data: {
          id: 'lava-auth-invoice-2',
          status: 'NEW',
          amountTotal: { currency: 'RUB', amount: 300 },
          paymentUrl: 'https://pay.lava.test/auth-invoice-2',
        },
      };
      const recurring = await post(
        '/billing/payments',
        jar,
        { variant: 'recurring' },
        { 'Idempotency-Key': 'auth-payment-2' },
      );
      expect(recurring.status).toBe(201);
      expect(lavaCreateCalls[1]).toMatchObject({
        offerId: 'offer-api-recurring',
        periodicity: 'MONTHLY',
      });

      lavaCreateResult = {
        status: 'unknown',
        error: {
          kind: 'network',
          message: 'timeout',
          code: null,
          httpStatus: null,
          details: null,
          retryAfterSeconds: null,
        },
      };
      const unknown = await post(
        '/billing/payments',
        jar,
        { variant: 'one_time' },
        { 'Idempotency-Key': 'auth-payment-unknown' },
      );
      expect(unknown.status).toBe(202);
      expect(unknown.body).toMatchObject({
        status: 'unknown',
        paymentUrl: null,
      });

      lavaCreateResult = {
        status: 'rejected',
        error: {
          kind: 'validation',
          message: 'invalid offer',
          code: null,
          httpStatus: 400,
          details: null,
          retryAfterSeconds: null,
        },
      };
      const rejected = await post(
        '/billing/payments',
        jar,
        { variant: 'one_time' },
        { 'Idempotency-Key': 'auth-payment-rejected' },
      );
      expect(rejected.status).toBe(422);
      expect(rejected.body).toMatchObject({
        status: 'failed',
        paymentUrl: null,
      });

      const missingKey = await post('/billing/payments', jar, {
        variant: 'one_time',
      });
      expect(missingKey.status).toBe(400);
    } finally {
      if (previous.one === undefined) {
        delete process.env.LAVA_OFFER_ID_ONE_TIME;
      } else {
        process.env.LAVA_OFFER_ID_ONE_TIME = previous.one;
      }
      if (previous.recurring === undefined) {
        delete process.env.LAVA_OFFER_ID_RECURRING;
      } else {
        process.env.LAVA_OFFER_ID_RECURRING = previous.recurring;
      }
    }
  });

  test('account deletion requires an active session', async () => {
    const response = await del('/auth/account', new CookieJar());
    expect(response.status).toBe(401);
  });

  test('account deletion rejects a cross-site request without deleting the account', async () => {
    const jar = new CookieJar();
    await loginWithMagicLink(jar, 'csrf-delete@example.test');
    const user = await me(jar);

    const response = await del('/auth/account', jar, {
      Origin: 'https://evil.example',
      'Sec-Fetch-Site': 'cross-site',
    });
    expect(response.status).toBe(403);
    expect((await me(jar)).id).toBe(user.id);
  });

  test('account deletion cancels an active Lava subscription', async () => {
    const jar = new CookieJar();
    await loginWithMagicLink(jar, 'delete-lava@example.test');
    const user = await me(jar);
    const providerSubscriptionId = `lava-sub-${randomUUID()}`;
    await dbService.pool.query(
      `INSERT INTO billing_subscriptions
        (account_id, provider, provider_subscription_id, status)
       VALUES ($1, 'lava', $2, 'active')`,
      [user.id, providerSubscriptionId],
    );
    const deleted = await del('/auth/account', jar);
    expect(deleted.status).toBe(204);
    expect(lavaCalls).toEqual([providerSubscriptionId]);
    const incidentCount = await dbService.pool.query(
      'SELECT count(*)::int AS count FROM integration_incidents',
    );
    expect(incidentCount.rows[0].count).toBe(0);
  });

  test('deletion stays terminal when Lava cancellation outcome is unknown and records an incident', async () => {
    const jar = new CookieJar();
    await loginWithMagicLink(jar, 'delete-lava-unknown@example.test');
    const user = await me(jar);
    const providerSubscriptionId = `lava-sub-${randomUUID()}`;
    await dbService.pool.query(
      `INSERT INTO billing_subscriptions
        (account_id, provider, provider_subscription_id, status)
       VALUES ($1, 'lava', $2, 'active')`,
      [user.id, providerSubscriptionId],
    );
    lavaCancelResult = {
      status: 'unknown',
      error: {
        kind: 'network',
        message: 'Lava API request timed out',
        code: null,
        httpStatus: null,
        details: null,
        retryAfterSeconds: null,
      },
    };
    const deleted = await del('/auth/account', jar);
    expect(deleted.status).toBe(204);
    expect(lavaCalls).toEqual([providerSubscriptionId]);
    const status = await dbService.pool.query(
      'SELECT status FROM users WHERE id = $1',
      [user.id],
    );
    expect(status.rows[0].status).toBe('deleted');
    const incident = await dbService.pool.query(
      `SELECT status, type, provider_subscription_id, reason
       FROM integration_incidents
       WHERE provider_subscription_id = $1`,
      [providerSubscriptionId],
    );
    expect(incident.rows).toEqual([
      {
        status: 'open',
        type: 'subscription_cancel',
        provider_subscription_id: providerSubscriptionId,
        reason: 'unknown:network',
      },
    ]);
  });

  test('account deletion is terminal, revokes sessions and releases email/Telegram identity', async () => {
    const jar = new CookieJar();
    await loginWithMagicLink(jar, 'delete-account@example.test');
    const user = await me(jar);
    await usersRepository.setBillingEmail(user.id, 'billing@example.test');

    const secondJar = new CookieJar();
    await loginWithMagicLink(secondJar, 'delete-account@example.test');

    oidc.setProfile({ sub: 'tg-delete-account', id: 1000000007 });
    await startOidcLogin(jar, { link: true });

    const deleted = await del('/auth/account', jar);
    expect(deleted.status).toBe(204);
    expect(jar.get('__Host-sid')).toBeUndefined();
    expect((await get('/auth/me', jar)).status).toBe(401);
    expect((await get('/auth/me', secondJar)).status).toBe(401);

    expect(await usersRepository.findById(user.id)).toMatchObject({
      status: 'deleted',
      verifiedLoginEmail: null,
      billingEmail: null,
    });
    expect(
      await usersRepository.findIdentity('telegram', 'tg-delete-account'),
    ).toBeNull();

    const sessions = await dbService.pool.query(
      'SELECT count(*)::int AS count FROM sessions WHERE user_id = $1',
      [user.id],
    );
    expect(sessions.rows[0].count).toBe(0);

    const outbox = await dbService.pool.query(
      `SELECT payload FROM nest_outbox.messages
        WHERE topic = 'account.deleted' AND payload->>'userId' = $1`,
      [user.id],
    );
    expect(outbox.rowCount).toBe(1);
    expect(outbox.rows[0].payload).toMatchObject({ userId: user.id });
    expect(Number.isNaN(Date.parse(outbox.rows[0].payload.deletedAt))).toBe(false);
  });

  test('account deletion removes the referral node and makes direct referrals roots', async () => {
    const jar = new CookieJar();
    await loginWithMagicLink(jar, 'referral-delete-parent@example.test');
    const parent = await me(jar);
    const childOne = await usersRepository.createEmailUser(
      'referral-delete-child-one@example.test',
    );
    const childTwo = await usersRepository.createEmailUser(
      'referral-delete-child-two@example.test',
    );
    const grandchild = await usersRepository.createEmailUser(
      'referral-delete-grandchild@example.test',
    );
    await referralService.setParent(childOne.id, parent.id);
    await referralService.setParent(childTwo.id, parent.id);
    await referralService.setParent(grandchild.id, childOne.id);

    const deleted = await del('/auth/account', jar);
    expect(deleted.status).toBe(204);

    const edges = await dbService.pool.query(
      `SELECT account_id, parent_id
         FROM referral_edges
        WHERE account_id = ANY($1::uuid[])
        ORDER BY account_id`,
      [[parent.id, childOne.id, childTwo.id, grandchild.id]],
    );
    expect(edges.rows).toHaveLength(3);
    expect(edges.rows.map((row) => row.account_id)).not.toContain(parent.id);
    const byAccount = new Map(
      edges.rows.map((row) => [row.account_id, row.parent_id]),
    );
    expect(byAccount.get(childOne.id)).toBeNull();
    expect(byAccount.get(childTwo.id)).toBeNull();
    expect(byAccount.get(grandchild.id)).toBe(childOne.id);

    const history = await dbService.pool.query(
      `SELECT account_id, action, previous_parent_id, new_parent_id
         FROM referral_history
        WHERE account_id = ANY($1::uuid[])
          AND action IN ('account_deleted', 'detach')
        ORDER BY created_at, action`,
      [[parent.id, childOne.id, childTwo.id, grandchild.id]],
    );
    const historyByAccount = new Map(
      history.rows.map((row) => [row.account_id, row]),
    );
    expect(historyByAccount.get(parent.id)).toMatchObject({
      action: 'account_deleted',
      new_parent_id: null,
    });
    expect(historyByAccount.get(childOne.id)).toMatchObject({
      action: 'detach',
      previous_parent_id: parent.id,
      new_parent_id: null,
    });
    expect(historyByAccount.get(childTwo.id)).toMatchObject({
      action: 'detach',
      previous_parent_id: parent.id,
      new_parent_id: null,
    });
    expect(historyByAccount.get(grandchild.id)).toBeUndefined();
  });

  test('concurrent referral attach and account deletion do not deadlock or keep a deleted parent', async () => {
    const jar = new CookieJar();
    await loginWithMagicLink(jar, 'referral-race-parent@example.test');
    const parent = await me(jar);
    const child = await usersRepository.createEmailUser(
      'referral-race-child@example.test',
    );

    const [attach, deleted] = await Promise.all([
      referralService
        .setParent(child.id, parent.id)
        .then(() => 'attached')
        .catch(() => 'rejected'),
      del('/auth/account', jar),
    ]);

    expect(deleted.status).toBe(204);
    expect(['attached', 'rejected']).toContain(attach);
    const edges = await dbService.pool.query(
      'SELECT account_id, parent_id FROM referral_edges WHERE parent_id = $1',
      [parent.id],
    );
    expect(edges.rowCount).toBe(0);
    expect((await usersRepository.findById(parent.id))?.status).toBe('deleted');
  });

  test('concurrent explicit Telegram link cannot attach to an account deleted mid-link', async () => {
    const jar = new CookieJar();
    await loginWithMagicLink(jar, 'link-delete-race@example.test');
    const user = await me(jar);
    oidc.setProfile({ sub: 'tg-link-delete-race', id: 1000000009 });

    try {
      await dbService.pool.query(`
        CREATE OR REPLACE FUNCTION slow_telegram_link_insert() RETURNS trigger AS $$
        BEGIN
          IF NEW.provider = 'telegram' THEN
            PERFORM pg_sleep(2);
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
        DROP TRIGGER IF EXISTS slow_telegram_link_insert ON external_identities;
        CREATE TRIGGER slow_telegram_link_insert
          BEFORE INSERT ON external_identities
          FOR EACH ROW EXECUTE FUNCTION slow_telegram_link_insert();
      `);

      const linking = startOidcLogin(jar, { link: true }).then(
        () => null,
        (error) => error,
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      const deleted = await del('/auth/account', jar);
      expect(deleted.status).toBe(204);
      await linking;

      expect(
        await usersRepository.findIdentity('telegram', 'tg-link-delete-race'),
      ).toBeNull();
      expect(await usersRepository.findById(user.id)).toMatchObject({
        status: 'deleted',
      });
    } finally {
      await dbService.pool.query(`
        DROP TRIGGER IF EXISTS slow_telegram_link_insert ON external_identities;
        DROP FUNCTION IF EXISTS slow_telegram_link_insert();
      `);
    }
  });

  test('deleted email can register as a separate new account, not the old one', async () => {
    const oldJar = new CookieJar();
    await loginWithMagicLink(oldJar, 'released-email@example.test');
    const oldUser = await me(oldJar);
    expect((await del('/auth/account', oldJar)).status).toBe(204);

    const newJar = new CookieJar();
    await loginWithMagicLink(newJar, 'released-email@example.test');
    const newUser = await me(newJar);

    expect(newUser.id).not.toBe(oldUser.id);
    expect(newUser.verifiedLoginEmail).toBe('released-email@example.test');
    expect(await usersRepository.findById(oldUser.id)).toMatchObject({
      status: 'deleted',
      verifiedLoginEmail: null,
    });
  });

  test('released Telegram identity can register as a new account after deletion', async () => {
    const oldJar = new CookieJar();
    oidc.setProfile({ sub: 'tg-reregister', id: 1000000008 });
    await startOidcLogin(oldJar);
    const oldUser = await me(oldJar);
    expect((await del('/auth/account', oldJar)).status).toBe(204);

    const newJar = new CookieJar();
    oidc.setProfile({ sub: 'tg-reregister', id: 1000000008 });
    await startOidcLogin(newJar);
    const newUser = await me(newJar);

    expect(newUser.id).not.toBe(oldUser.id);
    expect(newUser.verifiedLoginEmail).toBeNull();
    expect(
      await usersRepository.findIdentity('telegram', 'tg-reregister'),
    ).toMatchObject({ userId: newUser.id });
    expect(await usersRepository.findById(oldUser.id)).toMatchObject({
      status: 'deleted',
    });
  });

  test('an identity still attached to a deleted row cannot complete OIDC login', async () => {
    const firstJar = new CookieJar();
    oidc.setProfile({ sub: 'tg-deleted-oidc', id: 1000000005 });
    await startOidcLogin(firstJar);
    const user = await me(firstJar);
    await dbService.pool.query(
      "UPDATE users SET status = 'deleted' WHERE id = $1",
      [user.id],
    );

    const secondJar = new CookieJar();
    oidc.setProfile({ sub: 'tg-deleted-oidc', id: 1000000005 });
    await startOidcLogin(secondJar, { finishStatus: 403 });

    expect((await get('/auth/me', secondJar)).status).toBe(401);
    expect(
      await usersRepository.findIdentity('telegram', 'tg-deleted-oidc'),
    ).toMatchObject({ userId: user.id });
    const count = await dbService.pool.query('SELECT count(*)::int AS count FROM users');
    expect(count.rows[0].count).toBe(1);
  });

  test('a numeric Telegram id conflict does not create a second account', async () => {
    const firstJar = new CookieJar();
    oidc.setProfile({ sub: 'tg-conflict-first', id: 1000000006 });
    await startOidcLogin(firstJar);
    const first = await me(firstJar);

    const secondJar = new CookieJar();
    oidc.setProfile({ sub: 'tg-conflict-second', id: 1000000006 });
    await startOidcLogin(secondJar, { finishStatus: 409 });

    expect((await get('/auth/me', secondJar)).status).toBe(401);
    expect(
      await usersRepository.findIdentity('telegram', 'tg-conflict-second'),
    ).toBeNull();
    expect(
      await usersRepository.findIdentity('telegram', 'tg-conflict-first'),
    ).toMatchObject({ userId: first.id });
    const count = await dbService.pool.query('SELECT count(*)::int AS count FROM users');
    expect(count.rows[0].count).toBe(1);
  });

  test('auth rate limits use the shared Valkey store and return 429 with Retry-After', async () => {
    const rateLimit = {
      limit: 2,
      ttlMs: 60_000,
      blockMs: 60_000,
      keyPrefix: `auth-rate-limit-${randomUUID()}`,
    };
    const lowA = await createAuthTestApp({
      databaseUrl: database.url,
      telegramIssuer: oidc.issuer,
      valkeyUrl: valkey.url,
      rateLimit,
    });
    try {
      const lowServer = lowA.app.getHttpServer();
      const magic = (email) =>
        request(lowServer)
          .post('/auth/magic-link')
          .set('Sec-Fetch-Site', 'same-origin')
          .send({ email });
      await magic('rl1@example.test').expect(202);
      await magic('rl2@example.test').expect(202);
      const limited = await magic('rl3@example.test').expect(429);
      expect(limited.headers['retry-after']).toBeDefined();

      const code = () =>
        request(lowServer)
          .post('/auth/magic-link/code')
          .set('Sec-Fetch-Site', 'same-origin')
          .send({ email: 'rl@example.test', code: '000000' });
      await code().expect(401);
      await code().expect(401);
      await code().expect(429);

      const oidcLogin = () =>
        request(lowServer)
          .get('/auth/oidc/telegram/login')
          .set('Sec-Fetch-Site', 'same-origin');
      await oidcLogin().expect(302);
      await oidcLogin().expect(302);
      await oidcLogin().expect(429);
    } finally {
      await lowA.close();
    }

    const lowB = await createAuthTestApp({
      databaseUrl: database.url,
      telegramIssuer: oidc.issuer,
      valkeyUrl: valkey.url,
      rateLimit,
    });
    try {
      await request(lowB.app.getHttpServer())
        .post('/auth/magic-link')
        .set('Sec-Fetch-Site', 'same-origin')
        .send({ email: 'rl4@example.test' })
        .expect(429);
    } finally {
      await lowB.close();
    }
  });

  test('magic-link registration applies a valid referral token to a new account', async () => {
    const inviterJar = new CookieJar();
    await loginWithMagicLink(inviterJar, 'referral-reg-inviter@example.test');
    const inviter = await me(inviterJar);
    const link = await issueReferralLink(inviterJar);
    const newJar = new CookieJar();
    await loginWithMagicLink(newJar, 'referral-reg-link@example.test', {
      referralToken: link.token,
    });

    const created = await me(newJar);
    expect(await parentId(created.id)).toBe(inviter.id);
    const pending = await dbService.pool.query(
      'SELECT count(*)::int AS count FROM pending_referrals',
    );
    expect(pending.rows[0].count).toBe(0);
  });

  test('magic-link code registration applies a valid referral token', async () => {
    const inviterJar = new CookieJar();
    await loginWithMagicLink(inviterJar, 'referral-code-inviter@example.test');
    const inviter = await me(inviterJar);
    const link = await issueReferralLink(inviterJar);
    const newJar = new CookieJar();
    await loginWithCode(newJar, 'referral-code-new@example.test', {
      referralToken: link.token,
    });

    expect(await parentId((await me(newJar)).id)).toBe(inviter.id);
  });

  test('existing magic-link account does not auto-change its parent without explicit confirmation', async () => {
    const existingJar = new CookieJar();
    await loginWithMagicLink(existingJar, 'referral-existing@example.test');
    const existing = await me(existingJar);
    const firstInviterJar = new CookieJar();
    await loginWithMagicLink(firstInviterJar, 'referral-first@example.test');
    const firstLink = await issueReferralLink(firstInviterJar);
    const attached = await post('/referrals/attach', existingJar, {
      token: firstLink.token,
    });
    expect(attached.status).toBe(200);
    const firstInviter = await me(firstInviterJar);
    expect(await parentId(existing.id)).toBe(firstInviter.id);

    const secondInviterJar = new CookieJar();
    await loginWithMagicLink(secondInviterJar, 'referral-second@example.test');
    const secondLink = await issueReferralLink(secondInviterJar);
    const secondInviter = await me(secondInviterJar);
    await loginWithMagicLink(existingJar, 'referral-existing@example.test', {
      referralToken: secondLink.token,
    });

    expect(await parentId(existing.id)).toBe(firstInviter.id);
    expect(await parentId(existing.id)).not.toBe(secondInviter.id);
  });

  test('registration rejects an invalid token and a deleted inviter without creating a parent', async () => {
    const invalidJar = new CookieJar();
    await loginWithMagicLink(invalidJar, 'referral-invalid-new@example.test', {
      referralToken: 'not-a-valid-token',
    });
    expect(
      await parentId((await me(invalidJar)).id),
    ).toBeNull();

    const inviterJar = new CookieJar();
    await loginWithMagicLink(inviterJar, 'referral-deleted-inviter@example.test');
    const link = await issueReferralLink(inviterJar);
    const newJar = new CookieJar();
    const message = await requestMagicLink(
      newJar,
      'referral-after-delete-new@example.test',
      { referralToken: link.token },
    );
    const deleted = await del('/auth/account', inviterJar);
    expect(deleted.status).toBe(204);
    const token = new URL(message.url).searchParams.get('token');
    const consume = await post('/auth/magic-link/consume', newJar, { token });
    expect(consume.status).toBe(200);
    expect(await parentId((await me(newJar)).id)).toBeNull();
  });

  test('Telegram OIDC registration applies a referral token only to a new account', async () => {
    oidc.setProfile({ sub: 'tg-referral-new', id: 1000000011 });
    const firstJar = new CookieJar();
    await startOidcLogin(firstJar);
    const existing = await me(firstJar);
    const inviterJar = new CookieJar();
    await loginWithMagicLink(inviterJar, 'referral-oidc-inviter@example.test');
    const inviter = await me(inviterJar);
    const link = await issueReferralLink(inviterJar);

    const secondJar = new CookieJar();
    await startOidcLogin(secondJar, { referralToken: link.token });
    expect(await parentId(existing.id)).toBeNull();

    oidc.setProfile({ sub: 'tg-referral-brand-new', id: 1000000012 });
    const newJar = new CookieJar();
    await startOidcLogin(newJar, { referralToken: link.token });
    expect(await parentId((await me(newJar)).id)).toBe(inviter.id);
  });

  test('another browser cannot inject a pending referral token for a victim email', async () => {
    const attackerJar = new CookieJar();
    await loginWithMagicLink(attackerJar, 'referral-attacker@example.test');
    const link = await issueReferralLink(attackerJar);
    const victimJar = new CookieJar();
    const victimMessage = await requestMagicLink(
      victimJar,
      'referral-victim@example.test',
    );
    await requestMagicLink(attackerJar, 'referral-victim@example.test', {
      referralToken: link.token,
    });

    const token = new URL(victimMessage.url).searchParams.get('token');
    const consume = await post('/auth/magic-link/consume', victimJar, { token });
    expect(consume.status).toBe(200);
    expect(await parentId((await me(victimJar)).id)).toBeNull();
  });

  test('a later magic-link request without a token clears the referral handle', async () => {
    const inviterJar = new CookieJar();
    await loginWithMagicLink(inviterJar, 'referral-clear-inviter@example.test');
    const link = await issueReferralLink(inviterJar);
    const jar = new CookieJar();
    await requestMagicLink(jar, 'referral-clear-new@example.test', {
      referralToken: link.token,
    });
    const message = await requestMagicLink(
      jar,
      'referral-clear-new@example.test',
    );
    const token = new URL(message.url).searchParams.get('token');
    const consume = await post('/auth/magic-link/consume', jar, { token });
    expect(consume.status).toBe(200);
    expect(await parentId((await me(jar)).id)).toBeNull();
  });

  test('magic-link registration rolls back new account when inviter attach fails', async () => {
    const inviterJar = new CookieJar();
    await loginWithMagicLink(inviterJar, 'atomic-magic-inviter@example.test');
    const inviter = await me(inviterJar);
    const link = await issueReferralLink(inviterJar);
    const newJar = new CookieJar();
    const message = await requestMagicLink(
      newJar,
      'atomic-magic-new@example.test',
      { referralToken: link.token },
    );
    const token = new URL(message.url).searchParams.get('token');

    fundingPort.failNext = true;
    const failed = await post('/auth/magic-link/consume', newJar, { token });
    expect(failed.status).toBe(500);
    expect(
      await usersRepository.findByVerifiedLoginEmail(
        'atomic-magic-new@example.test',
      ),
    ).toBeNull();
    expect(await pendingCount()).toBe(1);

    const retried = await post('/auth/magic-link/consume', newJar, { token });
    expect(retried.status).toBe(200);
    expect(await parentId((await me(newJar)).id)).toBe(inviter.id);
    expect(await pendingCount()).toBe(0);
  });

  test('OIDC registration rolls back account and identity when inviter attach fails', async () => {
    oidc.setProfile({ sub: 'tg-atomic-failure', id: 1000000013 });
    const inviterJar = new CookieJar();
    await loginWithMagicLink(inviterJar, 'atomic-oidc-inviter@example.test');
    const inviter = await me(inviterJar);
    const link = await issueReferralLink(inviterJar);
    const newJar = new CookieJar();
    fundingPort.failNext = true;
    await startOidcLogin(newJar, {
      referralToken: link.token,
      finishStatus: 500,
    });
    expect(
      await usersRepository.findIdentity('telegram', 'tg-atomic-failure'),
    ).toBeNull();
    const userCount = await dbService.pool.query(
      'SELECT count(*)::int AS count FROM users',
    );
    expect(userCount.rows[0].count).toBe(1);
    expect(await pendingCount()).toBe(1);

    await startOidcLogin(newJar, { referralToken: link.token });
    expect(await parentId((await me(newJar)).id)).toBe(inviter.id);
  });

  test('expired pending referrals are removed by the cleanup hook', async () => {
    await dbService.pool.query(
      `INSERT INTO pending_referrals (key, referral_token, expires_at)
       VALUES ('magic:expired-test', 'expired-token', now() - interval '1 minute')`,
    );
    expect(await pendingReferrals.cleanupExpired()).toBeGreaterThanOrEqual(1);
    const remaining = await dbService.pool.query(
      "SELECT count(*)::int AS count FROM pending_referrals WHERE key = 'magic:expired-test'",
    );
    expect(remaining.rows[0].count).toBe(0);
  });
});
