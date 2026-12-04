/*
 * Inscrit la teinte de chaque photo produit dans son adresse.
 *
 * La boutique lit les coloris dans le fragment de l'URL des photos
 * (src/utils/colorTag.ts). L'administration l'ecrit a l'enregistrement d'une
 * fiche ; ce script le fait pour les fiches plus anciennes, en mesurant la
 * couleur de l'article sur chaque photo. Le fragment n'est jamais envoye au
 * serveur d'images : la photo servie reste la meme.
 *
 *   npm run backfill:colors                     mesure et affiche, sans rien ecrire
 *   npm run backfill:colors -- --write          ecrit en base (cle de service requise)
 *   npm run backfill:colors -- --strip --write  retire les teintes posees par ce script
 *
 * Variables : SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY (lecture),
 * SUPABASE_SERVICE_ROLE_KEY (ecriture). Les mesures sont gardees dans le
 * fichier donne par --cache, pour ne pas retelecharger les photos.
 *
 * Seules les photos sans teinte sont touchees : un nom ou une teinte saisis
 * dans l'administration ne sont jamais remplaces. Les teintes posees ici
 * portent la marque `auto=1`, ce qui permet de les retirer avec --strip.
 */
import fs from 'node:fs'
import sharp from 'sharp'
import { readColorTag, stripColorTag } from '../src/utils/colorTag'
import {
  GARMENT_SAMPLE_HEIGHT,
  GARMENT_SAMPLE_WIDTH,
  pickGarmentColor,
} from '../src/utils/garmentColorCore'
import { galleryImagesOf, paletteFromImages } from '../src/utils/galleryPalette'

const args = process.argv.slice(2)
const flag = (name: string) => args.includes(name)
const option = (name: string) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

const WRITE = flag('--write')
const STRIP = flag('--strip')
const CACHE_FILE = option('--cache') ?? '.color-measurements.json'
const BACKUP_FILE = option('--backup') ?? '.color-backfill-backup.json'
const CONCURRENCY = 8
const FETCH_TIMEOUT_MS = 15000
const AUTO_MARK = 'auto=1'

const baseUrl = (process.env.SUPABASE_URL ?? '').trim().replace(/\/+$/, '')
const readKey = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  process.env.SUPABASE_PUBLISHABLE_KEY ??
  ''
).trim()
const writeKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim()

if (!baseUrl || !readKey) {
  console.error('SUPABASE_URL et une cle (SUPABASE_PUBLISHABLE_KEY ou SUPABASE_SERVICE_ROLE_KEY) sont requis.')
  process.exit(1)
}
if (WRITE && !writeKey) {
  console.error('--write demande SUPABASE_SERVICE_ROLE_KEY.')
  process.exit(1)
}

type Row = {
  id: string
  name: string
  image_url: string | null
  gallery_urls: string[] | null
}

const rest = async (key: string, path: string, init: RequestInit = {}) => {
  const response = await fetch(`${baseUrl}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  })
  if (!response.ok) {
    throw new Error(`${response.status} ${await response.text()}`)
  }
  return response
}

/* Toutes les fiches, par pages : l'API plafonne a 1000 lignes par reponse. */
const loadProducts = async () => {
  const rows: Row[] = []
  for (let offset = 0; ; offset += 500) {
    const response = await rest(
      readKey,
      `products?select=id,name,image_url,gallery_urls&order=id.asc&limit=500&offset=${offset}`,
    )
    const page = (await response.json()) as Row[]
    rows.push(...page)
    if (page.length < 500) {
      return rows
    }
  }
}

const cache: Record<string, string | null> = fs.existsSync(CACHE_FILE)
  ? (JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) as Record<string, string | null>)
  : {}

const measure = async (url: string): Promise<string | null> => {
  if (url in cache) {
    return cache[url]
  }

  let hex: string | null = null
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (response.ok) {
      const data = await sharp(Buffer.from(await response.arrayBuffer()), { failOn: 'none' })
        .rotate()
        .resize(GARMENT_SAMPLE_WIDTH, GARMENT_SAMPLE_HEIGHT, { fit: 'cover' })
        .removeAlpha()
        .raw()
        .toBuffer()
      hex = pickGarmentColor(data)
    }
  } catch {
    hex = null
  }

  // Un echec n'est pas garde : la photo sera retentee au prochain passage.
  if (hex) {
    cache[url] = hex
  }
  return hex
}

const mapWithConcurrency = async <T, R>(items: T[], worker: (item: T) => Promise<R>) => {
  const results = new Array<R>(items.length)
  let cursor = 0
  const run = async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      results[index] = await worker(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, run))
  return results
}

const isAutoTagged = (url: string) => {
  const hashIndex = url.indexOf('#')
  return hashIndex >= 0 && url.slice(hashIndex + 1).split('&').includes(AUTO_MARK)
}

const withAutoTag = (url: string, hex: string) =>
  `${stripColorTag(url)}#teinte=${hex.replace('#', '').toLowerCase()}&${AUTO_MARK}`

const main = async () => {
  const products = await loadProducts()
  console.log(`${products.length} fiches lues.`)

  const changes: Array<{ row: Row; image_url: string | null; gallery_urls: string[] }> = []
  let measured = 0
  let unreadable = 0

  for (const row of products) {
    const images = galleryImagesOf(row)

    const retag = async (url: string) => {
      if (STRIP) {
        return isAutoTagged(url) ? stripColorTag(url) : url
      }
      // Rien a faire pour une photo qui porte deja une teinte.
      if (images.length < 2 || readColorTag(url).hex || url.includes('#')) {
        return url
      }
      const hex = await measure(url)
      if (!hex) {
        unreadable += 1
        return url
      }
      measured += 1
      return withAutoTag(url, hex)
    }

    const gallery = row.gallery_urls ?? []
    const [imageUrl, ...galleryUrls] = await mapWithConcurrency(
      [row.image_url ?? '', ...gallery],
      (url) => (url ? retag(url) : Promise.resolve(url)),
    )

    const changed =
      (row.image_url ?? '') !== imageUrl || galleryUrls.some((url, index) => url !== gallery[index])
    if (changed) {
      changes.push({ row, image_url: row.image_url ? imageUrl : row.image_url, gallery_urls: galleryUrls })
    }
  }

  if (!STRIP) {
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache))
  }

  const modes = { couleurs: 0, photos: 0 }
  changes.forEach((change) => {
    modes[paletteFromImages(galleryImagesOf(change)).mode] += 1
  })

  console.log(
    STRIP
      ? `${changes.length} fiches a nettoyer.`
      : `${measured} photos mesurees, ${unreadable} illisibles, ${changes.length} fiches a mettre a jour ` +
          `(${modes.couleurs} en pastilles, ${modes.photos} en vignettes).`,
  )

  if (!WRITE) {
    console.log('Aucune ecriture (ajouter --write pour enregistrer).')
    return
  }

  // Etat d'avant, pour pouvoir revenir en arriere fiche par fiche.
  fs.writeFileSync(
    BACKUP_FILE,
    JSON.stringify(
      changes.map(({ row }) => ({ id: row.id, image_url: row.image_url, gallery_urls: row.gallery_urls })),
    ),
  )
  console.log(`Sauvegarde de l'etat precedent : ${BACKUP_FILE}`)

  let written = 0
  for (const change of changes) {
    await rest(writeKey, `products?id=eq.${encodeURIComponent(change.row.id)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ image_url: change.image_url, gallery_urls: change.gallery_urls }),
    })
    written += 1
    if (written % 25 === 0) {
      console.log(`  ${written}/${changes.length}`)
    }
  }
  console.log(`${written} fiches enregistrees.`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
