// Downloads the wake word recognizer for the voice modes into wake/ (not kept in the repository):
// the Vosk WASM worker and the small Japanese model, both Apache-2.0, pinned by checksum.
//   npm run wake:fetch      (needs `tar`, and `unzip` where tar cannot read zip files)
// The Docker image runs this while building. Without these files the wake word mode is unavailable.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const target = fileURLToPath(new URL('../wake/', import.meta.url));
const sources = {
  worker: ['https://registry.npmjs.org/vosk-browser/-/vosk-browser-0.0.8.tgz', 'fd16fc7e64c935d7a79cf07c8f67d84232b6485376a59144af8a234979a9a4b4'],
  model: ['https://alphacephei.com/vosk/models/vosk-model-small-ja-0.22.zip', 'efa092d280153a77615e9e0c7d7283e93e600de3d19d3bec686c57ef19d52eac'],
};

async function download([url, sha256], file) {
  const response = await fetch(url);
  if (!response.ok) throw Error(`${url}: ${response.status}`);
  const body = Buffer.from(await response.arrayBuffer());
  const digest = createHash('sha256').update(body).digest('hex');
  if (digest !== sha256) throw Error(`${url}: checksum ${digest} does not match ${sha256}`);
  await writeFile(file, body);
}

const work = await mkdtemp(join(tmpdir(), 'tatsuta-wake-'));
try {
  await mkdir(target, { recursive: true });
  await download(sources.worker, join(work, 'vosk-browser.tgz'));
  await download(sources.model, join(work, 'model.zip'));
  execFileSync('tar', ['xzf', 'vosk-browser.tgz'], { cwd: work });
  // The library ships its worker as base64 and would start it from a blob: URL; serve it as a file instead.
  const library = await readFile(join(work, 'package/dist/vosk.js'), 'utf8');
  const encoded = /var WorkerFactory = createBase64WorkerFactory\('([^']*)'/.exec(library)?.[1];
  if (!encoded) throw Error('The worker was not found in vosk-browser');
  await writeFile(join(target, 'vosk-worker-0.0.8.js'), Buffer.from(encoded, 'base64'));
  try { execFileSync('unzip', ['-q', 'model.zip'], { cwd: work }); }
  catch { execFileSync('tar', ['xf', 'model.zip'], { cwd: work }); }
  // Relative names only: some tar builds read "D:" in a Windows path as a remote host.
  execFileSync('tar', ['czf', 'model.tar.gz', 'vosk-model-small-ja-0.22'], { cwd: work });
  await copyFile(join(work, 'model.tar.gz'), join(target, 'vosk-model-small-ja-0.22.tar.gz'));
  const apache = await (await fetch('https://www.apache.org/licenses/LICENSE-2.0.txt')).text();
  await writeFile(join(target, 'NOTICE.txt'), ['vosk-browser 0.0.8 (Apache-2.0) https://github.com/ccoreilly/vosk-browser',
    'Vosk / Kaldi (Apache-2.0) https://github.com/alphacep/vosk-api',
    'vosk-model-small-ja-0.22 (Apache-2.0) https://alphacephei.com/vosk/models', '', apache].join('\n'));
  console.log('Wrote', target);
} finally { await rm(work, { recursive: true, force: true }); }
