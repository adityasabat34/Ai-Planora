import { Injectable } from '@nestjs/common';
import { EventEmitter } from 'node:events';

@Injectable()
export class AuthVerificationEvents extends EventEmitter<{ invalidated: [userId: string] }> {}
