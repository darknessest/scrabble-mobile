// Compact offer/answer codes for the manual (QR) exchange.
// A data-channel description only carries ICE credentials, the DTLS fingerprint and setup role, and the candidates; the rest
// is boilerplate that decodeSdp rebuilds. The fields are packed into a bit stream written as base64url:
//   version 4 | answer 1 | setup 2 | ufrag, pwd (length 8, then 6 bits per ice-char) | sha-256 fingerprint 256 |
//   candidates up to the end, each: type 2 | family 2 | address 32 or 128 | port 16
// Codes of the previous app (base64 of the JSON description) are still accepted.

const VERSION = 1;
const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const ICE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const SETUPS = ['actpass', 'active', 'passive'];
const TYPES = ['host', 'srflx', 'prflx', 'relay'];
const TYPE_PREFERENCE = [126, 100, 110, 0];
const IPV4 = 0;
const IPV6 = 1;
const MDNS = 2;
const ADDRESS_BYTES = [4, 16, 16];
const SMALLEST_CANDIDATE_BITS = 4 + 32 + 16;
const CANDIDATE_LINE = /^a=candidate:\S+ (\d+) (\S+) \d+ (\S+) (\d+) typ (\S+)/gm;
const UUID_LOCAL = /^([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})\.local$/i;

export function encodeSdp(desc: RTCSessionDescriptionInit): string {
  const sdp = desc.sdp ?? '';
  const setup = SETUPS.indexOf(attribute(sdp, 'setup'));
  const [hash, fingerprint] = attribute(sdp, 'fingerprint').split(' ');
  const fingerprintBytes = fingerprint.split(':').map((h) => parseInt(h, 16));
  if (
    (desc.type !== 'offer' && desc.type !== 'answer') ||
    setup < 0 ||
    hash.toLowerCase() !== 'sha-256' ||
    fingerprintBytes.length !== 32 ||
    attribute(sdp, 'mid') !== '0'
  ) {
    throw new Error('Unsupported session description');
  }

  const out = bitWriter();
  out.put(VERSION, 4);
  out.put(desc.type === 'answer' ? 1 : 0, 1);
  out.put(setup, 2);
  for (const credential of [attribute(sdp, 'ice-ufrag'), attribute(sdp, 'ice-pwd')]) {
    out.put(credential.length, 8);
    for (const ch of credential) {
      const index = ICE_CHARS.indexOf(ch);
      if (index < 0) throw new Error('Unsupported ICE credential');
      out.put(index, 6);
    }
  }
  fingerprintBytes.forEach((b) => out.put(b, 8));

  const seen = new Set<string>();
  for (const [, component, transport, address, port, type] of sdp.matchAll(CANDIDATE_LINE)) {
    const packed = packAddress(address);
    const typeIndex = TYPES.indexOf(type);
    const key = `${address} ${port}`;
    if (component !== '1' || transport.toLowerCase() !== 'udp' || !packed || typeIndex < 0 || seen.has(key)) continue;
    seen.add(key);
    out.put(typeIndex, 2);
    out.put(packed.family, 2);
    packed.bytes.forEach((b) => out.put(b, 8));
    out.put(Number(port), 16);
  }
  return out.text();
}

/** Accepts a compact code or a legacy one. Throws 'Invalid connection code' on anything else. */
export function decodeSdp(input: string): RTCSessionDescriptionInit {
  const code = input.replace(/\s+/g, '');
  try {
    return code.startsWith('eyJ') ? decodeLegacy(code) : decodeCompact(code);
  } catch {
    throw new Error('Invalid connection code');
  }
}

function decodeLegacy(code: string): RTCSessionDescriptionInit {
  const desc: unknown = JSON.parse(atob(code));
  if (
    typeof desc === 'object' &&
    desc !== null &&
    'type' in desc &&
    'sdp' in desc &&
    (desc.type === 'offer' || desc.type === 'answer') &&
    typeof desc.sdp === 'string'
  ) {
    return { type: desc.type, sdp: desc.sdp };
  }
  throw new Error('not a session description');
}

function decodeCompact(code: string): RTCSessionDescriptionInit {
  const input = bitReader(code);
  if (input.take(4) !== VERSION) throw new Error('unknown version');
  const type = input.take(1) ? 'answer' : 'offer';
  const setup = SETUPS[input.take(2)];
  const [ufrag, pwd] = [0, 1].map(() =>
    Array.from({ length: input.take(8) }, () => ICE_CHARS[input.take(6)]).join(''),
  );
  const fingerprint = Array.from({ length: 32 }, () => hex(input.take(8), 2).toUpperCase()).join(':');
  if (!setup || ufrag.length < 4 || pwd.length < 22) throw new Error('bad header');

  const candidates: string[] = [];
  while (input.left() >= SMALLEST_CANDIDATE_BITS) {
    const typeIndex = input.take(2);
    const family = input.take(2);
    if (family > MDNS) throw new Error('bad address family');
    const bytes = Array.from({ length: ADDRESS_BYTES[family] }, () => input.take(8));
    const port = input.take(16);
    const priority = TYPE_PREFERENCE[typeIndex] * 2 ** 24 + (65535 - candidates.length) * 2 ** 8 + 255;
    const related = typeIndex === 0 ? '' : ' raddr 0.0.0.0 rport 0';
    candidates.push(
      `a=candidate:${candidates.length + 1} 1 udp ${priority} ${formatAddress(family, bytes)} ${port} typ ${TYPES[typeIndex]}${related}`,
    );
  }

  const sdp = [
    'v=0',
    `o=- ${Date.now()} 2 IN IP4 127.0.0.1`,
    's=-',
    't=0 0',
    'a=group:BUNDLE 0',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    `a=ice-ufrag:${ufrag}`,
    `a=ice-pwd:${pwd}`,
    `a=fingerprint:sha-256 ${fingerprint}`,
    `a=setup:${setup}`,
    'a=mid:0',
    'a=sctp-port:5000',
    'a=max-message-size:262144',
    ...candidates,
    'a=end-of-candidates',
    '',
  ].join('\r\n');
  return { type, sdp };
}

function attribute(sdp: string, name: string): string {
  const match = new RegExp(`^a=${name}:(.*)$`, 'm').exec(sdp);
  if (!match) throw new Error(`Session description lacks a=${name}`);
  return match[1].trim();
}

function packAddress(address: string): { family: number; bytes: number[] } | null {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return { family: IPV4, bytes: address.split('.').map(Number) };
  const uuid = UUID_LOCAL.exec(address);
  if (uuid) return { family: MDNS, bytes: hexBytes(uuid.slice(1).join('')) };
  const v6 = ipv6Bytes(address);
  return v6 && { family: IPV6, bytes: v6 };
}

function formatAddress(family: number, bytes: number[]): string {
  if (family === IPV4) return bytes.join('.');
  const digits = bytes.map((b) => hex(b, 2)).join('');
  if (family === MDNS) {
    return `${digits.slice(0, 8)}-${digits.slice(8, 12)}-${digits.slice(12, 16)}-${digits.slice(16, 20)}-${digits.slice(20)}.local`;
  }
  return digits.match(/.{4}/g)!.map((group) => group.replace(/^0+(?=.)/, '')).join(':');
}

function ipv6Bytes(address: string): number[] | null {
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves[1] ? halves[1].split(':') : [];
  const gap = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (gap < 0) return null;
  const groups = [...head, ...Array<string>(gap).fill('0'), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null;
  return hexBytes(groups.map((g) => g.padStart(4, '0')).join(''));
}

function hexBytes(digits: string): number[] {
  return digits.match(/../g)!.map((pair) => parseInt(pair, 16));
}

function hex(value: number, width: number): string {
  return value.toString(16).padStart(width, '0');
}

function bitWriter() {
  const bits: number[] = [];
  return {
    put(value: number, width: number) {
      for (let i = width - 1; i >= 0; i--) bits.push((value >> i) & 1);
    },
    text(): string {
      let text = '';
      for (let i = 0; i < bits.length; i += 6) {
        let sextet = 0;
        for (let j = 0; j < 6; j++) sextet = (sextet << 1) | (bits[i + j] ?? 0);
        text += B64URL[sextet];
      }
      return text;
    },
  };
}

function bitReader(code: string) {
  const bits: number[] = [];
  for (const ch of code) {
    const sextet = B64URL.indexOf(ch);
    if (sextet < 0) throw new Error('bad character');
    for (let i = 5; i >= 0; i--) bits.push((sextet >> i) & 1);
  }
  let pos = 0;
  return {
    left: () => bits.length - pos,
    take(width: number): number {
      if (pos + width > bits.length) throw new Error('truncated');
      let value = 0;
      for (let i = 0; i < width; i++) value = (value << 1) | bits[pos++];
      return value;
    },
  };
}
