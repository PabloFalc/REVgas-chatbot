import { Module } from '@nestjs/common';
import { LlmModule } from '../../integrations/llm/llm.module';
import { ViacepModule } from '../../integrations/viacep/viacep.module';
import { AddressGateway } from './address.gateway';
import { AddressService } from './address.service';

@Module({
  imports: [ViacepModule, LlmModule],
  providers: [AddressGateway, AddressService],
  exports: [AddressService],
})
export class AddressModule {}
