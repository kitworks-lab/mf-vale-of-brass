export const TERRAIN = Object.freeze({
  STONE: 'stone',
  GRASS: 'grass',
  WATER: 'water',
  BRIDGE: 'bridge',
  PARAPET: 'parapet',
  PILLAR: 'pillar',
  BRAZIER: 'brazier',
  CYPRESS: 'cypress',
});

export const SURFACE = Object.freeze({
  NONE: 'none',
  OIL: 'oil',
  FIRE: 'fire',
});

export const TEAM = Object.freeze({
  ALLY: 'ally',
  ENEMY: 'enemy',
});

export const UNIT_CLASS = Object.freeze({
  BULWARK: 'bulwark',
  ARBALEST: 'arbalest',
  ALCHEMIST: 'alchemist',
  LANCER: 'lancer',
  IRONCLAD: 'ironclad',
  SIEGE_BOW: 'siege_bow',
  HEXBINDER: 'hexbinder',
  DREAD_CAPTAIN: 'dread_captain',
});

export const STATUS = Object.freeze({
  BURNING: 'burning',
  ROOTED: 'rooted',
  EXPOSED: 'exposed',
  GUARDING: 'guarding',
  WARDED: 'warded',
  OVERWATCH: 'overwatch',
  VAULT_POISE: 'vault_poise',
});

export const PHASE = Object.freeze({
  PLAYER_TURN: 'player_turn',
  ENEMY_TURN: 'enemy_turn',
  ANIMATING: 'animating',
  VICTORY: 'victory',
  DEFEAT: 'defeat',
});

export const COVER = Object.freeze({
  NONE: 'none',
  HALF: 'half',
  FULL: 'full',
});

export const DIRS = Object.freeze([
  { name: 'N', dx: 0, dy: -1 },
  { name: 'E', dx: 1, dy: 0 },
  { name: 'S', dx: 0, dy: 1 },
  { name: 'W', dx: -1, dy: 0 },
]);

export function tileKey(x, y) {
  return `${x},${y}`;
}

export function manhattan(ax, ay, bx, by) {
  return Math.abs(ax - bx) + Math.abs(ay - by);
}
