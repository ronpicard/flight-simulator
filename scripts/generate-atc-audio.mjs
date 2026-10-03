// Generates the scripted ATC radio clips in public/audio/atc/ (npm run atc-audio).
//
// The clips are synthesized with the macOS system voices (`say`) and encoded to mono AAC
// (`afconvert`), for personal use only. Do not redistribute the generated audio: the voices'
// licences are tied to the Mac they ship with.
//
// Regenerate:
//   npm run atc-audio              render only the missing clips
//   npm run atc-audio -- --force   re-render every clip (after editing src/audio/atcScript.js)
//
// Needs macOS (`say`, `afconvert`, `afinfo`). Also writes public/audio/atc/index.json,
// which maps each clip id to its duration in seconds (used for scheduling).

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LINES } from '../src/audio/atcScript.js';

const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'public', 'audio', 'atc');
const CONCURRENCY = 4;
const force = process.argv.includes('--force');

if (process.platform !== 'darwin') {
  console.error(
    `generate-atc-audio: this script needs macOS (the "say" and "afconvert" tools); found platform "${process.platform}". ` +
      'Run it on a Mac and commit the generated public/audio/atc/ clips.',
  );
  process.exit(1);
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function duration(file) {
  const { stdout } = await run('afinfo', [file]);
  const m = /estimated duration:\s*([0-9.]+)\s*sec/.exec(stdout);
  if (!m) throw new Error(`could not read the duration of ${file} from afinfo output`);
  return Math.round(parseFloat(m[1]) * 100) / 100;
}

async function render(line, tmp) {
  const out = path.join(OUT_DIR, `${line.id}.m4a`);
  if (!force && (await exists(out))) return false;
  const aiff = path.join(tmp, `${line.id}.aiff`);
  try {
    await run('say', ['-v', line.voice, '-r', String(line.rate), '-o', aiff, '--', line.text]);
    await run('afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '40000', '-c', '1', aiff, out]);
  } catch (err) {
    throw new Error(`clip "${line.id}" (voice "${line.voice}") failed: ${err.stderr || err.message}`, { cause: err });
  } finally {
    await rm(aiff, { force: true });
  }
  return true;
}

async function pool(items, worker) {
  const queue = [...items];
  const workers = Array.from({ length: CONCURRENCY }, async () => {
    for (let item = queue.shift(); item; item = queue.shift()) await worker(item);
  });
  await Promise.all(workers);
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const tmp = await mkdtemp(path.join(tmpdir(), 'atc-audio-'));
  const durations = {};
  let rendered = 0;
  try {
    await pool(LINES, async (line) => {
      if (await render(line, tmp)) rendered += 1;
      durations[line.id] = await duration(path.join(OUT_DIR, `${line.id}.m4a`));
    });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }

  const index = {};
  for (const line of LINES) index[line.id] = durations[line.id];
  await writeFile(path.join(OUT_DIR, 'index.json'), `${JSON.stringify(index, null, 1)}\n`);

  let bytes = 0;
  for (const name of await readdir(OUT_DIR)) {
    if (name.endsWith('.m4a')) bytes += (await stat(path.join(OUT_DIR, name))).size;
  }
  console.log(
    `atc-audio: ${LINES.length} clips (${rendered} rendered, ${LINES.length - rendered} kept), ${(bytes / 1024 / 1024).toFixed(2)} MB in ${path.relative(ROOT, OUT_DIR)}`,
  );
}

main().catch((err) => {
  console.error(`generate-atc-audio: ${err.message}`);
  process.exit(1);
});
