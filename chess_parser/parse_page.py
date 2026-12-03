#!/usr/bin/env python3
"""
Parse une page de "1001 Chess Exercises for Beginners" (Masetti & Messa) en JSON.

Usage :
    python parse_page.py LIVRE.pdf 10                # page PDF 10 -> stdout
    python parse_page.py LIVRE.pdf 6-105 -o all.json # plage de pages
    python parse_page.py LIVRE.pdf 10 --debug dbg/   # sauvegarde les crops

Par problème :
    pdf_page, book_page, number, fen, name, theme  (+ fen_valid, number_source)

Dépendances : poppler-utils (pdftoppm, pdftotext), tesseract, et les paquets
Python numpy, opencv-python, scikit-learn, joblib, pytesseract.
Le fichier piece_model.joblib doit être à côté du script.
"""
import argparse, json, os, re, subprocess, sys, tempfile, collections
import cv2, numpy as np, joblib

HERE = os.path.dirname(os.path.abspath(__file__))
DPI = 300
PT = 72.0 / DPI           # pixels -> points
BOOK_PAGE_OFFSET = 1      # page imprimée = page PDF + 1 (vérifié p.10 -> 11)

# Chapitres : (premier n° de problème, thème). Les pages d'ouverture de chapitre (texte d'introduction,
# sans en-tête courant) commencent bien AVANT le premier problème « à en-tête » : 187, 493, 691, 865, 946...
CHAPTER_STARTS = [
    (1, "Mate in one"), (58, "Mate in two"), (187, "The missing piece"),
    (217, "Double attack"), (253, "Discovered attack"), (277, "Discovered check"),
    (301, "Double check"), (325, "Pin"), (361, "Skewer"), (385, "Deflection"),
    (409, "Decoy sacrifice"), (433, "Promotion"), (469, "Drawing tactics"),
    (493, "Mixed motifs: White"), (691, "Mixed motifs: Black"),
    (865, "Mate in three"), (946, "Mate in four"), (979, "Curiosities"),
]
THEMES = [n for _, n in CHAPTER_STARTS]

# ----------------------------------------------------------------- rendu / texte
def render(pdf, page):
    d = tempfile.mkdtemp()
    subprocess.run(["pdftoppm", "-gray", "-r", str(DPI), "-f", str(page), "-l", str(page),
                    pdf, os.path.join(d, "p")], check=True)
    f = [x for x in os.listdir(d) if x.startswith("p")][0]
    return cv2.imread(os.path.join(d, f), 0)

def words(pdf, page):
    out = subprocess.run(["pdftotext", "-f", str(page), "-l", str(page), "-bbox", pdf, "-"],
                         capture_output=True, text=True).stdout
    ws = []
    for m in re.finditer(r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*?)</word>', out):
        x0, y0, x1, y1 = (float(m.group(i)) for i in range(1, 5))
        t = (m.group(5).replace("&apos;", "'").replace("&amp;", "&")
             .replace("&quot;", '"').replace("&lt;", "<").replace("&gt;", ">"))
        ws.append((x0 / PT, y0 / PT, x1 / PT, y1 / PT, t))   # en pixels 300 dpi
    return ws

def ocr(img, digits=False):
    import pytesseract
    cfg = "--psm 7" + (" -c tessedit_char_whitelist=0123456789" if digits else "")
    img = cv2.copyMakeBorder(img, 10, 10, 10, 10, cv2.BORDER_CONSTANT, value=255)
    return pytesseract.image_to_string(img, config=cfg).strip()

# ----------------------------------------------------------------- échiquiers
def find_boards(img):
    bw = (img < 128).astype(np.uint8) * 255
    h = cv2.morphologyEx(bw, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (200, 1)))
    v = cv2.morphologyEx(bw, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, 200)))
    m = cv2.dilate(cv2.bitwise_or(h, v), np.ones((5, 5), np.uint8))
    cs, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    boxes = []
    for c in cs:
        x, y, w, hh = cv2.boundingRect(c)
        if 380 < w < 650 and 380 < hh < 650 and abs(w - hh) < 40:
            crop = img[y:y + hh, x:x + w] < 128
            cols = np.where(crop.mean(0) > 0.85)[0]; rows = np.where(crop.mean(1) > 0.85)[0]
            if len(cols) > 1 and len(rows) > 1 and cols.max() - cols.min() > 400 and rows.max() - rows.min() > 400:
                x, y = x + cols.min(), y + rows.min()
                w, hh = cols.max() - cols.min() + 1, rows.max() - rows.min() + 1
            boxes.append((int(x), int(y), int(w), int(hh)))
    # ordre de lecture : lignes (y) puis colonnes (x)
    boxes.sort(key=lambda b: b[1])
    rows, cur = [], []
    for b in boxes:
        if cur and abs(b[1] - cur[0][1]) > 150:
            rows.append(sorted(cur)); cur = []
        cur.append(b)
    if cur: rows.append(sorted(cur))
    return [b for r in rows for b in r]

def _edge_score(img, x, y, w=440):
    H, W = img.shape
    if x < 0 or y < 0 or x + w + 5 > W or y + w + 5 > H: return 0
    d = img < 128
    t = d[y:y + 5, x:x + w].mean(); b = d[y + w - 5:y + w, x:x + w].mean()
    l = d[y:y + w, x:x + 5].mean(); r = d[y:y + w, x + w - 5:x + w].mean()
    return (b + r) / 2  # bas et droite sont toujours tracés ; haut/gauche parfois interrompus

def fill_grid(img, boxes, pitch_y=627):
    """Retrouve les échiquiers dont le cadre n'a pas été détecté (grille 3 colonnes)."""
    if len(boxes) < 3: return boxes
    xs = sorted({round(b[0] / 150) for b in boxes})
    colx = [int(np.median([b[0] for b in boxes if round(b[0] / 150) == k])) for k in xs]
    if len(colx) != 3: return boxes
    ys0 = sorted({b[1] for b in boxes})
    rowy = []
    for y in ys0:
        if not any(abs(y - r) < 100 for r in rowy): rowy.append(y)
    cand_rows = set(rowy)
    for y in rowy:
        for k in (-3, -2, -1, 1, 2, 3):
            cand_rows.add(y + k * pitch_y)
    out = list(boxes)
    for ry in sorted(cand_rows):
        for cx in colx:
            if any(abs(b[0] - cx) < 100 and abs(b[1] - ry) < 100 for b in out): continue
            best = max(((_edge_score(img, cx + dx, ry + dy), cx + dx, ry + dy)
                        for dx in range(-10, 11) for dy in range(-10, 11)))
            if best[0] > 0.6:
                out.append((best[1], best[2], 440, 440))
    out.sort(key=lambda b: b[1])
    rows, cur = [], []
    for b in out:
        if cur and abs(b[1] - cur[0][1]) > 150: rows.append(sorted(cur)); cur = []
        cur.append(b)
    if cur: rows.append(sorted(cur))
    return [b for r in rows for b in r]

def board_squares(img, box, m=5):
    x, y, w, h = box
    inner = img[y + m:y + h - m, x + m:x + w - m]
    s = inner.shape[0] / 8
    out = np.zeros((64, 40, 40), np.float32)
    for r in range(8):
        for c in range(8):
            sq = inner[int(r * s):int((r + 1) * s), int(c * s):int((c + 1) * s)]
            out[r * 8 + c] = cv2.resize(sq, (40, 40), interpolation=cv2.INTER_AREA) / 255.0
    return out

_model = None
def model():
    global _model
    if _model is None:
        _model = joblib.load(os.path.join(HERE, "piece_model.joblib"))
    return _model

def classify(sqs):
    """Renvoie (placement FEN, position cohérente avant réparation ?, confiance min)."""
    md = model()
    Z = md["pca"].transform(sqs.reshape(64, -1))
    P = md["clf"].predict_proba(Z)
    cls = list(md["clf"].classes_)
    grid = [cls[i] for i in P.argmax(1)]
    conf = float(P.max(1).min())
    raw_flat = "".join(grid)
    def _ok(f):
        return (f.count("K") == 1 and f.count("k") == 1 and f.count("P") <= 8 and f.count("p") <= 8
                and not any(c in "Pp" for c in f[:8] + f[56:]))
    raw_valid = _ok(raw_flat)
    # réparation : un roi manquant / en double est corrigé grâce aux probabilités
    for king, alt in (("K", "Q"), ("k", "q")):
        n = grid.count(king)
        if n == 0 and king in cls:
            j = int(P[:, cls.index(king)].argmax())
            if P[j, cls.index(king)] > 0.02: grid[j] = king
        elif n > 1:
            idx = [i for i, g in enumerate(grid) if g == king]
            keep = max(idx, key=lambda i: P[i, cls.index(king)])
            for i in idx:
                if i != keep: grid[i] = alt if P[i, cls.index(alt)] > 0.02 else grid[i]
    rows = []
    for r in range(8):
        s, n = "", 0
        for ch in grid[r * 8:(r + 1) * 8]:
            if ch == ".": n += 1
            else:
                if n: s += str(n); n = 0
                s += ch
        rows.append(s + (str(n) if n else ""))
    return "/".join(rows), raw_valid, round(conf, 3)

# ----------------------------------------------------------------- textes
def number_labels(img, boxes, ws):
    """Numéro lu au-dessus de chaque échiquier : couche texte, sinon tesseract."""
    res = []
    for (x, y, w, h) in boxes:
        cand = [wd for wd in ws if x - 15 <= wd[0] <= x + 140 and y - 75 <= wd[1] <= y - 2
                and re.fullmatch(r"\d{1,4}", wd[4])]
        cand.sort(key=lambda wd: wd[0])
        txt = "".join(wd[4] for wd in cand)
        if not txt:
            crop = img[max(0, y - 75):y - 2, max(0, x - 15):x + 140]
            if crop.size:
                try: txt = re.sub(r"\D", "", ocr(crop, True))
                except Exception: txt = ""
        res.append(int(txt) if txt else None)
    return res

def clean(t):
    t = re.sub(r"\s+", " ", t).strip()
    return t

def board_title(img, box, ws):
    x, y, w, h = box
    cand = [wd for wd in ws if y + h + 40 <= wd[1] <= y + h + 110 and x - 40 <= (wd[0] + wd[2]) / 2 <= x + w + 40]
    cand.sort(key=lambda wd: wd[0])
    txt = clean(" ".join(wd[4] for wd in cand))
    good = bool(txt) and re.fullmatch(r"[A-Za-z0-9 ,.'!?:;&\-…()+#=/\"]+", txt) is not None
    if good and re.search(r"\w[!)(]\w|::|\\", txt): good = False   # texte inversé / mal encodé
    if good:
        for tok in txt.split():
            tk = tok.strip(".,!?:;()'\"")
            if re.search(r"[A-Za-z]", tk) and re.search(r"\d", tk) and not re.fullmatch(r"([a-h][1-8]|\d+(st|nd|rd|th|s))", tk):
                good = False
    if good: return txt
    # couche texte absente ou illisible (figurines, texte inversé) : OCR de l'image
    crop = img[y + h + 35:y + h + 105, max(0, x - 60):x + w + 60]
    try: return clean(ocr(crop))
    except Exception: return txt

def printed_page(img, ws, pdf_page):
    H, W = img.shape
    c = [wd for wd in ws if wd[1] > H - 330 and W * 0.35 < wd[0] < W * 0.65 and re.fullmatch(r"\d{1,3}", wd[4])]
    if c:
        v = int("".join(wd[4] for wd in sorted(c, key=lambda wd: wd[0])))
        if 1 <= v <= 160: return v
    try:
        t = re.sub(r"\D", "", ocr(img[H - 330:H - 120, int(W * 0.35):int(W * 0.65)], True))
        if t and 1 <= int(t) <= 160: return int(t)
    except Exception: pass
    return pdf_page + BOOK_PAGE_OFFSET

def _norm(t): return re.sub(r"[^a-z]", "", t.lower())

def header_theme(ws):
    """Thème lu dans l'en-tête courant (haut de page). None si absent/illisible ;
    'Mate in ?' si l'en-tête est « Mate in » suivi d'un chiffre non lisible (3 ou 4)."""
    top = [w for w in ws if w[1] < 190 and (w[3] - w[1]) < 60]
    top.sort(key=lambda w: (round(w[1] / 15), w[0]))
    n = _norm("".join(w[4] for w in top[:8]))
    if not n: return None
    if n in ("matein", "mate in"): return "Mate in ?"
    import difflib
    cands = {_norm(t): t for t in THEMES}
    cands[_norm("Pawn promotion")] = "Promotion"
    m = difflib.get_close_matches(n, list(cands), n=1, cutoff=0.82)
    return cands[m[0]] if m else None

def has_intro(ws):
    """Page d'ouverture de chapitre : texte d'introduction + « Solutions on page N »."""
    return any(w[4].lower().startswith("solutions") for w in ws)    # « Solutions on page N »

def chapter_for(n):
    th = None
    for s, t in CHAPTER_STARTS:
        if n >= s: th = t
    return th

def page_theme_resolved(pdf, page, ws):
    """1) en-tête de la page ; 2) page d'ouverture de chapitre : en-tête de la page suivante ;
    3) sinon : thème de la page précédente (page sans texte, p.ex. p.65 ou p.102 à l'envers)."""
    th = header_theme(ws)
    if th: return th
    if has_intro(ws):
        for p in range(page + 1, page + 4):
            t = header_theme(words(pdf, p))
            if t: return t
        return None
    for p in range(page - 1, page - 4, -1):
        t = header_theme(words(pdf, p))
        if t: return t
    return None

# ----------------------------------------------------------------- page
def fix_sequence(nums):
    """Les numéros d'une page sont consécutifs : corrige les lectures aberrantes."""
    out = list(nums)
    idx = [i for i, n in enumerate(nums) if n is not None]
    if len(idx) < 3: return out
    bases = collections.Counter(n - i for i, n in enumerate(nums) if n is not None)
    base, cnt = bases.most_common(1)[0]
    if cnt >= max(2, len(idx) // 2):
        for i, n in enumerate(nums):
            if n is not None and n != base + i: out[i] = base + i
    return out

OVERRIDES = {}

def parse_page(pdf, page, debug=None):
    global OVERRIDES
    if not OVERRIDES: OVERRIDES = load_overrides()
    img = render(pdf, page)
    ws = words(pdf, page)
    boxes = fill_grid(img, find_boards(img))
    nums = number_labels(img, boxes, ws)
    theme = page_theme_resolved(pdf, page, ws)
    bpage = printed_page(img, ws, page)
    # numéros : exige la cohérence séquentielle
    seq = []
    prev = None
    for n in nums:
        if n is None: seq.append(None); continue
        seq.append(n)
    nums_orig = list(nums)
    nums = fix_sequence(nums)
    items = []
    for i, (box, n) in enumerate(zip(boxes, nums)):
        if n is None:        # diagramme d'exemple non numéroté (pages d'intro)
            continue
        src = "text/ocr"
        # correction par voisins si le numéro lu casse la séquence
        left = next((nums[j] for j in range(i - 1, -1, -1) if nums[j] is not None), None)
        right = next((nums[j] for j in range(i + 1, len(nums)) if nums[j] is not None), None)
        if n != nums_orig[i]: src = "sequence"
        fen_pl, valid, conf = classify(board_squares(img, box))
        ov = OVERRIDES.get(str(n)) or {}
        fen_src = "ocr"
        if "fen" in ov: fen_pl, valid, conf, fen_src = ov["fen"], True, 1.0, "manual"
        title = ov.get("name") or None
        title = title or board_title(img, box, ws)
        th = chapter_for(n) if (theme in (None, "Mate in ?")) else theme
        # Trait : "Black" dans le thème => aux noirs, sinon aux blancs
        stm = "b" if (th and "Black" in th) or re.search(r"black to (move|play)", title or "", re.I) else "w"
        item = {
            "pdf_page": page, "book_page": bpage, "number": n,
            "fen": f"{fen_pl} {stm} - - 0 1", "name": fix_title(title), "theme": th,
            "fen_valid": valid, "fen_min_confidence": conf, "fen_source": fen_src, "number_source": src,
        }
        items.append(item)
        if debug:
            os.makedirs(debug, exist_ok=True)
            x, y, w, h = box
            cv2.imwrite(os.path.join(debug, f"{n}.png"), img[y - 80:y + h + 120, max(0, x - 40):x + w + 60])
    return items

_WORDS = {"is", "to", "an", "on", "of", "be", "me", "my", "up", "do", "so", "no", "he", "in", "it",
          "at", "as", "or", "by", "we", "if", "us", "go", "oh", "ah"}

def fix_title(t):
    """Répare les espaces parasites de la couche texte ('i s' -> 'is', 'a 1' -> 'a1')."""
    t = clean(t).lstrip("·•. ").strip()
    t = re.sub(r"\be n passant", "en passant", t)
    toks = t.split(" ")
    out, i = [], 0
    while i < len(toks):
        a = toks[i]; b = toks[i + 1] if i + 1 < len(toks) else None
        if b is not None:
            if len(a) == 1 and len(b) == 1 and a.isalpha() and b.isalpha() and (a + b).lower() in _WORDS:
                out.append(a + b); i += 2; continue
            if len(a) == 1 and a in "abcdefgh" and b.isdigit() and len(b) == 1 and b in "12345678":
                out.append(a + b); i += 2; continue
            if a.isdigit() and len(a) <= 2 and b.isdigit() and len(b) == 3:
                out.append(a + b); i += 2; continue
            if b in ("?", "!", ",", ".", ":"):
                out.append(a + b); i += 2; continue
        out.append(a); i += 1
    return " ".join(out)

def load_overrides():
    p = os.path.join(HERE, "overrides.json")
    return json.load(open(p, encoding="utf-8")) if os.path.exists(p) else {}

def page_range(s):
    if "-" in s:
        a, b = s.split("-"); return range(int(a), int(b) + 1)
    return [int(s)]

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("pdf"); ap.add_argument("pages")
    ap.add_argument("-o", "--out"); ap.add_argument("--debug")
    a = ap.parse_args()
    allp = []
    prev_bp = None
    for p in page_range(a.pages):
        items = parse_page(a.pdf, p, a.debug)
        for it in items:   # le n° de page imprimé doit croître : corrige une lecture OCR aberrante
            if prev_bp is not None and not (prev_bp <= it["book_page"] <= prev_bp + 3):
                it["book_page"] = prev_bp + 1
        if items: prev_bp = items[0]["book_page"]
        allp += items
    txt = json.dumps(allp, ensure_ascii=False, indent=2)
    if a.out: open(a.out, "w", encoding="utf-8").write(txt)
    else: print(txt)
