import { Stream, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import { absoluteUrl } from "./common";
import { decodeContentLink, getSource } from "./sources";

const MAX_IFRAME_DEPTH = 2;

function decodeEscapedUrl(value: string): string {
  return value
    .replace(/\\u0026/gi, "&")
    .replace(/\\u003d/gi, "=")
    .replace(/\\u002f/gi, "/")
    .replace(/\\\//g, "/")
    .replace(/&amp;/g, "&");
}

function mediaType(link: string): "m3u8" | "mp4" | "other" {
  const normalized = link.toLowerCase().split("?")[0];
  if (normalized.endsWith(".m3u8")) return "m3u8";
  if (normalized.endsWith(".mp4")) return "mp4";
  return "other";
}

function qualityFromUrl(link: string): string | undefined {
  const labelMatch = link.match(/(?:^|[/_.-])(2160|1080|720|480|360)(?:p)?(?:[/_.?=-]|$)/i);
  if (labelMatch) return labelMatch[1];

  const hd = link.match(/(?:quality|q|res|resolution)[^0-9]*(\d{3,4})/i);
  return hd?.[1];
}

function collectPageCandidates(
  html: string,
  pageUrl: string,
  providerContext: ProviderContext,
): { media: string[]; frames: string[] } {
  const $ = providerContext.cheerio.load(html);
  const media = new Set<string>();
  const frames = new Set<string>();

  $(
    "video[src], video source[src], source[src], a[href*='.mp4'], a[href*='.m3u8']",
  ).each((_index: number, element: any) => {
    const candidate = absoluteUrl(
      $(element).attr("src") || $(element).attr("href"),
      pageUrl,
    );
    if (candidate) media.add(candidate);
  });

  $("iframe[src], iframe[data-src], iframe[data-litespeed-src]").each(
    (_index: number, element: any) => {
      const candidate = absoluteUrl(
        $(element).attr("src") ||
          $(element).attr("data-src") ||
          $(element).attr("data-litespeed-src"),
        pageUrl,
      );
      if (candidate) frames.add(candidate);
    },
  );

  const decodedHtml = decodeEscapedUrl(html);
  const directMatches =
    decodedHtml.match(
      /https?:\/\/[^"'`<>\s\\]+?\.(?:m3u8|mp4)(?:\?[^"'`<>\s\\]*)?/gi,
    ) || [];
  for (const value of directMatches) {
    const candidate = absoluteUrl(value, pageUrl);
    if (candidate) media.add(candidate);
  }

  const propertyMatches =
    decodedHtml.match(
      /["'](?:file|src|url|hls|videoUrl|video_url|manifest)["']\s*:\s*["']([^"']+)["']/gi,
    ) || [];
  for (const property of propertyMatches) {
    const value = property.match(/:\s*["']([^"']+)["']/)?.[1];
    const candidate = absoluteUrl(value ? decodeEscapedUrl(value) : "", pageUrl);
    if (candidate && (candidate.includes(".m3u8") || candidate.includes(".mp4"))) {
      media.add(candidate);
    }
  }

  return {
    media: Array.from(media),
    frames: Array.from(frames).slice(0, 4),
  };
}

async function crawlPage(
  pageUrl: string,
  sourceBaseUrl: string,
  providerContext: ProviderContext,
  signal: AbortSignal | undefined,
  depth: number,
  visited: Set<string>,
): Promise<string[]> {
  if (depth > MAX_IFRAME_DEPTH || visited.has(pageUrl)) return [];
  visited.add(pageUrl);

  const response = await providerContext.axios.get<string>(pageUrl, {
    signal,
    headers: {
      ...providerContext.commonHeaders,
      Referer: depth === 0 ? `${sourceBaseUrl}/` : pageUrl,
    },
  });
  const candidates = collectPageCandidates(
    response.data,
    pageUrl,
    providerContext,
  );
  const nestedResults = await Promise.all(
    candidates.frames.map(async (frameUrl) => {
      try {
        return await crawlPage(
          frameUrl,
          sourceBaseUrl,
          providerContext,
          signal,
          depth + 1,
          visited,
        );
      } catch {
        return [];
      }
    }),
  );

  return [...candidates.media, ...nestedResults.flat()];
}

async function getCam4Streams(
  pageUrl: string,
  providerContext: ProviderContext,
  signal: AbortSignal | undefined,
): Promise<Stream[]> {
  const username = new URL(pageUrl).pathname.replace(/^\/+|\/+$/g, "").split("/")[0];
  if (!username) return [];
  const response = await providerContext.axios.get(
    `https://www.cam4.com/rest/v1.0/profile/${encodeURIComponent(username)}/streamInfo`,
    { signal, headers: providerContext.commonHeaders },
  );
  const url = response.data?.cdnURL;
  return url
    ? [
        {
          server: "Cam4 Live",
          link: String(url),
          type: "m3u8",
          headers: {
            Referer: "https://www.cam4.com/",
            ...providerContext.commonHeaders,
          },
        },
      ]
    : [];
}

async function getCine18Streams(
  encodedValue: string,
  providerContext: ProviderContext,
  signal: AbortSignal | undefined,
): Promise<Stream[]> {
  const [cardId, videoId] = encodedValue.split("|", 2);
  const response = await providerContext.axios.get(
    `https://server.cinewebby.com/api/user/video-card/${encodeURIComponent(cardId)}`,
    { signal, headers: providerContext.commonHeaders },
  );
  const videos = Array.isArray(response.data?.videos) ? response.data.videos : [];
  return videos
    .filter((video: any) => !videoId || video.uid === videoId)
    .filter((video: any) => video.video_link)
    .map((video: any) => ({
      server: video.name || "Cine18",
      link: String(video.video_link),
      type: mediaType(String(video.video_link)) === "other"
        ? "video"
        : mediaType(String(video.video_link)),
      quality: qualityFromUrl(String(video.video_link)),
      headers: {
        Referer: "https://server.cinewebby.com/",
        ...providerContext.commonHeaders,
      },
    }));
}

async function getHStreamStreams(
  pageUrl: string,
  providerContext: ProviderContext,
  signal: AbortSignal | undefined,
): Promise<Stream[]> {
  const page = await providerContext.axios.get<string>(pageUrl, {
    signal,
    headers: {
      ...providerContext.commonHeaders,
      Referer: "https://hstream.moe/",
    },
  });
  const $ = providerContext.cheerio.load(page.data);
  const episodeId = $("#e_id").first().attr("value");
  if (!episodeId) return [];

  const responseCookies = page.headers?.["set-cookie"];
  const cookies = Array.isArray(responseCookies)
    ? responseCookies
    : responseCookies
      ? [responseCookies]
      : [];
  const cookieHeader = cookies.map((cookie) => cookie.split(";")[0]).join("; ");
  const csrfCookie = cookies
    .flatMap((cookie) => cookie.split(";"))
    .find((part) => part.trim().startsWith("XSRF-TOKEN="));
  const token = csrfCookie
    ? decodeURIComponent(csrfCookie.trim().slice("XSRF-TOKEN=".length))
    : "";
  const player = await providerContext.axios.post(
    "https://hstream.moe/player/api",
    { episode_id: episodeId },
    {
      signal,
      headers: {
        ...providerContext.commonHeaders,
        Referer: pageUrl,
        Origin: "https://hstream.moe",
        "X-Requested-With": "XMLHttpRequest",
        "X-XSRF-TOKEN": token,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
    },
  );
  const data = player.data || {};
  const base = `${(data.stream_domains || [])[0] || ""}/${data.stream_url || ""}`;
  const resolutions = [
    "720",
    "1080",
    ...(String(data.resolution).toLowerCase() === "4k" ? ["2160"] : []),
  ];

  return resolutions.map((quality) => {
    const url =
      data.legacy !== 0
        ? quality === "720"
          ? `${base}/x264.720p.mp4`
          : `${base}/av1.${quality}.webm`
        : `${base}/${quality}/manifest.mpd`;
    return {
      server: "HStream",
      link: url,
      type: url.endsWith(".mpd") ? "dash" : url.endsWith(".mp4") ? "mp4" : "video",
      quality,
      headers: {
        Referer: pageUrl,
        ...providerContext.commonHeaders,
      },
    };
  });
}

async function getDesisinsStreams(
  pageUrl: string,
  providerContext: ProviderContext,
  signal: AbortSignal | undefined,
): Promise<string[]> {
  const page = await providerContext.axios.get<string>(pageUrl, {
    signal,
    headers: providerContext.commonHeaders,
  });
  const $ = providerContext.cheerio.load(page.data);
  const onclick = $("a[onclick^='itm']")
    .filter((_index: number, element: any) =>
      /lulu/i.test($(element).text()),
    )
    .first()
    .attr("onclick");
  const documentId = onclick?.match(/docid=([a-zA-Z0-9]+)/)?.[1];
  if (!documentId) return [];

  return crawlPage(
    `https://lulustream.com/e/${documentId}`,
    "https://desisins.com",
    providerContext,
    signal,
    0,
    new Set(),
  );
}

async function getNetFapXStreams(
  pageUrl: string,
  providerContext: ProviderContext,
  signal: AbortSignal | undefined,
): Promise<Stream[]> {
  const origin = "https://netfapx.com";
  const page = await providerContext.axios.get<string>(pageUrl, {
    signal,
    headers: { ...providerContext.commonHeaders, Referer: `${origin}/` },
  });
  const $ = providerContext.cheerio.load(page.data);
  const script = $("script#wp-postviews-cache-js-extra").html() || "";
  const postId = script.match(/["']postId["']\s*:\s*["'](\d+)["']/)?.[1];
  if (!postId) return [];

  const response = await providerContext.axios.post<string>(
    `${origin}/wp-admin/admin-ajax.php`,
    new URLSearchParams({ action: "get_video_url", idpost: postId }).toString(),
    {
      signal,
      headers: {
        ...providerContext.commonHeaders,
        Referer: pageUrl,
        Origin: origin,
        "X-Requested-With": "XMLHttpRequest",
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      },
    },
  );
  const url = typeof response.data === "string" ? response.data.trim() : "";
  if (!/^https?:\/\//i.test(url) || mediaType(url) === "other") {
    throw new Error("NetFapX returned an invalid media URL");
  }
  return [{
    server: "NetFapX Stream",
    link: url,
    type: mediaType(url),
    quality: qualityFromUrl(url),
    headers: { Referer: pageUrl, ...providerContext.commonHeaders },
  }];
}

export const getStream = async function ({
  link,
  signal,
  providerContext,
}: {
  link: string;
  type: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
  isDownload?: boolean;
}): Promise<Stream[]> {
  try {
    const decoded = decodeContentLink(link);
    const source = getSource(decoded.sourceId);
    const pageUrl = decoded.url;
    if (source?.id === "Cam4") {
      return await getCam4Streams(pageUrl, providerContext, signal);
    }
    if (source?.id === "Cine18") {
      const streams = await getCine18Streams(
        pageUrl,
        providerContext,
        signal,
      );
      if (streams.length) return streams;
    }
    if (source?.id === "HStream") {
      const streams = await getHStreamStreams(
        pageUrl,
        providerContext,
        signal,
      );
      if (streams.length) return streams;
    }
    if (source?.id === "NetFapX" && mediaType(pageUrl) === "other") {
      const streams = await getNetFapXStreams(pageUrl, providerContext, signal);
      if (streams.length) return streams;
    }
    let specializedCandidates: string[] = [];
    if (source?.id === "Desisins") {
      specializedCandidates = await getDesisinsStreams(
        pageUrl,
        providerContext,
        signal,
      );
    }
    const directType = mediaType(pageUrl);
    const candidates = [
      ...specializedCandidates,
      ...(directType === "other"
        ? await crawlPage(
            pageUrl,
            source?.baseUrl || new URL(pageUrl).origin,
            providerContext,
            signal,
            0,
            new Set(),
          )
        : [pageUrl]),
    ];
    const unique = Array.from(new Set(candidates)).filter(
      (candidate) => mediaType(candidate) !== "other",
    );

    if (!unique.length) {
      throw new Error(
        `No direct HLS or MP4 source could be extracted from ${decoded.sourceId || pageUrl}`,
      );
    }

    return unique.map((candidate) => ({
      server: `${decoded.sourceId || "NSFW"} Stream`,
      link: candidate,
      type: mediaType(candidate),
      quality: qualityFromUrl(candidate),
      headers: {
        Referer: pageUrl,
        ...providerContext.commonHeaders,
      },
    }));
  } catch (error) {
    throwProviderError("NSFW", "getStream", error);
  }
};
