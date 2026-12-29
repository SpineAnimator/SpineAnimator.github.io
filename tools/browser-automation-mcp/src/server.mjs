import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { chromium } from "playwright";

const allowedOrigins = (process.env.BROWSER_ALLOWED_ORIGINS ?? "http://localhost:*,https://spineanimator.github.io")
  .split(",").map(value => value.trim()).filter(Boolean);
const maxSnapshotChars = Number(process.env.BROWSER_MAX_SNAPSHOT_CHARS ?? 16000);
let browser;
let page;

function assertAllowed(url) {
  const target = new URL(url);
  const allowed = allowedOrigins.some(pattern => {
    if (pattern.endsWith(":*")) return target.origin.startsWith(pattern.slice(0, -1));
    return target.origin === pattern;
  });
  if (!allowed) throw new Error(`Navigation blocked: origin ${target.origin} is not in BROWSER_ALLOWED_ORIGINS`);
  if (!["http:", "https:"].includes(target.protocol)) throw new Error("Only HTTP(S) navigation is allowed");
  return target.href;
}
async function getPage() {
  if (!browser) browser = await chromium.launch({ headless: process.env.BROWSER_HEADLESS !== "false" });
  if (!page || page.isClosed()) page = await (await browser.newContext()).newPage();
  return page;
}
const server = new Server({ name: "spineanimator-browser-automation", version: "0.1.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name:"browser_navigate", description:"Navigate to an HTTP(S) URL whose origin is explicitly allowlisted.", inputSchema:{type:"object",properties:{url:{type:"string",format:"uri"}},required:["url"]} },
    { name:"browser_snapshot", description:"Return the current page title, URL, and visible text for inspection.", inputSchema:{type:"object",properties:{}} },
    { name:"browser_click", description:"Click a page element using a CSS selector.", inputSchema:{type:"object",properties:{selector:{type:"string"}},required:["selector"]} },
    { name:"browser_fill", description:"Fill a form field selected by CSS selector.", inputSchema:{type:"object",properties:{selector:{type:"string"},value:{type:"string"}},required:["selector","value"]} },
    { name:"browser_screenshot", description:"Capture the current browser viewport as a PNG image.", inputSchema:{type:"object",properties:{}} },
    { name:"browser_close", description:"Close the current browser session.", inputSchema:{type:"object",properties:{}} }
  ]
}));
server.setRequestHandler(CallToolRequestSchema, async request => {
  const args = request.params.arguments ?? {};
  try {
    if (request.params.name === "browser_navigate") {
      const target = assertAllowed(args.url);
      const p = await getPage();
      await p.goto(target, { waitUntil: "domcontentloaded", timeout: 30000 });
      return { content:[{type:"text",text:`Opened ${p.url()} — ${await p.title()}`}] };
    }
    if (request.params.name === "browser_snapshot") {
      const p = await getPage();
      const text = await p.locator("body").innerText({timeout:10000}).catch(() => "");
      return { content:[{type:"text",text:JSON.stringify({url:p.url(),title:await p.title(),text:text.slice(0,maxSnapshotChars)})}] };
    }
    if (request.params.name === "browser_click") {
      const p = await getPage();
      await p.locator(args.selector).first().click({timeout:10000});
      return { content:[{type:"text",text:`Clicked selector: ${args.selector}`}] };
    }
    if (request.params.name === "browser_fill") {
      const p = await getPage();
      await p.locator(args.selector).first().fill(args.value,{timeout:10000});
      return { content:[{type:"text",text:`Filled selector: ${args.selector}`}] };
    }
    if (request.params.name === "browser_screenshot") {
      const p = await getPage();
      const image = await p.screenshot({type:"png"});
      return { content:[{type:"image",data:image.toString("base64"),mimeType:"image/png"}] };
    }
    if (request.params.name === "browser_close") {
      if (browser) await browser.close();
      browser = undefined; page = undefined;
      return { content:[{type:"text",text:"Browser session closed"}] };
    }
    throw new Error("Unknown tool");
  } catch (error) {
    return { isError:true, content:[{type:"text",text:error instanceof Error ? error.message : String(error)}] };
  }
});
const transport = new StdioServerTransport();
await server.connect(transport);
