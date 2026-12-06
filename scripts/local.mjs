import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { pathToFileURL } from "node:url";
import { districts } from "../public/schema.mjs";
import { passwordHash, randomSecret } from "../worker/auth.mjs";
import worker from "../worker/index.mjs";

export const demoPasswords = Object.fromEntries(
  Object.keys(districts).map((district, index) => [district, "LocalDemo-2026-" + (index + 1)]),
);
export const demoOverviewPassword = "LocalDemo-2026-overview";

export async function localBindings() {
  const objects = new Map();
  const attempts = new Map();
  const pepper = randomSecret();
  const [initial, overview] = await Promise.all([
    Promise.all(Object.entries(demoPasswords).map(async ([district, password]) =>
      [district, await passwordHash(password, pepper)],
    )),
    passwordHash(demoOverviewPassword, pepper),
  ]);

  return {
    PASSWORD_PEPPER: pepper,
    SESSION_SECRET: randomSecret(),
    INITIAL_PASSWORDS: JSON.stringify(Object.fromEntries(initial)),
    OVERVIEW_AUTH: JSON.stringify({ ...overview, version: crypto.randomUUID() }),
    ROSTERS: {
      async get(key) {
        const file = objects.get(key);
        return file ? { etag: file.etag, json: async () => JSON.parse(file.value) } : null;
      },
      async put(key, value, { onlyIf }) {
        const previous = objects.get(key);
        if (onlyIf instanceof Headers) {
          if (onlyIf.get("If-None-Match") === "*" && previous) return null;
        } else if (onlyIf?.etagMatches !== previous?.etag) {
          return null;
        }
        const etag = createHash("sha256").update(value).digest("hex");
        objects.set(key, { value, etag });
        return { etag };
      },
    },
    PASSWORD_LIMIT: {
      async limit({ key }) {
        const minute = Math.floor(Date.now() / 60_000);
        const before = attempts.get(key);
        const count = before?.minute === minute ? before.count + 1 : 1;
        attempts.set(key, { count, minute });
        return { success: count <= 8 };
      },
    },
    ASSETS: {
      async fetch(request) {
        const path = new URL(request.url).pathname;
        const files = {
          "/": ["index.html", "text/html; charset=utf-8"],
          "/app.mjs": ["app.mjs", "text/javascript; charset=utf-8"],
          "/schema.mjs": ["schema.mjs", "text/javascript; charset=utf-8"],
          "/styles.css": ["styles.css", "text/css; charset=utf-8"],
        };
        if (!Object.hasOwn(files, path)) return new Response("Not found", { status: 404 });
        const [name, type] = files[path];
        const headers = { "Content-Type": type, "Cache-Control": "no-store" };
        const directives = await readFile(new URL("../public/_headers", import.meta.url), "utf8");
        for (const line of directives.split("\n").filter(line => line.startsWith("  "))) {
          const delimiter = line.indexOf(":");
          headers[line.slice(0, delimiter).trim()] = line.slice(delimiter + 1).trim();
        }
        const asset = await readFile(new URL("../public/" + name, import.meta.url));
        return new Response(asset, { headers });
      },
    },
  };
}

export function serveLocalPreview(env) {
  const host = "127.0.0.1";
  const port = Number(process.env.ROSTER_PREVIEW_PORT ?? 8787);
  const origin = `http://${host}:${port}`;
  const allowedHosts = new Set([`${host}:${port}`, `localhost:${port}`]);
  return http.createServer(async (incoming, outgoing) => {
    try {
      const requestHost = incoming.headers.host;
      if (!allowedHosts.has(requestHost) || !incoming.url.startsWith("/")) {
        outgoing.writeHead(400).end();
        return;
      }
      const options = { method: incoming.method, headers: incoming.headers };
      if (!["GET", "HEAD"].includes(incoming.method)) {
        options.body = incoming;
        options.duplex = "half";
      }
      const request = new Request("http://" + requestHost + incoming.url, options);
      const response = await worker.fetch(request, env);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500).end();
    }
  }).listen(port, host, () => {
    console.log("本機預覽 " + origin);
    console.log("此預覽只供測試，伺服器關閉後，測試名單與密碼會重置。");
    for (const [district, password] of Object.entries(demoPasswords)) console.log(districts[district], password);
    console.log("全區（唯讀）", demoOverviewPassword);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  serveLocalPreview(await localBindings());
}
