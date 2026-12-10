import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data.sqlite');

const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS trees (
    id TEXT PRIMARY KEY,
    owner_name TEXT NOT NULL,
    owner_token TEXT,
    tree_color TEXT,
    garland_color TEXT,
    star_color TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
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
  );
  CREATE INDEX IF NOT EXISTS idx_ornaments_tree ON ornaments(tree_id);
`);
try { db.exec("ALTER TABLE trees ADD COLUMN owner_token TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE trees ADD COLUMN tree_color TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE trees ADD COLUMN garland_color TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE trees ADD COLUMN star_color TEXT"); } catch (_) {}


const createTreeStmt = db.prepare('INSERT INTO trees (id, owner_name, owner_token, tree_color, garland_color, star_color) VALUES (?, ?, ?, ?, ?, ?)');
const getTreeStmt = db.prepare('SELECT id, owner_name, owner_token, tree_color, garland_color, star_color, created_at FROM trees WHERE id = ?');
const deleteOrnamentsByTreeStmt = db.prepare('DELETE FROM ornaments WHERE tree_id = ?');
const deleteTreeStmt = db.prepare('DELETE FROM trees WHERE id = ?');
const updateTreeSettingsStmt = db.prepare('UPDATE trees SET tree_color = ?, garland_color = ?, star_color = ? WHERE id = ?');
const createOrnamentStmt = db.prepare(`
  INSERT INTO ornaments (id, tree_id, author_name, kind, text_content, image_data, x, y)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);
const getOrnamentsStmt = db.prepare(`
  SELECT id, author_name, kind, text_content, image_data, x, y, created_at
  FROM ornaments WHERE tree_id = ? ORDER BY created_at ASC
`);
const countOrnamentsStmt = db.prepare('SELECT COUNT(*) as n FROM ornaments WHERE tree_id = ?');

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
  // allow png/jpeg/webp data URLs only
  if (!/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/.test(v)) return '';
  // rough size guard (~2MB base64 chars ~ 1.5MB binary)
  if (v.length > 2_000_000) return '';
  return v;
}

function normalizeColor(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const v = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(v)) return v.toLowerCase();
  return fallback;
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

      const treeId = uid(10);
      const ownerToken = uid(24);
      const treeColor = normalizeColor(body.treeColor, '#2f8f63');
      const garlandColor = normalizeColor(body.garlandColor, '#f0c24a');
      const starColor = normalizeColor(body.starColor, '#f3d45f');
      createTreeStmt.run(treeId, ownerName, ownerToken, treeColor, garlandColor, starColor);
      return json(res, 201, { treeId, ownerName, ownerToken, treeColor, garlandColor, starColor });
    }

    const treeMatch = url.pathname.match(/^\/api\/trees\/([A-Za-z0-9_-]+)$/);
    if (req.method === 'GET' && treeMatch) {
      const treeId = treeMatch[1];
      const tree = getTreeStmt.get(treeId);
      if (!tree) return json(res, 404, { error: 'Ёлка не найдена.' });
      const ornaments = getOrnamentsStmt.all(treeId).map(mapOrnament);
      return json(res, 200, {
        treeId: tree.id,
        ownerName: tree.owner_name,
        createdAt: tree.created_at,
        treeColor: tree.tree_color || '#2f8f63',
        garlandColor: tree.garland_color || '#f0c24a',
        starColor: tree.star_color || '#f3d45f',
        ornaments,
      });
    }

    const settingsMatch = url.pathname.match(/^\/api\/trees\/([A-Za-z0-9_-]+)\/settings$/);
    if (req.method === 'PATCH' && settingsMatch) {
      const treeId = settingsMatch[1];
      const tree = getTreeStmt.get(treeId);
      if (!tree) return json(res, 404, { error: 'Ёлка не найдена.' });
      const body = await readBody(req);
      const token = typeof body.ownerToken === 'string' ? body.ownerToken : '';
      if (!tree.owner_token || token !== tree.owner_token) {
        return json(res, 403, { error: 'Можно менять только свою ёлку.' });
      }
      const treeColor = normalizeColor(body.treeColor, tree.tree_color || '#2f8f63');
      const garlandColor = normalizeColor(body.garlandColor, tree.garland_color || '#f0c24a');
      const starColor = normalizeColor(body.starColor, tree.star_color || '#f3d45f');
      updateTreeSettingsStmt.run(treeColor, garlandColor, starColor, treeId);
      return json(res, 200, { ok: true, treeColor, garlandColor, starColor });
    }

    if (req.method === 'DELETE' && treeMatch) {
      const treeId = treeMatch[1];
      const tree = getTreeStmt.get(treeId);
      if (!tree) return json(res, 404, { error: 'Ёлка не найдена.' });
      const body = await readBody(req);
      const token = typeof body.ownerToken === 'string' ? body.ownerToken : '';
      if (!tree.owner_token || token !== tree.owner_token) {
        return json(res, 403, { error: 'Можно удалить только свою ёлку.' });
      }
      db.exec('BEGIN');
      try {
        deleteOrnamentsByTreeStmt.run(treeId);
        deleteTreeStmt.run(treeId);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      return json(res, 200, { ok: true });
    }

    const ornMatch = url.pathname.match(/^\/api\/trees\/([A-Za-z0-9_-]+)\/ornaments$/);
    if (req.method === 'POST' && ornMatch) {
      const treeId = ornMatch[1];
      const tree = getTreeStmt.get(treeId);
      if (!tree) return json(res, 404, { error: 'Ёлка не найдена.' });

      const count = countOrnamentsStmt.get(treeId).n;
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
        // optional rendered preview
        const maybeImg = normalizeImageData(body.imageData);
        if (maybeImg) imageData = maybeImg;
      } else {
        imageData = normalizeImageData(body.imageData);
        if (!imageData) return json(res, 400, { error: 'Добавь картинку или рисунок.' });
        textContent = normalizeText(body.text, 200) || null;
      }

      const id = uid(12);
      createOrnamentStmt.run(id, treeId, authorName, kind, textContent, imageData, x, y);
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

server.listen(PORT, () => {
  console.log(`tg-friend-test running on http://localhost:${PORT}`);
});
