import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, test } from "node:test";
import { replyCount, replyToggleLabel } from "../lib/comment-tree";
import {
  buildPreview,
  clearPreviewCache,
  decodeHtml,
  fetchImage,
  fetchPublic,
  getPreview,
  isPublicAddress,
  parsePreview,
  sniffImage,
  type FetchDeps,
} from "../lib/link-preview";
import { previewableUrl, previewImagePath, previewTarget, youtubeThumbnail, youtubeVideoId } from "../lib/link-preview-url";

describe("which addresses may be contacted", () => {
  const refused = [
    "127.0.0.1", "127.255.255.254", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "100.127.255.255",
    "0.0.0.0", "224.0.0.1", "255.255.255.255", "240.0.0.1", "198.18.0.1", "192.0.2.1", "203.0.113.9", "198.51.100.1",
    "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:169.254.169.254",
    "::127.0.0.1", "64:ff9b::7f00:1", "64:ff9b::10.0.0.1", "2001:db8::1", "2002:7f00:1::1", "2001::1", "fec0::1", "not-an-ip", "", "[::1]",
  ];
  for (const address of refused) test(`refuses ${JSON.stringify(address)}`, () => assert.equal(isPublicAddress(address), false));
  const allowed = ["8.8.8.8", "1.1.1.1", "93.184.216.34", "172.32.0.1", "100.63.255.255", "172.15.255.255", "2606:4700:4700::1111", "2a00:1450:4001::200e", "::ffff:8.8.8.8", "64:ff9b::808:808", "2001:4860:4860::8888"];
  for (const address of allowed) test(`allows ${address}`, () => assert.equal(isPublicAddress(address), true));
});

describe("which address in a comment gets a card", () => {
  test("the first ordinary link", () => {
    assert.equal(previewTarget("look https://example.com/a?b=1 and https://other.org"), "https://example.com/a?b=1");
    assert.equal(previewTarget("see www.example.com/page."), "https://www.example.com/page");
  });
  test("no card for text without a link, a shortener, a raw IP, credentials, a look-alike, or a blocked address", () => {
    assert.equal(previewTarget("no link here"), null);
    assert.equal(previewTarget(null), null);
    assert.equal(previewTarget("https://bit.ly/abc"), null);
    assert.equal(previewTarget("http://192.168.0.1/admin"), null);
    assert.equal(previewTarget("https://user:pass@example.com/"), null);
    assert.equal(previewTarget("https://xn--exmple-cua.com/"), null);
    assert.equal(previewTarget("javascript:alert(1) data:text/html,x"), null);
  });
  test("a shortened link is skipped but a later ordinary link still counts", () => {
    assert.equal(previewTarget("https://bit.ly/abc then https://example.com/x"), "https://example.com/x");
  });
  test("the route accepts exactly one plain link", () => {
    assert.equal(previewableUrl("https://example.com/a")?.href, "https://example.com/a");
    assert.equal(previewableUrl("https://example.com/a and more"), null);
    assert.equal(previewableUrl("http://127.0.0.1/"), null);
    assert.equal(previewableUrl("https://bit.ly/x"), null);
    assert.equal(previewableUrl("ftp://example.com/"), null);
    assert.equal(previewableUrl(""), null);
    assert.equal(previewableUrl(`https://example.com/${"a".repeat(2100)}`), null);
  });
});

describe("YouTube addresses", () => {
  const id = "dQw4w9WgXcQ";
  test("every common form gives the id", () => {
    for (const address of [
      `https://www.youtube.com/watch?v=${id}`,
      `https://youtube.com/watch?v=${id}&t=42s&list=PL1`,
      `https://m.youtube.com/watch?feature=share&v=${id}`,
      `https://youtu.be/${id}?si=abc`,
      `https://www.youtube.com/shorts/${id}`,
      `https://www.youtube.com/embed/${id}`,
      `https://www.youtube.com/live/${id}`,
      `https://music.youtube.com/watch?v=${id}`,
    ]) assert.equal(youtubeVideoId(address), id, address);
  });
  test("other addresses give null", () => {
    for (const address of ["https://www.youtube.com/", "https://www.youtube.com/watch?v=short", "https://www.youtube.com/@channel", "https://notyoutube.com/watch?v=" + id, "https://youtube.com.evil.test/watch?v=" + id, "ftp://youtu.be/" + id, "nonsense"]) {
      assert.equal(youtubeVideoId(address), null, address);
    }
  });
  test("thumbnail and proxy path", () => {
    assert.equal(youtubeThumbnail(id), `https://i.ytimg.com/vi/${id}/hqdefault.jpg`);
    assert.equal(previewImagePath("https://a.test/i.png?x=1&y=2"), "/api/link-preview/image?url=https%3A%2F%2Fa.test%2Fi.png%3Fx%3D1%26y%3D2");
  });
});

describe("reading a page's meta tags", () => {
  const page = new URL("https://www.example.com/post/1");
  test("open graph first, then twitter, then plain tags", () => {
    const html = `<html><head><title>Plain title</title>
      <meta name="description" content="Plain description">
      <meta property="og:title" content="Tom &amp; Jerry&#39;s &quot;Show&quot;">
      <meta property="og:description" content="Line one
        line two">
      <meta property="og:site_name" content="Example Site">
      <meta property="og:image" content="/img/cover.jpg"></head></html>`;
    const result = parsePreview(html, page);
    assert.ok(result);
    assert.equal(result.title, `Tom & Jerry's "Show"`);
    assert.equal(result.description, "Line one line two");
    assert.equal(result.siteName, "Example Site");
    assert.equal(result.imageSource, "https://www.example.com/img/cover.jpg");
    assert.equal(result.host, "example.com");
  });
  test("falls back to the title tag, the host, and twitter tags", () => {
    const result = parsePreview(`<title> Hello   world </title><meta name="twitter:image" content="https://cdn.test/a.png">`, page);
    assert.equal(result?.title, "Hello world");
    assert.equal(result?.siteName, "example.com");
    assert.equal(result?.imageSource, "https://cdn.test/a.png");
    assert.equal(result?.description, null);
  });
  test("ignores tags inside scripts and comments, and refuses unusable images", () => {
    const html = `<script>var x='<meta property="og:title" content="Fake">'</script><!-- <meta property="og:title" content="Hidden"> -->
      <title>Real</title><meta property="og:image" content="javascript:alert(1)">`;
    const result = parsePreview(html, page);
    assert.equal(result?.title, "Real");
    assert.equal(result?.imageSource, null);
    assert.equal(parsePreview(`<meta property="og:image" content="https://u:p@evil.test/a.png"><title>T</title>`, page)?.imageSource, null);
  });
  test("a page with nothing to show gives null; very long text is cut; control characters are removed", () => {
    assert.equal(parsePreview("<html><body>hi</body></html>", page), null);
    const long = parsePreview(`<title>${"x".repeat(400)}</title>`, page);
    assert.ok(long && long.title.length <= 140 && long.title.endsWith("…"));
    assert.equal(parsePreview(`<title>a\u0000b‮c</title>`, page)?.title, "a b c");
  });
  test("decodes the declared character set", () => {
    assert.equal(decodeHtml(Buffer.from([0x63, 0x61, 0x66, 0xe9]), "text/html; charset=iso-8859-1"), "café");
    assert.equal(decodeHtml(Buffer.from("café", "utf8"), "text/html"), "café");
    assert.equal(decodeHtml(Buffer.from("x"), "text/html; charset=nonsense"), "x");
  });
});

describe("pictures", () => {
  test("judged by their first bytes", () => {
    assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0])), "image/jpeg");
    assert.equal(sniffImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), "image/png");
    assert.equal(sniffImage(Buffer.from("GIF89a....")), "image/gif");
    assert.equal(sniffImage(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")])), "image/webp");
    assert.equal(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
    assert.equal(sniffImage(Buffer.from("<html></html>")), null);
    assert.equal(sniffImage(Buffer.alloc(0)), null);
  });
});

describe("reply toggle text", () => {
  test("view / hide labels", () => {
    assert.equal(replyToggleLabel(1, false), "View 1 reply");
    assert.equal(replyToggleLabel(2, false), "View 2 replies");
    assert.equal(replyToggleLabel(51, false), "View 51 replies");
    assert.equal(replyToggleLabel(1234, false), "View 1,234 replies");
    assert.equal(replyToggleLabel(1, true), "Hide replies");
    assert.equal(replyToggleLabel(51, true), "Hide replies");
  });
  test("counts replies at every depth and never the comment itself", () => {
    const at = "2026-01-01T00:00:00Z";
    const list = [
      { id: "a", parent_id: null, created_at: at },
      { id: "b", parent_id: "a", created_at: at },
      { id: "c", parent_id: "b", created_at: at },
      { id: "d", parent_id: "a", created_at: at },
      { id: "e", parent_id: null, created_at: at },
    ];
    assert.equal(replyCount(list, "a"), 3);
    assert.equal(replyCount(list, "b"), 1);
    assert.equal(replyCount(list, "c"), 0);
    assert.equal(replyCount(list, "e"), 0);
    assert.equal(replyCount(list, "missing"), 0);
  });
});

// A real local web server stands in for "the internet". The name below is mapped to it, and its address is allowed only
// for these tests; the production code never passes these options.
describe("fetching, with a local server", () => {
  const servers: http.Server[] = [];
  afterEach(() => {
    clearPreviewCache();
    while (servers.length) servers.pop()?.close();
  });

  function serve(handler: http.RequestListener) {
    return new Promise<{ port: string; deps: FetchDeps; hits: () => number }>((resolve) => {
      let count = 0;
      const server = http.createServer((request, response) => {
        count += 1;
        handler(request, response);
      });
      servers.push(server);
      server.listen(0, "127.0.0.1", () => {
        const port = String((server.address() as AddressInfo).port);
        resolve({
          port,
          hits: () => count,
          deps: {
            extraPorts: [port],
            addressAllowed: (address) => address === "127.0.0.1",
            resolve: async (hostname) => (hostname === "site.test" ? [{ address: "127.0.0.1", family: 4 }] : [{ address: "10.1.2.3", family: 4 }]),
          },
        });
      });
    });
  }

  const html = (body: string) => (_: http.IncomingMessage, response: http.ServerResponse) => {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(body);
  };

  test("reads a page and builds the card with a proxied picture", async () => {
    const { port, deps } = await serve(html(`<title>Hi</title><meta property="og:description" content="D"><meta property="og:image" content="https://cdn.test/p.png">`));
    const preview = await buildPreview(new URL(`http://site.test:${port}/a`), deps);
    assert.ok(preview);
    assert.equal(preview.title, "Hi");
    assert.equal(preview.description, "D");
    assert.equal(preview.image, previewImagePath("https://cdn.test/p.png"));
    assert.equal(preview.video, false);
    assert.equal(preview.url, `http://site.test:${port}/a`);
  });

  test("refuses a name that resolves to a private address, even if another answer is public", async () => {
    const { port, deps, hits } = await serve(html("<title>x</title>"));
    assert.equal(await fetchPublic(`http://internal.test:${port}/`, { accept: "text/html", maxBytes: 1000 }, deps), null);
    const mixed: FetchDeps = { ...deps, resolve: async () => [{ address: "127.0.0.1", family: 4 }, { address: "10.0.0.5", family: 4 }] };
    assert.equal(await fetchPublic(`http://site.test:${port}/`, { accept: "text/html", maxBytes: 1000 }, mixed), null);
    assert.equal(hits(), 0, "the server was never contacted");
  });

  test("the production guard refuses loopback, private and metadata addresses and odd ports without any test options", async () => {
    const { port, hits } = await serve(html("<title>x</title>"));
    for (const address of [`http://127.0.0.1:${port}/`, `http://localhost:${port}/`, "http://169.254.169.254/latest/meta-data/", "http://[::1]/", "http://10.0.0.1/", "http://2130706433/", "http://example.com:8080/", "ftp://example.com/", "http://user:pw@example.com/", "http://intranet/"]) {
      assert.equal(await fetchPublic(address, { accept: "text/html", maxBytes: 1000 }), null, address);
    }
    assert.equal(hits(), 0);
  });

  test("a redirect to a private address is refused; a redirect to an allowed page is followed", async () => {
    const target = await serve(html("<title>Landed</title>"));
    const { port, deps } = await serve((request, response) => {
      if (request.url === "/ok") response.writeHead(302, { Location: `http://site.test:${target.port}/page` }).end();
      else response.writeHead(302, { Location: "http://169.254.169.254/latest/" }).end();
    });
    const both: FetchDeps = { ...deps, extraPorts: [port, target.port] };
    assert.equal((await buildPreview(new URL(`http://site.test:${port}/ok`), both))?.title, "Landed");
    assert.equal(await fetchPublic(`http://site.test:${port}/bad`, { accept: "text/html", maxBytes: 1000 }, both), null);
  });

  test("stops after three redirects", async () => {
    const { port, deps } = await serve((request, response) => {
      const next = Number(request.url?.slice(1) ?? 0) + 1;
      response.writeHead(302, { Location: `/${next}` }).end();
    });
    assert.equal(await fetchPublic(`http://site.test:${port}/0`, { accept: "text/html", maxBytes: 1000 }, deps), null);
  });

  test("not HTML, an error status, a slow server and a huge page are all handled", async () => {
    const json = await serve((_, response) => response.writeHead(200, { "Content-Type": "application/json" }).end("{}"));
    assert.equal(await buildPreview(new URL(`http://site.test:${json.port}/`), json.deps), null);
    const missing = await serve((_, response) => response.writeHead(404, { "Content-Type": "text/html" }).end("<title>Gone</title>"));
    assert.equal(await buildPreview(new URL(`http://site.test:${missing.port}/`), missing.deps), null);
    const slow = await serve(() => undefined);
    const started = Date.now();
    assert.equal(await fetchPublic(`http://site.test:${slow.port}/`, { accept: "text/html", maxBytes: 1000, timeoutMs: 300 }, slow.deps), null);
    assert.ok(Date.now() - started < 2000);
    const huge = await serve((_, response) => {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.write(`<title>Big</title>${"a".repeat(1000)}`);
      response.end("b".repeat(5_000_000));
    });
    const read = await fetchPublic(`http://site.test:${huge.port}/`, { accept: "text/html", maxBytes: 4096 }, huge.deps);
    assert.ok(read && read.body.length === 4096);
  });

  test("a compressed page is decompressed within the same cap", async () => {
    const { gzipSync } = await import("node:zlib");
    const zipped = await serve((_, response) => {
      response.writeHead(200, { "Content-Type": "text/html", "Content-Encoding": "gzip" });
      response.end(gzipSync(`<title>Zipped</title>${"a".repeat(2_000_000)}`));
    });
    const page = await fetchPublic(`http://site.test:${zipped.port}/`, { accept: "text/html", maxBytes: 8192 }, zipped.deps);
    assert.ok(page && page.body.length === 8192 && page.body.toString().startsWith("<title>Zipped</title>"));
    const unknown = await serve((_, response) => response.writeHead(200, { "Content-Type": "text/html", "Content-Encoding": "zstd" }).end("x"));
    assert.equal(await fetchPublic(`http://site.test:${unknown.port}/`, { accept: "text/html", maxBytes: 100 }, unknown.deps), null);
  });

  test("YouTube links get a card from the video id even when the oEmbed lookup is unavailable", async () => {
    const preview = await buildPreview(new URL("https://youtu.be/dQw4w9WgXcQ"), { addressAllowed: () => false });
    assert.ok(preview);
    assert.equal(preview.video, true);
    assert.equal(preview.siteName, "YouTube");
    assert.equal(preview.title, "YouTube video");
    assert.equal(preview.image, previewImagePath(youtubeThumbnail("dQw4w9WgXcQ")));
  });

  test("the picture proxy passes a real picture and refuses SVG, HTML, a wrong type and a big file", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const { port, deps } = await serve((request, response) => {
      if (request.url === "/ok.png") response.writeHead(200, { "Content-Type": "image/png" }).end(png);
      else if (request.url === "/lie.png") response.writeHead(200, { "Content-Type": "image/png" }).end("<html><script>alert(1)</script></html>");
      else if (request.url === "/vec.svg") response.writeHead(200, { "Content-Type": "image/svg+xml" }).end("<svg onload='alert(1)'/>");
      else response.writeHead(200, { "Content-Type": "image/png" }).end(Buffer.concat([png, Buffer.alloc(3 * 1024 * 1024)]));
    });
    const base = `http://site.test:${port}`;
    assert.deepEqual(await fetchImage(`${base}/ok.png`, deps), { type: "image/png", body: png });
    assert.equal(await fetchImage(`${base}/lie.png`, deps), null);
    assert.equal(await fetchImage(`${base}/vec.svg`, deps), null);
    assert.equal(await fetchImage(`${base}/big.png`, deps), null);
  });

  test("a page is read once for many viewers, and a failure is not kept for long", async () => {
    const { port, deps, hits } = await serve(html("<title>Cached</title>"));
    const url = new URL(`http://site.test:${port}/c`);
    const load = (target: URL) => buildPreview(target, deps);
    const [a, b] = await Promise.all([getPreview(url, load), getPreview(url, load)]);
    assert.equal(a?.title, "Cached");
    assert.deepEqual(a, b);
    await getPreview(url, load);
    assert.equal(hits(), 1);
    // After the miss lifetime passes, the next request reads again.
    const missing = new URL(`http://site.test:${port}/d`);
    let calls = 0;
    const failing = async () => {
      calls += 1;
      throw new Error("boom");
    };
    assert.equal(await getPreview(missing, failing), null);
    assert.equal(await getPreview(missing, failing), null);
    assert.equal(calls, 1);
    assert.equal(await getPreview(missing, failing, Date.now() + 6 * 60 * 1000), null);
    assert.equal(calls, 2);
  });
});
