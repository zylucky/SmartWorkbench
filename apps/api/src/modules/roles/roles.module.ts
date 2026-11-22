import { Module } from '@nestjs/common';
import { MenusController, RolesController } from './roles.controller';
import { RolesService } from './roles.service';

@Module({
  controllers: [RolesController, MenusController],
  providers: [RolesService],
})
export class RolesModule {}
