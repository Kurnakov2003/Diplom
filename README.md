# Анализатор логов

Веб-приложение для загрузки, парсинга и анализа системных логов с правилами умного оповещения и поддержкой уведомлений в Telegram.

## Структура проекта

- `artifacts/log-analyzer` — клиентское веб-приложение (React, Vite, TypeScript, Recharts)
- `artifacts/api-server` — API-сервер (Express, TypeScript)
- `python/log_analyzer` — модуль парсинга логов, работы с SQLite и алгоритма умного оповещения (Python 3)
- `lib/api-spec`, `lib/api-client-react`, `lib/api-zod` — OpenAPI-спецификация и сгенерированные клиенты/схемы
- `tests` — автоматические тесты отчётов и API
- `docs/vkr-technical-description.md` — техническое описание системы

## Локальный запуск

1. Установите зависимости:
   ```bash
   pnpm install
   ```
2. Настройте переменные окружения (`CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, `VITE_CLERK_PUBLISHABLE_KEY`, при необходимости `TELEGRAM_BOT_TOKEN` и `TELEGRAM_CHAT_ID`).
3. Запустите API-сервер и веб-интерфейс:
   ```bash
   PORT=8080 pnpm --filter @workspace/api-server run dev
   PORT=5173 BASE_PATH=/ pnpm --filter @workspace/log-analyzer run dev
   ```
