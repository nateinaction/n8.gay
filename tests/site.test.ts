// Contract tests for the built site output (defaults to public/, or SITE_DIR).
// Written against rendered HTML/XML/assets rather than Hugo internals so the same
// checks can validate a future TypeScript or Rust rewrite of the site.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { FAULTS, ORBITS } from "../assets/satellite/mission/index.ts";
import { POINTINGS } from "../assets/satellite/protocol/index.ts";
import { READOUT_FIELDS } from "../assets/satellite/ui/format.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE_DIR = path.resolve(REPO_ROOT, process.env["SITE_DIR"] ?? "public");
const SITE_ORIGIN = "https://n8.gay";

const readSiteFile = (relPath: string): string => readFileSync(path.join(SITE_DIR, relPath), "utf8");

// Recursively collects files under a directory with an explicit depth bound.
const walkFiles = (dir: string, maxDepth = 8): string[] => {
  assert.ok(maxDepth >= 0, `directory nesting exceeded bound at ${dir}`);
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === ".DS_Store") continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walkFiles(full, maxDepth - 1));
    else out.push(full);
  }
  return out;
};

// Every opening tag's attributes. Enough for Hugo's own minified output, where
// quotes are optional; not a general HTML parser.
const parseElements = (html: string): Record<string, string>[] =>
  [...html.matchAll(/<[a-z][\w-]*((?:\s+[\w:-]+(?:=(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*\/?>/gi)].map((match) => {
    const attributes = match[1] ?? "";
    return Object.fromEntries(
      [...attributes.matchAll(/([\w:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)].map((attr) => [
        attr[1] ?? "",
        attr[2] ?? attr[3] ?? attr[4] ?? "",
      ]),
    );
  });

// The blog list and all its further pages, however many there are.
const readBlogListing = (): string =>
  walkFiles(path.join(SITE_DIR, "blog/page"))
    .filter((file) => file.endsWith(".html"))
    .map((file) => readFileSync(file, "utf8"))
    .concat(readSiteFile("blog/index.html"))
    .join("\n");

// Extracts published vs draft blog post paths from content/blog/**/*.md.
const readBlogManifest = (): { readonly published: string[]; readonly drafts: string[] } => {
  const blogDir = path.join(REPO_ROOT, "content/blog");
  const published: string[] = [];
  const drafts: string[] = [];
  for (const full of walkFiles(blogDir)) {
    if (!full.endsWith(".md")) continue;
    const text = readFileSync(full, "utf8");
    const relSlug = path.relative(blogDir, full).replace(/\.md$/, "");
    const frontmatter = text.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
    if (/^draft:\s*true\b/m.test(frontmatter)) drafts.push(relSlug);
    else published.push(relSlug);
  }
  return { published, drafts };
};

// Parses [[projects]] and [[upstream]] names/repos/urls from data/work.toml without npm deps.
const readWorkItems = (): {
  readonly projects: Record<string, string>[];
  readonly upstream: Record<string, string>[];
} => {
  const text = readFileSync(path.join(REPO_ROOT, "data/work.toml"), "utf8");
  const projects: Record<string, string>[] = [];
  const upstream: Record<string, string>[] = [];
  let section: "projects" | "upstream" | null = null;
  let current: Record<string, string> | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "[[projects]]") {
      current = {};
      projects.push(current);
      section = "projects";
    } else if (line === "[[upstream]]") {
      current = {};
      upstream.push(current);
      section = "upstream";
    } else if (current !== null && section !== null) {
      const match = line.match(/^(\w+)\s*=\s*"([^"]*)"$/);
      if (match?.[1] !== undefined && match[2] !== undefined) current[match[1]] = match[2];
    }
  }
  return { projects, upstream };
};

describe("built site routes and assets", () => {
  const requiredFiles = [
    "index.html",
    "about/index.html",
    "cv/index.html",
    "attributions/index.html",
    "qr/index.html",
    "blog/index.html",
    "blog/page/2/index.html",
    "404.html",
    "index.xml",
    "blog/index.xml",
    "sitemap.xml",
    "site.webmanifest",
    "style.css",
    "sky.js",
    "qr.svg",
    "qr.png",
    "img/favicon.svg",
    "img/apple-touch-icon.png",
  ];

  for (const relPath of requiredFiles) {
    it(`builds ${relPath}`, () => {
      assert.ok(existsSync(path.join(SITE_DIR, relPath)), `missing ${relPath} in ${SITE_DIR}`);
    });
  }

  it("publishes every non-draft blog post and excludes drafts", () => {
    const { published, drafts } = readBlogManifest();
    assert.ok(published.length > 0, "expected published blog posts");
    const sitemap = readSiteFile("sitemap.xml");
    const feed = readSiteFile("blog/index.xml");
    const blogPages = readBlogListing();

    for (const slug of published) {
      const route = `/blog/${slug}/`;
      assert.ok(existsSync(path.join(SITE_DIR, "blog", slug, "index.html")), `missing post ${route}`);
      assert.ok(sitemap.includes(`${SITE_ORIGIN}${route}`), `sitemap missing ${route}`);
      assert.ok(feed.includes(`${SITE_ORIGIN}${route}`), `RSS feed missing ${route}`);
      assert.ok(blogPages.includes(route), `blog listing missing ${route}`);
    }

    for (const slug of drafts) {
      const route = `/blog/${slug}/`;
      assert.ok(!existsSync(path.join(SITE_DIR, "blog", slug, "index.html")), `draft published: ${route}`);
      assert.ok(!sitemap.includes(route), `draft leaked into sitemap: ${route}`);
    }
  });

  it("contains no hugo server livereload or localhost:1313 URLs", () => {
    const textFiles = walkFiles(SITE_DIR).filter((file) => /\.(html|xml|js|css)$/.test(file));
    for (const file of textFiles) {
      const content = readFileSync(file, "utf8");
      const rel = path.relative(SITE_DIR, file);
      assert.ok(!content.includes("localhost:1313"), `localhost:1313 found in ${rel}`);
      assert.ok(!content.includes("livereload.js"), `livereload.js found in ${rel}`);
    }
  });
});

describe("homepage contract", () => {
  const html = readSiteFile("index.html");

  it("includes metadata, CSP, hashed assets, and contact links", () => {
    const config = readFileSync(path.join(REPO_ROOT, "config.toml"), "utf8");
    const setting = (name: string): string => config.match(new RegExp(`^${name} = "([^"]*)"$`, "m"))?.[1] ?? "";
    assert.ok(html.includes(`<title>${setting("title")} | ${setting("subtitle")}</title>`));
    assert.ok(
      html.includes(`rel=canonical href=${SITE_ORIGIN}/`) || html.includes(`rel="canonical" href="${SITE_ORIGIN}/"`),
    );
    assert.ok(html.includes("Content-Security-Policy"));
    assert.ok(html.includes("https://github.com/nateinaction"));
    assert.ok(html.includes("https://linkedin.com/in/nate-gay"));

    const satBundle = html.match(/satellite\.[a-f0-9]+\.js/)?.[0];
    assert.ok(satBundle !== undefined, "homepage missing fingerprinted satellite bundle");
    assert.ok(existsSync(path.join(SITE_DIR, satBundle)), `missing bundle ${satBundle}`);
  });

  it("renders every DOM hook required by assets/satellite/ui/main.ts", () => {
    const elements = parseElements(html);
    const withClass = (name: string): Record<string, string>[] =>
      elements.filter((el) => (el["class"] ?? "").split(/\s+/).includes(name));
    const valuesOf = (attribute: string): string[] =>
      elements.map((el) => el[attribute]).filter((value): value is string => value !== undefined);
    const choices = (name: string): string[] =>
      elements
        .filter((el) => el["data-command"] === name)
        .map((el) => el["value"])
        .filter((value): value is string => value !== undefined);

    for (const name of [
      "spacecraft",
      "orbit__far",
      "orbit__near",
      "telemetry",
      "controls",
      "controls__unload",
      "controls__fault",
      "controls__panel--flight",
      "controls__panel--repair",
      "controls__message",
    ]) {
      assert.equal(withClass(name).length, 1, `homepage needs one element with class ${name}`);
    }
    assert.equal(withClass("orbit__ring").length, 2);

    assert.deepEqual(valuesOf("data-field").toSorted(), [...READOUT_FIELDS].toSorted());
    assert.deepEqual(
      valuesOf("data-fix").toSorted(),
      Object.values(FAULTS)
        .map(({ fix }) => fix)
        .toSorted(),
    );
    assert.deepEqual([...new Set(valuesOf("data-command"))].toSorted(), ["orbit", "pointing"]);
    assert.deepEqual(choices("orbit").toSorted(), Object.keys(ORBITS).toSorted());
    assert.deepEqual(choices("pointing").toSorted(), [...POINTINGS].toSorted());
  });

  it("renders every project and upstream PR from data/work.toml", () => {
    const { projects, upstream } = readWorkItems();
    assert.ok(projects.length > 0 && upstream.length > 0);
    for (const item of projects) {
      assert.ok(html.includes(item["name"]!), `homepage missing project ${item["name"]}`);
      assert.ok(html.includes(item["url"]!), `homepage missing project url ${item["url"]}`);
    }
    for (const item of upstream) {
      assert.ok(html.includes(item["repo"]!), `homepage missing upstream repo ${item["repo"]}`);
      assert.ok(html.includes(item["url"]!), `homepage missing upstream url ${item["url"]}`);
    }
  });
});

describe("pages, shell, and local asset links", () => {
  it("renders consistent header, footer, and five background star layers across pages", () => {
    const pages = [
      "index.html",
      "about/index.html",
      "cv/index.html",
      "attributions/index.html",
      "qr/index.html",
      "blog/index.html",
      "404.html",
    ];
    for (const page of pages) {
      const html = readSiteFile(page);
      assert.ok(html.includes("/about/"), `${page} missing /about/ nav`);
      assert.ok(html.includes("/cv/"), `${page} missing /cv/ nav`);
      assert.ok(html.includes("/attributions/"), `${page} missing /attributions/ footer link`);
      assert.ok(html.includes("Think and do."), `${page} missing motto`);
      const starLayers = html.match(/stars__layer/g) ?? [];
      assert.equal(starLayers.length, 5, `${page} should render 5 star layers`);
    }
  });

  it("renders the /qr/ camera page and 404 page", () => {
    const qr = readSiteFile("qr/index.html");
    assert.ok(qr.includes("qr.svg"));
    assert.ok(qr.includes("n8.gay"));

    const notFound = readSiteFile("404.html");
    assert.ok(notFound.includes("Page not found"));
    assert.ok(notFound.includes("Return to the homepage"));
  });

  // The CSP only allows files from the page's own address, so a link to n8.gay
  // breaks previews and local servers.
  it("loads its own files by relative URL, so that every page works on any host", () => {
    const loadingLinks = new Set(["stylesheet", "icon", "apple-touch-icon", "manifest", "preload", "modulepreload"]);
    let checked = 0;
    for (const file of walkFiles(SITE_DIR).filter((name) => name.endsWith(".html"))) {
      for (const el of parseElements(readFileSync(file, "utf8"))) {
        const isLoadingLink = (el["rel"] ?? "").split(/\s+/).some((rel) => loadingLinks.has(rel));
        const url = el["src"] ?? (isLoadingLink ? el["href"] : undefined);
        if (url === undefined) continue;
        checked += 1;
        const { origin } = new URL(url, "https://preview.example/");
        assert.notEqual(origin, SITE_ORIGIN, `${path.relative(SITE_DIR, file)} loads ${url}`);
      }
    }
    assert.ok(checked > 0, "found no files to check");
  });

  it("resolves every local stylesheet, script, and image asset referenced in HTML", () => {
    const htmlFiles = walkFiles(SITE_DIR).filter((file) => file.endsWith(".html"));
    const urlPattern = /(?:href|src)=(?:"([^"]+)"|([^\s>]+))/g;
    for (const file of htmlFiles) {
      const html = readFileSync(file, "utf8");
      const relPage = path.relative(SITE_DIR, file);
      for (const match of html.matchAll(urlPattern)) {
        const rawUrl = match[1] ?? match[2] ?? "";
        if (!rawUrl.startsWith(SITE_ORIGIN) && !rawUrl.startsWith("/")) continue;
        const cleanPath = rawUrl.replace(SITE_ORIGIN, "").split(/[?#]/)[0] ?? "";
        if (cleanPath === "" || cleanPath === "/") continue;
        const candidate = cleanPath.endsWith("/")
          ? path.join(SITE_DIR, cleanPath, "index.html")
          : path.join(SITE_DIR, cleanPath);
        assert.ok(
          existsSync(candidate) || existsSync(path.join(candidate, "index.html")),
          `broken local reference ${rawUrl} in ${relPage}`,
        );
      }
    }
  });
});
