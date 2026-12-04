import { useEffect, useState } from 'react'
import { getSupabase, isSupabaseConfigured } from '../lib/supabase'
import { nameForHex } from '../utils/colors'
import { galleryImagesOf } from '../utils/galleryPalette'

/*
 * Coloris tires de la galerie photo d'un produit, cote navigateur.
 *
 * - Les cartes du catalogue lisent un index leger servi par /api/coloris :
 *   une seule requete par visite donne les pastilles de toutes les fiches.
 * - Les photos d'un coloris ne sont demandees a la base que si la cliente
 *   touche une pastille : la liste du catalogue ne transporte pas les galeries.
 * - La fiche produit a deja ses photos et calcule sa palette sur place
 *   (voir utils/galleryPalette.ts).
 */

export type { GalleryColor, GalleryColorsResponse } from '../utils/galleryPalette'

export type GalleryIndexEntry = {
  /** Nombre de photos, donc de coloris */
  count: number
  mode: 'couleurs' | 'photos'
  colors: Array<{ hex: string | null; name: string | null }>
}

export type GalleryColorIndex = Record<string, GalleryIndexEntry>

/** Forme compacte renvoyee par /api/coloris (voir worker/coloris.ts). */
type WireEntry = {
  n: number
  m: 'c' | 'p'
  /** Teintes sans le diese, separees par des virgules, vide si inconnue */
  c: string
  /** Noms saisis dans l'administration, par position */
  l?: Record<string, string>
}

const expandEntry = (entry: WireEntry): GalleryIndexEntry => {
  const hexes = entry.c ? entry.c.split(',') : []
  return {
    count: entry.n,
    mode: entry.m === 'c' ? 'couleurs' : 'photos',
    colors: Array.from({ length: entry.n }, (_, index) => {
      const hex = hexes[index] ? `#${hexes[index]}` : null
      return { hex, name: entry.l?.[index] ?? (hex ? nameForHex(hex) : null) }
    }),
  }
}

let indexPromise: Promise<GalleryColorIndex> | null = null

/** Coloris par produit, pour les cartes du catalogue. */
export const fetchGalleryColorIndex = () => {
  if (!indexPromise) {
    indexPromise = fetch('/api/coloris')
      .then((response) =>
        response.ok
          ? (response.json() as Promise<{ index?: Record<string, WireEntry> }>)
          : { index: {} },
      )
      .then((payload) => {
        const index: GalleryColorIndex = {}
        Object.entries(payload.index ?? {}).forEach(([id, entry]) => {
          index[id] = expandEntry(entry)
        })
        return index
      })
      .catch(() => {
        indexPromise = null
        return {}
      })
  }
  return indexPromise
}

export const useGalleryColorIndex = () => {
  const [index, setIndex] = useState<GalleryColorIndex>({})

  useEffect(() => {
    let ignore = false
    void fetchGalleryColorIndex().then((value) => {
      if (!ignore) setIndex(value)
    })
    return () => {
      ignore = true
    }
  }, [])

  return index
}

const imagesCache = new Map<string, Promise<string[]>>()

/** Photos d'une fiche (principale puis galerie), lues en base a la demande. */
export const fetchGalleryImages = (productId: string) => {
  const cached = imagesCache.get(productId)
  if (cached) {
    return cached
  }

  const request: Promise<string[]> = (async () => {
    if (!isSupabaseConfigured) {
      return []
    }
    const { data, error } = await getSupabase()
      .from('products')
      .select('image_url,gallery_urls')
      .eq('id', productId)
      .maybeSingle()
    if (error || !data) {
      throw new Error(error?.message ?? 'Produit introuvable.')
    }
    return galleryImagesOf(data as { image_url: string | null; gallery_urls: string[] | null })
  })().catch(() => {
    // Echec passager : on retentera au prochain clic.
    imagesCache.delete(productId)
    return []
  })

  imagesCache.set(productId, request)
  return request
}

export const useGalleryImages = (productId: string, enabled: boolean) => {
  const [state, setState] = useState<{ id: string; images: string[] } | null>(null)

  useEffect(() => {
    if (!enabled) {
      return
    }

    let ignore = false
    void fetchGalleryImages(productId).then((images) => {
      if (!ignore) setState({ id: productId, images })
    })

    return () => {
      ignore = true
    }
  }, [enabled, productId])

  return state?.id === productId ? state.images : null
}

/** Libelle du coloris tel qu'il part dans la commande. */
export const describeGalleryColor = (index: number, name: string | null | undefined) =>
  name ? `Coloris ${index + 1} (${name})` : `Coloris ${index + 1}`
