import { Post, ProviderContext } from "../types";
import { throwProviderError } from "../providerErrors";
import {
  extractPosts,
  loadPluginManifest,
  selectSources,
  sourcePageUrl,
  sourceSearchUrls,
} from "./common";
import {
  NsfwSource,
  encodeContentLink,
  sources,
} from "./sources";

function mapApiPost(
  source: NsfwSource,
  title: string,
  url: string,
  image: string,
  manifestName?: string,
): Post {
  return {
    title,
    link: encodeContentLink(source.id, url),
    image,
    provider: source.id,
    cornerTag: source.id,
    tag: manifestName || source.id,
    aspectRatio: 16 / 9,
  };
}

async function loadApiSourcePosts(
  source: NsfwSource,
  page: number,
  providerContext: ProviderContext,
  signal: AbortSignal,
  manifest: Awaited<ReturnType<typeof loadPluginManifest>>,
): Promise<Post[] | undefined> {
  const headers = providerContext.commonHeaders;
  const manifestEntry = manifest.get(source.id);

  if (source.id === "Cam4") {
    const response = await providerContext.axios.get(
      `${source.baseUrl}/api/directoryCams`,
      {
        signal,
        headers,
        params: {
          directoryJson: "true",
          online: "true",
          url: "true",
          orderBy: "VIDEO_QUALITY",
          resultsPerPage: "60",
          page,
        },
      },
    );
    return (response.data?.users || [])
      .slice(0, 24)
      .filter((user: any) => user?.username)
      .map((user: any) =>
        mapApiPost(
          source,
          user.username,
          `${source.baseUrl}/${encodeURIComponent(user.username)}`,
          user.snapshotImageLink || `${source.baseUrl}/favicon.ico`,
          manifestEntry?.name,
        ),
      );
  }

  if (source.id === "Cine18") {
    const response = await providerContext.axios.get<any[]>(
      `${source.baseUrl}/api/user/section`,
      { signal, headers },
    );
    const cards = (response.data || [])
      .flatMap((section: any) => section?.mappings || [])
      .map((mapping: any) => mapping?.video_card)
      .filter((card: any) => card?.uid && card?.title);

    return cards
      .slice(0, 24)
      .map((card: any) =>
        mapApiPost(
          source,
          String(card.title),
          `${source.baseUrl}/api/user/video-card/${card.uid}`,
          card.banner_img ||
            card.portrait_img ||
            `${source.baseUrl}/favicon.ico`,
          manifestEntry?.name,
        ),
      );
  }

  if (source.id === "Desisins") {
    const response = await providerContext.axios.post(
      `${source.baseUrl}/wp-admin/admin-ajax.php`,
      new URLSearchParams({
        action: "grid_ajax_load_more",
        cat_id: "4",
        current_posts: String(Math.max(page - 1, 0) * 12),
        type: "",
      }).toString(),
      {
        signal,
        headers: {
          ...headers,
          "Content-Type": "application/x-www-form-urlencoded",
        },
      },
    );
    return extractPosts(
      response.data,
      source,
      providerContext,
      encodeContentLink,
      manifestEntry,
    );
  }

  return undefined;
}

async function loadSourcePosts(
  source: NsfwSource,
  pageUrl: string,
  providerContext: ProviderContext,
  signal: AbortSignal,
  manifest: Awaited<ReturnType<typeof loadPluginManifest>>,
): Promise<Post[]> {
  const apiPosts = await loadApiSourcePosts(
    source,
    Number(new URL(pageUrl, source.baseUrl).searchParams.get("page")) || 1,
    providerContext,
    signal,
    manifest,
  );
  if (apiPosts?.length) return apiPosts;

  const response = await providerContext.axios.get<string>(pageUrl, {
    signal,
    headers: {
      ...providerContext.commonHeaders,
      Referer: `${source.baseUrl}/`,
    },
  });

  return extractPosts(
    response.data,
    source,
    providerContext,
    encodeContentLink,
    manifest.get(source.id),
  );
}

export const getPosts = async function ({
  filter,
  page,
  providerValue,
  signal,
  providerContext,
}: {
  filter: string;
  page: number;
  providerValue: string;
  signal: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  try {
    const selection = selectSources(filter, page, sources);
    const manifest = await loadPluginManifest(providerContext, signal);
    const requests = selection.sources.map(async (source) => {
      try {
        return await loadSourcePosts(
          source,
          sourcePageUrl(source, selection.sourcePage),
          providerContext,
          signal,
          manifest,
        );
      } catch {
        return [];
      }
    });
    const results = await Promise.all(requests);
    return results.flat().filter(Boolean).map((post) => ({
      ...post,
      provider: providerValue,
    }));
  } catch (error) {
    throwProviderError("NSFW", "getPosts", error);
  }
};

async function searchSource(
  source: NsfwSource,
  query: string,
  page: number,
  providerContext: ProviderContext,
  signal: AbortSignal,
  manifest: Awaited<ReturnType<typeof loadPluginManifest>>,
): Promise<Post[]> {
  const apiPosts =
    source.id === "Cam4"
      ? []
      : await loadApiSourcePosts(source, page, providerContext, signal, manifest);
  if (apiPosts?.length) {
    const normalized = query.toLocaleLowerCase();
    return apiPosts
      .filter((post) => post.title.toLocaleLowerCase().includes(normalized))
      .slice(0, 24);
  }

  let lastError: unknown;

  for (const searchUrl of sourceSearchUrls(source, query, page)) {
    try {
      const posts = await loadSourcePosts(
        source,
        searchUrl,
        providerContext,
        signal,
        manifest,
      );
      if (posts.length) return posts.slice(0, 16);
    } catch (error) {
      lastError = error;
    }
  }

  if (lastError) return [];
  return [];
}

export const getSearchPosts = async function ({
  searchQuery,
  page,
  providerValue,
  signal,
  providerContext,
}: {
  searchQuery: string;
  page: number;
  providerValue: string;
  signal: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  try {
    const query = searchQuery.trim();
    if (!query) return [];

    const selection = selectSources("all", page, sources);
    const manifest = await loadPluginManifest(providerContext, signal);
    const results = await Promise.all(
      selection.sources.map((source) =>
        searchSource(
          source,
          query,
          selection.sourcePage,
          providerContext,
          signal,
          manifest,
        ),
      ),
    );

    return results.flat().map((post) => ({
      ...post,
      provider: providerValue,
    }));
  } catch (error) {
    throwProviderError("NSFW", "getSearchPosts", error);
  }
};
