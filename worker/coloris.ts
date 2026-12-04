import { chooseGalleryMode, galleryImagesOf } from '../src/utils/galleryPalette'
import { isPublicDbConfigured, restAll } from './db'
import type { Env } from './env'
import { fail, methodNotAllowed } from './http'

/*
 * Index des coloris : GET /api/coloris.
 *
 * Pour chaque fiche d'au moins deux photos, la liste de ses teintes, lues dans
 * l'adresse des photos (voir src/utils/colorTag.ts). Aucune image n'est
 * telechargee ni analysee ici : la reponse se calcule en quelques
 * millisecondes, puis reste en cache quelques minutes.
 *
 * Forme compacte, developpee par src/services/galleryColors.ts :
 *   { index: { "<id>": { n: 12, m: "c", c: "aa0000,,1b2c3d", l: { "0": "Rouge" } } } }
 */

const CACHE_SECONDS = 300
const RESPONSE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  // Une minute dans le navigateur, cinq dans le cache de Cloudflare.
  'Cache-Control': `public, max-age=60, s-maxage=${CACHE_SECONDS}, stale-while-revalidate=3600`,
  'X-Content-Type-Options': 'nosniff',
}

type Row = { id: string; image_url: string | null; gallery_urls: string[] | null }

type WireEntry = { n: number; m: 'c' | 'p'; c: string; l?: Record<string, string> }

const HEX_TAG = /[#&]teinte=([0-9a-f]{6})(?:&|$)/i
const DISPLAY_TAG = /[#&]affichage=(pastilles|photos)(?:&|$)/

/* Lecture directe du fragment : plus econome qu'une analyse d'URL complete. */
const readTag = (url: string) => {
  const hashIndex = url.indexOf('#')
  if (hashIndex < 0) {
    return { hex: null as string | null, name: null as string | null, display: null as string | null }
  }

  const fragment = url.slice(hashIndex)
  const hex = HEX_TAG.exec(fragment)?.[1].toLowerCase() ?? null
  const display = DISPLAY_TAG.exec(fragment)?.[1] ?? null
  const name = fragment.includes('coloris=')
    ? new URLSearchParams(fragment.slice(1)).get('coloris')?.trim() || null
    : null

  return { hex, name, display }
}

const buildIndex = (rows: Row[]) => {
  const index: Record<string, WireEntry> = {}

  rows.forEach((row) => {
    const images = galleryImagesOf(row)
    if (images.length < 2) {
      return
    }

    const tags = images.map(readTag)
    const hexes = tags.map((tag) => tag.hex)

    // Meme regle que paletteFromImages : choix de l'administration d'abord,
    // palette entierement nommee ensuite, sinon ecart entre les teintes.
    const mode =
      tags[0].display === 'pastilles'
        ? 'c'
        : tags[0].display === 'photos'
          ? 'p'
          : tags.every((tag) => tag.name && tag.hex)
            ? 'c'
            : chooseGalleryMode(hexes.map((hex) => (hex ? `#${hex}` : null))) === 'couleurs'
              ? 'c'
              : 'p'

    const entry: WireEntry = { n: images.length, m: mode, c: hexes.map((hex) => hex ?? '').join(',') }

    const names: Record<string, string> = {}
    tags.forEach((tag, position) => {
      if (tag.name) names[position] = tag.name
    })
    if (Object.keys(names).length) {
      entry.l = names
    }

    index[row.id] = entry
  })

  return index
}

/* Memoire de l'isolat : evite de relire le catalogue a chaque visite. */
let memory: { expiresAt: number; body: string } | null = null

const cacheKeyFor = (request: Request) =>
  new Request(new URL('/api/coloris', request.url).toString())

/*
 * Apres l'enregistrement d'une fiche dans l'administration, l'index garde en
 * cache est perime : on l'oublie pour que les pastilles suivent sans attendre.
 */
export const forgetColorisIndex = async (request: Request) => {
  memory = null
  await caches.default.delete(cacheKeyFor(request)).catch(() => false)
}

export const handleColoris = async (request: Request, env: Env, ctx: ExecutionContext) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed('GET')
  }
  if (!isPublicDbConfigured(env)) {
    return fail(501, 'Catalogue non configuré.')
  }

  if (memory && memory.expiresAt > Date.now()) {
    return new Response(memory.body, { headers: RESPONSE_HEADERS })
  }

  // Cache du centre de donnees, partage entre isolats.
  const cacheKey = cacheKeyFor(request)
  const cached = await caches.default.match(cacheKey).catch(() => undefined)
  if (cached) {
    return cached
  }

  let rows: Row[]
  try {
    rows = await restAll<Row>(env, 'public', 'products?select=id,image_url,gallery_urls')
  } catch {
    return fail(502, 'Catalogue indisponible.')
  }

  const body = JSON.stringify({ index: buildIndex(rows ?? []) })
  memory = { expiresAt: Date.now() + CACHE_SECONDS * 1000, body }

  const response = new Response(body, { headers: RESPONSE_HEADERS })
  ctx.waitUntil(caches.default.put(cacheKey, response.clone()).catch(() => undefined))
  return response
}
