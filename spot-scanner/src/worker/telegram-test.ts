// One-off: npm run telegram:test  (needs TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID)
import { sendTelegram } from "../lib/alerts/telegram";
import { telegramText } from "../lib/alerts/messages";

const token = process.env.TELEGRAM_BOT_TOKEN, chatId = process.env.TELEGRAM_CHAT_ID;
if (!token || !chatId) { console.error("اضبط TELEGRAM_BOT_TOKEN و TELEGRAM_CHAT_ID أولاً"); process.exit(1); }
sendTelegram(telegramText({ title: "اختبار Spot Scanner", body: "إن وصلتك هذه الرسالة فالتنبيهات تعمل." }, process.env.APP_URL), { token, chatId })
  .then((ok) => { console.log(ok ? "✔ أُرسلت الرسالة" : "✘ فشل الإرسال: تحقق من التوكن ومعرّف المحادثة، وأرسل /start للبوت أولاً"); process.exit(ok ? 0 : 1); });
