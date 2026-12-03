/* Stockage 100 % local au navigateur : IndexedDB, avec repli sur localStorage si indisponible. */
const DB = (() => {
  const STORES = ["sessions", "books", "meta"];
  let dbp = null, useLS = false;
  function open() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      if (!window.indexedDB) return rej(new Error("no idb"));
      const r = indexedDB.open("chess-trainer", 1);
      r.onupgradeneeded = () => STORES.forEach(s => r.result.createObjectStore(s, { keyPath: "id" }));
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }).catch(() => { useLS = true; return null; });
    return dbp;
  }
  const lsKey = (s, id) => `ct:${s}:${id}`;
  function lsAll(s) {
    const out = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k.startsWith(`ct:${s}:`)) { try { out.push(JSON.parse(localStorage.getItem(k))); } catch (e) {} }
    }
    return out;
  }
  async function run(store, mode, fn) {
    const d = await open();
    if (!d) return null;
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode), o = t.objectStore(store), r = fn(o);
      t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error);
    });
  }
  return {
    async all(s) { await open(); return useLS ? lsAll(s) : (await run(s, "readonly", o => o.getAll())) || []; },
    async get(s, id) { await open(); if (useLS) { const v = localStorage.getItem(lsKey(s, id)); return v ? JSON.parse(v) : null; } return run(s, "readonly", o => o.get(id)); },
    async put(s, v) { await open(); if (useLS) { localStorage.setItem(lsKey(s, v.id), JSON.stringify(v)); return; } return run(s, "readwrite", o => o.put(v)); },
    async del(s, id) { await open(); if (useLS) { localStorage.removeItem(lsKey(s, id)); return; } return run(s, "readwrite", o => o.delete(id)); },
    get fallback() { return useLS; }
  };
})();
