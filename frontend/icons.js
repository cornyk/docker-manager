// Line icons (24×24, stroked). They look the same on every OS, unlike emoji.
const ICON_PATHS = {
  logo: 'M4 7h10M4 12h10M4 17h6.5M17 8.5l3.5 3.5-3.5 3.5',
  server: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  key: 'M14.5 13.5a5 5 0 1 0-3.9-3.9L3 17.2V21h3.8v-2.2H9V16.5h2.3zM16.5 7.5h.01',
  hash: 'M5 9h14M5 15h14M10 4 8 20M16 4l-2 16',
  terminal: 'M4 5h16v14H4zM7.5 9.5 10 12l-2.5 2.5M12 15h4.5',
  chart: 'M4 20h16M7 16v-5M12 16V7M17 16v-8',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7.5V12l3 2',
  layers: 'M12 3.5 21 8l-9 4.5L3 8zM3 12.5l9 4.5 9-4.5M3 16.5 12 21l9-4.5',
  pause: 'M8 5v14M16 5v14',
  play: 'M7 4.5v15l12-7.5z',
  zap: 'M13 3 5 13.5h6L10.5 21 19 10h-6z',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  archiveDown: 'M4 4h16v4H4zM5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M12 11v5.5M9.5 14l2.5 2.5 2.5-2.5',
  move: 'M4 12h15M14 7l5 5-5 5',
  chevronDown: 'M6 9l6 6 6-6',
  sidebar: 'M4 5h16v14H4zM9.5 5v14',
  upload: 'M12 15V4M7.5 8.5 12 4l4.5 4.5M5 20h14',
  download: 'M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14',
  power: 'M12 3.5v8M7.2 6.6a8 8 0 1 0 9.6 0',
  trash: 'M4 7h16M9.5 7V4.5h5V7M6 7l1 13h10l1-13M10 11v5.5M14 11v5.5',
  refresh: 'M20 11.5A8 8 0 0 0 5.6 6.4L4 8M4 4v4h4M4 12.5a8 8 0 0 0 14.4 5.1L20 16M20 20v-4h-4',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  x: 'M6 6l12 12M18 6 6 18',
  chevron: 'M9 6l6 6-6 6',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4',
  moon: 'M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z',
  monitor: 'M3 4.5h18v11H3zM8 20h8M12 15.5V20',
  settings: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  alert: 'M12 3.5 21.5 20h-19zM12 10v4.5M12 17.5h.01',
  inbox: 'M3 13h5l1.5 3h5L16 13h5M5.5 5h13L21 13v6H3v-6z',
  plus: 'M12 5v14M5 12h14',
  pencil: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  box: 'M12 3 20 7.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
  image: 'M4 6.5 12 3l8 3.5-8 3.5zM4 11.5l8 3.5 8-3.5M4 16.5 12 20l8-3.5',
  stack: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  hammer: 'M14 6l4 4M5 19l8.5-8.5M12 4.5l3-1.5 6 6-1.5 3-2-2-3 1-3-3 1-3z',
  disk: 'M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  net: 'M12 3v6M12 15v6M5 12H3M21 12h-2M9 9h6v6H9zM5 5l3 3M19 19l-3-3M19 5l-3 3M5 19l3-3',
  hex: 'M12 2.5 20.5 7.3v9.4L12 21.5l-8.5-4.8V7.3zM12 8.5l3 1.7v3.6l-3 1.7-3-1.7v-3.6z',
  node: 'M4 5h16v10H4zM9 19h6M12 15v4',
  secret: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3M12 15v2',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  folder: 'M3 6.5V18a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1V8.5a1 1 0 0 0-1-1h-8l-2-2.5H4a1 1 0 0 0-1 1.5z',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  up: 'M12 19V5M6 11l6-6 6 6',
  activity: 'M3 12h4l3-8 4 16 3-8h4',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01',
  stop: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z',
  restart: 'M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4',
  plug: 'M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0zM12 16v5',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  wsl: 'M4 5h16v14H4zM4 9h16M7 13l2.5 2L7 17M12 17h4',
  history: 'M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4M12 8v4l3 2',
  ctx: 'M4 7h16M4 12h16M4 17h10',
  copy: 'M9 8h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3',
};

// Solid parts drawn over the outline. A stop button as a bare outlined square
// reads as a character the font lacks, so it is a filled square in a circle.
const ICON_FILLS = {
  stop: 'M9.5 8.5h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z',
};

function icon(name, size = 16) {
  const d = ICON_PATHS[name] || ICON_PATHS.more, f = ICON_FILLS[name];
  const solid = f ? `<path d="${f}" fill="currentColor" stroke="none"/>` : '';
  return `<svg class="ic" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/>${solid}</svg>`;
}
