import { createConnection, createServer } from 'node:net';

/**
 * Loopback TCP proxy in front of the real Valkey. Closing and restarting the
 * proxy on the same port simulates a network outage without restarting the
 * database container, so BullMQ reconnects to the same endpoint.
 */
export class ValkeyProxy {
  #server;
  #sockets = new Set();

  constructor(host, port) {
    this.targetHost = host;
    this.targetPort = port;
    this.port = undefined;
  }

  async start() {
    if (this.#server) {
      return;
    }
    const server = createServer((client) => {
      const upstream = createConnection({
        host: this.targetHost,
        port: this.targetPort,
      });
      this.#sockets.add(client);
      this.#sockets.add(upstream);
      const closeBoth = () => {
        client.destroy();
        upstream.destroy();
        this.#sockets.delete(client);
        this.#sockets.delete(upstream);
      };
      client.on('error', closeBoth);
      upstream.on('error', closeBoth);
      client.on('close', closeBoth);
      upstream.on('close', closeBoth);
      client.pipe(upstream);
      upstream.pipe(client);
    });
    this.#server = server;
    await new Promise((resolve, reject) => {
      const onError = (error) => {
        this.#server = undefined;
        reject(error);
      };
      server.once('error', onError);
      server.listen(this.port ?? 0, '127.0.0.1', () => {
        server.off('error', onError);
        const address = server.address();
        if (!address || typeof address === 'string') {
          reject(new Error('Valkey proxy did not bind to a TCP port'));
          return;
        }
        this.port = address.port;
        resolve();
      });
    });
  }

  async stop() {
    const server = this.#server;
    if (!server) {
      return;
    }
    this.#server = undefined;
    for (const socket of this.#sockets) {
      socket.destroy();
    }
    this.#sockets.clear();
    await new Promise((resolve) => server.close(() => resolve()));
  }
}
