import process from 'node:process';
import { Module } from '@nestjs/common';
import { loadEnv } from '../../config/env.js';
import { LavaClient } from './lava.client.js';

@Module({
  providers: [
    {
      provide: LavaClient,
      useFactory: () => {
        const env = loadEnv(process.env);
        return new LavaClient({
          apiKey: env.LAVA_API_KEY ?? '',
          baseUrl: env.LAVA_API_BASE_URL,
          timeoutMs: env.LAVA_API_TIMEOUT_MS,
        });
      },
    },
  ],
  exports: [LavaClient],
})
export class LavaModule {}
