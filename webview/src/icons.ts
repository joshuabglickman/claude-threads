// 16px stroke icons that take the current text color, so they follow both IDE themes.
const svg = (body: string) =>
  `<svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const icons = {
  plus: svg('<path d="M8 3v10M3 8h10"/>'),
  stop: svg('<rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor" stroke="none"/>'),
  stopAll: svg('<rect x="2" y="5" width="7" height="7" rx="1"/><path d="M6 3h7a1 1 0 0 1 1 1v7"/>'),
  trash: svg('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>'),
  gear: svg('<circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1"/>'),
  check: svg('<path d="M3.5 8.5l3 3 6-7"/>'),
  error: svg('<circle cx="8" cy="8" r="6"/><path d="M6 6l4 4M10 6l-4 4"/>'),
  cancelled: svg('<circle cx="8" cy="8" r="6"/><path d="M4 12l8-8"/>'),
  chevron: svg('<path d="M6 4l4 4-4 4"/>'),
  copy: svg('<rect x="5.5" y="5.5" width="8" height="8" rx="1.2"/><path d="M10.5 3.5V3a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v6.5a1 1 0 0 0 1 1h.5"/>'),
  edit: svg('<path d="M10.5 2.5l3 3L6 13H3v-3z"/>'),
  close: svg('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>'),
  menu: svg('<path d="M2.5 4h11M2.5 8h11M2.5 12h11"/>'),
  bulb: svg('<path d="M6 13h4M6.5 11h3M8 2a4 4 0 0 0-2.5 7.1c.6.5 1 1.1 1 1.9h3c0-.8.4-1.4 1-1.9A4 4 0 0 0 8 2z"/>'),
  send: svg('<path d="M2.5 8h10M8.5 4l4 4-4 4"/>'),
  shield: svg('<path d="M8 1.8l5 2v3.7c0 3.1-2.1 5.6-5 6.7-2.9-1.1-5-3.6-5-6.7V3.8z"/><path d="M8 5.2v3.3M8 10.6v.1"/>'),
  question: svg('<circle cx="8" cy="8" r="6"/><path d="M6.2 6.3a1.9 1.9 0 0 1 3.7.4c0 1.3-1.9 1.6-1.9 2.8M8 11.4v.1"/>'),
  dot: svg('<circle cx="8" cy="8" r="3.2" fill="currentColor" stroke="none"/>'),
  spinner: '<span class="spinner" aria-label="Running"></span>',
  logo: svg('<path d="M8 1.5v13M1.5 8h13M3.4 3.4l9.2 9.2M12.6 3.4l-9.2 9.2"/>'),
};
