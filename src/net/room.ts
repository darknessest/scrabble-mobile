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
  const raw = fromUrl ? decodeURIComponent(fromUrl[1]) : input;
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
