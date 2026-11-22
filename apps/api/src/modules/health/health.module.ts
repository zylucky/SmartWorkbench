import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';
import { InfraHealthService } from './infra-health.service';

@Module({
  controllers: [HealthController],
  providers: [InfraHealthService],
})
export class HealthModule {}
