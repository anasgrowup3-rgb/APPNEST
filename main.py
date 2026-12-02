import os
import re
import sqlite3
import json
import hashlib
import hmac
import urllib.request
import urllib.error
import time
from contextlib import contextmanager
from urllib.parse import urlsplit

import telebot
from dotenv import load_dotenv
from telebot import types


BASE_DIR = os.path.dirname(os.path.abspath(__file__))
load_dotenv(os.path.join(BASE_DIR, ".env"))

# The live APPNEST bot is hosted by the Cloudflare Worker webhook.
# Running this legacy Python entrypoint would start a competing getUpdates poller.
if __name__ == "__main__":
    raise SystemExit(
        "APPNEST Telegram bot runs on the Cloudflare Worker webhook. "
        "Do not start the legacy Python long-polling process."
    )

TOKEN = os.getenv("BOT_TOKEN", "").strip()
WEBAPP_URL = os.getenv("WEBAPP_URL", "").strip()
APPNEST_API_URL = os.getenv("APPNEST_API_URL", "https://appnest-api.anas-grow-up-3.workers.dev/api").rstrip("/")

if not TOKEN:
    raise ValueError("BOT_TOKEN не найден в .env")

parsed_webapp_url = urlsplit(WEBAPP_URL)
# A hash-specific Pages deployment URL is immutable. Keep old Termux .env files
# working by routing this bot to the moving preview alias for the active branch.
if (
    parsed_webapp_url.scheme == "https"
    and parsed_webapp_url.hostname
    and re.fullmatch(r"[a-f0-9]{8}\.appnest-ekd\.pages\.dev", parsed_webapp_url.hostname, re.IGNORECASE)
):
    WEBAPP_URL = "https://feat-appnest-stable-api.appnest-ekd.pages.dev"
    parsed_webapp_url = urlsplit(WEBAPP_URL)

WEBAPP_READY = (
    parsed_webapp_url.scheme == "https"
    and bool(parsed_webapp_url.hostname)
    and not parsed_webapp_url.username
    and not parsed_webapp_url.password
)

bot = telebot.TeleBot(TOKEN)

# Keep the existing file so saved language preferences survive. The old
# SQLite application catalog is retired; D1 is the single catalog source.
DB_PATH = os.path.join(BASE_DIR, "data", "apps.db")
os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)


@contextmanager
def db():
    conn = sqlite3.connect(DB_PATH, timeout=10)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db():
    with db() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS users (
                user_id INTEGER PRIMARY KEY,
                language TEXT NOT NULL DEFAULT 'ru'
                    CHECK(language IN ('ru', 'tj', 'en'))
            )
        """)


init_db()


TEXTS = {
    "ru": {
        "welcome": "Добро пожаловать в APPNEST!\n\nОткрывай каталог, изучай приложения и скачивай APK через защищённую систему.",
        "open": "📱 Открыть APPNEST",
        "help": "APPNEST — каталог Android-приложений.\n\n/open или /catalog — открыть каталог\n/language — сменить язык\n/id — узнать свой Telegram ID",
        "not_configured": "Каталог пока не подключён. Администратору нужно настроить WEBAPP_URL в .env.",
        "open_hint": "Нажми кнопку ниже, чтобы открыть каталог APPNEST.",
        "language": "Выбери язык:",
        "id": "Твой Telegram ID: {user_id}",
        "document": "Загрузка APK через чат отключена. Добавляй приложения и файлы через панель администратора APPNEST.",
    },
    "tj": {
        "welcome": "Ба APPNEST хуш омадед!\n\nКаталогро кушоед, барномаҳоро бинед ва APK-ро тавассути низоми муҳофизатшуда зеркашӣ кунед.",
        "open": "📱 Кушодани APPNEST",
        "help": "APPNEST — каталоги барномаҳои Android.\n\n/open ё /catalog — кушодани каталог\n/language — иваз кардани забон\n/id — гирифтани Telegram ID",
        "not_configured": "Каталог ҳоло пайваст нашудааст. Администратор бояд WEBAPP_URL-ро дар .env танзим кунад.",
        "open_hint": "Барои кушодани каталоги APPNEST тугмаи поёнро пахш кунед.",
        "language": "Забонро интихоб кунед:",
        "id": "Telegram ID-и шумо: {user_id}",
        "document": "Боркунии APK тавассути чат хомӯш аст. Барномаҳо ва файлҳоро аз панели администратори APPNEST илова кунед.",
    },
    "en": {
        "welcome": "Welcome to APPNEST!\n\nExplore the catalog, discover apps, and download APK files through the protected download system.",
        "open": "📱 Open APPNEST",
        "help": "APPNEST is an Android app catalog.\n\n/open or /catalog — open the catalog\n/language — change language\n/id — show your Telegram ID",
        "not_configured": "The catalog is not connected yet. An administrator must configure WEBAPP_URL in .env.",
        "open_hint": "Tap the button below to open the APPNEST catalog.",
        "language": "Choose your language:",
        "id": "Your Telegram ID: {user_id}",
        "document": "APK uploads through chat are disabled. Add apps and files through the APPNEST admin panel.",
    },
}


def get_language(user_id):
    with db() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO users (user_id, language) VALUES (?, 'ru')",
            (user_id,),
        )
        row = conn.execute(
            "SELECT language FROM users WHERE user_id = ?",
            (user_id,),
        ).fetchone()
    return row[0] if row else "ru"


def save_language(user_id, language):
    if language not in TEXTS:
        return
    with db() as conn:
        conn.execute("""
            INSERT INTO users (user_id, language)
            VALUES (?, ?)
            ON CONFLICT(user_id) DO UPDATE SET language = excluded.language
        """, (user_id, language))


def webapp_keyboard(language="ru"):
    if not WEBAPP_READY:
        return None
    keyboard = types.InlineKeyboardMarkup()
    keyboard.add(types.InlineKeyboardButton(
        TEXTS.get(language, TEXTS["ru"])["open"],
        web_app=types.WebAppInfo(url=WEBAPP_URL),
    ))
    return keyboard


def language_keyboard():
    keyboard = types.InlineKeyboardMarkup()
    keyboard.row(
        types.InlineKeyboardButton("🇷🇺 Русский", callback_data="lang_ru"),
        types.InlineKeyboardButton("🇹🇯 Тоҷикӣ", callback_data="lang_tj"),
        types.InlineKeyboardButton("🇬🇧 English", callback_data="lang_en"),
    )
    return keyboard


def send_welcome(chat_id, user_id):
    language = get_language(user_id)
    text = TEXTS[language]["welcome"]
    if not WEBAPP_READY:
        text += "\n\n" + TEXTS[language]["not_configured"]
    bot.send_message(chat_id, text, reply_markup=webapp_keyboard(language))


def open_mini_app(message):
    language = get_language(message.from_user.id)
    if not WEBAPP_READY:
        bot.reply_to(message, TEXTS[language]["not_configured"])
        return
    bot.send_message(
        message.chat.id,
        TEXTS[language]["open_hint"],
        reply_markup=webapp_keyboard(language),
    )



def forward_sponsor_membership(update):
    """Forward Telegram membership updates using an HMAC derived from the existing bot token."""
    member = update.new_chat_member
    user = member.user
    invite = getattr(update, "invite_link", None)
    payload = {
        "chat": {"id": update.chat.id},
        "new_chat_member": {
            "status": member.status,
            "is_member": getattr(member, "is_member", None),
            "user": {"id": user.id},
        },
    }
    if invite and getattr(invite, "invite_link", None):
        payload["invite_link"] = {"invite_link": invite.invite_link}
    event_fingerprint = json.dumps(
        [update.chat.id, user.id, member.status, str(getattr(update, "date", "")),
         getattr(invite, "invite_link", "") if invite else ""],
        separators=(",", ":"),
    )
    update_id = int.from_bytes(hashlib.sha256(event_fingerprint.encode()).digest()[:8], "big") & 0x1FFFFFFFFFFFFF
    body = json.dumps({"update_id": update_id, "chat_member": payload}, separators=(",", ":"))
    timestamp = str(int(time.time()))
    signature = hmac.new(
        TOKEN.encode("utf-8"),
        f"{timestamp}.{body}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    request = urllib.request.Request(
        APPNEST_API_URL + "/telegram/sponsors-webhook",
        data=body.encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "X-Appnest-Timestamp": timestamp,
            "X-Appnest-Signature": signature,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=8) as response:
            if response.status >= 300:
                print("APPNEST sponsor update rejected:", response.status)
    except (urllib.error.URLError, TimeoutError) as error:
        print("APPNEST sponsor update forwarding failed:", type(error).__name__)

@bot.chat_member_handler()
def sponsor_chat_member(update):
    forward_sponsor_membership(update)



def forward_signed_event(path, payload, attempts=3, timeout=7):
    body = json.dumps(payload, separators=(",", ":"))
    for attempt in range(attempts):
        timestamp = str(int(time.time()))
        signature = hmac.new(
            TOKEN.encode("utf-8"),
            f"{timestamp}.{body}".encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        request = urllib.request.Request(
            APPNEST_API_URL + path,
            data=body.encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "X-Appnest-Timestamp": timestamp,
                "X-Appnest-Signature": signature,
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return json.loads(response.read().decode("utf-8"))
        except (urllib.error.URLError, TimeoutError, ValueError) as error:
            if attempt + 1 >= attempts:
                print("APPNEST payment event forwarding failed:", type(error).__name__)
                return None
            time.sleep(0.4 * (attempt + 1))
    return None


@bot.pre_checkout_query_handler(func=lambda query: True)
def approve_stars_checkout(query):
    event = {
        "pre_checkout_query": {
            "id": query.id,
            "from": {"id": query.from_user.id},
            "invoice_payload": query.invoice_payload,
            "currency": query.currency,
            "total_amount": query.total_amount,
        }
    }
    result = forward_signed_event("/telegram/payments-precheckout", event, attempts=1, timeout=4)
    approved = bool(result and result.get("ok") is True)
    try:
        bot.answer_pre_checkout_query(
            query.id,
            ok=approved,
            error_message=None if approved else "Счёт APPNEST истёк или не совпадает. Создайте новый заказ.",
        )
    except Exception as error:
        print("APPNEST pre-checkout answer failed:", type(error).__name__)


@bot.message_handler(content_types=["successful_payment"])
def receive_stars_payment(message):
    payment = message.successful_payment
    fingerprint = json.dumps(
        [message.chat.id, message.from_user.id, payment.invoice_payload,
         payment.telegram_payment_charge_id],
        separators=(",", ":"),
    )
    update_id = int.from_bytes(hashlib.sha256(fingerprint.encode()).digest()[:8], "big") & 0x1FFFFFFFFFFFFF
    event = {
        "update_id": update_id,
        "message": {
            "from": {"id": message.from_user.id},
            "successful_payment": {
                "invoice_payload": payment.invoice_payload,
                "currency": payment.currency,
                "total_amount": payment.total_amount,
                "telegram_payment_charge_id": payment.telegram_payment_charge_id,
                "provider_payment_charge_id": getattr(payment, "provider_payment_charge_id", ""),
            },
        },
    }
    result = forward_signed_event("/telegram/payments-webhook", event)
    language = get_language(message.from_user.id)
    if result and result.get("success"):
        bot.send_message(
            message.chat.id,
            "Оплата подтверждена. APPNEST Pro активирован. Спасибо за поддержку проекта! ✨",
        )
    else:
        bot.send_message(
            message.chat.id,
            "Платёж получен Telegram, но подтверждение APPNEST ещё обрабатывается. Не оплачивайте повторно; если доступ не появится, используйте /paysupport.",
        )


@bot.message_handler(commands=["start"])
def start(message):
    send_welcome(message.chat.id, message.from_user.id)


@bot.message_handler(commands=["open", "catalog", "admin"])
def open_command(message):
    open_mini_app(message)


@bot.message_handler(commands=["language"])
def change_language(message):
    language = get_language(message.from_user.id)
    bot.send_message(
        message.chat.id,
        TEXTS[language]["language"],
        reply_markup=language_keyboard(),
    )


@bot.callback_query_handler(func=lambda call: call.data.startswith("lang_"))
def choose_language(call):
    language = call.data[5:]
    if language not in TEXTS:
        bot.answer_callback_query(call.id, "Unknown language")
        return
    save_language(call.from_user.id, language)
    bot.answer_callback_query(call.id)
    send_welcome(call.message.chat.id, call.from_user.id)


@bot.message_handler(commands=["paysupport"])
def payment_support(message):
    language = get_language(message.from_user.id)
    messages = {
        "ru": "Поддержка платежей APPNEST: откройте мини-приложение → Профиль → Обратная связь и укажите дату, сумму в Stars и проблему. Не отправляйте коды входа или пароли.",
        "tj": "Дастгирии пардохтҳои APPNEST: мини-барномаро кушоед → Профил → Алоқа ва сана, маблағи Stars ва мушкилро нависед. Рамз ё парол нафиристед.",
        "en": "APPNEST payment support: open the Mini App → Profile → Feedback and include the date, Stars amount and issue. Never share login codes or passwords.",
    }
    bot.send_message(message.chat.id, messages.get(language, messages["ru"]))


@bot.message_handler(commands=["help"])
def help_command(message):
    language = get_language(message.from_user.id)
    bot.send_message(
        message.chat.id,
        TEXTS[language]["help"],
        reply_markup=webapp_keyboard(language),
    )


@bot.message_handler(commands=["id"])
def get_id(message):
    language = get_language(message.from_user.id)
    bot.reply_to(
        message,
        TEXTS[language]["id"].format(user_id=message.from_user.id),
    )


@bot.message_handler(commands=["addapp", "editapp", "deleteapp", "apps", "stats"])
def legacy_admin_commands(message):
    # Legacy commands now open the single authenticated admin interface.
    open_mini_app(message)


@bot.message_handler(content_types=["document"])
def reject_chat_upload(message):
    language = get_language(message.from_user.id)
    bot.reply_to(message, TEXTS[language]["document"])


@bot.message_handler(content_types=["text"])
def text_fallback(message):
    if message.text and not message.text.startswith("/"):
        open_mini_app(message)


def register_commands():
    commands = [
        types.BotCommand("start", "Запустить APPNEST"),
        types.BotCommand("open", "Открыть каталог"),
        types.BotCommand("catalog", "Открыть каталог"),
        types.BotCommand("language", "Сменить язык"),
        types.BotCommand("help", "Помощь"),
        types.BotCommand("paysupport", "Поддержка платежей"),
        types.BotCommand("id", "Мой Telegram ID"),
    ]
    try:
        bot.set_my_commands(commands)
    except Exception as error:
        # A temporary Telegram API issue must not prevent polling from starting.
        print("Не удалось обновить меню команд Telegram:", type(error).__name__)


