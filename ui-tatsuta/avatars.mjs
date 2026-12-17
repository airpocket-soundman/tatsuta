// Avatars the user adds. One directory per avatar: <dir>/<id>/{avatar.json, idle.mp4, ..., poster.jpg}.
// Only the file names below are ever read or written. See ../docs/notes/AVATAR.md.
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SCENES = ['idle', 'thinking', 'pc', 'making', 'celebrate', 'error'];
const VIDEO = { mp4: 'video/mp4', webm: 'video/webm' };
const IMAGE = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const LIMITS = { video: 20 * 1024 * 1024, image: 2 * 1024 * 1024, avatars: 30 };
const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const typesFor = slot => slot === 'poster' ? IMAGE : VIDEO;

// The extension comes from the content, never from what the client claims.
export function sniff(data) {
  const text = (from, to) => data.subarray(from, to).toString('latin1');
  if (text(4, 8) === 'ftyp') return 'mp4';
  if (text(0, 4) === '\x1a\x45\xdf\xa3') return 'webm';
  if (text(0, 3) === '\xff\xd8\xff') return 'jpg';
  if (text(0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'webp';
  return null;
}

class Refused extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// An oversized body is drained, so the browser receives the reason instead of a reset.
async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk);
  }
  if (size > limit) throw new Refused(413, `ファイルが大きすぎます（上限 ${Math.round(limit / 1024 / 1024) || '1未満'}MB）`);
  return Buffer.concat(chunks);
}

async function readJson(req) {
  try { return JSON.parse((await readBody(req, 4096)).toString() || '{}') ?? {}; }
  catch (error) {
    if (error instanceof Refused) throw error;
    throw new Refused(400, 'JSONを読み取れません');
  }
}

const cleanName = value => typeof value === 'string' ? value.trim().slice(0, 30).trim() : '';

export function createAvatars({ dir, authorize, send, sendFile }) {
  const folder = id => join(dir, id);

  async function meta(id) {
    try { return JSON.parse(await readFile(join(folder(id), 'avatar.json'), 'utf8')) ?? {}; }
    catch { return {}; }   // optional: hand-placed directories work without it
  }

  async function find(id, slot) {
    for (const extension of Object.keys(typesFor(slot))) {
      try {
        const path = join(folder(id), `${slot}.${extension}`);
        const info = await stat(path);
        if (info.isFile()) return { path, extension, version: Math.round(info.mtimeMs) };
      } catch { /* not this one */ }
    }
    return null;
  }

  async function describe(id) {
    const { name, bust } = await meta(id);
    const url = async slot => {
      const file = await find(id, slot);
      return file && `/media/avatars/${id}/${slot}.${file.extension}?v=${file.version}`;
    };
    const scenes = {};
    for (const scene of SCENES) {
      const found = await url(scene);
      if (found) scenes[scene] = found;
    }
    return { id, name: cleanName(name) || id, bust: bust === true, scenes, poster: await url('poster') };
  }

  async function ids() {
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      return entries.filter(e => e.isDirectory() && ID.test(e.name) && e.name !== 'default').map(e => e.name).sort();
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  // Temporary file and rename, so a half-written file is never served.
  async function replace(path, data) {
    const temporary = `${path}.${randomBytes(4).toString('hex')}.tmp`;
    try { await writeFile(temporary, data); await rename(temporary, path); }
    finally { await rm(temporary, { force: true }); }
  }
  const saveMeta = (id, value) => replace(join(folder(id), 'avatar.json'), JSON.stringify(value));
  const removeSlot = (id, slot) => Promise.all(Object.keys(typesFor(slot)).map(extension => rm(join(folder(id), `${slot}.${extension}`), { force: true })));

  async function api(req, res, parts) {
    const [id, files, slot] = parts;
    const method = req.method;
    if (!id) {
      if (method === 'GET') return send(res, 200, { avatars: await Promise.all((await ids()).map(describe)) });
      if (method === 'POST') {
        const name = cleanName((await readJson(req)).name);
        if (!name) throw new Refused(400, 'アバター名を入力してください');
        if ((await ids()).length >= LIMITS.avatars) throw new Refused(409, `アバターは${LIMITS.avatars}件まで追加できます`);
        const created = randomBytes(6).toString('hex');
        await mkdir(folder(created), { recursive: true });
        await saveMeta(created, { name, bust: false });
        return send(res, 201, await describe(created));
      }
    } else {
      if (!(await ids()).includes(id)) throw new Refused(404, 'アバターが見つかりません');
      if (parts.length === 1 && method === 'PATCH') {
        const body = await readJson(req), next = await meta(id);
        if (body.name !== undefined) {
          if (!cleanName(body.name)) throw new Refused(400, 'アバター名を入力してください');
          next.name = cleanName(body.name);
        }
        if (body.bust !== undefined) next.bust = body.bust === true;
        await saveMeta(id, next);
        return send(res, 200, await describe(id));
      }
      if (parts.length === 1 && method === 'DELETE') {
        await rm(folder(id), { recursive: true, force: true });
        return send(res, 200, { removed: true });
      }
      if (parts.length === 3 && files === 'files' && (slot === 'poster' || SCENES.includes(slot))) {
        if (method === 'PUT') {
          const data = await readBody(req, slot === 'poster' ? LIMITS.image : LIMITS.video);
          const extension = sniff(data);
          if (!extension || !Object.hasOwn(typesFor(slot), extension)) {
            throw new Refused(415, slot === 'poster' ? '静止画はJPEG・PNG・WebPにしてください' : '動画はMP4かWebMにしてください');
          }
          await replace(join(folder(id), `${slot}.${extension}`), data);
          for (const other of Object.keys(typesFor(slot))) if (other !== extension) await rm(join(folder(id), `${slot}.${other}`), { force: true });
          return send(res, 200, await describe(id));
        }
        if (method === 'DELETE') {
          await removeSlot(id, slot);
          return send(res, 200, await describe(id));
        }
      }
    }
    throw new Refused(404, 'Not found');
  }

  async function media(req, res, parts) {
    const [id, name, extra] = parts;
    const [slot, extension] = String(name).split('.');
    const known = slot === 'poster' || SCENES.includes(slot);
    const file = !extra && ID.test(id ?? '') && known && await find(id, slot);
    if (!file || name !== `${slot}.${extension}` || file.extension !== extension) throw new Refused(404, 'Not found');
    return sendFile(req, res, [pathToFileURL(file.path).href, typesFor(slot)[extension]]);
  }

  /** Returns false when the path is not about avatars. */
  return async function handle(req, res, pathname) {
    const match = /^\/(api\/avatars|media\/avatars)(?:\/(.*))?$/.exec(pathname);
    if (!match) return false;
    try {
      const status = await authorize(req);
      if (status !== 200) throw new Refused(status, status === 401 ? 'ログインが必要です。画面を再読み込みしてください' : 'Tatsuta本体に接続できません');
      const parts = match[2] ? match[2].split('/') : [];
      if (match[1] === 'api/avatars') await api(req, res, parts);
      else if (req.method === 'GET' || req.method === 'HEAD') await media(req, res, parts);
      else throw new Refused(404, 'Not found');
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      req.resume();
      send(res, error.status, { error: error.message });
    }
    return true;
  };
}
