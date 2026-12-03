#!/usr/bin/env python3
"""
Parse TOUT le livre « 1001 Chess Exercises for Beginners » : diagrammes + solutions -> un seul JSON.

    python parse_book.py LIVRE.pdf -o all_problems.json
    python parse_book.py LIVRE.pdf -o test.json --pages 10-11      # test rapide (solutions incluses)

Par problème : pdf_page, book_page, number, fen, name, theme, fen_valid, fen_min_confidence, fen_source,
number_source, solution_raw, solution_san, solution_plies, solution_status.

solution_status : ok | ambiguous (une pièce déduite faute de glyphe lisible) | partial (parsing arrêté
avant la fin) | unparsed | missing_piece (chapitre « The missing piece », pièce à ajouter).
"""
import argparse, json, os, sys
from multiprocessing import Pool
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import parse_page as PP
import solutions as S

def _work(args):
    pdf, page = args
    return PP.parse_page(pdf, page)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pdf"); ap.add_argument("-o", "--out", default="all_problems.json")
    ap.add_argument("--pages", default="6-105", help="pages PDF des problèmes (défaut 6-105)")
    ap.add_argument("--solutions", default="106-124", help="pages PDF des solutions (défaut 106-124)")
    ap.add_argument("--jobs", type=int, default=os.cpu_count() or 1)
    ap.add_argument("--no-solutions", action="store_true")
    a = ap.parse_args()
    pages = list(PP.page_range(a.pages))
    with Pool(a.jobs) as pool:
        res = pool.map(_work, [(a.pdf, p) for p in pages])
    problems, prev = [], None
    for items in res:                                   # n° de page imprimé : doit croître
        for it in items:
            if prev is not None and not (prev <= it["book_page"] <= prev + 3): it["book_page"] = prev + 1
        if items: prev = items[0]["book_page"]
        problems += items
    problems.sort(key=lambda x: x["number"])
    if not a.no_solutions:
        s0, s1 = (int(v) for v in a.solutions.split("-"))
        entries = S.extract_entries(a.pdf, s0, s1)
        S.solve_all(problems, entries)
    json.dump(problems, open(a.out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(f"{len(problems)} problèmes -> {a.out}")

if __name__ == "__main__":
    main()
