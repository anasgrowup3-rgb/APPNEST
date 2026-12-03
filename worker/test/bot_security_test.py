import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BOT = (ROOT / "main.py").read_text(encoding="utf-8")
LEGACY = (ROOT / "main_backup.py").read_text(encoding="utf-8")
WORKER = (ROOT / "worker" / "src" / "index.js").read_text(encoding="utf-8")


class BotSecurityAcceptanceTest(unittest.TestCase):
    def test_legacy_backup_is_disabled_to_prevent_direct_file_delivery(self):
        self.assertIn("Archived legacy bot entrypoint disabled; use main.py", LEGACY)
        self.assertLess(LEGACY.index("raise RuntimeError("), LEGACY.index("bot.send_document("))

    def test_active_bot_never_sends_apk_files_directly(self):
        self.assertNotIn("bot.send_document(", BOT)
        self.assertIn("def reject_chat_upload(message):", BOT)
        self.assertIn("def open_mini_app(message):", BOT)

    def test_d1_mini_app_is_the_only_application_catalog(self):
        self.assertNotIn("CREATE TABLE IF NOT EXISTS apps", BOT)
        self.assertNotIn("def get_app(", BOT)
        self.assertNotIn("def save_app(", BOT)
        self.assertIn('commands=["addapp", "editapp", "deleteapp", "apps", "stats"]', BOT)
        self.assertIn("open_mini_app(message)", BOT)

    def test_bot_keeps_language_preferences_and_supported_languages(self):
        self.assertIn("CREATE TABLE IF NOT EXISTS users", BOT)
        self.assertIn('"ru":', BOT)
        self.assertIn('"tj":', BOT)
        self.assertIn('"en":', BOT)
        self.assertIn("def save_language(user_id, language):", BOT)


    def test_sponsor_membership_forwarder_uses_bot_token_hmac_without_extra_secret(self):
        self.assertIn("hmac.new(", BOT)
        self.assertIn('TOKEN.encode("utf-8")', BOT)
        self.assertIn("X-Appnest-Signature", BOT)
        self.assertIn("X-Appnest-Timestamp", BOT)
        self.assertNotIn("SPONSOR_WEBHOOK_SECRET", BOT)
        self.assertIn('allowed_updates: ["message", "callback_query", "pre_checkout_query", "chat_member", "my_chat_member"]', WORKER)
        self.assertIn("if (update.chat_member)", WORKER)
        self.assertIn('if __name__ == "__main__":', BOT)
        self.assertIn("Cloudflare Worker webhook", BOT)
        self.assertNotIn("bot.infinity_polling(", BOT)

    def test_legacy_python_entrypoint_cannot_compete_with_worker_webhook(self):
        self.assertIn("Cloudflare Worker webhook", BOT)
        self.assertNotIn("bot.infinity_polling(", BOT)
        self.assertIn('if __name__ == "__main__":', BOT)
        self.assertIn('if (update.message?.successful_payment)', WORKER)
        self.assertIn('if (update.pre_checkout_query)', WORKER)

    def test_bot_uses_only_https_web_app_url(self):
        self.assertIn('parsed_webapp_url.scheme == "https"', BOT)
        self.assertIn("types.WebAppInfo(url=WEBAPP_URL)", BOT)

    def test_bot_normalizes_immutable_pages_deployment_url(self):
        self.assertIn('re.fullmatch(r"[a-f0-9]{8}\\.appnest-ekd\\.pages\\.dev", parsed_webapp_url.hostname, re.IGNORECASE)', BOT)
        self.assertIn('WEBAPP_URL = "https://feat-appnest-stable-api.appnest-ekd.pages.dev"', BOT)

    def test_bot_command_menu_points_to_the_mini_app(self):
        self.assertIn('types.BotCommand("open"', BOT)
        self.assertIn('types.BotCommand("catalog"', BOT)
        self.assertIn('types.BotCommand("language"', BOT)


if __name__ == "__main__":
    unittest.main()
