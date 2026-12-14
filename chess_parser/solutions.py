"""
solutions.py — extraction et résolution des solutions de « 1001 Chess Exercises for Beginners ».

Le PDF a une couche texte où les figurines (♖♘♗♕♔) sont illisibles (« l"i: », « tt:l », « \\W »...), mais les
cases et les marques (x + # !) sont lisibles. On retrouve donc la pièce jouée avec un petit moteur d'échecs
(coups légaux, échec, mat) appliqué au FEN du problème, avec retour arrière sur les cas ambigus.
"""
import re, json, subprocess, collections

"""Mini moteur d'échecs : coups légaux, échec/mat, SAN. (Sans roque ni prise en passant : le FEN du livre n'en donne pas.)"""
FILES = "abcdefgh"
def sq_name(i): return FILES[i % 8] + str(8 - i // 8)
def sq_index(n): return (8 - int(n[1])) * 8 + FILES.index(n[0])
KN = [(1,2),(2,1),(-1,2),(-2,1),(1,-2),(2,-1),(-1,-2),(-2,-1)]
KG = [(1,1),(1,0),(1,-1),(0,1),(0,-1),(-1,1),(-1,0),(-1,-1)]
BD = [(1,1),(1,-1),(-1,1),(-1,-1)]; RD = [(1,0),(-1,0),(0,1),(0,-1)]

def board_from_fen(fen):
    rows = fen.split()[0].split("/"); b = []
    for r in rows:
        for ch in r:
            b += ["."] * int(ch) if ch.isdigit() else [ch]
    return b
def is_white(p): return p.isupper()

def attacked(b, sq, by_white):
    r, c = divmod(sq, 8)
    pr = r + 1 if by_white else r - 1          # un pion blanc attaque vers le haut (r diminue) ; il se trouve en r+1
    for dc in (-1, 1):
        if 0 <= pr < 8 and 0 <= c + dc < 8 and b[pr*8+c+dc] == ("P" if by_white else "p"): return True
    for dr, dc in KN:
        rr, cc = r+dr, c+dc
        if 0 <= rr < 8 and 0 <= cc < 8 and b[rr*8+cc] == ("N" if by_white else "n"): return True
    for dr, dc in KG:
        rr, cc = r+dr, c+dc
        if 0 <= rr < 8 and 0 <= cc < 8 and b[rr*8+cc] == ("K" if by_white else "k"): return True
    for dirs, ps in ((BD, "BQ"), (RD, "RQ")):
        for dr, dc in dirs:
            rr, cc = r+dr, c+dc
            while 0 <= rr < 8 and 0 <= cc < 8:
                p = b[rr*8+cc]
                if p != ".":
                    if p.upper() in ps and is_white(p) == by_white: return True
                    break
                rr += dr; cc += dc
    return False

def pseudo(b, white):
    out = []
    for i, p in enumerate(b):
        if p == "." or is_white(p) != white: continue
        r, c = divmod(i, 8); t = p.upper()
        if t == "P":
            d = -1 if white else 1; start = 6 if white else 1; last = 0 if white else 7
            rr = r + d
            if 0 <= rr < 8:
                if b[rr*8+c] == ".":
                    tos = [(rr*8+c)]
                    if r == start and b[(r+2*d)*8+c] == ".": tos.append((r+2*d)*8+c)
                    for t_ in tos:
                        if t_ // 8 == last:
                            for pr in "QRBN": out.append((i, t_, pr))
                        else: out.append((i, t_, None))
                for dc in (-1, 1):
                    if 0 <= c+dc < 8:
                        t_ = rr*8+c+dc; q = b[t_]
                        if q != "." and is_white(q) != white:
                            if rr == last:
                                for pr in "QRBN": out.append((i, t_, pr))
                            else: out.append((i, t_, None))
        elif t in "NK":
            for dr, dc in (KN if t == "N" else KG):
                rr, cc = r+dr, c+dc
                if 0 <= rr < 8 and 0 <= cc < 8:
                    q = b[rr*8+cc]
                    if q == "." or is_white(q) != white: out.append((i, rr*8+cc, None))
        else:
            dirs = BD if t == "B" else RD if t == "R" else BD + RD
            for dr, dc in dirs:
                rr, cc = r+dr, c+dc
                while 0 <= rr < 8 and 0 <= cc < 8:
                    q = b[rr*8+cc]
                    if q == ".": out.append((i, rr*8+cc, None))
                    else:
                        if is_white(q) != white: out.append((i, rr*8+cc, None))
                        break
                    rr += dr; cc += dc
    return out

def apply(b, mv):
    f, t, pr = mv; nb = list(b); p = nb[f]; nb[f] = "."
    nb[t] = (pr if p.isupper() else pr.lower()) if pr else p
    return nb
def king_sq(b, white): 
    k = "K" if white else "k"
    return b.index(k) if k in b else -1
def in_check(b, white):
    k = king_sq(b, white); return k >= 0 and attacked(b, k, not white)
def legal(b, white): return [m for m in pseudo(b, white) if not in_check(apply(b, m), white)]
def gives_check(b, mv, white): return in_check(apply(b, mv), not white)
def is_mate(b, white):   # le camp 'white' est-il mat ?
    return in_check(b, white) and not legal(b, white)

def san(b, mv, white):
    f, t, pr = mv; p = b[f].upper(); cap = b[t] != "."
    if p == "P":
        s = (FILES[f % 8] + "x" if cap else "") + sq_name(t) + ("=" + pr if pr else "")
    else:
        others = [m for m in legal(b, white) if m[1] == t and b[m[0]] == b[f] and m[0] != f]
        dis = ""
        if others:
            if all(m[0] % 8 != f % 8 for m in others): dis = FILES[f % 8]
            elif all(m[0] // 8 != f // 8 for m in others): dis = str(8 - f // 8)
            else: dis = sq_name(f)
        s = p + dis + ("x" if cap else "") + sq_name(t)
    nb = apply(b, mv)
    if gives_check(b, mv, white): s += "#" if is_mate(nb, not white) else "+"
    return s


# ------------------------------------------------------------------ résolution des coups
import re, json, collections

def normalize(t):
    t = t.replace("\u00ad", "").replace("­ ", "").replace("­", "")
    t = re.sub(r"([a-h])\s*\?", r"\g<1>7", t)            # g? -> g7
    t = re.sub(r"([a-h])S(?![A-Za-z])", r"\g<1>5", t)     # gS -> g5
    t = re.sub(r"([a-h])\s+([1-8])(?![0-9])", r"\1\2", t)      # 'h 1' -> 'h1'
    t = re.sub(r"(\d)\s*\.\s*\.\s*\.", r"\1...", t)       # '1 . . .' -> '1...'
    t = re.sub(r"(?<![\d.])\.\s*\.\s*\.", " ... ", t)        # '. . .' sans numéro
    t = re.sub(r"(\d)\s+\.", r"\1.", t)                   # '2 .' -> '2.'
    return t

def strip_variations(t):
    out, depth = [], 0
    for ch in t:
        if ch in "[(": depth += 1; out.append(" ") if depth == 1 else None; continue
        if ch in "])":
            depth = max(0, depth - 1); continue
        if depth == 0: out.append(ch)
    return "".join(out)

TOK = re.compile(r"(?:(\d+)(\.\.\.|\.))?(\S+)")
SQ = re.compile(r"[a-h][1-8]")

def tokens(t):
    """Découpe la ligne principale en (marqueur, texte) ; le marqueur est 'N.' ou 'N...' ou None."""
    out = []
    for raw in t.split():
        m = re.match(r"^(\d*)(\.\.\.|\.)(.*)$", raw)
        if m: out.append(((m.group(1), m.group(2)), m.group(3)))
        elif re.fullmatch(r"\d*\.\.\.|\d+\.", raw): out.append(((raw.rstrip('.'), '...' if raw.endswith('...') else '.'), ""))
        else: out.append((None, raw))
    # fusionne un marqueur isolé avec le token suivant
    res = []; i = 0
    while i < len(out):
        mk, tx = out[i]
        if mk and tx == "" and i + 1 < len(out) and out[i+1][0] is None:
            res.append((mk, out[i+1][1])); i += 2
        else: res.append((mk, tx)); i += 1
    return res

def analyse(tx):
    m = SQ.search(tx)
    if not m: return None
    pre, post = tx[:m.start()], tx[m.end():]
    cap = pre.endswith("x")
    pre_core = pre[:-1] if cap else pre
    pawn_file = None
    pawnish = False
    if pre_core == "": pawnish = True
    elif re.fullmatch(r"[a-h]", pre_core) and cap: pawnish = True; pawn_file = pre_core
    return dict(sq=sq_index(m.group(0)), cap=cap, pawnish=pawnish, pawn_file=pawn_file,
                glyph=pre_core, chk="+" in post or "+" in pre, mate="#" in post,
                promo=bool(re.sub(r"[+#!?]", "", post)), promo_glyph=re.sub(r"[+#!?]+", "", post).strip(),
                bad=("?" in post and "!" not in post))

def _candidates_exact(b, white, a, glyphmap=None):
    ms = [m for m in legal(b, white) if m[1] == a["sq"]]
    def piece(m): return b[m[0]].upper()
    c = []
    if a["pawnish"]:
        c = [m for m in ms if piece(m) == "P"]
        if a["pawn_file"]: c = [m for m in c if FILES[m[0] % 8] == a["pawn_file"]]
        if not c and not a["pawn_file"]: c = [m for m in ms if piece(m) != "P"]   # glyphe perdu
    else:
        c = [m for m in ms if piece(m) != "P"] or [m for m in ms if piece(m) == "P" and m[2]]
    if a["cap"]: c = [m for m in c if b[m[1]] != "."] or c
    if a["mate"]: c = [m for m in c if is_mate(apply(b, m), not white) and gives_check(b, m, white)]
    elif a["chk"]: c = [m for m in c if gives_check(b, m, white)]
    # promotion : pièce décodée à partir du symbole ; symbole présent mais illisible -> on garde tous les choix
    # (échec / mat / suite de la ligne trancheront) ; aucun symbole -> dame par défaut
    promos = [m for m in c if m[2]]
    if promos:
        pp = a.get("promo_piece")
        if pp: c = [m for m in c if m[2] == pp] or c
        elif not a["promo"]: c = [m for m in c if not m[2] or m[2] == "Q"]
    return c

def candidates(b, white, a, glyphmap=None):
    c = _candidates_exact(b, white, a, glyphmap)
    if c or not (a["pawn_file"] and a["cap"]): return c
    # prise de pion dont la rangée est mal lue par l'OCR (ex. « gxf6 » pour « gxf4 ») : si une seule prise de pion
    # légale va de cette colonne vers cette colonne, on la retient.
    tf = a["sq"] % 8
    alt = [m for m in legal(b, white) if b[m[0]].upper() == "P" and FILES[m[0] % 8] == a["pawn_file"]
           and m[1] % 8 == tf and b[m[1]] != "."]
    if a["mate"]: alt = [m for m in alt if is_mate(apply(b, m), not white) and gives_check(b, m, white)]
    elif a["chk"]: alt = [m for m in alt if gives_check(b, m, white)]
    return alt if len(alt) == 1 else []

def fallback(b, white, tx):
    """Case d'arrivée illisible (lettre de colonne perdue) : on s'appuie sur la rangée et le mat/échec."""
    m = re.search(r"([1-8])\s*([+#])", tx)
    if not m: return None
    rank = int(m.group(1)); mate = m.group(2) == "#"
    c = [mv for mv in legal(b, white) if 8 - mv[1] // 8 == rank and gives_check(b, mv, white)
         and (not mate or is_mate(apply(b, mv), not white))]
    return c[0] if len(c) == 1 else None

STOP = {"a","an","and","the","on","is","it","or","to","of","in","by","with","but","not","no","can","if","as","at","he","be",
        "so","his","her","for","are","was","all","one","two","move","mate","wins","win","only","also","then","too","now"}

def merge_glyphs(toks):
    """Un glyphe de pièce isolé ('ill', 'tt:l'...) est recollé à la case qui suit."""
    out = []; pend = ""; pmk = None
    for mk, tx in toks:
        if tx.startswith("\0"):                      # sentinelle d'un groupe entre crochets
            if pend: out.append((None, pend))
            pend = ""; pmk = None; out.append((mk, tx)); continue
        if mk is not None and tx and not SQ.search(tx) and len(tx) <= 5 and tx.lower() not in STOP and not re.fullmatch(r"[A-Za-z]{4,}", tx):
            pmk, pend = mk, pend + tx; continue
        if pmk is not None and mk is None and SQ.search(tx):
            mk, tx, pmk, pend = pmk, pend + tx, None, ""
        if mk is None and not SQ.search(tx) and len(tx) <= 5 and tx.lower() not in STOP and not re.fullmatch(r"[A-Za-z]{4,}", tx):
            pend += tx; continue
        if pend and mk is None and SQ.search(tx): tx = pend + tx
        elif pend: out.append((None, pend))
        pend = ""
        out.append((mk, tx))
    return out

def side_from_text(text):
    t = normalize(text)
    m = re.search(r"(\d+)(\.\.\.|\.)", t)
    if not m: return None
    return "b" if m.group(2) == "..." else "w"

def split_groups(text):
    """Découpe le texte en parties de premier niveau : ('t', texte, None) ou ('v', contenu, '[' ou '(')."""
    parts, depth, buf, opener = [], 0, "", None
    for ch in text:
        if ch in "[(":
            if depth == 0:
                parts.append(("t", buf, None)); buf = ""; opener = ch
            else: buf += ch
            depth += 1
        elif ch in "])":
            if depth == 0: continue                      # fermeture orpheline (OCR)
            depth -= 1
            if depth == 0: parts.append(("v", buf, opener)); buf = ""
            else: buf += ch
        else: buf += ch
    parts.append(("v", buf, opener) if depth > 0 else ("t", buf, None))
    return parts

PROMO_END = re.compile(r"^(?:[a-h]x)?[a-h][18][+#!?]*$")

def join_promo_glyphs(toks):
    """« h8 1"\\ » : symbole de la pièce de promotion isolé après un coup de pion en dernière rangée."""
    out, i = [], 0
    while i < len(toks):
        mk, tx = toks[i]
        nxt = toks[i + 1] if i + 1 < len(toks) else None
        if (not tx.startswith("\0") and PROMO_END.match(tx) and nxt and nxt[0] is None and not nxt[1].startswith("\0")
                and len(nxt[1]) <= 6 and not SQ.search(nxt[1]) and nxt[1].lower() not in STOP
                and not re.fullmatch(r"[A-Za-z]{4,}", nxt[1]) and not re.fullmatch(r"[\W_]*", nxt[1])):
            after = toks[i + 2] if i + 2 < len(toks) else None
            if not (after and after[0] is None and re.match(r"^[a-h]x?[a-h]?[1-8]", after[1])):   # sinon : symbole du coup suivant
                out.append((mk, tx + nxt[1])); i += 2; continue
        out.append((mk, tx)); i += 1
    return out

def _decode_promo(g, glyphmap):
    """Pièce de promotion d'après le symbole (lettre explicite, symbole déjà appris, ou le plus proche connu)."""
    g = (g or "").lstrip("=").strip()
    if not g: return None
    if re.fullmatch(r"[QRBN]", g): return g
    if g in glyphmap: return glyphmap[g]
    import difflib
    close = difflib.get_close_matches(g, list(glyphmap), n=1, cutoff=0.7)
    return glyphmap[close[0]] if close else None

def _build_tokens(text):
    """Jetons de la ligne principale ; chaque groupe [..] devient une sentinelle '\\0V<i>'."""
    toks, groups = [], []
    for kind, content, opener in split_groups(normalize(text)):
        if kind == "t": toks += tokens(content)
        else:
            groups.append((content, opener)); toks.append((None, f"\0V{len(groups) - 1}"))
    return join_promo_glyphs(merge_glyphs(toks)), groups

def _run(b0, white0, toks, glyphmap, prev_ok0=False):
    """Résout la suite de coups ; renvoie ([(san, pièce, glyphe, unique, index_jeton)], arrêt)."""
    def go(i, b, white, prev_ok):
        while i < len(toks):
            mk, tx = toks[i]
            if tx.startswith("\0"): i += 1; continue        # groupe entre crochets : traité à part
            a = analyse(tx)
            if a is not None and a["promo"]: a["promo_piece"] = _decode_promo(a["promo_glyph"], glyphmap)
            if a is None:
                fb = fallback(b, white, tx) if (mk is not None or prev_ok) else None
                if fb is None: prev_ok = False; i += 1; continue
                rest, stop = go(i + 1, apply(b, fb), not white, True)
                return [(san(b, fb, white), b[fb[0]].upper(), "", True, i, [], False)] + rest, stop
            if mk is None and not prev_ok: i += 1; continue
            c = candidates(b, white, a)
            if not c:
                if mk is not None or prev_ok: return [], f"aucun coup légal vers {sq_name(a['sq'])}"
                prev_ok = False; i += 1; continue
            if len(c) > 1 and a["glyph"] in glyphmap:
                pref = [m for m in c if b[m[0]].upper() == glyphmap[a["glyph"]]]
                if pref: c = pref + [m for m in c if m not in pref]
            by_map = len(c) > 1 and a["glyph"] in glyphmap and any(b[m[0]].upper() == glyphmap[a["glyph"]] for m in c)
            results = []
            for mv in (c if len(c) <= 4 else c[:4]):
                rest, stop = go(i + 1, apply(b, mv), not white, True)
                results.append(((stop is None, len(rest)), mv, rest, stop))
                if len(c) == 1: break
            top = max(r[0] for r in results)
            tied = [r for r in results if r[0] == top]
            _, mv, rest, stop = tied[0]
            # coup unique, ou départagé par le glyphe appris, ou par la suite de la ligne (les autres pièces ne mènent nulle part)
            uniq = len(c) == 1 or by_map or len(tied) == 1
            alts = [] if uniq else [san(b, r[1], white) for r in tied[1:]]
            return [(san(b, mv, white), b[mv[0]].upper() if not a["pawnish"] else "P", a["glyph"], uniq, i, alts, bool(a.get("bad")))] + rest, stop
        return [], None
    return go(0, b0, white0, prev_ok0)

def _replay(b0, white0, plies):
    states = [(b0, white0)]; b, w = b0, white0
    for p in plies:
        for m in legal(b, w):
            if san(b, m, w) == p[0]: b = apply(b, m); w = not w; break
        states.append((b, w))
    return states

def resolve(fen, text, glyphmap=None):
    """Ligne principale seule (variantes entre crochets ignorées)."""
    b0 = board_from_fen(fen); white0 = fen.split()[1] == "w"
    toks, _ = _build_tokens(text)
    plies, stop = _run(b0, white0, toks, glyphmap or {})
    b, white = _replay(b0, white0, plies)[-1]
    return plies, any(not p[3] for p in plies), stop, b, white

def _marker_abs(mk):
    """Numéro de demi-coup absolu d'un marqueur : '3.' -> 4, '3...' -> 5 ; None si le numéro est illisible."""
    return 2 * (int(mk[0]) - 1) + (1 if mk[1] == "..." else 0) if mk[0] else None

def _split_segments(toks):
    """Découpe aux marqueurs qui reviennent en arrière : « 1.Td6 1...Cxd6 2.Fe3#, or 1...gxf6 2.Tc6# »
    -> une variante « or 1...gxf6 » qui remplace le coup 1. Renvoie [(k_relatif, jetons)]."""
    segs, cur, seg_k, a0, cursor, adj = [], [], 0, None, None, False
    for mk, tx in toks:
        if tx.startswith("\0"): cur.append((mk, tx)); continue
        has_sq = bool(SQ.search(tx))
        if mk is not None:
            a = _marker_abs(mk)
            if a is not None:
                if a0 is None: a0 = a
                k = a - a0
                if cursor is not None and k < cursor and cur:           # retour en arrière = variante
                    segs.append((seg_k, cur)); cur = []; seg_k = k
                cursor = k + (1 if has_sq else 0)
            adj = has_sq
        elif has_sq and adj and cursor is not None: cursor += 1         # coup noir sans marqueur
        elif has_sq: adj = False                                        # case citée dans un commentaire
        elif not re.fullmatch(r"[\W_]*", tx): adj = False              # mot du commentaire
        cur.append((mk, tx))
    segs.append((seg_k, cur))
    return segs

def _attach_groups(line, groups, glyphmap, depth):
    """Variantes entre crochets d'une ligne : elles remplacent le dernier coup lu avant le crochet."""
    toks = line["toks"]
    for gi, (content, opener) in enumerate(groups):
        pos = next((j for j, (_, tx) in enumerate(toks) if tx == f"\0V{gi}"), None)
        if pos is None: continue
        ks = [k for k, p in enumerate(line["plies"]) if p[4] < pos]
        if not ks: continue
        for piece in content.split(";"):                 # plusieurs variantes dans un même crochet
            k = ks[-1]; sd = side_from_text(piece)
            if sd and (line["states"][k][1] != (sd == "w")):
                if k >= 1 and line["states"][k - 1][1] == (sd == "w"): k -= 1
                else: continue
            alt = line_with_variations(line["states"][k][0], line["states"][k][1], piece, glyphmap, opener == "[", depth + 1)
            if alt[0]: line["alts"].append((k, alt))

def _as_tuple(L):
    return (L["plies"], [(rel, _as_tuple(l) if isinstance(l, dict) else l) for rel, l in L["alts"]], L["stop"])

def line_with_variations(b0, white0, text, glyphmap, first_free=False, depth=0):
    """Ligne + variantes : (plies, [(k, (plies, alts, stop))], stop). Une variante remplace le coup k
    (elle part de la position AVANT ce coup). Variantes = [crochets] ou « , or 1...gxf6 ... » (marqueur qui recule)."""
    toks, groups = _build_tokens(text)
    full_plies, full_stop = _run(b0, white0, toks, glyphmap, first_free)
    segs = _split_segments(toks)
    main = None
    if len(segs) > 1:
        p0, s0 = _run(b0, white0, segs[0][1], glyphmap, first_free)
        # on ne retient le découpage que s'il donne une ligne principale au moins aussi bonne que la lecture continue
        if (s0 is None, len(p0)) >= (full_stop is None, len(full_plies)) and p0:
            main = {"start": segs[0][0], "plies": p0, "toks": segs[0][1], "stop": s0, "alts": []}
            main["states"] = _replay(b0, white0, p0)
            lines = [main]
            for k, stoks in segs[1:]:
                parent = rel = None
                for L in reversed(lines):
                    if L["start"] <= k < L["start"] + len(L["plies"]):
                        parent = L["parent"] if (L is not main and L["start"] == k) else L     # frère d'une variante
                        rel = k - parent["start"]; break
                if parent is None: continue
                first = next(((m, t) for m, t in stoks if m is not None), None)
                if first is None: continue
                st_b, st_w = parent["states"][rel]
                if (first[0][1] != "...") != st_w: continue                                    # le camp ne correspond pas
                pl, stp = _run(st_b, st_w, stoks, glyphmap, False)
                if not pl: continue
                line = {"start": k, "plies": pl, "toks": stoks, "stop": stp, "alts": [], "parent": parent}
                line["states"] = _replay(st_b, st_w, pl)
                parent["alts"].append((rel, line)); lines.append(line)
    if main is None:
        main = {"start": 0, "plies": full_plies, "toks": toks, "stop": full_stop, "alts": []}
        main["states"] = _replay(b0, white0, full_plies); lines = [main]
    if depth < 3 and groups:
        for L in list(lines): _attach_groups(L, groups, glyphmap, depth)
    return _as_tuple(main)

def build_tree(plies, alts):
    """Arbre {san, next:[...], alt:[...], bad:true} : ligne principale d'abord, puis les variantes (ordre du livre).
    `alt` (facultatif) = autres coups réellement compatibles avec le texte quand le symbole de pièce du PDF
    ne permet pas de trancher. `bad` = coup annoté « ? » / « ?? » dans le livre (réfutation, jamais une solution) ;
    à chaque nœud les coups « bad » sont placés après les autres."""
    root = {"next": []}
    def insert(trip):
        node = root
        for s_, al, bd in trip:
            kid = next((c for c in node["next"] if c["san"] == s_), None)
            if kid is None: kid = {"san": s_, "next": []}; node["next"].append(kid)
            if al and not kid.get("alt"): kid["alt"] = list(al)
            if bd: kid["bad"] = True
            node = kid
    def walk(pl, al, prefix):
        trip = [(p[0], p[5] if len(p) > 5 else [], p[6] if len(p) > 6 else False) for p in pl]
        insert(prefix + trip)
        for k, (pl2, al2, _) in al: walk(pl2, al2, prefix + trip[:k])
    walk(plies, alts, [])
    def order(nodes):
        nodes.sort(key=lambda c: bool(c.get("bad")))          # tri stable
        for c in nodes: order(c["next"])
    order(root["next"])
    return root["next"]

def main_chain(tree):
    out, n = [], tree[0] if tree else None
    while n: out.append(n["san"]); n = n["next"][0] if n["next"] else None
    return out

def tree_lines(tree, black_first):
    out = []
    def dfs(nodes, path):
        for n in nodes:
            p = path + [n["san"] + ("?" if n.get("bad") else "")]
            if n["next"]: dfs(n["next"], p)
            else: out.append(format_line(p, black_first))
    dfs(tree, [])
    return out


# ------------------------------------------------------------------ extraction du texte
def _page_lines(pdf, page):
    out = subprocess.run(["pdftotext", "-f", str(page), "-l", str(page), "-bbox-layout", pdf, "-"],
                         capture_output=True, text=True).stdout
    m = re.search(r'<page width="([\d.]+)" height="([\d.]+)"', out)
    W, H = float(m.group(1)), float(m.group(2))
    lines = []
    for lm in re.finditer(r'<line xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*?)</line>', out, re.S):
        x0, y0, x1, y1 = map(float, lm.groups()[:4])
        ws = re.findall(r"<word [^>]*>(.*?)</word>", lm.group(5))
        t = " ".join(ws).replace("&apos;", "'").replace("&amp;", "&").replace("&quot;", '"').replace("&lt;", "<").replace("&gt;", ">")
        lines.append((x0, y0, x1, y1, t))
    return W, H, lines

def extract_entries(pdf, first=106, last=124):
    """{n° de problème: texte brut de la solution}, deux colonnes par page, numéros consécutifs."""
    exp = 1; cur = None; out = {}
    for p in range(first, last + 1):
        W, H, L = _page_lines(pdf, p)
        L = [l for l in L if not (l[1] < 35 and l[4].strip() == "Solutions")
             and not (l[1] > H - 60 and re.fullmatch(r"\d{1,3}", l[4].strip()))]
        L.sort(key=lambda l: (l[0] > W / 2, l[1]))
        for x0, y0, x1, y1, t in L:
            t = t.strip()
            if re.match(r"^[A-Za-zÀ-ÿ ]+:? ?page \d+", t): continue      # « Mate in one: page 7 »
            m = re.match(r"^((?:\d\s*){1,4})(?:\s*[-–—]\s*(.*))?$", t)
            k = int(re.sub(r"\s", "", m.group(1))) if m else -1
            if m and exp <= k <= exp + 3 and (m.group(2) is not None or len(t) <= 6):
                for j in range(exp, k): out[j] = ""                          # entrée perdue par l'OCR
                cur = k; out[cur] = m.group(2) or ""; exp = k + 1
            elif cur is not None:
                out[cur] += " " + t
    return out

# ------------------------------------------------------------------ mise en forme + API
def format_line(plies, black_first):
    s, n, white = [], 1, not black_first
    for i, p in enumerate(plies):
        if white: s.append(f"{n}.{p}")
        elif i == 0: s.append(f"{n}...{p}")
        else: s.append(p)
        if not white: n += 1
        white = not white
    return " ".join(s)

def clean_raw(t):
    return re.sub(r"\s+", " ", t.replace("\u00ad ", "").replace("\u00ad", "")).strip()

def solve_all(problems, entries):
    """Ajoute à chaque problème : solution_raw, solution_san, solution_plies, solution_status ; corrige le trait du FEN."""
    # trait réel d'après la solution (« 1... » = aux noirs)
    for x in problems:
        sd = side_from_text(entries.get(x["number"], ""))
        if sd and not (187 <= x["number"] <= 216):
            p = x["fen"].split(); p[1] = sd; x["fen"] = " ".join(p)
    # 1re passe : apprendre glyphe -> pièce sur les coups sans ambiguïté
    votes = collections.defaultdict(collections.Counter)
    for x in problems:
        plies, amb, stop, _, _ = resolve(x["fen"], entries.get(x["number"], ""))
        for p in plies:
            san_, pc, gl, uniq = p[:4]
            if uniq and pc != "P" and gl: votes[gl][pc] += 1
    gm = {g: c.most_common(1)[0][0] for g, c in votes.items()
          if sum(c.values()) >= 2 and c.most_common(1)[0][1] / sum(c.values()) >= 0.9}
    for x in problems:
        n = x["number"]; raw = entries.get(n, "")
        x["solution_raw"] = clean_raw(raw)
        if 187 <= n <= 216:        # « The missing piece » : le diagramme n'a pas la pièce à ajouter
            x.update(solution_san=None, solution_plies=[], solution_status="missing_piece", solution_tree=[], solution_lines=[], solution_variations=0); continue
        b0 = board_from_fen(x["fen"]); w0 = x["fen"].split()[1] == "w"
        plies, alts, stop = line_with_variations(b0, w0, raw, gm)
        amb = any(not p[3] for p in plies)
        tree = build_tree(plies, alts) if plies else []
        sp = main_chain(tree) if tree else [p[0] for p in plies]
        x["solution_plies"] = sp
        x["solution_san"] = format_line(sp, x["fen"].split()[1] == "b") if sp else None
        x["solution_status"] = ("unparsed" if not sp else "partial" if stop else "ambiguous" if amb else "ok")
        x["solution_tree"] = tree
        x["solution_lines"] = tree_lines(tree, x["fen"].split()[1] == "b") if tree else []
        x["solution_variations"] = max(0, len(x["solution_lines"]) - 1)
    return problems
