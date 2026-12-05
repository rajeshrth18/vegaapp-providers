const test = require("node:test");
const assert = require("node:assert/strict");
const cheerio = require("cheerio");
const { catalog, genres } = require("../dist/nsfw/catalog");
const { getPosts, getSearchPosts } = require("../dist/nsfw/posts");
const { getMeta } = require("../dist/nsfw/meta");
const { getStream } = require("../dist/nsfw/stream");

test("each source is listed once by name in the home catalog", () => {
  assert.deepEqual(catalog, genres);
  assert.ok(catalog.length > 13);
  assert.equal(new Set(catalog.map((item) => item.filter)).size, catalog.length);
  assert.ok(catalog.every((item) => item.filter === `source:${item.title}`));
  for (const id of [
    "AllClassicPorn", "EFukt", "Evooli", "FapGoat", "Fyptt",
    "Koreanpornmovie", "NetFapX", "PerfectGirls", "PornHat", "Pornocarioca",
    "Pornslash", "Xpaja", "Yesporn",
  ]) {
    assert.equal(catalog.filter((item) => item.title === id).length, 1);
  }
});

test("NetFapX resolves a video through its AJAX endpoint", async () => {
  const signal = new AbortController().signal;
  const pageUrl = "https://netfapx.com/video/example";
  const providerContext = {
    cheerio,
    commonHeaders: { "User-Agent": "test" },
    axios: {
      async get(url, options) {
        assert.equal(url, pageUrl);
        assert.equal(options.signal, signal);
        return { data: '<script id="wp-postviews-cache-js-extra">var settings = {"postId":"123"};</script>' };
      },
      async post(url, body, options) {
        assert.equal(url, "https://netfapx.com/wp-admin/admin-ajax.php");
        assert.equal(body, "action=get_video_url&idpost=123");
        assert.equal(options.signal, signal);
        assert.equal(options.headers.Referer, pageUrl);
        return { data: "https://media.example/video.mp4?token=abc" };
      },
    },
  };
  const streams = await getStream({
    link: `nsfw:NetFapX:${encodeURIComponent(pageUrl)}`,
    type: "movie",
    signal,
    providerContext,
  });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].link, "https://media.example/video.mp4?token=abc");
  assert.equal(streams[0].type, "mp4");
  assert.equal(streams[0].headers.Referer, pageUrl);
});

test("NetFapX rejects invalid AJAX responses", async () => {
  const providerContext = {
    cheerio,
    commonHeaders: {},
    axios: {
      async get() {
        return { data: '<script id="wp-postviews-cache-js-extra">{"postId":"123"}</script>' };
      },
      async post() { return { data: "not a media URL" }; },
    },
  };
  await assert.rejects(() => getStream({
    link: `nsfw:NetFapX:${encodeURIComponent("https://netfapx.com/video/example")}`,
    type: "movie",
    providerContext,
  }), /invalid media URL/);
});

test("a new source flows from listing through metadata to stream", async () => {
  const providerContext = {
    cheerio,
    commonHeaders: {},
    axios: {
      async get(url) {
        if (url.includes("plugins.json")) return { data: [] };
        if (url === "https://fapgoat.com/") {
          return {
            data: '<article><a href="/video/123"><img src="/poster.jpg" alt="Example video"></a></article>',
          };
        }
        if (url === "https://fapgoat.com/video/123") {
          return {
            data: '<meta property="og:title" content="Example video"><video><source src="https://media.example/video.mp4"></video>',
          };
        }
        throw new Error(`Unexpected request: ${url}`);
      },
    },
  };
  const signal = new AbortController().signal;
  const posts = await getPosts({
    filter: catalog.find((item) => item.title === "FapGoat").filter,
    page: 1,
    providerValue: "nsfw",
    signal,
    providerContext,
  });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].provider, "nsfw");
  assert.equal(posts[0].cornerTag, "FapGoat");
  const meta = await getMeta({ link: posts[0].link, providerContext });
  assert.equal(meta.title, "Example video");
  const streams = await getStream({
    link: meta.linkList[0].directLinks[0].link,
    type: "movie",
    signal,
    providerContext,
  });
  assert.equal(streams[0].link, "https://media.example/video.mp4");
});

test("search results retain their source label and use the adult provider ID", async () => {
  const providerContext = {
    cheerio,
    commonHeaders: {},
    axios: {
      async get(url) {
        if (url.includes("plugins.json")) return { data: [] };
        if (url.startsWith("https://aagmaall.com/")) {
          return {
            data: '<article><a href="/video/123"><img src="/poster.jpg" alt="Example video"></a></article>',
          };
        }
        throw new Error(`Unexpected request: ${url}`);
      },
    },
  };
  const posts = await getSearchPosts({
    searchQuery: "example",
    page: 1,
    providerValue: "nsfw",
    signal: new AbortController().signal,
    providerContext,
  });
  assert.ok(posts.length > 0);
  assert.ok(posts.every((post) => post.provider === "nsfw"));
  assert.equal(posts[0].cornerTag, "Aagmaal");
});
