"""Idempotent, explicitly synthetic delivery history; never contacts Telegram."""

from datetime import datetime, timedelta, timezone


def seed_demo_deliveries(conn):
    conn.execute("BEGIN IMMEDIATE")
    try:
        if conn.execute(
            "SELECT 1 FROM app_meta WHERE key='demo_deliveries_v1'"
        ).fetchone():
            conn.commit()
            return
        now = datetime.now(timezone.utc).replace(microsecond=0)
        cases = [
            ("Критические ошибки", "database: потеря соединения", 1),
            ("Ошибки авторизации", "auth-service: повторные ошибки сессии", 4),
            ("Медленные запросы", "nginx: превышение времени ответа", 7),
            ("Очередь задач", "worker: накопление тестовых заданий", 12),
        ]
        rows = []
        for index in range(12):
            name, message, count = cases[index % len(cases)]
            status = ("sent", "queued", "failed")[index % 3]
            created = now - timedelta(minutes=5 + index * 13)
            sent = created + timedelta(seconds=2) if status == "sent" else None
            error = {
                "sent": None,
                "queued": "Демонстрация ожидания настройки канала; отправка не выполнялась.",
                "failed": "Смоделированная ошибка Telegram: чат недоступен; отправка не выполнялась.",
            }[status]
            rows.append((
                None, "[ДЕМО] " + name,
                "[ДЕМО] " + message + ". Синтетический пример, в Telegram не отправлялся.",
                status, count, created.isoformat().replace("+00:00", "Z"),
                sent.isoformat().replace("+00:00", "Z") if sent else None, error,
            ))
        conn.executemany(
            """INSERT INTO notifications
               (rule_id,rule_name,message,status,event_count,created_at,sent_at,error)
               VALUES(?,?,?,?,?,?,?,?)""", rows,
        )
        conn.execute("INSERT INTO app_meta(key,value) VALUES('demo_deliveries_v1','1')")
        conn.commit()
    except Exception:
        conn.rollback()
        raise
