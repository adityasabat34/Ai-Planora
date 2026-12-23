import { Controller, Get, Header, Query, UseGuards, ValidationPipe } from '@nestjs/common';
import { AccessTokenGuard } from '../../auth/access-token.guard.js';
import { UsernameRequiredGuard } from '../../users/username-required.guard.js';
import { ReverseVenueQueryDto } from './dto/reverse-venue-query.dto.js';
import { SearchVenuesQueryDto } from './dto/search-venues-query.dto.js';
import { GeoapifyVenueService } from './geoapify-venue.service.js';

@Controller('venues')
@UseGuards(AccessTokenGuard, UsernameRequiredGuard)
export class VenueLookupsController {
  constructor(private readonly venues: GeoapifyVenueService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  search(@Query(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) query: SearchVenuesQueryDto) {
    return this.venues.search(query.q);
  }

  @Get('address')
  @Header('Cache-Control', 'no-store')
  reverse(@Query(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) query: ReverseVenueQueryDto) {
    return this.venues.reverse({ latitude: query.latitude, longitude: query.longitude });
  }
}
