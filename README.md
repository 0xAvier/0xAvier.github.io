# Entraînement aux problèmes d'échecs (site statique)

Site 100 % statique : pas de serveur, pas de build. Les sessions sont stockées dans le navigateur
de chaque utilisateur (IndexedDB) et peuvent être exportées / importées en JSON.

## Publier
**GitHub Pages** : pousser ce dossier dans un dépôt, puis *Settings → Pages → Deploy from branch → main / (root)*.
**GitLab Pages** : ajouter un `.gitlab-ci.yml` :

```yaml
pages:
  script: [ "mkdir public && cp -r index.html css js books .nojekyll public/" ]
  artifacts: { paths: [ public ] }
```

Test en local : `python3 -m http.server` puis http://localhost:8000 (ouvrir `index.html` en `file://`
fonctionne aussi, mais les séries du dossier `books/` ne peuvent alors pas être chargées).

## Ajouter une série de problèmes
```bash
python tools/add_series.py all_problems.json "Titre de la série"
git add books && git commit -m "Nouvelle série" && git push
```
Le titre est obligatoire. Le script copie le JSON dans `books/` et l'ajoute à `books/index.json`.
Format : une liste de problèmes, ou `{"title": "...", "problems": [...]}`. Champs utilisés par problème :
`number`, `fen`, `theme`, `name`, `solution_plies`, `solution_san`, `solution_raw`, `solution_status`.
Chaque utilisateur peut aussi importer une série dans son navigateur (page d'accueil), sans toucher au dépôt.

## Réglages d'une session (à la création, modifiables ensuite)
plage de numéros, problèmes exclus (`12, 40-55, 600`), thèmes exclus, ordre séquentiel / aléatoire,
source (tous / non joués / ratés / enregistrés), masquer n°-thème-nom par défaut, afficher les cases
possibles, inclure les problèmes sans solution exploitable. Option « passer au suivant » dans la partie.

Attention au droit d'auteur : un dépôt public publie le contenu de la série. Pour un livre protégé,
mieux vaut un dépôt privé ou l'import local de chaque utilisateur.
