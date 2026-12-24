import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { DatabaseModule } from './db/database.module.js';
import { EchoController } from './echo/echo.controller.js';
import { HealthController } from './health/health.controller.js';

@Module({
  imports: [TerminusModule, DatabaseModule],
  controllers: [EchoController, HealthController],
})
export class AppModule {}
