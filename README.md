# HOTGYAAL

Site e-commerce moderne (storefront + panier + back-office admin) construit avec Next.js, React, TypeScript et Supabase.

Supabase est obligatoire pour le fonctionnement du front, du checkout et du back-office (aucun fallback local).

## Fonctionnalités

- Boutique responsive (mobile + desktop)
- Accueil avec nouveautés, best sellers et catégories
- Page boutique avec filtres par catégorie/sous-catégorie
- Page produit détaillée
- Panier complet + finalisation sur canal direct
- Dashboard admin (accès par code)
- CRUD produits (ajout, modification, suppression)
- Upload d'images via Supabase Storage
- Vue commandes clients + gestion du statut

## Stack

- Next.js 15 (Pages Router, export statique) + React 19 + TypeScript
- Cloudflare Workers : pages statiques + petit serveur (`worker/`) pour les
  commandes, l'administration et l'envoi d'images
- Supabase (`Auth`, `Postgres`) et Cloudflare R2 (images)

## Installation

```bash
npm install
cp .env.example .env
```

Renseignez ensuite `.env`:

```env
NEXT_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT_ID.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=YOUR_SUPABASE_PUBLISHABLE_KEY
NEXT_PUBLIC_SITE_URL=https://hotgyaal.com
NEXT_PUBLIC_ORDER_CHAT_NUMBER=221774931474
```

Les variables du serveur (cle secrete Supabase, code d'acces admin) ne vont pas
dans `.env` : copier `.dev.vars.example` en `.dev.vars` et le remplir.

## Configuration Supabase

1. Ouvrir Supabase SQL Editor.
2. Exécuter `supabase/schema.sql`.
4. (Si base deja creee) Exécuter `supabase/unlock_admin_policies.sql` pour retirer l'exigence `role='admin'`.


## Sauvegarde et reprise du catalogue

Le projet Supabase a deja ete suspendu une fois pour depassement du quota
d'egress, rendant le catalogue inaccessible. Deux scripts permettent d'en
garder la maitrise.

Exporter le catalogue vers `backup/` (produits, categories, reglages, plus la
liste des visuels references):

```bash
node scripts/export-catalogue.mjs
```

Les commandes ne sont pas exportees: elles contiennent des donnees personnelles
clientes qui n'ont pas a etre versionnees.

Rejouer une sauvegarde dans un autre projet Supabase (apres avoir execute
`supabase/full_setup.sql` dans le SQL Editor du nouveau projet):

```bash
node scripts/import-catalogue.mjs backup/ --dry-run
node scripts/import-catalogue.mjs backup/
```

L'import est en upsert sur l'identifiant: le relancer met a jour au lieu de
dupliquer, donc une interruption se rattrape en relancant.

Variante hors ligne, si vous preferez passer par le SQL Editor plutot que par
l'API: `node scripts/build-import-sql.mjs backup/ > import.sql` produit un
fichier a coller ou a jouer avec `psql`.

Deplacer les visuels de Supabase Storage vers R2, puis reecrire les URLs en
base. Le script est relancable et ignore ce qui est deja sur R2:

```bash
node scripts/migrate-images-to-r2.mjs --dry-run --limit 10   # verification
node scripts/migrate-images-to-r2.mjs                        # migration reelle
```

## Stockage des images (Cloudflare R2)

Les visuels ne sont pas stockes dans Supabase: son quota d'egress avait fini
par suspendre le projet. Ils vivent sur Cloudflare R2, qui ne facture pas la
bande passante sortante. La base ne conserve que leur URL.

Le Worker depose les fichiers dans le bucket par une liaison directe
(`r2_buckets` dans `wrangler.jsonc`) : aucun identifiant de stockage a gerer.
`R2_PUBLIC_BASE_URL` donne le domaine public du bucket.

Si la liaison est absente, la route `/api/upload` repond `501` et l'envoi
bascule sur le stockage Supabase : la boutique fonctionne, mais le quota
d'egress reste expose.

Les photos sont redimensionnees et converties en WebP dans le navigateur avant
l'envoi (voir `src/utils/image.ts`), afin d'eviter les fichiers demesures
venant des telephones.

## Monnaie

- Monnaie: `XOF`

### Accès admin

- Ouvrir `/admin/login`
- Code d'accès : le secret `ADMIN_ACCESS_CODE` du Worker, verifie cote serveur.

## Lancer le projet

```bash
npm run dev        # pages seulement (les routes /api ne repondent pas)
npm run preview    # site complet en local : export statique + Worker
```

## Hebergement (Cloudflare Workers)

`next build` exporte la boutique en pages statiques dans `out/`. Cloudflare les
sert directement ; le Worker (`worker/`) n'est appele que pour `/api/*`,
`/produit/<slug>` (balises de partage) et `/sitemap.xml`. Une visite coute donc
tres peu de requetes serveur.

```bash
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put ADMIN_ACCESS_CODE
npx wrangler secret put ADMIN_SESSION_SECRET
npm run deploy     # next build + wrangler deploy
```

Les valeurs publiques sont dans `.env.production` (navigateur) et
`wrangler.jsonc` (Worker).

La mise en ligne est automatique : chaque modification de la branche `main`
lance `.github/workflows/deploy.yml`, qui compile et publie le site. Il lui faut
le secret `CLOUDFLARE_API_TOKEN` dans les reglages du depot GitHub.

### Coloris des photos

La teinte de chaque coloris est inscrite dans l'adresse de sa photo
(`src/utils/colorTag.ts`). L'administration le fait a l'enregistrement d'une
fiche. Pour les fiches plus anciennes :

```bash
npm run backfill:colors              # mesure, n'ecrit rien
npm run backfill:colors -- --write   # enregistre (cle secrete Supabase requise)
```

## Routes principales

- `/` : accueil
- `/boutique` : catalogue + filtres
- `/produit/[slug]` : détail produit
- `/panier` : panier + checkout
- `/admin/login` : connexion admin
- `/admin` : dashboard admin


## Securite (acces base)

Le navigateur ne lit que le catalogue avec la cle publishable. Les ecritures et
la lecture des commandes passent par les routes `/api/*` du Worker, qui utilisent
la cle secrete (secret `SUPABASE_SERVICE_ROLE_KEY`, jamais `NEXT_PUBLIC`). Le back-office s'authentifie par un cookie signe pose par
`/api/admin/login` apres verification du code cote serveur (`ADMIN_ACCESS_CODE`,
signe avec `ADMIN_SESSION_SECRET`).

Sur un projet Supabase existant, verrouiller la base en executant
`supabase/secure_rls.sql` dans le SQL Editor, APRES avoir deploye le code.
