/**
 * Isolated HTTP contract test; never modifies or bypasses authentication in the app.
 * The test-only bundle replaces auth middleware, uses a temporary SQLite file and
 * listens on an ephemeral loopback port. Real anonymous access is checked separately.
 * Run: node tests/api-reports.mjs (after building API).
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const apiDir = path.join(root, "artifacts/api-server");
const require = createRequire(path.join(apiDir, "package.json"));
const { build } = require("esbuild");
const express = require("express");
const temp = await mkdtemp(path.join(tmpdir(), "log-report-test-"));
const output = path.join(apiDir, "dist/report-test.mjs");
const previousDatabase = process.env.LOG_ANALYZER_DB_PATH;
process.env.LOG_ANALYZER_DB_PATH = path.join(temp, "test.sqlite3");
let server;
try {
  await build({
    entryPoints: [path.join(apiDir, "src/routes/log-analyzer.ts")],
    outfile: output, bundle: true, platform: "node", format: "esm",
    banner: { js: "import {createRequire as testRequire} from 'node:module'; const require = testRequire(import.meta.url);" },
    plugins: [{
      name: "isolated-http-test",
      setup(plugin) {
        plugin.onLoad({ filter: /middlewares\/requireAuth\.ts$/ }, () => ({
          contents: "export const requireAuth = (_req, _res, next) => next();", loader: "js",
        }));
        plugin.onLoad({ filter: /lib\/logger\.ts$/ }, () => ({
          contents: "export const logger = {warn(){},error(){}};", loader: "js",
        }));
      },
    }],
  });
  const { default: router } = await import(pathToFileURL(output).href);
  const app = express();
  app.use("/api", router);
  app.use((err, _req, res, _next) => {
    process.stderr.write(`${err.stack}\n`);
    res.status(500).json({ error: "Test server failed" });
  });
  server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let response = await fetch(`${base}/analytics`);
  assert.equal(response.status, 200);
  let report = await response.json();
  assert.equal(report.stats.total, 53);
  assert.equal(report.timeline.reduce((sum, row) => sum + row.count, 0), 53);
  const notifications = await (await fetch(`${base}/notifications`)).json();
  assert.equal(notifications.total, 12);
  assert.ok(notifications.items.every(row => row.ruleName.startsWith("[ДЕМО]")));
  const again = await (await fetch(`${base}/notifications`)).json();
  assert.equal(again.total, 12);
  for (const endpoint of ["analytics", "reports/export?format=html"]) {
    const sep = endpoint.includes("?") ? "&" : "?";
    assert.equal((await fetch(`${base}/${endpoint}${sep}from=invalid`)).status, 400);
    assert.equal((await fetch(
      `${base}/${endpoint}${sep}from=2026-11-18T00:00:00Z&to=2026-11-17T00:00:00Z`,
    )).status, 400);
  }
  assert.equal((await fetch(`${base}/reports/export?format=pdf`)).status, 400);
  response = await fetch(`${base}/reports/export?format=csv`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-disposition"), /attachment;.*\.csv/);
  assert.match(response.headers.get("content-type"), /text\/csv/);
  const csv = await response.text();
  assert.equal(csv.trim().split("\r\n").length, 54);
  const filtered = await fetch(`${base}/analytics?level=critical`);
  report = await filtered.json();
  assert.equal(report.stats.total, 3);
  response = await fetch(`${base}/reports/export?format=html&level=critical`);
  const html = await response.text();
  assert.match(html, /Событий: 3/);
  assert.match(html, /<svg/);
  assert.doesNotMatch(html, /<script/);
  report = await (await fetch(`${base}/analytics?search=not-found-unique-test`)).json();
  assert.equal(report.stats.total, 0);
  assert.equal(report.timeline.length, 0);
  // Export must include all 190 matching events, despite a maximum list page of 100.
  execFileSync("python3", ["-c", `
import sqlite3,sys
conn=sqlite3.connect(sys.argv[1])
conn.executemany("INSERT INTO events(timestamp,level,source,message,file_name,line_number) VALUES(?,?,?,?,?,?)",
 [("2026-11-17T11:00:00Z","error","api-test","test-only-row","test-only.log",i) for i in range(137)])
conn.commit()
`, process.env.LOG_ANALYZER_DB_PATH]);
  const fullCsv = await (await fetch(`${base}/reports/export?format=csv`)).text();
  assert.equal(fullCsv.trim().split("\r\n").length, 191);
  console.log("HTTP reports: filters, validation, downloads, demo idempotence and full CSV passed.");
} finally {
  if (server) await new Promise(resolve => server.close(resolve));
  if (previousDatabase === undefined) delete process.env.LOG_ANALYZER_DB_PATH;
  else process.env.LOG_ANALYZER_DB_PATH = previousDatabase;
  await rm(output, { force: true });
  await rm(temp, { recursive: true, force: true });
}
