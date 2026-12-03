import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../../", import.meta.url);
const read = path => readFile(new URL(path, root), "utf8");

test("Spine Scripts page has canonical, social and WebApplication metadata", async () => {
  const html = await read("spine-scripts/index.html");
  assert.match(html, /<meta name="robots" content="index,follow/);
  assert.match(html, /<link rel="canonical" href="https:\/\/spineanimator\.github\.io\/spine-scripts\/">/);
  assert.match(html, /<meta property="og:title"/);
  assert.match(html, /<meta name="twitter:card"/);
  const schema = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(schema, "WebApplication JSON-LD is missing");
  assert.equal(JSON.parse(schema[1])["@type"], "WebApplication");
});

test("robots and sitemap publish exactly the three canonical public routes", async () => {
  const robots = await read("robots.txt");
  const sitemap = await read("sitemap.xml");
  assert.match(robots, /^User-agent:\s*\*$/m);
  assert.match(robots, /^Allow:\s*\/$/m);
  assert.match(robots, /^Sitemap:\s*https:\/\/spineanimator\.github\.io\/sitemap\.xml$/m);
  for (const route of [
    "https://spineanimator.github.io/",
    "https://spineanimator.github.io/Spine-Mask-Tool/",
    "https://spineanimator.github.io/spine-scripts/"
  ]) assert.ok(sitemap.includes(`<loc>${route}</loc>`), `missing sitemap route: ${route}`);
  assert.equal((sitemap.match(/<loc>/g) || []).length, 3);
});
