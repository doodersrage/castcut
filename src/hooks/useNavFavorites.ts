'use client';

import { useEffect, useState } from 'react';
import {
  loadNavFavorites,
  NAV_FAVORITES_CHANGED_EVENT,
  toggleNavFavorite,
} from '@/lib/app/nav-favorites';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';

/** The pages the person pinned, and the switch that pins one (the sidebar; Castcut's More menu). */
export function useNavFavorites(): { favorites: string[]; toggleFavorite: (href: string) => void } {
  const [favorites, setFavorites] = useState<string[]>([]);
  useEffect(() => {
    const read = () => setFavorites(loadNavFavorites());
    scheduleAfterCommit(read);
    const events = ['storage', 'focus', NAV_FAVORITES_CHANGED_EVENT];
    for (const name of events) window.addEventListener(name, read);
    return () => {
      for (const name of events) window.removeEventListener(name, read);
    };
  }, []);
  return { favorites, toggleFavorite: href => setFavorites(toggleNavFavorite(href)) };
}
