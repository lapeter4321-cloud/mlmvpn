import process from 'node:process';
import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { loadEnv } from '../config/env.js';
import * as schema from './schema.js';

export type Database = NodePgDatabase<typeof schema>;

/**
 * Thin Nest provider over a pg.Pool and Drizzle.
 *
 * M0-03 decision: use this local provider instead of @nestjs/drizzle 0.0.2
 * (see the Stage B handoff for the comparison).
 */
@Injectable()
export class DatabaseService implements OnModuleDestroy {
  readonly pool: Pool;
  readonly db: Database;

  constructor() {
    const env = loadEnv(process.env);
    this.pool = new Pool({ connectionString: env.DATABASE_URL });
    this.db = drizzle(this.pool, { schema });
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
