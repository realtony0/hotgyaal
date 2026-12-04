import { useEffect, useMemo, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { ColorSwatches } from '../components/ColorSwatches'
import { GalleryColorPicker } from '../components/GalleryColorPicker'
import { useCart } from '../context/CartContext'
import { isSupabaseConfigured, resolveCatalogErrorMessage } from '../lib/supabase'
import { describeGalleryColor } from '../services/galleryColors'
import { getProductWithVariants, getVariantsOf, normalizeProduct } from '../services/products'
import type { Product } from '../types'
import { formatCurrency } from '../utils/format'
import { getProductVariantMeta } from '../utils/products'
import {
  buildShareUrl,
  buildWhatsAppShareUrl,
  canUseNativeShare,
  copyToClipboard,
  shareWithFallback,
} from '../utils/share'
import { stripColorTag } from '../utils/colorTag'
import { galleryImagesOf, paletteFromImages } from '../utils/galleryPalette'
import { toAbsoluteUrl } from '../utils/site'

const trimMetaDescription = (value: string, maxLength = 160) => {
  const clean = value.replace(/\s+/g, ' ').trim()
  if (clean.length <= maxLength) {
    return clean
  }

  return `${clean.slice(0, maxLength - 1).trimEnd()}…`
}

/*
 * Fiche deposee dans la page par le Worker (worker/product.ts), sous forme de
 * JSON inerte. Elle ne sert qu'une fois, pour le slug demande.
 */
const EMBEDDED_PRODUCT_ID = 'hg-produit'

const readEmbeddedProduct = (slug: string): Product | null => {
  if (typeof document === 'undefined') {
    return null
  }

  const node = document.getElementById(EMBEDDED_PRODUCT_ID)
  if (!node?.textContent) {
    return null
  }

  try {
    const parsed = normalizeProduct(JSON.parse(node.textContent) as Product)
    return parsed.slug.trim().toLowerCase() === slug ? parsed : null
  } catch {
    return null
  }
}

type ProductPageProps = {
  initialProduct?: Product | null
  initialVariants?: Product[]
}

export const ProductPage = ({
  initialProduct = null,
  initialVariants = [],
}: ProductPageProps) => {
  const router = useRouter()
  const slugParam = router.query.slug
  const slug = Array.isArray(slugParam) ? slugParam[0] : slugParam

  const { addToCart } = useCart()

  const [product, setProduct] = useState<Product | null>(initialProduct)
  const [variants, setVariants] = useState<Product[]>(initialVariants)
  const [selectedSize, setSelectedSize] = useState('')
  const [quantity, setQuantity] = useState(1)
  const [activeImage, setActiveImage] = useState<string | null>(initialProduct?.image_url ?? null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [shareFeedback, setShareFeedback] = useState<string | null>(null)

  const [loading, setLoading] = useState(!initialProduct)
  const [error, setError] = useState<string | null>(null)

  const normalizeSlug = (value: string) => value.trim().toLowerCase()

  useEffect(() => {
    if (!router.isReady) {
      return
    }

    if (!slug) {
      setProduct(null)
      setVariants([])
      setLoading(false)
      setError('Produit introuvable.')
      return
    }

    const normalizedSlug = normalizeSlug(slug)

    if (product && normalizeSlug(product.slug) === normalizedSlug) {
      setLoading(false)
      setError(null)
      return
    }

    const inMemoryVariant = variants.find(
      (variant) => normalizeSlug(variant.slug) === normalizedSlug,
    )

    if (inMemoryVariant) {
      setProduct(inMemoryVariant)
      setActiveImage(inMemoryVariant.image_url)
      setError(null)
      setLoading(false)
      return
    }

    if (!isSupabaseConfigured) {
      setProduct(null)
      setVariants([])
      setLoading(false)
      setError(resolveCatalogErrorMessage('Supabase non configure'))
      return
    }

    /*
     * A l'ouverture directe d'une fiche, le Worker a deja lu le produit pour
     * remplir les balises de partage : il le glisse dans la page, on l'affiche
     * sans attendre. Ses declinaisons de couleur arrivent juste apres ; elles
     * ne remplacent l'affichage que si la cliente est toujours sur cette fiche.
     */
    const embedded = readEmbeddedProduct(normalizedSlug)
    if (embedded) {
      setProduct(embedded)
      setVariants([embedded])
      setActiveImage(embedded.image_url)
      setError(null)
      setLoading(false)

      void getVariantsOf(embedded).then((related) => {
        setVariants((current) =>
          current.length === 1 && current[0].id === embedded.id ? related : current,
        )
      })
      return
    }

    let ignore = false

    const loadProduct = async () => {
      try {
        setLoading(true)

        // Deux requetes ciblees : la fiche et ses declinaisons. Avant, la page
        // rapatriait les 600 produits du catalogue pour n'en afficher qu'un.
        const { product: data, variants: related } =
          await getProductWithVariants(normalizedSlug)
        if (ignore) {
          return
        }

        if (!data) {
          setProduct(null)
          setVariants([])
          setError('Produit introuvable.')
          return
        }

        setProduct(data)
        setVariants(related)
        setActiveImage(data.image_url)
        setError(null)
      } catch (loadError) {
        if (!ignore) {
          setProduct(null)
          setVariants([])
          setError(resolveCatalogErrorMessage(loadError))
        }
      } finally {
        if (!ignore) {
          setLoading(false)
        }
      }
    }

    void loadProduct()

    return () => {
      ignore = true
    }
  }, [router.isReady, slug, product, variants])

  const gallery = useMemo(() => {
    if (!product) {
      return []
    }

    return galleryImagesOf(product)
  }, [product])

  /*
   * Une fiche sans declinaisons nommees mais avec plusieurs photos : chaque
   * photo est un coloris. On les presente en palette, et le coloris choisi
   * accompagne l'article dans le panier.
   */
  const galleryIsColors = variants.length <= 1 && gallery.length >= 2
  // Les teintes sont inscrites dans l'adresse des photos : rien a telecharger.
  const galleryColors = useMemo(
    () => (galleryIsColors ? paletteFromImages(gallery) : null),
    [gallery, galleryIsColors],
  )
  const galleryColorsLoading = false

  const requestedColorIndex = useMemo(() => {
    const raw = Array.isArray(router.query.coloris) ? router.query.coloris[0] : router.query.coloris
    const parsed = Number(raw)
    return Number.isInteger(parsed) && parsed >= 1 ? parsed - 1 : 0
  }, [router.query.coloris])

  const [selectedColorIndex, setSelectedColorIndex] = useState(0)

  // Le lien partage peut viser un coloris precis (?coloris=5).
  useEffect(() => {
    if (!galleryIsColors) {
      return
    }

    const index = requestedColorIndex < gallery.length ? requestedColorIndex : 0
    setSelectedColorIndex(index)
    setActiveImage(gallery[index] ?? null)
  }, [gallery, galleryIsColors, requestedColorIndex])

  const selectedGalleryColor = galleryIsColors
    ? (galleryColors?.colors[selectedColorIndex] ?? null)
    : null

  const handleGalleryColorChange = (index: number) => {
    if (!product) {
      return
    }

    setSelectedColorIndex(index)
    setActiveImage(gallery[index] ?? null)
    setFeedback(null)

    void router.replace(
      index > 0 ? `/produit/${product.slug}?coloris=${index + 1}` : `/produit/${product.slug}`,
      undefined,
      { shallow: true, scroll: false },
    )
  }

  const availableSizes = useMemo(() => {
    if (!product) {
      return []
    }

    const cleaned = (product.sizes ?? []).map((size) => size.trim()).filter(Boolean)
    return cleaned.length ? Array.from(new Set(cleaned)) : ['Taille unique']
  }, [product])

  useEffect(() => {
    if (!availableSizes.length) {
      setSelectedSize('')
      return
    }

    setSelectedSize((current) =>
      current && availableSizes.includes(current) ? current : availableSizes[0],
    )
  }, [availableSizes])

  const productMeta = useMemo(
    () => (product ? getProductVariantMeta(product) : null),
    [product],
  )

  const productSeo = useMemo(() => {
    if (!product) {
      return null
    }

    const productPath = `/produit/${encodeURIComponent(product.slug)}`
    const url = toAbsoluteUrl(productPath)
    const image = product.image_url
      ? toAbsoluteUrl(stripColorTag(product.image_url))
      : toAbsoluteUrl('/og-hotgyaal.png')
    const title = `${productMeta?.baseName ?? product.name} | HOTGYAAL`
    const description = trimMetaDescription(
      product.description ||
        `${productMeta?.baseName ?? product.name}, disponible sur HOTGYAAL.`,
    )

    const schema = {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: product.name,
      description,
      image: [image],
      sku: product.id,
      category: `${product.main_category} > ${product.sub_category}`,
      brand: {
        '@type': 'Brand',
        name: 'HOTGYAAL',
      },
      offers: {
        '@type': 'Offer',
        url,
        priceCurrency: 'XOF',
        price: product.price,
        availability: product.is_out_of_stock
          ? 'https://schema.org/OutOfStock'
          : 'https://schema.org/InStock',
        itemCondition: 'https://schema.org/NewCondition',
      },
    }

    return {
      title,
      description,
      url,
      image,
      schema: JSON.stringify(schema),
    }
  }, [product, productMeta?.baseName])

  useEffect(() => {
    if (typeof window === 'undefined' || variants.length === 0) {
      return
    }

    const urls = Array.from(
      new Set(
        variants.flatMap((variant) =>
          [variant.image_url, ...(variant.gallery_urls ?? [])].filter(Boolean),
        ) as string[],
      ),
    )

    urls.forEach((url) => {
      const image = new window.Image()
      image.decoding = 'async'
      image.src = url
    })
  }, [variants])

  const handleVariantChange = (variant: Product) => {
    if (!product || variant.id === product.id) {
      return
    }

    setProduct(variant)
    setActiveImage(variant.image_url)
    setFeedback(null)
    setQuantity(1)

    void router.replace(`/produit/${variant.slug}`, undefined, {
      shallow: true,
      scroll: false,
    })
  }

  const handleAddToCart = () => {
    if (!product) {
      return
    }

    if (product.is_out_of_stock) {
      setFeedback('Article temporairement en rupture.')
      return
    }

    const size = selectedSize || availableSizes[0] || 'Taille unique'
    const color = galleryIsColors
      ? {
          index: selectedColorIndex,
          label: describeGalleryColor(selectedColorIndex, selectedGalleryColor?.name),
          image_url: gallery[selectedColorIndex] ?? product.image_url ?? '',
          hex: selectedGalleryColor?.hex ?? null,
        }
      : null

    addToCart(product, size, quantity, color)
    setFeedback(color ? `Ajouté au panier : ${color.label}, taille ${size}.` : 'Ajouté au panier.')
  }

  // Le lien partage garde le coloris affiche.
  const currentProductPath = () =>
    product && galleryIsColors && selectedColorIndex > 0
      ? `/produit/${product.slug}?coloris=${selectedColorIndex + 1}`
      : `/produit/${product?.slug ?? ''}`

  const announceShare = (message: string) => {
    setShareFeedback(message)
    window.setTimeout(() => {
      setShareFeedback(null)
    }, 2600)
  }

  const handleCopyLink = async () => {
    if (!product) {
      return
    }

    const url = buildShareUrl(currentProductPath())
    const copied = await copyToClipboard(url)

    announceShare(
      copied ? 'Lien copié.' : 'Copie impossible. Copiez le lien depuis la barre d’adresse.',
    )
  }

  const handleShareProduct = async () => {
    if (!product) {
      return
    }

    const url = buildShareUrl(currentProductPath())
    const text = `Regarde cet article : ${product.name}`

    /*
     * Sur mobile, le menu de partage du systeme couvre WhatsApp, les SMS et le
     * reste. Ailleurs il n'existe pas : on ouvre alors directement WhatsApp,
     * qui est le canal de la boutique.
     */
    if (canUseNativeShare()) {
      const shareResult = await shareWithFallback({ title: product.name, text, url })

      if (shareResult === 'cancelled') {
        return
      }

      if (shareResult === 'shared') {
        announceShare('Article partagé.')
        return
      }
    }

    window.open(buildWhatsAppShareUrl(text, url), '_blank', 'noopener,noreferrer')
  }

  if (loading) {
    return (
      <section className="section">
        <div className="container">
          <p>Chargement du produit...</p>
        </div>
      </section>
    )
  }

  if (error || !product) {
    return (
      <section className="section">
        <div className="container">
          <p className="error-text">{error ?? 'Produit introuvable.'}</p>
          <Link href="/boutique" className="button">
            Retour au catalogue
          </Link>
        </div>
      </section>
    )
  }

  return (
    <>
      {productSeo ? (
        <Head>
          <title>{productSeo.title}</title>
          <meta name="description" content={productSeo.description} />
          <meta name="robots" content="index, follow, max-image-preview:large" />
          <meta property="og:type" content="product" />
          <meta property="og:site_name" content="HOTGYAAL" />
          <meta property="og:title" content={productSeo.title} />
          <meta property="og:description" content={productSeo.description} />
          <meta property="og:url" content={productSeo.url} />
          <meta property="og:image" content={productSeo.image} />
          <meta name="twitter:card" content="summary_large_image" />
          <meta name="twitter:title" content={productSeo.title} />
          <meta name="twitter:description" content={productSeo.description} />
          <meta name="twitter:image" content={productSeo.image} />
          <link rel="canonical" href={productSeo.url} />
          <script
            key="schema-product"
            type="application/ld+json"
            dangerouslySetInnerHTML={{ __html: productSeo.schema }}
          />
        </Head>
      ) : null}

      <section className="section product-page-v2">
        <div className="container product-detail-v2">
          <div className="product-detail-v2__gallery">
            <div className="product-detail-v2__cover">
              <img
                src={
                  activeImage ||
                  '/placeholder-produit.svg'
                }
                alt={product.name}
                decoding="async"
                fetchPriority="high"
              />
            </div>

            {gallery.length > 1 && !galleryIsColors ? (
              <div className="product-detail-v2__thumbs">
                {gallery.map((imageUrl) => (
                  <button
                    type="button"
                    key={imageUrl}
                    className={
                      imageUrl === activeImage
                        ? 'product-detail-v2__thumb is-active'
                        : 'product-detail-v2__thumb'
                    }
                    onClick={() => setActiveImage(imageUrl)}
                  >
                    <img src={imageUrl} alt={product.name} loading="lazy" />
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <div className="product-detail-v2__info">
            <p className="eyebrow">{product.main_category}</p>
            <h1>{productMeta?.baseName ?? product.name}</h1>
            <p className="product-detail-v2__sub">{product.sub_category}</p>

            <div className="product-detail-v2__price">
              <strong>{formatCurrency(product.price)}</strong>
              {product.compare_price ? <span>{formatCurrency(product.compare_price)}</span> : null}
            </div>

            <p className="product-detail-v2__description">{product.description}</p>

            {variants.length > 1 ? (
              <div className="variant-switcher">
                <p className="variant-switcher__label">
                  Coloris
                  <span className="variant-switcher__current">
                    {getProductVariantMeta(product).color || 'Standard'}
                  </span>
                </p>
                <ColorSwatches
                  variants={variants}
                  activeId={product.id}
                  onSelect={handleVariantChange}
                  size="md"
                />
              </div>
            ) : null}

            {galleryIsColors ? (
              <div className="variant-switcher">
                <p className="variant-switcher__label">
                  Coloris
                  <span className="variant-switcher__current">
                    {selectedColorIndex + 1} sur {gallery.length}
                    {selectedGalleryColor?.name ? ` · ${selectedGalleryColor.name}` : ''}
                  </span>
                </p>
                <GalleryColorPicker
                  images={gallery}
                  data={galleryColors}
                  loading={galleryColorsLoading}
                  activeIndex={selectedColorIndex}
                  onSelect={handleGalleryColorChange}
                />
              </div>
            ) : null}

            <div className="size-selector">
              <p className="size-selector__label">Tailles</p>
              <div className="size-selector__list">
                {availableSizes.map((size) => (
                  <button
                    type="button"
                    key={size}
                    className={size === selectedSize ? 'chip chip--active' : 'chip'}
                    onClick={() => setSelectedSize(size)}
                  >
                    {size}
                  </button>
                ))}
              </div>
            </div>

            <div className="product-detail-v2__actions">
              <div className="quantity-stepper" role="group" aria-label="Quantité">
                <button
                  type="button"
                  className="quantity-stepper__button"
                  onClick={() => setQuantity((value) => Math.max(1, value - 1))}
                  disabled={quantity <= 1}
                  aria-label="Diminuer la quantité"
                >
                  &minus;
                </button>
                <input
                  type="number"
                  min={1}
                  value={quantity}
                  aria-label="Quantité"
                  onChange={(event) =>
                    setQuantity(Math.max(1, Number(event.target.value) || 1))
                  }
                />
                <button
                  type="button"
                  className="quantity-stepper__button"
                  onClick={() => setQuantity((value) => value + 1)}
                  aria-label="Augmenter la quantité"
                >
                  +
                </button>
              </div>
              <button
                type="button"
                className="button"
                onClick={handleAddToCart}
                disabled={product.is_out_of_stock}
              >
                {product.is_out_of_stock ? 'Rupture de stock' : 'Ajouter au panier'}
              </button>
            </div>

            <div className="product-detail-v2__links">
              <button
                type="button"
                className="link-action"
                onClick={() => void handleCopyLink()}
              >
                Copier le lien
              </button>
              <button
                type="button"
                className="link-action"
                onClick={() => void handleShareProduct()}
              >
                Envoyer
              </button>
              <Link href="/panier" className="link-action">
                Voir mon panier
              </Link>
            </div>

            <ul className="product-reassurance">
              <li>Livraison partout au Sénégal</li>
              <li>Conseil taille et couleur sur WhatsApp</li>
            </ul>

            {feedback ? <p className="success-text">{feedback}</p> : null}
            {shareFeedback ? <p className="success-text">{shareFeedback}</p> : null}
          </div>
        </div>
      </section>
    </>
  )
}
