import re
from datetime import datetime, timezone


LEVEL_ALIASES = {
    "fatal": "critical", "crit": "critical", "emergency": "critical",
    "alert": "critical", "err": "error", "warn": "warning",
    "trace": "debug", "notice": "info",
}
TEXT_LEVEL = re.compile(
    r"\b(EMERGENCY|ALERT|FATAL|CRITICAL|ERROR|ERR|WARNING|WARN|NOTICE|INFO|DEBUG|TRACE)\b",
    re.IGNORECASE,
)
ISO_DATE = re.compile(
    r"\d{4}-\d{2}-\d{2}[T ][0-2]\d:[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?"
)


def utc_now():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def normalize_time(value):
    if not value:
        return utc_now()
    try:
        parsed = datetime.fromisoformat(str(value).strip().replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    except (ValueError, OverflowError):
        return utc_now()


def normalize_level(value):
    text = str(value or "unknown").strip().lower()
    text = LEVEL_ALIASES.get(text, text)
    return text if text in {"critical", "error", "warning", "info", "debug", "unknown"} else "unknown"


def event(file_name, line_number, timestamp, level, source, message):
    return {
        "timestamp": normalize_time(timestamp),
        "level": normalize_level(level),
        "source": str(source or file_name),
        "message": str(message or ""),
        "fileName": file_name,
        "lineNumber": line_number,
    }
