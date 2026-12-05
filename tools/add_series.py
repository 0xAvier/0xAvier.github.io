#!/usr/bin/env python3
"""Ajoute une série de problèmes au site.

    python tools/add_series.py all_problems.json "1001 Chess Exercises for Beginners"

Copie le JSON dans books/ et l'enregistre (avec son titre) dans books/index.json.
Ensuite : git add books && git commit && git push  ->  le site est à jour.
"""
import json, os, re, shutil, sys
if len(sys.argv) != 3:
    sys.exit(__doc__)
src, title = sys.argv[1], sys.argv[2].strip()
if not title:
    sys.exit("Le titre est obligatoire.")
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "books")
data = json.load(open(src, encoding="utf-8"))
probs = data["problems"] if isinstance(data, dict) else data
if not isinstance(probs, list) or not all(isinstance(p, dict) and "fen" in p for p in probs):
    sys.exit("JSON invalide : liste de problèmes avec au moins un champ 'fen' attendue.")
slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-") or "serie"
fname = slug + ".json"
shutil.copyfile(src, os.path.join(root, fname))
idx_path = os.path.join(root, "index.json")
idx = json.load(open(idx_path, encoding="utf-8")) if os.path.exists(idx_path) else []
replaced = any(b["id"] == slug for b in idx)
idx = [b for b in idx if b["id"] != slug]
idx.append({"id": slug, "title": title, "file": fname})
json.dump(idx, open(idx_path, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
print(f"{len(probs)} problèmes {'(série existante REMPLACÉE)' if replaced else 'ajoutés'} : books/{fname} ('{title}')")
