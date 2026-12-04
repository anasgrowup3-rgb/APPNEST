import sqlite3
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "migrations"
EXPECTED_TABLES = {
    "users", "categories", "apps", "app_versions", "favorites", "downloads",
    "feedback", "notifications", "required_channels", "settings", "ad_campaigns",
    "admin_audit", "rate_limits", "upload_sessions", "upload_parts",
    "ad_frequency", "download_tokens", "appnest_categories", "appnest_apps",
    "appnest_app_versions", "appnest_favorites", "appnest_downloads",
    "appnest_feedback", "appnest_notifications", "appnest_required_channels",
    "appnest_settings", "appnest_ad_campaigns", "appnest_admin_audit",
    "appnest_rate_limits", "appnest_upload_sessions", "appnest_upload_parts",
    "appnest_ad_frequency", "appnest_download_tokens", "appnest_credentials",
    "appnest_auth_sessions", "appnest_admins", "appnest_admin_recovery_codes",
    "appnest_sponsor_campaigns", "appnest_sponsor_invites", "appnest_sponsor_members",
    "appnest_sponsor_events", "appnest_sponsor_webhook_updates",
    "appnest_app_promotions", "appnest_developer_plan_requests",
    "appnest_courses", "appnest_course_enrollments", "appnest_creator_reward_submissions",
    "appnest_promotion_settings", "appnest_promotion_queue",
    "appnest_referral_codes", "appnest_referral_attributions", "appnest_growth_campaigns",
    "appnest_growth_events", "appnest_growth_partners",
    "appnest_pro_products", "appnest_pro_payments", "appnest_pro_entitlements",
    "appnest_payment_webhook_updates", "appnest_analytics_daily",
    "appnest_promotion_products", "appnest_promotion_payments",
    "appnest_course_payments", "appnest_autopilot_settings", "appnest_autopilot_recommendations",
    "appnest_page_visits", "appnest_app_reviews", "appnest_manual_promotions",
    "appnest_app_price_history", "appnest_app_purchases", "appnest_monetization_settings",
    "appnest_user_preferences", "appnest_user_notifications",
    "appnest_course_lessons", "appnest_course_progress", "appnest_course_creator_ledger",
    "appnest_content_reports", "appnest_ad_reports", "appnest_user_legal_acceptances", "appnest_apk_security_reviews",
    "appnest_creator_payout_requests", "appnest_course_monetization_settings",
    "appnest_ton_payout_settings", "appnest_creator_ton_wallets", "appnest_ton_wallet_challenges",
    "appnest_creator_payout_items", "appnest_ton_payouts", "appnest_platform_fee_ledger",
    "appnest_creator_reward_reviews",
}

class MigrationSmokeTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.execute("PRAGMA foreign_keys = ON")

    def tearDown(self):
        self.db.close()

    def apply_all(self):
        for migration in sorted(ROOT.glob("*.sql")):
            with self.subTest(migration=migration.name):
                self.db.executescript(migration.read_text(encoding="utf-8"))

    def test_all_migrations_apply_and_preserve_existing_user_data(self):
        self.db.executescript((ROOT / "0001_appnest.sql").read_text(encoding="utf-8"))
        self.db.execute("INSERT INTO users(telegram_id, first_name) VALUES('123', 'Existing')")
        self.db.executescript((ROOT / "0002_uploads_ads.sql").read_text(encoding="utf-8"))
        self.db.executescript((ROOT / "0003_production_compat.sql").read_text(encoding="utf-8"))
        self.db.executescript((ROOT / "0004_standalone_accounts.sql").read_text(encoding="utf-8"))
        self.db.executescript((ROOT / "0005_admin_recovery_codes.sql").read_text(encoding="utf-8"))
        row = self.db.execute(
            "SELECT telegram_id, first_name, language FROM users WHERE telegram_id='123'"
        ).fetchone()
        self.assertEqual(row, ("123", "Existing", "ru"))
        self.db.execute("INSERT INTO appnest_credentials(user_id,email,password_salt,password_hash) VALUES(?,?,?,?)", ("123","existing@example.com","a"*32,"b"*64))
        self.assertEqual(self.db.execute("SELECT email FROM appnest_credentials WHERE user_id='123'").fetchone()[0], "existing@example.com")

    def test_complete_schema_indexes_and_foreign_keys(self):
        self.apply_all()
        tables = {row[0] for row in self.db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
        )}
        self.assertEqual(EXPECTED_TABLES, tables)
        download_columns = {row[1] for row in self.db.execute("PRAGMA table_info(appnest_downloads)")}
        ticket_columns = {row[1] for row in self.db.execute("PRAGMA table_info(appnest_download_tokens)")}
        self.assertIn("version_id", download_columns)
        self.assertIn("version_id", ticket_columns)
        indexes = {row[0] for row in self.db.execute(
            "SELECT name FROM sqlite_master WHERE type='index'"
        )}
        self.assertTrue({
            "idx_apps_status_created", "idx_apps_category", "idx_downloads_user",
            "idx_upload_sessions_expiry", "idx_ad_frequency_day",
            "idx_download_tokens_expiry", "idx_appnest_auth_sessions_user",
            "idx_appnest_auth_sessions_expiry", "idx_sponsor_campaign_active_dates",
            "idx_sponsor_invites_campaign", "idx_sponsor_members_campaign_status",
            "idx_sponsor_events_campaign", "idx_app_promotions_active",
            "idx_app_promotions_owner", "idx_developer_plans_user", "idx_developer_plans_admin",
            "idx_appnest_courses_public", "idx_course_enrollments_admin",
            "idx_creator_rewards_active", "idx_creator_rewards_owner",
            "idx_creator_rewards_one_pending_per_app", "idx_promotion_queue_due",
            "idx_promotion_queue_sent", "idx_promotion_queue_content",
            "idx_growth_referrals_referrer", "idx_growth_campaigns_live", "idx_growth_events_campaign",
            "idx_growth_partners_status", "idx_pro_payments_user", "idx_pro_payments_status",
            "idx_pro_entitlements_user", "idx_pro_one_trial_per_user", "idx_analytics_daily_day",
            "idx_autopilot_recommendations_status", "idx_appnest_promotion_payments_promotion",
            "idx_appnest_promotion_payments_user_status",
            "idx_course_payments_user_status", "idx_course_payments_enrollment",
            "idx_ton_wallet_challenge_expiry", "idx_creator_payout_items_request", "idx_creator_payout_items_source",
            "idx_ton_payout_queue", "idx_platform_fee_ledger_created", "idx_ad_reports_queue",
            "idx_page_visits_day", "idx_page_visits_page_day", "idx_app_reviews_public", "idx_app_reviews_moderation", "idx_manual_promotions_live", "idx_manual_promotions_app", "idx_app_price_history_app", "idx_app_purchases_user", "idx_app_purchases_app", "idx_app_purchases_pending", "idx_app_versions_status", "idx_user_notifications_inbox"
        } <= indexes)


    def test_ton_payouts_are_disabled_by_default_and_source_earnings_can_be_reserved_again(self):
        self.apply_all()
        self.db.execute("INSERT INTO users(telegram_id,first_name) VALUES('ton-creator','TON Creator')")
        settings = self.db.execute(
            "SELECT enabled,network,rate_nano_per_star,min_payout_stars,hold_days FROM appnest_ton_payout_settings WHERE id=1"
        ).fetchone()
        self.assertEqual(settings, (0, "testnet", "0", 100, 7))
        first = self.db.execute(
            "INSERT INTO appnest_creator_payout_requests(creator_id,amount_stars) VALUES('ton-creator',50)"
        ).lastrowid
        self.db.execute(
            "INSERT INTO appnest_creator_payout_items(payout_request_id,source_type,source_id,amount_stars) VALUES(?,?,?,?)",
            (first, "app", 42, 50)
        )
        self.db.execute("UPDATE appnest_creator_payout_requests SET status='rejected' WHERE id=?", (first,))
        second = self.db.execute(
            "INSERT INTO appnest_creator_payout_requests(creator_id,amount_stars) VALUES('ton-creator',50)"
        ).lastrowid
        self.db.execute(
            "INSERT INTO appnest_creator_payout_items(payout_request_id,source_type,source_id,amount_stars) VALUES(?,?,?,?)",
            (second, "app", 42, 50)
        )
        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM appnest_creator_payout_items WHERE source_type='app' AND source_id=42").fetchone()[0],
            2
        )
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])


    def test_ton_payout_migration_adds_fee_refund_state(self):
        self.apply_all()
        columns = {row[1] for row in self.db.execute("PRAGMA table_info(appnest_platform_fee_ledger)")}
        self.assertTrue({"status", "refunded_at"} <= columns)

    def test_platform_fee_ledger_tracks_stars_refunds(self):
        self.apply_all()
        self.db.execute("""INSERT INTO appnest_platform_fee_ledger(source_type,source_id,creator_id,gross_stars,platform_fee_stars)
                           VALUES('app',7,'creator',100,15)""")
        self.assertEqual(
            self.db.execute("SELECT status,refunded_at FROM appnest_platform_fee_ledger WHERE source_type='app' AND source_id=7").fetchone(),
            ("earned", None)
        )
        self.db.execute("UPDATE appnest_platform_fee_ledger SET status='refunded',refunded_at=datetime('now') WHERE source_type='app' AND source_id=7")
        self.assertEqual(
            self.db.execute("SELECT status,refunded_at IS NOT NULL FROM appnest_platform_fee_ledger WHERE source_type='app' AND source_id=7").fetchone(),
            ("refunded", 1)
        )

    def test_stage5_user_preferences_notifications_and_foreign_keys(self):
        self.apply_all()
        self.db.execute("INSERT INTO users(telegram_id,first_name) VALUES('stage5-user','Stage 5')")
        self.db.execute("INSERT INTO appnest_user_preferences(user_id,theme,telegram_blocked) VALUES('stage5-user','dark',1)")
        self.db.execute("""INSERT INTO appnest_user_notifications(user_id,kind,title,message,reference_type,reference_id,dedupe_key)
                           VALUES('stage5-user','purchase','Purchase confirmed','App is ready','app','7','purchase:app:7:stage5-user')""")
        preference = self.db.execute("SELECT theme,telegram_blocked FROM appnest_user_preferences WHERE user_id='stage5-user'").fetchone()
        self.assertEqual(preference, ('dark', 1))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("INSERT INTO appnest_user_preferences(user_id,theme) VALUES('stage5-user','purple')")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""INSERT INTO appnest_user_notifications(user_id,kind,title,message,reference_type,reference_id,dedupe_key)
                               VALUES('stage5-user','purchase','Duplicate','Duplicate','app','7','purchase:app:7:stage5-user')""")
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_catalog_reviews_and_manual_promotions_constraints(self):
        self.apply_all()
        self.db.execute("INSERT INTO users(telegram_id,first_name) VALUES('reviewer','Reviewer')")
        self.db.execute("""INSERT INTO appnest_apps(title,description,category,apk_key,apk_sha256,status,created_by)
                           VALUES('Catalog app','Description','tools','','','published','reviewer')""")
        app_id = self.db.execute("SELECT id FROM appnest_apps").fetchone()[0]
        self.db.execute("INSERT INTO appnest_app_reviews(app_id,user_id,rating,review_text) VALUES(?,?,5,'Great app')", (app_id, "reviewer"))
        review = self.db.execute("SELECT rating,status FROM appnest_app_reviews WHERE app_id=? AND user_id='reviewer'", (app_id,)).fetchone()
        self.assertEqual(review, (5, "pending"))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("INSERT INTO appnest_app_reviews(app_id,user_id,rating) VALUES(?,?,6)", (app_id, "reviewer"))
        self.db.execute("""INSERT INTO appnest_manual_promotions(app_id,placement,priority,starts_at,ends_at,created_by)
                           VALUES(?,'home_featured',100,'2026-12-01 00:00:00','2026-12-10 00:00:00','reviewer')""", (app_id,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""INSERT INTO appnest_manual_promotions(app_id,placement,priority,starts_at,ends_at,created_by)
                               VALUES(?,'top',100,'2026-12-10 00:00:00','2026-12-01 00:00:00','reviewer')""", (app_id,))
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_paid_app_pricing_purchase_and_price_history_constraints(self):
        self.apply_all()
        self.db.execute("INSERT INTO users(telegram_id,first_name) VALUES('seller','Seller'),('buyer','Buyer')")
        self.db.execute("""INSERT INTO appnest_apps(title,description,category,apk_key,apk_sha256,status,created_by,distribution_mode,price_stars)
                           VALUES('Paid app','Description','tools','apk/key','abc','published','seller','paid',75)""")
        app_id = self.db.execute("SELECT id FROM appnest_apps").fetchone()[0]
        self.db.execute("""INSERT INTO appnest_app_price_history(app_id,changed_by,old_mode,old_price_stars,new_mode,new_price_stars)
                           VALUES(?,'seller','free',0,'paid',75)""", (app_id,))
        self.db.execute("""INSERT INTO appnest_app_purchases(app_id,user_id,invoice_payload,amount_stars)
                           VALUES(?,'buyer','invoice-1',75)""", (app_id,))
        self.db.execute("""UPDATE appnest_app_purchases SET status='paid',telegram_charge_id='charge-1',paid_at=datetime('now')
                           WHERE invoice_payload='invoice-1' AND status='pending'""")
        purchase = self.db.execute("SELECT status,amount_stars,currency,telegram_charge_id FROM appnest_app_purchases WHERE invoice_payload='invoice-1'").fetchone()
        self.assertEqual(purchase, ('paid',75,'XTR','charge-1'))
        self.assertEqual(self.db.execute("SELECT payout_status FROM appnest_app_purchases WHERE invoice_payload='invoice-1'").fetchone()[0], 'pending')
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""INSERT INTO appnest_app_purchases(app_id,user_id,invoice_payload,amount_stars)
                               VALUES(?,'buyer-2','invoice-2',75)""", (app_id,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""INSERT INTO appnest_app_purchases(app_id,user_id,invoice_payload,amount_stars,telegram_charge_id,status)
                               VALUES(?,'buyer','invoice-3',75,'charge-1','paid')""", (app_id,))
        self.db.execute("""UPDATE appnest_apps SET distribution_mode='free',price_stars=0 WHERE id=?""", (app_id,))
        # A later price change does not mutate the immutable receipt amount.
        self.assertEqual(self.db.execute("SELECT amount_stars,status FROM appnest_app_purchases WHERE invoice_payload='invoice-1'").fetchone(), (75,'paid'))
        settings = self.db.execute("SELECT app_min_price_stars,app_commission_percent,fixed_fee_enabled,fixed_fee_stars,paid_apps_enabled,free_apps_enabled FROM appnest_monetization_settings WHERE id=1").fetchone()
        self.assertEqual(settings, (50,15,0,0,1,1))
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_worker_compatibility_tables_and_default_categories(self):
        self.apply_all()
        categories = {row[0] for row in self.db.execute("SELECT slug FROM appnest_categories")}
        self.assertTrue({"productivity", "games", "tools", "other"} <= categories)
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])


    def test_sponsor_campaign_attribution_and_member_lifecycle(self):
        self.apply_all()
        self.db.execute("INSERT INTO users(telegram_id, first_name) VALUES('42','Sponsor tester')")
        cur = self.db.execute("""
            INSERT INTO appnest_sponsor_campaigns(
              sponsor_name,title,channel_id,channel_title,target_url,starts_at,ends_at,active
            ) VALUES('Sponsor','Campaign','-100123','Channel','https://t.me/channel',
                     '2026-01-01 00:00:00','2027-01-01 00:00:00',1)
        """)
        campaign_id = cur.lastrowid
        self.db.execute("""
            INSERT INTO appnest_sponsor_invites(campaign_id,user_id,invite_url)
            VALUES(?,?,?)
        """, (campaign_id, "42", "https://t.me/+unique"))
        self.db.execute("""
            INSERT INTO appnest_sponsor_members(campaign_id,user_id,invite_url,status)
            VALUES(?,?,?,'joined')
        """, (campaign_id, "42", "https://t.me/+unique"))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                INSERT INTO appnest_sponsor_members(campaign_id,user_id,invite_url,status)
                VALUES(?,?,?,'joined')
            """, (campaign_id, "42", "https://t.me/+other"))
        self.db.execute("""
            UPDATE appnest_sponsor_members SET status='left',left_at=datetime('now')
            WHERE campaign_id=? AND user_id='42'
        """, (campaign_id,))
        self.assertEqual(self.db.execute(
            "SELECT status FROM appnest_sponsor_members WHERE campaign_id=?", (campaign_id,)
        ).fetchone()[0], "left")
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])


    def test_monetization_products_and_owner_isolation(self):
        self.apply_all()
        self.db.execute("INSERT INTO users(telegram_id,first_name) VALUES('101','Developer')")
        self.db.execute("INSERT INTO users(telegram_id,first_name) VALUES('202','Other')")
        app = self.db.execute("""
            INSERT INTO appnest_apps(title,description,category,version,apk_key,apk_sha256,status,created_by)
            VALUES('My app','Description','tools','1.0','apk/test.apk','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','published','101')
        """)
        app_id = app.lastrowid
        self.db.execute("""
            INSERT INTO appnest_app_promotions(app_id,owner_id,placement,duration_days,price_usd)
            VALUES(?,?,?,?,?)
        """, (app_id, "101", "featured", 7, 10))
        self.db.execute("""
            INSERT INTO appnest_developer_plan_requests(user_id,plan_key,price_usd)
            VALUES('101','pro_month',4.99)
        """)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                INSERT INTO appnest_app_promotions(app_id,owner_id,placement,duration_days,price_usd)
                VALUES(?,?,?,?,?)
            """, (app_id, "202", "featured", 7, 10))
        self.db.execute("""
            UPDATE appnest_app_promotions
            SET status='approved',payment_status='paid',starts_at=datetime('now'),
                ends_at=datetime('now','+7 days')
            WHERE app_id=?
        """, (app_id,))
        self.assertEqual(self.db.execute("""
            SELECT COUNT(*) FROM appnest_app_promotions
            WHERE app_id=? AND status='approved' AND payment_status='paid'
        """, (app_id,)).fetchone()[0], 1)
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_courses_and_creator_rewards_schema_constraints(self):
        self.apply_all()
        self.db.execute("INSERT INTO users(telegram_id,first_name) VALUES('301','Course user')")
        app = self.db.execute("""
            INSERT INTO appnest_apps(title,description,category,version,apk_key,apk_sha256,status,created_by)
            VALUES('Creator app','Description','tools','1.0','apk/creator.apk',?,'published','301')
        """, ("c" * 64,))
        app_id = app.lastrowid
        course = self.db.execute("""
            INSERT INTO appnest_courses(title,summary,description,language,price_usd,content_url,status,created_by)
            VALUES('Free course','Intro','Full content','ru',0,'https://example.org/free','published','admin')
        """)
        course_id = course.lastrowid
        self.db.execute("""
            INSERT INTO appnest_course_enrollments(course_id,user_id,status,payment_status)
            VALUES(?, '301', 'active', 'paid')
        """, (course_id,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                INSERT INTO appnest_course_enrollments(course_id,user_id,status,payment_status)
                VALUES(?, '301', 'active', 'paid')
            """, (course_id,))
        self.db.execute("""
            INSERT INTO appnest_creator_reward_submissions(app_id,owner_id,platform,video_url,claimed_views)
            VALUES(?,?,?,?,?)
        """, (app_id, "301", "youtube", "https://youtu.be/example", 25000))
        reward_id = self.db.execute("SELECT id FROM appnest_creator_reward_submissions").fetchone()[0]
        self.db.execute("""
            UPDATE appnest_creator_reward_submissions
            SET status='approved',verified_views=25000,reward_days=60,
                starts_at=datetime('now'),ends_at=datetime('now','+60 days')
            WHERE id=?
        """, (reward_id,))
        self.assertEqual(self.db.execute("""
            SELECT reward_days FROM appnest_creator_reward_submissions
            WHERE id=? AND status='approved'
        """, (reward_id,)).fetchone()[0], 60)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                INSERT INTO appnest_creator_reward_submissions(app_id,owner_id,platform,video_url,claimed_views)
                VALUES(?,?,?,?,?)
            """, (app_id, "301", "tiktok", "https://youtu.be/example", 500))
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_user_app_version_and_upload_relationships(self):
        self.apply_all()
        self.db.execute("INSERT INTO users(telegram_id, first_name) VALUES('42','Tester')")
        self.db.execute("""
            INSERT INTO apps(title,description,category,apk_key,apk_sha256)
            VALUES('Fixture','Fixture description','tools','apk/fixture.apk',?)
        """, ("a" * 64,))
        app_id = self.db.execute("SELECT id FROM apps").fetchone()[0]
        self.db.execute("""
            INSERT INTO app_versions(app_id,version,size_bytes,apk_key,sha256)
            VALUES(?,?,?,?,?)
        """, (app_id,"1.0",8,"apk/fixture.apk","a" * 64))
        self.db.execute("""
            INSERT INTO upload_sessions(id,owner_id,app_id,object_key,r2_upload_id,metadata_json,expected_size,expires_at)
            VALUES('upload-1','42',?,'apk/new.apk','r2-id','{}',8,9999999999)
        """, (app_id,))
        self.db.execute("""
            INSERT INTO upload_parts(upload_id,part_number,etag,size_bytes)
            VALUES('upload-1',1,'etag',8)
        """)
        self.assertEqual(self.db.execute(
            "SELECT SUM(size_bytes) FROM upload_parts WHERE upload_id='upload-1'"
        ).fetchone()[0], 8)

    def test_foreign_key_and_language_constraints_are_enforced(self):
        self.apply_all()
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("INSERT INTO favorites(user_id,app_id) VALUES('missing',999)")
        self.db.execute("INSERT INTO users(telegram_id) VALUES('42')")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE users SET language='xx' WHERE telegram_id='42'")

    def test_promotion_engine_is_disabled_by_default_and_queue_is_idempotent(self):
        self.apply_all()
        self.assertEqual(self.db.execute(
            "SELECT enabled FROM appnest_promotion_settings WHERE id=1"
        ).fetchone()[0], 0)
        self.db.execute("""
            INSERT INTO appnest_apps(title,description,category,version,apk_key,apk_sha256,status)
            VALUES('Test app','Description','tools','1.0','apk/test.apk','a','published')
        """)
        values = (1, "APPNEST promotion draft", "b" * 64)
        self.db.execute(
            "INSERT INTO appnest_promotion_queue(app_id,message,content_sha256) VALUES(?,?,?)",
            values,
        )
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                "INSERT INTO appnest_promotion_queue(app_id,message,content_sha256) VALUES(?,?,?)",
                values,
            )
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                "UPDATE appnest_promotion_queue SET status='auto_sent' WHERE app_id=1"
            )
        self.assertEqual(self.db.execute(
            "SELECT status FROM appnest_promotion_queue WHERE app_id=1"
        ).fetchone()[0], "queued")
        self.db.execute("""
            INSERT INTO appnest_apps(title,description,category,version,apk_key,apk_sha256,status)
            VALUES('Second app','Description','tools','1.0','apk/second.apk','c','published')
        """)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                "INSERT INTO appnest_promotion_queue(app_id,message,content_sha256) VALUES(?,?,?)",
                (2, "Same draft", "b" * 64),
            )

    def test_stars_products_trial_limits_and_autopilot_defaults(self):
        self.apply_all()
        products = self.db.execute("SELECT product_key,price_stars,duration_hours,active FROM appnest_pro_products ORDER BY duration_hours").fetchall()
        self.assertEqual(products, [("pro_day",15,24,1),("pro_30d",100,720,1)])
        self.assertEqual(self.db.execute("SELECT enabled,last_run_day FROM appnest_autopilot_settings WHERE id=1").fetchone(),(0,None))
        self.db.execute("INSERT INTO users(telegram_id,first_name) VALUES('123','Buyer')")
        self.db.execute("""INSERT INTO appnest_pro_entitlements(user_id,product_key,source,status,starts_at,ends_at)
                           VALUES('123','pro_trial_7d','trial','active',datetime('now'),datetime('now','+7 days'))""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""INSERT INTO appnest_pro_entitlements(user_id,product_key,source,status,starts_at,ends_at)
                               VALUES('123','pro_trial_7d','trial','active',datetime('now'),datetime('now','+7 days'))""")
        self.db.execute("""INSERT INTO appnest_pro_payments(user_id,product_key,invoice_payload,amount_stars,duration_hours,telegram_charge_id)
                           VALUES('123','pro_day','appnest:order-1',15,24,'charge-1')""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""INSERT INTO appnest_pro_payments(user_id,product_key,invoice_payload,amount_stars,duration_hours,telegram_charge_id)
                               VALUES('123','pro_day','appnest:order-2',15,24,'charge-1')""")
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(),[])

    def test_stage6_course_lessons_progress_creator_ledger_reports_and_consent(self):
        self.apply_all()
        self.db.execute("INSERT INTO users(telegram_id,first_name) VALUES('creator','Creator'),('learner','Learner')")
        course = self.db.execute("""
            INSERT INTO appnest_courses(title,summary,description,language,price_usd,price_stars,content_url,status,created_by,telegram_channel_id,channel_access_enabled)
            VALUES('Course','Summary','Description','ru',0,25,'https://example.org/course','published','creator','-100123',1)
        """)
        course_id = course.lastrowid
        enrollment = self.db.execute("""
            INSERT INTO appnest_course_enrollments(course_id,user_id,status,payment_status)
            VALUES(?, 'learner', 'active', 'paid')
        """, (course_id,))
        enrollment_id = enrollment.lastrowid
        lesson = self.db.execute("""
            INSERT INTO appnest_course_lessons(course_id,title,content_url,sort_order,is_preview)
            VALUES(?, 'Lesson 1', 'https://example.org/lesson-1', 1, 1)
        """, (course_id,))
        self.db.execute("INSERT INTO appnest_course_progress(enrollment_id,lesson_id) VALUES(?,?)", (enrollment_id, lesson.lastrowid))
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM appnest_course_progress WHERE enrollment_id=?", (enrollment_id,)).fetchone()[0], 1)
        self.db.execute("INSERT INTO appnest_course_payments(enrollment_id,course_id,user_id,invoice_payload,amount_stars,status) VALUES(?,?,?,'stage6-course-invoice',25,'paid')", (enrollment_id,course_id,'learner'))
        payment_id = self.db.execute("SELECT id FROM appnest_course_payments WHERE invoice_payload='stage6-course-invoice'").fetchone()[0]
        self.db.execute("INSERT INTO appnest_course_creator_ledger(payment_id,course_id,creator_id,gross_stars,platform_fee_stars,creator_net_stars) VALUES(?,?,?,?,?,?)", (payment_id,course_id,'creator',25,4,21))
        self.assertEqual(self.db.execute("SELECT creator_net_stars,payout_status FROM appnest_course_creator_ledger WHERE payment_id=?", (payment_id,)).fetchone(), (21,'pending'))
        self.db.execute("INSERT INTO appnest_content_reports(reporter_id,target_type,target_id,reason,details) VALUES('learner','course',?,'malware','Suspicious download')", (course_id,))
        self.db.execute("INSERT INTO appnest_user_legal_acceptances(user_id,terms_version) VALUES('learner','2026-12-04')")
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM appnest_content_reports WHERE status='open'").fetchone()[0], 1)
        self.assertEqual(self.db.execute("SELECT terms_version FROM appnest_user_legal_acceptances WHERE user_id='learner'").fetchone()[0], '2026-12-04')
        self.assertEqual(self.db.execute("SELECT commission_percent FROM appnest_course_monetization_settings WHERE id=1").fetchone()[0], 15)
        self.db.execute("INSERT INTO appnest_creator_payout_requests(creator_id,amount_stars) VALUES('creator',10)")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("INSERT INTO appnest_creator_payout_requests(creator_id,amount_stars) VALUES('creator',20)")
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])

if __name__ == "__main__":
    unittest.main()

    def test_growth_system_schema_and_referral_safety(self):
        self.apply_all()
        self.db.execute("INSERT INTO users(telegram_id,first_name) VALUES('referrer','Referrer')")
        self.db.execute("INSERT INTO users(telegram_id,first_name) VALUES('new-user','New user')")
        self.db.execute("INSERT INTO appnest_referral_codes(user_id,code) VALUES('referrer','A1B2C3D4E5F6')")
        self.db.execute("""INSERT INTO appnest_referral_attributions(referrer_id,referred_user_id,code)
                           VALUES('referrer','new-user','A1B2C3D4E5F6')""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""INSERT INTO appnest_referral_attributions(referrer_id,referred_user_id,code)
                               VALUES('referrer','new-user','A1B2C3D4E5F6')""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""INSERT INTO appnest_referral_attributions(referrer_id,referred_user_id,code)
                               VALUES('referrer','referrer','A1B2C3D4E5F6')""")
        campaign=self.db.execute("""INSERT INTO appnest_growth_campaigns
          (title,message,target_url,starts_at,ends_at,created_by)
          VALUES('Launch','Factual message','https://appnest-ekd.pages.dev/','2026-12-01','2026-12-10','admin')""")
        campaign_id=campaign.lastrowid
        self.db.execute("UPDATE appnest_growth_campaigns SET status='active' WHERE id=?",(campaign_id,))
        self.db.execute("""INSERT INTO appnest_growth_events(campaign_id,user_id,event_type)
                           VALUES(?,'new-user','impression')""",(campaign_id,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""INSERT INTO appnest_growth_events(campaign_id,user_id,event_type)
                               VALUES(?,'new-user','impression')""",(campaign_id,))
        partner=self.db.execute("INSERT INTO appnest_growth_partners(name) VALUES('Potential partner')")
        partner_id=partner.lastrowid
        self.assertEqual(self.db.execute("SELECT permission_confirmed FROM appnest_growth_partners WHERE id=?",(partner_id,)).fetchone()[0],0)
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(),[])
