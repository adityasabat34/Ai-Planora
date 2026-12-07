import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { UsersModule } from '../users/users.module.js';
import { RemindersController } from './reminders.controller.js';
import { RemindersProcessor } from './reminders.processor.js';
import { RemindersRepository } from './reminders.repository.js';
import { RemindersService } from './reminders.service.js';

@Module({
  imports: [AuthModule, DatabaseModule, UsersModule],
  controllers: [RemindersController],
  providers: [RemindersService, RemindersRepository, RemindersProcessor],
})
export class RemindersModule {}
