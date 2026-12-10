import { apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { isAuthEnabled } from '@/lib/auth/store';

export const runtime = 'nodejs';
// Asked at request time, every time (never a copy made at build or kept by a browser).
export const dynamic = 'force-dynamic';

/**
 * May the browser serve a picture from its own copy (public/sw-gallery.js)? Only with sign-in off:
 * one local user, so every account on the browser is the same one. With sign-in on, the server
 * decides per account who sees which picture, so a copy kept for one account must never be shown
 * to the next one on that browser.
 */
export async function GET() {
  return apiJson(
    { shared: !isAuthEnabled() },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
}

export async function POST() {
  return apiMethodNotAllowed(['GET'], '/api/comfyui/view/cache-scope');
}
