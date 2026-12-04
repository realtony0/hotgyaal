/* Petits outils de reponse HTTP partages par les routes du Worker. */

const API_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Cache-Control': 'no-store', ...API_HEADERS, ...headers },
  })

export const fail = (status: number, message: string, headers: Record<string, string> = {}) =>
  json({ error: message }, status, headers)

export const methodNotAllowed = (allow: string) =>
  fail(405, 'Méthode non autorisée.', { Allow: allow })

/** Corps JSON de la requete, ou objet vide s'il est absent ou illisible. */
export const readJson = async <T extends object>(request: Request): Promise<Partial<T>> => {
  try {
    const parsed = (await request.json()) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Partial<T>) : {}
  } catch {
    return {}
  }
}
