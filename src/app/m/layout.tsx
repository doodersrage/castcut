import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import MobileStudioShell from '@/components/mobile/MobileStudioShell';

export const metadata: Metadata = {
  title: 'Phone view',
  description:
    'Castcut on a phone: Film, Short, Outfit, Story, Shot and Cut. Stills and clips, the cut and Save to Cast on the phone. The desk is optional.',
  manifest: '/manifest-mobile.json',
  appleWebApp: {
    capable: true,
    title: 'Phone view',
    statusBarStyle: 'black-translucent',
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#0c0c10' },
    { media: '(prefers-color-scheme: light)', color: '#f3f4f8' },
  ],
};

export default function MobileStudioLayout({ children }: { children: ReactNode }) {
  return <MobileStudioShell>{children}</MobileStudioShell>;
}
