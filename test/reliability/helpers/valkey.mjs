import process from 'node:process';
import { URL } from 'node:url';
import { GenericContainer, Wait } from 'testcontainers';

export async function startReliabilityValkey() {
  const externalUrl = process.env.RELIABILITY_TEST_VALKEY_URL;
  if (externalUrl) {
    const parsed = new URL(externalUrl);
    return {
      host: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : 6379,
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
    host: host === 'localhost' ? '127.0.0.1' : host,
    port: container.getMappedPort(6379),
    stop: async () => {
      await container.stop();
    },
  };
}
