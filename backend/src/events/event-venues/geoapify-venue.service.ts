import { HttpException, HttpStatus, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EventVenuePinDto } from './dto/event-venue.dto.js';
import { GeoapifyLookupBudgetService } from './geoapify-lookup-budget.service.js';

const API_ORIGIN = 'https://api.geoapify.com';
const LOOKUP_TIMEOUT_MS = 5000;
const SEARCH_RESULT_LIMIT = 5;

type VenueSuggestion = { name: string | null; address: string; pin: EventVenuePinDto };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readSuggestion(value: unknown): VenueSuggestion | null {
  if (!isObject(value)) return null;
  const { name, formatted, lat, lon } = value;
  const address = typeof formatted === 'string' ? formatted.trim() : '';
  if (!address || address.length > 500 || address.includes('\0')) return null;
  if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90) return null;
  if (typeof lon !== 'number' || !Number.isFinite(lon) || lon < -180 || lon > 180) return null;
  const venueName = typeof name === 'string' ? name.trim() : '';
  return {
    name: venueName && venueName.length <= 200 && !venueName.includes('\0') ? venueName : null,
    address,
    pin: { latitude: lat, longitude: lon },
  };
}

@Injectable()
export class GeoapifyVenueService {
  private readonly apiKey?: string;

  constructor(config: ConfigService, private readonly budget: GeoapifyLookupBudgetService) {
    this.apiKey = config.get<string>('GEOAPIFY_API_KEY')?.trim();
  }

  async search(query: string) {
    const results = await this.lookup('/v1/geocode/autocomplete', { text: query, limit: String(SEARCH_RESULT_LIMIT) });
    return results.slice(0, SEARCH_RESULT_LIMIT);
  }

  async reverse(pin: EventVenuePinDto) {
    const [nearest] = await this.lookup('/v1/geocode/reverse', {
      lat: String(pin.latitude), lon: String(pin.longitude), limit: '1',
    });
    // The provider finds a nearby address. The organizer's exact selected point stays fixed.
    return nearest ? { ...nearest, pin } : { name: null, address: null, pin };
  }

  private async lookup(path: string, params: Record<string, string>) {
    if (!this.apiKey) throw new ServiceUnavailableException('Location search is unavailable');
    const url = new URL(path, API_ORIGIN);
    url.search = new URLSearchParams({ ...params, format: 'json', apiKey: this.apiKey }).toString();
    await this.budget.reserveLookup();

    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS), redirect: 'error' });
    } catch {
      throw new ServiceUnavailableException('Location search is temporarily unavailable');
    }
    if (response.status === 429) throw new HttpException('Location lookup limit reached. Try again later.', HttpStatus.TOO_MANY_REQUESTS);
    if (!response.ok) throw new ServiceUnavailableException('Location search is temporarily unavailable');

    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new ServiceUnavailableException('Location lookup returned an invalid response');
    }
    if (!isObject(data) || !Array.isArray(data.results)) throw new ServiceUnavailableException('Location lookup returned an invalid response');
    const results: unknown[] = data.results;
    return results.map(readSuggestion).filter((result): result is VenueSuggestion => result !== null);
  }
}
