import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { createClient } from '@libsql/client';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const DB_URL = process.env.TURSO_DATABASE_URL || `file:${path.join(__dirname, 'data.sqlite')}`;
const DB_AUTH_TOKEN = process.env.TURSO_AUTH_TOKEN || undefined;

const db = createClient({
  url: DB_URL,
  authToken: DB_AUTH_TOKEN,
});

async function initDb() {
  try { await db.execute(`PRAGMA journal_mode = WAL;`); } catch (_) {}
  await db.execute(`
    CREATE TABLE IF NOT EXISTS trees (
      id TEXT PRIMARY KEY,
      owner_name TEXT NOT NULL,
      owner_token TEXT,
      owner_tg_id TEXT,
      tree_color TEXT,
      garland_color TEXT,
      star_color TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);
  await db.execute(`
    CREATE TABLE IF NOT EXISTS ornaments (
      id TEXT PRIMARY KEY,
      tree_id TEXT NOT NULL REFERENCES trees(id),
      author_name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('text','image','drawing')),
      text_content TEXT,
      image_data TEXT,
      x REAL NOT NULL,
      y REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_ornaments_tree ON ornaments(tree_id)`);
  // migrations for old DBs
  for (const col of ['owner_token TEXT', 'owner_tg_id TEXT', 'tree_color TEXT', 'garland_color TEXT', 'star_color TEXT']) {
    try { await db.execute(`ALTER TABLE trees ADD COLUMN ${col}`); } catch (_) {}
  }
  try { await db.execute(`CREATE INDEX IF NOT EXISTS idx_trees_owner_tg ON trees(owner_tg_id)`); } catch (_) {}
}

async function run(sql, args = []) {
  return db.execute({ sql, args });
}
async function get(sql, args = []) {
  const r = await db.execute({ sql, args });
  return r.rows[0] || null;
}
async function all(sql, args = []) {
  const r = await db.execute({ sql, args });
  return r.rows;
}

function uid(len = 10) {
  return crypto.randomBytes(16).toString('base64url').slice(0, len);
}

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readBody(req, limit = 2_500_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('BODY_TOO_LARGE');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  return JSON.parse(raw);
}

function normalizeName(value, max = 32) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ').slice(0, max);
}

function normalizeText(value, max = 200) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max);
}

function normalizeImageData(value) {
  if (typeof value !== 'string') return '';
  const v = value.trim();
  if (!/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/.test(v)) return '';
  if (v.length > 2_000_000) return '';
  return v;
}

function normalizeColor(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const v = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(v)) return v.toLowerCase();
  return fallback;
}

function normalizeTgId(value) {
  if (value === null || value === undefined) return '';
  const s = String(value).trim();
  if (!/^[0-9]{1,20}$/.test(s)) return '';
  return s;
}

function clamp01n(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  if (n < 0 || n > 100) return null;
  return Math.round(n * 100) / 100;
}

function serveStatic(req, res, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.join(__dirname, 'public', pathname);
  const publicRoot = path.join(__dirname, 'public');
  if (!filePath.startsWith(publicRoot)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const types = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.ico': 'image/x-icon',
      '.webmanifest': 'application/manifest+json',
    };
    res.writeHead(200, {
      'Content-Type': types[ext] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=3600',
    });
    res.end(data);
  });
}

function mapOrnament(r) {
  return {
    id: r.id,
    authorName: r.author_name,
    kind: r.kind,
    text: r.text_content || '',
    imageData: r.image_data || '',
    x: r.x,
    y: r.y,
    createdAt: r.created_at,
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  try {
    if (req.method === 'GET' && url.pathname === '/api/health') {
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && url.pathname === '/api/trees') {
      const body = await readBody(req);
      const ownerName = normalizeName(body.ownerName);
      if (!ownerName) return json(res, 400, { error: 'Укажи имя.' });

      const ownerTgId = normalizeTgId(body.ownerTgId);

      // If this TG user already has a tree, return it instead of creating a duplicate
      if (ownerTgId) {
        const existing = await get(
          `SELECT id, owner_name, owner_token, tree_color, garland_color, star_color, created_at FROM trees WHERE owner_tg_id = ? ORDER BY created_at DESC LIMIT 1`,
          [ownerTgId]
        );
        if (existing) {
          return json(res, 200, {
            treeId: existing.id,
            ownerName: existing.owner_name,
            ownerToken: existing.owner_token || '',
            ownerTgId,
            treeColor: existing.tree_color || '#2f8f63',
            garlandColor: existing.garland_color || '#f0c24a',
            starColor: existing.star_color || '#f3d45f',
            existing: true,
          });
        }
      }

      const treeId = uid(10);
      const ownerToken = uid(24);
      const treeColor = normalizeColor(body.treeColor, '#2f8f63');
      const garlandColor = normalizeColor(body.garlandColor, '#f0c24a');
      const starColor = normalizeColor(body.starColor, '#f3d45f');
      await run(
        `INSERT INTO trees (id, owner_name, owner_token, owner_tg_id, tree_color, garland_color, star_color) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [treeId, ownerName, ownerToken, ownerTgId || null, treeColor, garlandColor, starColor]
      );
      return json(res, 201, { treeId, ownerName, ownerToken, ownerTgId, treeColor, garlandColor, starColor });
    }

    if (req.method === 'GET' && url.pathname === '/api/my-tree') {
      const ownerTgId = normalizeTgId(url.searchParams.get('tgUserId'));
      if (!ownerTgId) return json(res, 400, { error: 'tgUserId required' });
      const tree = await get(
        `SELECT id, owner_name, owner_token, tree_color, garland_color, star_color, created_at FROM trees WHERE owner_tg_id = ? ORDER BY created_at DESC LIMIT 1`,
        [ownerTgId]
      );
      if (!tree) return json(res, 404, { error: 'not found' });
      const ornaments = (await all(
        `SELECT id, author_name, kind, text_content, image_data, x, y, created_at FROM ornaments WHERE tree_id = ? ORDER BY created_at ASC`,
        [tree.id]
      )).map(mapOrnament);
      return json(res, 200, {
        treeId: tree.id,
        ownerName: tree.owner_name,
        ownerToken: tree.owner_token || '',
        ownerTgId,
        createdAt: tree.created_at,
        treeColor: tree.tree_color || '#2f8f63',
        garlandColor: tree.garland_color || '#f0c24a',
        starColor: tree.star_color || '#f3d45f',
        ornaments,
      });
    }

    const treeMatch = url.pathname.match(/^\/api\/trees\/([A-Za-z0-9_-]+)$/);
    if (req.method === 'GET' && treeMatch) {
      const treeId = treeMatch[1];
      const tree = await get(`SELECT id, owner_name, owner_token, owner_tg_id, tree_color, garland_color, star_color, created_at FROM trees WHERE id = ?`, [treeId]);
      if (!tree) return json(res, 404, { error: 'Ёлка не найдена.' });
      const ornaments = (await all(
        `SELECT id, author_name, kind, text_content, image_data, x, y, created_at FROM ornaments WHERE tree_id = ? ORDER BY created_at ASC`,
        [treeId]
      )).map(mapOrnament);
      const reqTgId = normalizeTgId(url.searchParams.get('tgUserId'));
      const isOwner = !!(reqTgId && tree.owner_tg_id && reqTgId === String(tree.owner_tg_id));
      const payload = {
        treeId: tree.id,
        ownerName: tree.owner_name,
        createdAt: tree.created_at,
        treeColor: tree.tree_color || '#2f8f63',
        garlandColor: tree.garland_color || '#f0c24a',
        starColor: tree.star_color || '#f3d45f',
        ornaments,
        isOwner,
      };
      if (isOwner && tree.owner_token) payload.ownerToken = tree.owner_token;
      return json(res, 200, payload);
    }

    if (req.method === 'DELETE' && treeMatch) {
      const treeId = treeMatch[1];
      const tree = await get(`SELECT id, owner_name, owner_token FROM trees WHERE id = ?`, [treeId]);
      if (!tree) return json(res, 404, { error: 'Ёлка не найдена.' });
      const body = await readBody(req);
      const token = typeof body.ownerToken === 'string' ? body.ownerToken : '';
      if (!tree.owner_token || token !== tree.owner_token) {
        return json(res, 403, { error: 'Можно удалить только свою ёлку.' });
      }
      await db.batch([
        { sql: `DELETE FROM ornaments WHERE tree_id = ?`, args: [treeId] },
        { sql: `DELETE FROM trees WHERE id = ?`, args: [treeId] },
      ], 'write');
      return json(res, 200, { ok: true });
    }

    const settingsMatch = url.pathname.match(/^\/api\/trees\/([A-Za-z0-9_-]+)\/settings$/);
    if (req.method === 'PATCH' && settingsMatch) {
      const treeId = settingsMatch[1];
      const tree = await get(`SELECT id, owner_token, tree_color, garland_color, star_color FROM trees WHERE id = ?`, [treeId]);
      if (!tree) return json(res, 404, { error: 'Ёлка не найдена.' });
      const body = await readBody(req);
      const token = typeof body.ownerToken === 'string' ? body.ownerToken : '';
      if (!tree.owner_token || token !== tree.owner_token) {
        return json(res, 403, { error: 'Можно менять только свою ёлку.' });
      }
      const treeColor = normalizeColor(body.treeColor, tree.tree_color || '#2f8f63');
      const garlandColor = normalizeColor(body.garlandColor, tree.garland_color || '#f0c24a');
      const starColor = normalizeColor(body.starColor, tree.star_color || '#f3d45f');
      await run(`UPDATE trees SET tree_color = ?, garland_color = ?, star_color = ? WHERE id = ?`, [treeColor, garlandColor, starColor, treeId]);
      return json(res, 200, { ok: true, treeColor, garlandColor, starColor });
    }

    const ornMatch = url.pathname.match(/^\/api\/trees\/([A-Za-z0-9_-]+)\/ornaments$/);
    const ornItemMatch = url.pathname.match(/^\/api\/trees\/([A-Za-z0-9_-]+)\/ornaments\/([A-Za-z0-9_-]+)$/);

    if (req.method === 'PATCH' && ornItemMatch) {
      const treeId = ornItemMatch[1];
      const ornId = ornItemMatch[2];
      const tree = await get(`SELECT id, owner_token FROM trees WHERE id = ?`, [treeId]);
      if (!tree) return json(res, 404, { error: 'Ёлка не найдена.' });
      const body = await readBody(req);
      const token = typeof body.ownerToken === 'string' ? body.ownerToken : '';
      if (!tree.owner_token || token !== tree.owner_token) {
        return json(res, 403, { error: 'Можно менять только свою ёлку.' });
      }
      const orn = await get(`SELECT id FROM ornaments WHERE id = ? AND tree_id = ?`, [ornId, treeId]);
      if (!orn) return json(res, 404, { error: 'Игрушка не найдена.' });
      const x = clamp01n(body.x);
      const y = clamp01n(body.y);
      if (x === null || y === null) return json(res, 400, { error: 'Некорректные координаты.' });
      await run(`UPDATE ornaments SET x = ?, y = ? WHERE id = ? AND tree_id = ?`, [x, y, ornId, treeId]);
      return json(res, 200, { ok: true, id: ornId, x, y });
    }

    if (req.method === 'DELETE' && ornItemMatch) {
      const treeId = ornItemMatch[1];
      const ornId = ornItemMatch[2];
      const tree = await get(`SELECT id, owner_token FROM trees WHERE id = ?`, [treeId]);
      if (!tree) return json(res, 404, { error: 'Ёлка не найдена.' });
      const body = await readBody(req);
      const token = typeof body.ownerToken === 'string' ? body.ownerToken : '';
      if (!tree.owner_token || token !== tree.owner_token) {
        return json(res, 403, { error: 'Можно менять только свою ёлку.' });
      }
      await run(`DELETE FROM ornaments WHERE id = ? AND tree_id = ?`, [ornId, treeId]);
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && ornMatch) {
      const treeId = ornMatch[1];
      const tree = await get(`SELECT id FROM trees WHERE id = ?`, [treeId]);
      if (!tree) return json(res, 404, { error: 'Ёлка не найдена.' });

      const countRow = await get(`SELECT COUNT(*) as n FROM ornaments WHERE tree_id = ?`, [treeId]);
      const count = Number(countRow?.n || 0);
      if (count >= 200) return json(res, 400, { error: 'На этой ёлке уже нет места.' });

      const body = await readBody(req);
      const authorName = normalizeName(body.authorName);
      const kind = body.kind;
      const x = clamp01n(body.x);
      const y = clamp01n(body.y);

      if (!authorName) return json(res, 400, { error: 'Укажи, от кого украшение.' });
      if (!['text', 'image', 'drawing'].includes(kind)) return json(res, 400, { error: 'Некорректный тип украшения.' });
      if (x === null || y === null) return json(res, 400, { error: 'Выбери место на ёлке.' });

      let textContent = null;
      let imageData = null;

      if (kind === 'text') {
        textContent = normalizeText(body.text, 200);
        if (!textContent) return json(res, 400, { error: 'Напиши текст для украшения.' });
        const maybeImg = normalizeImageData(body.imageData);
        if (maybeImg) imageData = maybeImg;
      } else {
        imageData = normalizeImageData(body.imageData);
        if (!imageData) return json(res, 400, { error: 'Добавь картинку или рисунок.' });
        textContent = normalizeText(body.text, 200) || null;
      }

      const id = uid(12);
      await run(
        `INSERT INTO ornaments (id, tree_id, author_name, kind, text_content, image_data, x, y) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, treeId, authorName, kind, textContent, imageData, x, y]
      );
      return json(res, 201, {
        ornament: { id, authorName, kind, text: textContent || '', imageData: imageData || '', x, y },
      });
    }

    if (url.pathname.startsWith('/api/')) {
      return json(res, 404, { error: 'Not found' });
    }

    return serveStatic(req, res, url);
  } catch (err) {
    if (err && err.message === 'BODY_TOO_LARGE') {
      return json(res, 413, { error: 'Файл слишком большой.' });
    }
    if (err instanceof SyntaxError) {
      return json(res, 400, { error: 'Некорректный запрос.' });
    }
    console.error(err);
    return json(res, 500, { error: 'Внутренняя ошибка сервера.' });
  }
});

initDb().then(() => {
  server.listen(PORT, () => {
    console.log(`tg-newyear-tree running on http://localhost:${PORT}`);
  });
}).catch((err) => {
  console.error('Failed to init DB', err);
  process.exit(1);
});
