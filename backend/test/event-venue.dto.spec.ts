import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { EventVenueDto } from '../src/events/event-venues/dto/event-venue.dto.js';

describe('EventVenueDto', () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
  const address = 'Andheri West, Mumbai';
  const pin = { latitude: 19.13, longitude: 72.83 };
  const validate = (input: unknown) => pipe.transform(input, { type: 'body', metatype: EventVenueDto });

  it('accepts a confirmed pin and trims shared address information', async () => {
    await expect(validate({
      address: ` ${address} `, name: ' Sports Centre ', addressNotes: ' Use Gate 2. ', pin,
    })).resolves.toEqual({ address, name: 'Sports Centre', addressNotes: 'Use Gate 2.', pin });
  });

  it('accepts a typed address and notes without a pin', async () => {
    await expect(validate({ address, addressNotes: 'Meet at the entrance.' }))
      .resolves.toEqual({ address, addressNotes: 'Meet at the entrance.' });
    await expect(validate({ address, pin: null })).resolves.toEqual({ address, pin: null });
  });

  it.each([{ latitude: 0, longitude: 0 }, { latitude: -90, longitude: 180 }])('accepts valid coordinates %j', async coordinates => {
    await expect(validate({ address, pin: coordinates })).resolves.toEqual({ address, pin: coordinates });
  });

  it.each([
    { reason: 'a blank address', input: { address: ' ' } },
    { reason: 'an address over 500 characters', input: { address: 'a'.repeat(501) } },
    { reason: 'one missing coordinate', input: { address, pin: { latitude: 19.13 } } },
    { reason: 'latitude out of range', input: { address, pin: { ...pin, latitude: 91 } } },
    { reason: 'longitude out of range', input: { address, pin: { ...pin, longitude: -181 } } },
    { reason: 'string coordinates', input: { address, pin: { ...pin, longitude: '72.83' } } },
    { reason: 'a non-object pin', input: { address, pin: [19.13, 72.83] } },
    { reason: 'notes over 1,000 characters', input: { address, addressNotes: 'a'.repeat(1001) } },
    { reason: 'a client-supplied snapshot key', input: { address, pin: { ...pin, previewObjectKey: 'private-object' } } },
  ])('rejects $reason', async ({ input }) => {
    await expect(validate(input)).rejects.toBeInstanceOf(BadRequestException);
  });
});
