const paths = {
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  "eye-off": "m3 3 18 18M10.6 5.1A12 12 0 0 1 12 5c6.5 0 10 7 10 7a20 20 0 0 1-3 3.8M6.2 6.2A22 22 0 0 0 2 12s3.5 7 10 7a13 13 0 0 0 5.8-1.4M10 10a3 3 0 0 0 4 4",
  target: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0M13 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0",
  wallet: "M20 8H5a2 2 0 0 1 0-4l12-2v6M5 4a2 2 0 0 0-2 2v14h17V8M20 12h-5v5h5",
  home: "M3 11l9-8 9 8M5 10v11h5v-7h4v7h5V10",
  list: "M7 6h14M7 12h14M7 18h14M3 6h.1M3 12h.1M3 18h.1",
  chart: "M12 3v9h9M9 3a9 9 0 1 0 12 12",
  calendar: "M4 5h16v16H4ZM8 2v6M16 2v6M4 10h16",
  person: "M16 6a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 22v-3a8 8 0 0 1 16 0v3Z",
  arrow: "M4 12h16M13 5l7 7-7 7",
  plus: "M12 3v18M3 12h18",
  up: "M3 16l6-6 4 4 8-9M15 5h6v6",
  down: "M3 8l6 6 4-4 8 9M15 19h6v-6",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v6l4 2",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M15 15l6 6",
  edit: "M15 5l4 4M3 21l4-1L21 6l-4-4L3 16Z",
  trash: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7",
  pause: "M8 5v14M16 5v14",
  play: "M7 4l14 8-14 8Z",
  check: "M4 12l5 5L20 6",
  close: "M5 5l14 14M19 5L5 19",
  exit: "M9 3H3v18h6M8 12h13M16 7l5 5-5 5",
  menu: "M3 6h18M3 12h18M3 18h18",
  copy: "M9 8h11v13H9ZM15 8V3H3v13h6",
  download: "M12 3v12M7 10l5 5 5-5M4 17v4h16v-4",
  upload: "M12 16V4M7 9l5-5 5 5M4 17v4h16v-4",
  sun: "M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1 1M18 18l1 1M5 19l1-1M18 6l1-1",
  moon: "M20 14A9 9 0 0 1 10 3a9 9 0 1 0 10 11",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 11v6M12 7h.1",
  wifi: "M2 8a16 16 0 0 1 20 0M5 12a11 11 0 0 1 14 0M8 16a6 6 0 0 1 8 0M12 20h.1",
  refresh: "M20 8a8 8 0 0 0-14-3L3 8M3 3v5h5M4 16a8 8 0 0 0 14 3l3-3M21 21v-5h-5",
  hand: "M7 13V5a2 2 0 0 1 4 0v6M11 10V3a2 2 0 0 1 4 0v8M15 11V5a2 2 0 0 1 4 0v9M7 11l-2-2a2 2 0 0 0-3 3l5 8a6 6 0 0 0 5 3h2a7 7 0 0 0 7-7V9a2 2 0 0 0-4 0M3 2L1 0M22 3l2-2",
  tag: "M3 3h8l10 10-8 8L3 11ZM7 7h.1",
  bag: "M5 7h14l2 14H3ZM9 7V5a3 3 0 0 1 6 0v2",
  bus: "M5 3h14v15H5ZM5 11h14M8 3v8M16 3v8M8 15h.1M16 15h.1M7 18v3M17 18v3",
  game: "M6 7h12l4 11-4 3-4-5h-4l-4 5-4-3ZM6 12h4M8 10v4M16 11h.1M18 13h.1",
  more: "M5 12h.1M12 12h.1M19 12h.1",
  link: "M9 15l6-6M8 16l-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0M16 8l1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0",
};
export function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${paths[name] || paths.wallet}"/></svg>`;
}
export function hydrateIcons(root = document) {
  for (const node of root.querySelectorAll("[data-icon]")) {
    if (!node.dataset.iconReady) {
      node.innerHTML = icon(node.dataset.icon);
      node.dataset.iconReady = "true";
    }
  }
}
