import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-game.ts';

const DOSSIER_CAPS = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

const rootDir = dirname(fileURLToPath(import.meta.url));
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

function ensureReadableTree(dirPath: string): void {
  if (process.platform === 'win32') return;
  chmodSync(dirPath, 0o755);
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = join(dirPath, entry.name);
    const stat = lstatSync(fullPath);
    if (stat.isDirectory()) {
      ensureReadableTree(fullPath);
    } else if (stat.isFile()) {
      chmodSync(fullPath, 0o644);
    }
  }
}

function copyTree(srcName: string): void {
  const srcPath = join(rootDir, srcName);
  if (!existsSync(srcPath)) {
    throw new Error(`Missing required directory beside main.ts: ${srcName}/`);
  }
  const destPath = join(outDir, srcName);
  cpSync(srcPath, destPath, { recursive: true, force: true });
  ensureReadableTree(destPath);
}

mkdirSync(outDir, { recursive: true });
copyTree('game');
copyTree('screenshots');

const dossierBytes = buildDossier(outDir, DOSSIER_CAPS);
const dossierPath = join(outDir, 'dossier.json');
writeFileSync(dossierPath, dossierBytes);
if (process.platform !== 'win32') {
  chmodSync(dossierPath, 0o644);
}
