// Room codes: 6 characters of Crockford base32, always handled in the display form 'K7Q-XM2'.

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ROOM_PARAM = /[#?&]room=([^&#]+)/;

export function newRoomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  const chars = Array.from(bytes, (b) => ALPHABET[b & 31]).join('');
  return `${chars.slice(0, 3)}-${chars.slice(3)}`;
}

/** Accepts a typed code in any case and spacing, or a join URL. Returns 'K7Q-XM2' or null. */
export function normalizeRoomCode(input: string): string | null {
  const fromUrl = ROOM_PARAM.exec(input);
  let raw = input;
  if (fromUrl) {
    try {
      raw = decodeURIComponent(fromUrl[1]);
    } catch {
      return null; // malformed percent-encoding, e.g. '#room=%E0%A4%A'
    }
  }
  const chars = raw
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (chars.length !== 6 || [...chars].some((c) => !ALPHABET.includes(c))) return null;
  return `${chars.slice(0, 3)}-${chars.slice(3)}`;
}

/** The link a second device opens (or scans) to join. The room travels in the hash, so the cached app shell serves it offline. */
export function joinUrl(room: string): string {
  return `${location.origin}${location.pathname}#room=${room}`;
}

export function roomFromLocation(): string | null {
  return normalizeRoomCode(location.href);
}

const TOKENS_KEY = 'relay-tokens';
const TOKENS_KEPT = 20;
const memoryTokens: Record<string, string> = {};

/** This device's relay token for room+role: 128 random bits, base64url, kept in localStorage so reloads can re-join. */
export function relayToken(room: string, role: 'host' | 'client'): string {
  const key = `${room}:${role}`;
  let tokens: Record<string, string> = {};
  try {
    tokens = JSON.parse(localStorage.getItem(TOKENS_KEY) ?? '{}') ?? {};
  } catch {
    tokens = memoryTokens; // storage disabled or corrupt: keep the token for this page's lifetime at least
  }
  const known = tokens[key] ?? memoryTokens[key];
  if (typeof known === 'string') return known;
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  memoryTokens[key] = token;
  // Oldest rooms first (insertion order); expired rooms' tokens are useless, so keep only the latest few.
  const kept = Object.entries({ ...tokens, [key]: token }).slice(-TOKENS_KEPT);
  try {
    localStorage.setItem(TOKENS_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // quota or disabled storage: the in-memory copy still covers relay retries on this page
  }
  return token;
}
