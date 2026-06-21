import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'WA Milepost Map',
  description:
    'Washington State highway and interstate milepost lookup for dispatch and roadside operations.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  themeColor: '#2563eb',
};

const swRegister = `
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="icon" type="image/png" href="/generated-image-7.png" />
        <link rel="apple-touch-icon" href="/generated-image-7.png" />
        <script dangerouslySetInnerHTML={{ __html: swRegister }} />
      </head>
      <body className="antialiased">{children}</body>
    </html>
  );
}
