// Generate a caller voice pack once with OpenRouter text-to-speech, saved to public/voices/<pack>/.
// Each pack shows up in the game's Settings under "Caller voice"; run this again with another
// voice to add more. The game falls back to the browser's voice for anything missing.
//
//   1. Put your key in .env:      OPENROUTER_API_KEY=sk-or-...
//   2. See what will be generated: npm run voices -- --dry-run
//   3. Generate:                  npm run voices
//   4. Another voice:             set TTS_VOICE=daniel (and TTS_LABEL="Daniel") in .env, run again
//
// Options (env vars or .env):
//   TTS_MODEL  default elevenlabs/eleven-v3   (any OpenRouter speech model)
//   TTS_VOICE  default george                 (voice IDs are per model)
//   TTS_PACK   folder name, default the voice (use e.g. george-v3 to keep two takes of one voice)
//   TTS_LABEL  name shown in Settings, default the voice, capitalised
//   TTS_DEFAULT=1  make this pack the default voice (or edit "default": true in public/voices/index.json)
//   TTS_PREFIX optional text put before every line, e.g. "[excited] " for ElevenLabs v3 audio tags
// Flags: --dry-run (just list lines + character count), --force (regenerate existing files)
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NICKNAMES, spokenCall } from '../src/bingo';

// Minimal .env loader (KEY=VALUE lines) so no extra dependency is needed.
const envFile = resolve('.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const args = new Set(process.argv.slice(2));
const dry = args.has('--dry-run');
const force = args.has('--force');
const model = process.env.TTS_MODEL || 'elevenlabs/eleven-v3';
const voice = process.env.TTS_VOICE || 'george';
const prefix = process.env.TTS_PREFIX || '';
const pack = (process.env.TTS_PACK || voice).toLowerCase().replace(/[^a-z0-9-]+/g, '-');
const label = process.env.TTS_LABEL || voice.charAt(0).toUpperCase() + voice.slice(1);
const voicesDir = resolve('public', 'voices');
const outDir = join(voicesDir, pack);

/** Every clip the game can play: file name -> text. */
const lines: Record<string, string> = {};
for (const k of Object.keys(NICKNAMES)) {
  const n = Number(k);
  lines[`call-${n}.mp3`] = spokenCall(n, true);
  lines[`num-${n}.mp3`] = spokenCall(n, false);
}
lines['bingo.mp3'] = 'Bingo! We have a winner!';
lines['false.mp3'] = 'Ooh, not quite!';

const chars = Object.values(lines).reduce((a, t) => a + prefix.length + t.length, 0);
console.log(`${Object.keys(lines).length} clips, ${chars} characters, model ${model}, voice ${voice}, pack "${label}" (public/voices/${pack})`);
if (dry) {
  for (const [f, t] of Object.entries(lines).slice(0, 8)) console.log(`  ${f.padEnd(14)} ${prefix}${t}`);
  console.log('  …');
  process.exit(0);
}

const key = process.env.OPENROUTER_API_KEY;
if (!key) {
  console.error('Set OPENROUTER_API_KEY in .env (or the environment) first.');
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });

async function speak(text: string): Promise<Buffer> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch('https://openrouter.ai/api/v1/audio/speech', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, voice, input: prefix + text, response_format: 'mp3' }),
    });
    if (res.ok) {
      const type = res.headers.get('content-type') || '';
      if (type.includes('json')) {
        // Some setups return a signed URL instead of the bytes.
        const { url } = (await res.json()) as { url: string };
        return Buffer.from(await (await fetch(url)).arrayBuffer());
      }
      return Buffer.from(await res.arrayBuffer());
    }
    const body = await res.text();
    if ((res.status === 429 || res.status >= 500) && attempt < 5) {
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
      continue;
    }
    throw new Error(`OpenRouter ${res.status}: ${body.slice(0, 300)}`);
  }
}

const todo = Object.entries(lines).filter(([f]) => force || !existsSync(join(outDir, f)));
console.log(`${todo.length} to generate (${Object.keys(lines).length - todo.length} already exist)`);
let done = 0;
const worker = async () => {
  for (;;) {
    const job = todo.shift();
    if (!job) return;
    const [file, text] = job;
    writeFileSync(join(outDir, file), await speak(text));
    console.log(`  [${++done}] ${file}  "${text}"`);
  }
};
await Promise.all([worker(), worker(), worker()]);

writeFileSync(
  join(outDir, 'manifest.json'),
  JSON.stringify({ label, model, voice, files: Object.keys(lines).filter((f) => existsSync(join(outDir, f))) }, null, 2) + '\n',
);

// Rebuild the list of packs the game offers (keeping the existing order, new ones at the end).
// The default voice stays as it was, unless TTS_DEFAULT=1 makes this pack the default
// (or there's no default yet).
const indexFile = join(voicesDir, 'index.json');
const old: { id: string; default?: boolean }[] = existsSync(indexFile) ? JSON.parse(readFileSync(indexFile, 'utf8')) : [];
const makeDefault = ['1', 'true', 'yes'].includes(String(process.env.TTS_DEFAULT).toLowerCase());
const packs = readdirSync(voicesDir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(voicesDir, d.name, 'manifest.json')))
  .map((d) => ({ id: d.name, label: JSON.parse(readFileSync(join(voicesDir, d.name, 'manifest.json'), 'utf8')).label || d.name }))
  .sort((a, b) => {
    const ia = old.findIndex((o) => o.id === a.id), ib = old.findIndex((o) => o.id === b.id);
    return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib) || a.id.localeCompare(b.id);
  });
const oldDefault = old.find((o) => o.default)?.id;
const defaultId = makeDefault ? pack : packs.some((p) => p.id === oldDefault) ? oldDefault : packs[0]?.id;
const index = packs.map((p) => (p.id === defaultId ? { ...p, default: true } : p));
writeFileSync(indexFile, JSON.stringify(index, null, 2) + '\n');
console.log(
  `Done. "${label}" is in public/voices/${pack}/ and listed in Settings` +
    `${defaultId === pack ? ' as the default voice' : ''} (commit it so your deployment has it).`,
);
