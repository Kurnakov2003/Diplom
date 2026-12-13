#!/usr/bin/env python3
"""SQLite-backed log parser used by the log-analyzer API."""

import argparse
import json
import os
import sqlite3
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

from parsers import parse_line
from demo_deliveries import seed_demo_deliveries
from reports import analytics, event_where, export_csv, export_html


ROOT = Path(__file__).resolve().parents[2]
DB_PATH = Path(os.environ.get(
    "LOG_ANALYZER_DB_PATH",
    str(ROOT / "artifacts" / "log-analyzer" / "data" / "logs.sqlite3"),
))

LEVELS = ["critical", "error", "warning", "info", "debug", "unknown"]
LEVEL_RANK = {name: index for index, name in enumerate(LEVELS[:-1])}

def retention_days():
    try:
        configured = int(os.environ.get("LOG_RETENTION_DAYS", "30"))
    except ValueError:
        configured = 30
    return max(1, min(3650, configured))


def utc_now():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def normalize_time(value):
    if not value:
        return utc_now()
    text = str(value).strip()
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    except (ValueError, OverflowError):
        return utc_now()


def connect():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=FULL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp TEXT NOT NULL,
            level TEXT NOT NULL,
            source TEXT NOT NULL,
            message TEXT NOT NULL,
            file_name TEXT NOT NULL,
            line_number INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_events_timestamp ON events(timestamp);
        CREATE INDEX IF NOT EXISTS idx_events_level ON events(level);
        CREATE TABLE IF NOT EXISTS rules (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1,
            min_level TEXT NOT NULL DEFAULT 'error',
            source_contains TEXT,
            message_contains TEXT,
            threshold INTEGER NOT NULL DEFAULT 1,
            window_seconds INTEGER NOT NULL DEFAULT 60,
            dedupe_seconds INTEGER NOT NULL DEFAULT 300,
            priority INTEGER NOT NULL DEFAULT 3
        );
        CREATE TABLE IF NOT EXISTS notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            rule_id INTEGER,
            rule_name TEXT NOT NULL,
            message TEXT NOT NULL,
            status TEXT NOT NULL,
            event_count INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            sent_at TEXT,
            error TEXT,
            FOREIGN KEY(rule_id) REFERENCES rules(id) ON DELETE SET NULL
        );
        CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at);
        CREATE TABLE IF NOT EXISTS app_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
    """)
    cutoff = (datetime.now(timezone.utc) - timedelta(days=retention_days())).replace(
        microsecond=0
    ).isoformat().replace("+00:00", "Z")
    conn.execute("DELETE FROM events WHERE timestamp < ?", (cutoff,))
    seed(conn)
    conn.commit()
    seed_expanded_demo(conn)
    seed_demo_deliveries(conn)
    return conn


def seed(conn):
    seeded = conn.execute("SELECT 1 FROM app_meta WHERE key='demo_seeded'").fetchone()
    if seeded:
        return
    if conn.execute("SELECT COUNT(*) FROM events").fetchone()[0] == 0:
        now = datetime.now(timezone.utc).replace(microsecond=0)
        demo = [
            (-18, "info", "gateway", "Служба шлюза запущена"),
            (-14, "warning", "nginx", "Медленный ответ upstream: 1.8 s"),
            (-10, "error", "auth-service", "Ошибка проверки сессии для запроса"),
            (-7, "critical", "database", "Соединение с базой временно потеряно"),
            (-3, "info", "worker", "Задача обработки завершена"),
        ]
        conn.executemany(
            "INSERT INTO events(timestamp,level,source,message,file_name,line_number) VALUES(?,?,?,?,?,?)",
            [
                ((now + timedelta(minutes=offset)).isoformat().replace("+00:00", "Z"),
                 level, source, message, "demo.log", idx)
                for idx, (offset, level, source, message) in enumerate(demo, start=1)
            ],
        )
        conn.commit()
    if conn.execute("SELECT COUNT(*) FROM rules").fetchone()[0] == 0:
        conn.executemany(
            """INSERT INTO rules(name,enabled,min_level,source_contains,message_contains,
               threshold,window_seconds,dedupe_seconds,priority) VALUES(?,?,?,?,?,?,?,?,?)""",
            [
                ("Критические ошибки", 1, "critical", None, None, 1, 60, 300, 1),
                ("Ошибки авторизации", 1, "error", "auth", None, 3, 300, 600, 2),
            ],
        )
    conn.execute("INSERT INTO app_meta(key,value) VALUES('demo_seeded','1')")
    conn.commit()


def seed_expanded_demo(conn):
    conn.execute("BEGIN IMMEDIATE")
    try:
        seeded = conn.execute(
            "SELECT 1 FROM app_meta WHERE key='expanded_demo_seeded_v1'"
        ).fetchone()
        if seeded:
            conn.commit()
            return

        now = datetime.now(timezone.utc).replace(microsecond=0)
        demo = [
        ("info", "api-gateway", "Запрос обработан успешно"),
        ("warning", "nginx", "Время ответа upstream превысило 1.2 секунды"),
        ("error", "payment-service", "Не удалось подтвердить тестовый платёж"),
        ("info", "worker", "Фоновая задача завершена"),
        ("debug", "cache", "Ключ обновлён в локальном кэше"),
        ("warning", "storage", "Свободное место ниже демонстрационного порога"),
        ("critical", "database", "Соединение восстановлено после краткого сбоя"),
        ("info", "scheduler", "Плановая задача запущена"),
        ("error", "frontend", "Тестовый запрос завершился с кодом 502"),
        ("info", "metrics", "Метрики сервиса отправлены"),
        ("warning", "queue", "В очереди накопилось несколько тестовых задач"),
        ("debug", "worker", "Повторная обработка тестового задания"),
        ("info", "backup", "Проверка резервной копии завершена"),
        ("error", "search-service", "Тестовый индекс временно недоступен"),
        ("info", "api-gateway", "Проверка маршрута завершена"),
        ("warning", "database", "Запрос выполнен дольше ожидаемого"),
        ("error", "auth-service", "Демонстрационная ошибка проверки сессии"),
        ("info", "notifications", "Уведомление добавлено в локальную очередь"),
        ("debug", "cache", "Кэш-попадание для тестового ключа"),
        ("warning", "scheduler", "Задача перенесена на следующий интервал"),
        ("info", "worker", "Пакет тестовых событий обработан"),
        ("error", "storage", "Тестовая операция чтения завершилась ошибкой"),
        ("info", "database", "Соединение с тестовой базой активно"),
        ("warning", "api-gateway", "Получен запрос без необязательного заголовка"),
        ]
        conn.executemany(
            """INSERT INTO events(timestamp,level,source,message,file_name,line_number)
               VALUES(?,?,?,?,?,?)""",
            [
                (
                    (now - timedelta(minutes=5 + index * 3))
                    .isoformat().replace("+00:00", "Z"),
                    level,
                    source,
                    f"{message} (демо {index + 1})",
                    "demo-expanded.log",
                    index + 1,
                )
                for index, (level, source, message) in enumerate(demo * 2)
            ],
        )
        conn.execute(
            "INSERT INTO app_meta(key,value) VALUES('expanded_demo_seeded_v1','1')"
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def row_event(row):
    return {
        "id": row["id"], "timestamp": row["timestamp"], "level": row["level"],
        "source": row["source"], "message": row["message"],
        "fileName": row["file_name"], "lineNumber": row["line_number"],
    }


def rule_obj(row):
    return {
        "id": row["id"], "name": row["name"], "enabled": bool(row["enabled"]),
        "minLevel": row["min_level"], "sourceContains": row["source_contains"],
        "messageContains": row["message_contains"], "threshold": row["threshold"],
        "windowSeconds": row["window_seconds"], "dedupeSeconds": row["dedupe_seconds"],
        "priority": row["priority"],
    }


def notification_obj(row):
    return {
        "id": row["id"], "ruleName": row["rule_name"], "message": row["message"],
        "status": row["status"], "eventCount": row["event_count"],
        "createdAt": row["created_at"], "sentAt": row["sent_at"], "error": row["error"],
    }


def levels_for(min_level):
    if min_level == "unknown":
        return ["unknown"]
    if min_level not in LEVEL_RANK:
        return ["critical", "error"]
    return [level for level in LEVEL_RANK if LEVEL_RANK[level] <= LEVEL_RANK[min_level]]


def evaluate_rules(conn, event):
    rules = conn.execute("SELECT * FROM rules WHERE enabled=1").fetchall()
    now = utc_now()
    created = []
    for rule in rules:
        if event["level"] not in levels_for(rule["min_level"]):
            continue
        if rule["source_contains"] and rule["source_contains"].lower() not in event["source"].lower():
            continue
        if rule["message_contains"] and rule["message_contains"].lower() not in event["message"].lower():
            continue
        cutoff = (datetime.now(timezone.utc) - timedelta(seconds=rule["window_seconds"])).isoformat().replace("+00:00", "Z")
        clauses = ["timestamp >= ?", "level IN (" + ",".join("?" for _ in levels_for(rule["min_level"])) + ")"]
        params = [cutoff] + levels_for(rule["min_level"])
        if rule["source_contains"]:
            clauses.append("lower(source) LIKE ?")
            params.append("%" + rule["source_contains"].lower() + "%")
        if rule["message_contains"]:
            clauses.append("lower(message) LIKE ?")
            params.append("%" + rule["message_contains"].lower() + "%")
        count = conn.execute("SELECT COUNT(*) FROM events WHERE " + " AND ".join(clauses), params).fetchone()[0]
        if count < rule["threshold"]:
            continue
        if rule["dedupe_seconds"] > 0:
            recent = (datetime.now(timezone.utc) - timedelta(seconds=rule["dedupe_seconds"])).isoformat().replace("+00:00", "Z")
            exists = conn.execute(
                "SELECT 1 FROM notifications WHERE rule_id=? AND created_at>=? LIMIT 1",
                (rule["id"], recent),
            ).fetchone()
            if exists:
                continue
        message = "{}: {} (событий за {} сек.: {})".format(
            rule["name"], event["message"][:300], rule["window_seconds"], count
        )
        cursor = conn.execute(
            """INSERT INTO notifications(rule_id,rule_name,message,status,event_count,created_at,sent_at,error)
               VALUES(?,?,?,?,?,?,NULL,?)""",
            (rule["id"], rule["name"], message, "queued", count, now,
             "Канал Telegram не настроен; уведомление сохранено в очереди"),
        )
        created.append({"id": cursor.lastrowid, "ruleName": rule["name"], "message": message})
    return created


def ingest(conn, file_path, file_name):
    total = parsed = alerts = 0
    issues = []
    created_notifications = []
    with open(file_path, "r", encoding="utf-8", errors="replace") as stream:
        for line_number, line in enumerate(stream, start=1):
            total += 1
            try:
                event = parse_line(line, file_name, line_number)
                cursor = conn.execute(
                    """INSERT INTO events(timestamp,level,source,message,file_name,line_number)
                       VALUES(?,?,?,?,?,?)""",
                    (event["timestamp"], event["level"], event["source"], event["message"],
                     event["fileName"], event["lineNumber"]),
                )
                parsed += 1
                created = evaluate_rules(conn, event)
                created_notifications.extend(created)
                alerts += len(created)
            except ValueError as exc:
                if len(issues) < 50:
                    issues.append({"lineNumber": line_number, "reason": str(exc)})
            if total % 500 == 0:
                conn.commit()
    conn.commit()
    return {
        "fileName": file_name, "totalLines": total, "parsedCount": parsed,
        "errorCount": total - parsed, "alertCount": alerts, "issues": issues,
        "createdNotifications": created_notifications,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["query"])
    parser.add_argument("--file")
    parser.add_argument("--name")
    args = parser.parse_args()
    request = json.load(sys.stdin) if not sys.stdin.isatty() else {}
    conn = connect()
    try:
        action = request.get("action")
        if action == "ingest":
            result = ingest(conn, args.file, args.name or "upload.log")
        elif action == "analytics":
            result = analytics(conn, request)
        elif action == "export":
            if request["format"] == "csv":
                export_csv(conn, request, args.file)
            elif request["format"] == "html":
                export_html(conn, request, args.file)
            else:
                raise ValueError("Неизвестный формат отчёта")
            result = {"written": True}
        elif action == "events":
            where, params = event_where(request)
            page, size = max(1, int(request.get("page", 1))), min(100, max(1, int(request.get("pageSize", 20))))
            total = conn.execute("SELECT COUNT(*) FROM events" + where, params).fetchone()[0]
            rows = conn.execute(
                "SELECT * FROM events" + where + " ORDER BY timestamp DESC,id DESC LIMIT ? OFFSET ?",
                params + [size, (page - 1) * size],
            ).fetchall()
            result = {"items": [row_event(row) for row in rows], "total": total, "page": page, "pageSize": size}
        elif action == "stats":
            clauses, params = [], []
            for field, op in [("from", ">="), ("to", "<=")]:
                if request.get(field):
                    clauses.append("timestamp " + op + " ?")
                    params.append(normalize_time(request[field]))
            where = " WHERE " + " AND ".join(clauses) if clauses else ""
            counts = {row["level"]: row["n"] for row in conn.execute(
                "SELECT level,COUNT(*) AS n FROM events" + where + " GROUP BY level", params
            )}
            latest = conn.execute("SELECT MAX(timestamp) FROM events" + where, params).fetchone()[0]
            result = {"total": sum(counts.values()), **{level: counts.get(level, 0) for level in LEVELS}, "latestAt": latest}
        elif action == "rules":
            result = [rule_obj(row) for row in conn.execute("SELECT * FROM rules ORDER BY priority,name")]
        elif action == "create_rule":
            fields = {
                "name": request["name"], "enabled": int(request["enabled"]),
                "min_level": request["minLevel"], "source_contains": request.get("sourceContains"),
                "message_contains": request.get("messageContains"), "threshold": int(request["threshold"]),
                "window_seconds": int(request["windowSeconds"]), "dedupe_seconds": int(request["dedupeSeconds"]),
                "priority": int(request["priority"]),
            }
            cursor = conn.execute(
                """INSERT INTO rules(name,enabled,min_level,source_contains,message_contains,threshold,
                   window_seconds,dedupe_seconds,priority) VALUES(:name,:enabled,:min_level,:source_contains,
                   :message_contains,:threshold,:window_seconds,:dedupe_seconds,:priority)""", fields,
            )
            conn.commit()
            result = rule_obj(conn.execute("SELECT * FROM rules WHERE id=?", (cursor.lastrowid,)).fetchone())
        elif action == "update_rule":
            rule_id = int(request["id"])
            allowed = {"name": "name", "enabled": "enabled", "minLevel": "min_level",
                       "sourceContains": "source_contains", "messageContains": "message_contains",
                       "threshold": "threshold", "windowSeconds": "window_seconds",
                       "dedupeSeconds": "dedupe_seconds", "priority": "priority"}
            values = {allowed[key]: (int(value) if key == "enabled" else value)
                      for key, value in request.items() if key in allowed}
            if values:
                statement = "UPDATE rules SET " + ",".join(name + "=?" for name in values) + " WHERE id=?"
                conn.execute(statement, list(values.values()) + [rule_id])
                conn.commit()
            row = conn.execute("SELECT * FROM rules WHERE id=?", (rule_id,)).fetchone()
            result = rule_obj(row) if row else None
        elif action == "delete_rule":
            cursor = conn.execute("DELETE FROM rules WHERE id=?", (int(request["id"]),))
            conn.commit()
            result = {"deleted": cursor.rowcount > 0}
        elif action == "notifications":
            page, size = max(1, int(request.get("page", 1))), min(100, max(1, int(request.get("pageSize", 20))))
            total = conn.execute("SELECT COUNT(*) FROM notifications").fetchone()[0]
            rows = conn.execute(
                "SELECT * FROM notifications ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?",
                (size, (page - 1) * size),
            ).fetchall()
            result = {"items": [notification_obj(row) for row in rows], "total": total, "page": page, "pageSize": size}
        elif action == "update_notification":
            notification_id = int(request["id"])
            status = request["status"]
            if status not in {"queued", "sent", "failed", "skipped"}:
                raise ValueError("Некорректный статус уведомления")
            cursor = conn.execute(
                "UPDATE notifications SET status=?,sent_at=?,error=? WHERE id=?",
                (status, request.get("sentAt"), request.get("error"), notification_id),
            )
            conn.commit()
            result = {"updated": cursor.rowcount > 0}
        elif action == "cleanup":
            days = retention_days()
            cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).replace(
                microsecond=0
            ).isoformat().replace("+00:00", "Z")
            cursor = conn.execute("DELETE FROM events WHERE timestamp < ?", (cutoff,))
            conn.commit()
            result = {"deleted": cursor.rowcount, "retentionDays": days}
        else:
            raise ValueError("Неизвестная операция")
        print(json.dumps(result, ensure_ascii=False))
    finally:
        conn.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
