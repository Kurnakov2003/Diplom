"""Auto-discovered log parser plugins.

Add a module with ``can_parse(line, file_name)`` and
``parse_line(line, file_name, line_number)`` to extend supported formats.
"""

import importlib
import pkgutil


_plugins = []
for _module in pkgutil.iter_modules(__path__):
    if _module.name.startswith("_"):
        continue
    _loaded = importlib.import_module("." + _module.name, __name__)
    if callable(getattr(_loaded, "can_parse", None)) and callable(
        getattr(_loaded, "parse_line", None)
    ):
        _plugins.append(_loaded)


def parse_line(line, file_name, line_number):
    if not line.strip():
        raise ValueError("Пустая строка")
    for plugin in _plugins:
        if plugin.can_parse(line, file_name):
            return plugin.parse_line(line, file_name, line_number)
    raise ValueError("Формат строки не поддерживается")
