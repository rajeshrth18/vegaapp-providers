import { Info, Link, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import { absoluteUrl, loadPluginManifest } from "./common";
import { decodeContentLink, encodeContentLink, getSource } from "./sources";

function selectedText($: any, selectors: string[]): string {
  for (const selector of selectors) {
    const value = $(selector).first().text().replace(/\s+/g, " ").trim();
    if (value) return value;
  }
  return "";
}

function selectedAttribute(
  $: any,
  selectors: string[],
  attribute: string,
  baseUrl: string,
): string {
  for (const selector of selectors) {
    const value = $(selector).first().attr(attribute);
    const resolved = absoluteUrl(value, baseUrl);
    if (resolved) return resolved;
  }
  return "";
}

function episodeLinks($: any, pageUrl: string): Link[] {
  const directLinks = new Map<string, { title: string; link: string; type: "series" }>();
  const episodePattern = /(?:episode|ep\.?|part|chapter|server)\s*[-:#]?\s*\d+/i;

  $("a[href]").each((_index: number, element: any) => {
    const anchor = $(element);
    const title = anchor.text().replace(/\s+/g, " ").trim();
    if (!episodePattern.test(title)) return;

    const link = absoluteUrl(anchor.attr("href"), pageUrl);
    if (!link || directLinks.has(link)) return;
    directLinks.set(link, { title, link, type: "series" });
  });

  if (!directLinks.size) return [];
  return [
    {
      title: "Episodes",
      directLinks: Array.from(directLinks.values()),
    },
  ];
}

export const getMeta = async function ({
  link,
  providerContext,
}: {
  link: string;
  providerContext: ProviderContext;
}): Promise<Info> {
  try {
    const decoded = decodeContentLink(link);
    const source = getSource(decoded.sourceId);
    const manifestPromise = loadPluginManifest(providerContext);

    if (source?.id === "Cine18") {
      const [response, manifest] = await Promise.all([
        providerContext.axios.get(decoded.url, {
          headers: providerContext.commonHeaders,
        }),
        manifestPromise,
      ]);
      const card = response.data || {};
      const videos = Array.isArray(card.videos) ? card.videos : [];
      const directLinks = videos.map((video: any, index: number) => ({
        title:
          video.name ||
          (videos.length > 1 ? `Episode ${index + 1}` : String(card.title || "Watch")),
        link:
          typeof video.video_link === "string" && video.video_link
            ? encodeDirectApiLink(decoded.sourceId, card.uid, video.uid)
            : decoded.url,
        type: videos.length > 1 ? ("series" as const) : ("movie" as const),
      }));
      return {
        title: String(card.title || manifest.get(decoded.sourceId)?.name || "Cine18"),
        image:
          card.portrait_img ||
          card.banner_img ||
          manifest.get(decoded.sourceId)?.iconUrl?.replace("%size%", "128") ||
          "",
        synopsis:
          card.description ||
          manifest.get(decoded.sourceId)?.description ||
          "Cine18 content.",
        imdbId: "",
        type: videos.length > 1 ? "series" : "movie",
        tags: [
          decoded.sourceId,
          ...(typeof card.tags === "string"
            ? card.tags.split(",").map((tag: string) => tag.trim())
            : []),
        ].filter(Boolean),
        linkList: [
          {
            title: videos.length > 1 ? "Episodes" : "Watch",
            directLinks,
          },
        ],
        webUrl: decoded.url,
      };
    }

    const [response, manifest] = await Promise.all([
      providerContext.axios.get<string>(decoded.url, {
        headers: {
          ...providerContext.commonHeaders,
          Referer: `${source?.baseUrl || decoded.url}/`,
        },
      }),
      manifestPromise,
    ]);
    const $ = providerContext.cheerio.load(response.data);
    const sourceEntry = manifest.get(decoded.sourceId);
    const title =
      $("meta[property='og:title']").first().attr("content")?.trim() ||
      $("meta[name='twitter:title']").first().attr("content")?.trim() ||
      selectedText($, [
        "h1",
        ".video-title",
        ".entry-title",
        ".title",
        "title",
      ]) ||
      sourceEntry?.name ||
      decoded.sourceId;
    const image =
      selectedAttribute(
        $,
        [
          "meta[property='og:image']",
          "meta[name='twitter:image']",
          "meta[property='twitter:image']",
        ],
        "content",
        decoded.url,
      ) ||
      selectedAttribute(
        $,
        ["video[poster]", ".poster img", ".thumbnail img", "article img"],
        "poster",
        decoded.url,
      ) ||
      selectedAttribute(
        $,
        ["video[poster]", ".poster img", ".thumbnail img", "article img"],
        "data-src",
        decoded.url,
      ) ||
      selectedAttribute(
        $,
        [".poster img", ".thumbnail img", "article img"],
        "src",
        decoded.url,
      ) ||
      sourceEntry?.iconUrl?.replace("%size%", "128") ||
      `${source?.baseUrl || decoded.url}/favicon.ico`;
    const synopsis =
      $("meta[property='og:description']")
        .first()
        .attr("content")
        ?.replace(/\s+/g, " ")
        .trim() ||
      $("meta[name='description']")
        .first()
        .attr("content")
        ?.replace(/\s+/g, " ")
        .trim() ||
      selectedText($, [
        ".description",
        ".entry-content",
        ".video-description",
        "article p",
      ]) ||
      sourceEntry?.description ||
      `Content provided by ${decoded.sourceId || "NSFW"}.`;
    const tags = [
      decoded.sourceId,
      sourceEntry?.language || source?.language || "",
    ].filter(Boolean);
    const links = episodeLinks($, decoded.url);
    const linkList: Link[] = links.length
      ? links
      : [
          {
            title: "Watch",
            directLinks: [
              {
                title,
                link,
                type: "movie",
              },
            ],
          },
        ];

    return {
      title,
      image,
      synopsis,
      imdbId: "",
      type: links.length ? "series" : "movie",
      tags,
      linkList,
      webUrl: decoded.url,
    };
  } catch (error) {
    throwProviderError("NSFW", "getMeta", error);
  }
};

function encodeDirectApiLink(
  sourceId: string,
  cardId: string,
  videoId: string,
): string {
  return encodeContentLink(sourceId, `${cardId}|${videoId}`);
}
