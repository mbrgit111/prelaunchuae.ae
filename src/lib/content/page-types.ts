/**
 * SEO pages from the database: what the content API sends for pages, and what each kind of page must contain.
 * Written once. Every reply is checked against these shapes before a page uses it; content that does not fit is
 * treated as "not usable" and the page falls back to the snapshot and then the copy files (pages.ts).
 * No field here is ever inserted into a page as HTML.
 */
import { z } from 'zod';

// ---------- Content blocks (same shape as PostBlock in src/data/types.ts) ----------

export const BlockSchema = z.union([
  z.string(),
  z.object({ type: z.enum(['h2', 'h3']), text: z.string() }),
  z.object({ type: z.enum(['ul', 'ol']), items: z.array(z.string()) }),
  z.object({ type: z.literal('table'), caption: z.string().optional(), headers: z.array(z.string()), rows: z.array(z.array(z.string())) }),
  z.object({ type: z.literal('faq'), items: z.array(z.object({ q: z.string(), a: z.string() })) }),
]);

const SeoSchema = z.object({ title: z.string().min(1), description: z.string().min(1), absoluteTitle: z.boolean().nullish().transform((v) => v ?? undefined) });
const QaSchema = z.object({ q: z.string(), a: z.string() });

// ---------- The kinds ----------

/** kind "landing": a LandingGuide without its slug (the slug is the page's target). */
export const LandingContentSchema = z.object({
  seo: SeoSchema,
  crumb: z.string().min(1),
  label: z.string(),
  h1: z.string().min(1),
  lede: z.string(),
  updated: z.string(),
  sections: z.array(z.object({ blocks: z.array(BlockSchema), cta: z.string().nullish().transform((v) => v ?? undefined) })),
  contactLine: z.boolean().nullish().transform((v) => v ?? undefined),
  disclaimer: z.string(),
});
export type LandingContent = z.infer<typeof LandingContentSchema>;

/** kind "project": the hand-written copy for one project page. */
export const ProjectEditorialSchema = z.object({
  displayName: z.string().nullish().transform((v) => v ?? undefined),
  seo: SeoSchema.nullish().transform((v) => v ?? undefined),
  intro: z.array(z.string()),
  introNote: z.string().nullish().transform((v) => v ?? undefined),
  abovePaymentPlan: z.array(BlockSchema),
  faqs: z.array(QaSchema),
});
export type ProjectEditorialContent = z.infer<typeof ProjectEditorialSchema>;

/** kind "page-meta": title and description for a fixed page, keyed by its path. */
export const PageMetaSchema = z.object({
  title: z.string().min(1),
  description: z.string(), // the desk allows a title without a description; the page then keeps its own,
  absoluteTitle: z.boolean().nullish().transform((v) => v ?? undefined),
});
export type PageMeta = z.infer<typeof PageMetaSchema>;

// ---------- What the API replies ----------

export const PageIndexItemSchema = z.object({
  kind: z.string(),
  target: z.string(),
  path: z.string(),
  name: z.string().default(''),
  title: z.string().default(''),
  publishedAt: z.string().nullish().transform((v) => v ?? null),
  updatedAt: z.string().nullish().transform((v) => v ?? null),
});
export type PageIndexItem = z.infer<typeof PageIndexItemSchema>;
export const PageIndexSchema = z.object({ items: z.array(PageIndexItemSchema) });

export const PageReplySchema = z.looseObject({ kind: z.string(), target: z.string(), path: z.string(), content: z.unknown() });
export type PageReply = z.infer<typeof PageReplySchema>;
export const PageMetaMapSchema = z.object({ items: z.record(z.string(), PageMetaSchema) });
export const PreviewPageSchema = z.looseObject({ kind: z.string(), target: z.string(), path: z.string(), content: z.unknown() });

/** The copy saved at build time (content-snapshot.json, section "pages"). */
export const PagesSnapshotSchema = z.object({
  index: z.array(PageIndexItemSchema).default([]),
  items: z.record(z.string(), PageReplySchema).default({}),
  meta: z.record(z.string(), PageMetaSchema).default({}),
});
export type PagesSnapshot = z.infer<typeof PagesSnapshotSchema>;
export const EMPTY_PAGES_SNAPSHOT: PagesSnapshot = { index: [], items: {}, meta: {} };

export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const isSlug = (value: string) => value.length <= 120 && SLUG_PATTERN.test(value);
