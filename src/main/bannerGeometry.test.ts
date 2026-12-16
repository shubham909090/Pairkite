import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BANNER_SIZE, type Rect, clampToArea, defaultBannerBounds, resizeAnchored } from './bannerGeometry';

const area: Rect = { x: 0, y: 25, width: 1440, height: 875 };
const inside = (r: Rect, a: Rect) => r.x >= a.x && r.y >= a.y && r.x + r.width <= a.x + a.width && r.y + r.height <= a.y + a.height;

test('default placement is top-centre of the work area, expanded', () => {
  const b = defaultBannerBounds(area);
  assert.equal(b.width, BANNER_SIZE.expanded.width);
  assert.equal(b.height, BANNER_SIZE.expanded.height);
  assert.equal(b.y, area.y + 8);
  assert.equal(b.x, (1440 - b.width) / 2);
});

test('clamping keeps the whole window on the display, including a secondary one at negative coordinates', () => {
  const second: Rect = { x: -1920, y: -200, width: 1920, height: 1040 };
  for (const r of [
    { x: -5000, y: -5000, width: 600, height: 44 },
    { x: 5000, y: 5000, width: 600, height: 44 },
    { x: -100, y: 300, width: 600, height: 44 },
  ]) {
    assert.ok(inside(clampToArea(r, area), area));
    assert.ok(inside(clampToArea(r, second), second));
  }
});

test('clamping shrinks a window larger than a tiny display', () => {
  const tiny: Rect = { x: 10, y: 10, width: 400, height: 30 };
  const c = clampToArea({ x: 0, y: 0, width: 600, height: 44 }, tiny);
  assert.deepEqual(c, tiny);
});

test('collapse keeps the corner the bar was parked in, and expanding returns to the same spot', () => {
  const cases: Rect[] = [
    { x: 0, y: 25, width: 600, height: 44 }, // top-left
    { x: 840, y: 25, width: 600, height: 44 }, // top-right
    { x: 0, y: 856, width: 600, height: 44 }, // bottom-left
    { x: 840, y: 856, width: 600, height: 44 }, // bottom-right
    { x: 420, y: 300, width: 600, height: 44 }, // middle
  ];
  for (const start of cases) {
    const pill = resizeAnchored(start, 'collapsed', area);
    assert.equal(pill.width, BANNER_SIZE.collapsed.width);
    assert.equal(pill.height, BANNER_SIZE.collapsed.height);
    assert.ok(inside(pill, area));
    assert.deepEqual(resizeAnchored(pill, 'expanded', area), start);
  }
  const right = resizeAnchored(cases[1]!, 'collapsed', area);
  assert.equal(right.x + right.width, 1440);
  const bottom = resizeAnchored(cases[2]!, 'collapsed', area);
  assert.equal(bottom.y + bottom.height, 900);
});

test('expanding a pill near an edge is pulled back fully on screen', () => {
  const pill: Rect = { x: 700, y: 25, width: BANNER_SIZE.collapsed.width, height: BANNER_SIZE.collapsed.height };
  const small: Rect = { x: 0, y: 0, width: 1024, height: 768 };
  assert.ok(inside(resizeAnchored({ ...pill, x: 1024 - pill.width - 2 }, 'expanded', small), small));
});
