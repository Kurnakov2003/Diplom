import { Router, type IRouter } from "express";
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { logger } from "../lib/logger";
import { requireAuth } from "../middlewares/requireAuth";
import {
  isTelegramConfigured,
  sendTelegramMessage,
  TelegramNotConfiguredError,
} from "../services/telegram";
import {
  CreateRuleBody,
  CreateRuleResponse,
  GetAnalyticsQueryParams,
  GetAnalyticsResponse,
  ExportReportQueryParams,
  DeleteRuleParams,
  ListEventsQueryParams,
  ListEventsResponse,
  ListNotificationsQueryParams,
  ListNotificationsResponse,
  ListRulesResponse,
  GetEventStatsQueryParams,
  GetEventStatsResponse,
  UpdateRuleBody,
  UpdateRuleParams,
  UpdateRuleResponse,
  UploadLogQueryParams,
  UploadLogResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();
const maxUploadBytes = 250 * 1024 * 1024;
const apiDistDir = dirname(fileURLToPath(import.meta.url));
const apiServerDir = resolve(apiDistDir, "..");
const pythonCli = join(apiDistDir, "python", "log_analyzer", "cli.py");
const databasePath = process.env.LOG_ANALYZER_DB_PATH
  ?? resolve(apiServerDir, "../log-analyzer/data/logs.sqlite3");
router.use(requireAuth);

function dateQuery(value: unknown): unknown {
  return typeof value === "string" ? new Date(value) : value;
}

function runPython<T>(request: Record<string, unknown>, args: string[] = []): Promise<T> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("python3", [pythonCli, "query", ...args], {
      cwd: apiServerDir,
      env: { ...process.env, LOG_ANALYZER_DB_PATH: databasePath },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || `Python process exited with code ${code}`));
        return;
      }
      try {
        resolvePromise(JSON.parse(stdout) as T);
      } catch {
        reject(new Error("Python backend returned invalid JSON"));
      }
    });
    child.stdin.end(JSON.stringify(request));
  });
}

router.get("/analytics", async (req, res): Promise<void> => {
  const parsed = GetAnalyticsQueryParams.safeParse({
    ...req.query, from: dateQuery(req.query.from), to: dateQuery(req.query.to),
  });
  if (!parsed.success) {
    res.status(400).json({ error: "Некорректные фильтры или даты" });
    return;
  }
  if (parsed.data.from && parsed.data.to && parsed.data.from > parsed.data.to) {
    res.status(400).json({ error: "Начало периода не может быть позже окончания" });
    return;
  }
  const result = await runPython({
    ...parsed.data, action: "analytics",
    from: parsed.data.from?.toISOString(), to: parsed.data.to?.toISOString(),
  });
  res.setHeader("Cache-Control", "private, no-store");
  res.json(GetAnalyticsResponse.parse(result));
});

router.get("/reports/export", async (req, res): Promise<void> => {
  const parsed = ExportReportQueryParams.safeParse({
    ...req.query, from: dateQuery(req.query.from), to: dateQuery(req.query.to),
  });
  if (!parsed.success) {
    res.status(400).json({ error: "Некорректный формат отчёта, фильтры или даты" });
    return;
  }
  if (parsed.data.from && parsed.data.to && parsed.data.from > parsed.data.to) {
    res.status(400).json({ error: "Начало периода не может быть позже окончания" });
    return;
  }
  const tempDir = await mkdtemp(join(tmpdir(), "log-report-"));
  const format = parsed.data.format;
  const filePath = join(tempDir, `report.${format}`);
  try {
    await runPython({
      ...parsed.data, action: "export",
      from: parsed.data.from?.toISOString(), to: parsed.data.to?.toISOString(),
    }, ["--file", filePath]);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.type(format === "csv" ? "text/csv" : "text/html");
    await new Promise<void>((resolveDownload, reject) => {
      res.download(filePath, `log-analysis-${new Date().toISOString().slice(0, 10)}.${format}`, (error) => {
        if (error) reject(error);
        else resolveDownload();
      });
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

router.get("/events", async (req, res): Promise<void> => {
  const parsed = ListEventsQueryParams.safeParse({
    ...req.query,
    from: dateQuery(req.query.from),
    to: dateQuery(req.query.to),
  });
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error?.message ?? "Некорректные параметры поиска" });
    return;
  }
  const result = await runPython<Record<string, unknown>>({
    action: "events",
    ...parsed.data,
    from: parsed.data?.from?.toISOString(),
    to: parsed.data?.to?.toISOString(),
  });
  res.json(ListEventsResponse.parse(result));
});

router.get("/events/stats", async (req, res): Promise<void> => {
  const parsed = GetEventStatsQueryParams.safeParse({
    ...req.query,
    from: dateQuery(req.query.from),
    to: dateQuery(req.query.to),
  });
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error?.message ?? "Некорректный период" });
    return;
  }
  const result = await runPython<Record<string, unknown>>({
    action: "stats",
    from: parsed.data?.from?.toISOString(),
    to: parsed.data?.to?.toISOString(),
  });
  res.json(GetEventStatsResponse.parse(result));
});

router.post("/logs/upload", async (req, res): Promise<void> => {
  const parsed = UploadLogQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  if (!req.is("application/octet-stream")) {
    res.status(415).json({ error: "Отправьте файл как application/octet-stream" });
    return;
  }
  const safeName = basename(parsed.data.fileName).replace(/[\u0000-\u001f]/g, "_").slice(0, 255);
  const tempDir = await mkdtemp(join(tmpdir(), "log-analyzer-"));
  const filePath = join(tempDir, randomUUID() + ".log");
  try {
    let bytes = 0;
    const limiter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > maxUploadBytes) {
          callback(new Error("UPLOAD_LIMIT"));
          return;
        }
        callback(null, chunk);
      },
    });
    await pipeline(req, limiter, createWriteStream(filePath, { flags: "wx" }));
    if (bytes === 0) {
      res.status(400).json({ error: "Файл пуст" });
      return;
    }
    const result = await runPython<Record<string, unknown> & {
      createdNotifications?: Array<{ id: number; message: string }>;
    }>(
      { action: "ingest" },
      ["--file", filePath, "--name", safeName],
    );
    for (const notification of result.createdNotifications ?? []) {
      if (!isTelegramConfigured()) continue;
      try {
        await sendTelegramMessage(notification.message);
        await runPython({
          action: "update_notification",
          id: notification.id,
          status: "sent",
          sentAt: new Date().toISOString(),
          error: null,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Не удалось отправить сообщение";
        try {
          await runPython({
            action: "update_notification",
            id: notification.id,
            status: "failed",
            sentAt: null,
            error: message.slice(0, 500),
          });
        } catch (updateError) {
          logger.error({ err: updateError }, "Could not update Telegram delivery status");
        }
        logger.warn({ notificationId: notification.id, err: message }, "Telegram delivery failed");
      }
    }
    res.json(UploadLogResponse.parse(result));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Ошибка обработки файла";
    req.log.warn({ err: message }, "Log upload failed");
    if (message.includes("UPLOAD_LIMIT")) {
      res.status(413).json({ error: "Максимальный размер файла — 250 МБ" });
      return;
    }
    if (!res.headersSent) res.status(500).json({ error: "Не удалось обработать файл" });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

router.get("/rules", async (_req, res): Promise<void> => {
  const result = await runPython<unknown[]>({ action: "rules" });
  res.json(ListRulesResponse.parse(result));
});

router.post("/rules", async (req, res): Promise<void> => {
  const parsed = CreateRuleBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const result = await runPython<Record<string, unknown>>({ action: "create_rule", ...parsed.data });
  res.status(201).json(CreateRuleResponse.parse(result));
});

router.patch("/rules/:id", async (req, res): Promise<void> => {
  const params = UpdateRuleParams.safeParse(req.params);
  const body = UpdateRuleBody.safeParse(req.body);
  if (!params.success || !body.success) {
    const message = !params.success
      ? params.error.message
      : !body.success
        ? body.error.message
        : "Некорректные данные";
    res.status(400).json({ error: message });
    return;
  }
  const result = await runPython<Record<string, unknown> | null>({
    action: "update_rule", id: params.data.id, ...body.data,
  });
  if (!result) {
    res.status(404).json({ error: "Правило не найдено" });
    return;
  }
  res.json(UpdateRuleResponse.parse(result));
});

router.delete("/rules/:id", async (req, res): Promise<void> => {
  const params = DeleteRuleParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const result = await runPython<{ deleted: boolean }>({ action: "delete_rule", id: params.data.id });
  if (!result.deleted) {
    res.status(404).json({ error: "Правило не найдено" });
    return;
  }
  res.status(204).end();
});

router.get("/notifications", async (req, res): Promise<void> => {
  const parsed = ListNotificationsQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const result = await runPython<Record<string, unknown>>({ action: "notifications", ...parsed.data });
  res.json(ListNotificationsResponse.parse(result));
});

router.get("/notifications/telegram/status", (_req, res): void => {
  res.json({ configured: isTelegramConfigured() });
});

router.post("/notifications/telegram/test", async (_req, res): Promise<void> => {
  try {
    await sendTelegramMessage("Тестовое сообщение от анализатора логов. Настройка Telegram работает.");
    res.json({ sent: true });
  } catch (error) {
    if (error instanceof TelegramNotConfiguredError) {
      res.status(409).json({ error: error.message });
      return;
    }
    const message = error instanceof Error ? error.message : "Не удалось отправить тестовое сообщение";
    logger.warn({ err: message }, "Telegram test message failed");
    res.status(502).json({ error: message });
  }
});

const cleanup = () => {
  void runPython({ action: "cleanup" }).catch((err) => {
    logger.warn({ err }, "Log retention cleanup failed");
  });
};

const cleanupTimer = setInterval(cleanup, 60 * 60 * 1000);
cleanupTimer.unref();
setTimeout(cleanup, 5_000).unref();

export default router;
