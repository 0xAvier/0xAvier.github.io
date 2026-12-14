/* Entraînement aux problèmes d'échecs — tout est stocké dans le navigateur (IndexedDB). */
(function () {
"use strict";
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : "id" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
const GLYPH = { K: "♚", Q: "♛", R: "♜", B: "♝", N: "♞", P: "♟" };
const glyph = p => GLYPH[p.toUpperCase()] + "\uFE0E";
const dshort = () => new Date().toLocaleDateString("fr-FR");

let manifest = [];        // séries publiées sur le site (books/index.json)
let localBooks = [];      // séries importées dans ce navigateur
let sessions = [];
const bookCache = {};
let S = null;             // session courante
let B = null;             // série de la session {id,title,problems}
let NB = null;            // série choisie dans le formulaire de création
let st = null;            // état du problème affiché
let hist = [];            // numéros déjà affichés (bouton « Précédent »)
let timers = [];
let poolCache = null, incCache = null;
let revTab = "failed";
let FLAGS = {}, FLAGS_NEW = {};      // problèmes signalés (série de la session / série du formulaire de création)
const loadFlags = async id => ((await DB.get("meta", "flags:" + id)) || {}).flags || {};

/* Réglages d'une session. Les problèmes « inclus » = séries filtrées par plage, exclusions et thèmes cochés. */
const DEFAULT_CFG = () => ({ from: null, to: null, exclNums: [], exclText: "", exclude: [],
                             order: "seq", includeNoSol: false, hideInfo: true, showTargets: true, playVariations: false,
                             useStockfish: false, sfTime: 1500, sfTol: 40, excludeFlagged: false });
const MAIN = () => ({ id: "main", name: "Run principal", kind: "main", state: {}, log: [], last: null, created: Date.now() });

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
      san: x.solution_san || "", raw: x.solution_raw || "",
      tree: Array.isArray(x.solution_tree) && x.solution_tree.length ? x.solution_tree : null,
      lines: Array.isArray(x.solution_lines) ? x.solution_lines : []
    });
  });
  return out;
}
const usable = x => ["ok", "ambiguous", "partial", "edited"].includes(x.status) || /Mate in (one|two|1|2)\b/i.test(x.theme);
function parseRanges(txt) {   // « 12, 40-55, 600 » -> [[12,12],[40,55],[600,600]]
  const out = [];
  for (const tok of String(txt || "").split(/[\s,;]+/).filter(Boolean)) {
    const m = tok.match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
    if (!m) return { error: `« ${tok} » n'est pas un numéro ou une plage (ex. 40-55).` };
    const a = +m[1], b = m[2] ? +m[2] : a; out.push([Math.min(a, b), Math.max(a, b)]);
  }
  return { ranges: out };
}
const inRanges = (n, rs) => rs.some(([a, b]) => n >= a && n <= b);
function includedProblems(book, cfg, flags) {
  return book.problems.filter(p => !(cfg.excludeFlagged && flags && flags[p.number]) &&
    !(cfg.from != null && p.number < cfg.from) && !(cfg.to != null && p.number > cfg.to) &&
    !inRanges(p.number, cfg.exclNums || []) && !cfg.exclude.includes(p.theme) && (cfg.includeNoSol || usable(p)))
    .sort((a, b) => a.number - b.number);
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
  // corrections de solutions faites par l'utilisateur sur cette série
  book.edits = ((await DB.get("meta", "edits:" + id)) || {}).edits || {};
  const byN = new Map(book.problems.map(p => [p.number, p]));
  for (const [n, e] of Object.entries(book.edits)) { const p = byN.get(+n); if (p) applyEdit(p, e); }
  bookCache[id] = book;
  return book;
}
function applyEdit(p, e) {
  if (!p._orig) p._orig = { tree: p.tree, plies: p.plies, san: p.san, lines: p.lines, status: p.status };
  p.tree = e.tree; p.plies = e.plies; p.san = e.san; p.lines = e.lines; p.status = "edited"; p.edited = true;
}
const allBooks = () => [...manifest.map(b => ({ ...b, local: false })), ...localBooks.map(b => ({ id: b.id, title: b.title, local: true, added: b.added, updated: b.updated }))];
function themeCounts(book) {
  const m = new Map();
  for (const p of book.problems) if (p.theme) m.set(p.theme, (m.get(p.theme) || 0) + 1);
  return m;
}

/* ================= formulaire « problèmes inclus » (création + session) ================= */
function formHTML(p) {
  return `
  <label class="switch"><input type="checkbox" id="${p}HideInfo"> Masquer n°, thème et nom par défaut</label>
  <label class="switch"><input type="checkbox" id="${p}Targets"> Afficher les cases possibles quand on sélectionne une pièce</label>
  <label class="switch"><input type="checkbox" id="${p}Var"> Jouer toutes les variantes (embranchements)</label>
  <div class="row">
    <label>Ordre du run principal <select id="${p}Order"><option value="seq">séquentiel (par numéro)</option><option value="rand">aléatoire</option></select></label>
  </div>
  <details class="card inner incl">
    <summary><b>Problèmes inclus</b> <span class="count" id="${p}Count"></span>${p === "n" ? ' <span class="muted">(par défaut : tous)</span>' : ""}</summary>
    <div class="muted" style="margin-top:8px">Thèmes inclus :
      <a href="#" data-p="${p}" data-act="all">tout cocher</a> · <a href="#" data-p="${p}" data-act="none">tout décocher</a></div>
    <div class="themes" id="${p}Themes"></div>
    <div class="row"><label>Du n° <input type="number" id="${p}From" min="1" placeholder="début"></label>
      <label>au n° <input type="number" id="${p}To" min="1" placeholder="fin"></label></div>
    <label class="block">Retirer des numéros ou plages
      <input type="text" id="${p}ExclNums" placeholder="ex. 12, 40-55, 600"></label>
    <label class="switch"><input type="checkbox" id="${p}NoSol"> Inclure les problèmes sans solution exploitable</label>
    <label class="switch"><input type="checkbox" id="${p}NoFlag"> Exclure les problèmes signalés ⚑</label>
  </details>
  <details class="sf">
    <summary>Stockfish : vérifier les coups différents du livre</summary>
    <label class="switch" style="margin-top:6px"><input type="checkbox" id="${p}SF"> Accepter un autre coup si Stockfish l'évalue aussi bien (et le signaler)</label>
    <div class="row"><label>Analyse par coup (s) <input type="number" id="${p}SFt" min="0.5" max="15" step="0.5"></label>
      <label>Tolérance (centipions) <input type="number" id="${p}SFtol" min="0" max="300" step="10"></label></div>
    <div class="muted" id="${p}SFstat"></div>
  </details>`;
}
function fillForm(p, cfg, book) {
  const counts = themeCounts(book);
  $(p + "From").value = cfg.from ?? ""; $(p + "To").value = cfg.to ?? "";
  $(p + "ExclNums").value = cfg.exclText || ""; $(p + "Order").value = cfg.order;
  $(p + "HideInfo").checked = !!cfg.hideInfo; $(p + "Targets").checked = !!cfg.showTargets; $(p + "Var").checked = !!cfg.playVariations; $(p + "NoSol").checked = !!cfg.includeNoSol;
  $(p + "NoFlag").checked = !!cfg.excludeFlagged; $(p + "SF").checked = !!cfg.useStockfish;
  $(p + "SFt").value = (cfg.sfTime || 1500) / 1000; $(p + "SFtol").value = cfg.sfTol ?? 40; sfStatus(p);
  $(p + "Themes").innerHTML = [...counts].map(([t, n]) =>
    `<label class="muted"><input type="checkbox" value="${esc(t)}" ${cfg.exclude.includes(t) ? "" : "checked"}> ${esc(t)} (${n})
     <a href="#" class="only" data-p="${p}" data-only="${esc(t)}">seul</a></label>`).join("");
  updCount(p, book);
}
function readForm(p, silent) {
  const num = v => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : null; };
  const rg = parseRanges($(p + "ExclNums").value);
  if (rg.error) { if (!silent) toast(rg.error); return null; }
  return {
    from: num($(p + "From").value), to: num($(p + "To").value), exclNums: rg.ranges, exclText: $(p + "ExclNums").value.trim(),
    exclude: [...$(p + "Themes").querySelectorAll("input:not(:checked)")].map(i => i.value),
    order: $(p + "Order").value, includeNoSol: $(p + "NoSol").checked,
    hideInfo: $(p + "HideInfo").checked, showTargets: $(p + "Targets").checked, playVariations: $(p + "Var").checked,
    excludeFlagged: $(p + "NoFlag").checked, useStockfish: $(p + "SF").checked,
    sfTime: Math.max(500, Math.round((parseFloat($(p + "SFt").value) || 1.5) * 1000)), sfTol: Math.max(0, parseInt($(p + "SFtol").value, 10) || 0)
  };
}
function updCount(p, book) {
  const cfg = readForm(p, true);
  $(p + "Count").textContent = cfg && book ? `— ${includedProblems(book, cfg, p === "s" ? FLAGS : FLAGS_NEW).length} sur ${book.problems.length}` : "—";
}
function sfStatus(p) {                   // état du moteur affiché dans le formulaire
  const el = $(p + "SFstat"); if (!el) return;
  el.textContent = $(p + "SF").checked ? `Moteur : ${SF.status}${SF.source ? " (" + SF.source + ")" : ""}` : "";
}
document.addEventListener("change", e => {
  if (!/^[ns]SF$/.test(e.target.id)) return;
  const p = e.target.id[0];
  if (e.target.checked) { sfStatus(p); SF.ensure().then(() => sfStatus(p)).catch(err => { sfStatus(p); toast(err.message); }); }
  else sfStatus(p);
});
document.addEventListener("click", e => {
  const a = e.target.closest("a[data-p]"); if (!a) return;
  e.preventDefault();
  const box = $(a.dataset.p + "Themes");
  if (a.dataset.only !== undefined) box.querySelectorAll("input").forEach(i => { i.checked = i.value === a.dataset.only; });
  else box.querySelectorAll("input").forEach(i => { i.checked = a.dataset.act === "all"; });
  box.dispatchEvent(new Event("change", { bubbles: true }));
});
$("newForm").addEventListener("input", () => updCount("n", NB));
$("newForm").addEventListener("change", () => updCount("n", NB));
$("setForm").addEventListener("input", () => updCount("s", B));

/* ================= accueil ================= */
async function loadAll() {
  localBooks = await DB.all("books");
  sessions = (await DB.all("sessions")).sort((a, b) => b.updated - a.updated);
  sessions.forEach(migrate);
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
function sessionSummary(s) {          // toujours le run principal
  const main = s.runs.find(r => r.id === "main") || s.runs[0];
  const vals = Object.values(main.state || {});
  const ok = vals.filter(v => v.r === 1).length, ko = vals.length - ok;
  const log = main.log || [], good = log.filter(e => e.r).length;
  return { seen: vals.length, ok, ko, pct: log.length ? Math.round(100 * good / log.length) : null, subs: s.runs.length - 1 };
}
async function refreshNewForm() {
  const id = $("newBook").value; if (!id) return;
  try { NB = await getBook(id); FLAGS_NEW = await loadFlags(id); fillForm("n", DEFAULT_CFG(), NB); }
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
      <div class="t"><b>${esc(s.name)}</b><span class="muted">${esc(s.bookTitle)} · ${m.seen} problèmes vus (run principal) · ${m.ko} à revoir · réussite ${m.pct ?? "—"}${m.pct != null ? " %" : ""}${m.subs ? ` · ${m.subs} sous-run(s)` : ""} · ${dt}</span>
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
  $("books").innerHTML = opts.length ? opts.map(b => {
    const used = sessions.filter(s => s.bookId === b.id);
    const usedTxt = used.length ? ` · utilisée par ${used.length} session(s)` : "";
    return `<div class="item"><div class="t"><b>${esc(b.title)}</b><span class="muted">${b.local ? "Importée dans ce navigateur" + (b.added ? " · ajoutée le " + new Date(b.added).toLocaleDateString("fr-FR", { dateStyle: "long" }) : "") + (b.updated ? " · mise à jour le " + new Date(b.updated).toLocaleDateString("fr-FR", { dateStyle: "long" }) : "") : "Publiée sur le site"}${usedTxt}</span></div>
      ${b.local ? `<div class="row"><button data-upd="${esc(b.id)}" title="Remplacer cette série par une version plus complète (fichier JSON)">⟳ Mettre à jour</button><button class="danger" data-book="${esc(b.id)}" ${used.length ? 'disabled title="Impossible de retirer cette série : elle est utilisée par une session. Supprime d\'abord la session."' : ""}>Retirer</button></div>` : ""}</div>`;
  }).join("")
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
  else if (btn.dataset.act === "del" && confirm(`Supprimer la session « ${s.name} » (et tous ses runs) ? Cette action est définitive.`)) {
    await DB.del("sessions", id); sessions = sessions.filter(x => x.id !== id); renderHome(); toast("Session supprimée");
  }
});
/* ---------- mise à jour d'une série importée par un fichier plus complet ---------- */
let pendingUpd = null;
function diffBooks(oldList, newList) {
  const o = new Map(oldList.map(p => [p.number, JSON.stringify(p)])), n = new Map(newList.map(p => [p.number, JSON.stringify(p)]));
  let added = 0, changed = 0, removed = 0;
  for (const [k, v] of n) { if (!o.has(k)) added++; else if (o.get(k) !== v) changed++; }
  for (const k of o.keys()) if (!n.has(k)) removed++;
  return { added, changed, removed };
}
$("updBookFile").onchange = async e => {
  const f = e.target.files[0]; e.target.value = ""; const id = pendingUpd; pendingUpd = null;
  const rec = localBooks.find(b => b.id === id); if (!f || !rec) return;
  try {
    const raw = JSON.parse(await f.text()), fresh = normalize(raw), old = normalize(rec.data);
    if (!fresh.length) throw new Error("Aucun problème valide (champ « fen ») dans ce fichier.");
    const d = diffBooks(old, fresh);
    if (!d.added && !d.changed && !d.removed) return toast("Ce fichier est identique à la série actuelle : rien à mettre à jour.");
    const used = sessions.filter(s => s.bookId === id).length;
    const msg = `Remplacer la série « ${rec.title} » par ce fichier ?\n\n` +
      `Avant : ${old.length} problèmes · Après : ${fresh.length}\n+ ${d.added} ajouté(s) · ~ ${d.changed} modifié(s) · − ${d.removed} retiré(s)\n\n` +
      (fresh.length < old.length ? "⚠ Cette version contient MOINS de problèmes que l'actuelle.\n\n" : "") +
      (used ? `${used} session(s) utilisent cette série : leur progression est conservée (clé = numéro du problème ; les problèmes retirés ne sont plus proposés).` : "");
    if (!confirm(msg)) return;
    rec.data = Array.isArray(raw) ? raw : (raw.problems || Object.values(raw)); rec.updated = Date.now();
    await DB.put("books", rec); delete bookCache[id]; renderHome();
    toast(`Série « ${rec.title} » mise à jour : +${d.added} · ~${d.changed} · −${d.removed}`);
  } catch (err) { toast(err.message); }
};
$("books").addEventListener("click", async e => {
  const up = e.target.closest("button[data-upd]");
  if (up) { pendingUpd = up.dataset.upd; $("updBookFile").click(); return; }
  const btn = e.target.closest("button[data-book]"); if (!btn) return;
  const id = btn.dataset.book, b = localBooks.find(x => x.id === id);
  const used = sessions.filter(s => s.bookId === id);
  if (used.length) return toast(`Impossible : la série « ${b.title} » est utilisée par ${used.length} session(s) (${used.map(s => s.name).join(", ")}). Supprime d'abord ces sessions.`);
  if (!confirm(`Retirer la série « ${b.title} » de ce navigateur ?`)) return;
  await DB.del("books", id); localBooks = localBooks.filter(x => x.id !== id); delete bookCache[id]; renderHome();
});
$("btnCreate").onclick = async () => {
  const bookId = $("newBook").value; if (!bookId || !NB) return;
  const cfg = readForm("n"); if (!cfg) return;
  if (!includedProblems(NB, cfg, FLAGS_NEW).length) return toast("Aucun problème inclus : coche au moins un thème.");
  const name = $("newName").value.trim() || `${NB.title} – ${dshort()}`;
  const s = { id: uid(), name, bookId, bookTitle: NB.title, created: Date.now(), updated: Date.now(),
              cfg, autoNext: false, saved: [], runs: [MAIN()], cur: "main" };
  await DB.put("sessions", s); sessions.unshift(s); $("newName").value = ""; openSession(s.id);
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
  const blob = new Blob([JSON.stringify({ format: "chess-trainer-session", version: 3, session: s }, null, 1)], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
  a.download = "session-" + s.name.replace(/[^\w\-]+/g, "_").slice(0, 40) + ".json";
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
$("btnImportSession").onclick = () => $("fileSession").click();
$("fileSession").onchange = async e => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  try {
    const d = JSON.parse(await f.text()), s = d.session;
    if (d.format !== "chess-trainer-session" || !s || !s.bookId || !(s.runs || s.state)) throw new Error("Ce fichier n'est pas une session exportée.");
    migrate(s);
    if (sessions.some(x => x.id === s.id)) { s.id = uid(); s.name += " (importée)"; }
    s.updated = Date.now(); await DB.put("sessions", s); sessions.unshift(s); renderHome();
    toast(allBooks().some(b => b.id === s.bookId) ? "Session importée" : "Session importée — la série « " + s.bookTitle + " » doit être disponible pour la reprendre.");
  } catch (err) { toast(err.message); }
};

/* ================= sessions & runs ================= */
function migrate(s) {   // anciennes versions -> v3 (cfg + runs)
  if (!s.cfg) {
    const f = s.filter || {};
    s.cfg = { ...DEFAULT_CFG(), from: f.from ?? null, to: f.to ?? null, exclude: f.exclude || [],
              order: f.order || "seq", includeNoSol: !!f.includeNoSol, hideInfo: !s.showInfo };
  } else s.cfg = { ...DEFAULT_CFG(), ...s.cfg };
  delete s.cfg.source; delete s.filter; delete s.showInfo;
  if (!s.runs) {
    s.runs = [{ ...MAIN(), state: s.state || {}, log: s.log || [], last: s.last ?? null, created: s.created }];
    delete s.state; delete s.log; delete s.last;
  }
  if (s.playVariations != null) { s.cfg.playVariations = !!s.playVariations; delete s.playVariations; }   // ancien emplacement
  if (!s.saved) s.saved = [];
  if (!s.cur || !s.runs.some(r => r.id === s.cur)) s.cur = "main";
}
const R = () => S.runs.find(r => r.id === S.cur) || S.runs[0];
const byNum = () => (B._by || (B._by = new Map(B.problems.map(p => [p.number, p]))));
async function saveSession() { S.updated = Date.now(); await DB.put("sessions", S); }
/* ---------- arbre des variantes ---------- */
function buildNodes(b, w, arr) {
  const out = [];
  for (const n of arr || []) {
    const m = moveFromSan(b, w, n.san); if (!m) continue;
    const alts = (n.alt || []).map(a => moveFromSan(b, w, a)).filter(Boolean);     // coups indécidables à la lecture du PDF
    out.push({ m, san: n.san, alts, bad: !!n.bad, kids: buildNodes(applyMove(b, m), !w, n.next) });
  }
  return out;
}
const usesSpecial = x => (x.plies || []).some(p => p.startsWith("O-O")) ||
  (function walk(n) { return (n || []).some(k => k.ep || k.san.startsWith("O-O") || walk(k.next)); })(x.tree);
// plusieurs coups acceptés au même endroit pour l'utilisateur (solutions alternatives de la série)
const hasUserAlt = userNodes => userNodes.filter(u => !u.bad).length > 1 || userNodes.some(u => u.kids.some(d => hasUserAlt(d.kids)));
// embranchement = plusieurs réponses adverses possibles à un coup de l'utilisateur
const hasBranch = userNodes => userNodes.some(u => u.kids.length > 1 || u.kids.some(d => hasBranch(d.kids)));
const sameMv = (a, b) => a.f === b.f && a.t === b.t && a.pr === b.pr;

function resetCaches() { poolCache = null; incCache = null; }
function incl_() { return incCache || (incCache = includedProblems(B, S.cfg, FLAGS)); }
function runProblems(run) {            // problèmes d'un run
  if (run.kind === "main") return incl_();
  const m = byNum();
  return run.nums.map(n => m.get(n)).filter(Boolean).sort((a, b) => a.number - b.number);
}
function pool_() { return poolCache || (poolCache = runProblems(R())); }
const orderOf = run => run.kind === "main" ? S.cfg.order : (run.order || "seq");
function seenIn(run) {                 // problèmes du run déjà joués (parmi les problèmes du run)
  const set = new Set(runProblems(run).map(p => p.number));
  return Object.keys(run.state).filter(n => set.has(+n)).length;
}

async function openSession(id) {
  const s = sessions.find(x => x.id === id);
  try { B = await getBook(s.bookId); } catch (e) { return toast(e.message); }
  S = s; hist = []; resetCaches(); st = null; FLAGS = await loadFlags(s.bookId);
  $("home").hidden = true; $("train").hidden = false; $("btnHome").hidden = false;
  $("hdrSession").textContent = `${S.name} · ${B.title}`;
  $("swAuto").checked = !!S.autoNext; $("swVar").checked = !!S.cfg.playVariations; $("setName").value = S.name;
  fillForm("s", S.cfg, B); renderRuns(); refreshStats();
  startRun();
}
function startRun() {
  const pool = pool_(), run = R();
  const start = pool.find(p => p.number === run.last) || nextIn(pool, 0, true);
  if (start) openProblem(start); else emptyPool();
}
$("btnHome").onclick = () => { timers.forEach(clearTimeout); timers = []; S = null; st = null; renderHome(); };

/* ---------- barre des runs ---------- */
function renderRuns() {
  $("runSel").innerHTML = S.runs.map(r => {
    const t = runProblems(r).length;
    return `<option value="${r.id}">${r.kind === "main" ? "★ " : ""}${esc(r.name)} (${seenIn(r)}/${t})</option>`;
  }).join("");
  $("runSel").value = S.cur;
  const sub = R().kind !== "main";
  $("btnRunRename").disabled = !sub; $("btnRunDel").disabled = !sub;
  $("incCount").innerHTML = `<span class="count">${incl_().length}</span> problèmes inclus` +
    (sub ? ` · ce sous-run : <span class="count">${pool_().length}</span>` : "");
}
$("runSel").onchange = async () => {
  S.cur = $("runSel").value; poolCache = null; hist = [];
  await saveSession(); renderRuns(); refreshStats(); startRun();
};
$("btnRunRename").onclick = async () => {
  const r = R(); if (r.kind === "main") return;
  const v = prompt("Nom du sous-run :", r.name); if (v == null || !v.trim()) return;
  r.name = v.trim(); await saveSession(); renderRuns(); refreshStats();
};
$("btnRunDel").onclick = async () => {
  const r = R(); if (r.kind === "main") return;
  if (!confirm(`Supprimer le sous-run « ${r.name} » et ses résultats ? Le run principal n'est pas touché.`)) return;
  S.runs = S.runs.filter(x => x.id !== r.id); S.cur = "main"; resetCaches(); hist = [];
  await saveSession(); renderRuns(); refreshStats(); startRun(); toast("Sous-run supprimé");
};

/* ---------- création d'un sous-run ---------- */
let rdDirty = false;
function numsFor(type, run) {
  const m = byNum(), failed = Object.keys(run.state).map(Number).filter(n => run.state[n].r === 0);
  let nums;
  if (type === "classic") nums = incl_().map(p => p.number);
  else if (type === "failed") nums = failed;
  else if (type === "saved") nums = S.saved.slice();
  else nums = [...new Set([...failed, ...S.saved])];
  return nums.filter(n => m.has(n)).sort((a, b) => a - b);
}
function defaultRunName(type) {
  const run = R();
  if (type === "classic") return `Run ${S.runs.length + 1} (classique)`;
  if (type === "failed") return `Ratés de « ${run.name} » – ${dshort()}`;
  if (type === "saved") return `Enregistrés – ${dshort()}`;
  return `Ratés + enregistrés – ${dshort()}`;
}
function rdRefresh() {
  const n = numsFor($("rdType").value, R()).length;
  $("rdInfo").textContent = `${n} problème(s) dans ce sous-run.`; $("rdOk").disabled = !n;
  if (!rdDirty) $("rdName").value = defaultRunName($("rdType").value);
}
function openRunDialog(type) {
  rdDirty = false; $("rdType").value = type || "classic"; $("rdOrder").value = S.cfg.order;
  rdRefresh(); $("runDlg").hidden = false;
}
$("btnRunNew").onclick = () => openRunDialog("classic");
$("rdType").onchange = rdRefresh;
$("rdName").oninput = () => { rdDirty = true; };
$("rdCancel").onclick = () => { $("runDlg").hidden = true; };
$("runDlg").addEventListener("click", e => { if (e.target === $("runDlg")) $("runDlg").hidden = true; });
$("rdOk").onclick = async () => {
  const type = $("rdType").value, nums = numsFor(type, R());
  if (!nums.length) return;
  const run = { id: uid(), name: $("rdName").value.trim() || defaultRunName(type), kind: "sub", nums, order: $("rdOrder").value,
                type, created: Date.now(), state: {}, log: [], last: null };
  S.runs.push(run); S.cur = run.id; resetCaches(); hist = [];
  $("runDlg").hidden = true; $("review").hidden = true;
  await saveSession(); renderRuns(); refreshStats(); startRun(); toast(`Sous-run « ${run.name} » démarré`);
};

/* ---------- sélection du prochain problème ---------- */
function nextIn(pool, afterNumber, inclusive) {
  if (!pool.length) return null;
  const run = R();
  const unplayed = pool.filter(p => !run.state[p.number]);
  const cand = unplayed.length ? unplayed : pool;
  if (!unplayed.length && !nextIn.warned) { nextIn.warned = true; setTimeout(() => { nextIn.warned = false; }, 1500); toast("Run terminé : tous les problèmes ont été joués."); }
  if (orderOf(run) === "rand") {
    const c = cand.filter(p => p.number !== afterNumber), arr = c.length ? c : cand;
    return arr[Math.floor(Math.random() * arr.length)];
  }
  return cand.find(p => inclusive ? p.number >= afterNumber : p.number > afterNumber) || cand[0];
}

/* ---------- réglages ---------- */
async function settingsChanged() {
  const cfg = readForm("s"); if (!cfg) return;
  const varChanged = cfg.playVariations !== !!S.cfg.playVariations;
  S.cfg = cfg; $("swVar").checked = !!cfg.playVariations;
  if (varChanged) varSettingChanged(cfg.playVariations); resetCaches(); renderRuns(); refreshStats(); if (st) render(); await saveSession();
}
$("setForm").innerHTML = formHTML("s");
$("newForm").innerHTML = formHTML("n");
$("setForm").addEventListener("change", settingsChanged);
$("setName").addEventListener("change", async () => {
  const v = $("setName").value.trim(); if (!v) { $("setName").value = S.name; return; }
  S.name = v; $("hdrSession").textContent = `${S.name} · ${B.title}`; await saveSession();
});

/* ---------- statistiques (du run en cours ; le principal par défaut) ---------- */
function refreshStats() {
  const run = R(), pool = pool_(), today = new Date().toDateString();
  let t = 0, tOk = 0, a = 0, aOk = 0;
  for (const e of run.log) { a++; if (e.r) aOk++; if (new Date(e.ts).toDateString() === today) { t++; if (e.r) tOk++; } }
  const pc = (x, y) => y ? ` (${Math.round(100 * x / y)} %)` : "";
  $("stTitle").textContent = run.kind === "main" ? "Statistiques — run principal" : `Statistiques — sous-run « ${run.name} »`;
  $("stToday").innerHTML = `<b>Aujourd’hui</b> : ${tOk}/${t} réussis${pc(tOk, t)}`;
  $("stSession").innerHTML = `<b>Depuis le début du run</b> : ${aOk}/${a} réussis${pc(aOk, a)}`;
  // avancement : uniquement sur les problèmes INCLUS dans ce run
  const set = new Set(pool.map(p => p.number));
  const vals = Object.entries(run.state).filter(([n]) => set.has(+n));
  const ok = vals.filter(([, v]) => v.r === 1).length, ko = vals.length - ok, total = pool.length;
  const [bOk, bKo] = $("bar").querySelectorAll("i");
  bOk.style.width = total ? 100 * ok / total + "%" : "0"; bKo.style.width = total ? 100 * ko / total + "%" : "0";
  $("stProgress").textContent = `Avancement : ${vals.length}/${total} problèmes inclus joués${pc(vals.length, total)} — ${ok} réussis · ${ko} ratés`;
  $("stLists").textContent = `À revoir : ${ko} · Enregistrés ★ (session) : ${S.saved.length}`;
  $("stNote").textContent = run.kind === "main" ? "" : "Ces chiffres sont ceux du sous-run ; les statistiques du run principal ne sont pas modifiées.";
  $("poolCount").textContent = `— ${incl_().length} problème(s) inclus`;
  if (st) $("btnSave").textContent = S.saved.includes(st.x.number) ? "★ Enregistré" : "☆ Enregistrer";
  const opt = $("runSel").querySelector(`option[value="${run.id}"]`);
  if (opt) opt.textContent = `${run.kind === "main" ? "★ " : ""}${run.name} (${vals.length}/${total})`;
}
async function record(r) {
  if (st.recorded) return;
  st.recorded = true;
  const run = R(), n = st.x.number;
  if (run.state[n]) { st.owns = false; return; }      // un problème n'est compté qu'une fois par run
  st.owns = true;
  run.state[n] = { r, c: 1, ts: Date.now(), t: [] };
  run.log.push({ n, r, ts: Date.now() });
  syncTries(); refreshStats(); await saveSession();
}
function syncTries() {   // mémorise les coups essayés lors de cette présentation
  if (!st.owns) return;
  const e = R().state[st.x.number]; if (e) e.t = st.tries.slice(-8);
}
$("btnSave").onclick = async () => {
  if (!st) return;
  const n = st.x.number, i = S.saved.indexOf(n);
  if (i >= 0) S.saved.splice(i, 1); else S.saved.push(n);
  refreshStats(); await saveSession();
  toast(i >= 0 ? "Retiré des problèmes enregistrés" : "Problème enregistré ★");
};

/* ================= problème : affichage et jeu ================= */
function emptyPool() {
  timers.forEach(clearTimeout); timers = []; st = null;
  $("board").querySelectorAll(".sq").forEach(e => e.remove());
  setMsg("Aucun problème dans ce run", "Modifie les problèmes inclus (réglages) ou choisis un autre run.", "");
  $("info").textContent = ""; $("turn").textContent = ""; $("solBox").hidden = true; $("rawBox").hidden = true;
  $("btnRetry").disabled = true; $("lichess").removeAttribute("href");
  refreshStats();
}
function openProblem(x, fromHistory) {
  timers.forEach(clearTimeout); timers = [];
  if (!fromHistory && st && st.x) hist.push(st.x.number);
  const board = boardFromFen(x.fen), white = x.fen.split(/\s+/)[1] !== "b";
  const special = usesSpecial(x); setSpecial(special, null);
  // Recherche de mat uniquement si le THÈME annonce un mat en 1 ou 2 coups (jamais déduit de la longueur
  // de la ligne du livre : une variante de défense peut être plus longue que la ligne principale).
  let n = null;
  const mt = x.theme.match(/Mate in (one|two|1|2)\b/i);
  if (mt) n = /one|1/i.test(mt[1]) ? 1 : 2;
  const book = [];
  { let b = board, w = white;
    for (const s of x.plies) { const m = moveFromSan(b, w, s); if (!m) break; book.push(m); b = applyMove(b, m); w = !w; } }
  const mode = (n && x.status !== "missing_piece") ? "mate" : (book.length ? "book" : "free");
  const rootKids = x.tree ? buildNodes(board, white, x.tree) : [];
  const bookAlt = []; for (let nd = rootKids[0]; nd; nd = nd.kids[0]) bookAlt.push(nd.alts || []);
  const useTree = mode !== "free" && ((!!S.cfg.playVariations && hasBranch(rootKids)) || hasUserAlt(rootKids));
  st = { x, board, mover: white, n, mode, book, bookAlt, idx: 0, cursor: board.slice(), turn: white, sel: null, last: null, mark: null,
         cur: { kids: rootKids }, pending: [], useTree, varWait: null, special, ep: null, sanPath: [], sfTok: 0,
         state: "play", history: [{ b: board.slice(), w: white, idx: 0 }], busy: false, recorded: false, owns: false, tries: [] };
  R().last = x.number; saveSession();
  $("swInfo").checked = !S.cfg.hideInfo;
  $("solBox").hidden = true; $("rawBox").hidden = true; $("btnRetry").disabled = true; $("varNote").hidden = true;
  $("lichess").href = "https://lichess.org/analysis/standard/" + x.fen.trim().replace(/\s+/g, "_");
  $("altBox").hidden = true; updFlagBtn();
  render(); updateInfo(); refreshStats();
  if (mode === "free") setMsg("Pas de solution exploitable", "Je ne peux pas vérifier tes coups ici : joue librement, ouvre Lichess ou affiche le texte du livre.", "");
  else setMsg(white ? "Aux blancs de jouer" : "Aux noirs de jouer", "Trouve le meilleur coup.", "");
}
function updateInfo() {
  const x = st.x, f = FLAGS[x.number];
  $("info").innerHTML = ($("swInfo").checked
    ? `<span class="muted">n°</span> ${esc(x.number)} · <span class="muted">thème</span> ${esc(x.theme || "—")}<br><span class="muted">nom</span> ${esc(x.name || "—")}`
    : '<span class="muted">(infos masquées)</span>')
    + (f ? `<span class="tag red" title="${esc(f.note || "")}">⚑ signalé</span>` : "") + (x.edited ? '<span class="tag blue">solution modifiée</span>' : "");
}
function setMsg(title, body, cls) { const m = $("msg"); m.className = cls || ""; m.innerHTML = `<b>${esc(title)}</b>${esc(body || "")}`; }
function flash(c) { const b = $("board"); b.classList.remove("flash-ok", "flash-bad"); void b.offsetWidth; b.classList.add(c); }
function triesHTML(t) {
  return (t || []).map(e => `<span class="${e.ok === 2 ? "altm" : e.ok ? "okm" : "ko"}">${esc(e.san)} ${e.ok === 2 ? "≈" : e.ok ? "✓" : "✗"}</span>`).join(" · ");
}

function render() {
  setSpecial(st.special, st.ep);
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
    if (st.mark && st.mark.sq === i) { const k = document.createElement("span"); k.className = "badge " + (st.mark.ok ? "ok" : "ko"); k.textContent = st.mark.ok ? "✓" : "✗"; d.appendChild(k); }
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
function pushState(m) {
  st.sanPath = [...st.sanPath, sanOf(st.cursor, m, st.turn)];
  const pawn = st.cursor[m.f].toUpperCase() === "P";
  st.ep = (st.special && pawn && Math.abs((m.t >> 3) - (m.f >> 3)) === 2) ? (m.f + m.t) / 2 : null;
  st.cursor = applyMove(st.cursor, m); st.turn = !st.turn; st.last = m; st.sel = null;
  setSpecial(st.special, st.ep);
}
function stepsLeft() { return st.n - Math.floor(st.idx / 2); }

function playUser(m) {
  const san = sanOf(st.cursor, m, st.turn);
  st.history.push({ b: st.cursor.slice(), w: st.turn, idx: st.idx, user: true, cur: st.cur, pending: st.pending, last: st.last, ep: st.ep, sp: st.sanPath });
  pushState(m);
  const mated = isMated(st.cursor, st.turn);
  let correct = false, finished = false;
  if (st.mode === "free") { render(); return; }
  if (st.useTree) return playUserTree(m, san, mated);
  if (st.mode === "mate") {
    if (mated) { correct = true; finished = true; }
    else if (st.n === 2 && stepsLeft() >= 2) {
      const reps = legalMoves(st.cursor, st.turn);
      correct = reps.length > 0 && reps.every(r => mateIn(applyMove(st.cursor, r), !st.turn, 1));
    }
  } else {
    const bm = st.book[st.idx];
    if (bm) correct = sameMv(bm, m) || (st.bookAlt[st.idx] || []).some(a => sameMv(a, m));
    if (correct && (mated || st.idx + 1 >= st.book.length)) finished = true;
  }
  st.tries.push({ san, ok: correct ? 1 : 0 });
  st.mark = { sq: m.t, ok: correct };                      // pastille ✓ / ✗ sur la case d'arrivée
  if (correct && finished) return success();
  if (!correct) return failureOrSF(m, san);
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
    st.mark = null; pushState(reply); render(); setMsg("Bien joué !", "Continue.", "ok");
    if (st.mode === "book" && st.idx >= st.book.length) success(true);
  }, 450));
}
/* ---------- mode « toutes les variantes » ---------- */
function playUserTree(m, san, mated) {
  // un coup annoté « ? » dans le livre (réfutation) n'est jamais une bonne réponse
  const kid = st.cur ? st.cur.kids.find(k => !k.bad && (sameMv(k.m, m) || (k.alts || []).some(a => sameMv(a, m)))) : null;
  let correct = false, finished = false;
  if (st.mode === "mate") {
    if (mated) { correct = true; finished = true; }
    else if (st.n === 2 && stepsLeft() >= 2) {
      const reps = legalMoves(st.cursor, st.turn);
      correct = reps.length > 0 && reps.every(r => mateIn(applyMove(st.cursor, r), !st.turn, 1));
    }
  } else {
    correct = !!kid;
    if (correct && (mated || kid.kids.length === 0)) finished = true;
  }
  st.tries.push({ san, ok: correct ? 1 : 0 });
  st.mark = { sq: m.t, ok: correct };
  if (correct && finished) return lineDone();
  if (!correct) return failureOrSF(m, san);
  syncTries(); render(); st.busy = true;
  timers.push(setTimeout(() => {
    let replies = kid && kid.kids.length ? kid.kids : null;
    if (!replies) {                                       // mat trouvé par recherche, hors arbre : une seule réponse
      const mv = legalMoves(st.cursor, st.turn)[0];
      if (!mv) { st.busy = false; return lineDone(); }
      replies = [{ m: mv, san: sanOf(st.cursor, mv, st.turn), kids: [] }];
    }
    const first = replies[0];
    if (replies.length > 1 && S.cfg.playVariations)        // embranchement : on mémorise les autres réponses
      st.pending = [...st.pending, { board: st.cursor.slice(), turn: st.turn, idx: st.idx, node: kid, userMove: st.last, ep: st.ep, sp: st.sanPath, rest: replies.slice(1) }];
    st.idx += 2; st.busy = false; st.mark = null;
    pushState(first.m); st.cur = first; render();
    setMsg("Bien joué !", replies.length > 1 ? `Continue. (${replies.length - 1} autre(s) réponse(s) possible(s) à explorer ensuite)` : "Continue.", "ok");
    if (first.kids.length === 0 && st.mode === "book") lineDone();
  }, 450));
}
function lineDone() {                 // fin d'une ligne : retour au dernier embranchement, sinon problème résolu
  if (!st.pending.length) return success(false);
  const p = st.pending[st.pending.length - 1], alt = p.rest[0];
  st.pending = p.rest.length > 1 ? [...st.pending.slice(0, -1), { ...p, rest: p.rest.slice(1) }] : st.pending.slice(0, -1);
  st.cursor = p.board.slice(); st.turn = p.turn; st.idx = p.idx; st.last = p.userMove; st.cur = p.node; st.ep = p.ep ?? null; st.sanPath = p.sp || []; setSpecial(st.special, st.ep);
  st.sel = null; st.mark = null; st.state = "play"; st.busy = true;
  st.varWait = { alt, at: Date.now() + 250 };
  render();
  const left = st.pending.reduce((a, q) => a + q.rest.length, 0);
  $("varNote").innerHTML = `<div class="vt">Autre variante${left ? ` · encore ${left} après celle-ci` : " · la dernière"}</div>
    <div class="vm">Jouer si les ${p.turn ? "blancs" : "noirs"} répondent ${esc(alt.san)}</div>
    <div class="vs">Clique n’importe où pour continuer</div>`;
  $("varNote").hidden = false;
  setMsg("Variante à explorer", `Reviens au coup précédent : ${p.turn ? "les blancs" : "les noirs"} peuvent aussi répondre ${alt.san}.`, "");
  $("btnRetry").disabled = true;
}
function proceedVar() {
  const v = st.varWait; if (!v || Date.now() < v.at) return;
  st.varWait = null; $("varNote").hidden = true;
  const alt = v.alt;
  st.idx += 2; st.busy = false;
  pushState(alt.m); st.cur = alt; render();
  setMsg("Variante en cours", `Les ${st.turn ? "noirs" : "blancs"} ont répondu ${alt.san}. À toi.`, "");
  if (alt.kids.length === 0 && st.mode === "book") lineDone();
}
document.addEventListener("click", e => { if (st && st.varWait) { e.preventDefault(); e.stopPropagation(); proceedVar(); } }, true);
document.addEventListener("keydown", e => { if (st && st.varWait && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); proceedVar(); } });

const NOTE_ALREADY = " (déjà joué dans ce run : résultat non recompté)";
async function failure(san, note) {
  st.state = "wrong"; flash("flash-bad"); render();
  $("btnRetry").disabled = false;
  await record(0); syncTries(); saveSession();
  setMsg("Ce n’est pas la bonne solution", `Ton coup : ${san} ✗. ${note ? note + ". " : ""}Tu peux réessayer ou afficher la solution.` + (st.owns ? "" : NOTE_ALREADY), "bad");
}

/* ---------- Stockfish : un coup différent du livre mais d'évaluation équivalente ---------- */
const uciOf = m => sqName(m.f) + sqName(m.t) + (m.pr ? m.pr.toLowerCase() : "");
function boardToFen(b, white, ep) {
  const rows = [];
  for (let r = 0; r < 8; r++) {
    let t = "", n = 0;
    for (let c = 0; c < 8; c++) { const p = b[r * 8 + c]; if (p === ".") n++; else { if (n) { t += n; n = 0; } t += p; } }
    rows.push(t + (n || ""));
  }
  return rows.join("/") + ` ${white ? "w" : "b"} - ${ep != null ? sqName(ep) : "-"} 0 1`;
}
const fmtEv = ev => ev.mate != null ? (ev.mate > 0 ? `mat en ${ev.mate}` : `mat subi en ${-ev.mate}`) : `${ev.cp > 0 ? "+" : ""}${(ev.cp / 100).toFixed(2)}`;
function judgeEv(u, b, tol) {         // le coup de l'utilisateur est-il aussi bon que celui du livre ?
  if (u.mate != null && u.mate < 0) return false;
  if (b.mate != null && b.mate > 0) return u.mate != null && u.mate > 0 && u.mate <= b.mate;   // mat du livre : même mat ou plus rapide
  if (u.mate != null && u.mate > 0) return true;                                               // mat là où le livre gagne « seulement »
  if (b.cp >= 600 && u.cp >= 600) return true;                                                 // deux gains nets
  return u.cp >= b.cp - tol;
}
function failureOrSF(m, san) {
  if (!S.cfg.useStockfish || st.mode === "free") return failure(san);
  const bm = st.useTree ? ((st.cur && (st.cur.kids.find(k => !k.bad) || st.cur.kids[0])) || {}).m || null : (st.book[st.idx] || null);
  return sfCheck(m, san, bm);
}
async function sfCheck(m, san, bm) {
  const my = st, tok = ++my.sfTok, h = my.history[my.history.length - 1];
  const fen = boardToFen(h.b, h.w, h.ep ?? null);
  my.state = "wait"; my.busy = true; $("btnRetry").disabled = true;
  setMsg("Analyse Stockfish…", `Je compare ${san} avec ${bm ? "le coup du livre" : "le meilleur coup"} (${(S.cfg.sfTime / 1000).toFixed(1)} s par coup).`, "");
  render();
  let ev, bv;
  try {
    ev = await SF.analyse(fen, S.cfg.sfTime, uciOf(m));
    bv = await SF.analyse(fen, S.cfg.sfTime, bm ? uciOf(bm) : null);
  } catch (e) {
    if (st !== my || my.sfTok !== tok) return;
    my.busy = false; toast(e.message); return failure(san);
  }
  if (st !== my || my.sfTok !== tok) return;
  my.busy = false;
  const note = `Stockfish : ton coup ${fmtEv(ev)} · ${bm ? "coup du livre" : "meilleur coup"} ${fmtEv(bv)}`;
  if (judgeEv(ev, bv, S.cfg.sfTol)) return successAlt(san, bm, h, note);
  return failure(san, note);
}
async function successAlt(san, bm, h, note) {
  st.state = "done"; st.tries[st.tries.length - 1].ok = 2; flash("flash-ok"); render();
  $("btnRetry").disabled = false;
  const bsan = bm ? sanOf(h.b, bm, h.w) : null;
  await record(1); if (st.owns) { const e = R().state[st.x.number]; if (e) e.alt = true; }
  syncTries(); saveSession();
  setMsg("✓ Valide selon Stockfish — mais différent du livre",
    `${bsan ? "Livre : " + bsan + ". " : ""}Ton coup : ${san}. ${note}. Seul ce coup a été vérifié, pas la suite.`, "ok");
  $("altBox").hidden = false;
}
async function success(partial) {
  st.state = "done"; flash("flash-ok"); render();
  $("btnRetry").disabled = false;
  await record(1); syncTries(); saveSession();
  setMsg("Bravo, problème résolu !", (partial ? "Tu as suivi toute la ligne connue du livre." : "") + (st.owns ? "" : NOTE_ALREADY), "ok");
  if (S.autoNext) timers.push(setTimeout(goNext, 900));
}
function retry() {
  timers.forEach(clearTimeout); timers = [];
  if (st.state === "done" || st.state === "solution") {
    const keep = st.tries, rec = st.recorded, own = st.owns; openProblem(st.x, true); st.tries = keep; st.recorded = rec; st.owns = own; return;
  }
  const h = st.history; let e = null;
  while (h.length > 1) { const t = h.pop(); if (t.user) { e = t; break; } }
  if (e) { st.cursor = e.b; st.turn = e.w; st.idx = e.idx; st.last = e.last || null; if (e.cur) st.cur = e.cur; if (e.pending) st.pending = e.pending; st.ep = e.ep ?? null; st.sanPath = e.sp || []; setSpecial(st.special, st.ep); }
  st.sel = null; st.mark = null; st.state = "play"; st.busy = false; render();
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
  const hint = x.status === "ambiguous" ? "Pour certains coups, le symbole de la pièce est illisible dans le PDF : une pièce a été choisie, les autres coups possibles vers cette case sont aussi acceptés."
             : x.status === "partial" ? "Solution partielle : la lecture du texte s'arrête avant la fin." : "";
  const box = $("solBox"); box.hidden = false;
  const tried = st.tries.length ? `<div>Ton essai : <span class="try">${triesHTML(st.tries)}</span></div>` : "";
  const others = (x.lines || []).filter(l => l !== line);
  const varHtml = others.length ? `<div style="margin-top:6px">Variantes :<br>${others.map(esc).join("<br>")}</div>` : "";
  box.innerHTML = tried + (line ? `<div>Solution : ${esc(line)}</div>${varHtml}<small>${esc(hint)}</small>` : '<span style="font-family:system-ui">Aucune ligne exploitable. Voir le texte brut ci-dessous.</span>');
  if (x.raw) { $("rawBox").hidden = false; $("rawTxt").textContent = x.raw; } else $("rawBox").hidden = true;
  st.cursor = st.board.slice(); st.turn = st.mover; st.last = null; st.sel = null; st.mark = null; st.ep = null; st.sanPath = []; setSpecial(st.special, null); st.state = "solution"; st.busy = true; render();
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
  const x = byNum().get(n); if (x) openProblem(x, true);
}
$("btnNext").onclick = goNext; $("btnPrev").onclick = goPrev;
$("btnRetry").onclick = () => st && retry();
$("btnSol").onclick = () => st && showSolution();
$("btnGo").onclick = () => {
  const n = parseInt($("goNum").value, 10), x = byNum().get(n);
  if (x) openProblem(x); else toast("Pas de problème n° " + n);
};
$("goNum").onkeydown = e => { if (e.key === "Enter") $("btnGo").click(); };
$("swInfo").onchange = () => { if (st) updateInfo(); };       // ne concerne que le problème affiché
$("swAuto").onchange = async () => { if (!S) return; S.autoNext = $("swAuto").checked; await saveSession(); };
function varSettingChanged(on) {   // case de la partie et case des réglages restent synchronisées
  S.cfg.playVariations = on; $("swVar").checked = on; $("sVar").checked = on;
  if (st && st.state === "play" && !st.tries.length && st.idx === 0) openProblem(st.x, true);
  else toast(on ? "Variantes activées dès le prochain problème." : "Variantes désactivées dès le prochain problème.");
}
$("swVar").onchange = async () => { if (!S) return; varSettingChanged($("swVar").checked); await saveSession(); };
$("swFlip").onchange = () => st && render();
document.addEventListener("keydown", e => {
  if (!S || $("train").hidden || !$("review").hidden || !$("runDlg").hidden || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  if (st && st.varWait) return;
  if (e.key === "ArrowRight") goNext(); else if (e.key === "ArrowLeft") goPrev();
});

/* ================= signalement d'un problème ================= */
function updFlagBtn() {
  const f = st && FLAGS[st.x.number], b = $("btnFlag");
  b.textContent = f ? "⚑ Signalé" : "⚑ Signaler"; b.classList.toggle("flagged", !!f);
  b.title = f ? "Signalé" + (f.note ? " : " + f.note : "") + " — clique pour retirer le signalement" : "Signaler un problème (diagramme, solution, énoncé…)";
}
async function saveFlags() { await DB.put("meta", { id: "flags:" + B.id, flags: FLAGS }); }
$("btnFlag").onclick = async () => {
  if (!st) return; const n = st.x.number;
  if (FLAGS[n]) { delete FLAGS[n]; toast("Signalement retiré"); }
  else {
    const note = prompt("Qu'est-ce qui ne va pas ? (facultatif : diagramme, solution, énoncé…)", "");
    if (note === null) return;
    FLAGS[n] = { ts: Date.now(), note: note.trim() }; toast("Problème signalé ⚑");
  }
  await saveFlags(); resetCaches(); updFlagBtn(); updateInfo(); refreshStats();
};
function download(name, obj) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 1)], { type: "application/json" }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
$("btnExportFlags").onclick = () => {
  const m = byNum(), list = Object.entries(FLAGS).map(([n, f]) => { const p = m.get(+n) || {};
    return { number: +n, note: f.note, ts: f.ts, theme: p.theme, name: p.name, fen: p.fen, solution_san: p.san }; });
  if (!list.length) return toast("Aucun problème signalé.");
  download(`signalements-${B.title.replace(/\W+/g, "_").slice(0, 30)}.json`, { format: "chess-trainer-flags", version: 1, bookId: B.id, bookTitle: B.title, flags: list });
};

/* ================= modifier la solution ================= */
const startNumber = x => parseInt(x.fen.trim().split(/\s+/)[5], 10) || 1;
function fmtLine(sans, blackFirst, number) {
  let out = [], w = !blackFirst, n = number;
  sans.forEach((s, i) => { if (w) out.push(`${n}.${s}`); else if (i === 0) out.push(`${n}...${s}`); else out.push(s); if (!w) n++; w = !w; });
  return out.join(" ");
}
function treeLeaves(tree, blackFirst, number) {
  const out = [];
  (function dfs(nodes, path) { for (const nd of nodes) { const p = [...path, nd.san + (nd.bad ? "?" : "")]; if (nd.next && nd.next.length) dfs(nd.next, p); else out.push(fmtLine(p, blackFirst, number)); } })(tree, []);
  return out;
}
const mainOf = tree => { const out = []; for (let n = tree.find(k => !k.bad) || tree[0]; n; n = n.next.find(k => !k.bad) || n.next[0]) out.push(n.san); return out; };
function insertPath(tree, sans) {
  let nodes = tree;
  for (const sn of sans) { let k = nodes.find(n => n.san === sn); if (!k) { k = { san: sn, next: [] }; nodes.push(k); } nodes = k.next; }
}
const chainTree = plies => { const root = []; insertPath(root, plies); return root; };
function parseEditText(x, text) {
  const special = /O-O|0-0/.test(text); setSpecial(special, null);
  const board = boardFromFen(x.fen), white0 = x.fen.split(/\s+/)[1] !== "b";
  const tree = [], errors = [], lines = []; let count = 0;
  text.split(/\n+/).map(l => l.trim()).filter(Boolean).forEach((line, li) => {
    let b = board, w = white0, nodes = tree; const sans = [];
    const toks = line.replace(/(\d+)\s*(\.\.\.|…|\.)\s*/g, " ").replace(/[()\[\]]/g, " ").split(/\s+/).filter(Boolean);
    for (const t of toks) {
      const bad = t.includes("?") && !t.includes("!");
      const c = t.replace(/[!?]+/g, "").replace(/^0-0-0/, "O-O-O").replace(/^0-0/, "O-O");
      if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(c)) break;
      const m = moveFromSan(b, w, c);
      if (!m) { errors.push(`Ligne ${li + 1} : « ${t} » n'est pas un coup légal à cet endroit.`); break; }
      const sn = sanOf(b, m, w); sans.push(sn); count++;
      let k = nodes.find(n => n.san === sn);
      if (!k) { k = { san: sn, next: [] }; if (m.ep) k.ep = true; nodes.push(k); }
      if (bad) k.bad = true;
      nodes = k.next; b = applyMove(b, m); w = !w;
    }
  });
  const bf = !white0, num = startNumber(x);
  return { tree, errors, count, lines: treeLeaves(tree, bf, num) };
}
async function saveEdits() { await DB.put("meta", { id: "edits:" + B.id, edits: B.edits }); }
function storeEdit(x, tree) {
  const bf = x.fen.split(/\s+/)[1] === "b", lines = treeLeaves(tree, bf, startNumber(x));
  const e = { tree, plies: mainOf(tree), san: lines[0] || "", lines, ts: Date.now() };
  applyEdit(x, e); B.edits[x.number] = e; return saveEdits();
}
function editCheck() {
  const r = parseEditText(st.x, $("editText").value), info = $("editInfo");
  setSpecial(st.special, st.ep);
  if (r.errors.length) { info.className = "bad"; info.textContent = r.errors.join(" "); }
  else if (!r.tree.length) { info.className = "bad"; info.textContent = "Aucun coup lu."; }
  else { info.className = "good"; info.textContent = `${r.lines.length} ligne(s), ${r.count} coup(s) valides. Ligne principale : ${r.lines[0]}`; }
  return r;
}
$("btnEdit").onclick = () => {
  if (!st) return; const x = st.x;
  $("editText").value = (x.lines && x.lines.length ? x.lines : (x.san ? [x.san] : [])).join("\n");
  editCheck(); $("editDlg").hidden = false;
};
$("editText").oninput = editCheck;
$("editCancel").onclick = () => { $("editDlg").hidden = true; };
$("editDlg").addEventListener("click", e => { if (e.target === $("editDlg")) $("editDlg").hidden = true; });
$("editSave").onclick = async () => {
  const r = editCheck(); if (r.errors.length || !r.tree.length) return;
  const x = st.x; await storeEdit(x, r.tree); $("editDlg").hidden = true;
  toast("Solution enregistrée dans ce navigateur"); openProblem(x, true);
};
$("editReset").onclick = async () => {
  const x = st.x;
  if (!x._orig) return toast("Cette solution n'a pas été modifiée.");
  Object.assign(x, x._orig); x.edited = false; delete B.edits[x.number]; await saveEdits();
  $("editDlg").hidden = true; toast("Solution d'origine rétablie"); openProblem(x, true);
};
$("btnAltAdd").onclick = async () => {        // ajoute le coup validé par Stockfish comme autre solution
  if (!st) return; const x = st.x;
  const tree = x.tree ? JSON.parse(JSON.stringify(x.tree)) : chainTree(x.plies);
  insertPath(tree, st.sanPath);
  await storeEdit(x, tree); $("altBox").hidden = true; toast("Coup ajouté à la solution (enregistré dans ce navigateur)");
};
$("btnExportEdits").onclick = () => {
  const edits = Object.entries(B.edits).map(([n, e]) => ({ number: +n, solution_tree: e.tree, solution_plies: e.plies, solution_san: e.san, solution_lines: e.lines }));
  if (!edits.length) return toast("Aucune solution modifiée dans cette série.");
  download(`corrections-${B.title.replace(/\W+/g, "_").slice(0, 30)}.json`, { format: "chess-trainer-edits", version: 1, bookId: B.id, bookTitle: B.title, edits });
};

/* ================= liste des ratés / enregistrés (run en cours) ================= */
function reviewRows() {
  const run = R(), saved = new Set(S.saved), m = byNum();
  const seen = Object.keys(run.state).map(Number), failed = seen.filter(n => run.state[n].r === 0);
  let nums;
  if (revTab === "failed") nums = failed;
  else if (revTab === "saved") nums = [...saved];
  else if (revTab === "both") nums = [...new Set([...failed, ...saved])];
  else if (revTab === "flagged") nums = Object.keys(FLAGS).map(Number);
  else nums = seen;
  return nums.filter(n => m.has(n)).sort((a, b) => a - b).map(n => ({ x: m.get(n), s: run.state[n], star: saved.has(n) }));
}
function renderReview() {
  const run = R();
  $("revTitle").textContent = `Problèmes à revoir — ${run.kind === "main" ? "run principal" : run.name}`;
  document.querySelectorAll("#revTabs button").forEach(b => b.classList.toggle("primary", b.dataset.tab === revTab));
  const rows = reviewRows();
  $("revList").innerHTML = rows.length ? rows.map(({ x, s, star }) => {
    const when = s ? new Date(s.ts).toLocaleDateString("fr-FR") : "—";
    const res = s ? (s.r ? (s.alt ? '<span class="altm">réussi ≈ (autre coup validé par Stockfish)</span>' : '<span class="okm">réussi</span>') : '<span class="ko">raté</span>') : "pas encore joué dans ce run";
    const fl = FLAGS[x.number];
    return `<div class="item" data-n="${x.number}">
      <div class="t"><b>n° ${esc(x.number)} · ${esc(x.theme || "—")}</b>${esc(x.name || "")}${fl ? `<span class="tag red">⚑ ${esc(fl.note || "signalé")}</span>` : ""}${x.edited ? '<span class="tag blue">solution modifiée</span>' : ""}
        <span class="muted">${res} · ${when}${s && s.t && s.t.length ? ` · essai : <span class="try">${triesHTML(s.t)}</span>` : ""}</span></div>
      <div class="row"><button class="primary" data-act="play">Jouer</button><button data-act="star">${star ? "★" : "☆"}</button>${fl ? '<button data-act="unflag" title="Retirer le signalement">⚑✕</button>' : ""}</div></div>`;
  }).join("") : '<p class="muted">Rien ici pour l’instant.</p>';
  $("revNote").textContent = `${rows.length} problème(s)`;
  $("btnReplayList").disabled = !rows.length || revTab === "seen" || revTab === "flagged";
}
$("btnReview").onclick = () => { renderReview(); $("review").hidden = false; };
$("btnReviewClose").onclick = () => { $("review").hidden = true; };
$("review").addEventListener("click", e => { if (e.target === $("review")) $("review").hidden = true; });
$("revTabs").addEventListener("click", e => { const b = e.target.closest("button[data-tab]"); if (b) { revTab = b.dataset.tab; renderReview(); } });
$("revList").addEventListener("click", async e => {
  const btn = e.target.closest("button[data-act]"); if (!btn) return;
  const n = +btn.closest(".item").dataset.n;
  if (btn.dataset.act === "unflag") { delete FLAGS[n]; await saveFlags(); resetCaches(); refreshStats(); renderReview(); if (st) { updFlagBtn(); updateInfo(); } }
  else if (btn.dataset.act === "play") { $("review").hidden = true; openProblem(byNum().get(n)); }
  else {
    const i = S.saved.indexOf(n); if (i >= 0) S.saved.splice(i, 1); else S.saved.push(n);
    refreshStats(); renderReview(); await saveSession();
  }
});
$("btnReplayList").onclick = () => {          // « Rejouer cette liste » = nouveau sous-run avec ces problèmes
  const type = { failed: "failed", saved: "saved", both: "both" }[revTab];
  if (type) { $("review").hidden = true; openRunDialog(type); }
};

/* ================= démarrage ================= */
(async function start() {
  try { await loadAll(); } catch (e) { showNotice("Erreur de stockage local : " + e.message); }
  await renderHome();
})();
})();
