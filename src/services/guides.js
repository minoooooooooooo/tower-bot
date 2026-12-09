import { existsSync } from 'node:fs';
import path from 'node:path';
import { AttachmentBuilder } from 'discord.js';
import { rootDir } from '../config.js';

/**
 * The explainer cards in assets/guides (one per system). Commands attach them
 * when a member asks how something works; a missing file is skipped so a
 * partial deploy never breaks the reply.
 */
const GUIDE_DIR = path.join(rootDir, 'assets', 'guides');

export const GUIDE_KEYS = ['earn', 'transfer', 'rent', 'rotation', 'auction', 'models'];

export function guideFiles(keys) {
  return keys
    .map((key) => path.join(GUIDE_DIR, `guide-${key}.png`))
    .filter((file) => existsSync(file))
    .map((file) => new AttachmentBuilder(file, { name: path.basename(file) }));
}
