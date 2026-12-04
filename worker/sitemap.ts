import { isPublicDbConfigured, restAll } from './db'
import { siteUrlOf, type Env } from './env'

/*
 * Plan du site : GET /sitemap.xml.
 *
 * Un plan incomplet vaut mieux qu'un plan qui reference des produits
 * inexistants : si la base ne repond pas, on ne publie que les pages fixes.
 */

type Entry = {
  path: string
  changefreq: 'daily' | 'weekly' | 'monthly'
  priority: number
  lastmod?: string
}

const STATIC_ROUTES: Entry[] = [
  { path: '/', changefreq: 'daily', priority: 1.0 },
  { path: '/boutique', changefreq: 'daily', priority: 0.95 },
  { path: '/sport', changefreq: 'daily', priority: 0.9 },
  { path: '/contact', changefreq: 'weekly', priority: 0.8 },
  { path: '/faq', changefreq: 'weekly', priority: 0.7 },
  { path: '/cgv-retours', changefreq: 'monthly', priority: 0.5 },
  { path: '/confidentialite', changefreq: 'monthly', priority: 0.5 },
]

const CACHE_MS = 60 * 60 * 1000

const escapeXml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

const parseIsoDate = (value: string | null | undefined) => {
  if (!value) {
    return undefined
  }
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

type Row = { slug: string; updated_at: string | null; created_at: string | null }

const productEntries = async (env: Env): Promise<Entry[]> => {
  if (!isPublicDbConfigured(env)) {
    return []
  }

  let rows: Row[]
  try {
    rows = await restAll<Row>(env, 'public', 'products?select=slug,updated_at,created_at')
  } catch (error) {
    console.error('[hotgyaal] plan de site sans produits', error)
    return []
  }

  // Un slug n'apparait qu'une fois, avec sa date de mise a jour la plus recente.
  const bySlug = new Map<string, Row>()
  ;(rows ?? []).forEach((row) => {
    if (!row.slug) {
      return
    }
    const current = bySlug.get(row.slug)
    const isNewer =
      current && new Date(row.updated_at ?? 0).getTime() > new Date(current.updated_at ?? 0).getTime()
    if (!current || isNewer) {
      bySlug.set(row.slug, row)
    }
  })

  return Array.from(bySlug.values()).map((row) => ({
    path: `/produit/${encodeURIComponent(row.slug)}`,
    changefreq: 'weekly',
    priority: 0.85,
    lastmod: parseIsoDate(row.updated_at) || parseIsoDate(row.created_at),
  }))
}

let memory: { expiresAt: number; body: string } | null = null

export const handleSitemap = async (env: Env) => {
  if (!memory || memory.expiresAt <= Date.now()) {
    const siteUrl = siteUrlOf(env)
    const products = await productEntries(env)
    const entries = [...STATIC_ROUTES, ...products]

    const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries
  .map(
    (entry) => `  <url>
    <loc>${escapeXml(`${siteUrl}${entry.path}`)}</loc>
    ${entry.lastmod ? `<lastmod>${entry.lastmod}</lastmod>` : ''}
    <changefreq>${entry.changefreq}</changefreq>
    <priority>${entry.priority.toFixed(1)}</priority>
  </url>`,
  )
  .join('\n')}
</urlset>`

    // Sans produits (base muette), on ne garde pas ce plan reduit en memoire.
    if (!products.length) {
      return new Response(body, {
        headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'no-store' },
      })
    }
    memory = { expiresAt: Date.now() + CACHE_MS, body }
  }

  return new Response(memory.body, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400',
    },
  })
}
