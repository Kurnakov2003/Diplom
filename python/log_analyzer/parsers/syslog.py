import re

from .common import event


PRI = re.compile(r"^<(?P<pri>\d{1,3})>")
SYSLOG_LEVELS = {
    0: "critical", 1: "critical", 2: "critical", 3: "error",
    4: "warning", 5: "info", 6: "info", 7: "debug",
}


def can_parse(line, _file_name):
    return PRI.match(line.strip()) is not None


def parse_line(line, file_name, line_number):
    raw = line.strip()
    match = PRI.match(raw)
    severity = int(match.group("pri")) % 8
    remainder = raw[match.end():].strip()
    parts = remainder.split(None, 4)
    timestamp = parts[1] if len(parts) >= 2 and "T" in parts[1] else None
    source = parts[3] if len(parts) >= 4 else file_name
    message = parts[4] if len(parts) >= 5 else remainder
    return event(file_name, line_number, timestamp, SYSLOG_LEVELS[severity], source, message or raw)
