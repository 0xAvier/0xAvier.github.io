/* Entraînement aux problèmes d'échecs — tout est stocké dans le navigateur (IndexedDB). */
(function () {
"use strict";
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : "id" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
const GLYPH = { K: "♚", Q: "♛", R: "♜", B: "♝", N: "♞", P: "♟" };
const glyph = p => GLYPH[p.toUpperCase()] + "\uFE0E";

let manifest = [];        // séries publiées sur le site (books/index.json)
let localBooks = [];      // séries importées dans ce navigateur
let sessions = [];
const bookCache = {};
let S = null;             // session courante
let B = null;             // série courante {id,title,problems}
let st = null;            // état du problème affiché
let hist = [];            // numéros déjà affichés (bouton « Précédent »)
let timers = [];
let poolCache = null;
let revTab = "failed";

const DEFAULT_CFG = () => ({ from: null, to: null, exclNums: [], exclText: "", exclude: [], source: "all",
                             order: "seq", includeNoSol: false, hideInfo: true, showTargets: true });

/* ================= utilitaires ================= */
function toast(msg) {
  const t = $("toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 3200);
}
function normalize(data) {
  const arr = Array.isArray(data) ? data : (data && Array.isArray(data.problems) ? data.problems : Object.values(data || {}));
  const out = [];
  arr.forEach((x, i) => {
    if (!x || typeof x.fen !== "string") return;
    let plies = Array.isArray(x.solution_plies) ? x.solution_plies.slice() : [];
    if (!plies.length && typeof x.solution_san === "string")
      plies = x.solution_san.replace(/\d+\.(\.\.)?/g, " ").split(/\s+/).filter(Boolean);
    try { boardFromFen(x.fen); } catch (e) { return; }
    out.push({
      number: x.number ?? i + 1, fen: x.fen.trim(), name: x.name || "", theme: x.theme || "",
      plies, status: x.solution_status || (plies.length ? "ok" : "unparsed"),
      san: x.solution_san || "", raw: x.solution_raw || ""
    });
  });
  return out;
}
const usable = x => ["ok", "ambiguous", "partial"].includes(x.status) || /Mate in (one|two|1|2)\b/i.test(x.theme);
/* « 12, 40-55, 600 » -> [[12,12],[40,55],[600,600]] */
function parseRanges(txt) {
  const out = [];
  for (const tok of String(txt || "").split(/[\s,;]+/).filter(Boolean)) {
    const m = tok.match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
    if (!m) return { error: `« ${tok} » n'est pas un numéro ou une plage (ex. 40-55).` };
    const a = +m[1], b = m[2] ? +m[2] : a; out.push([Math.min(a, b), Math.max(a, b)]);
  }
  return { ranges: out };
}

/* ================= séries (livres) ================= */
async function getBook(id) {
  if (bookCache[id]) return bookCache[id];
  const m = manifest.find(b => b.id === id);
  let book = null;
  if (m) {
    const r = await fetch("books/" + m.file, { cache: "no-cache" });
    if (!r.ok) throw new Error("Impossible de charger books/" + m.file);
    book = { id, title: m.title, problems: normalize(await r.json()) };
  } else {
    const l = localBooks.find(b => b.id === id);
    if (l) book = { id, title: l.title, problems: normalize(l.data) };
  }
  if (!book) throw new Error("Série introuvable : elle a été retirée du site ou de ce navigateur.");
  bookCache[id] = book;
  return book;
}
const allBooks = () => [...manifest.map(b => ({ ...b, local: false })), ...localBooks.map(b => ({ id: b.id, title: b.title, local: true }))];
const themesOf = book => [...new Set(book.problems.map(p => p.theme).filter(Boolean))];

/* ================= formulaire de réglages (création + session) ================= */
function formHTML(p) {
  return `
  <div class="row"><label>Du n° <input type="number" id="${p}From" min="1" placeholder="début"></label>
    <label>au n° <input type="number" id="${p}To" min="1" placeholder="fin"></label></div>
  <label class="block">Exclure des problèmes (numéros ou plages)
    <input type="text" id="${p}ExclNums" placeholder="ex. 12, 40-55, 600"></label>
  <div class="row">
    <label>Ordre <select id="${p}Order"><option value="seq">séquentiel (par numéro)</option><option value="rand">aléatoire</option></select></label>
    <label>Parmi <select id="${p}Source"><option value="all">tous</option><option value="unseen">non joués</option>
      <option value="failed">à revoir (ratés)</option><option value="saved">enregistrés ★</option></select></label>
  </div>
  <label class="switch"><input type="checkbox" id="${p}HideInfo"> Masquer n°, thème et nom par défaut</label>
  <label class="switch"><input type="checkbox" id="${p}Targets"> Afficher les cases possibles quand on sélectionne une pièce</label>
  <label class="switch"><input type="checkbox" id="${p}NoSol"> Inclure les problèmes sans solution exploitable</label>
  <div class="muted">Thèmes à exclure : <a href="#" data-p="${p}" data-act="none">aucun</a> · <a href="#" data-p="${p}" data-act="all">tous</a></div>
  <div class="themes" id="${p}Themes"></div>`;
}
function fillForm(p, cfg, themes) {
  $(p + "From").value = cfg.from ?? ""; $(p + "To").value = cfg.to ?? "";
  $(p + "ExclNums").value = cfg.exclText || ""; $(p + "Order").value = cfg.order; $(p + "Source").value = cfg.source;
  $(p + "HideInfo").checked = !!cfg.hideInfo; $(p + "Targets").checked = !!cfg.showTargets; $(p + "NoSol").checked = !!cfg.includeNoSol;
  $(p + "Themes").innerHTML = themes.map(t => `<label class="muted"><input type="checkbox" value="${esc(t)}" ${cfg.exclude.includes(t) ? "checked" : ""}> ${esc(t)}</label>`).join("");
}
function readForm(p) {
  const num = v => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : null; };
  const rg = parseRanges($(p + "ExclNums").value);
  if (rg.error) { toast(rg.error); return null; }
  return {
    from: num($(p + "From").value), to: num($(p + "To").value), exclNums: rg.ranges, exclText: $(p + "ExclNums").value.trim(),
    exclude: [...$(p + "Themes").querySelectorAll("input:checked")].map(i => i.value),
    source: $(p + "Source").value, order: $(p + "Order").value, includeNoSol: $(p + "NoSol").checked,
    hideInfo: $(p + "HideInfo").checked, showTargets: $(p + "Targets").checked
  };
}
document.addEventListener("click", e => {
  const a = e.target.closest("a[data-act]"); if (!a) return;
  e.preventDefault();
  $(a.dataset.p + "Themes").querySelectorAll("input").forEach(i => { i.checked = a.dataset.act === "all"; });
  $(a.dataset.p + "Themes").dispatchEvent(new Event("change", { bubbles: true }));
});

/* ================= accueil ================= */
async function loadAll() {
  localBooks = await DB.all("books");
  sessions = (await DB.all("sessions")).sort((a, b) => b.updated - a.updated);
  try {
    const r = await fetch("books/index.json", { cache: "no-cache" });
    manifest = r.ok ? await r.json() : [];
  } catch (e) {
    manifest = [];
    if (location.protocol === "file:")
      showNotice("Ouvert depuis un fichier local : les séries publiées sur le site ne peuvent pas être chargées (restriction du navigateur). Héberge le site (GitHub/GitLab Pages) ou lance un petit serveur local, ou importe un JSON ci-dessous.");
  }
}
function showNotice(t) { const n = $("notice"); n.textContent = t; n.hidden = !t; }
function sessionSummary(s) {
  const vals = Object.values(s.state || {});
  const ok = vals.filter(v => v.r === 1).length, ko = vals.length - ok;
  const log = s.log || [], good = log.filter(e => e.r).length;
  return { seen: vals.length, ok, ko, pct: log.length ? Math.round(100 * good / log.length) : null };
}
async function refreshNewForm() {
  const id = $("newBook").value; if (!id) return;
  try { const book = await getBook(id); fillForm("n", DEFAULT_CFG(), themesOf(book)); }
  catch (e) { toast(e.message); }
}
async function renderHome() {
  $("btnHome").hidden = true; $("hdrSession").textContent = "";
  $("home").hidden = false; $("train").hidden = true;
  const box = $("sessions");
  if (!sessions.length) box.innerHTML = '<p class="muted">Aucune session pour l’instant. Démarre-en une ci-dessous.</p>';
  else box.innerHTML = sessions.map(s => {
    const m = sessionSummary(s);
    const dt = new Date(s.updated).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
    return `<div class="item" data-id="${s.id}">
      <div class="t"><b>${esc(s.name)}</b><span class="muted">${esc(s.bookTitle)} · ${m.seen} problèmes vus · ${m.ko} à revoir · réussite ${m.pct ?? "—"}${m.pct != null ? " %" : ""} · ${dt}</span>
        <div class="mini"><i class="ok" style="width:${m.seen ? 100 * m.ok / m.seen : 0}%"></i><i class="ko" style="width:${m.seen ? 100 * m.ko / m.seen : 0}%"></i></div></div>
      <div class="row">
        <button class="primary" data-act="open">Reprendre</button>
        <button data-act="export">Exporter</button>
        <button class="danger" data-act="del">Supprimer</button>
      </div></div>`;
  }).join("");
  const opts = allBooks(), prev = $("newBook").value;
  $("newBook").innerHTML = opts.map(b => `<option value="${esc(b.id)}">${esc(b.title)}${b.local ? " (importée)" : ""}</option>`).join("");
  if (opts.some(b => b.id === prev)) $("newBook").value = prev;
  $("btnCreate").disabled = !opts.length;
  $("books").innerHTML = opts.length ? opts.map(b => `<div class="item"><div class="t"><b>${esc(b.title)}</b><span class="muted">${b.local ? "Importée dans ce navigateur" : "Publiée sur le site"}</span></div>
      ${b.local ? `<button class="danger" data-book="${esc(b.id)}">Retirer</button>` : ""}</div>`).join("")
    : '<p class="muted">Aucune série disponible. Ajoute-en une sur le site (dossier <code>books/</code>) ou importe un JSON.</p>';
  $("storageNote").textContent = DB.fallback
    ? "IndexedDB indisponible : les données sont enregistrées dans localStorage (capacité plus limitée)."
    : "Toutes les données (sessions, séries importées) restent dans ton navigateur ; rien n’est envoyé à un serveur. Pense à exporter tes sessions pour les sauvegarder.";
  await refreshNewForm();
}
$("newBook").addEventListener("change", refreshNewForm);

$("sessions").addEventListener("click", async e => {
  const btn = e.target.closest("button[data-act]"); if (!btn) return;
  const id = btn.closest(".item").dataset.id, s = sessions.find(x => x.id === id);
  if (btn.dataset.act === "open") openSession(id);
  else if (btn.dataset.act === "export") exportSession(s);
  else if (btn.dataset.act === "del" && confirm(`Supprimer la session « ${s.name} » ? Cette action est définitive.`)) {
    await DB.del("sessions", id); sessions = sessions.filter(x => x.id !== id); renderHome(); toast("Session supprimée");
  }
});
$("books").addEventListener("click", async e => {
  const btn = e.target.closest("button[data-book]"); if (!btn) return;
  const id = btn.dataset.book, b = localBooks.find(x => x.id === id);
  const used = sessions.filter(s => s.bookId === id).length;
  if (!confirm(`Retirer la série « ${b.title} » de ce navigateur ?` + (used ? `\n${used} session(s) l'utilisent et ne pourront plus être reprises.` : ""))) return;
  await DB.del("books", id); localBooks = localBooks.filter(x => x.id !== id); delete bookCache[id]; renderHome();
});
$("btnCreate").onclick = async () => {
  const bookId = $("newBook").value; if (!bookId) return;
  const cfg = readForm("n"); if (!cfg) return;
  try {
    const book = await getBook(bookId);
    const name = $("newName").value.trim() || `${book.title} – ${new Date().toLocaleDateString("fr-FR")}`;
    const s = { id: uid(), name, bookId, bookTitle: book.title, created: Date.now(), updated: Date.now(),
                cfg, autoNext: false, state: {}, saved: [], log: [], last: null };
    await DB.put("sessions", s); sessions.unshift(s); $("newName").value = ""; openSession(s.id);
  } catch (e) { toast(e.message); }
};
$("btnImpBook").onclick = async () => {
  const title = $("impTitle").value.trim(), f = $("impFile").files[0];
  if (!title) return toast("Le titre de la série est obligatoire.");
  if (!f) return toast("Choisis un fichier JSON.");
  try {
    const data = JSON.parse(await f.text());
    if (!normalize(data).length) throw new Error("Aucun problème valide (champ « fen ») dans ce fichier.");
    const rec = { id: "local-" + uid(), title, data: Array.isArray(data) ? data : (data.problems || Object.values(data)), added: Date.now() };
    await DB.put("books", rec); localBooks.push(rec);
    $("impTitle").value = ""; $("impFile").value = ""; renderHome(); toast(`Série « ${title} » importée`);
  } catch (e) { toast(e.message); }
};
function exportSession(s) {
  const blob = new Blob([JSON.stringify({ format: "chess-trainer-session", version: 2, session: s }, null, 1)], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
  a.download = "session-" + s.name.replace(/[^\w\-]+/g, "_").slice(0, 40) + ".json";
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
$("btnImportSession").onclick = () => $("fileSession").click();
$("fileSession").onchange = async e => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  try {
    const d = JSON.parse(await f.text()), s = d.session;
    if (d.format !== "chess-trainer-session" || !s || !s.state || !s.bookId) throw new Error("Ce fichier n'est pas une session exportée.");
    if (sessions.some(x => x.id === s.id)) { s.id = uid(); s.name += " (importée)"; }
    s.updated = Date.now(); await DB.put("sessions", s); sessions.unshift(s); renderHome();
    toast(allBooks().some(b => b.id === s.bookId) ? "Session importée" : "Session importée — la série « " + s.bookTitle + " » doit être disponible pour la reprendre.");
  } catch (err) { toast(err.message); }
};

/* ================= session ================= */
async function saveSession() { S.updated = Date.now(); await DB.put("sessions", S); }
function migrate(s) {   // anciennes sessions (v1) : filter + showInfo -> cfg
  if (s.cfg) { s.cfg = { ...DEFAULT_CFG(), ...s.cfg }; return; }
  const f = s.filter || {};
  s.cfg = { ...DEFAULT_CFG(), from: f.from ?? null, to: f.to ?? null, exclude: f.exclude || [], source: f.source || "all",
            order: f.order || "seq", includeNoSol: !!f.includeNoSol, hideInfo: !s.showInfo };
}
async function openSession(id) {
  const s = sessions.find(x => x.id === id);
  try { B = await getBook(s.bookId); } catch (e) { return toast(e.message); }
  S = s; migrate(S); hist = []; poolCache = null; st = null;
  $("home").hidden = true; $("train").hidden = false; $("btnHome").hidden = false;
  $("hdrSession").textContent = `${S.name} · ${B.title}`;
  $("swAuto").checked = !!S.autoNext; $("setName").value = S.name;
  fillForm("s", S.cfg, themesOf(B)); refreshStats();
  const pool = pool_();
  const start = pool.find(p => p.number === S.last) || nextIn(pool, S.last ?? 0, true);
  if (start) openProblem(start); else emptyPool();
}
$("btnHome").onclick = () => { timers.forEach(clearTimeout); timers = []; S = null; st = null; renderHome(); };

/* ---------- sélection des problèmes ---------- */
function inRanges(n, rs) { return rs.some(([a, b]) => n >= a && n <= b); }
function pool_() {
  if (poolCache) return poolCache;
  const f = S.cfg, saved = new Set(S.saved);
  poolCache = B.problems.filter(p => {
    if (f.from != null && p.number < f.from) return false;
    if (f.to != null && p.number > f.to) return false;
    if (inRanges(p.number, f.exclNums || [])) return false;
    if (f.exclude.includes(p.theme)) return false;
    if (!f.includeNoSol && !usable(p)) return false;
    const s = S.state[p.number];
    if (f.source === "unseen") return !s;
    if (f.source === "failed") return s && s.r === 0;
    if (f.source === "saved") return saved.has(p.number);
    return true;
  }).sort((a, b) => a.number - b.number);
  return poolCache;
}
function nextIn(pool, afterNumber, inclusive) {
  if (!pool.length) return null;
  if (S.cfg.order === "rand") {
    const c = pool.filter(p => p.number !== afterNumber), arr = c.length ? c : pool;
    return arr[Math.floor(Math.random() * arr.length)];
  }
  return pool.find(p => inclusive ? p.number >= afterNumber : p.number > afterNumber) || pool[0];
}
async function settingsChanged() {
  const cfg = readForm("s"); if (!cfg) return;
  S.cfg = cfg; poolCache = null; refreshStats(); if (st) render(); await saveSession();
}
$("setForm").innerHTML = formHTML("s");
$("newForm").innerHTML = formHTML("n");
$("setForm").addEventListener("change", settingsChanged);
$("setName").addEventListener("change", async () => {
  const v = $("setName").value.trim(); if (!v) { $("setName").value = S.name; return; }
  S.name = v; $("hdrSession").textContent = `${S.name} · ${B.title}`; await saveSession();
});

/* ---------- statistiques ---------- */
function refreshStats() {
  const today = new Date().toDateString();
  let t = 0, tOk = 0, a = 0, aOk = 0;
  for (const e of S.log) { a++; if (e.r) aOk++; if (new Date(e.ts).toDateString() === today) { t++; if (e.r) tOk++; } }
  const pc = (x, y) => y ? ` (${Math.round(100 * x / y)} %)` : "";
  $("stToday").innerHTML = `<b>Aujourd’hui</b> : ${tOk}/${t} réussis${pc(tOk, t)}`;
  $("stSession").innerHTML = `<b>Depuis le début</b> : ${aOk}/${a} réussis${pc(aOk, a)}`;
  const total = B.problems.filter(p => S.cfg.includeNoSol || usable(p)).length;
  const nums = new Set(B.problems.map(p => String(p.number)));
  const vals = Object.entries(S.state).filter(([n]) => nums.has(n));
  const ok = vals.filter(([, v]) => v.r === 1).length, ko = vals.length - ok;
  const [bOk, bKo] = $("bar").querySelectorAll("i");
  bOk.style.width = total ? 100 * ok / total + "%" : "0"; bKo.style.width = total ? 100 * ko / total + "%" : "0";
  $("stProgress").textContent = `Avancement du livre : ${vals.length}/${total} problèmes vus${pc(vals.length, total)} — ${ok} réussis · ${ko} ratés`;
  $("stLists").textContent = `À revoir : ${ko} · Enregistrés ★ : ${S.saved.length}`;
  $("poolCount").textContent = `— ${pool_().length} dans la sélection`;
  if (st) $("btnSave").textContent = S.saved.includes(st.x.number) ? "★ Enregistré" : "☆ Enregistrer";
}
async function record(r) {
  if (st.recorded) return;
  st.recorded = true;
  const n = st.x.number, prev = S.state[n];
  S.state[n] = { r, c: (prev ? prev.c : 0) + 1, ts: Date.now(), t: [] };
  S.log.push({ n, r, ts: Date.now() });
  poolCache = null; syncTries(); refreshStats(); await saveSession();
}
function syncTries() {   // mémorise les coups essayés lors de cette présentation
  const e = S.state[st.x.number]; if (e) e.t = st.tries.slice(-8);
}
$("btnSave").onclick = async () => {
  if (!st) return;
  const n = st.x.number, i = S.saved.indexOf(n);
  if (i >= 0) S.saved.splice(i, 1); else S.saved.push(n);
  poolCache = null; refreshStats(); await saveSession();
  toast(i >= 0 ? "Retiré des problèmes enregistrés" : "Problème enregistré ★");
};

/* ================= problème : affichage et jeu ================= */
function emptyPool() {
  timers.forEach(clearTimeout); timers = []; st = null;
  $("board").querySelectorAll(".sq").forEach(e => e.remove());
  setMsg("Aucun problème dans la sélection", "Modifie les réglages (numéros, thèmes exclus, source) pour continuer.", "");
  $("info").textContent = ""; $("turn").textContent = ""; $("solBox").hidden = true; $("rawBox").hidden = true;
  $("btnRetry").disabled = true; $("lichess").removeAttribute("href");
  refreshStats();
}
function openProblem(x, fromHistory) {
  timers.forEach(clearTimeout); timers = [];
  if (!fromHistory && st && st.x) hist.push(st.x.number);
  const board = boardFromFen(x.fen), white = x.fen.split(/\s+/)[1] !== "b";
  // Recherche de mat uniquement si le THÈME annonce un mat en 1 ou 2 coups (jamais déduit de la longueur
  // de la ligne du livre : une variante de défense peut être plus longue que la ligne principale).
  let n = null;
  const mt = x.theme.match(/Mate in (one|two|1|2)\b/i);
  if (mt) n = /one|1/i.test(mt[1]) ? 1 : 2;
  const book = [];
  { let b = board, w = white;
    for (const s of x.plies) { const m = moveFromSan(b, w, s); if (!m) break; book.push(m); b = applyMove(b, m); w = !w; } }
  const mode = (n && x.status !== "missing_piece") ? "mate" : (book.length ? "book" : "free");
  st = { x, board, mover: white, n, mode, book, idx: 0, cursor: board.slice(), turn: white, sel: null, last: null,
         state: "play", history: [{ b: board.slice(), w: white, idx: 0 }], busy: false, recorded: false, tries: [] };
  S.last = x.number; saveSession();
  $("swInfo").checked = !S.cfg.hideInfo;
  $("solBox").hidden = true; $("rawBox").hidden = true; $("btnRetry").disabled = true;
  $("lichess").href = "https://lichess.org/analysis/standard/" + x.fen.trim().replace(/\s+/g, "_");
  render(); updateInfo(); refreshStats();
  if (mode === "free") setMsg("Pas de solution exploitable", "Je ne peux pas vérifier tes coups ici : joue librement, ouvre Lichess ou affiche le texte du livre.", "");
  else setMsg(white ? "Aux blancs de jouer" : "Aux noirs de jouer", "Trouve le meilleur coup.", "");
}
function updateInfo() {
  const x = st.x;
  $("info").innerHTML = $("swInfo").checked
    ? `<span class="muted">n°</span> ${esc(x.number)} · <span class="muted">thème</span> ${esc(x.theme || "—")}<br><span class="muted">nom</span> ${esc(x.name || "—")}`
    : '<span class="muted">(infos masquées)</span>';
}
function setMsg(title, body, cls) { const m = $("msg"); m.className = cls || ""; m.innerHTML = `<b>${esc(title)}</b>${esc(body || "")}`; }
function flash(c) { const b = $("board"); b.classList.remove("flash-ok", "flash-bad"); void b.offsetWidth; b.classList.add(c); }
function triesHTML(t) {
  return (t || []).map(e => `<span class="${e.ok ? "okm" : "ko"}">${esc(e.san)} ${e.ok ? "✓" : "✗"}</span>`).join(" · ");
}

function render() {
  const bd = $("board"), b = st.cursor, flipped = (!st.mover) !== $("swFlip").checked;
  bd.querySelectorAll(".sq").forEach(e => e.remove());
  const chkSq = inCheck(b, st.turn) ? kingSq(b, st.turn) : -1;
  const targets = (st.sel != null && S.cfg.showTargets) ? legalMoves(b, st.turn).filter(m => m.f === st.sel).map(m => m.t) : [];
  for (let v = 0; v < 64; v++) {
    const r = v >> 3, c = v & 7, i = flipped ? (7 - r) * 8 + (7 - c) : v;
    const d = document.createElement("div");
    d.className = "sq " + ((((i >> 3) + (i & 7)) % 2 === 0) ? "l" : "d");
    if (st.last && (i === st.last.f || i === st.last.t)) d.classList.add("last");
    if (i === st.sel) d.classList.add("sel");
    if (i === chkSq) d.classList.add("chk");
    if (targets.includes(i)) { d.classList.add("tgt"); if (b[i] !== ".") d.classList.add("cap"); }
    if (c === 0) { const e = document.createElement("span"); e.className = "coord r"; e.textContent = 8 - (i >> 3); d.appendChild(e); }
    if (r === 7) { const e = document.createElement("span"); e.className = "coord f"; e.textContent = FILES[i & 7]; d.appendChild(e); }
    if (b[i] !== ".") { const p = document.createElement("span"); p.className = "p " + (isWhite(b[i]) ? "w" : "b"); p.textContent = glyph(b[i]); d.appendChild(p); }
    d.onclick = () => onSquare(i);
    bd.appendChild(d);
  }
  $("turn").textContent = st.turn ? "Trait aux blancs" : "Trait aux noirs";
}
function onSquare(i) {
  if (!st || st.busy || st.state !== "play") return;
  const b = st.cursor, p = b[i];
  if (st.sel != null) {
    const c = legalMoves(b, st.turn).filter(m => m.f === st.sel && m.t === i);
    if (c.length) return c.length > 1 ? askPromotion(c) : playUser(c[0]);
  }
  if (p !== "." && isWhite(p) === st.turn) { st.sel = st.sel === i ? null : i; render(); }
  else { st.sel = null; render(); }
}
function askPromotion(cands) {
  const pr = $("promo"); pr.innerHTML = ""; pr.style.display = "flex";
  for (const m of cands) {
    const btn = document.createElement("button");
    btn.innerHTML = `<span class="p ${st.turn ? "w" : "b"}">${glyph(m.pr)}</span>`;
    btn.onclick = () => { pr.style.display = "none"; playUser(m); };
    pr.appendChild(btn);
  }
}
function pushState(m) { st.cursor = applyMove(st.cursor, m); st.turn = !st.turn; st.last = m; st.sel = null; }
function stepsLeft() { return st.n - Math.floor(st.idx / 2); }

function playUser(m) {
  const san = sanOf(st.cursor, m, st.turn);
  st.history.push({ b: st.cursor.slice(), w: st.turn, idx: st.idx, user: true });
  pushState(m);
  const mated = isMated(st.cursor, st.turn);
  let correct = false, finished = false;
  if (st.mode === "free") { render(); return; }
  if (st.mode === "mate") {
    if (mated) { correct = true; finished = true; }
    else if (st.n === 2 && stepsLeft() >= 2) {
      const reps = legalMoves(st.cursor, st.turn);
      correct = reps.length > 0 && reps.every(r => mateIn(applyMove(st.cursor, r), !st.turn, 1));
    }
  } else {
    const bm = st.book[st.idx];
    if (bm) correct = (bm.f === m.f && bm.t === m.t && bm.pr === m.pr) || (st.x.status === "ambiguous" && bm.t === m.t && bm.pr === m.pr);
    if (correct && (mated || st.idx + 1 >= st.book.length)) finished = true;
  }
  st.tries.push({ san, ok: correct ? 1 : 0 });
  if (correct && finished) return success();
  if (!correct) return failure(san);
  syncTries(); render(); st.busy = true;
  timers.push(setTimeout(() => {
    let reply = null;
    const bk = st.book[st.idx + 1];
    if (st.mode === "mate") {
      const reps = legalMoves(st.cursor, st.turn);
      reply = (bk && reps.find(r => r.f === bk.f && r.t === bk.t && r.pr === bk.pr)) || reps[0];
    } else reply = bk;
    st.idx += 2; st.busy = false;
    if (!reply) return success(true);
    pushState(reply); render(); setMsg("Bien joué !", "Continue.", "ok");
    if (st.mode === "book" && st.idx >= st.book.length) success(true);
  }, 450));
}
async function failure(san) {
  st.state = "wrong"; flash("flash-bad"); render();
  setMsg("Ce n’est pas la bonne solution", `Ton coup : ${san} ✗. Tu peux réessayer ou afficher la solution.`, "bad");
  $("btnRetry").disabled = false;
  await record(0); syncTries(); saveSession();
}
async function success(partial) {
  st.state = "done"; flash("flash-ok"); render();
  setMsg("Bravo, problème résolu !", partial ? "Tu as suivi toute la ligne connue du livre." : "", "ok");
  $("btnRetry").disabled = false;
  if (S.autoNext) timers.push(setTimeout(goNext, 900));
  await record(1); syncTries(); saveSession();
}
function retry() {
  timers.forEach(clearTimeout); timers = [];
  if (st.state === "done" || st.state === "solution") {
    const keep = st.tries, rec = st.recorded; openProblem(st.x, true); st.tries = keep; st.recorded = rec; return;
  }
  const h = st.history; let e = null;
  while (h.length > 1) { const t = h.pop(); if (t.user) { e = t; break; } }
  if (e) { st.cursor = e.b; st.turn = e.w; st.idx = e.idx; st.last = null; }
  st.sel = null; st.state = "play"; st.busy = false; render();
  setMsg(st.turn ? "Aux blancs de jouer" : "Aux noirs de jouer", "Réessaie !", "");
  $("btnRetry").disabled = true;
}
async function showSolution() {
  const x = st.x; timers.forEach(clearTimeout); timers = [];
  if (st.state === "play") { await record(0); }          // solution demandée sans l'avoir trouvée = raté
  let line = x.san, moves = st.book;
  if (st.mode === "mate" && !line) {
    let b = st.board.slice(), w = st.mover; const out = []; moves = [];
    for (let k = 0; k < st.n; k++) {
      let pick = null;
      for (const m of legalMoves(b, w)) {
        const nb = applyMove(b, m);
        if (isMated(nb, !w) || (k < st.n - 1 && legalMoves(nb, !w).length && legalMoves(nb, !w).every(r => mateIn(applyMove(nb, r), w, st.n - k - 1)))) { pick = m; break; }
      }
      if (!pick) break;
      out.push(sanOf(b, pick, w)); moves.push(pick); b = applyMove(b, pick);
      const reps = legalMoves(b, !w); if (!reps.length) break;
      out.push(sanOf(b, reps[0], !w)); moves.push(reps[0]); b = applyMove(b, reps[0]);
    }
    line = out.map((s, i) => (i % 2 === 0 ? `${i / 2 + 1}.` : "") + s).join(" ");
  }
  const hint = x.status === "ambiguous" ? "Certaines pièces ont été déduites automatiquement (symboles du PDF illisibles)."
             : x.status === "partial" ? "Solution partielle : la lecture du texte s'arrête avant la fin." : "";
  const box = $("solBox"); box.hidden = false;
  const tried = st.tries.length ? `<div>Ton essai : <span class="try">${triesHTML(st.tries)}</span></div>` : "";
  box.innerHTML = tried + (line ? `<div>Solution : ${esc(line)}</div><small>${esc(hint)}</small>` : '<span style="font-family:system-ui">Aucune ligne exploitable. Voir le texte brut ci-dessous.</span>');
  if (x.raw) { $("rawBox").hidden = false; $("rawTxt").textContent = x.raw; } else $("rawBox").hidden = true;
  st.cursor = st.board.slice(); st.turn = st.mover; st.last = null; st.sel = null; st.state = "solution"; st.busy = true; render();
  let t = 300;
  (moves || []).forEach(m => { timers.push(setTimeout(() => { pushState(m); render(); }, t)); t += 850; });
  timers.push(setTimeout(() => { st.busy = false; }, t));
  setMsg("Solution affichée", "Clique sur « Réessayer » pour rejouer le problème.", "");
  $("btnRetry").disabled = false;
}

/* ---------- navigation ---------- */
function goNext() {
  timers.forEach(clearTimeout); timers = [];
  const pool = pool_(); if (!pool.length) return emptyPool();
  openProblem(nextIn(pool, st ? st.x.number : 0, false));
}
function goPrev() {
  const n = hist.pop(); if (n == null) return toast("Pas de problème précédent");
  const x = B.problems.find(p => p.number === n); if (x) openProblem(x, true);
}
$("btnNext").onclick = goNext; $("btnPrev").onclick = goPrev;
$("btnRetry").onclick = () => st && retry();
$("btnSol").onclick = () => st && showSolution();
$("btnGo").onclick = () => {
  const n = parseInt($("goNum").value, 10), x = B.problems.find(p => p.number === n);
  if (x) openProblem(x); else toast("Pas de problème n° " + n);
};
$("goNum").onkeydown = e => { if (e.key === "Enter") $("btnGo").click(); };
$("swInfo").onchange = () => { if (st) updateInfo(); };       // ne concerne que le problème affiché
$("swAuto").onchange = async () => { if (!S) return; S.autoNext = $("swAuto").checked; await saveSession(); };
$("swFlip").onchange = () => st && render();
document.addEventListener("keydown", e => {
  if (!S || $("train").hidden || !$("review").hidden || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  if (e.key === "ArrowRight") goNext(); else if (e.key === "ArrowLeft") goPrev();
});

/* ================= liste des ratés / enregistrés ================= */
function reviewRows() {
  const saved = new Set(S.saved), byNum = new Map(B.problems.map(p => [p.number, p]));
  let nums;
  const seen = Object.keys(S.state).map(Number);
  if (revTab === "failed") nums = seen.filter(n => S.state[n].r === 0);
  else if (revTab === "saved") nums = [...saved];
  else if (revTab === "both") nums = [...new Set([...seen.filter(n => S.state[n].r === 0), ...saved])];
  else nums = seen;
  return nums.filter(n => byNum.has(n)).sort((a, b) => a - b).map(n => ({ x: byNum.get(n), s: S.state[n], star: saved.has(n) }));
}
function renderReview() {
  document.querySelectorAll("#revTabs button").forEach(b => b.classList.toggle("primary", b.dataset.tab === revTab));
  const rows = reviewRows();
  $("revList").innerHTML = rows.length ? rows.map(({ x, s, star }) => {
    const when = s ? new Date(s.ts).toLocaleDateString("fr-FR") : "—";
    const res = s ? (s.r ? '<span class="okm">réussi</span>' : '<span class="ko">raté</span>') : "pas encore joué";
    return `<div class="item" data-n="${x.number}">
      <div class="t"><b>n° ${esc(x.number)} · ${esc(x.theme || "—")}</b>${esc(x.name || "")}
        <span class="muted">${res} · ${s ? s.c : 0} essai(s) · ${when}${s && s.t && s.t.length ? ` · dernier essai : <span class="try">${triesHTML(s.t)}</span>` : ""}</span></div>
      <div class="row"><button class="primary" data-act="play">Jouer</button><button data-act="star">${star ? "★" : "☆"}</button></div></div>`;
  }).join("") : '<p class="muted">Rien ici pour l’instant.</p>';
  $("revNote").textContent = `${rows.length} problème(s)`;
  $("btnReplayList").disabled = !rows.length || !["failed", "saved"].includes(revTab);
}
$("btnReview").onclick = () => { renderReview(); $("review").hidden = false; };
$("btnReviewClose").onclick = () => { $("review").hidden = true; };
$("review").addEventListener("click", e => { if (e.target === $("review")) $("review").hidden = true; });
$("revTabs").addEventListener("click", e => { const b = e.target.closest("button[data-tab]"); if (b) { revTab = b.dataset.tab; renderReview(); } });
$("revList").addEventListener("click", async e => {
  const btn = e.target.closest("button[data-act]"); if (!btn) return;
  const n = +btn.closest(".item").dataset.n;
  if (btn.dataset.act === "play") { $("review").hidden = true; openProblem(B.problems.find(p => p.number === n)); }
  else {
    const i = S.saved.indexOf(n); if (i >= 0) S.saved.splice(i, 1); else S.saved.push(n);
    poolCache = null; refreshStats(); renderReview(); await saveSession();
  }
});
$("btnReplayList").onclick = async () => {
  S.cfg.source = revTab === "saved" ? "saved" : "failed"; $("sSource").value = S.cfg.source;
  poolCache = null; await saveSession(); $("review").hidden = true; refreshStats();
  const pool = pool_(); if (pool.length) openProblem(nextIn(pool, 0, true)); else emptyPool();
  toast(`Sélection : ${S.cfg.source === "saved" ? "problèmes enregistrés" : "problèmes à revoir"}`);
};

/* ================= démarrage ================= */
(async function start() {
  try { await loadAll(); } catch (e) { showNotice("Erreur de stockage local : " + e.message); }
  await renderHome();
})();
})();
