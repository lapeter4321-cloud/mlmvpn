import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { EchoController } from './echo/echo.controller.js';
import { HealthController } from './health/health.controller.js';

@Module({
  imports: [TerminusModule],
  controllers: [EchoController, HealthController],
})
export class AppModule {}
