#!/usr/bin/env node
// A local stand-in for the MBR content API's SEO-pages routes, for checking a site without the real backend:
//
//   GET /v1/public/pages[?kind=]          the list of published pages
//   GET /v1/public/page?kind=&target=     one page (404 {error:"not_found"} when it is not published)
//   GET /v1/public/page-meta              titles and descriptions of fixed pages, by path
//   GET /v1/public/preview-page/:token    a draft (tokens come from GET /__stub/preview?kind=&target=)
//   anything else under /v1/public/*      passed through to the real API (CONTENT_API_URL_UPSTREAM; "none" = answer 404)
//
// The pages come from the site's own copy files, in the shapes of SEO-PAGES-CONTRACT.md, so the site rendered from
// this stub must equal the site rendered from its files (scripts/qa/seo-pages-compare.mjs proves it).
// Edit while running (to prove a change shows without a rebuild):
//   GET  /__stub/requests   the /v1/public requests received since the last call (proves what a refresh re-fetched)
//   POST /__stub/patch      {"kind","target","pointer":"/sections/1/blocks/0/text","value":"New heading"}   (add "token" to edit a preview draft only)
//   POST /__stub/create    {"kind":"landing","target":"new-slug","from":"landing:other-slug"}   (a copy of another page, at /new-slug)
//   POST /__stub/add       {"kind","target","path","name","title","content"}   (any page, with the content in the request)
//   POST /__stub/meta      {"path":"/location","title":"...","description":"..."}   (a page title row; tokens allowed)
//   POST /__stub/unpublish  {"kind","target"}        POST /__stub/publish {"kind","target"} (back to the file copy)
//
// Usage: node scripts/qa/pages-stub.mjs     (PAGES_STUB_PORT=4010, CONTENT_API_URL_UPSTREAM=https://mbrbackend.wellnessz.in)
// SITE-SPECIFIC: only loadSite() below. Port it by changing which copy files it reads.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PORT = Number(process.env.PAGES_STUB_PORT || 4010);
const UPSTREAM = (process.env.CONTENT_API_URL_UPSTREAM || "https://mbrbackend.wellnessz.in").replace(/\/$/, "");
const STAMP = "2026-12-14T00:00:00.000Z";
const say = (m) => console.log(`[pages-stub] ${m}`);
const load = (file) => import(pathToFileURL(path.join(root, file)).href);

/** SITE-SPECIFIC: the pages and page titles as the site's copy files hold them today. */
async function loadSite() {
  const copy = "sites/prelaunchuae/copy";
  const pages = [];
  const add = (kind, target, pagePath, name, title, content) => pages.push({ kind, target, path: pagePath, name, title, content });

  const { projectEditorial, projectEditorialSlugs } = await load(`${copy}/projects/index.ts`);
  for (const slug of projectEditorialSlugs()) {
    const content = projectEditorial(slug);
    if (content) add("project", slug, `/projects/${slug}`, content.displayName ?? slug, content.seo?.title ?? slug, content);
  }
  // PrelaunchUAE has no hand-written landing pages and keeps every fixed page's wording in code: no page-title rows.
  return { pages, meta: {} };
}

const clone = (value) => JSON.parse(JSON.stringify(value));
const site = await loadSite();
const original = new Map(site.pages.map((p) => [`${p.kind}:${p.target}`, p]));
const live = new Map([...original].map(([k, p]) => [k, { ...clone(p), version: 1, publishedAt: STAMP, updatedAt: STAMP }]));
const previews = new Map();

const summary = (p) => ({ kind: p.kind, target: p.target, path: p.path, name: p.name, title: p.title, publishedAt: p.publishedAt, updatedAt: p.updatedAt });
const full = (p) => ({ kind: p.kind, target: p.target, path: p.path, content: p.content, publishedAt: p.publishedAt, updatedAt: p.updatedAt, version: p.version });

function send(res, status, body, extra = {}) {
  const text = JSON.stringify(body);
  const etag = `"${createHash("sha1").update(text).digest("hex").slice(0, 16)}"`;
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-cache", ETag: etag, ...extra });
  res.end(text);
}

function setPointer(target, pointer, value) {
  const keys = pointer.split("/").slice(1).map((k) => k.replace(/~1/g, "/").replace(/~0/g, "~"));
  let node = target;
  for (const k of keys.slice(0, -1)) node = node?.[k];
  if (node === undefined || node === null) throw new Error(`no such place: ${pointer}`);
  node[keys.at(-1)] = value;
}

const readJson = (req) =>
  new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
  });

async function admin(req, res, url) {
  if (url.pathname === "/__stub/preview") {
    const p = live.get(`${url.searchParams.get("kind")}:${url.searchParams.get("target")}`);
    if (!p) return send(res, 404, { error: "not_found" });
    const token = randomBytes(24).toString("base64url");
    previews.set(token, clone(p)); // a draft copy: edits to it never reach the published page
    return send(res, 200, { token, url: `/api/preview?kind=page&token=${token}` });
  }
  const body = await readJson(req);
  const key = `${body.kind}:${body.target}`;
  if (url.pathname === "/__stub/patch") {
    const p = body.token ? previews.get(body.token) : live.get(key);
    if (!p) return send(res, 404, { error: "not_found" });
    setPointer(p.content, body.pointer, body.value);
    p.version += 1;
    p.updatedAt = new Date().toISOString();
    return send(res, 200, { ok: true, version: p.version });
  }
  if (url.pathname === "/__stub/create") {
    const from = live.get(body.from);
    if (!from) return send(res, 404, { error: "not_found" });
    const pagePath = body.kind === "landing" ? `/${body.target}` : `/projects/${body.target}`;
    live.set(key, { ...clone(from), kind: body.kind, target: body.target, path: pagePath, version: 1, publishedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    return send(res, 200, { ok: true, path: pagePath });
  }
  if (url.pathname === "/__stub/add") {
    // A page with content given in the request: {"kind","target","path","name","title","content"}.
    live.set(key, { kind: body.kind, target: body.target, path: body.path, name: body.name || body.target, title: body.title || body.name || body.target, content: body.content, version: 1, publishedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    return send(res, 200, { ok: true, path: body.path });
  }
  if (url.pathname === "/__stub/meta") {
    site.meta[body.path] = { title: body.title, description: body.description, absoluteTitle: true };
    return send(res, 200, { ok: true });
  }
  if (url.pathname === "/__stub/unpublish") return send(res, 200, { ok: live.delete(key) });
  if (url.pathname === "/__stub/publish" && original.has(key)) {
    live.set(key, { ...clone(original.get(key)), version: 1, publishedAt: STAMP, updatedAt: new Date().toISOString() });
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: "not_found" });
}

async function passThrough(req, res, url) {
  if (UPSTREAM === "none") return send(res, 404, { error: "not_found" });
  try {
    const upstream = await fetch(`${UPSTREAM}${url.pathname}${url.search}`, {
      headers: { "X-Site-Key": String(req.headers["x-site-key"] || ""), Accept: "application/json" },
      signal: AbortSignal.timeout(20000),
    });
    const body = Buffer.from(await upstream.arrayBuffer());
    const headers = { "Content-Type": upstream.headers.get("content-type") || "application/json", "Cache-Control": "no-cache" };
    if (upstream.headers.get("etag")) headers.ETag = upstream.headers.get("etag");
    res.writeHead(upstream.status, headers);
    res.end(body);
  } catch {
    send(res, 502, { error: "upstream_unreachable" });
  }
}

const requests = [];
http
  .createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://stub");
    if (url.pathname === "/__stub/requests") {
      // Every /v1/public request seen since the last call, then forgotten: shows what a site really asked for.
      return send(res, 200, { requests: requests.splice(0) });
    }
    if (url.pathname.startsWith("/v1/public/")) requests.push(`${url.pathname}${url.search}`);
    try {
      if (url.pathname.startsWith("/__stub/")) return await admin(req, res, url);
      if (url.pathname === "/v1/public/pages") {
        const kind = url.searchParams.get("kind");
        const pageRows = [...live.values()].filter((p) => !kind || p.kind === kind).map(summary);
        const metaRows = !kind || kind === "page-meta" ? Object.keys(site.meta).map((p) => ({ kind: "page-meta", target: p, path: p, name: p, title: site.meta[p].title, publishedAt: STAMP, updatedAt: STAMP })) : [];
        return send(res, 200, { items: [...pageRows, ...metaRows] });
      }
      if (url.pathname === "/v1/public/page") {
        const p = live.get(`${url.searchParams.get("kind")}:${url.searchParams.get("target")}`);
        // The 404 says whether the site has any pages, as the real backend does (contract 4c): the site's source rule reads it.
        const body = { error: { code: "not_found", message: "No such page", details: { code: "not_found", siteHasPages: live.size > 0 } } };
        return p ? send(res, 200, full(p)) : send(res, 404, body);
      }
      if (url.pathname === "/v1/public/page-meta") return send(res, 200, { items: site.meta });
      if (url.pathname.startsWith("/v1/public/preview-page/")) {
        const p = previews.get(decodeURIComponent(url.pathname.split("/").pop() || ""));
        return p ? send(res, 200, { kind: p.kind, target: p.target, path: p.path, content: p.content, preview: true }) : send(res, 404, { error: "not_found" });
      }
      if (url.pathname.startsWith("/v1/public/")) return await passThrough(req, res, url);
      return send(res, 404, { error: "not_found" });
    } catch (error) {
      send(res, 500, { error: String(error?.message || error) });
    }
  })
  .listen(PORT, "127.0.0.1", () => say(`listening on http://127.0.0.1:${PORT} with ${live.size} page(s) and ${Object.keys(site.meta).length} page title(s); other /v1/public/* ${UPSTREAM === "none" ? "answer 404" : `go to ${UPSTREAM}`}`));
