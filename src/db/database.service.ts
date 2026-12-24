import process from 'node:process';
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { loadEnv } from '../config/env.js';
import * as schema from './schema.js';

export type Database = NodePgDatabase<typeof schema>;

const POOL_CONNECTION_TIMEOUT_MS = 10_000;

/**
 * Thin Nest provider over a pg.Pool and Drizzle.
 *
 * Rationale (DEC-0010): M0-03 kept this explicit provider instead of
 * @nestjs/drizzle 0.0.2; see docs/DECISIONS.md.
 */
@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  readonly pool: Pool;
  readonly db: Database;

  constructor() {
    const env = loadEnv(process.env);
    this.pool = new Pool({
      connectionString: env.DATABASE_URL,
      connectionTimeoutMillis: POOL_CONNECTION_TIMEOUT_MS,
    });
    // Without a listener, an error on an idle client terminates the process.
    this.pool.on('error', (error) => {
      this.logger.error(`PostgreSQL pool error on an idle client: ${error.message}`, error.stack);
    });
    this.db = drizzle(this.pool, { schema });
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
