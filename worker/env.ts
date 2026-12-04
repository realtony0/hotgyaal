/*
 * Liaisons et variables du Worker (voir wrangler.jsonc).
 *
 * Les secrets (SUPABASE_SERVICE_ROLE_KEY, ADMIN_ACCESS_CODE,
 * ADMIN_SESSION_SECRET) se posent avec `wrangler secret put` et ne figurent
 * jamais dans le depot ni dans le code envoye au navigateur.
 */
export interface Env {
  /** Pages et fichiers statiques exportes par Next (dossier out/). */
  ASSETS: Fetcher
  /** Bucket R2 des visuels. Absent : l'envoi d'images repond 501. */
  IMAGES?: R2Bucket

  SUPABASE_URL?: string
  SUPABASE_PUBLISHABLE_KEY?: string
  SUPABASE_SERVICE_ROLE_KEY?: string

  ADMIN_ACCESS_CODE?: string
  ADMIN_SESSION_SECRET?: string

  /** Domaine public du bucket, sans slash final. */
  R2_PUBLIC_BASE_URL?: string
  SITE_URL?: string
}

export const siteUrlOf = (env: Env) =>
  (env.SITE_URL?.trim() || 'https://hotgyaal.com').replace(/\/+$/, '')
