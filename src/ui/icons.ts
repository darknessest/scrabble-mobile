// One inline SVG sprite; icon(name) references a symbol by id. Paths are 24x24 strokes.
const PATHS = {
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  bag: '<path d="M9 6.5h6M9.5 6.5 8 3.5h8l-1.5 3M8 7.5C5.2 10 4.3 13.6 5 16.6 5.6 19.2 7.6 20.5 12 20.5s6.4-1.3 7-3.9c.7-3-.2-6.6-3-9.1z"/>',
  swap: '<path d="M4 8h15m-4-4 4 4-4 4M20 16H5m4-4-4 4 4 4"/>',
  pass: '<path d="M5 5.5v13l9.5-6.5zM18.5 5.5v13"/>',
  recall: '<rect x="9" y="3.5" width="11" height="11" rx="2"/><path d="M9 7.5C5.6 7.5 4 10 4 16.2m-2.5-2.5 2.5 2.5 2.5-2.5M2.5 20.2h9"/>',
  shuffle:
    '<path d="M3.5 7H7c5 0 5 10 10 10h3.5m-3-3 3 3-3 3M3.5 17H7c1.4 0 2.5-.8 3.4-2M13.6 9C14.5 7.8 15.6 7 17 7h3.5m-3-3 3 3-3 3"/>',
  dots: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  chev: '<path d="m6 9 6 6 6-6"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  play: '<path d="M8 5.5v13l10-6.5z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c1.2-4 4.1-6 7.5-6s6.3 2 7.5 6"/>',
  users: '<circle cx="9" cy="8" r="3.8"/><path d="M2.5 20c.9-3.8 3.4-5.6 6.5-5.6s5.6 1.8 6.5 5.6M15.8 4.4a3.8 3.8 0 0 1 0 7.2M18 14.8c1.9.8 3.1 2.5 3.7 5.2"/>',
  host: '<rect x="3.5" y="3.5" width="7" height="7" rx="1"/><rect x="13.5" y="3.5" width="7" height="7" rx="1"/><rect x="3.5" y="13.5" width="7" height="7" rx="1"/><path d="M13.5 13.5h3v3h-3zM20.5 13.5v3M17 20.5h3.5"/>',
  scan: '<path d="M3.5 8.5v-3a2 2 0 0 1 2-2h3M15.5 3.5h3a2 2 0 0 1 2 2v3M20.5 15.5v3a2 2 0 0 1-2 2h-3M8.5 20.5h-3a2 2 0 0 1-2-2v-3M7 12h10"/>',
  gear: '<path d="M3.5 6h8.5M17 6h3.5M3.5 12h3M11.5 12h9M3.5 18h9.5M18 18h2.5"/><circle cx="14.5" cy="6" r="2.5"/><circle cx="9" cy="12" r="2.5"/><circle cx="15.5" cy="18" r="2.5"/>',
  timer: '<circle cx="12" cy="13.5" r="7"/><path d="M12 13.5V10M9.5 2.5h5M18 6.5l1.5-1.5"/>',
  ruler: '<path d="M3.5 9.5h17v5h-17zM7 9.5v2.5M10.5 9.5v2.5M14 9.5v2.5M17.5 9.5v2.5"/>',
  book: '<path d="M4.5 5.5c2.5-1 5-1 7.5.8 2.5-1.8 5-1.8 7.5-.8v13c-2.5-1-5-1-7.5.8-2.5-1.8-5-1.8-7.5-.8zM12 6.3v13"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.5 3.5 5.5 3.5 8.5s-1 6-3.5 8.5c-2.5-2.5-3.5-5.5-3.5-8.5s1-6 3.5-8.5z"/>',
  bluetooth: '<path d="M7 7.5l10 9-5 4.5V3l5 4.5-10 9"/>',
  wifi: '<path d="M3 9.5a13 13 0 0 1 18 0M6 13a8.5 8.5 0 0 1 12 0M9 16.4a4 4 0 0 1 6 0"/><circle cx="12" cy="19.5" r=".8"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5v-3a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3"/>',
  paste: '<path d="M8.5 5.5h-2a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-11a2 2 0 0 0-2-2h-2"/><rect x="8.5" y="3.5" width="7" height="4" rx="1.3"/>',
  pencil: '<path d="M4 20l1.2-4.7L16.3 4.2a2.1 2.1 0 0 1 3 0l.5.5a2.1 2.1 0 0 1 0 3L8.7 18.8zM13.8 6.7l3.5 3.5"/>',
  phone: '<rect x="8" y="4.5" width="8" height="15" rx="2"/><path d="M11.5 16.3h1"/>',
  rack: '<path d="M2.8 5.5h18.4v10H2.8zM8.9 5.5v10M15.1 5.5v10M2 20h20"/>',
  share: '<path d="M12 3.5v12M7.5 8 12 3.5 16.5 8M5 12.5v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/>',
  crown: '<path d="M3.5 8.5 8 12l4-6.5 4 6.5 4.5-3.5L19 18.5H5zM5 21h14"/>',
  star: '<path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.8z"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  again: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4v4.5H15"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  hour: '<path d="M6.5 3.5h11M6.5 20.5h11M7.5 3.5c0 4 4.5 5 4.5 8.5S7.5 16.5 7.5 20.5M16.5 3.5c0 4-4.5 5-4.5 8.5s4.5 4.5 4.5 8.5"/>',
  alert: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5.5M12 16.3v.2"/>',
  door: '<path d="M13.5 3.5h-7v17h7M10 12h10.5m-3.5-3.5 3.5 3.5-3.5 3.5"/>',
  unlink: '<path d="M9.5 6.5 11 5a4.2 4.2 0 0 1 6 6l-1.5 1.5M14.5 17.5 13 19a4.2 4.2 0 0 1-6-6l1.5-1.5M4 4l16 16"/>',
  arrow: '<path d="M4.5 12h15m-5.5-5.5 5.5 5.5-5.5 5.5"/>',
  list: '<path d="M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.5M4.5 12h.5M4.5 17.5h.5"/>',
  download: '<path d="M12 3.5v11m-4.5-4.5 4.5 4.5 4.5-4.5M5 19.5h14"/>',
  speaker: '<path d="M4 9.5h3.5l5-4v13l-5-4H4z"/><path d="M16 9.2a4 4 0 0 1 0 5.6M18.6 6.6a7.6 7.6 0 0 1 0 10.8"/>',
  vibrate: '<rect x="8" y="3.5" width="8" height="17" rx="2"/><path d="M4.8 8.5v7M19.2 8.5v7M2 10.5v3M22 10.5v3"/>',
  moon: '<path d="M19.8 14.6A8.4 8.4 0 0 1 9.4 4.2a8.4 8.4 0 1 0 10.4 10.4z"/>',
  flight: '<path d="M7 14.5v6M4 17.5h6M11.5 13.5C13 9.2 15.6 6.6 19.5 5.5M15.9 3.7l3.6 1.8-2.4 3.2"/>'
} as const;

export type IconName = keyof typeof PATHS;

export function installIcons(): void {
  const symbols = Object.entries(PATHS)
    .map(([name, body]) => `<symbol id="i-${name}" viewBox="0 0 24 24">${body}</symbol>`)
    .join('');
  document.body.insertAdjacentHTML(
    'afterbegin',
    `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${symbols}</svg>`
  );
}
