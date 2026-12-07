// 图标的路径数据（24×24 的坐标）。线性图标用 currentValue 取色；地图分类的图标按设计稿用固定的颜色。

/** 地图分类等固定颜色的图标。 */
export const BRAND_ICONS = {
  sight: '<path d="M3 18l5-12 4 6 3-4 6 10z" fill="#2fae7a"/>',
  lodging:
    '<path d="M3 15v-3a2 2 0 012-2h14a2 2 0 012 2v3M3 15h18M6 15v3M18 15v3" stroke="#2b6ef2" stroke-width="1.7" fill="none" stroke-linecap="round"/><path d="M5 10V8a2 2 0 012-2h10a2 2 0 012 2v2" stroke="#2b6ef2" stroke-width="1.7" fill="none"/>',
  meal:
    '<path d="M6 3v8M6 11c0 4 2 6 4 10M16 3c-2 0-3 3-3 6s2 4 3 4 3-1 3-4-1-6-3-6zM16 13v8" stroke="#f5893d" stroke-width="1.7" fill="none" stroke-linecap="round"/>',
  shopping:
    '<path d="M7 8h10l1 12H6z" fill="none" stroke="#e866a6" stroke-width="1.7" stroke-linejoin="round"/><path d="M9.5 8a2.5 2.5 0 015 0" stroke="#e866a6" stroke-width="1.7" fill="none"/>',
  airport: '<path d="M2 13l20-7-8 20-2.6-8.4z" fill="#7a64f8"/>',
  trainStation:
    '<rect x="5" y="3" width="14" height="14" rx="3.4" fill="none" stroke="#4b6cf5" stroke-width="1.7"/><path d="M5 10h14M9 20l-2 2M15 20l2 2" stroke="#4b6cf5" stroke-width="1.7" stroke-linecap="round"/><circle cx="9" cy="13.5" r="1.2" fill="#4b6cf5"/><circle cx="15" cy="13.5" r="1.2" fill="#4b6cf5"/>',
  favorite: '<path d="M12 20s-7-4.6-7-9.5A3.9 3.9 0 0112 7a3.9 3.9 0 017 3.5C19 15.4 12 20 12 20z" fill="#e5484d"/>',
} as const;

export type BrandIconName = keyof typeof BRAND_ICONS;

/** 跟随文字颜色的线性图标。 */
export const ICONS = {
  spark: '<path d="M12 3l1.7 4.6L18 9.3l-4.3 1.7L12 15.6l-1.7-4.6L6 9.3l4.3-1.7z" fill="currentColor"/><path d="M18.5 14l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" fill="currentColor"/>',
  pin: '<path d="M12 21s7-6.3 7-11a7 7 0 10-14 0c0 4.7 7 11 7 11z" stroke="currentColor" stroke-width="1.6"/><circle cx="12" cy="10" r="2.4" stroke="currentColor" stroke-width="1.6"/>',
  calendar:
    '<rect x="3.5" y="5" width="17" height="15" rx="2.5" stroke="currentColor" stroke-width="1.6"/><path d="M3.5 9.5h17M8 3.5v3M16 3.5v3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  heart:
    '<path d="M12 20s-7-4.6-7-9.5A3.9 3.9 0 0112 7a3.9 3.9 0 017 3.5C19 15.4 12 20 12 20z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>',
  chevron: '<path d="M6 9l6 6 6-6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  gear: '<circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="1.7"/><path d="M12 2.5l1.6 2.1 2.6-.5 1 2.4 2.4 1-.5 2.6 2.1 1.6-2.1 1.6.5 2.6-2.4 1-1 2.4-2.6-.5L12 21.5l-1.6-2.1-2.6.5-1-2.4-2.4-1 .5-2.6L2.9 12l2.1-1.6-.5-2.6 2.4-1 1-2.4 2.6.5z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>',
  close: '<path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  eye: '<path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" stroke="currentColor" stroke-width="1.6"/><circle cx="12" cy="12" r="2.8" stroke="currentColor" stroke-width="1.6"/>',
  eyeOff:
    '<path d="M2.5 12s3.5-6.5 9.5-6.5c1.7 0 3.2.5 4.4 1.3M21.5 12s-3.5 6.5-9.5 6.5c-1.7 0-3.2-.5-4.4-1.3" stroke="currentColor" stroke-width="1.6"/><path d="M4 20L20 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  refresh:
    '<path d="M20 11a8 8 0 10-1.6 6.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M20 5v6h-6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  send: '<path d="M4 12l16-8-6 16-3.2-6.2z" fill="currentColor"/>',
  plus: '<path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  minus: '<path d="M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  zoomIn: '<path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>',
  zoomOut: '<path d="M5 12h14" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>',
  layers:
    '<path d="M12 4l8 4-8 4-8-4z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M4 12l8 4 8-4M4 16l8 4 8-4" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>',
  locate:
    '<circle cx="12" cy="12" r="6.5" stroke="currentColor" stroke-width="1.6"/><circle cx="12" cy="12" r="2.2" stroke="currentColor" stroke-width="1.6"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
  alert:
    '<path d="M12 4l9 16H3z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M12 10v4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="17.4" r="1" fill="currentColor"/>',
  info: '<circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="1.7"/><path d="M12 11v5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="8" r="1.1" fill="currentColor"/>',
  bulb: '<path d="M12 3a6 6 0 00-3.5 10.9c.7.5 1 1.2 1 2V17h5v-1.1c0-.8.3-1.5 1-2A6 6 0 0012 3z" stroke="currentColor" stroke-width="1.6"/><path d="M9.5 20h5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  walk: '<circle cx="12" cy="5" r="2" stroke="currentColor" stroke-width="1.6"/><path d="M12 7v6m0 0l-3 6m3-6l3 6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  car: '<path d="M5 12l1.6-4.2A2 2 0 018.5 6.5h7a2 2 0 011.9 1.3L19 12M4.5 12h15a1 1 0 011 1v4.5h-2.6M3.5 17.5v-4.5a1 1 0 011-1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="7.2" cy="17.4" r="1.7" stroke="currentColor" stroke-width="1.6"/><circle cx="16.8" cy="17.4" r="1.7" stroke="currentColor" stroke-width="1.6"/>',
  bus: '<rect x="5" y="3.5" width="14" height="14" rx="3" stroke="currentColor" stroke-width="1.6"/><path d="M5 11h14M8.5 20l-1.5 1.5M15.5 20l1.5 1.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  more: '<circle cx="5.5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="18.5" cy="12" r="1.6" fill="currentColor"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.8A1.3 1.3 0 0110.8 3.5h2.4a1.3 1.3 0 011.3 1.3V7M6.5 7l.9 12.1a1.5 1.5 0 001.5 1.4h6.2a1.5 1.5 0 001.5-1.4L17.5 7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M10 11v5.5M14 11v5.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  edit: '<path d="M4.5 19.5h3.2L18.6 8.6a1.8 1.8 0 000-2.6l-.6-.6a1.8 1.8 0 00-2.6 0L4.5 16.3z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M14.5 6.5l3 3" stroke="currentColor" stroke-width="1.6"/>',
  search: '<circle cx="11" cy="11" r="6.5" stroke="currentColor" stroke-width="1.7"/><path d="M16 16l4.5 4.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
  clock: '<circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="1.6"/><path d="M12 7.5V12l3 2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  ticket: '<path d="M4 8.5A1.5 1.5 0 015.5 7h13A1.5 1.5 0 0120 8.5v2a1.8 1.8 0 000 3.6v1.4a1.5 1.5 0 01-1.5 1.5h-13A1.5 1.5 0 014 15.5v-1.4a1.8 1.8 0 000-3.6z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M14 7v10" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2 2"/>',
  city: '<path d="M3.5 20V9.5L9 6.5V20M9 20V11l6.5-3V20M15.5 20V13l5 1.8V20M3.5 20h17" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M5.8 12h1.2M5.8 15h1.2M11.3 13h1.2M11.3 16h1.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  mapBroken:
    '<path d="M3.5 6l5.5-2 6 2 5.5-2v14l-5.5 2-6-2-5.5 2zM9 4v14M15 6v14" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M4 20L20 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  back: '<path d="M15 5l-7 7 7 7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  chevronsLeft:
    '<path d="M11 6l-6 6 6 6M18 6l-6 6 6 6" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
  expand:
    '<path d="M15 4h5v5M20 4l-6 6M9 20H4v-5M4 20l6-6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z" fill="currentColor"/>',
  route: '<circle cx="6" cy="18" r="2.2" stroke="currentColor" stroke-width="1.6"/><path d="M8 18h7a3.5 3.5 0 000-7H9a3.5 3.5 0 010-7h7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M13 1.5l3 2.5-3 2.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  empty: '<path d="M12 3l1.8 4.6L18 9.4l-4.2 1.8L12 15.8 10.2 11.2 6 9.4l4.2-1.8z" fill="currentColor"/><path d="M18.5 14l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" fill="currentColor"/>',
  pause: '<path d="M8 5v14M16 5v14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
  user: '<circle cx="12" cy="8" r="3.4" stroke="currentColor" stroke-width="1.6"/><path d="M4.5 20c1.2-3.8 4-5.7 7.5-5.7s6.3 1.9 7.5 5.7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
} as const;

export type IconName = keyof typeof ICONS;
