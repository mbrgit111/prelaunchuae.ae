/**
 * What the live site does when the content API fails while a page is being made (unreachable, slower than the timeout,
 * a 5xx, a reply that does not parse): the page is made from the saved copy (the snapshot, then the files in the code)
 * and kept for FALLBACK_SECONDS only. So a first visitor to a page that was never made gets the page, not an error, and
 * once the backend answers again the next visit after that minute re-makes the page from the desk.
 *
 * How the minute is set: Next.js keeps a page for the shortest `revalidate` of the fetches made while rendering it, and
 * records that time (and the fetch's tags) before the request goes out. keepBriefly makes one small fetch with
 * revalidate 60; its answer, or its error, does not matter. The tags let a publish in the desk replace the page at once.
 * Outside a cached render (a laptop, a request-time render) the call changes nothing.
 */
import 'server-only';
import { apiSettings } from './settings';

export const FALLBACK_SECONDS = 60;

const isBuild = () => process.env.NEXT_PHASE === 'phase-production-build';
/** The running live site: production, not `next build`. Only there does a failing API change how long a page is kept. */
export const isLiveRuntime = () => process.env.NODE_ENV === 'production' && !isBuild();

export async function keepBriefly(tags: string[] = []): Promise<void> {
  if (!isLiveRuntime()) return;
  const { url } = apiSettings();
  if (!url) return;
  try {
    await fetch(`${url.replace(/\/$/, '')}/v1/health`, { next: { revalidate: FALLBACK_SECONDS, tags }, signal: AbortSignal.timeout(1000) });
  } catch {
    // The minute is already recorded; the answer does not matter.
  }
}
