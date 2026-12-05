import { Post, ProviderContext } from "../types";
import { NsfwSource, PLUGINS_URL } from "./sources";

export interface PluginManifestEntry {
  internalName: string;
  name: string;
  description?: string;
  iconUrl?: string;
  language?: string;
}

export async function loadPluginManifest(
  providerContext: ProviderContext,
  signal?: AbortSignal,
): Promise<Map<string, PluginManifestEntry>> {
  const response = await providerContext.axios.get<PluginManifestEntry[]>(
    PLUGINS_URL,
    {
      signal,
      headers: providerContext.commonHeaders,
    },
  );

  return new Map(
    response.data.map((entry) => [entry.internalName, entry]),
  );
}

export function absoluteUrl(value: string | undefined, baseUrl: string): string {
  if (!value) return "";
  const decoded = value
    .replace(/&amp;/g, "&")
    .replace(/\\\//g, "/")
    .trim();

  if (
    !decoded ||
    decoded.startsWith("javascript:") ||
    decoded.startsWith("data:") ||
    decoded.startsWith("blob:") ||
    decoded === "#"
  ) {
    return "";
  }

  if (/^\/\//.test(decoded)) return `https:${decoded}`;

  try {
    return new URL(decoded, `${baseUrl}/`).href;
  } catch {
    return "";
  }
}

function imageFromElement(
  element: any,
  baseUrl: string,
  providerContext: ProviderContext,
): string {
  const image = element.find("img, picture source, video").first();
  const values = [
    image.attr("data-src"),
    image.attr("data-lazy-src"),
    image.attr("data-original"),
    image.attr("data-poster"),
    image.attr("poster"),
    image.attr("src"),
    image.attr("srcset"),
    element.attr("data-src"),
    element.attr("data-image"),
  ];

  for (const value of values) {
    const candidate = value?.split(",")[0].trim().split(/\s+/)[0];
    const resolved = absoluteUrl(candidate, baseUrl);
    if (resolved) return resolved;
  }

  const style = element.attr("style") || element.find("[style*='url(']").first().attr("style");
  const styleImage = style?.match(/url\(['"]?([^'")]+)['"]?\)/)?.[1];
  const resolvedStyle = absoluteUrl(styleImage, baseUrl);
  if (resolvedStyle) return resolvedStyle;

  return `${providerContext.commonHeaders["Origin"] || baseUrl}/favicon.ico`;
}

function titleFromElement(element: any): string {
  const title = [
    element.find("h1, h2, h3, h4, [class*='title'], [class*='name'], .ttl").first().text(),
    element.attr("title"),
    element.attr("aria-label"),
    element.find("img").first().attr("alt"),
    element.find("img").first().attr("title"),
    element.find("a[title]").first().attr("title"),
    element.find("a[aria-label]").first().attr("aria-label"),
    element.find("a").first().text(),
  ]
    .map((value) => value?.replace(/\s+/g, " ").trim())
    .find((value) => value && value.length > 1 && value.length < 240);

  return title || "";
}

function cleanLink(link: string, baseUrl: string): string {
  const resolved = absoluteUrl(link, baseUrl);
  if (!resolved) return "";

  try {
    const parsed = new URL(resolved);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    if (parsed.href.replace(/\/$/, "") === baseUrl.replace(/\/$/, "")) return "";
    return resolved;
  } catch {
    return "";
  }
}

function looksLikeContentLink(link: string): boolean {
  try {
    const pathname = new URL(link).pathname.toLowerCase();
    return (
      /\/(?:video|videos|watch|play|movie|movies|xid|episodes?|stream|post|posts|view|v)\b/.test(pathname) ||
      /\/video[-_/]/.test(pathname) ||
      pathname.split("/").filter(Boolean).length >= 2
    );
  } catch {
    return false;
  }
}

export function extractPosts(
  html: string,
  source: NsfwSource,
  providerContext: ProviderContext,
  encodeLink: (sourceId: string, url: string) => string,
  manifest?: PluginManifestEntry,
  limit = 24,
): Post[] {
  const $ = providerContext.cheerio.load(html);
  const posts = new Map<string, Post>();
  const cardSelector = [
    "article",
    ".video-item",
    ".video-card",
    ".video-block",
    ".thumb",
    ".thumb-wrap",
    ".thumb-block",
    "span.item",
    ".td-cpt-post",
    ".home_post_cont",
    ".item",
    ".post",
    ".movie",
    ".card",
    "[class*='video']",
  ].join(",");

  const consume = (container: any) => {
    const anchor = container.is("a[href]")
      ? container
      : container
          .find("a[href]")
          .filter((_index: number, candidate: any) => {
            const link = $(candidate).attr("href");
            return !!link && !!$(candidate).find("img, picture").length;
          })
          .first();
    const link = cleanLink(anchor.attr("href") || "", source.baseUrl);
    if (!link || posts.has(link)) return;

    const title = titleFromElement(container);
    if (!title) return;

    posts.set(link, {
      title,
      link: encodeLink(source.id, link),
      image: imageFromElement(container, source.baseUrl, providerContext),
      provider: source.id,
      cornerTag: source.id,
      tag: manifest?.name || source.id,
      aspectRatio: 16 / 9,
    });
  };

  $("script[type='application/ld+json']").each(
    (_index: number, element: any) => {
      if (posts.size >= limit) return;
      try {
        const json = JSON.parse($(element).html() || $(element).text());
        const entries = Array.isArray(json?.itemListElement)
          ? json.itemListElement
          : [];
        for (const entry of entries) {
          if (posts.size >= limit) break;
          const url = absoluteUrl(entry?.url, source.baseUrl);
          const title = String(entry?.name || "").trim();
          if (!url || !title || posts.has(url)) continue;
          const thumbnail = Array.isArray(entry?.thumbnailUrl)
            ? entry.thumbnailUrl[0]
            : entry?.thumbnailUrl;
          posts.set(url, {
            title,
            link: encodeLink(source.id, url),
            image: absoluteUrl(thumbnail, source.baseUrl) || `${source.baseUrl}/favicon.ico`,
            provider: source.id,
            cornerTag: source.id,
            tag: manifest?.name || source.id,
            aspectRatio: 16 / 9,
          });
        }
      } catch {
        // Other JSON-LD blocks are unrelated to catalogue items.
      }
    },
  );

  $(cardSelector).each((_index: number, element: any) => {
    if (posts.size < limit) consume($(element));
  });

  if (posts.size < limit) {
    $("a[href]").each((_index: number, element: any) => {
      if (posts.size >= limit) return false;
      const anchor = $(element);
      const link = cleanLink(anchor.attr("href") || "", source.baseUrl);
      const hasVisual =
        !!anchor.find("img, picture, [style*='url(']").length ||
        !!anchor.attr("style")?.includes("url(");
      if (link && (hasVisual || looksLikeContentLink(link))) consume(anchor);
      return undefined;
    });
  }

  return Array.from(posts.values()).slice(0, limit);
}

export function sourcePageUrl(source: NsfwSource, page: number): string {
  const currentPage = Math.max(page, 1);
  switch (source.id) {
    case "AllPornStream":
      return `${source.baseUrl}/posts?page=${currentPage}`;
    case "AnimeIdHentai":
      return `${source.baseUrl}/trending/page/${currentPage}`;
    case "Beeg":
      return currentPage === 1
        ? `${source.baseUrl}/new/`
        : `${source.baseUrl}/new/${currentPage}/`;
    case "KRX18":
      return `${source.baseUrl}/movies/?page/${currentPage}`;
    case "Onlyjerk":
      return `${source.baseUrl}/videos/page/${currentPage}/`;
    case "XNXX":
      return `${source.baseUrl}/${currentPage === 1 ? "fresh" : `fresh/${currentPage}`}`;
    case "Xtapes":
      return `${source.baseUrl}/porn-movies-hd/page/${currentPage}/`;
    default:
      return currentPage <= 1
        ? `${source.baseUrl}/`
        : `${source.baseUrl}/page/${currentPage}/`;
  }
}

export function sourceSearchUrls(
  source: NsfwSource,
  query: string,
  page: number,
): string[] {
  const encoded = encodeURIComponent(query.trim());
  const pathQuery = query.trim().replace(/\s+/g, "+");
  const offset = Math.max(page, 1);
  const urls = [
    `${source.baseUrl}/?s=${encoded}&page=${offset}`,
    `${source.baseUrl}/search/${encodeURIComponent(pathQuery)}/${offset}/`,
    `${source.baseUrl}/search?q=${encoded}&page=${offset}`,
  ];

  return urls.filter((url, index) => urls.indexOf(url) === index);
}

export function selectSources(
  filter: string,
  page: number,
  availableSources: NsfwSource[],
  chunkSize = 4,
): { sources: NsfwSource[]; sourcePage: number } {
  if (filter.startsWith("source:")) {
    const sourceId = filter.slice("source:".length);
    const selected = availableSources.filter((source) => source.id === sourceId);
    return { sources: selected, sourcePage: Math.max(page, 1) };
  }

  let filtered = availableSources;
  if (filter.startsWith("language:")) {
    const language = filter.slice("language:".length);
    filtered = availableSources.filter((source) => source.language === language);
  }

  const sourcePages = Math.max(Math.ceil(filtered.length / chunkSize), 1);
  const groupIndex = (Math.max(page, 1) - 1) % sourcePages;
  const start = groupIndex * chunkSize;

  return {
    sources: filtered.slice(start, start + chunkSize),
    sourcePage: Math.floor((Math.max(page, 1) - 1) / sourcePages) + 1,
  };
}
