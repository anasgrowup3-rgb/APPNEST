import os
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HTML = (ROOT / "miniapp" / "index.html").read_text(encoding="utf-8")
JS = (ROOT / "miniapp" / "script.js").read_text(encoding="utf-8")
WORKER = (ROOT / "worker" / "src" / "index.js").read_text(encoding="utf-8")
CSS = (ROOT / "miniapp" / "style.css").read_text(encoding="utf-8")
DESIGN_CSS = (ROOT / "miniapp" / "design-system.css").read_text(encoding="utf-8")
ADMIN_CSS = (ROOT / "miniapp" / "admin.css").read_text(encoding="utf-8")

INTEGRATION = (ROOT / "worker" / "test" / "real-integration.mjs").read_text(encoding="utf-8")

class IntegrationHarnessAcceptanceTest(unittest.TestCase):
    def test_telegram_preflight_happens_before_any_fixture_mutation(self):
        preflight = INTEGRATION.index('const bot = await telegram("getMe")')
        health = INTEGRATION.index('const health = await call("/api/health")')
        first_user_write = INTEGRATION.index('const profile = await call("/api/me"')
        self.assertLess(preflight, health)
        self.assertLess(health, first_user_write)
        self.assertIn('assert.ok(["creator", "administrator"].includes(botStatus.status)', INTEGRATION)
        self.assertIn('assert.deepEqual(actual, account.expected', INTEGRATION)

    def test_real_subscription_gate_is_explicitly_enabled_before_membership_matrix(self):
        enable = INTEGRATION.index('"/api/admin/subscriptions-enabled"')
        first_membership_check = INTEGRATION.index('const allStatus = await call("/api/subscription/status"')
        self.assertLess(enable, first_membership_check)
        self.assertIn('body: { enabled: !skipSubscriptionTests }', INTEGRATION)
    def test_storage_only_mode_is_explicit_and_uses_a_separate_user(self):
        self.assertIn('APPNEST_TEST_SKIP_SUBSCRIPTION_TESTS === "true"', INTEGRATION)
        self.assertIn('"APPNEST_TEST_USER_ID"', INTEGRATION)
        self.assertIn('assert.notEqual(adminId, memberAll', INTEGRATION)
        self.assertIn('body: { enabled: !skipSubscriptionTests }', INTEGRATION)
        self.assertIn('if (!skipSubscriptionTests)', INTEGRATION)

class MiniAppStaticAcceptanceTest(unittest.TestCase):
    def test_frontend_api_paths_are_registered_by_worker(self):
        # This is a static contract check: it catches drift between literal
        # frontend request paths and the Worker router without touching live data.
        frontend_paths = re.findall(r"""(?:request|fetch)\(\s*["'\x60]([^"'\x60]+)""", JS)
        exact_routes = set(re.findall(r"""path\s*===?\s*["'\x60]([^"'\x60]+)""", WORKER))
        prefix_routes = set(re.findall(r"""path\.startsWith\(["'\x60]([^"'\x60]+)""", WORKER))

        def normalize(path):
            return re.sub(r"\$\{[^}]+\}", "{id}", path)

        missing = []
        for raw_path in frontend_paths:
            path = normalize(raw_path.split("?")[0])
            if not any(path == route or path.startswith(route if route.endswith("/") else route + "/")
                       for route in exact_routes | prefix_routes):
                missing.append(raw_path)
        self.assertFalse(sorted(set(missing)),
                         f"Frontend API paths missing from Worker router: {sorted(set(missing))}")

    def test_courses_and_creator_rewards_features_are_wired(self):
        ids = set(re.findall(r'id="([^"]+)"', HTML))
        expected = {"page-courses", "courseList", "coursesButton", "creatorRewardForm",
                    "creatorRewardAppSelect", "creatorRewardHistory", "developerAnalyticsSummary"}
        self.assertTrue(expected <= ids, f"Missing learning/rewards UI anchors: {sorted(expected - ids)}")
        for route in ("/courses", "/developer/creator-rewards", "/developer/analytics/summary",
                      "/admin/courses", "/admin/creator-rewards"):
            self.assertIn(route, WORKER)
        for locale in ("Обучение", "Courses"):
            self.assertIn(locale, JS)
        self.assertIn('data-extra-tab="courses"', JS)
        self.assertIn('data-extra-tab="creator-rewards"', JS)
        self.assertIn('event.target.closest("[data-extra-tab]")', JS)
        self.assertIn('price_stars', JS)
        self.assertIn('appnest_course_payments', WORKER)
        self.assertIn('invoice_url:invoiceData.result', WORKER)

    def test_mobile_viewport_and_telegram_webapp_sdk_are_present(self):
        self.assertRegex(HTML, r'<meta[^>]+name="viewport"[^>]+width=device-width')
        self.assertIn("https://telegram.org/js/telegram-web-app.js", HTML)
        self.assertIn("tg?.ready()", JS)
        self.assertIn("tg?.expand()", JS)
        self.assertIn('name="appnest-api-base"', HTML)
        self.assertIn("appnest-api-base", JS)

    def test_required_user_and_admin_sections_exist(self):
        ids = set(re.findall(r'id="([^"]+)"', HTML))
        expected = {
            "page-home", "page-catalog", "page-favorites", "page-profile",
            "page-history", "page-notifications", "page-details", "page-admin",
            "popularApps", "recentApps", "catalogApps", "appDetailsContent",
            "adminStats", "adminAppsList", "adminFeedbackList", "bottomNav",
            "adSlot", "languageSelect", "toastContainer"
        }
        self.assertTrue(expected <= ids, f"Missing UI anchors: {sorted(expected - ids)}")
        self.assertEqual(len(re.findall(r'id="([^"]+)"', HTML)), len(ids),
                         "HTML id attributes must be unique")

    def test_all_three_locales_are_defined_and_persisted(self):
        for locale in ('tj', 'en'):
            self.assertRegex(JS, rf'(?m)^\s*{locale}:\s*\{{')
        self.assertIn('["ru","tj","en"]', JS)
        self.assertIn('localStorage.setItem("appnest-language", language)', JS)
        self.assertIn('body:JSON.stringify({language})', JS)
        self.assertIn('translations[state.language]', JS)

    def test_database_category_icon_aliases_never_render_as_text(self):
        self.assertIn('"gamepad-2":', JS)
        self.assertIn('const path = paths[key] || paths.other', JS)
        self.assertIn("categoryIconMarkup(category.icon)", JS)

    def test_mobile_and_accessibility_css_exists(self):
        self.assertRegex(CSS, r'@media\s*\(max-width:\s*360px\)')
        self.assertRegex(CSS, r'@media\s*\(max-width:\s*480px\)')
        self.assertIn("prefers-reduced-motion: reduce", CSS)
        self.assertIn(":focus-visible", CSS)

    def test_multipart_progress_retry_and_user_feedback_are_wired(self):
        self.assertIn("function setUploadProgress", JS)
        self.assertIn("function sendUploadPart", JS)
        self.assertIn("for(let attempt=0;attempt<3&&!done;attempt++)", JS)
        self.assertIn("uploadFileMultipart", JS)
        self.assertIn("XMLHttpRequest", JS)
        self.assertIn("const uploadSessionCache = new WeakMap()", JS)
        self.assertIn("session.completedParts.has(part)", JS)
        self.assertIn("sessions.delete(cacheKey)", JS)
        self.assertIn("Keep the open R2 session", JS)

    def test_ui_uses_server_verified_subscription_and_download_ticket(self):
        self.assertIn("/download-ticket", JS)
        self.assertIn("subscription_required", JS)
        self.assertIn("Проверить снова", JS)


    def test_dynamic_categories_and_admin_audit_are_rendered(self):
        self.assertIn('async function loadCategories()', JS)
        self.assertIn('state.categories = Array.isArray(data.categories)', JS)
        self.assertIn('data-extra-tab="audit"', JS)
        self.assertIn('audit.events || []', JS)
        self.assertIn('data.downloads_by_day', JS)


    def test_analytics_distinguishes_empty_data_from_failed_api(self):
        self.assertIn('const analyticsMetric = value => failures.analytics ? "—" : (Number(value) || 0);', JS)
        self.assertIn('analyticsMetric(analyticsData.totals.visits_total)', JS)
        self.assertIn('analyticsMetric(analyticsData.totals.downloads)', JS)

    def test_admin_dashboard_isolated_loads_and_retries_each_section(self):
        self.assertIn("Promise.allSettled(sectionRequests.map", JS)
        self.assertIn("data-admin-retry", JS)
        self.assertIn("Раздел временно недоступен", JS)
        self.assertIn('data-extra-tab="telegram"', JS)
        self.assertIn("adminRetry", JS)

    def test_admin_styles_are_versioned_and_mobile_responsive(self):
        self.assertIn("./admin.css?v=appnest-admin-section-hub-v1", HTML)
        self.assertIn("script.js?v=appnest-v32-admin-workspace-hub", HTML)
        self.assertIn("developerTonConnectButton", HTML)
        self.assertIn("developerTonPayoutHistory", HTML)
        self.assertIn("TON_CONNECT_UI", JS)
        self.assertIn("/developer/ton-wallet/verify", JS)
        self.assertIn("style.css?v=appnest-soft3d-2", HTML)
        self.assertIn("design-system.css?v=appnest-soft3d-4", HTML)
        self.assertIn('name="theme-color" content="#171820"', HTML)
        self.assertIn("#page-admin", ADMIN_CSS)
        self.assertIn("@media(max-width:480px)", ADMIN_CSS)

    def test_admin_workspace_is_a_compact_section_hub_with_back_navigation(self):
        self.assertIn('const activeExtraTab = "";', JS)
        self.assertIn('extra.classList.toggle("has-open-panel", Boolean(selected));', JS)
        self.assertIn('back.dataset.extraBack = "1";', JS)
        self.assertIn('← Все разделы', JS)
        self.assertIn('root.classList.add("has-open-panel");', JS)
        self.assertIn('#adminExtras.has-open-panel .admin-extra-tabs{display:none}', ADMIN_CSS)
        self.assertIn('grid-template-columns:repeat(2,minmax(0,1fr))', ADMIN_CSS)
        self.assertIn('grid-template-columns:repeat(3,minmax(0,1fr))', ADMIN_CSS)
        self.assertIn('min-height:62px', ADMIN_CSS)

    def test_single_fixed_brand_theme_has_no_user_theme_switch(self):
        self.assertNotIn("themeToggle", HTML)
        self.assertNotIn("themeToggle", JS)
        self.assertNotIn("appnest-theme", JS)
        self.assertNotIn("dataset.theme", JS)
        self.assertIn("color-scheme:dark", DESIGN_CSS)
        self.assertIn('--canvas:#171820', DESIGN_CSS)
        self.assertIn('--brand:#6041a8', DESIGN_CSS)
        self.assertIn('--brand-2:#8b6bd6', DESIGN_CSS)
        self.assertIn('--brand-3:#a78bfa', DESIGN_CSS)
        self.assertIn('--brand-4:#c4b5fd', DESIGN_CSS)

    def test_telegram_navigation_uses_capture_phase_and_search_icon_is_accessible(self):
        self.assertIn('event => {\n    const origin = event.target instanceof Element', JS)
        self.assertIn('event.stopImmediatePropagation();', JS)
        self.assertIn('document.addEventListener("click"', JS)
        self.assertEqual(HTML.count('class="search-icon"'), 2)
        self.assertIn('.search-box .search-icon', DESIGN_CSS)

    def test_admin_tabs_are_handled_in_capture_phase_for_telegram_webviews(self):
        self.assertIn('origin?.closest("[data-admin-tab]")', JS)
        self.assertIn('origin?.closest("[data-extra-tab]")', JS)
        self.assertIn('root.querySelectorAll(".admin-panel")', JS)
        self.assertIn('root.querySelectorAll("[data-extra-panel]")', JS)
        self.assertIn(">Обратная связь</button>", HTML)

    def test_navigation_uses_collection_selector_helper(self):
        self.assertIn('$$(".page").forEach', JS)
        self.assertIn('$$("[data-pro-product]").forEach', JS)
        self.assertIn('$$("#page-admin [data-admin-tab]").forEach', JS)
        self.assertIn('$$("#page-admin .admin-panel").forEach', JS)

    def test_upload_completion_retry_keeps_http_status(self):
        self.assertIn('error.status = response.status', JS)
        self.assertIn('if(error.status===404||error.status===410)', JS)

    def test_promotion_engine_controls_are_wired_to_admin_api(self):
        self.assertIn('data-extra-tab="promotion"', JS)
        self.assertIn('id="promotionChannelForm"', JS)
        self.assertIn('id="promotionEnabled"', JS)
        self.assertIn('/admin/promotion/status', JS)
        self.assertIn('/admin/promotion/channel/verify', JS)
        self.assertIn('/admin/promotion/settings', JS)
        self.assertIn('/admin/promotion/queue', WORKER)
        self.assertIn('buildPromotionMessage', WORKER)
        self.assertIn('uses_ai:false', WORKER)

    def test_stars_checkout_and_premium_membership_are_wired(self):
        for anchor in ("proTrialButton", "proDayPrice", "proMonthPrice", "proStatus", "proPaymentHistory"):
            self.assertIn('id="' + anchor + '"', HTML)
        self.assertIn('data-pro-product="pro_day"', HTML)
        self.assertIn('data-pro-product="pro_30d"', HTML)
        for route in ("/payments/products", "/payments/trial", "/payments/create", "/payments/status", "/payments/cancel",
                      "/telegram/payments-precheckout", "/telegram/payments-webhook"):
            self.assertIn(route, WORKER)
        self.assertIn("openInvoice", JS)
        self.assertIn("successful_payment", WORKER)
        self.assertIn("pre_checkout_query", WORKER)
        self.assertNotIn("bot.infinity_polling(", (ROOT / "main.py").read_text(encoding="utf-8"))
        self.assertIn("currency:\"XTR\"", WORKER)
        self.assertIn("refundStarPayment", WORKER)

    def test_stage_three_analytics_autopilot_and_payment_admin_are_wired(self):
        for tab in ("analytics", "autopilot", "payments"):
            self.assertIn('data-extra-tab="' + tab + '"', JS)
        for route in ("/admin/analytics/overview", "/admin/autopilot/settings",
                      "/admin/autopilot/recommendations", "/admin/payments/overview"):
            self.assertIn(route, JS)
        self.assertIn("runAnalyticsAutopilot", WORKER)
        self.assertIn("appnest_analytics_daily", WORKER)
        self.assertIn("autopilotEnabled", JS)
        self.assertIn("Telegram Stars", JS)

    def test_admin_ads_panel_lists_existing_campaigns_and_has_empty_state(self):
        self.assertIn('data-extra-panel="ads"', JS)
        self.assertIn("const campaignRows =", JS)
        self.assertIn('<h3>Текущие кампании</h3><div class="admin-record-list">${campaignRows}</div>', JS)
        self.assertIn("Рекламных кампаний пока нет.", JS)
        for action in ("data-ad-toggle", "data-ad-edit", "data-ad-delete"):
            self.assertIn(action, JS)

    def test_frontend_api_target_matches_deployment_environment(self):
        ref = os.environ.get("GITHUB_REF", "refs/heads/main")
        if ref == "refs/heads/main":
            expected = "https://appnest-api.anas-grow-up-3.workers.dev/api"
            forbidden = "https://appnest-integration-api.anas-grow-up-3.workers.dev/api"
        else:
            expected = "https://appnest-integration-api.anas-grow-up-3.workers.dev/api"
            forbidden = "https://appnest-api.anas-grow-up-3.workers.dev/api"
        self.assertIn(f'name="appnest-api-base" content="{expected}"', HTML)
        self.assertIn(expected, JS)
        self.assertNotIn(forbidden, HTML + JS)

    def test_growth_system_admin_and_user_controls_are_wired(self):
        self.assertIn('data-extra-tab="growth"', JS)
        self.assertIn('id="growthCampaignForm"', JS)
        self.assertIn('id="growthPartnerForm"', JS)
        self.assertIn('/admin/growth/overview', JS)
        self.assertIn('/growth/referral', JS)
        self.assertIn('/growth/recommendations', JS)
        self.assertIn('/growth/campaigns', WORKER)
        self.assertIn('permission_confirmed', WORKER)

    def test_telegram_bot_urls_are_environment_configurable_without_production_fallback(self):
        self.assertIn('function telegramWebhookUrl(env)', WORKER)
        self.assertIn('function miniAppUrl(env)', WORKER)
        self.assertIn('function apiBaseUrl(env)', WORKER)
        self.assertIn('env.APP_ENV === "integration"', WORKER)
        self.assertIn('appnest-integration-api.', WORKER)
        self.assertIn('appnest-ekd.pages.dev', WORKER)
        self.assertIn('const url = miniAppUrl(env)', WORKER)
        self.assertIn('web_app: { url }', WORKER)
        self.assertIn('return url ? { inline_keyboard:', WORKER)
        self.assertIn('miniAppUrl(env)', WORKER)
        self.assertNotIn("appnest-web.anas-grow-up-3.workers.dev", WORKER)
        self.assertIn('integration runtime refuses production Telegram, Mini App and API URL fallbacks', (ROOT / "worker" / "test" / "worker.test.js").read_text(encoding="utf-8"))


    def test_admin_requests_are_bounded_and_statistics_never_start_blank(self):
        self.assertIn("const timeoutId = setTimeout", JS)
        self.assertIn("APPNEST_REQUEST_TIMEOUT", JS)
        self.assertIn("Загружаем реальные показатели из D1", JS)
        self.assertIn('id="adminAnalytics" aria-live="polite"', HTML)
        self.assertIn("Все доступные разделы загружены.", JS)


    def test_every_admin_tab_has_a_matching_panel_and_prices_are_editable(self):
        admin_tabs = set(re.findall(r'data-admin-tab="([^"]+)"', HTML))
        admin_panels = set(re.findall(r'id="adminPanel-([^"]+)"', HTML))
        self.assertEqual(admin_tabs, admin_panels)
        workspace_tabs = set(re.findall(r'data-extra-tab="([a-z-]+)"', JS))
        workspace_panels = set(re.findall(r'data-extra-panel=\\?"([a-z-]+)\\?"', JS))
        self.assertEqual(workspace_tabs, workspace_panels)
        self.assertIn('data-pro-product-form', JS)
        self.assertIn('/admin/payments/products/', JS)
        self.assertIn('name="price_stars"', JS)


    def test_developer_promotion_prices_are_loaded_from_admin_managed_products(self):
        self.assertIn('value="featured" disabled', HTML)
        self.assertIn('value="category_top" disabled', HTML)
        self.assertNotIn("$10 / 7 дней", HTML)
        self.assertNotIn("$5 / 7 дней", HTML)
        self.assertIn("promotions.prices?.[key]", JS)
        self.assertIn("option.disabled=!price?.active", JS)

if __name__ == "__main__":
    unittest.main()
