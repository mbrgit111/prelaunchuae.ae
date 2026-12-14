#!/usr/bin/env node
// Zero-change checker: do two copies of a website serve the same pages?
//
//   node scripts/qa/seo-pages-compare.mjs <baseUrlA> <baseUrlB> [--paths-from-sitemap] [--path /x ...] [--limit N] [--only text]
//
// For every address (the union of both sites' sitemap.xml, following a sitemap index, with --paths-from-sitemap, plus any --path) it fetches the
// page from A and from B and compares: status (and redirect target), title, meta description, canonical, robots,
// Open Graph title and description, H1, every h2/h3, JSON-LD (parsed, sorted), the visible text of the main area
// (whitespace normalised) and the internal link addresses. Prints every difference; exits 1 if there is any.
// Paced: two addresses at a time. No dependencies, nothing specific to one site.
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
const bases = args.filter((a, i) => !a.startsWith("--") && !["--path", "--limit", "--only"].includes(args[i - 1])).map((b) => b.replace(/\/$/, ""));
if (bases.length !== 2) {
  console.error("Usage: seo-pages-compare.mjs <baseUrlA> <baseUrlB> [--paths-from-sitemap] [--path /x] [--limit N] [--only text]");
  process.exit(2);
}
const [A, B] = bases;
const CONCURRENCY = 2;
const TIMEOUT_MS = 90_000;

// ---------- reading a page (no HTML library: the pages are machine-made and regular) ----------
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", "#x27": "'", "#x2F": "/" };
const decode = (s) => s.replace(/&(#x?[0-9a-fA-F]+|[a-z]+);/g, (m, e) => ENTITIES[e] ?? (e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : m));
const squash = (s) => decode(s).replace(/\s+/g, " ").trim();
const text = (html) => squash(html.replace(/<(script|style|svg|template|noscript)\b[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " "));
const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i"));
  return m ? decode(m[2] ?? m[3] ?? "") : null;
};
const tagsOf = (html, name) => html.match(new RegExp(`<${name}\\b[^>]*>`, "gi")) ?? [];
const metaContent = (html, key, value) => tagsOf(html, "meta").map((t) => (attr(t, key)?.toLowerCase() === value ? attr(t, "content") : undefined)).find((v) => v !== undefined) ?? null;
const elements = (html, name) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "gi"))].map((m) => text(m[1]));
const sorted = (value) => (Array.isArray(value) ? value.map(sorted) : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, sorted(value[k])])) : value);
const origins = [A, B].map((b) => new URL(b).origin);

function internalPath(href) {
  if (!href || /^(mailto:|tel:|javascript:|#|data:)/i.test(href)) return null;
  if (href.startsWith("/") && !href.startsWith("//")) return href;
  try {
    const u = new URL(href);
    return origins.includes(u.origin) ? `${u.pathname}${u.search}${u.hash}` : null;
  } catch {
    return null;
  }
}

function read(html) {
  const body = html.match(/<body\b[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? html;
  const main = body.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] ?? body;
  const ld = [...html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((m) => {
    try {
      return JSON.stringify(sorted(JSON.parse(decode(m[1]))));
    } catch {
      return `UNPARSEABLE:${m[1].trim().slice(0, 80)}`;
    }
  });
  const links = [...main.matchAll(/<a\b[^>]*>/gi)].map((m) => internalPath(attr(m[0], "href"))).filter(Boolean);
  return {
    title: squash(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? ""),
    description: metaContent(html, "name", "description"),
    canonical: tagsOf(html, "link").map((t) => (attr(t, "rel") === "canonical" ? attr(t, "href") : undefined)).find((v) => v !== undefined) ?? null,
    robots: metaContent(html, "name", "robots"),
    ogTitle: metaContent(html, "property", "og:title"),
    ogDescription: metaContent(html, "property", "og:description"),
    h1: elements(main, "h1"),
    headings: [...main.matchAll(/<(h[23])\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => `${m[1].toLowerCase()}: ${text(m[2])}`),
    jsonLd: ld.sort(),
    text: text(main),
    links,
  };
}

// ---------- fetching ----------
async function fetchPage(base, path) {
  try {
    const res = await fetch(`${base}${path}`, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "User-Agent": "seo-pages-compare" } });
    const location = res.headers.get("location");
    const html = res.status >= 300 && res.status < 400 ? "" : await res.text();
    return { status: res.status, redirect: location ? (internalPath(location) ?? location) : null, ...(html ? read(html) : {}) };
  } catch (error) {
    return { status: `error: ${error?.cause?.code || error?.message || error}` };
  }
}

async function sitemapPaths(base) {
  const res = await fetch(`${base}/sitemap.xml`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${base}/sitemap.xml answered ${res.status}`);
  const locs = async (xml) => [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => {
    const u = new URL(decode(m[1]));
    if (!origins.includes(u.origin)) origins.push(u.origin); // the public address the sitemap lists counts as internal too
    return u;
  });
  const first = await res.text();
  // A sitemap index (one file per kind of page) is followed: its children are read from the same site, not from the public address.
  if (/<sitemapindex\b/i.test(first)) {
    const out = [];
    for (const child of await locs(first)) {
      const part = await fetch(`${base}${child.pathname}${child.search}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!part.ok) throw new Error(`${base}${child.pathname} answered ${part.status}`);
      out.push(...(await locs(await part.text())).map((u) => `${u.pathname}${u.search}`));
    }
    return out;
  }
  return (await locs(first)).map((u) => `${u.pathname}${u.search}`);
}

// ---------- comparing ----------
const show = (v) => (typeof v === "string" ? JSON.stringify(v.length > 160 ? `${v.slice(0, 157)}...` : v) : JSON.stringify(v)?.slice(0, 200));
function firstDifference(a, b) {
  const x = String(a), y = String(b);
  let i = 0;
  while (i < x.length && x[i] === y[i]) i += 1;
  return `first difference at character ${i}: A "...${x.slice(Math.max(0, i - 30), i + 50)}" / B "...${y.slice(Math.max(0, i - 30), i + 50)}"`;
}
function compare(a, b) {
  const out = [];
  for (const field of ["status", "redirect", "title", "description", "canonical", "robots", "ogTitle", "ogDescription", "h1", "headings", "jsonLd", "text", "links"]) {
    if (JSON.stringify(a[field]) === JSON.stringify(b[field])) continue;
    if (Array.isArray(a[field]) && Array.isArray(b[field])) {
      const onlyA = a[field].filter((v) => !b[field].includes(v)), onlyB = b[field].filter((v) => !a[field].includes(v));
      out.push(`${field}: A has ${a[field].length}, B has ${b[field].length}. only in A: ${show(onlyA.slice(0, 3))} only in B: ${show(onlyB.slice(0, 3))}${!onlyA.length && !onlyB.length ? " (same items, different order or count)" : ""}`);
    } else if (field === "text") out.push(`text: ${firstDifference(a.text, b.text)}`);
    else out.push(`${field}: A ${show(a[field])} / B ${show(b[field])}`);
  }
  return out;
}

async function main() {
  let paths = [...option("--path")];
  const notes = [];
  if (flag("--paths-from-sitemap")) {
    const [fromA, fromB] = await Promise.all([sitemapPaths(A), sitemapPaths(B)]);
    for (const p of fromA) if (!fromB.includes(p)) notes.push(`in the sitemap of A only: ${p}`);
    for (const p of fromB) if (!fromA.includes(p)) notes.push(`in the sitemap of B only: ${p}`);
    paths.push(...new Set([...fromA, ...fromB]));
  }
  if (!paths.length) paths = ["/"];
  paths = [...new Set(paths)];
  const only = option("--only")[0];
  if (only) paths = paths.filter((p) => p.includes(only));
  const limit = Number(option("--limit")[0]);
  if (limit > 0) paths = paths.slice(0, limit);

  console.log(`Comparing ${paths.length} page(s): A = ${A}, B = ${B}`);
  const problems = notes.map((n) => ({ path: "(sitemap)", lines: [n] }));
  let done = 0, same = 0;
  const queue = [...paths];
  const worker = async () => {
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
      const a = await fetchPage(A, path);
      const b = await fetchPage(B, path);
      const lines = compare(a, b);
      done += 1;
      if (lines.length) problems.push({ path, lines });
      else same += 1;
      if (done % 25 === 0 || done === paths.length) console.log(`  ${done}/${paths.length} checked, ${problems.length} with differences`);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  for (const p of problems) {
    console.log(`\nDIFFERENT ${p.path}`);
    for (const line of p.lines) console.log(`  - ${line}`);
  }
  console.log(`\n${paths.length} page(s) compared: ${same} identical, ${problems.length} with differences.`);
  process.exit(problems.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error?.message || error);
  process.exit(2);
});
