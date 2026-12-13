import re

from .common import ISO_DATE, TEXT_LEVEL, event, utc_now


def can_parse(_line, _file_name):
    return True


def parse_line(line, file_name, line_number):
    raw = line.strip()
    level_match = TEXT_LEVEL.search(raw)
    timestamp_match = ISO_DATE.search(raw)
    timestamp = timestamp_match.group(0) if timestamp_match else utc_now()
    level = level_match.group(1) if level_match else "unknown"
    source = file_name
    message = raw
    if level_match:
        tail = raw[level_match.end():].strip(" :-\t")
        source_match = re.match(r"^\[([^\]]+)\]\s*(.*)$", tail)
        if source_match:
            source, message = source_match.group(1), source_match.group(2) or raw
        else:
            source_match = re.match(r"^([A-Za-z0-9_.:/-]+):\s*(.*)$", tail)
            if source_match:
                source, message = source_match.group(1), source_match.group(2) or raw
            elif tail:
                message = tail
    return event(file_name, line_number, timestamp, level, source, message)
