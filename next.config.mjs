/** @type {import('next').NextConfig} */

/*
 * La boutique est exportee en pages statiques (dossier out/), servies par
 * Cloudflare. Ce qui demande un serveur vit dans worker/. Les en-tetes de
 * securite sont dans public/_headers.
 */
const nextConfig = {
  reactStrictMode: true,
  output: 'export',
  images: { unoptimized: true },
}

export default nextConfig
