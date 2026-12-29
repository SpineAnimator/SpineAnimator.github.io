import test from "node:test";
import assert from "node:assert/strict";

test("browser MCP server source enforces an explicit origin allowlist", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/server.mjs", import.meta.url), "utf8");
  assert.match(source, /BROWSER_ALLOWED_ORIGINS/);
  assert.match(source, /Navigation blocked/);
  assert.match(source, /Only HTTP\(S\) navigation is allowed/);
});

test("browser MCP server does not expose cookie or storage extraction tools", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/server.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /browser_get_cookies|localStorage|sessionStorage/);
});
