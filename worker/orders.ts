import { DbError, eq, isPublicDbConfigured, isServiceDbConfigured, isUuid, rest } from './db'
import type { Env } from './env'
import { fail, json, methodNotAllowed, readJson } from './http'

/*
 * Creation de commande cote serveur : POST /api/orders.
 *
 * Le navigateur n'ecrit jamais dans la table orders : la RLS la ferme
 * entierement au role public. La boutique poste ici la commande, et c'est la
 * cle de service qui l'insere. Les prix sont relus en base pour ne pas faire
 * confiance aux montants envoyes par le client.
 */

const FOREIGN_KEY_VIOLATION = '23503'

type IncomingItem = {
  product_id: string
  product_name: string
  selected_size: string
  quantity: number
}

type CartLine = {
  product?: { id?: string; name?: string }
  selected_size?: string
  selected_color?: { label?: string } | null
  quantity?: number
}

type OrderRequest = {
  userId: string | null
  customerName: string
  customerEmail: string
  customerPhone: string
  shippingAddress: Record<string, unknown>
  items: Array<CartLine | IncomingItem>
}

/* Le panier envoie soit ses lignes telles quelles, soit des lignes aplaties. */
const toIncomingItems = (items: OrderRequest['items'] | undefined): IncomingItem[] => {
  if (!Array.isArray(items)) {
    return []
  }

  return items
    .map((item) => {
      const cart = item as CartLine
      if (cart?.product) {
        const size = String(cart.selected_size ?? '')
        return {
          product_id: String(cart.product.id ?? ''),
          product_name: String(cart.product.name ?? ''),
          selected_size: cart.selected_color?.label ? `${size} · ${cart.selected_color.label}` : size,
          quantity: Number(cart.quantity),
        }
      }

      const raw = (item ?? {}) as IncomingItem
      return {
        product_id: String(raw.product_id ?? ''),
        product_name: String(raw.product_name ?? ''),
        selected_size: String(raw.selected_size ?? ''),
        quantity: Number(raw.quantity),
      }
    })
    .filter((item) => item.product_id && Number.isFinite(item.quantity) && item.quantity > 0)
}

const message = (error: unknown, fallback: string) =>
  error instanceof DbError ? error.message : fallback

export const handleOrders = async (request: Request, env: Env) => {
  if (request.method !== 'POST') {
    return methodNotAllowed('POST')
  }

  /*
   * Cle de service absente : on ne bloque pas les ventes, la cle publique sert
   * de secours (elle ne passe que si la base accepte encore ces ecritures).
   */
  const useService = isServiceDbConfigured(env)
  if (!useService && !isPublicDbConfigured(env)) {
    return fail(501, 'Service non configuré.')
  }
  const role = useService ? 'service' : 'public'
  if (!useService) {
    console.warn('[hotgyaal] SUPABASE_SERVICE_ROLE_KEY absente : commande enregistree avec la cle publique')
  }

  const body = await readJson<OrderRequest>(request)
  const items = toIncomingItems(body.items)

  if (!items.length) {
    return fail(400, 'Le panier est vide.')
  }
  if (!body.customerName?.trim()) {
    return fail(400, 'Le nom est requis.')
  }

  // Les prix viennent de la base, pas du navigateur : un client ne fixe pas
  // le montant de sa commande.
  const productIds = Array.from(new Set(items.map((item) => item.product_id))).filter(isUuid)
  let products: Array<{ id: string; price: number | string }> = []
  if (productIds.length) {
    try {
      products = await rest(
        env,
        role,
        `products?select=id,name,price&id=in.(${productIds.join(',')})`,
      )
    } catch (error) {
      return fail(500, message(error, 'Catalogue indisponible.'))
    }
  }

  const priceById = new Map((products ?? []).map((product) => [product.id, Number(product.price)]))

  const lines = items.map((item) => {
    const unitPrice = priceById.get(item.product_id) ?? 0
    return {
      product_id: item.product_id,
      product_name: item.product_name,
      selected_size: item.selected_size,
      unit_price: unitPrice,
      quantity: item.quantity,
      subtotal: unitPrice * item.quantity,
    }
  })

  const totalAmount = lines.reduce((sum, line) => sum + line.subtotal, 0)

  let order: { id: string }
  try {
    order = await rest(env, role, 'orders', {
      method: 'POST',
      body: {
        user_id: body.userId ?? null,
        customer_name: body.customerName,
        customer_email: body.customerEmail ?? null,
        customer_phone: body.customerPhone ?? null,
        shipping_address: body.shippingAddress ?? {},
        total_amount: totalAmount,
        status: 'pending',
      },
      returning: true,
      single: true,
    })
  } catch (error) {
    return fail(500, message(error, 'Insertion impossible.'))
  }

  // Un article retire du catalogue ne doit pas faire perdre la commande :
  // on garde la ligne mais sans le lien produit.
  const buildRows = (keepLink: boolean) =>
    lines.map((line) => ({
      ...line,
      order_id: order.id,
      product_id: keepLink && priceById.has(line.product_id) ? line.product_id : null,
    }))

  const insertItems = (keepLink: boolean) =>
    rest(env, role, 'order_items', { method: 'POST', body: buildRows(keepLink) })

  try {
    try {
      await insertItems(true)
    } catch (error) {
      if (error instanceof DbError && error.code === FOREIGN_KEY_VIOLATION) {
        await insertItems(false)
      } else {
        throw error
      }
    }
  } catch (error) {
    // Pas de commande sans ses lignes : on retire l'en-tete orphelin.
    await rest(env, role, `orders?${eq('id', order.id)}`, { method: 'DELETE' }).catch(() => undefined)
    return fail(500, message(error, 'Insertion impossible.'))
  }

  return json({ order }, 201)
}
