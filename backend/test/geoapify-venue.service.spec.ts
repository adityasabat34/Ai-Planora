import { ConfigService } from '@nestjs/config';
import { HttpException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { GeoapifyLookupBudgetService } from '../src/events/event-venues/geoapify-lookup-budget.service.js';
import { GeoapifyVenueService } from '../src/events/event-venues/geoapify-venue.service.js';

describe('GeoapifyVenueService', () => {
  let service: GeoapifyVenueService;
  const reserveLookup = vi.fn<() => Promise<void>>();
  const place = { name: 'Sports Centre', formatted: 'Sports Centre, Mumbai', lat: 19.13, lon: 72.83 };
  const suggestion = { name: place.name, address: place.formatted, pin: { latitude: place.lat, longitude: place.lon } };

  async function createService(apiKey?: string) {
    const module = await Test.createTestingModule({ providers: [
      GeoapifyVenueService,
      { provide: GeoapifyLookupBudgetService, useValue: { reserveLookup } },
      { provide: ConfigService, useValue: new ConfigService({ GEOAPIFY_API_KEY: apiKey }) },
    ] }).compile();
    return module.get(GeoapifyVenueService);
  }

  beforeEach(async () => {
    reserveLookup.mockReset().mockResolvedValue(undefined);
    service = await createService('test-geoapify-key');
  });

  afterEach(() => vi.restoreAllMocks());

  it('reserves a lookup and returns at most five validated suggestions', async () => {
    const fetchLookup = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ results: [
      { ...place, arbitraryProviderField: 'ignored' }, { ...place, lat: 100 }, ...Array.from({ length: 6 }, () => place),
    ] }));
    const query = 'Sports & Centre';
    const suggestions = await service.search(query);
    expect(suggestions).toEqual(Array.from({ length: 5 }, () => suggestion));
    expect(reserveLookup).toHaveBeenCalledExactlyOnceWith();
    const url = fetchLookup.mock.calls[0]![0] as URL;
    expect(url.origin).toBe('https://api.geoapify.com');
    expect(url.pathname).toBe('/v1/geocode/autocomplete');
    expect(url.searchParams.get('text')).toBe(query);
    expect(url.searchParams.get('limit')).toBe('5');
    expect(fetchLookup).toHaveBeenCalledTimes(1);
  });

  it('returns the nearest address without moving the selected pin', async () => {
    const fetchLookup = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ results: [place] }));
    const pin = { latitude: 19.14, longitude: 72.84 };
    await expect(service.reverse(pin)).resolves.toEqual({ ...suggestion, pin });
    const url = fetchLookup.mock.calls[0]![0] as URL;
    expect(url.pathname).toBe('/v1/geocode/reverse');
    expect(url.searchParams.get('lat')).toBe(String(pin.latitude));
    expect(url.searchParams.get('lon')).toBe(String(pin.longitude));
    expect(reserveLookup).toHaveBeenCalledTimes(1);
  });

  it('preserves the pin when no address can be found', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ results: [] }));
    const pin = { latitude: 0, longitude: 0 };
    await expect(service.reverse(pin)).resolves.toEqual({ name: null, address: null, pin });
  });

  it('makes no provider request when the shared budget rejects a lookup', async () => {
    reserveLookup.mockRejectedValue(new HttpException('Budget exhausted', 429));
    const fetchLookup = vi.spyOn(globalThis, 'fetch');
    await expect(service.search('Mumbai')).rejects.toMatchObject({ status: 429 });
    expect(fetchLookup).not.toHaveBeenCalled();
  });

  it('requires a configured key before reserving a credit or making the provider request', async () => {
    const unconfigured = await createService();
    const fetchLookup = vi.spyOn(globalThis, 'fetch');
    await expect(unconfigured.search('Mumbai')).rejects.toMatchObject({ status: 503 });
    expect(reserveLookup).not.toHaveBeenCalled();
    expect(fetchLookup).not.toHaveBeenCalled();
  });

  it.each([429, 500, 403])('handles a provider error with status %i', async status => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('provider error', { status }));
    await expect(service.search('Mumbai')).rejects.toMatchObject({ status: status === 429 ? 429 : 503 });
  });

  it('reports malformed provider data as unavailable', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ invalid: true }));
    await expect(service.search('Mumbai')).rejects.toMatchObject({ status: 503 });
  });
});
