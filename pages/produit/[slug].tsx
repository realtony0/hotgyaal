import { ProductPage } from '../../src/pages/ProductPage'

/*
 * Page exportee en statique : le meme fichier sert toutes les fiches. Le
 * Worker (worker/product.ts) y inscrit les balises de partage et le produit
 * demande ; ProductPage charge le reste depuis le navigateur.
 */
export default function Product() {
  return <ProductPage />
}
