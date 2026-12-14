# Parser « 1001 Chess Exercises for Beginners »

## Tout le livre (diagrammes + solutions) en une commande
```bash
python parse_book.py LIVRE.pdf -o all_problems.json          # pages 6-105 + solutions 106-124
python parse_book.py LIVRE.pdf -o test.json --pages 10-11    # test rapide
```
Champs ajoutés par `solutions.py` : `solution_raw`, `solution_san` (ex. `1.Re8+ Qxe8 2.Qxf6#`),
`solution_plies`, `solution_status`, `solution_tree`, `solution_lines`, `solution_variations` (`ok`, `ambiguous`, `partial`, `unparsed`, `missing_piece`).
Les figurines du PDF sont illisibles ; la pièce jouée est retrouvée avec un petit moteur d'échecs
appliqué au FEN. Le trait du FEN est corrigé d'après la solution (« 1... » = aux noirs).

## Contenu du dossier
- `parse_book.py` : tout le livre (diagrammes + solutions) -> JSON
- `parse_page.py` : une page ou une plage de pages (diagrammes, FEN, titre, thème)
- `solutions.py` : extraction et résolution des solutions (moteur d'échecs intégré)
- `piece_model.joblib` : classifieur de cases entraîné sur ce livre
- `overrides.json` : corrections manuelles (FEN et titres à figurines)
- `all_problems.json` : résultat déjà produit pour les 1001 problèmes
- `requirements.txt` : dépendances

Thème d'un problème : en-tête de la page ; sinon (page d'ouverture de chapitre avec texte d'introduction)
en-tête de la page suivante ; sinon thème de la page précédente.

## Une seule page

```bash
pip install numpy opencv-python scikit-learn joblib pytesseract
# + poppler-utils (pdftoppm, pdftotext) et tesseract-ocr installés sur le système

python parse_page.py LIVRE.pdf 10                 # une page PDF -> JSON sur stdout
python parse_page.py LIVRE.pdf 6-105 -o out.json  # plage de pages (problèmes : pages PDF 6 à 105)
python parse_page.py LIVRE.pdf 10 --debug dbg/    # + crops de chaque problème
```

Champs : `pdf_page`, `book_page` (n° imprimé), `number`, `fen`, `name`, `theme`,
`fen_valid`, `fen_min_confidence`, `fen_source` (`ocr` ou `manual`), `number_source`.

Notes
- Le FEN contient le placement lu sur l'image. Le trait vient du thème (« Mixed motifs: Black » ou
  « Black to move » dans le titre => `b`, sinon `w`). Roques et prise en passant ne sont pas
  déductibles d'un diagramme : `- -`.
- `piece_model.joblib` : classifieur de cases entraîné sur ce livre (ne marche pas pour d'autres polices).
- `overrides.json` : 8 FEN et quelques titres à figurines (♖♘♗♕) saisis à la main ; pris en compte automatiquement.
- Pour relire en priorité : les `fen_min_confidence` les plus bas.

## Variantes (coups entre crochets)
`solution_tree` : arbre de toutes les lignes du livre, `[{"san": "Qh6", "next": [{"san": "Bxh6", "next": [...]}, {"san": "Bxd4", "next": [...]}]}]`
(ligne principale en premier, puis les variantes dans l'ordre du texte).
`solution_lines` : les mêmes lignes à plat (`"1.Qh6 Bxd4 2.Ne7+ Kh8 3.Qxf8#"`), `solution_variations` : nombre de lignes en plus de la principale.
Une variante remplace le coup qui précède le crochet ; plusieurs variantes séparées par `;` dans un même crochet sont toutes lues.


## Livre 2 : « 1001 Chess Exercises for Club Players » (EPUB)
```bash
python parse_epub.py LIVRE.epub -o all_problems_club_players.json
```
- `parse_epub.py` : lit l'EPUB (exercices, légendes, diagrammes, solutions) et produit les 1001 exercices, même ceux dont la solution n'est pas exploitable.
- `epub_solutions.py` : lecture des solutions (figurines Unicode) -> arbre de variantes, vérifié coup par coup avec un moteur d'échecs. Gère le roque et la prise en passant.
- `piece_model_epub.joblib` : classifieur des 64 cases des diagrammes de ce livre.
- `all_problems_club_players.json` : résultat (mêmes champs que le livre 1 ; `name` = légende du diagramme, `theme` = chapitre).
Le trait vient du petit carré sous le diagramme (creux = blancs) et est confirmé par la notation de la solution ; le numéro de coup réel du livre est reporté dans le FEN.


## Promotions et coups réfutés
- La **pièce de promotion** est lue dans le texte (symbole collé à la case : `h8♕`, ou isolé : `h8 ♖`) puis vérifiée par la suite de la ligne ;
  sans symbole, la dame est supposée. Ex. problème 675 : `1.h8=R` (et `1.h8=Q?` = pat, ligne réfutée).
- Un coup annoté **« ? » ou « ?? »** (sans « ! ») dans le livre reçoit `"bad": true` dans `solution_tree` : c'est une réfutation, jamais une
  solution. À chaque nœud ces coups sont rangés après les autres, donc la ligne principale n'en part jamais ; dans `solution_lines` ils sont suivis de « ? ».
- `alt` : autres coups acceptés quand le symbole de pièce du PDF est indécidable (livre 1).
