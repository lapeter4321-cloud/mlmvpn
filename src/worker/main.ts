import 'reflect-metadata';
import process from 'node:process';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { loadEnv } from '../config/env.js';
import { WorkerModule } from './worker.module.js';

async function bootstrap(): Promise<void> {
  const env = loadEnv(process.env);
  const app = await NestFactory.createApplicationContext(WorkerModule);
  // Close the Nest context and exit 0 when the container runtime sends SIGTERM.
  app.enableShutdownHooks([], { useProcessExit: true });
  new Logger('WorkerBootstrap').log(`Worker process ready (NODE_ENV=${env.NODE_ENV}).`);
}

await bootstrap();
