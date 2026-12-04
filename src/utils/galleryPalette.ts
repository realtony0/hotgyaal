import { readColorTag } from './colorTag'
import { deltaE, hexToRgb, nameForHex, rgbToLab } from './colors'

/*
 * Palette de coloris d'une fiche, lue sur ses photos.
 *
 * Beaucoup de fiches n'ont qu'un nom mais une galerie de 10 a 25 photos : une
 * photo par coloris. La teinte de chaque photo est rangee dans le fragment de
 * son adresse (voir colorTag.ts) : l'administration l'y inscrit a
 * l'enregistrement, et scripts/backfill-color-tags.mjs l'a fait pour les
 * fiches plus anciennes. Tout se calcule donc a partir des adresses, sans
 * telecharger d'image, aussi bien dans le navigateur que dans le Worker.
 */

export type GalleryColor = {
  /** Photo du coloris */
  url: string
  /** Teinte de l'article, ou null si elle n'est pas connue */
  hex: string | null
  /** Nom de la teinte ("Rouge", "Bleu marine"...) */
  name: string | null
}

export type GalleryColorsResponse = {
  /**
   * "couleurs" : les teintes se distinguent bien, on affiche des pastilles
   * unies. "photos" : elles se ressemblent trop (baskets blanches a details
   * colores, par exemple) ou ne sont pas connues, on affiche des vignettes.
   */
  mode: 'couleurs' | 'photos'
  colors: GalleryColor[]
}

/*
 * Deux teintes a moins de cet ecart se confondent sur une pastille de 30 px.
 * Mesure sur le catalogue : les galeries de coloris unis (leggings, sacs,
 * t-shirts, jupes) gardent 48 a 53 % de teintes distinctes a cet ecart, les
 * baskets blanches a details colores 19 a 22 %.
 */
const SAME_COLOR_DELTA = 20
/** Part minimale de teintes distinctes pour afficher des pastilles unies. */
const DISTINCT_RATIO_FOR_SWATCHES = 0.4

/*
 * Petites galeries (2 a 4 photos) : ce sont souvent des angles du meme article
 * (face, dos, detail). On n'y affiche des pastilles que si toutes les teintes
 * s'ecartent nettement. Mesure : coloris reels a 18 minimum, vues d'un meme
 * jean ou pantalon a 3 maximum.
 */
const SMALL_GALLERY_SIZE = 4
const SMALL_GALLERY_MIN_DELTA = 12

/** Photos d'une fiche, sans doublon : la photo principale puis la galerie. */
export const galleryImagesOf = (product: {
  image_url?: string | null
  gallery_urls?: string[] | null
}) =>
  Array.from(
    new Set([product.image_url, ...(product.gallery_urls ?? [])].filter(Boolean) as string[]),
  )

/*
 * Des pastilles unies n'ont de sens que si les teintes se distinguent. Sur des
 * baskets blanches a details colores, toutes les teintes tombent dans les
 * gris : on affiche alors les photos.
 */
export const chooseGalleryMode = (hexes: Array<string | null>): 'couleurs' | 'photos' => {
  const known = hexes.filter(Boolean) as string[]
  if (known.length < 2 || known.length < hexes.length * 0.8) {
    return 'photos'
  }

  const labs = known.map((hex) => rgbToLab(...hexToRgb(hex)))

  if (labs.length <= SMALL_GALLERY_SIZE) {
    const allApart = labs.every((lab, index) =>
      labs.slice(index + 1).every((other) => deltaE(lab, other) >= SMALL_GALLERY_MIN_DELTA),
    )
    return allApart ? 'couleurs' : 'photos'
  }

  const distinct: typeof labs = []
  labs.forEach((lab) => {
    if (!distinct.some((existing) => deltaE(existing, lab) < SAME_COLOR_DELTA)) {
      distinct.push(lab)
    }
  })

  return distinct.length / labs.length >= DISTINCT_RATIO_FOR_SWATCHES ? 'couleurs' : 'photos'
}

/** Palette d'une fiche a partir des adresses de ses photos. */
export const paletteFromImages = (images: string[]): GalleryColorsResponse => {
  const tags = images.map(readColorTag)
  const colors: GalleryColor[] = images.map((url, index) => {
    const hex = tags[index].hex ?? null
    return {
      url,
      hex,
      // Le nom saisi dans l'administration l'emporte sur le nom devine.
      name: tags[index].name ?? (hex ? nameForHex(hex) : null),
    }
  })

  /*
   * Affichage : celui choisi dans l'administration s'il existe. Une palette
   * entierement nommee a la main a ete validee par la boutique : pastilles.
   * Sinon, on decide d'apres les teintes.
   */
  const mode =
    tags[0]?.display === 'pastilles'
      ? 'couleurs'
      : tags[0]?.display === 'photos'
        ? 'photos'
        : tags.length > 0 && tags.every((tag) => tag.name && tag.hex)
          ? 'couleurs'
          : chooseGalleryMode(colors.map((color) => color.hex))

  return { mode, colors }
}
