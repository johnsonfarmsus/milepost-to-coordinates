import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'WA Milepost Map',
    short_name: 'WA Milepost',
    description: 'Washington State highway dispatch tool',
    start_url: '/',
    display: 'standalone',
    background_color: '#f1f5f9',
    theme_color: '#2563eb',
    icons: [
      {
        src: '/generated-image-7.png',
        sizes: '192x192',
        type: 'image/png',
      },
      {
        src: '/generated-image-7.png',
        sizes: '512x512',
        type: 'image/png',
      },
    ],
  };
}
