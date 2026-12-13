import { SURFACE, TERRAIN, UNIT_CLASS } from './types.js';

const CHAR_MAP = {
  '.': TERRAIN.STONE,
  ',': TERRAIN.GRASS,
  '~': TERRAIN.WATER,
  '=': TERRAIN.BRIDGE,
  'p': TERRAIN.PARAPET,
  '#': TERRAIN.PILLAR,
  'b': TERRAIN.BRAZIER,
  't': TERRAIN.CYPRESS,
};

function buildMap(spec) {
  const height = spec.terrainRows.length;
  const width = spec.terrainRows[0].length;
  const tiles = [];
  for (let y = 0; y < height; y++) {
    const row = [];
    for (let x = 0; x < width; x++) {
      const ch = spec.terrainRows[y][x];
      const h = Number(spec.heightRows[y][x]);
      row.push({
        x,
        y,
        terrain: CHAR_MAP[ch] || TERRAIN.STONE,
        height: Number.isNaN(h) ? 0 : h,
        surface: SURFACE.NONE,
        oilBarrel: false,
      });
    }
    tiles.push(row);
  }
  for (const [x, y] of spec.oilTiles || []) {
    if (tiles[y]?.[x]) tiles[y][x].surface = SURFACE.OIL;
  }
  for (const [x, y] of spec.fireTiles || []) {
    if (tiles[y]?.[x]) tiles[y][x].surface = SURFACE.FIRE;
  }
  for (const [x, y] of spec.oilBarrels || []) {
    if (tiles[y]?.[x]) {
      tiles[y][x].oilBarrel = true;
      tiles[y][x].surface = SURFACE.OIL;
    }
  }
  return {
    id: spec.id,
    stageNum: spec.stageNum,
    name: spec.name,
    subtitle: spec.subtitle,
    brief: spec.brief,
    width,
    height,
    tiles,
    spawns: spec.spawns.map((s) => ({ ...s })),
  };
}

export const MAP_SPECS = [
  {
    id: 'sunken-viaduct',
    stageNum: 1,
    name: 'Sunken Viaduct',
    subtitle: 'Sunlit River Crossing',
    brief: 'Hold the sandstone archer terrace and ignite the bridge oil choke against 4 Legion raiders.',
    terrainRows: [
      't..p~~,.,t',
      ',..p~~..p,',
      ',..,~~.,.,',
      ',...==.p.#',
      ',...==...b',
      ',.,~~~p..,',
      't.,~~~.,p,',
      't,,,~~,,tt',
    ],
    heightRows: [
      '1222001111',
      '1222001221',
      '1221001121',
      '1111111122',
      '1111111111',
      '1110001111',
      '1110001111',
      '1110001111',
    ],
    oilTiles: [[5, 3], [5, 4], [6, 3], [6, 4]],
    oilBarrels: [[5, 3]],
    spawns: [
      { id: 'ally_bulwark', classId: UNIT_CLASS.BULWARK, name: 'Cassian', x: 2, y: 3 },
      { id: 'ally_arbalest', classId: UNIT_CLASS.ARBALEST, name: 'Talia', x: 1, y: 1 },
      { id: 'ally_alchemist', classId: UNIT_CLASS.ALCHEMIST, name: 'Lyra', x: 2, y: 2 },
      { id: 'ally_lancer', classId: UNIT_CLASS.LANCER, name: 'Darius', x: 2, y: 5 },
      { id: 'enemy_iron1', classId: UNIT_CLASS.IRONCLAD, name: 'Ironclad I', x: 6, y: 3 },
      { id: 'enemy_iron2', classId: UNIT_CLASS.IRONCLAD, name: 'Ironclad II', x: 7, y: 5 },
      { id: 'enemy_bow1', classId: UNIT_CLASS.SIEGE_BOW, name: 'Siege Bow', x: 8, y: 2 },
      { id: 'enemy_hex1', classId: UNIT_CLASS.HEXBINDER, name: 'Hexbinder', x: 8, y: 4 },
    ],
  },
  {
    id: 'terraced-aqueduct',
    stageNum: 2,
    name: 'Terraced Aqueduct',
    subtitle: 'Colonnade High Ground',
    brief: 'Scale the multi-tier travertine cliffs, vault the aqueduct channel, and rout 5 Legion defenders.',
    terrainRows: [
      't..#...#..t',
      ',..p...p..,',
      ',....~....p',
      '.,..===..#.',
      ',..p.~.p..b',
      ',....~....,',
      ',.#..~.p..,',
      't...,~,.,#t',
      'tt,,,~,,,tt',
    ],
    heightRows: [
      '12222333221',
      '12222333221',
      '11221012222',
      '11111112222',
      '11121012222',
      '11221011211',
      '11221011111',
      '11111011111',
      '11111011111',
    ],
    oilTiles: [[5, 3], [6, 3], [7, 2]],
    oilBarrels: [[6, 3]],
    spawns: [
      { id: 'ally_bulwark', classId: UNIT_CLASS.BULWARK, name: 'Cassian', x: 3, y: 3 },
      { id: 'ally_arbalest', classId: UNIT_CLASS.ARBALEST, name: 'Talia', x: 2, y: 1 },
      { id: 'ally_alchemist', classId: UNIT_CLASS.ALCHEMIST, name: 'Lyra', x: 2, y: 4 },
      { id: 'ally_lancer', classId: UNIT_CLASS.LANCER, name: 'Darius', x: 3, y: 6 },
      { id: 'enemy_iron1', classId: UNIT_CLASS.IRONCLAD, name: 'Ironclad I', x: 6, y: 4 },
      { id: 'enemy_iron2', classId: UNIT_CLASS.IRONCLAD, name: 'Ironclad II', x: 8, y: 5 },
      { id: 'enemy_bow1', classId: UNIT_CLASS.SIEGE_BOW, name: 'Siege Bow I', x: 6, y: 1 },
      { id: 'enemy_bow2', classId: UNIT_CLASS.SIEGE_BOW, name: 'Siege Bow II', x: 9, y: 2 },
      { id: 'enemy_hex1', classId: UNIT_CLASS.HEXBINDER, name: 'Hexbinder', x: 8, y: 2 },
    ],
  },
  {
    id: 'obsidian-bastion',
    stageNum: 3,
    name: 'Obsidian Bastion',
    subtitle: 'Citadel of the Dread Captain',
    brief: 'Storm the three-tier fortress ramparts, shatter the oil moat, and fell the Dread Captain.',
    terrainRows: [
      't..p~~....#t',
      ',..b~~.p...b',
      ',..,~~......',
      ',...==.....#',
      ',..,==.....,',
      ',..p~~p....b',
      ',..,~~...#.t',
      't.,~~~....pt',
      'tt,,~~,,,ttt',
    ],
    heightRows: [
      '233300122332',
      '233300122332',
      '222200122232',
      '122111122222',
      '112111112222',
      '122200112222',
      '111100112221',
      '111000111221',
      '111000111111',
    ],
    oilTiles: [[6, 3], [6, 4], [7, 4], [7, 5]],
    oilBarrels: [[6, 4], [7, 5]],
    spawns: [
      { id: 'ally_bulwark', classId: UNIT_CLASS.BULWARK, name: 'Cassian', x: 3, y: 4 },
      { id: 'ally_arbalest', classId: UNIT_CLASS.ARBALEST, name: 'Talia', x: 2, y: 1 },
      { id: 'ally_alchemist', classId: UNIT_CLASS.ALCHEMIST, name: 'Lyra', x: 2, y: 3 },
      { id: 'ally_lancer', classId: UNIT_CLASS.LANCER, name: 'Darius', x: 2, y: 6 },
      { id: 'enemy_boss', classId: UNIT_CLASS.DREAD_CAPTAIN, name: 'Dread Captain', x: 9, y: 4 },
      { id: 'enemy_iron1', classId: UNIT_CLASS.IRONCLAD, name: 'Bastion Guard I', x: 7, y: 3 },
      { id: 'enemy_iron2', classId: UNIT_CLASS.IRONCLAD, name: 'Bastion Guard II', x: 8, y: 6 },
      { id: 'enemy_bow1', classId: UNIT_CLASS.SIEGE_BOW, name: 'Rampart Bow', x: 9, y: 1 },
      { id: 'enemy_hex1', classId: UNIT_CLASS.HEXBINDER, name: 'Cinder Hex', x: 10, y: 2 },
    ],
  },
];

export function createMapById(mapId) {
  const spec = MAP_SPECS.find((m) => m.id === mapId) || MAP_SPECS[0];
  return buildMap(spec);
}

export function createMapByIndex(index) {
  const clamped = Math.max(0, Math.min(MAP_SPECS.length - 1, index));
  return buildMap(MAP_SPECS[clamped]);
}

export function getTile(map, x, y) {
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) return null;
  return map.tiles[y][x];
}
