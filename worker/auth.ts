import type { Env } from './env'

/*
 * Autorisation de l'administration, cote serveur.
 *
 * Le code d'acces est un secret du Worker, verifie par /api/admin/login, qui
 * pose un cookie signe. Les routes d'administration n'agissent que sur
 * presentation de ce cookie, et toute ecriture passe par la cle de service,
 * jamais par le navigateur.
 */

const COOKIE_NAME = 'hg_admin'
const SESSION_TTL_MS = 1000 * 60 * 60 * 12 // 12 h

const encoder = new TextEncoder()

const adminCodeOf = (env: Env) => env.ADMIN_ACCESS_CODE?.trim() || ''

const sessionSecretOf = (env: Env) =>
  env.ADMIN_SESSION_SECRET?.trim() ||
  // a defaut d'un secret dedie, on en derive un du code : moins ideal, mais le
  // cookie reste inforgeable sans connaitre le code.
  `derived:${adminCodeOf(env)}`

export const isAdminConfigured = (env: Env) => Boolean(adminCodeOf(env))

const toBase64Url = (bytes: Uint8Array) => {
  let binary = ''
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte)
  })
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const fromBase64Url = (value: string) => {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4))
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

const hmacKey = (env: Env) =>
  crypto.subtle.importKey(
    'raw',
    encoder.encode(sessionSecretOf(env)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  )

/*
 * Comparaison a temps constant, pour ne pas fuiter le code par la latence :
 * on compare les empreintes, de longueur fixe, octet par octet sans s'arreter
 * au premier ecart.
 */
const safeEqual = async (a: string, b: string) => {
  const [da, db] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ])
  const ba = new Uint8Array(da)
  const bb = new Uint8Array(db)
  let diff = 0
  for (let index = 0; index < ba.length; index += 1) {
    diff |= ba[index] ^ bb[index]
  }
  return diff === 0
}

export const verifyAdminCode = async (env: Env, code: string) => {
  const expected = adminCodeOf(env)
  if (!expected) {
    return false
  }
  return safeEqual((code ?? '').trim(), expected)
}

/** Jeton = charge utile (expiration) + signature HMAC. Inforgeable sans le secret. */
export const issueAdminToken = async (env: Env) => {
  const payload = toBase64Url(
    encoder.encode(JSON.stringify({ exp: Date.now() + SESSION_TTL_MS })),
  )
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(env), encoder.encode(payload))
  return `${payload}.${toBase64Url(new Uint8Array(signature))}`
}

const isTokenValid = async (env: Env, token: string | undefined) => {
  if (!token || !isAdminConfigured(env)) {
    return false
  }

  const [payload, signature] = token.split('.')
  if (!payload || !signature) {
    return false
  }

  try {
    const valid = await crypto.subtle.verify(
      'HMAC',
      await hmacKey(env),
      fromBase64Url(signature),
      encoder.encode(payload),
    )
    if (!valid) {
      return false
    }

    const { exp } = JSON.parse(new TextDecoder().decode(fromBase64Url(payload))) as {
      exp?: number
    }
    return typeof exp === 'number' && exp > Date.now()
  } catch {
    return false
  }
}

const readCookie = (request: Request, name: string) => {
  const header = request.headers.get('Cookie')
  if (!header) {
    return undefined
  }
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === name) {
      try {
        return decodeURIComponent(rest.join('='))
      } catch {
        return undefined
      }
    }
  }
  return undefined
}

export const isAdminRequest = (request: Request, env: Env) =>
  isTokenValid(env, readCookie(request, COOKIE_NAME))

/* En local (http://localhost), un cookie Secure ne serait jamais renvoye. */
const secureFlag = (request: Request) =>
  new URL(request.url).protocol === 'https:' ? '; Secure' : ''

export const adminCookie = (request: Request, token: string) =>
  `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}; ` +
  `HttpOnly; SameSite=Lax${secureFlag(request)}`

export const clearedAdminCookie = (request: Request) =>
  `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secureFlag(request)}`

/*
 * Une ecriture d'administration doit venir du site lui-meme. Les navigateurs
 * joignent l'en-tete Origin aux requetes qui modifient : s'il designe un autre
 * site, on refuse, meme avec un cookie valide.
 */
export const isSameOrigin = (request: Request) => {
  const origin = request.headers.get('Origin')
  if (!origin) {
    return true
  }
  try {
    return new URL(origin).host === new URL(request.url).host
  } catch {
    return false
  }
}
