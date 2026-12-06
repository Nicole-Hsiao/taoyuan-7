import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";

const defaultWorkerUrl = "https://taoyuan-7.church-district-roster.workers.dev";
let worker;
try {
  worker = new URL(process.env.WORKER_URL || defaultWorkerUrl);
  if (worker.protocol !== "https:" || !/^[a-z0-9.-]+$/.test(worker.hostname) ||
      worker.pathname !== "/" || worker.search || worker.hash || worker.username || worker.password) {
    throw new Error();
  }
} catch {
  console.error("WORKER_URL 必須是 Worker 的 HTTPS 網站網址。");
  process.exit(1);
}

const template = await readFile("pages/index.html", "utf8");
await mkdir("_site", { recursive: true });
await writeFile("_site/index.html", template.replace("__WORKER_URL__", worker.origin + "/"));
await copyFile("public/styles.css", "_site/styles.css");
