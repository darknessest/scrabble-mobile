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

const TOKEN_KEY = 'relay-token';
let memoryToken: string | null = null;

/**
 * This device's relay token: 128 random bits, base64url, kept in localStorage so reloads re-join their seat. One token per
 * device (not per room), created at startup, so two tabs joining at once cannot mint different ones.
 */
export function relayToken(): string {
  const stored = (): string | null => {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null; // storage disabled: the in-memory token covers this page's lifetime
    }
  };
  const known = stored() ?? memoryToken;
  if (known) return (memoryToken = known);
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  memoryToken = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  try {
    localStorage.setItem(TOKEN_KEY, memoryToken);
  } catch {
    // quota or disabled storage
  }
  // Another tab may have written first: everyone adopts what is stored.
  return (memoryToken = stored() ?? memoryToken);
}
