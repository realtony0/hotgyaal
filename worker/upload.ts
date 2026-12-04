import { isAdminRequest, isSameOrigin } from './auth'
import type { Env } from './env'
import { fail, json, methodNotAllowed } from './http'

/*
 * Reception des visuels envoyes depuis le back-office : POST /api/upload.
 *
 * Le corps de la requete est le fichier brut, depose tel quel dans le bucket
 * R2 lie au Worker. Aucun identifiant de stockage a gerer : la liaison suffit.
 */

const MAX_UPLOAD_BYTES = 4 * 1024 * 1024

const EXTENSION_BY_TYPE: Record<string, string> = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/avif': 'avif',
}

const ALLOWED_FOLDERS = new Set(['products', 'categories'])

export const handleUpload = async (request: Request, env: Env) => {
  if (request.method !== 'POST') {
    return methodNotAllowed('POST')
  }

  // Seule l'administration televerse des visuels : sans ce controle, n'importe
  // qui pourrait deposer des fichiers arbitraires sur le bucket public.
  if (!isSameOrigin(request)) {
    return fail(403, 'Origine refusée.')
  }
  if (!(await isAdminRequest(request, env))) {
    return fail(401, 'Authentification requise.')
  }

  // 501 signale au client que R2 n'est pas branche : il bascule alors sur le
  // stockage Supabase plutot que d'echouer.
  const publicBase = env.R2_PUBLIC_BASE_URL?.trim().replace(/\/+$/, '')
  if (!env.IMAGES || !publicBase) {
    return fail(501, 'Stockage R2 non configuré.')
  }

  const contentType = (request.headers.get('Content-Type') || '').split(';')[0].trim()
  const extension = EXTENSION_BY_TYPE[contentType]
  if (!extension) {
    return fail(415, 'Format d’image non pris en charge.')
  }

  const folderParam = new URL(request.url).searchParams.get('folder') ?? ''
  const folder = ALLOWED_FOLDERS.has(folderParam) ? folderParam : 'products'

  // On refuse sur l'en-tete avant de lire quoi que ce soit.
  if (Number(request.headers.get('Content-Length') || 0) > MAX_UPLOAD_BYTES) {
    return fail(413, 'Image trop lourde (4 Mo maximum).')
  }

  let body: ArrayBuffer
  try {
    body = await request.arrayBuffer()
  } catch {
    return fail(400, 'Lecture du fichier impossible.')
  }

  if (body.byteLength > MAX_UPLOAD_BYTES) {
    return fail(413, 'Image trop lourde (4 Mo maximum).')
  }
  if (!body.byteLength) {
    return fail(400, 'Fichier vide.')
  }

  const key = `${folder}/${crypto.randomUUID()}.${extension}`

  try {
    await env.IMAGES.put(key, body, {
      httpMetadata: {
        contentType,
        // Les visuels produit ne changent pas une fois publies : on autorise
        // un cache long cote CDN et navigateur.
        cacheControl: 'public, max-age=31536000, immutable',
      },
    })
  } catch (error) {
    console.error('[hotgyaal] envoi R2 impossible', error)
    return fail(502, "L'envoi de l'image a échoué.")
  }

  return json({ url: `${publicBase}/${key}` }, 201)
}
