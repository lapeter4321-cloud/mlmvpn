/**
 * Minimal manual cookie jar for tests. Supertest's agent applies browser
 * Secure-cookie rules over plain HTTP; this sends the Set-Cookie values
 * explicitly, so the real `__Host-` and Secure attributes can be asserted.
 */
export class CookieJar {
  #cookies = new Map();
  #raw = [];

  collect(response) {
    const header = response.headers['set-cookie'];
    const values = Array.isArray(header)
      ? header
      : header
        ? [header]
        : [];
    for (const value of values) {
      this.#raw.push(value);
      const [pair] = value.split(';');
      const separator = pair.indexOf('=');
      if (separator <= 0) {
        continue;
      }
      const name = pair.slice(0, separator).trim();
      const cookieValue = pair.slice(separator + 1);
      if (
        cookieValue.length === 0 ||
        /max-age=0\b/i.test(value) ||
        /expires=thu, 01 jan 1970/i.test(value)
      ) {
        this.#cookies.delete(name);
      } else {
        this.#cookies.set(name, cookieValue);
      }
    }
    return response;
  }

  header() {
    return [...this.#cookies.entries()]
      .map(([name, value]) => `${name}=${value}`)
      .join('; ');
  }

  get(name) {
    return this.#cookies.get(name);
  }

  raw(name) {
    return this.#raw.filter((value) => value.startsWith(`${name}=`));
  }
}
