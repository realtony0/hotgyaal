import { handleAdmin } from './admin'
import { handleColoris } from './coloris'
import type { Env } from './env'
import { fail } from './http'
import { handleOrders } from './orders'
import { handleProduct } from './product'
import { handleSitemap } from './sitemap'
import { handleUpload } from './upload'

/*
 * Serveur de la boutique sur Cloudflare.
 *
 * Les pages et leurs fichiers sont statiques (dossier out/, exporte par Next)
 * et Cloudflare les sert directement, sans passer par ce Worker. Il n'est
 * appele que pour ce qui demande un serveur (voir run_worker_first dans
 * wrangler.jsonc) :
 *
 *   /api/orders        enregistrement d'une commande
 *   /api/admin/*       connexion et ecritures du back-office
 *   /api/upload        envoi des visuels vers R2
 *   /api/coloris       index des coloris pour les cartes du catalogue
 *   /produit/<slug>    fiche produit, avec ses balises de partage
 *   /sitemap.xml       plan du site
 */

const route = async (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> => {
  const { pathname } = new URL(request.url)
  const path = pathname.replace(/\/+$/, '') || '/'

  if (path === '/api/orders') {
    return handleOrders(request, env)
  }
  if (path === '/api/upload') {
    return handleUpload(request, env)
  }
  if (path === '/api/coloris') {
    return handleColoris(request, env, ctx)
  }
  if (path.startsWith('/api/admin/')) {
    return handleAdmin(request, env, path.slice('/api/admin/'.length))
  }
  if (path.startsWith('/api/') || path === '/api') {
    return fail(404, 'Route inconnue.')
  }

  if (path === '/sitemap.xml' && (request.method === 'GET' || request.method === 'HEAD')) {
    return handleSitemap(env)
  }

  const product = /^\/produit\/([^/]+)$/.exec(path)
  if (product && (request.method === 'GET' || request.method === 'HEAD')) {
    return handleProduct(request, env, product[1])
  }

  return env.ASSETS.fetch(request)
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      return await route(request, env, ctx)
    } catch (error) {
      console.error('[hotgyaal] erreur du Worker', error)
      if (new URL(request.url).pathname.startsWith('/api/')) {
        return fail(500, 'Erreur interne.')
      }
      // Une page vaut mieux qu'une erreur : on laisse Cloudflare la servir.
      return env.ASSETS.fetch(request)
    }
  },
} satisfies ExportedHandler<Env>
