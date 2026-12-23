import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { ReverseVenueQueryDto } from '../src/events/event-venues/dto/reverse-venue-query.dto.js';
import { SearchVenuesQueryDto } from '../src/events/event-venues/dto/search-venues-query.dto.js';

describe('Venue lookup query validation', () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });

  it('trims a search query', async () => {
    await expect(pipe.transform({ q: ' Mumbai ' }, { type: 'query', metatype: SearchVenuesQueryDto }))
      .resolves.toEqual({ q: 'Mumbai' });
  });

  it.each(['A', '  ', 'x'.repeat(201)])('rejects an invalid search query', async q => {
    await expect(pipe.transform({ q }, { type: 'query', metatype: SearchVenuesQueryDto })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('parses coordinates, including zero and decimal values', async () => {
    await expect(pipe.transform({ latitude: '0', longitude: '72.83' }, { type: 'query', metatype: ReverseVenueQueryDto }))
      .resolves.toEqual({ latitude: 0, longitude: 72.83 });
  });

  it.each([
    { latitude: '91', longitude: '72.83' },
    { latitude: '19.13', longitude: '-181' },
    { latitude: ' ', longitude: '72.83' },
    { latitude: '19.13' },
    { latitude: '19.13', longitude: ['72.83', '72.84'] },
  ])('rejects invalid coordinate query %j', async query => {
    await expect(pipe.transform(query, { type: 'query', metatype: ReverseVenueQueryDto })).rejects.toBeInstanceOf(BadRequestException);
  });
});
