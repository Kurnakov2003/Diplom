"""Read-only analytics and safe, dependency-free report exports."""

import csv
import math
from datetime import datetime, timedelta, timezone
from html import escape

LEVELS = ("critical", "error", "warning", "info", "debug", "unknown")
LEVEL_NAMES = ("Критические", "Ошибки", "Предупреждения", "Информация", "Отладка", "Неизвестно")


def event_where(request):
    clauses, params = [], []
    for field, operator in (("from", ">="), ("to", "<=")):
        if request.get(field):
            value = datetime.fromisoformat(request[field].replace("Z", "+00:00"))
            value = value.astimezone(timezone.utc).replace(microsecond=0)
            clauses.append("timestamp " + operator + " ?")
            params.append(value.isoformat().replace("+00:00", "Z"))
    if request.get("level"):
        clauses.append("level=?")
        params.append(request["level"])
    if request.get("source"):
        clauses.append("lower(source) LIKE ?")
        params.append("%" + request["source"].lower() + "%")
    if request.get("search"):
        clauses.append("(lower(message) LIKE ? OR lower(file_name) LIKE ?)")
        needle = "%" + request["search"].lower() + "%"
        params.extend((needle, needle))
    return (" WHERE " + " AND ".join(clauses) if clauses else ""), params


def analytics(conn, request):
    if not conn.in_transaction:
        conn.execute("BEGIN")
    where, params = event_where(request)
    counts = {
        row["level"]: row["n"]
        for row in conn.execute(
            "SELECT level,COUNT(*) n FROM events" + where + " GROUP BY level", params
        )
    }
    bounds = conn.execute(
        "SELECT MIN(timestamp) first,MAX(timestamp) last,COUNT(DISTINCT source) sources FROM events"
        + where, params,
    ).fetchone()
    stats = {
        "total": sum(counts.values()), **{level: counts.get(level, 0) for level in LEVELS},
        "latestAt": bounds["last"],
    }
    timeline = []
    granularity = "hour"
    bucket_days = 1
    if bounds["first"]:
        start = datetime.fromisoformat(bounds["first"].replace("Z", "+00:00"))
        end = datetime.fromisoformat(bounds["last"].replace("Z", "+00:00"))
        granularity = "hour" if end - start <= timedelta(days=3) else "day"
        pattern = "%Y-%m-%dT%H:00:00Z" if granularity == "hour" else "%Y-%m-%dT00:00:00Z"
        cursor = start.replace(minute=0, second=0, microsecond=0)
        last = end.replace(minute=0, second=0, microsecond=0)
        if granularity == "day":
            cursor, last = cursor.replace(hour=0), last.replace(hour=0)
            # Bound chart size even if a malformed/future log date spans centuries.
            bucket_days = max(1, math.ceil((last - cursor).days / 3660))
        if bucket_days == 1:
            grouped = {
                row["bucket"]: row["n"]
                for row in conn.execute(
                    "SELECT strftime(?,timestamp) bucket,COUNT(*) n FROM events"
                    + where + " GROUP BY bucket ORDER BY bucket", [pattern] + params,
                )
            }
        else:
            grouped = {
                row["bucket"]: row["n"]
                for row in conn.execute(
                    "SELECT CAST((julianday(timestamp)-julianday(?))/? AS INTEGER) bucket,"
                    "COUNT(*) n FROM events" + where + " GROUP BY bucket ORDER BY bucket",
                    [cursor.isoformat(), bucket_days] + params,
                )
            }
        step = timedelta(hours=1) if granularity == "hour" else timedelta(days=bucket_days)
        bucket_index = 0
        while cursor <= last:
            timestamp = cursor.strftime(pattern)
            key = timestamp if bucket_days == 1 else bucket_index
            timeline.append({"timestamp": timestamp, "count": grouped.get(key, 0)})
            bucket_index += 1
            if last - cursor < step:
                break
            cursor += step
    sources = [
        {"name": row["source"], "count": row["n"]}
        for row in conn.execute(
            "SELECT source,COUNT(*) n FROM events" + where
            + " GROUP BY source ORDER BY n DESC,source ASC LIMIT 10", params,
        )
    ]
    return {
        "stats": stats, "timeline": timeline, "sources": sources,
        "sourceTotal": bounds["sources"], "granularity": granularity,
        "bucketDays": bucket_days,
        "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }


def safe_csv_cell(value):
    text = str(value)
    # Prevent spreadsheet formula injection, including leading whitespace/control characters.
    if text.lstrip().startswith(("=", "+", "-", "@")) or text.startswith(("\t", "\r", "\n")):
        return "'" + text
    return text


def export_csv(conn, request, destination):
    where, params = event_where(request)
    # utf-8-sig enables correct Cyrillic display in common spreadsheet applications.
    with open(destination, "w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.writer(stream, delimiter=";")
        writer.writerow(("ID", "Время UTC", "Уровень", "Источник", "Сообщение", "Файл", "Строка"))
        for row in conn.execute(
            "SELECT id,timestamp,level,source,message,file_name,line_number FROM events"
            + where + " ORDER BY timestamp DESC,id DESC", params,
        ):
            writer.writerow([safe_csv_cell(value) for value in row])


def category_chart(rows, title):
    """Inline SVG plus exact values; single metric, ranked long labels."""
    if not rows:
        return "<p>Нет данных за выбранный период.</p>"
    maximum = max((count for _, count in rows), default=1) or 1
    svg_rows = []
    for index, (name, count) in enumerate(rows):
        y = index * 38 + 8
        svg_rows.append(
            f'<text x="0" y="{y + 17}" fill="#111">{escape(name[:26])}</text>'
            f'<rect x="250" y="{y}" width="{count / maximum * 390:.2f}" height="23" fill="#1F74AD"/>'
            f'<text x="{260 + count / maximum * 390:.2f}" y="{y + 17}" fill="#111">{count}</text>'
        )
    return (
        f'<svg viewBox="0 0 720 {len(rows) * 38 + 8}" role="img" aria-label="{escape(title, quote=True)}">'
        '<style>text{font:15px Arial,sans-serif}</style>' + "".join(svg_rows) + "</svg>"
    )


def time_chart(rows):
    if not rows:
        return "<p>Нет данных за выбранный период.</p>"
    maximum = max(row["count"] for row in rows) or 1
    stamps = [datetime.fromisoformat(row["timestamp"].replace("Z", "+00:00")).timestamp() for row in rows]
    span = stamps[-1] - stamps[0] or 1
    points = []
    for row, stamp in zip(rows, stamps):
        x = 45 + (stamp - stamps[0]) / span * 620 if len(rows) > 1 else 355
        y = 180 - row["count"] / maximum * 150
        points.append(f"{x:.2f},{y:.2f}")
    return (
        '<svg viewBox="0 0 720 235" role="img" aria-label="События во времени, UTC">'
        '<style>text{font:14px Arial,sans-serif}</style>'
        '<path d="M45 20 V180 H665" stroke="#111" fill="none"/>'
        f'<text x="5" y="185">0</text><text x="5" y="30">{maximum}</text>'
        f'<polygon points="45,180 {" ".join(points)} {665 if len(rows) > 1 else 355},180" fill="#1F74AD" fill-opacity=".2"/>'
        f'<polyline points="{" ".join(points)}" stroke="#1F74AD" stroke-width="3" fill="none"/>'
        + (f'<circle cx="355" cy="{180 - rows[0]["count"] / maximum * 150}" r="5" fill="#1F74AD"/>' if len(rows) == 1 else "")
        + f'<text x="45" y="210">{escape(rows[0]["timestamp"][:16].replace("T", " "))}</text>'
        f'<text x="665" y="230" text-anchor="end">{escape(rows[-1]["timestamp"][:16].replace("T", " "))} UTC</text></svg>'
    )


def value_table(headers, rows):
    return "<table><thead><tr>" + "".join(f"<th>{escape(str(h))}</th>" for h in headers) + (
        "</tr></thead><tbody>"
        + "".join("<tr>" + "".join(f"<td>{escape(str(v))}</td>" for v in row) + "</tr>" for row in rows)
        + "</tbody></table>"
    )


def export_html(conn, request, destination):
    data = analytics(conn, request)
    stats = data["stats"]
    filters = [
        ("С", request.get("from") or "начала набора"),
        ("По", request.get("to") or "конец набора"),
        ("Уровень", request.get("level") or "все"),
        ("Источник содержит", request.get("source") or "любой"),
        ("Текст или файл содержит", request.get("search") or "любой"),
    ]
    severity = list(zip(LEVEL_NAMES, [stats[level] for level in LEVELS]))
    source_rows = [(row["name"], row["count"]) for row in data["sources"]]
    period = " · ".join(f"{label}: {value}" for label, value in filters)
    body = (
        '<!doctype html><html lang="ru"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:">'
        '<title>Отчёт по анализу журналов</title><style>'
        'body{font:17px/1.6 Arial,sans-serif;color:#111;background:#fff;max-width:1050px;margin:32px auto;padding:0 24px}'
        'h1{font-size:34px}h2{margin-top:40px;border-bottom:2px solid #111}svg{width:100%;max-height:520px}'
        'table{border-collapse:collapse;width:100%;margin:20px 0}td,th{padding:8px;border:1px solid #777;text-align:left;overflow-wrap:anywhere}'
        '.meta{overflow-wrap:anywhere}.metrics{font-size:22px;font-weight:bold}details{margin:20px 0}footer{border-top:2px solid #111;margin-top:40px}'
        '@media print{body{margin:0;max-width:none}details{display:block}h2{break-after:avoid}svg{break-inside:avoid}}'
        '</style></head><body><h1>Отчёт по анализу журналов</h1>'
        f'<p class="meta">{escape(period)}</p>'
        f'<p>Сформирован: {escape(data["generatedAt"])}. Все временные метки — UTC.</p>'
        f'<p class="metrics">Событий: {stats["total"]} · Ошибок: {stats["error"] + stats["critical"]} · Источников: {data["sourceTotal"]}</p>'
        '<p>Источник: SQLite анализатора. Анализ охватывает все записи, соответствующие фильтрам, без пагинации. '
        'Набор может включать синтетические события из файлов demo.log и demo-expanded.log. '
        'Отчёт — снимок данных, а не подтверждение инцидентов или доставки Telegram.</p>'
        '<h2>Количество событий по уровням</h2>' + category_chart(severity, "Количество событий по уровням")
        + value_table(("Уровень", "Событий"), severity)
        + '<h2>Динамика событий</h2>'
        + f'<p>Группировка: {"по часам" if data["granularity"] == "hour" else "по интервалам, дней: " + str(data["bucketDays"])} UTC; '
        'нулевые интервалы между первым и последним событием включены. Ось количества начинается с нуля.</p>'
        + time_chart(data["timeline"])
        + '<details><summary>Точные значения временного ряда</summary>'
        + value_table(("Интервал UTC", "Событий"), [(row["timestamp"], row["count"]) for row in data["timeline"]])
        + '</details><h2>Основные источники</h2>'
        + f'<p>Показано {len(source_rows)} из {data["sourceTotal"]} источников; первые 10 по числу событий. Полные имена — в таблице.</p>'
        + category_chart(source_rows, "Источники по числу событий")
        + value_table(("Источник", "Событий"), source_rows)
        + '<footer>Самостоятельный отчёт: данные, стили и диаграммы встроены в файл. '
        'Для выгрузки каждой строки журнала используйте CSV с теми же фильтрами.</footer></body></html>'
    )
    with open(destination, "w", encoding="utf-8") as stream:
        stream.write(body)
