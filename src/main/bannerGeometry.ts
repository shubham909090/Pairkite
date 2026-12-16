// Pure geometry for the floating session bar: sizes, default placement, clamping to a
// display's work area, and resizing between bar and pill without losing the user's spot.
// No Electron imports so it can be unit tested.

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export type BannerMode = 'expanded' | 'collapsed';

/** Window sizes. The page fills the window edge to edge: no transparent margin that could swallow clicks. */
export const BANNER_SIZE: Record<BannerMode, { width: number; height: number }> = {
  expanded: { width: 600, height: 44 },
  // Reserve room for "Paused" as well as "Live" so End stays fully clickable.
  collapsed: { width: 204, height: 36 },
};

/** Gap kept from the top of the work area for the first placement. */
const TOP_GAP = 8;

/** Top-center of the work area: where a new session's bar first appears. */
export function defaultBannerBounds(area: Rect, mode: BannerMode = 'expanded'): Rect {
  const size = fit(BANNER_SIZE[mode], area);
  return clampToArea({ x: Math.round(area.x + (area.width - size.width) / 2), y: area.y + TOP_GAP, ...size }, area);
}

/** Keeps the whole window (and so the End button) inside `area`; shrinks it only if the area is smaller. */
export function clampToArea(rect: Rect, area: Rect): Rect {
  const { width, height } = fit(rect, area);
  const x = Math.min(Math.max(Math.round(rect.x), area.x), area.x + area.width - width);
  const y = Math.min(Math.max(Math.round(rect.y), area.y), area.y + area.height - height);
  return { x, y, width, height };
}

/**
 * New bounds for switching modes. The edge nearest the screen edge stays put (left, right
 * or centre horizontally; top or bottom vertically), so a pill parked in a corner stays in
 * that corner and collapse-then-expand returns to the same spot unless clamping intervened.
 */
export function resizeAnchored(current: Rect, mode: BannerMode, area: Rect): Rect {
  const size = fit(BANNER_SIZE[mode], area);
  const cx = current.x + current.width / 2 - area.x;
  const cy = current.y + current.height / 2 - area.y;
  let x: number;
  if (cx < area.width / 3) x = current.x;
  else if (cx > (area.width * 2) / 3) x = current.x + current.width - size.width;
  else x = current.x + (current.width - size.width) / 2;
  const y = cy > area.height / 2 ? current.y + current.height - size.height : current.y;
  return clampToArea({ x, y, ...size }, area);
}

export function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function fit(size: { width: number; height: number }, area: Rect): { width: number; height: number } {
  return { width: Math.min(size.width, area.width), height: Math.min(size.height, area.height) };
}
