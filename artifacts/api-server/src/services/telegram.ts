export class TelegramNotConfiguredError extends Error {
  constructor() {
    super("Telegram не настроен. Добавьте TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID в Secrets.");
    this.name = "TelegramNotConfiguredError";
  }
}

function getConfig(): { token: string; chatId: string } | null {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
  return token && chatId ? { token, chatId } : null;
}

export function isTelegramConfigured(): boolean {
  return getConfig() !== null;
}

export async function sendTelegramMessage(text: string): Promise<void> {
  const config = getConfig();
  if (!config) throw new TelegramNotConfiguredError();

  const response = await fetch(`https://api.telegram.org/bot${config.token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: config.chatId,
      text: text.slice(0, 4000),
      disable_web_page_preview: true,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  const result = await response.json().catch(() => null) as
    | { ok?: boolean; description?: string }
    | null;
  if (!response.ok || !result?.ok) {
    throw new Error(result?.description || `Telegram API вернул HTTP ${response.status}`);
  }
}
