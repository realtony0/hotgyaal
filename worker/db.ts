import type { Env } from './env'

/*
 * Acces a la base par l'API REST de Supabase (PostgREST), sans bibliotheque :
 * le Worker reste leger et ne consomme presque pas de temps de calcul.
 *
 * Deux cles : la cle publique, bornee par la RLS (lecture du catalogue), et la
 * cle de service, qui la contourne et ne sert qu'aux routes protegees.
 */

export class DbError extends Error {
  status: number
  code?: string

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export const isPublicDbConfigured = (env: Env) =>
  Boolean(env.SUPABASE_URL?.trim() && env.SUPABASE_PUBLISHABLE_KEY?.trim())

export const isServiceDbConfigured = (env: Env) =>
  Boolean(env.SUPABASE_URL?.trim() && env.SUPABASE_SERVICE_ROLE_KEY?.trim())

type Role = 'public' | 'service'

type RestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  body?: unknown
  /** Renvoie les lignes ecrites (Prefer: return=representation). */
  returning?: boolean
  /** Une seule ligne attendue : objet plutot que tableau. */
  single?: boolean
  /** Insere ou met a jour selon la cle primaire. */
  upsert?: boolean
  signal?: AbortSignal
}

export const rest = async <T>(
  env: Env,
  role: Role,
  path: string,
  options: RestOptions = {},
): Promise<T> => {
  const key =
    role === 'service' ? env.SUPABASE_SERVICE_ROLE_KEY?.trim() : env.SUPABASE_PUBLISHABLE_KEY?.trim()
  const baseUrl = env.SUPABASE_URL?.trim().replace(/\/+$/, '')
  if (!key || !baseUrl) {
    throw new DbError('Base non configurée.', 501)
  }

  const prefer = [
    options.returning ? 'return=representation' : 'return=minimal',
    options.upsert ? 'resolution=merge-duplicates' : '',
  ].filter(Boolean)

  const headers: Record<string, string> = {
    apikey: key,
    Authorization: `Bearer ${key}`,
  }
  if (options.method && options.method !== 'GET') {
    headers.Prefer = prefer.join(',')
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  if (options.single) {
    headers.Accept = 'application/vnd.pgrst.object+json'
  }

  const response = await fetch(`${baseUrl}/rest/v1/${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  })

  const text = await response.text()
  let payload: unknown = null
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
  }

  if (!response.ok) {
    const details = (payload ?? {}) as { message?: string; code?: string }
    throw new DbError(details.message || 'Base indisponible.', response.status, details.code)
  }

  return payload as T
}

/*
 * Toutes les lignes d'une lecture, page par page : l'API plafonne chaque
 * reponse a 1000 lignes, le catalogue peut en compter davantage.
 */
const PAGE_SIZE = 1000
const MAX_PAGES = 10

export const restAll = async <T>(env: Env, role: Role, path: string): Promise<T[]> => {
  const rows: T[] = []
  const separator = path.includes('?') ? '&' : '?'

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const chunk = await rest<T[]>(
      env,
      role,
      `${path}${separator}order=id.asc&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`,
    )
    rows.push(...(chunk ?? []))
    if (!chunk || chunk.length < PAGE_SIZE) {
      break
    }
  }

  return rows
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID_PATTERN.test(value)

/** Filtre `colonne=eq.valeur`, valeur echappee pour l'URL. */
export const eq = (column: string, value: string | number) =>
  `${column}=eq.${encodeURIComponent(String(value))}`
