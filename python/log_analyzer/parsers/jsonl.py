import json

from .common import event


def can_parse(line, _file_name):
    return line.lstrip().startswith("{")


def _first(data, names):
    for name in names:
        value = data.get(name)
        if value is not None and value != "":
            return value
    return None


def parse_line(line, file_name, line_number):
    raw = line.strip()
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ValueError("Некорректный JSON: " + exc.msg) from exc
    if not isinstance(data, dict):
        raise ValueError("Ожидался JSON-объект")
    nested = data.get("log") if isinstance(data.get("log"), dict) else {}
    timestamp = _first(data, ["timestamp", "@timestamp", "time", "datetime", "date"])
    level = _first(data, ["level", "severity", "priority", "loglevel"])
    source = _first(data, ["source", "logger", "service", "app", "host"])
    message = _first(data, ["message", "msg", "text", "event"])
    if nested:
        timestamp = timestamp or _first(nested, ["timestamp", "@timestamp", "time"])
        level = level or _first(nested, ["level", "severity"])
        source = source or _first(nested, ["logger", "service", "name"])
        message = message or _first(nested, ["message", "msg"])
    return event(file_name, line_number, timestamp, level, source, message or raw)
