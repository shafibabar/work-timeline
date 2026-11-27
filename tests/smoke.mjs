// End-to-end smoke test: opens the real page in headless Chrome with invented GitHub data and checks what is drawn.
// Run: node tests/smoke.mjs [--shot]   (--shot also saves screenshots under .smoke/)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const run = promisify(execFile);
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHROME = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(p => fs.existsSync(p));
if (!CHROME) { console.log("SKIP: Chrome not found"); process.exit(0); }

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const page = (extra = "") => fs.readFileSync(path.join(root, "index.html"), "utf8")
  .replace('<script type="module" src="js/app.js"></script>', `<script type="module" src="tests/smoke-stub.js"></script>${extra}<script type="module" src="js/app.js"></script>`);
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/smoke.html") { res.writeHead(200, { "content-type": "text/html" }); res.end(page()); return; }
  if (url.pathname === "/smoke-evals.html") { res.writeHead(200, { "content-type": "text/html" }); res.end(page('<script type="module" src="tests/smoke-evals.js"></script>')); return; }
  const file = path.join(root, path.normalize(url.pathname));
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" }); res.end(fs.readFileSync(file));
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
// Chrome runs alongside this process (not blocking it), because this process is also the web server Chrome reads from.
const chrome = async (...args) => (await run(CHROME, ["--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${path.join(root, ".smoke", "profile")}`, "--virtual-time-budget=4000", ...args], { encoding: "utf8", timeout: 60000, maxBuffer: 64 * 1024 * 1024 })).stdout;

let failed = 0;
const check = (name, ok) => { console.log(`${ok ? "PASS" : "FAIL"}: ${name}`); if (!ok) failed++; };
try {
  fs.mkdirSync(path.join(root, ".smoke"), { recursive: true });
  const dom = await chrome("--window-size=1400,900", "--dump-dom", `${base}/smoke.html`);
  const count = re => (dom.match(re) || []).length;
  check("the app is shown and the token screen is hidden", /<section id="gate"[^>]*hidden/.test(dom) && !/<div id="app"[^>]*hidden/.test(dom));
  check("the project drop-down lists the project", dom.includes(">Demo Project</option>"));
  check("the tree shows the parent and its open sub-issue", dom.includes("#10") && dom.includes("Gadget rebuild"));
  check("the selected parent's header is shown", /<h2>#10\s+Wave<\/h2>/.test(dom));
  check("timeline cards are drawn", count(/class="card g-/g) > 20);
  check("phase headers are drawn", ["Planning", "Build", "Evals", "Review", "Merged"].every(p => dom.includes(`<h3>${p}</h3>`)));
  check("the Evals tab is enabled with 3 runs", dom.includes(">Evals (3)</button>"));
  check("prompt and interruption cards exist", dom.includes("“fix the skill, not the graders”") && dom.includes("Turn interrupted by user"));
  check("no script text from GitHub became markup", !dom.includes("<script>alert"));
  if (process.argv.includes("--shot")) {
    await chrome("--window-size=1400,900", `--screenshot=${path.join(root, ".smoke", "timeline.png")}`, `${base}/smoke.html`);
    await chrome("--window-size=1400,900", `--screenshot=${path.join(root, ".smoke", "evals.png")}`, `${base}/smoke-evals.html`);
    await chrome("--window-size=820,900", `--screenshot=${path.join(root, ".smoke", "narrow.png")}`, `${base}/smoke.html`);
    console.log("screenshots saved in .smoke/");
  }
} finally { server.close(); }
process.exit(failed ? 1 : 0);
