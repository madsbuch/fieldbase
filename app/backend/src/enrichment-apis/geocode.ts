/**
 * Nominatim (OpenStreetMap) geocoding. Free, no key, rate-limited to 1 rps —
 * we enforce the rate limit in-process so a busy enrichment run doesn't get
 * the workspace IP-banned. Strict ESM, strict types.
 */

let lastRequestTime = 0;

async function rateLimitDelay(): Promise<void> {
  const now = Date.now();
  const elapsed = now - lastRequestTime;
  if (elapsed < 1_000) {
    await new Promise((resolve) => setTimeout(resolve, 1_000 - elapsed));
  }
  lastRequestTime = Date.now();
}

export interface GeocodeResult {
  readonly lat: number;
  readonly lon: number;
}

interface NominatimRow {
  lat: string;
  lon: string;
}

export async function geocode(address: string): Promise<GeocodeResult | null> {
  await rateLimitDelay();

  const params = new URLSearchParams({ q: address, format: "json", limit: "1" });
  const response = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
    headers: { "User-Agent": "fieldbase/0.0.1 (https://github.com/fieldbase)" },
  });

  if (!response.ok) {
    throw new Error(`Nominatim API error: ${response.status} ${response.statusText}`);
  }

  const results = (await response.json()) as NominatimRow[];
  const first = results[0];
  if (first === undefined) return null;

  const lat = parseFloat(first.lat);
  const lon = parseFloat(first.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { lat, lon };
}
