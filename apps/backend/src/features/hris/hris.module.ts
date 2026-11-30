import { Module } from '@nestjs/common';
import { HrisService } from './hris.service';
import { HrisAssistantService } from './hris-assistant.service';
import { HrisWhitelistService } from './hris-whitelist.service';
import { HrisController } from './hris.controller';
import { PrismaModule } from '../../core/prisma/prisma.module';

@Module({
  imports: [PrismaModule],
  controllers: [HrisController],
  providers: [HrisService, HrisAssistantService, HrisWhitelistService],
  exports: [HrisService, HrisAssistantService, HrisWhitelistService],
})
export class HrisModule {}
