import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { rootDir } from '../config.js';
import { createLogger } from '../lib/logger.js';
import { normalizeForMatch } from '../lib/text.js';

const logger = createLogger('assistant-kb');

const MAX_CHUNK_CHARS = 1800;
const MAX_CHUNKS = 4000;
const MAX_FILE_BYTES = 400_000;
const EXCLUDED_DIRS = new Set(['node_modules', '.git', 'data', 'vendor', 'dist', 'build']);
const INCLUDED_EXTENSIONS = new Set(['.md', '.js', '.mjs', '.json']);
// Files that could carry credentials or private data are never indexed.
const EXCLUDED_FILES = new Set(['.env', '.env.local', 'build.json']);
// The assistant's own prompt/synonym code would otherwise match every question
// and crowd out the real docs and command code.
const EXCLUDED_PATHS = new Set([
  'src/services/assistant.js',
  'src/services/assistant-knowledge.js',
]);

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'have', 'not', 'you',
  'ما', 'هل', 'في', 'من', 'على', 'عن', 'الى', 'إلى', 'مع', 'هذا', 'هذه', 'ذلك', 'التي', 'الذي',
  'و', 'او', 'أو', 'ثم', 'كان', 'لا', 'بس', 'شنو', 'وش', 'ايش', 'كيف', 'ليش', 'متى', 'وين',
]);

let state = {
  chunks: [],
  files: 0,
  builtAt: 0,
  building: null,
};

function isExcluded(relPath) {
  const segments = relPath.split(/[\\/]/);
  if (segments.some((part) => EXCLUDED_DIRS.has(part))) return true;
  if (EXCLUDED_FILES.has(segments.at(-1))) return true;
  if (EXCLUDED_PATHS.has(segments.join('/'))) return true;
  return false;
}

async function collectFiles(dir, base = dir) {
  let entries;

  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const files = [];

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full).replace(/\\/g, '/');

    if (isExcluded(rel)) continue;

    if (entry.isDirectory()) {
      files.push(...(await collectFiles(full, base)));
    } else if (entry.isFile() && INCLUDED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      files.push(full);
    }
  }

  return files;
}

function chunkText(text) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  const chunks = [];
  let current = '';

  const flush = () => {
    if (!current.trim()) return;
    chunks.push(current);
    current = '';
  };

  for (const line of lines) {
    if (line.length > MAX_CHUNK_CHARS) {
      flush();
      for (let i = 0; i < line.length; i += MAX_CHUNK_CHARS) {
        chunks.push(line.slice(i, i + MAX_CHUNK_CHARS));
      }
      continue;
    }

    if (current && current.length + line.length + 1 > MAX_CHUNK_CHARS) flush();
    current += (current ? '\n' : '') + line;
  }

  flush();
  return chunks;
}

// Arabic question words mapped to the English terms used in code and command
// names, so "اختصارات الأمر" can retrieve alias.js / command.aliases.
const SYNONYMS = new Map([
  ['اختصار', ['alias', 'aliases']],
  ['اختصارات', ['alias', 'aliases']],
  ['الاختصارات', ['alias', 'aliases']],
  ['بديل', ['alias']],
  ['بديله', ['alias']],
  ['بدائل', ['alias']],
  ['رتبه', ['role', 'roles']],
  ['رتب', ['role', 'roles']],
  ['رول', ['role', 'roles']],
  ['شخصيات', ['character', 'characters']],
  ['الشخصيات', ['character', 'characters']],
  ['شخصيه', ['character', 'characters']],
  ['الشخصيه', ['character', 'characters']],
  ['كاركتر', ['character', 'characters']],
  ['الكاركتر', ['character', 'characters']],
  ['متجر', ['store', 'shop']],
  ['المتجر', ['store', 'shop']],
  ['خلفيات', ['background', 'backgrounds']],
  ['الخلفيات', ['background', 'backgrounds']],
  ['خلفيه', ['background', 'backgrounds']],
  ['الخلفيه', ['background', 'backgrounds']],
  ['اظهار', ['show']],
  ['اظهر', ['show']],
  ['اظهرها', ['show']],
  ['اخفيها', ['hide']],
  ['اخفي', ['hide', 'hidden']],
  ['اخفيه', ['hide', 'hidden']],
  ['اخفاء', ['hide', 'hidden']],
  ['مخفي', ['hide', 'hidden']],
  ['تبويب', ['tab']],
  ['قسم', ['section', 'tab']],
  ['باقي', ['rest']],
  ['صلاحيه', ['permission', 'perm']],
  ['صلاحيات', ['permission', 'perm']],
  ['امر', ['command']],
  ['اوامر', ['command', 'commands']],
  ['قناه', ['channel']],
  ['قنوات', ['channel']],
  ['ترحيب', ['welcome']],
  ['تذاكر', ['ticket']],
  ['تذكره', ['ticket']],
  ['اعياد', ['birthday']],
  ['عيد', ['birthday']],
  ['مؤقت', ['timer']],
  ['مؤقتات', ['timer']],
  ['تايمر', ['timer']],
]);

function tokenize(text) {
  const base = normalizeForMatch(text)
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((word) => word.length >= 2 && !STOP_WORDS.has(word));
  const expanded = new Set(base);
  for (const word of base) {
    for (const synonym of SYNONYMS.get(word) ?? []) expanded.add(synonym);
  }
  return [...expanded];
}

function countOccurrences(haystack, needle) {
  let count = 0;
  let index = 0;

  while (count < 6) {
    const found = haystack.indexOf(needle, index);
    if (found === -1) break;
    count += 1;
    index = found + needle.length;
  }

  return count;
}

async function build() {
  const startedAt = Date.now();
  const sources = [];

  // Docs first (they explain intent and behaviour), then source code.
  for (const dir of ['docs', 'src']) {
    const files = await collectFiles(path.join(rootDir, dir), rootDir);
    for (const file of files) sources.push(file);
  }

  const readme = path.join(rootDir, 'README.md');
  try {
    await readFile(readme, 'utf8');
    sources.push(readme);
  } catch {
    // No README; fine.
  }

  const chunks = [];
  let indexedFiles = 0;

  for (const file of sources) {
    if (chunks.length >= MAX_CHUNKS) break;

    const rel = path.relative(rootDir, file).replace(/\\/g, '/');
    if (isExcluded(rel)) continue;

    try {
      const raw = await readFile(file, 'utf8');
      if (raw.length > MAX_FILE_BYTES) continue;

      const pieces = chunkText(raw);
      if (pieces.length === 0) continue;

      indexedFiles += 1;
      pieces.forEach((text, pieceIndex) => {
        chunks.push({
          path: rel,
          piece: pieceIndex,
          text,
          norm: normalizeForMatch(`${rel}\n${text}`),
          pathNorm: normalizeForMatch(rel),
        });
      });
    } catch (error) {
      logger.debug(`Skipping ${rel}: ${error.message}`);
    }
  }

  state = { chunks, files: indexedFiles, builtAt: Date.now(), building: null };
  logger.info(`Knowledge index ready: ${indexedFiles} file(s), ${chunks.length} chunk(s) in ${Date.now() - startedAt}ms`);
  return knowledgeStatus();
}

/** Builds the in-memory index if it has not been built yet. */
export async function ensureKnowledge() {
  if (state.builtAt > 0) return knowledgeStatus();
  if (!state.building) state.building = build();
  return state.building;
}

export async function rebuildKnowledge() {
  state.building = build();
  return state.building;
}

export function knowledgeStatus() {
  return { files: state.files, chunks: state.chunks.length, builtAt: state.builtAt || null };
}

export async function searchKnowledge(query, limit = 6) {
  await ensureKnowledge();

  const tokens = tokenize(query);
  if (tokens.length === 0) return [];

  const scored = [];

  for (const chunk of state.chunks) {
    let score = 0;
    let matched = 0;

    for (const token of new Set(tokens)) {
      const inBody = countOccurrences(chunk.norm, token);
      const inPath = chunk.pathNorm.includes(token) ? 3 : 0;
      const total = inBody + inPath;

      if (total > 0) {
        matched += 1;
        score += total * (token.length > 3 ? 1.5 : 1);
      }
    }

    // A multi-word question should prefer chunks that cover more of the words.
    if (matched > 0) score += matched * 2;

    if (score > 0) scored.push({ ...chunk, score });
  }

  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.piece - b.piece);

  // Keep at most two chunks per file so one huge source file cannot crowd out
  // the command definition or docs page that actually answers the question.
  const picked = [];
  const perPath = new Map();
  for (const chunk of scored) {
    if (picked.length >= Math.max(0, limit)) break;
    const count = perPath.get(chunk.path) ?? 0;
    if (count >= 2) continue;
    perPath.set(chunk.path, count + 1);
    picked.push(chunk);
  }

  return picked.map((chunk) => ({
    path: chunk.path,
    piece: chunk.piece,
    score: chunk.score,
    text: chunk.text.length > 1400 ? `${chunk.text.slice(0, 1400)}\n…` : chunk.text,
  }));
}

/** Exposed for tests: lets a suite drop the cached index. */
export function resetKnowledgeForTests() {
  state = { chunks: [], files: 0, builtAt: 0, building: null };
}
