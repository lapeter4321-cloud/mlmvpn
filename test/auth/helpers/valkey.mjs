import process from 'node:process';
import { GenericContainer, Wait } from 'testcontainers';

export async function startAuthValkey() {
  const externalUrl = process.env.AUTH_TEST_VALKEY_URL;
  if (externalUrl) {
    return {
      url: externalUrl,
      stop: async () => {},
    };
  }

  const container = await new GenericContainer('valkey/valkey:9.2')
    .withExposedPorts(6379)
    .withWaitStrategy(Wait.forListeningPorts())
    .withStartupTimeout(120_000)
    .start();
  const host = container.getHost();
  return {
    url: `redis://${host === 'localhost' ? '127.0.0.1' : host}:${container.getMappedPort(6379)}`,
    stop: async () => {
      await container.stop();
    },
  };
}
