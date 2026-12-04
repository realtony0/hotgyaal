import {
  adminCookie,
  clearedAdminCookie,
  isAdminRequest,
  isSameOrigin,
  issueAdminToken,
  verifyAdminCode,
} from './auth'
import { forgetColorisIndex } from './coloris'
import { DbError, eq, isServiceDbConfigured, rest } from './db'
import type { Env } from './env'
import { fail, json, methodNotAllowed, readJson } from './http'

/*
 * Routes d'administration : /api/admin/*.
 *
 * Le navigateur n'ecrit jamais directement en base. Il passe ici, ou le cookie
 * de session est verifie avant toute action faite avec la cle de service.
 */

const ORDER_STATUSES = ['pending', 'paid', 'processing', 'shipped', 'delivered', 'cancelled']

const SETTINGS_ROW_ID = 1

type WriteBody = { payload?: unknown; id?: string }

/* Erreur de base : on renvoie le message, utile a l'administratrice. */
const dbFailure = (error: unknown, status: number) =>
  fail(status, error instanceof DbError ? error.message : 'Base indisponible.')

const login = async (request: Request, env: Env) => {
  if (request.method !== 'POST') {
    return methodNotAllowed('POST')
  }

  const { code } = await readJson<{ code: unknown }>(request)
  if (!(await verifyAdminCode(env, String(code ?? '')))) {
    return fail(401, 'Code incorrect.')
  }

  return json({ ok: true }, 200, { 'Set-Cookie': adminCookie(request, await issueAdminToken(env)) })
}

const logout = (request: Request) =>
  json({ ok: true }, 200, { 'Set-Cookie': clearedAdminCookie(request) })

/* Fiches et categories : meme forme, seule la table change. */
const writeTable = async (
  request: Request,
  env: Env,
  table: 'products' | 'store_categories',
  resultKey: 'product' | 'category',
  missingMessage: string,
) => {
  if (request.method === 'POST') {
    const { payload, id } = await readJson<WriteBody>(request)
    if (!payload || typeof payload !== 'object') {
      return fail(400, missingMessage)
    }

    try {
      const row = await rest<unknown>(env, 'service', id ? `${table}?${eq('id', id)}` : table, {
        method: id ? 'PATCH' : 'POST',
        body: payload,
        returning: true,
        single: true,
      })
      return json({ [resultKey]: row })
    } catch (error) {
      return dbFailure(error, 400)
    }
  }

  if (request.method === 'DELETE') {
    const { id } = await readJson<WriteBody>(request)
    if (!id) {
      return fail(400, 'Identifiant manquant.')
    }

    try {
      await rest(env, 'service', `${table}?${eq('id', id)}`, { method: 'DELETE' })
      return json({ ok: true })
    } catch (error) {
      return dbFailure(error, 400)
    }
  }

  return methodNotAllowed('POST, DELETE')
}

const orders = async (request: Request, env: Env) => {
  if (request.method === 'GET') {
    try {
      const rows = await rest<unknown[]>(
        env,
        'service',
        'orders?select=*,order_items(*)&order=created_at.desc',
      )
      return json({ orders: rows ?? [] })
    } catch (error) {
      return dbFailure(error, 500)
    }
  }

  if (request.method === 'PATCH') {
    const { id, status } = await readJson<{ id: string; status: string }>(request)
    if (!id || !status || !ORDER_STATUSES.includes(status)) {
      return fail(400, 'Requête invalide.')
    }

    try {
      await rest(env, 'service', `orders?${eq('id', id)}`, { method: 'PATCH', body: { status } })
      return json({ ok: true })
    } catch (error) {
      return dbFailure(error, 500)
    }
  }

  if (request.method === 'DELETE') {
    const { id } = await readJson<{ id: string }>(request)
    if (!id) {
      return fail(400, 'Identifiant manquant.')
    }

    try {
      await rest(env, 'service', `orders?${eq('id', id)}`, { method: 'DELETE' })
      return json({ ok: true })
    } catch (error) {
      return dbFailure(error, 500)
    }
  }

  return methodNotAllowed('GET, PATCH, DELETE')
}

const settings = async (request: Request, env: Env) => {
  if (request.method !== 'PUT') {
    return methodNotAllowed('PUT')
  }

  const { payload } = await readJson<{ payload: Record<string, unknown> }>(request)
  if (!payload || typeof payload !== 'object') {
    return fail(400, 'Réglages manquants.')
  }

  try {
    const row = await rest<unknown>(env, 'service', 'store_settings?on_conflict=id', {
      method: 'POST',
      body: { id: SETTINGS_ROW_ID, ...payload },
      returning: true,
      single: true,
      upsert: true,
    })
    return json({ settings: row })
  } catch (error) {
    return dbFailure(error, 400)
  }
}

export const handleAdmin = async (request: Request, env: Env, route: string) => {
  if (request.method !== 'GET' && !isSameOrigin(request)) {
    return fail(403, 'Origine refusée.')
  }

  if (route === 'login') {
    return login(request, env)
  }
  if (route === 'logout') {
    return logout(request)
  }
  if (route === 'session') {
    return json({ isAdmin: await isAdminRequest(request, env) })
  }

  if (!['orders', 'products', 'categories', 'settings'].includes(route)) {
    return fail(404, 'Route inconnue.')
  }

  if (!(await isAdminRequest(request, env))) {
    return fail(401, 'Authentification requise.')
  }
  if (!isServiceDbConfigured(env)) {
    return fail(501, 'Service non configuré.')
  }

  if (route === 'orders') {
    return orders(request, env)
  }
  if (route === 'products') {
    const response = await writeTable(request, env, 'products', 'product', 'Données produit manquantes.')
    if (response.ok) {
      // Les photos, donc les coloris, ont pu changer.
      await forgetColorisIndex(request)
    }
    return response
  }
  if (route === 'categories') {
    return writeTable(request, env, 'store_categories', 'category', 'Données catégorie manquantes.')
  }
  return settings(request, env)
}
