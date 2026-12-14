/**
 * Live numbers inside page text. A string from the desk may hold tokens such as {{projects}} or {{area:majan.priceFrom}};
 * the site fills them in when it renders, so "We list 2,471 projects" never goes out of date.
 *
 *   {{projects}} {{selling}} {{developers}} {{areas}} {{year}}
 *   {{area:<slug>.projects}} {{area:<slug>.priceFrom}} {{developer:<slug>.projects}} {{developer:<slug>.priceFrom}} {{project:<slug>.priceFrom}}
 *
 * Prices print as "AED 498,000". An unknown or unresolvable token prints as an empty string.
 * Only text is produced here: nothing is ever treated as HTML.
 */
import 'server-only';
import { cache } from 'react';
import { getDevelopers, getProjects } from '@/data';
import type { Developer, Project } from '@/data';
import { areaOf } from '@/data/areas';
import { selling } from '@/data/insights';
import { aed } from '@/lib/format';

export const TOKEN_PATTERN = /\{\{([a-z]+)(?::([a-z0-9-]+)\.([a-zA-Z]+))?\}\}/g;

type Row = { projects?: number; priceFrom: number | null };
export interface TokenContext {
  year: number;
  counts: { projects: number; selling: number; developers: number; areas: number };
  areas: Record<string, Row>;
  developers: Record<string, Row>;
  projects: Record<string, Row>;
}

const cheapest = (list: Project[]) => {
  const prices = list.filter((p) => p.status !== 'sold-out' && p.priceFrom).map((p) => p.priceFrom!);
  return prices.length ? Math.min(...prices) : null;
};
const row = (list: Project[]): Row => ({ projects: list.length, priceFrom: cheapest(list) });

/**
 * Builds the numbers from the project list. SITE-SPECIFIC part: how a site groups projects into "areas"
 * (here: the community name, as the areas pages group them) and which developers it has. Everything else in this file is shared.
 */
export function buildTokenContext(projects: Project[], developers: Pick<Developer, 'slug' | 'projectSlugs'>[], year = new Date().getFullYear()): TokenContext {
  const byArea = new Map<string, Project[]>();
  for (const p of projects) byArea.set(areaOf(p), [...(byArea.get(areaOf(p)) ?? []), p]);
  const bySlug = new Map(projects.map((p) => [p.slug, p]));
  return {
    year,
    counts: { projects: projects.length, selling: projects.filter(selling).length, developers: developers.length, areas: byArea.size },
    areas: Object.fromEntries([...byArea].map(([slug, list]) => [slug, row(list)])),
    developers: Object.fromEntries(developers.map((d) => [d.slug, row(d.projectSlugs.map((s) => bySlug.get(s)).filter((p): p is Project => Boolean(p)))])),
    projects: Object.fromEntries(projects.map((p) => [p.slug, { priceFrom: p.status === 'sold-out' ? null : p.priceFrom }])),
  };
}

export const getTokenContext = cache(async (): Promise<TokenContext> => buildTokenContext(await getProjects(), await getDevelopers()));

const number = (n: number) => n.toLocaleString('en-US');

function resolve(name: string, slug: string | undefined, field: string | undefined, ctx: TokenContext): string {
  if (slug === undefined) {
    if (name === 'year') return String(ctx.year);
    return Object.hasOwn(ctx.counts, name) ? number(ctx.counts[name as keyof TokenContext['counts']]) : '';
  }
  const table = name === 'area' ? ctx.areas : name === 'developer' ? ctx.developers : name === 'project' ? ctx.projects : undefined;
  // Own keys only: {{constructor}} or {{area:constructor.projects}} must not reach Object.prototype.
  const found = table && Object.hasOwn(table, slug) ? table[slug] : undefined;
  if (!found) return '';
  if (field === 'projects') return found.projects === undefined ? '' : number(found.projects);
  if (field === 'priceFrom') return found.priceFrom ? aed(found.priceFrom) : '';
  return '';
}

/** Replaces every token in one piece of text. */
export function fillTokens(text: string, ctx: TokenContext): string {
  return text.replace(TOKEN_PATTERN, (_all, name: string, slug?: string, field?: string) => resolve(name, slug, field, ctx));
}

/** Fills every string inside a whole content object (arrays and objects are copied, never changed in place). */
export function fillDeep<T>(value: T, ctx: TokenContext): T {
  if (typeof value === 'string') return fillTokens(value, ctx) as T;
  if (Array.isArray(value)) return value.map((item) => fillDeep(item, ctx)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fillDeep(item, ctx)])) as T;
  return value;
}

export const hasTokens = (value: unknown) => JSON.stringify(value)?.includes('{{') ?? false;

/** Fills a content object only when it holds a token, so pages without tokens never load the project list. */
export async function fillContent<T>(value: T): Promise<T> {
  return hasTokens(value) ? fillDeep(value, await getTokenContext()) : value;
}
