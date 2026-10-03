import { describe, expect, it } from 'vitest';
import { createObstacles } from '../src/world/obstacles.js';

// Same mapping as a three.js Object3D with rotation.y = angle.
const toWorld = (cx, cz, lx, lz, a) => [
  cx + lx * Math.cos(a) + lz * Math.sin(a),
  cz - lx * Math.sin(a) + lz * Math.cos(a),
];

describe('obstacles', () => {
  it('ring: L-shaped footprint hits inside, misses in the notch and outside the height range', () => {
    const o = createObstacles();
    // L: 40x40 square with the upper-right 20x20 quadrant removed (notch at x 20..40, z 20..40).
    o.addRing([0, 40, 40, 20, 20, 0], [0, 0, 20, 20, 40, 40], 5, 30);
    expect(o.hit(10, 10, 10)).toBe(true);
    expect(o.hit(30, 10, 10)).toBe(true);
    expect(o.hit(10, 10, 30)).toBe(true);
    expect(o.hit(30, 10, 30)).toBe(false);
    expect(o.hit(10, 31, 10)).toBe(false);
    expect(o.hit(10, 4, 10)).toBe(false);
    expect(o.hit(-5, 10, 10)).toBe(false);
  });

  it('box: rotation matches three.js rotation.y', () => {
    const o = createObstacles();
    const a = Math.PI / 4;
    o.addBox(100, 200, 40, 10, a, 0, 20);
    const [ax, az] = toWorld(100, 200, 15, 0, a);
    expect(o.hit(ax, 10, az)).toBe(true);
    const [bx, bz] = toWorld(100, 200, -18, 0, a);
    expect(o.hit(bx, 10, bz)).toBe(true);
    // Off the narrow axis by more than half the depth.
    const [cx, cz] = toWorld(100, 200, 0, 8, a);
    expect(o.hit(cx, 10, cz)).toBe(false);
    // Unrotated corner location is empty once rotated.
    expect(o.hit(100 + 19, 10, 200 + 4)).toBe(false);
    expect(o.hit(100, 25, 200)).toBe(false);
  });

  it('box: unrotated box covers its corners', () => {
    const o = createObstacles();
    o.addBox(0, 0, 40, 10, 0, 0, 20);
    expect(o.hit(19, 10, 4)).toBe(true);
    expect(o.hit(21, 10, 0)).toBe(false);
    expect(o.hit(0, 10, 6)).toBe(false);
  });

  it('cylinder: hits inside the radius and misses outside it', () => {
    const o = createObstacles();
    o.addCylinder(50, 50, 10, 0, 100);
    expect(o.hit(50, 50, 50)).toBe(true);
    expect(o.hit(58, 50, 50)).toBe(true);
    expect(o.hit(60.5, 50, 50)).toBe(false);
    expect(o.hit(58, 50, 58)).toBe(false);
    expect(o.hit(50, 101, 50)).toBe(false);
  });

  it('finds obstacles spanning cell borders from any cell they overlap', () => {
    const o = createObstacles({ cellSize: 50 });
    o.addBox(125, 125, 200, 200, 0, 0, 50); // x, z in 25..225, crosses several cells
    for (const x of [26, 74, 76, 124, 126, 174, 176, 224]) {
      for (const z of [26, 74, 76, 124, 126, 174, 176, 224]) {
        expect(o.hit(x, 10, z)).toBe(true);
      }
    }
    expect(o.hit(24, 10, 125)).toBe(false);
    expect(o.hit(226, 10, 125)).toBe(false);
    expect(o.hit(125, 10, 24)).toBe(false);
    expect(o.hit(125, 10, 226)).toBe(false);
  });

  it('ignores invalid input and counts only valid additions', () => {
    const o = createObstacles();
    o.addRing([0, 10], [0, 10], 0, 10); // too few points
    o.addRing([0, 10, 10], [0, 0, NaN], 0, 10);
    o.addRing([0, 10, 10], [0, 0, 10], 10, 10); // y1 <= y0
    o.addRing([0, 10, 10], [0, 0, 10], 0, Infinity);
    o.addBox(0, 0, 0, 10, 0, 0, 10);
    o.addBox(0, 0, 10, -1, 0, 0, 10);
    o.addBox(0, 0, 10, 10, NaN, 0, 10);
    o.addBox(0, 0, 10, 10, 0, 5, 1);
    o.addCylinder(0, 0, 0, 0, 10);
    o.addCylinder(0, 0, 5, 10, 0);
    o.addCylinder(NaN, 0, 5, 0, 10);
    o.addBox(0, 0, 4000, 10, 0, 0, 10); // wider than 3 km
    o.addRing([0, 3500, 3500], [0, 0, 10], 0, 10);
    expect(o.count).toBe(0);
    expect(o.hit(0, 5, 0)).toBe(false);

    o.addRing([0, 10, 10], [0, 0, 10], 0, 10);
    o.addBox(100, 100, 10, 10, 0, 0, 10);
    o.addCylinder(200, 200, 5, 0, 10);
    expect(o.count).toBe(3);
  });

  it('works with negative coordinates', () => {
    const o = createObstacles();
    o.addRing([-60, -20, -20, -60], [-80, -80, -40, -40], 0, 20);
    o.addBox(-500, -700, 30, 30, 0.3, 0, 20);
    o.addCylinder(-5, -5, 3, 0, 20);
    expect(o.hit(-40, 10, -60)).toBe(true);
    expect(o.hit(-10, 10, -60)).toBe(false);
    expect(o.hit(-500, 10, -700)).toBe(true);
    expect(o.hit(-5, 10, -5)).toBe(true);
    expect(o.hit(-1, 10, -1)).toBe(false);
  });

  it('handles far-away coordinates', () => {
    const o = createObstacles();
    o.addCylinder(-60000, 60000, 10, 0, 50);
    o.addCylinder(60000, -60000, 10, 0, 50);
    expect(o.hit(-60000, 10, 60000)).toBe(true);
    expect(o.hit(60000, 10, -60000)).toBe(true);
    expect(o.hit(0, 10, 0)).toBe(false);
  });
});
