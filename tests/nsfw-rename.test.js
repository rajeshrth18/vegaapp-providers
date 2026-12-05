const test = require("node:test");
const assert = require("node:assert/strict");
const manifest = require("../manifest.json");
const { getPosts } = require("../dist/nsfw/posts");
const { getMeta } = require("../dist/nsfw/meta");
const { getStream } = require("../dist/nsfw/stream");

test("NSFW bundles use the new ID and accept previously saved links", async () => {
  const entry = manifest.find((provider) => provider.value === "nsfw");
  assert.equal(entry.display_name, "NSFW");
  assert.equal(entry.adult, true);
  assert.equal(manifest.some((provider) => provider.value === "cxxx"), false);

  const card = {
    uid: "card1",
    title: "Test",
    videos: [{ uid: "video1", name: "Episode 1", video_link: "https://example.com/video.mp4" }],
  };
  const providerContext = {
    commonHeaders: {},
    axios: {
      async get(url) {
        if (url.includes("plugins.json")) {
          return { data: [{ internalName: "Cine18", name: "Cine18" }] };
        }
        if (url.endsWith("/section")) {
          return { data: [{ mappings: [{ video_card: card }] }] };
        }
        if (url.endsWith("/video-card/card1")) return { data: card };
        throw new Error(`Unexpected request: ${url}`);
      },
    },
  };
  const posts = await getPosts({
    filter: "source:Cine18",
    page: 1,
    providerValue: "nsfw",
    signal: new AbortController().signal,
    providerContext,
  });
  assert.match(posts[0].link, /^nsfw:/);
  assert.equal(posts[0].provider, "nsfw");
  assert.equal(posts[0].cornerTag, "Cine18");

  for (const link of [posts[0].link, posts[0].link.replace(/^nsfw:/, "cxxx:")]) {
    const meta = await getMeta({ link, providerContext });
    const directLink = meta.linkList[0].directLinks[0].link;
    assert.match(directLink, /^nsfw:/);
    for (const streamLink of [directLink, directLink.replace(/^nsfw:/, "cxxx:")]) {
      const streams = await getStream({ link: streamLink, type: "movie", providerContext });
      assert.equal(streams[0].link, "https://example.com/video.mp4");
    }
  }
});
