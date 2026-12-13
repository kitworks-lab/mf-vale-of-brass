import { COVER, DIRS, STATUS, SURFACE, TERRAIN, tileKey } from './types.js';
import { getTile } from './maps.js';

export function isWalkableTerrain(terrain) {
  return (
    terrain === TERRAIN.STONE ||
    terrain === TERRAIN.GRASS ||
    terrain === TERRAIN.WATER ||
    terrain === TERRAIN.BRIDGE
  );
}

export function tileMoveCost(tile) {
  if (!tile) return Infinity;
  if (tile.terrain === TERRAIN.WATER) return 2;
  if (tile.surface === SURFACE.OIL) return 2;
  if (tile.surface === SURFACE.FIRE) return 2;
  return 1;
}

export function canStepBetween(fromTile, toTile) {
  if (!fromTile || !toTile) return false;
  return Math.abs(toTile.height - fromTile.height) <= 1;
}

export function getUnitAt(state, x, y) {
  return state.units.find((u) => u.alive && u.x === x && u.y === y) || null;
}

export function computeMoveRange(state, unit) {
  const result = new Map();
  if (!unit || !unit.alive) return result;
  if (unit.statuses[STATUS.ROOTED] > 0) return result;

  const startKey = tileKey(unit.x, unit.y);
  const dist = new Map([[startKey, 0]]);
  const prev = new Map();
  const queue = [{ x: unit.x, y: unit.y, cost: 0 }];

  while (queue.length > 0) {
    queue.sort((a, b) => a.cost - b.cost);
    const cur = queue.shift();
    const curKey = tileKey(cur.x, cur.y);
    if (cur.cost > (dist.get(curKey) ?? Infinity)) continue;
    const fromTile = getTile(state.map, cur.x, cur.y);

    for (const d of DIRS) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      const nextTile = getTile(state.map, nx, ny);
      if (!nextTile || !isWalkableTerrain(nextTile.terrain)) continue;
      if (!canStepBetween(fromTile, nextTile)) continue;

      const occupant = getUnitAt(state, nx, ny);
      if (occupant && occupant.team !== unit.team) continue;

      const stepCost = tileMoveCost(nextTile);
      const nextCost = cur.cost + stepCost;
      if (nextCost > unit.move) continue;

      const nextKey = tileKey(nx, ny);
      if (nextCost < (dist.get(nextKey) ?? Infinity)) {
        dist.set(nextKey, nextCost);
        prev.set(nextKey, curKey);
        queue.push({ x: nx, y: ny, cost: nextCost });
      }
    }
  }

  for (const [k, cost] of dist.entries()) {
    if (k === startKey) continue;
    const [x, y] = k.split(',').map(Number);
    if (getUnitAt(state, x, y)) continue;
    result.set(k, { x, y, cost, prevKey: prev.get(k) });
  }
  result.set(startKey, { x: unit.x, y: unit.y, cost: 0, prevKey: null, isOrigin: true });
  return result;
}

export function reconstructPath(rangeMap, destX, destY) {
  const endKey = tileKey(destX, destY);
  const entry = rangeMap.get(endKey);
  if (!entry || entry.isOrigin) return [];
  const path = [];
  let curKey = endKey;
  let guard = 0;
  while (curKey && guard < 64) {
    guard++;
    const [x, y] = curKey.split(',').map(Number);
    path.push({ x, y });
    const node = rangeMap.get(curKey);
    if (!node || !node.prevKey) break;
    curKey = node.prevKey;
  }
  path.reverse();
  return path;
}

export function computeVaultTiles(state, unit, minRange = 2, maxRange = 3, maxHeightDelta = 2) {
  const tiles = [];
  if (!unit || !unit.alive) return tiles;
  const originTile = getTile(state.map, unit.x, unit.y);
  if (!originTile) return tiles;

  for (let y = 0; y < state.map.height; y++) {
    for (let x = 0; x < state.map.width; x++) {
      const dist = Math.abs(x - unit.x) + Math.abs(y - unit.y);
      if (dist < minRange || dist > maxRange) continue;
      const t = getTile(state.map, x, y);
      if (!t || !isWalkableTerrain(t.terrain)) continue;
      if (t.terrain === TERRAIN.WATER) continue;
      if (Math.abs(t.height - originTile.height) > maxHeightDelta) continue;
      if (getUnitAt(state, x, y)) continue;
      tiles.push({ x, y });
    }
  }
  return tiles;
}

export function getCoverAtTile(map, x, y) {
  const center = getTile(map, x, y);
  const out = { N: COVER.NONE, E: COVER.NONE, S: COVER.NONE, W: COVER.NONE };
  if (!center) return out;
  for (const d of DIRS) {
    const nb = getTile(map, x + d.dx, y + d.dy);
    if (!nb) continue;
    if (nb.terrain === TERRAIN.PILLAR || nb.terrain === TERRAIN.BRAZIER) {
      out[d.name] = COVER.FULL;
    } else if (nb.terrain === TERRAIN.PARAPET || nb.terrain === TERRAIN.CYPRESS) {
      out[d.name] = COVER.HALF;
    } else if (nb.height >= center.height + 2) {
      out[d.name] = COVER.FULL;
    } else if (nb.height === center.height + 1 && isWalkableTerrain(nb.terrain)) {
      out[d.name] = COVER.HALF;
    }
  }
  return out;
}

export function getBestCoverSummary(map, x, y) {
  const c = getCoverAtTile(map, x, y);
  const vals = Object.values(c);
  if (vals.includes(COVER.FULL)) return COVER.FULL;
  if (vals.includes(COVER.HALF)) return COVER.HALF;
  return COVER.NONE;
}
