const tg = window.Telegram?.WebApp;
if (tg) {
  tg.ready();
  tg.expand();
  document.body.classList.add('tg');
}

const $ = (id) => document.getElementById(id);

const screens = {
  loading: $('screen-loading'),
  create: $('screen-create'),
  tree: $('screen-tree'),
  add: $('screen-add'),
  error: $('screen-error'),
};

function showScreen(name) {
  for (const [key, el] of Object.entries(screens)) {
    el.classList.toggle('hidden', key !== name);
  }
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function getTreeIdFromUrl() {
  const fromTg = tg?.initDataUnsafe?.start_param;
  if (fromTg) return String(fromTg).trim();
  const url = new URL(window.location.href);
  return (url.searchParams.get('tree') || url.searchParams.get('test') || '').trim();
}

function getTgUserName() {
  const u = tg?.initDataUnsafe?.user;
  if (!u) return '';
  return [u.first_name, u.last_name].filter(Boolean).join(' ').trim().slice(0, 32);
}

function getTgUserId() {
  const id = tg?.initDataUnsafe?.user?.id;
  if (!id) return '';
  return String(id);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data && data.error) || `Ошибка ${res.status}`);
  return data;
}

const state = {
  treeId: null,
  tree: null,
  // add form
  kind: 'mixed',
  editorMode: 'move', // 'move' | 'draw'
  authorName: '',
  text: '',
  imageData: '',
  imageSrc: null,
  imageNaturalW: 0,
  imageNaturalH: 0,
  imgX: 0,
  imgY: 0,
  imgScale: 1,
  textX: 0,
  textY: 0,
  textColor: '#7a2e2e',
  drawingDirty: false,
  placeX: null,
  placeY: null,
  placing: false,
  arranging: false,
  selectedOrnament: null,
  pendingAuthorName: '',
  pendingKind: 'text',
  pendingText: '',
  pendingImageData: '',
};

function buildTreeLink(treeId) {
  const url = new URL(window.location.origin + window.location.pathname);
  url.searchParams.set('tree', treeId);
  return url.toString();
}

function showFatal(message) {
  $('fatalError').textContent = message;
  showScreen('error');
}

function setCopied(msg = 'Ссылка скопирована') {
  const el = $('copiedMsg');
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2000);
}

/* ---------- Tree rendering ---------- */
function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return { r: 47, g: 143, b: 99 };
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
function rgbToHex({r,g,b}) {
  const c = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2,'0');
  return `#${c(r)}${c(g)}${c(b)}`;
}
function mix(hex, amt) { // amt -1..1
  const {r,g,b} = hexToRgb(hex);
  const t = amt < 0 ? 0 : 255;
  const p = Math.abs(amt);
  return rgbToHex({ r: r + (t-r)*p, g: g + (t-g)*p, b: b + (t-b)*p });
}

function applyTreeSettings(treeColor, garlandColor, starColor) {
  const tc = treeColor || '#2f8f63';
  const gc = garlandColor || '#f0c24a'; // used for lights now
  const sc = starColor || '#f3d45f';
  const set = (id, attr, val) => { const el = $(id); if (el) el.setAttribute(attr, val); };
  set('treeG1a', 'stop-color', mix(tc, 0.15));
  set('treeG1b', 'stop-color', mix(tc, -0.25));
  set('treeG2a', 'stop-color', mix(tc, 0.30));
  set('treeG2b', 'stop-color', mix(tc, -0.10));

  // garland strings stay golden; lights change color
  document.querySelectorAll('.tree-garland').forEach((p) => p.setAttribute('stroke', '#e8c96a'));
  document.querySelectorAll('.tree-lights-a circle').forEach((c) => c.setAttribute('fill', gc));
  document.querySelectorAll('.tree-lights-b circle').forEach((c) => c.setAttribute('fill', mix(gc, 0.45)));

  set('starG1', 'stop-color', mix(sc, 0.45));
  set('starG2', 'stop-color', sc);
  const star = $('treeStar');
  if (star) { star.setAttribute('stroke', mix(sc, -0.1)); }

  if ($('treeColorInput')) $('treeColorInput').value = tc;
  if ($('garlandColorInput')) $('garlandColorInput').value = gc;
  if ($('starColorInput')) $('starColorInput').value = sc;
}

function renderTree() {
  const tree = state.tree;
  if (!tree) return;
  $('treeTitle').textContent = `Ёлка ${tree.ownerName}`;
  $('shareLink').value = buildTreeLink(tree.treeId);

  applyTreeSettings(tree.treeColor, tree.garlandColor, tree.starColor);

  const layer = $('ornamentsLayer');
  layer.innerHTML = '';
  for (const o of tree.ornaments) {
    layer.appendChild(renderOrnamentEl(o));
  }

  const n = tree.ornaments.length;
  $('ornCount').textContent = n ? `Украшений на ёлке: ${n}` : 'Пока пусто — повесь первое украшение';

  updatePlacementPreview();
}

function renderOrnamentEl(o) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `ornament kind-${o.kind}`;
  btn.style.left = o.x + '%';
  btn.style.top = o.y + '%';
  btn.title = `От: ${o.authorName}`;
  btn.setAttribute('aria-label', `Украшение от ${o.authorName}`);

  if (o.imageData) {
    const img = document.createElement('img');
    img.src = o.imageData;
    img.alt = `Украшение от ${o.authorName}`;
    img.loading = 'lazy';
    img.draggable = false;
    btn.appendChild(img);
  } else {
    const span = document.createElement('span');
    span.className = 'ornament-text';
    const t = (o.text || '').trim();
    span.textContent = t.length > 10 ? t.slice(0, 9) + '…' : (t || '✦');
    btn.appendChild(span);
  }

  let moved = false;
  let dragging = false;
  let pointerId = null;

  btn.addEventListener('click', (e) => {
    if (state.placing) return;
    if (moved) { moved = false; return; }
    e.stopPropagation();
    openOrnamentModal(o);
  });

  btn.addEventListener('pointerdown', (e) => {
    if (!state.arranging) return;
    dragging = true;
    moved = false;
    pointerId = e.pointerId;
    btn.classList.add('dragging');
    btn.setPointerCapture?.(e.pointerId);
    e.preventDefault();
    e.stopPropagation();
  });
  btn.addEventListener('pointermove', (e) => {
    if (!dragging || !state.arranging) return;
    if (pointerId !== null && e.pointerId !== pointerId) return;
    const wrap = $('treeWrap');
    const rect = wrap.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    const cx = Math.max(2, Math.min(98, x));
    const cy = Math.max(2, Math.min(98, y));
    btn.style.left = cx + '%';
    btn.style.top = cy + '%';
    o.x = Math.round(cx * 100) / 100;
    o.y = Math.round(cy * 100) / 100;
    moved = true;
    e.preventDefault();
  });
  const endDrag = async (e) => {
    if (!dragging) return;
    dragging = false;
    pointerId = null;
    btn.classList.remove('dragging');
    if (moved) {
      try {
        const token = getOwnerToken(state.treeId);
        await api(`/api/trees/${encodeURIComponent(state.treeId)}/ornaments/${encodeURIComponent(o.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ ownerToken: token, x: o.x, y: o.y }),
        });
      } catch (err) {
        console.error(err);
      }
    }
  };
  btn.addEventListener('pointerup', endDrag);
  btn.addEventListener('pointercancel', endDrag);

  return btn;
}

function updatePlacementPreview() {
  const p = $('placementPreview');
  if (state.placeX == null || state.placeY == null) {
    p.classList.add('hidden');
    return;
  }
  p.classList.remove('hidden');
  p.style.left = state.placeX + '%';
  p.style.top = state.placeY + '%';
}

/* ---------- Modal ---------- */
function openOrnamentModal(o) {
  state.selectedOrnament = o;
  const body = $('modalBody');
  body.innerHTML = '';
  if (o.imageData) {
    const img = document.createElement('img');
    img.src = o.imageData;
    img.alt = `Украшение от ${o.authorName}`;
    body.appendChild(img);
  } else {
    const div = document.createElement('div');
    div.className = 'modal-text';
    div.textContent = o.text || '';
    body.appendChild(div);
  }
  $('modalAuthor').innerHTML = `Повесил(а): <strong>${escapeHtml(o.authorName)}</strong>`;
  const isOwner = !!getOwnerToken(state.treeId);
  $('modalActions').classList.toggle('hidden', !isOwner);
  $('ornModal').classList.remove('hidden');
}

function closeModal() {
  $('ornModal').classList.add('hidden');
  state.selectedOrnament = null;
}

/* ---------- Create ---------- */
function ownerTokenKey(treeId) { return `tree_owner_${treeId}`; }
function getOwnerToken(treeId) { try { return localStorage.getItem(ownerTokenKey(treeId)) || ''; } catch { return ''; } }
function setOwnerToken(treeId, token) { try { localStorage.setItem(ownerTokenKey(treeId), token); } catch {} }
function clearOwnerToken(treeId) { try { localStorage.removeItem(ownerTokenKey(treeId)); } catch {} }

async function initCreate() {
  const input = $('ownerName');
  const prefill = getTgUserName();
  if (prefill && !input.value) input.value = prefill;
  showScreen('create');

  $('btnCreateTree').onclick = async () => {
    const name = input.value.trim();
    const err = $('createError');
    err.textContent = '';
    if (!name) { err.textContent = 'Напиши, как тебя зовут.'; input.focus(); return; }
    const btn = $('btnCreateTree');
    btn.disabled = true;
    try {
      const payload = { ownerName: name };
      const tgUserId = getTgUserId();
      if (tgUserId) payload.ownerTgId = tgUserId;
      const data = await api('/api/trees', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (data.ownerToken) setOwnerToken(data.treeId, data.ownerToken);
      window.location.href = buildTreeLink(data.treeId);
    } catch (e) {
      err.textContent = e.message || 'Не удалось создать ёлку.';
      btn.disabled = false;
    }
  };

  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btnCreateTree').click(); });
}

/* ---------- Load tree ---------- */
async function loadTree(treeId) {
  state.treeId = treeId;
  const tgUserId = getTgUserId();
  const qs = tgUserId ? `?tgUserId=${encodeURIComponent(tgUserId)}` : '';
  const data = await api(`/api/trees/${encodeURIComponent(treeId)}${qs}`);
  if (data.ownerToken) setOwnerToken(treeId, data.ownerToken);
  state.tree = data;
  renderTree();
  const isOwner = !!getOwnerToken(treeId) || !!data.isOwner;
  $('btnDeleteTree').classList.toggle('hidden', !isOwner);
  $('treeSettings').classList.toggle('hidden', !isOwner);

  $('btnCreateOwn').classList.toggle('hidden', isOwner);
  setArrangeMode(false);
  showScreen('tree');
}

/* ---------- Share ---------- */
function setupTreeSettings() {
  let t = null;
  const save = async () => {
    const treeId = state.treeId;
    const token = getOwnerToken(treeId);
    if (!treeId || !token) return;
    const treeColor = $('treeColorInput').value;
    const garlandColor = $('garlandColorInput').value;
    const starColor = $('starColorInput').value;
    try {
      await api(`/api/trees/${encodeURIComponent(treeId)}/settings`, {
        method: 'PATCH',
        body: JSON.stringify({ ownerToken: token, treeColor, garlandColor, starColor }),
      });
      if (state.tree) {
        state.tree.treeColor = treeColor;
        state.tree.garlandColor = garlandColor;
        state.tree.starColor = starColor;
      }
    } catch (e) {
      console.error(e);
    }
  };
  const onChange = () => {
    applyTreeSettings($('treeColorInput').value, $('garlandColorInput').value, $('starColorInput').value);
    clearTimeout(t);
    t = setTimeout(save, 250);
  };
  ['treeColorInput','garlandColorInput','starColorInput'].forEach((id) => {
    $(id).addEventListener('input', onChange);
    $(id).addEventListener('change', onChange);
  });
}

function setupShare() {
  $('btnCopy').onclick = async () => {
    const link = $('shareLink').value;
    try {
      await navigator.clipboard.writeText(link);
      setCopied();
    } catch {
      $('shareLink').focus();
      $('shareLink').select();
      try { document.execCommand('copy'); setCopied(); }
      catch { setCopied('Не удалось скопировать'); }
    }
  };

  $('btnShareTg').onclick = () => {
    const link = $('shareLink').value;
    const name = state.tree?.ownerName || 'мою';
    const text = `Укрась мою новогоднюю ёлку! 🎄`;
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`;
    if (tg?.openTelegramLink) tg.openTelegramLink(shareUrl);
    else if (tg?.openLink) tg.openLink(shareUrl);
    else window.open(shareUrl, '_blank', 'noopener');
  };

  $('btnDeleteTree').onclick = async () => {
    const treeId = state.treeId;
    const token = getOwnerToken(treeId);
    if (!treeId || !token) return;
    if (!confirm('Удалить эту ёлку и все игрушки?')) return;
    const btn = $('btnDeleteTree');
    btn.disabled = true;
    try {
      await api(`/api/trees/${encodeURIComponent(treeId)}`, {
        method: 'DELETE',
        body: JSON.stringify({ ownerToken: token }),
      });
      clearOwnerToken(treeId);
      window.location.href = window.location.origin + window.location.pathname;
    } catch (e) {
      alert(e.message || 'Не удалось удалить ёлку.');
      btn.disabled = false;
    }
  };
}

/* ---------- Add ornament ---------- */
function resetAddForm() {
  state.kind = 'text';
  state.text = '';
  state.imageData = '';
  state.imageSrc = null;
  state.imageNaturalW = 0;
  state.imageNaturalH = 0;
  state.imgX = 0;
  state.imgY = 0;
  state.imgScale = 1;
  state.textX = 0;
  state.textY = 0;
  state.textColor = '#7a2e2e';
  state.drawingDirty = false;
  state.placeX = null;
  state.placeY = null;
  state.placing = false;
  $('ornText').value = '';
  $('imageInput').value = '';
  $('imageZoom').value = '100';
  $('imagePreview').src = '';
  $('imagePreview').classList.add('hidden');
  $('imagePlaceholder').classList.remove('hidden');
  $('imagePlaceholder').textContent = '';
  $('textPreview').textContent = '';
  $('textPreview').style.display = 'none';
  $('textPreview').style.transform = 'translate(0px, 0px)';
  $('textPreview').style.color = '#7a2e2e';
  if ($('textColorInput')) $('textColorInput').value = '#7a2e2e';
  $('addError').textContent = '';
  state.editorMode = 'move';
  $('modeMove')?.classList.add('active');
  $('modeMoveText')?.classList.remove('active');
  $('modeDraw')?.classList.remove('active');
  $('ballPreview')?.classList.remove('draw-mode');
  state.pendingAuthorName = '';
  state.pendingKind = 'text';
  state.pendingText = '';
  state.pendingImageData = '';
  draw.tool = 'brush';
  draw.size = Number($('brushSize')?.value || 6);
  draw.color = $('brushColor')?.value || '#d64545';
  $('toolBrush')?.classList.add('active');
  $('toolEraser')?.classList.remove('active');
  clearCanvas(true);
  updatePlacementPreview();
  syncPlaceModeUI();
  applyImageTransform();
}

function setKind(kind) {
  state.kind = kind; // kept for compatibility, not used by new UI
}

function setupKindPicker() { /* no-op: combined editor */ }

function setupEditorModes() {
  const moveBtn = $('modeMove');
  const moveTextBtn = $('modeMoveText');
  const drawBtn = $('modeDraw');
  const preview = $('ballPreview');
  const apply = () => {
    moveBtn?.classList.toggle('active', state.editorMode === 'move');
    moveTextBtn?.classList.toggle('active', state.editorMode === 'moveText');
    drawBtn?.classList.toggle('active', state.editorMode === 'draw');
    preview?.classList.toggle('draw-mode', state.editorMode === 'draw');
  };
  moveBtn?.addEventListener('click', () => { state.editorMode = 'move'; apply(); });
  moveTextBtn?.addEventListener('click', () => { state.editorMode = 'moveText'; apply(); });
  drawBtn?.addEventListener('click', () => { state.editorMode = 'draw'; apply(); });
  apply();
}

/* ---------- Drawing ---------- */
const draw = { canvas: null, ctx: null, drawing: false, color: '#1f2a2e', last: null };

const drawHistory = [];

function pushDrawHistory() {
  if (!draw.canvas) return;
  try {
    drawHistory.push(draw.canvas.toDataURL('image/png'));
    if (drawHistory.length > 20) drawHistory.shift();
  } catch {}
}

function undoDraw() {
  if (!draw.canvas || drawHistory.length === 0) return;
  const last = drawHistory.pop();
  const img = new Image();
  img.onload = () => {
    draw.ctx.clearRect(0, 0, draw.canvas.width, draw.canvas.height);
    draw.ctx.drawImage(img, 0, 0);
    state.drawingDirty = drawHistory.length > 0 || !isCanvasBlank(draw.canvas);
  };
  img.src = last;
}

function isCanvasBlank(canvas) {
  const ctx = canvas.getContext('2d');
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let i = 3; i < data.length; i += 64) { // sample alpha
    if (data[i] !== 0) return false;
  }
  return true;
}

function initDrawing() {
  draw.canvas = $('drawCanvas');
  draw.ctx = draw.canvas.getContext('2d');
  draw.tool = 'brush';
  draw.size = 6;
  clearCanvas(true);

  const getPos = (e) => {
    const rect = draw.canvas.getBoundingClientRect();
    const touch = e.touches ? e.touches[0] : e;
    const scaleX = draw.canvas.width / rect.width;
    const scaleY = draw.canvas.height / rect.height;
    return {
      x: (touch.clientX - rect.left) * scaleX,
      y: (touch.clientY - rect.top) * scaleY,
    };
  };

  const start = (e) => {
    if (state.editorMode !== 'draw') return;
    e.preventDefault();
    pushDrawHistory();
    draw.drawing = true;
    draw.last = getPos(e);
    // draw a dot
    const p = draw.last;
    const ctx = draw.ctx;
    ctx.save();
    ctx.globalCompositeOperation = draw.tool === 'eraser' ? 'destination-out' : 'source-over';
    ctx.fillStyle = draw.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, draw.size / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    state.drawingDirty = true;
  };
  const move = (e) => {
    if (!draw.drawing || state.editorMode !== 'draw') return;
    e.preventDefault();
    const p = getPos(e);
    const ctx = draw.ctx;
    ctx.save();
    ctx.globalCompositeOperation = draw.tool === 'eraser' ? 'destination-out' : 'source-over';
    ctx.strokeStyle = draw.color;
    ctx.lineWidth = draw.size;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(draw.last.x, draw.last.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    ctx.restore();
    draw.last = p;
    state.drawingDirty = true;
  };
  const end = () => { draw.drawing = false; draw.last = null; };

  draw.canvas.addEventListener('mousedown', start);
  draw.canvas.addEventListener('mousemove', move);
  window.addEventListener('mouseup', end);
  draw.canvas.addEventListener('touchstart', start, { passive: false });
  draw.canvas.addEventListener('touchmove', move, { passive: false });
  window.addEventListener('touchend', end);

  const brushColor = $('brushColor');
  if (brushColor) {
    draw.color = brushColor.value || '#d64545';
    const onBrushColor = (e) => {
      draw.color = e.target.value || '#d64545';
      if (draw.tool === 'eraser') {
        draw.tool = 'brush';
        $('toolBrush')?.classList.add('active');
        $('toolEraser')?.classList.remove('active');
      }
    };
    brushColor.addEventListener('input', onBrushColor);
    brushColor.addEventListener('change', onBrushColor);
  }

  $('toolBrush')?.addEventListener('click', () => {
    draw.tool = 'brush';
    $('toolBrush').classList.add('active');
    $('toolEraser').classList.remove('active');
  });
  $('toolEraser')?.addEventListener('click', () => {
    draw.tool = 'eraser';
    $('toolEraser').classList.add('active');
    $('toolBrush').classList.remove('active');
  });
  $('brushSize')?.addEventListener('input', (e) => {
    draw.size = Number(e.target.value) || 6;
  });
  $('btnUndoDraw')?.addEventListener('click', undoDraw);
}

function clearCanvas(resetHistory = false) {
  if (!draw.ctx) return;
  const c = draw.canvas;
  if (!resetHistory) pushDrawHistory();
  draw.ctx.clearRect(0, 0, c.width, c.height);
  state.drawingDirty = false;
  if (resetHistory) drawHistory.length = 0;
}

function drawBallBase(ctx, size) {
  const r = size / 2;
  ctx.save();
  ctx.beginPath();
  ctx.arc(r, r, r - 2, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  const g = ctx.createRadialGradient(r * 0.7, r * 0.65, r * 0.1, r, r, r);
  g.addColorStop(0, '#fffaf0');
  g.addColorStop(0.65, '#f1e6d2');
  g.addColorStop(1, '#d9cdb8');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  // gloss
  const gloss = ctx.createRadialGradient(r * 0.65, r * 0.45, 0, r * 0.65, r * 0.45, r * 0.45);
  gloss.addColorStop(0, 'rgba(255,255,255,0.9)');
  gloss.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gloss;
  ctx.fillRect(0, 0, size, size);
  ctx.restore();

  // border
  ctx.save();
  ctx.beginPath();
  ctx.arc(r, r, r - 4, 0, Math.PI * 2);
  ctx.strokeStyle = '#d6c39a';
  ctx.lineWidth = 8;
  ctx.stroke();
  ctx.restore();
}

function renderTextBall(text) {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');
  drawBallBase(ctx, size);

  const r = size / 2;
  ctx.save();
  ctx.beginPath();
  ctx.arc(r, r, r - 20, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = '#7a2e2e';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const maxWidth = size * 0.68;
  let fontSize = 64;
  if (text.length > 80) fontSize = 36;
  else if (text.length > 40) fontSize = 44;
  else if (text.length > 18) fontSize = 54;
  ctx.font = `800 ${fontSize}px Manrope, sans-serif`;

  // wrap
  const words = text.split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? line + ' ' + w : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  // if a single long word, hard-split
  const finalLines = [];
  for (const ln of lines) {
    if (ctx.measureText(ln).width <= maxWidth) { finalLines.push(ln); continue; }
    let chunk = '';
    for (const ch of ln) {
      const t = chunk + ch;
      if (ctx.measureText(t).width > maxWidth && chunk) { finalLines.push(chunk); chunk = ch; }
      else chunk = t;
    }
    if (chunk) finalLines.push(chunk);
  }
  const lineH = fontSize * 1.25;
  const totalH = finalLines.length * lineH;
  let y = r - totalH / 2 + lineH / 2;
  for (const ln of finalLines.slice(0, 8)) {
    ctx.fillText(ln, r, y);
    y += lineH;
  }
  ctx.restore();
  return canvas.toDataURL('image/png');
}

function renderDrawingBall() {
  if (!state.drawingDirty) return '';
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');
  drawBallBase(ctx, size);
  ctx.save();
  ctx.beginPath();
  ctx.arc(size/2, size/2, size/2 - 8, 0, Math.PI * 2);
  ctx.clip();
  ctx.drawImage(draw.canvas, 0, 0, size, size);
  ctx.restore();
  return canvas.toDataURL('image/png');
}

function renderImageBall() {
  if (!state.imageSrc) return '';
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');

  // background
  ctx.save();
  ctx.beginPath();
  ctx.arc(size/2, size/2, size/2 - 2, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = '#efe7d9';
  ctx.fillRect(0, 0, size, size);

  // map preview transform to export canvas
  const stage = $('imageStage').getBoundingClientRect();
  const previewSize = Math.max(stage.width, stage.height) || 280;
  const ratio = size / previewSize;
  const cx = size / 2 + state.imgX * ratio;
  const cy = size / 2 + state.imgY * ratio;
  const drawW = state.imageNaturalW * state.imgScale * ratio;
  const drawH = state.imageNaturalH * state.imgScale * ratio;
  ctx.drawImage($('imagePreview'), cx - drawW/2, cy - drawH/2, drawW, drawH);
  ctx.restore();

  // border
  ctx.save();
  ctx.beginPath();
  ctx.arc(size/2, size/2, size/2 - 4, 0, Math.PI * 2);
  ctx.strokeStyle = '#d6c39a';
  ctx.lineWidth = 8;
  ctx.stroke();
  ctx.restore();
  return canvas.toDataURL('image/png');
}

/* ---------- Text preview ---------- */
function applyTextTransform() {
  const preview = $('textPreview');
  if (!preview) return;
  preview.style.transform = `translate(${state.textX}px, ${state.textY}px)`;
  preview.style.color = state.textColor || '#7a2e2e';
}

function setupTextPreview() {
  const input = $('ornText');
  const preview = $('textPreview');
  const colorInput = $('textColorInput');
  const sync = () => {
    const v = input.value.trim();
    preview.textContent = v;
    preview.style.display = v ? 'flex' : 'none';
    const len = v.length;
    if (len > 80) preview.style.fontSize = '18px';
    else if (len > 40) preview.style.fontSize = '22px';
    else if (len > 18) preview.style.fontSize = '26px';
    else preview.style.fontSize = '30px';
    applyTextTransform();
  };
  input.addEventListener('input', sync);
  const onColor = (e) => {
    state.textColor = e.target.value || '#7a2e2e';
    applyTextTransform();
  };
  colorInput?.addEventListener('input', onColor);
  colorInput?.addEventListener('change', onColor);
  if (colorInput?.value) state.textColor = colorInput.value;
  sync();
}

/* ---------- Image upload / transform ---------- */
function applyImageTransform() {
  const img = $('imagePreview');
  if (!img) return;
  img.style.transform = `translate(-50%, -50%) translate(${state.imgX}px, ${state.imgY}px) scale(${state.imgScale})`;
}

function setupImageUpload() {
  $('imageInput').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      $('addError').textContent = 'Выбери файл картинки.';
      return;
    }
    try {
      const dataUrl = await fileToResizedDataUrl(file, 1200, 0.9);
      await loadImageToPreview(dataUrl);
      $('addError').textContent = '';
    } catch (err) {
      console.error(err);
      $('addError').textContent = 'Не удалось загрузить картинку.';
    }
  });

  $('imageZoom').addEventListener('input', (e) => {
    state.imgScale = Number(e.target.value) / 100;
    applyImageTransform();
  });

  setupImageDrag();
}

function loadImageToPreview(src) {
  return new Promise((resolve, reject) => {
    const img = $('imagePreview');
    img.onload = () => {
      state.imageSrc = src;
      state.imageNaturalW = img.naturalWidth;
      state.imageNaturalH = img.naturalHeight;
      // fit image to cover the ball nicely
      const stage = $('imageStage').getBoundingClientRect();
      const size = Math.max(stage.width, stage.height) || 280;
      const baseScale = size / Math.min(img.naturalWidth, img.naturalHeight);
      state.imgScale = baseScale;
      state.imgX = 0;
      state.imgY = 0;
      // reflect scale in slider (clamp to slider range)
      const sliderVal = Math.round(Math.min(220, Math.max(50, baseScale * 100)));
      $('imageZoom').min = '20';
      $('imageZoom').max = '300';
      $('imageZoom').value = String(sliderVal);
      state.imgScale = sliderVal / 100;
      img.classList.remove('hidden');
      $('imagePlaceholder').classList.add('hidden');
      applyImageTransform();
      resolve();
    };
    img.onerror = () => reject(new Error('image load error'));
    img.src = src;
  });
}

function setupImageDrag() {
  const stage = $('imageStage');
  let dragging = false;
  let start = null;
  let dragTarget = null; // 'photo' | 'text'

  const getPoint = (e) => {
    if (e.touches && e.touches[0]) return { x: e.touches[0].clientX, y: e.touches[0].clientY };
    return { x: e.clientX, y: e.clientY };
  };

  const onDown = (e) => {
    if (state.editorMode === 'draw') return;
    if (state.editorMode === 'moveText') {
      dragTarget = 'text';
    } else {
      if (!state.imageSrc) return;
      dragTarget = 'photo';
    }
    dragging = true;
    stage.classList.add('dragging');
    const p = getPoint(e);
    start = { x: p.x, y: p.y, imgX: state.imgX, imgY: state.imgY, textX: state.textX, textY: state.textY };
    e.preventDefault();
  };
  const onMove = (e) => {
    if (!dragging || !start) return;
    const p = getPoint(e);
    const dx = p.x - start.x;
    const dy = p.y - start.y;
    if (dragTarget === 'text') {
      state.textX = start.textX + dx;
      state.textY = start.textY + dy;
      applyTextTransform();
    } else {
      state.imgX = start.imgX + dx;
      state.imgY = start.imgY + dy;
      applyImageTransform();
    }
    e.preventDefault();
  };
  const onUp = () => {
    dragging = false;
    start = null;
    dragTarget = null;
    stage.classList.remove('dragging');
  };

  stage.addEventListener('mousedown', onDown);
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  stage.addEventListener('touchstart', onDown, { passive: false });
  stage.addEventListener('touchmove', onMove, { passive: false });
  window.addEventListener('touchend', onUp);
}

function fileToResizedDataUrl(file, maxSize, quality) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('read error'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('image error'));
      img.onload = () => {
        let { width, height } = img;
        const scale = Math.min(1, maxSize / Math.max(width, height));
        width = Math.round(width * scale);
        height = Math.round(height * scale);
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        // prefer jpeg for photos to keep size down
        const isPng = file.type === 'image/png';
        const out = isPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', quality);
        resolve(out);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/* ---------- Placement ---------- */
function syncPlaceModeUI() {
  const wrap = $('treeWrap');
  const placing = !!state.placing;
  wrap.classList.toggle('placing', placing);
  $('placeHint').classList.toggle('hidden', !placing);
  $('placeControls').classList.toggle('hidden', !placing);
  $('treeActions').classList.toggle('hidden', placing);
}

function setPlacementPreviewContent(imageData, text) {
  const img = $('placementPreviewImg');
  const txt = $('placementPreviewText');
  if (imageData) {
    img.src = imageData;
    img.classList.remove('hidden');
    txt.classList.add('hidden');
  } else {
    img.removeAttribute('src');
    img.classList.add('hidden');
    txt.textContent = (text || '✨').slice(0, 2);
    txt.classList.remove('hidden');
  }
}

function enterPlacingMode() {
  setArrangeMode(false);
  state.placing = true;
  if (state.placeX == null || state.placeY == null) {
    state.placeX = 50;
    state.placeY = 55;
  }
  setPlacementPreviewContent(state.pendingImageData, state.pendingText);
  updatePlacementPreview();
  syncPlaceModeUI();
  showScreen('tree');
  $('treeStage').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function exitPlacingModeToAdd() {
  state.placing = false;
  syncPlaceModeUI();
  showScreen('add');
}

function setArrangeMode(on) {
  state.arranging = !!on;
  if (state.arranging) {
    state.placing = false;
    $('treeWrap')?.classList.remove('placing');
    $('treeActions')?.classList.remove('hidden');
    $('placeControls')?.classList.add('hidden');
    $('placeHint')?.classList.add('hidden');
  }
  $('treeWrap')?.classList.toggle('arranging', state.arranging);
  $('arrangeHint')?.classList.toggle('hidden', !state.arranging);

}

function setupArrangeMode() {
  $('btnArrangeDone')?.addEventListener('click', () => setArrangeMode(false));
}

function setupPlacement() {
  const wrap = $('treeWrap');
  const preview = $('placementPreview');
  let dragging = false;
  let pointerId = null;

  const placeFromEvent = (e) => {
    const rect = wrap.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    state.placeX = Math.round(Math.min(94, Math.max(6, x)) * 100) / 100;
    state.placeY = Math.round(Math.min(94, Math.max(6, y)) * 100) / 100;
    updatePlacementPreview();
  };

  preview.addEventListener('pointerdown', (e) => {
    if (!state.placing) return;
    dragging = true;
    pointerId = e.pointerId;
    preview.classList.add('dragging');
    preview.setPointerCapture?.(e.pointerId);
    e.preventDefault();
    e.stopPropagation();
  });
  preview.addEventListener('pointermove', (e) => {
    if (!dragging || !state.placing) return;
    if (pointerId !== null && e.pointerId !== pointerId) return;
    placeFromEvent(e);
    e.preventDefault();
  });
  const endDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    pointerId = null;
    preview.classList.remove('dragging');
  };
  preview.addEventListener('pointerup', endDrag);
  preview.addEventListener('pointercancel', endDrag);

  // also allow tap/click on tree to move the ornament
  wrap.addEventListener('click', (e) => {
    if (!state.placing) return;
    if (e.target.closest('#placementPreview')) return;
    placeFromEvent(e);
  });

  $('btnCancelPlace').addEventListener('click', () => {
    exitPlacingModeToAdd();
  });
  $('btnConfirmPlace').addEventListener('click', submitOrnament);
}

/* ---------- Build ornament & go to placement ---------- */
function renderComposedBall() {
  const text = $('ornText').value.trim();
  const hasPhoto = !!state.imageSrc;
  const hasDrawing = !!state.drawingDirty;
  const hasText = !!text;
  if (!hasPhoto && !hasDrawing && !hasText) return { imageData: '', text: '', kind: 'text' };

  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');

  // base ball
  drawBallBase(ctx, size);

  // clip to ball
  ctx.save();
  ctx.beginPath();
  ctx.arc(size/2, size/2, size/2 - 8, 0, Math.PI * 2);
  ctx.clip();

  // photo
  if (hasPhoto) {
    const stage = $('imageStage').getBoundingClientRect();
    const previewSize = Math.max(stage.width, stage.height) || 280;
    const ratio = size / previewSize;
    const cx = size / 2 + state.imgX * ratio;
    const cy = size / 2 + state.imgY * ratio;
    const drawW = state.imageNaturalW * state.imgScale * ratio;
    const drawH = state.imageNaturalH * state.imgScale * ratio;
    ctx.drawImage($('imagePreview'), cx - drawW/2, cy - drawH/2, drawW, drawH);
  }

  // drawing
  if (hasDrawing) {
    ctx.drawImage(draw.canvas, 0, 0, size, size);
  }

  // text
  if (hasText) {
    ctx.save();
    ctx.fillStyle = state.textColor || '#7a2e2e';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(255,255,255,0.75)';
    ctx.shadowBlur = 6;
    const maxWidth = size * 0.68;
    let fontSize = 64;
    if (text.length > 80) fontSize = 36;
    else if (text.length > 40) fontSize = 44;
    else if (text.length > 18) fontSize = 54;
    ctx.font = `800 ${fontSize}px Manrope, sans-serif`;
    const words = text.split(/\s+/);
    const lines = [];
    let line = '';
    for (const w of words) {
      const test = line ? line + ' ' + w : w;
      if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = w; }
      else line = test;
    }
    if (line) lines.push(line);
    const finalLines = [];
    for (const ln of lines) {
      if (ctx.measureText(ln).width <= maxWidth) { finalLines.push(ln); continue; }
      let chunk = '';
      for (const ch of ln) {
        const t = chunk + ch;
        if (ctx.measureText(t).width > maxWidth && chunk) { finalLines.push(chunk); chunk = ch; }
        else chunk = t;
      }
      if (chunk) finalLines.push(chunk);
    }
    const lineH = fontSize * 1.25;
    const totalH = finalLines.length * lineH;
    const stageRect = $('ballPreview').getBoundingClientRect();
    const previewSize = Math.max(stageRect.width, stageRect.height) || 280;
    const ratio = size / previewSize;
    const tx = size/2 + (state.textX || 0) * ratio;
    const ty = size/2 + (state.textY || 0) * ratio;
    let y = ty - totalH / 2 + lineH / 2;
    for (const ln of finalLines.slice(0, 8)) { ctx.fillText(ln, tx, y); y += lineH; }
    ctx.restore();
  }

  ctx.restore();

  // border ring
  ctx.save();
  ctx.beginPath();
  ctx.arc(size/2, size/2, size/2 - 4, 0, Math.PI * 2);
  ctx.strokeStyle = '#d6c39a';
  ctx.lineWidth = 8;
  ctx.stroke();
  ctx.restore();

  let kind = 'text';
  if (hasDrawing && !hasPhoto) kind = 'drawing';
  else if (hasPhoto) kind = 'image';
  else if (hasText) kind = 'text';

  return { imageData: canvas.toDataURL('image/png'), text, kind };
}

function goToPlacement() {
  const err = $('addError');
  err.textContent = '';

  const authorName = $('authorName').value.trim();
  if (!authorName) { err.textContent = 'Укажи, от кого украшение.'; $('authorName').focus(); return; }

  const composed = renderComposedBall();
  if (!composed.imageData) {
    err.textContent = 'Добавь фото, рисунок или текст.';
    return;
  }

  state.pendingAuthorName = authorName;
  state.pendingKind = composed.kind;
  state.pendingText = composed.text;
  state.pendingImageData = composed.imageData;
  enterPlacingMode();
}

/* ---------- Submit ornament ---------- */
async function submitOrnament() {
  const err = $('addError');
  err.textContent = '';
  if (!state.pendingAuthorName || !state.pendingImageData) {
    // fallback: build first
    return goToPlacement();
  }
  if (state.placeX == null || state.placeY == null) {
    alert('Выбери место на ёлке.');
    return;
  }

  const btn = $('btnConfirmPlace');
  btn.disabled = true;
  btn.textContent = 'Вешаем...';
  try {
    await api(`/api/trees/${encodeURIComponent(state.treeId)}/ornaments`, {
      method: 'POST',
      body: JSON.stringify({
        authorName: state.pendingAuthorName,
        kind: state.pendingKind,
        text: state.pendingText,
        imageData: state.pendingImageData,
        x: state.placeX,
        y: state.placeY,
      }),
    });
    state.placing = false;
    syncPlaceModeUI();
    await loadTree(state.treeId);
    resetAddForm();
    state.pendingAuthorName = '';
    state.pendingKind = 'text';
    state.pendingText = '';
    state.pendingImageData = '';
    showScreen('tree');
  } catch (e) {
    alert(e.message || 'Не удалось повесить украшение.');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Готово';
  }
}

/* ---------- Wiring ---------- */
function setupAddFlow() {
  $('btnAddOrnament').addEventListener('click', () => {
    state.placing = false;
    syncPlaceModeUI();
    const input = $('authorName');
    if (!input.value.trim()) {
      const prefill = getTgUserName();
      if (prefill) input.value = prefill;
    }
    $('addError').textContent = '';
    const owner = state.tree?.ownerName || '';
    $('addPanelTitle').textContent = owner ? `Для ${owner}` : 'Укрась ёлку';
    showScreen('add');
  });

  $('btnBackToTree').addEventListener('click', () => {
    state.placing = false;
    syncPlaceModeUI();
    showScreen('tree');
  });

  $('btnCreateOwn').addEventListener('click', async () => {
    const tgUserId = getTgUserId();
    if (tgUserId) {
      try {
        const ok = await loadMyTree(tgUserId);
        if (ok) return;
      } catch (_) {
        // no own tree yet
      }
    }
    // show create screen for this user (keep URL clean behavior)
    history.replaceState(null, '', window.location.origin + window.location.pathname);
    state.treeId = null;
    state.tree = null;
    await initCreate();
  });

  $('btnHang').addEventListener('click', goToPlacement);
}

function setupModal() {
  $('modalClose').addEventListener('click', closeModal);
  $('modalBackdrop').addEventListener('click', closeModal);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
  $('btnEditOrnamentPos')?.addEventListener('click', () => {
    if (!getOwnerToken(state.treeId)) return;
    closeModal();
    setArrangeMode(true);
    $('treeStage')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  $('btnDeleteOrnament')?.addEventListener('click', async () => {
    const o = state.selectedOrnament;
    if (!o || !state.treeId) return;
    const token = getOwnerToken(state.treeId);
    if (!token) return;
    if (!confirm('Удалить эту игрушку с ёлки?')) return;
    const btn = $('btnDeleteOrnament');
    btn.disabled = true;
    try {
      await api(`/api/trees/${encodeURIComponent(state.treeId)}/ornaments/${encodeURIComponent(o.id)}`, {
        method: 'DELETE',
        body: JSON.stringify({ ownerToken: token }),
      });
      closeModal();
      await loadTree(state.treeId);
    } catch (e) {
      alert(e.message || 'Не удалось удалить игрушку.');
    } finally {
      btn.disabled = false;
    }
  });
}

async function saveTreeScreenshot() {
  const tree = state.tree;
  if (!tree) return;
  const wrap = $('treeWrap');
  const svgEl = wrap.querySelector('.tree-svg');
  const wrapRect = wrap.getBoundingClientRect();
  const W = 1080;
  const H = Math.round(W * (wrapRect.height / wrapRect.width));
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // dark festive background
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0f1d2a');
  bg.addColorStop(0.45, '#162a2f');
  bg.addColorStop(1, '#1a2a24');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // soft glows
  const glow1 = ctx.createRadialGradient(W*0.2, H*0.18, 10, W*0.2, H*0.18, W*0.25);
  glow1.addColorStop(0, 'rgba(255, 220, 120, 0.18)');
  glow1.addColorStop(1, 'rgba(255,220,120,0)');
  ctx.fillStyle = glow1; ctx.fillRect(0,0,W,H);
  const glow2 = ctx.createRadialGradient(W*0.8, H*0.22, 10, W*0.8, H*0.22, W*0.22);
  glow2.addColorStop(0, 'rgba(255, 140, 170, 0.14)');
  glow2.addColorStop(1, 'rgba(255,140,170,0)');
  ctx.fillStyle = glow2; ctx.fillRect(0,0,W,H);

  // fireworks
  function drawFirework(cx, cy, color) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = Math.max(2, W * 0.003);
    for (let i = 0; i < 12; i++) {
      const a = (Math.PI * 2 * i) / 12;
      const r1 = W * 0.018;
      const r2 = W * 0.05;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2, W * 0.004, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(cx, cy, W * 0.006, 0, Math.PI*2);
    ctx.fill();
    ctx.restore();
  }
  drawFirework(W*0.18, H*0.14, '#ffd76a');
  drawFirework(W*0.78, H*0.18, '#ff8fa3');
  drawFirework(W*0.5, H*0.10, '#8fd7ff');
  drawFirework(W*0.32, H*0.22, '#b6ffb0');

  // snow
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  for (let i = 0; i < 140; i++) {
    const x = ((i * 97) % 1080) / 1080 * W;
    const y = ((i * 53) % 1450) / 1450 * H;
    const r = ((i % 4) + 1) * (W / 900);
    ctx.globalAlpha = 0.25 + ((i % 5) * 0.12);
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;

  // draw SVG tree
  const svgData = new XMLSerializer().serializeToString(svgEl);
  const svgBlob = new Blob([svgData], { type: 'image/svg+xml;charset=utf-8' });
  const svgUrl = URL.createObjectURL(svgBlob);
  await new Promise((resolve) => {
    const img = new Image();
    img.onload = () => { ctx.drawImage(img, 0, 0, W, H); URL.revokeObjectURL(svgUrl); resolve(); };
    img.onerror = () => { URL.revokeObjectURL(svgUrl); resolve(); };
    img.src = svgUrl;
  });

  // draw gifts
  const giftsEl = wrap.querySelector('.tree-gifts svg');
  if (giftsEl) {
    const gData = new XMLSerializer().serializeToString(giftsEl);
    const gBlob = new Blob([gData], { type: 'image/svg+xml;charset=utf-8' });
    const gUrl = URL.createObjectURL(gBlob);
    await new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const gh = H * 0.18;
        const gy = H - gh - H * 0.02;
        ctx.drawImage(img, 0, gy, W, gh);
        URL.revokeObjectURL(gUrl); resolve();
      };
      img.onerror = () => { URL.revokeObjectURL(gUrl); resolve(); };
      img.src = gUrl;
    });
  }

  // draw ornaments
  const ornEls = Array.from(wrap.querySelectorAll('.ornament'));
  const items = (tree.ornaments || []);
  for (let i = 0; i < items.length; i++) {
    const o = items[i];
    const cx = (o.x / 100) * W;
    const cy = (o.y / 100) * H;
    const r = W * 0.055;

    // cap / hanger
    ctx.save();
    ctx.fillStyle = '#d8bb62';
    ctx.fillRect(cx - r*0.22, cy - r - r*0.28, r*0.44, r*0.22);
    ctx.strokeStyle = '#d8bb62';
    ctx.lineWidth = Math.max(2, W*0.003);
    ctx.beginPath();
    ctx.arc(cx, cy - r - r*0.28, r*0.16, Math.PI, 0);
    ctx.stroke();
    ctx.restore();

    // ball
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.closePath();
    ctx.fillStyle = '#f6f0df';
    ctx.fill();
    ctx.clip();
    if (o.imageData) {
      await new Promise((resolve) => {
        const img = new Image();
        img.onload = () => { ctx.drawImage(img, cx - r, cy - r, r*2, r*2); resolve(); };
        img.onerror = () => resolve();
        img.src = o.imageData;
      });
    } else {
      const t = (o.text || '✦').trim();
      ctx.fillStyle = '#7a2e2e';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `800 ${Math.round(r*0.55)}px Manrope, sans-serif`;
      ctx.fillText(t.length > 10 ? t.slice(0,9)+'…' : t, cx, cy+1);
    }
    ctx.restore();

    // border
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = '#e3c46a';
    ctx.lineWidth = Math.max(3, W*0.005);
    ctx.stroke();
    ctx.restore();
  }

  // title
  ctx.save();
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.font = `700 ${Math.round(W*0.038)}px Manrope, sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText(`Ёлка ${tree.ownerName}`, W/2, H - H*0.03);
  ctx.restore();

  // download / open
  const filename = `elochka-${(tree.ownerName || 'tree').replace(/[^a-zа-яё0-9_-]+/gi,'_').slice(0,20)}.png`;
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) {
    // fallback
    const a = document.createElement('a');
    a.download = filename;
    a.href = canvas.toDataURL('image/png');
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.download = filename;
  a.href = url;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Fallback for webviews where download is ignored: open image in new tab
  setTimeout(() => {
    // if page is still here, give user a fallback
    const isTg = !!(window.Telegram && window.Telegram.WebApp && window.Telegram.WebApp.initData);
    if (isTg) {
      try { window.open(url, '_blank'); } catch (_) {}
    }
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }, 800);
}

function setupSaveShot() {
  $('btnSaveShot')?.addEventListener('click', async () => {
    const btn = $('btnSaveShot');
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = 'Сохраняю...';
    try {
      await saveTreeScreenshot();
    } catch (e) {
      console.error(e);
      alert('Не удалось сохранить картинку.');
    } finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  });
}

function startFireworks() {
  const ids = ['fw1', 'fw2', 'fw3'];
  const bursts = () => {
    ids.forEach((id, i) => {
      const el = $(id);
      if (!el) return;
      el.classList.remove('show');
      // randomize position a bit
      const left = 12 + Math.random() * 76;
      const top = 6 + Math.random() * 18;
      el.style.left = left + '%';
      el.style.top = top + '%';
      setTimeout(() => {
        el.classList.remove('show');
        // force reflow
        void el.offsetWidth;
        el.classList.add('show');
      }, i * 700);
    });
  };
  bursts();
  setInterval(bursts, 4200);
}

async function loadMyTree(tgUserId) {
  const data = await api(`/api/my-tree?tgUserId=${encodeURIComponent(tgUserId)}`);
  if (data && data.treeId) {
    // store owner token so delete/settings work on this device/session
    if (data.ownerToken) setOwnerToken(data.treeId, data.ownerToken);
    state.treeId = data.treeId;
    state.tree = data;
    renderTree();
    const isOwner = !!getOwnerToken(data.treeId);
    $('btnDeleteTree').classList.toggle('hidden', !isOwner);
    $('treeSettings').classList.toggle('hidden', !isOwner);
  
    $('btnCreateOwn').classList.toggle('hidden', isOwner);
    setArrangeMode(false);
    showScreen('tree');
    return true;
  }
  return false;
}

async function main() {
  try {
    $('btnHome').onclick = () => { window.location.href = window.location.origin + window.location.pathname; };
    setupShare();
    setupTreeSettings();
    setupKindPicker();
    setupEditorModes();
    initDrawing();
    setupImageUpload();
    setupTextPreview();
    setupPlacement();
    setupAddFlow();
    setupModal();
    setupArrangeMode();
    setupSaveShot();
    startFireworks();

    const treeId = getTreeIdFromUrl();
    if (treeId) {
      await loadTree(treeId);
    } else {
      const tgUserId = getTgUserId();
      if (tgUserId) {
        try {
          const ok = await loadMyTree(tgUserId);
          if (ok) return;
        } catch (e) {
          // no tree yet, fall through to create
          console.warn('my-tree lookup failed', e);
        }
      }
      await initCreate();
    }
  } catch (err) {
    console.error(err);
    showFatal(err.message || 'Не удалось загрузить приложение.');
  }
}

main().catch((err) => {
  console.error(err);
  showFatal(err?.message || 'Не удалось загрузить приложение.');
});
