import { stripColorTag } from '../src/utils/colorTag'
import { getProductVariantMeta } from '../src/utils/products'
import type { Product } from '../src/types'
import { eq, isPublicDbConfigured, rest } from './db'
import { siteUrlOf, type Env } from './env'

/*
 * Fiches produit : GET /produit/<slug>.
 *
 * Next exporte une seule page statique pour toutes les fiches. Avant de la
 * servir, on y inscrit ce que le navigateur ne peut pas fournir a temps :
 *
 * - les balises de partage (titre, description, image), lues par WhatsApp,
 *   Instagram, Facebook et les moteurs de recherche, qui n'executent pas tous
 *   le JavaScript de la page ;
 * - le produit lui-meme, en JSON inerte, que ProductPage affiche sans attendre
 *   une requete de plus.
 *
 * Un slug inconnu repond 404, avec la meme page (elle affiche "Produit
 * introuvable"). Si la base ne repond pas, la page part telle quelle et le
 * navigateur charge la fiche lui-meme.
 */

/** Page statique commune a toutes les fiches : out/produit/[slug].html. */
const SHELL_PATH = '/produit/%5Bslug%5D'
const EMBEDDED_PRODUCT_ID = 'hg-produit'
const LOOKUP_TIMEOUT_MS = 2500
const MEMORY_TTL_MS = 60 * 1000
const MEMORY_MAX_ENTRIES = 300

type Lookup = { product: Product | null }

const memory = new Map<string, { expiresAt: number; value: Lookup }>()

const findProduct = async (env: Env, slug: string): Promise<Lookup | null> => {
  const cached = memory.get(slug)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value
  }

  try {
    const rows = await rest<Product[]>(env, 'public', `products?select=*&${eq('slug', slug)}&limit=1`, {
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    })
    const value: Lookup = { product: rows?.[0] ?? null }

    if (memory.size >= MEMORY_MAX_ENTRIES) {
      memory.clear()
    }
    memory.set(slug, { expiresAt: Date.now() + MEMORY_TTL_MS, value })
    return value
  } catch {
    // Base injoignable : on ne sait pas si la fiche existe.
    return null
  }
}

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

/* JSON place dans une balise script : aucune sequence ne doit la refermer. */
const safeJson = (value: unknown) =>
  JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')

const trimMetaDescription = (value: string, maxLength = 160) => {
  const clean = value.replace(/\s+/g, ' ').trim()
  return clean.length <= maxLength ? clean : `${clean.slice(0, maxLength - 1).trimEnd()}…`
}

/*
 * Memes balises que le <Head> de ProductPage, marquees data-next-head pour
 * que Next les reprenne a son compte une fois la page active.
 */
const headTagsFor = (product: Product, siteUrl: string) => {
  const baseName = getProductVariantMeta(product).baseName || product.name
  const url = `${siteUrl}/produit/${encodeURIComponent(product.slug)}`
  const image = product.image_url
    ? stripColorTag(product.image_url)
    : `${siteUrl}/og-hotgyaal.png`
  const absoluteImage = /^https?:\/\//i.test(image) ? image : `${siteUrl}${image.startsWith('/') ? '' : '/'}${image}`
  const title = `${baseName} | HOTGYAAL`
  const description = trimMetaDescription(
    product.description || `${baseName}, disponible sur HOTGYAAL.`,
  )

  const schema = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.name,
    description,
    image: [absoluteImage],
    sku: product.id,
    category: `${product.main_category} > ${product.sub_category}`,
    brand: { '@type': 'Brand', name: 'HOTGYAAL' },
    offers: {
      '@type': 'Offer',
      url,
      priceCurrency: 'XOF',
      price: product.price,
      availability: product.is_out_of_stock
        ? 'https://schema.org/OutOfStock'
        : 'https://schema.org/InStock',
      itemCondition: 'https://schema.org/NewCondition',
    },
  }

  const meta = (attribute: 'name' | 'property', key: string, content: string) =>
    `<meta ${attribute}="${key}" content="${escapeHtml(content)}" data-next-head=""/>`

  return [
    `<title data-next-head="">${escapeHtml(title)}</title>`,
    meta('name', 'description', description),
    meta('name', 'robots', 'index, follow, max-image-preview:large'),
    meta('property', 'og:type', 'product'),
    meta('property', 'og:site_name', 'HOTGYAAL'),
    meta('property', 'og:title', title),
    meta('property', 'og:description', description),
    meta('property', 'og:url', url),
    meta('property', 'og:image', absoluteImage),
    meta('name', 'twitter:card', 'summary_large_image'),
    meta('name', 'twitter:title', title),
    meta('name', 'twitter:description', description),
    meta('name', 'twitter:image', absoluteImage),
    `<link rel="canonical" href="${escapeHtml(url)}" data-next-head=""/>`,
    `<script type="application/ld+json" data-next-head="">${safeJson(schema)}</script>`,
    `<script id="${EMBEDDED_PRODUCT_ID}" type="application/json">${safeJson(product)}</script>`,
  ].join('')
}

const NOT_FOUND_TAGS =
  '<title data-next-head="">Produit introuvable | HOTGYAAL</title>' +
  '<meta name="robots" content="noindex, follow" data-next-head=""/>'

const FALLBACK_TAGS = '<title data-next-head="">HOTGYAAL</title>'

export const handleProduct = async (request: Request, env: Env, rawSlug: string) => {
  let slug: string
  try {
    slug = decodeURIComponent(rawSlug).trim().toLowerCase()
  } catch {
    slug = ''
  }

  // Sans en-tetes conditionnels : il nous faut le corps de la page, pas un 304.
  const shell = await env.ASSETS.fetch(new URL(SHELL_PATH, request.url).toString())
  if (!shell.ok || !shell.body) {
    return env.ASSETS.fetch(request)
  }

  const lookup = slug && isPublicDbConfigured(env) ? await findProduct(env, slug) : null
  const product = lookup?.product ?? null
  const tags = product
    ? headTagsFor(product, siteUrlOf(env))
    : lookup
      ? NOT_FOUND_TAGS
      : FALLBACK_TAGS

  const headers = new Headers(shell.headers)
  // Le contenu depend de la fiche : l'empreinte de la page commune ne vaut plus.
  headers.delete('ETag')
  headers.delete('Content-Length')
  headers.set('Cache-Control', 'public, max-age=0, must-revalidate')

  const rewritten = new HTMLRewriter()
    .on('head', {
      element(head) {
        head.append(tags, { html: true })
      },
    })
    .transform(shell)

  return new Response(request.method === 'HEAD' ? null : rewritten.body, {
    status: lookup && !product ? 404 : 200,
    headers,
  })
}
