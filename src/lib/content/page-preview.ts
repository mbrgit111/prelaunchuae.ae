import 'server-only';
import { cookies, draftMode } from 'next/headers';
import { NextResponse } from 'next/server';
import { fetchContent } from './client';
import { PAGE_PREVIEW_COOKIE, PreviewPageSchema } from './pages';

const noStore = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' };
const PREVIEW_SECONDS = 30 * 60;

/** A single-slash site path only: "//evil.com", "/\\evil.com", "https://..." and control characters all become "/". */
export const safeSitePath = (path: string) => (/^\/(?![/\\])[^\\\s]*$/.test(path) ? path : '/');

/**
 * /api/preview?kind=page&token=...   The desk opens this from "Preview on website" for an SEO page.
 * Same steps as an article preview: the token is checked with the content API (never cached), Draft Mode is switched on
 * for this browser only, the token is kept in a short-lived cookie (mbr_preview_page) and the visitor is sent to the page.
 */
export async function startPagePreview(token: string, requestUrl: string): Promise<NextResponse> {
  const result = await fetchContent(`/preview-page/${encodeURIComponent(token)}`, PreviewPageSchema, { preview: true, bare: true });
  if (!result.ok) {
    const expired = result.status === 404;
    return new NextResponse(expired ? 'This preview link has expired. Open the preview again from the desk.' : 'The preview is not available right now.', {
      status: expired ? 401 : 503,
      headers: noStore,
    });
  }
  (await draftMode()).enable();
  (await cookies()).set(PAGE_PREVIEW_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: PREVIEW_SECONDS });
  // The address comes from the API payload for this page, never from the request.
  const path = safeSitePath(result.data.path);
  return NextResponse.redirect(new URL(path, requestUrl), { status: 307, headers: noStore });
}
