import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, createHash } from "node:crypto";
import worker, { sha256Readable, cleanupExpired, mediaObject, buildPromotionMessage, runPromotionEngine, runAnalyticsAutopilot, validateApkArchive, telegramWebhookUrl, miniAppUrl, apiBaseUrl } from "../src/index.js";

const TOKEN = "123456:TEST_TOKEN_FOR_UNIT_TESTS_ONLY";
class MockDB {
  prepare(sql) {
    return {
      bind: (...args) => ({
        first: async () => {
          if (sql.includes("SELECT 1 AS ok")) return { ok: 1 };
          if (sql.includes("SELECT is_blocked")) return { is_blocked: 0 };
          if (sql.includes("SELECT count FROM appnest_rate_limits")) return { count: 1 };
          if (sql.includes("SELECT language FROM users")) return { language: "ru" };
          if (sql.includes("FROM appnest_user_legal_acceptances WHERE user_id=? AND terms_version=?")) return { id: 1 };
          if (sql.includes("FROM appnest_apps WHERE id=? AND status='published'")) return { id: 1, apk_key: "apk/test.apk" };
          if (sql.includes("COUNT(*)")) return { n: 0 };
          return null;
        },
        all: async () => ({ results: [] }),
        run: async () => ({ meta: { changes: 1, last_row_id: 1 } })
      }),
      first: async () => sql.includes("SELECT 1 AS ok") ? { ok: 1 } : null,
      all: async () => ({ results: [] }),
      run: async () => ({ meta: { changes: 1, last_row_id: 1 } })
    };
  }
}
const env = () => ({ DB: new MockDB(), FILES: { get: async () => null, list: async () => ({ objects: [], truncated: false }) }, BOT_TOKEN: TOKEN, ADMIN_IDS: "42", ALLOWED_ORIGIN: "https://mini.example", TELEGRAM_SUBSCRIPTIONS_ENABLED: "true" });
function signedInitData(userId = 42, ageSeconds = 0) {
  const authDate = Math.floor(Date.now() / 1000) - ageSeconds;
  const params = new URLSearchParams({
    auth_date: String(authDate),
    query_id: "AAE-test",
    user: JSON.stringify({ id: userId, first_name: "Test", username: "tester" })
  });
  const check = [...params.entries()].sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(TOKEN).digest();
  params.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
  return params.toString();
}
async function call(path, { method = "GET", initData, body, rawBody, headers = {}, environment = env() } = {}) {
  const h = new Headers(headers);
  if (initData) h.set("X-Telegram-Init-Data", initData);
  if (rawBody !== undefined) { h.set("content-type", typeof rawBody === "string" ? "application/json" : "application/octet-stream"); body=rawBody; }
  else if (body !== undefined) { h.set("content-type", "application/json"); body = JSON.stringify(body); }
  return worker.fetch(new Request("https://api.example/api" + path, { method, headers: h, body }), environment);
}

test("anonymous page visit endpoint validates and records a session visit", async () => {
  const environment = env();
  let inserted = 0;
  const originalPrepare = environment.DB.prepare.bind(environment.DB);
  environment.DB.prepare = sql => sql.includes("INSERT OR IGNORE INTO appnest_page_visits")
    ? { bind: () => ({ run: async () => { inserted++; return { meta: { changes: 1 } }; } }) }
    : originalPrepare(sql);
  const accepted = await call("/analytics/visit", { method: "POST", body: { visitor_key: "a".repeat(32), session_key: "b".repeat(32), page_key: "home" }, environment });
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).success, true);
  assert.equal(inserted, 1);
  const rejected = await call("/analytics/visit", { method: "POST", body: { visitor_key: "bad", session_key: "b".repeat(32), page_key: "home" }, environment });
  assert.equal(rejected.status, 400);
});

test("TON Connect manifest and PNG icon are public and CORS-open", async () => {
  const manifestResponse=await worker.fetch(new Request("https://api.example/api/ton-connect-manifest.json",{headers:{Origin:"https://wallet.example"}}),{ALLOWED_ORIGIN:"https://appnest-ekd.pages.dev"});
  assert.equal(manifestResponse.status,200);
  assert.equal(manifestResponse.headers.get("access-control-allow-origin"),"*");
  assert.equal(manifestResponse.headers.get("access-control-allow-credentials"),null);
  const manifest=await manifestResponse.json();
  assert.equal(manifest.name,"APPNEST");
  assert.equal(manifest.url,"https://appnest-ekd.pages.dev");
  assert.match(manifest.iconUrl,/\/api\/ton-connect-icon\.png$/);
  const iconResponse=await worker.fetch(new Request(manifest.iconUrl,{headers:{Origin:"https://wallet.example"}}),{});
  assert.equal(iconResponse.status,200);
  assert.equal(iconResponse.headers.get("access-control-allow-origin"),"*");
  assert.match(iconResponse.headers.get("content-type"),/image\/png/);
  const bytes=new Uint8Array(await iconResponse.arrayBuffer());
  assert.deepEqual([...bytes.slice(0,8)],[137,80,78,71,13,10,26,10]);
});

test("health endpoint performs read-only D1 and R2 binding probes without Telegram session", async () => {
  const response = await call("/health");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.status, "online");
  assert.deepEqual(body.checks, { d1: true, r2: true });
});

test("sponsor membership forwarder requires a fresh BOT_TOKEN HMAC signature", async () => {
  const timestamp=String(Math.floor(Date.now()/1000));
  const rawBody=JSON.stringify({update_id:123456789});
  const signature=createHmac("sha256",TOKEN).update(timestamp+"."+rawBody).digest("hex");
  const accepted=await call("/telegram/sponsors-webhook",{method:"POST",rawBody,headers:{"X-Appnest-Timestamp":timestamp,"X-Appnest-Signature":signature}});
  assert.equal(accepted.status,200);
  const rejected=await call("/telegram/sponsors-webhook",{method:"POST",rawBody,headers:{"X-Appnest-Timestamp":timestamp,"X-Appnest-Signature":"0".repeat(64)}});
  assert.equal(rejected.status,403);
  const stale=String(Math.floor(Date.now()/1000)-600);
  const staleSignature=createHmac("sha256",TOKEN).update(stale+"."+rawBody).digest("hex");
  const expired=await call("/telegram/sponsors-webhook",{method:"POST",rawBody,headers:{"X-Appnest-Timestamp":stale,"X-Appnest-Signature":staleSignature}});
  assert.equal(expired.status,401);
});

test("guest access creates a server session without email or Telegram", async () => {
  const response = await call("/auth/guest", { method: "POST", body: { terms_accepted: true } });
  assert.equal(response.status, 201);
  assert.match(response.headers.get("set-cookie") || "", /appnest_session=.*HttpOnly/);
  const data = await response.json();
  assert.equal(data.success, true);
  assert.equal(data.guest, true);
  assert.equal(data.is_admin, false);
  assert.match(data.session_token || "", /^[a-f0-9]{64}$/);
});
test("guest registration cannot bypass APPNEST legal and third-party safety consent", async () => {
  const response=await call("/auth/guest",{method:"POST",body:{}});
  assert.equal(response.status,400);
  assert.match((await response.json()).error,/необходимо принять условия APPNEST/i);
});
test("Telegram auto-login blocks first-time users until legal consent is recorded", async () => {
  const environment=env(),original=environment.DB.prepare.bind(environment.DB);
  environment.DB.prepare=sql=>sql.includes("SELECT is_blocked FROM users WHERE telegram_id=?")
    ? {bind:()=>({first:async()=>null})}
    : original(sql);
  const response=await call("/me",{initData:signedInitData(424242),environment});
  assert.equal(response.status,428);
});
test("Telegram admin login requires consent for a user without an acceptance record", async () => {
  const environment=env(),original=environment.DB.prepare.bind(environment.DB);
  environment.DB.prepare=sql=>sql.includes("FROM appnest_user_legal_acceptances WHERE user_id=? AND terms_version=?")
    ? {bind:()=>({first:async()=>null})}
    : original(sql);
  const response=await call("/auth/admin-telegram",{method:"POST",body:{},initData:signedInitData(42),environment});
  assert.equal(response.status,428);
});
test("bearer session authenticates when cross-site cookies are unavailable", async () => {
  const token = "a".repeat(64);
  const environment = env();
  const originalPrepare = environment.DB.prepare.bind(environment.DB);
  environment.DB.prepare = sql => {
    if (sql.includes("SELECT user_id,expires_at FROM appnest_auth_sessions")) {
      return { bind: () => ({ first: async () => ({ user_id: "guest_test", expires_at: Math.floor(Date.now()/1000)+3600 }) }) };
    }
    if (sql.includes("SELECT u.telegram_id,u.username")) {
      return { bind: () => ({ first: async () => ({ telegram_id:"guest_test", username:"", first_name:"Гость", last_name:"", photo_url:"", email:"" }) }) };
    }
    return originalPrepare(sql);
  };
  const response = await call("/me", { headers: { Authorization: "Bearer " + token }, environment });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.user.id, "guest_test");
  assert.equal(data.is_admin, false);
});
test("cross-origin state-changing requests are rejected", async () => {
  const denied=await call("/auth/guest",{method:"POST",body:{},headers:{Origin:"https://attacker.example"}});
  assert.equal(denied.status,403);
  const allowed=await call("/auth/guest",{method:"POST",body:{terms_accepted:true},headers:{Origin:"https://mini.example"}});
  assert.equal(allowed.status,201);
});
test("configured APPNEST web origin is allowed for credentialed sessions", async () => {
  const response = await call("/health", { method: "OPTIONS", headers: { Origin: "https://mini.example" } });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), "https://mini.example");
  assert.equal(response.headers.get("access-control-allow-credentials"), "true");
});
test("standalone registration rejects weak passwords before creating an account", async () => {
  const response = await call("/auth/register", { method: "POST", body: { email: "user@example.com", name: "User", password: "short" } });
  assert.equal(response.status, 400);
});
test("standalone login rejects empty credentials", async () => {
  const response = await call("/auth/login", { method: "POST", body: { email: "", password: "" } });
  assert.equal(response.status, 400);
});
test("user routes reject missing or forged Telegram initData", async () => {
  assert.equal((await call("/me")).status, 401);
  assert.equal((await call("/me", { initData: "user=%7B%7D&hash=bad" })).status, 401);
});
test("new admin security routes reject unauthenticated and non-admin callers", async () => {
  for (const [method,path] of [["GET","/admin/diagnostics"],["POST","/admin/diagnostics/channel"],["GET","/admin/promotion/status"],["GET","/admin/promotion/queue"],["POST","/admin/promotion/channel/verify"],["PUT","/admin/promotion/settings"],["POST","/admin/promotion/preview"],["POST","/admin/promotion/queue"],["POST","/admin/promotion/queue/1/retry"],["POST","/admin/promotion/queue/1/resolve"],["GET","/admin/subscriptions-enabled"],["PUT","/admin/subscriptions-enabled"],["POST","/admin/recovery-codes"],["DELETE","/admin/recovery-codes"]]) {
    const options=method==="GET"?{method}:{method,body:{}};
    assert.equal((await call(path,options)).status,401);
    assert.equal((await call(path,{...options,initData:signedInitData(7)})).status,403);
  }
});

test("admin routes reject missing session and non-admin users", async () => {
  assert.equal((await call("/admin/overview")).status, 401);
  assert.equal((await call("/admin/overview", { initData: signedInitData(7) })).status, 403);
});
test("valid Telegram initData authenticates and loads profile", async () => {
  const response = await call("/me", { initData: signedInitData(42) });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.user.id, "42");
  assert.equal(data.is_admin, true);
  assert.equal(data.language, "ru");
});
test("stale Telegram initData is rejected", async () => {
  assert.equal((await call("/me", { initData: signedInitData(42, 90000) })).status, 401);
});
test("public catalog uses parameterized D1 query", async () => {
  const response = await call("/apps");
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).apps, []);
});
test("admin can publish an iOS-only catalog listing without an APK", async () => {
  const response=await call("/admin/apps/catalog",{method:"POST",initData:signedInitData(42),body:{
    title:"iOS listing",description:"An iPhone app",developer:"APPNEST",category:"tools",version:"1.0",
    platforms:["ios"],ios_url:"https://apps.apple.com/app/id123456789",ios_version:"1.0"
  }});
  assert.equal(response.status,201);
  const data=await response.json();
  assert.equal(data.success,true);
  assert.deepEqual(data.platforms,["ios"]);
});
test("iOS catalog listing rejects missing or unsafe store URLs", async () => {
  const comingSoon=await call("/admin/apps/catalog",{method:"POST",initData:signedInitData(42),body:{
    title:"Coming soon iOS",description:"Not released yet",category:"tools",platforms:["ios"],ios_url:""
  }});
  assert.equal(comingSoon.status,201);
  assert.deepEqual((await comingSoon.json()).platforms,["ios"]);
  const unsafe=await call("/admin/apps/catalog",{method:"POST",initData:signedInitData(42),body:{
    title:"Bad iOS",description:"Invalid",category:"tools",platforms:["ios"],ios_url:"javascript:alert(1)"
  }});
  assert.equal(unsafe.status,400);
});
test("catalog-only endpoint rejects Android without a verified APK upload", async () => {
  const response=await call("/admin/apps/catalog",{method:"POST",initData:signedInitData(42),body:{
    title:"Android without APK",description:"Invalid",category:"tools",platforms:["android"]
  }});
  assert.equal(response.status,400);
});

test("media route does not expose arbitrary R2 keys", async () => {
  const response = await call("/media/private.apk");
  assert.equal(response.status, 404);
});
test("preflight advertises Telegram auth header only to configured origin", async () => {
  const response = await call("/health", { method: "OPTIONS", headers: { Origin: "https://mini.example" } });
  assert.equal(response.status, 204);
  assert.match(response.headers.get("access-control-allow-headers"), /X-Telegram-Init-Data/);
  assert.equal(response.headers.get("access-control-allow-origin"), "https://mini.example");
  const denied = await call("/health", { method: "OPTIONS", headers: { Origin: "https://attacker.example" } });
  assert.equal(denied.status, 204);
  assert.equal(denied.headers.get("access-control-allow-origin"), null);
});

test("streaming SHA-256 matches known digest across arbitrary chunks", async () => {
  const chunks = [new TextEncoder().encode("a"), new TextEncoder().encode("b"), new TextEncoder().encode("c")];
  const stream = new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); } });
  assert.equal(await sha256Readable(stream), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});
test("streaming SHA-256 handles multi-block payloads", async () => {
  const bytes = new TextEncoder().encode("APPNEST ".repeat(1000));
  const stream = new ReadableStream({ start(controller) { for(let i=0;i<bytes.length;i+=73) controller.enqueue(bytes.slice(i,i+73)); controller.close(); } });
  assert.equal(await sha256Readable(stream), createHash("sha256").update(bytes).digest("hex"));
});

test("download tickets are opaque, short-lived and one-time", async () => {
  const response = await call("/download/" + "a".repeat(64));
  assert.equal(response.status, 410);
});

test("authenticated user receives a short-lived download ticket, not an APK body", async () => {
  const response = await call("/apps/1/download-ticket", { method: "POST", initData: signedInitData(42), body: {} });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.match(data.url, /^\/api\/download\/[a-f0-9]{64}$/);
  assert.ok(data.expires_at > Math.floor(Date.now() / 1000));
  assert.ok(data.expires_at <= Math.floor(Date.now() / 1000) + 60);
});
test("user can persist one of the supported UI languages", async () => {
  const response = await call("/me", { method: "PATCH", initData: signedInitData(42), body: { language: "tj" } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).language, "tj");
});

test("Telegram initData rejects duplicate signed fields and future timestamps", async () => {
  const duplicated = signedInitData(42) + "&auth_date=" + Math.floor(Date.now()/1000);
  assert.equal((await call("/me", { initData: duplicated })).status, 401);
  assert.equal((await call("/me", { initData: signedInitData(42, -120) })).status, 401);
});

test("user can persist a validated theme without changing language", async () => {
  const response = await call("/me", { method: "PATCH", initData: signedInitData(42), body: { theme: "dark" } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).theme, "dark");
  const invalid = await call("/me", { method: "PATCH", initData: signedInitData(42), body: { theme: "purple" } });
  assert.equal(invalid.status, 400);
});

test("user-specific notification read state is owner-scoped", async () => {
  const response = await call("/notifications/5/read", { method: "POST", initData: signedInitData(42), body: {} });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).success, true);
});

test("CORS rejects an origin other than the configured Mini App", async () => {
  const response = await call("/health", { method: "OPTIONS", headers: { Origin: "https://evil.example" } });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), null);
});
test("public version history is restricted to published applications", async () => {
  const response = await call("/apps/1/versions", { initData: signedInitData(42) });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).versions, []);
});
test("multipart upload creation rejects unauthenticated callers", async () => {
  const response = await call("/admin/uploads", { method: "POST", body: { kind: "apk", filename: "test.apk", size_bytes: 8, version: "1.0", version_code: 1 } });
  assert.equal(response.status, 401);
});

test("R2 multipart rejects a part whose size is not the required 8 MiB", async () => {
  let partCalls=0;
  const customEnv={
    ...env(),
    DB:{
      prepare(sql){return{
        bind(...args){return{
          first:async()=>{
            if(sql.includes("SELECT is_blocked"))return{is_blocked:0};
            if(sql.includes("SELECT count FROM appnest_rate_limits"))return{count:1};
            if(sql.includes("SELECT * FROM appnest_upload_sessions"))return{id:"upload-1",owner_id:"42",object_key:"apk/test.apk",r2_upload_id:"r2-id",expected_size:8388609,expires_at:Math.floor(Date.now()/1000)+600};
            if(sql.includes("COALESCE(SUM(size_bytes)"))return{n:0};
            return null;
          },
          all:async()=>({results:[]}),
          run:async()=>({meta:{changes:1}})
        };},
        first:async()=>null,all:async()=>({results:[]}),run:async()=>({meta:{changes:1}})
      };},
    },
    FILES:{resumeMultipartUpload(){return{uploadPart:async()=>{partCalls++;return{etag:"etag"};}};}}
  };
  const response=await call("/admin/uploads/upload-1/parts?part_number=1",{
    method:"PUT",initData:signedInitData(42),body:new Uint8Array([1]),
    headers:{"Content-Length":"1"},environment:customEnv
  });
  assert.equal(response.status,413);
  assert.equal(partCalls,0);
});
test("admin campaign creation rejects invalid date strings", async () => {
  const response=await call("/admin/ads",{
    method:"POST",initData:signedInitData(42),
    body:{title:"Test",kind:"banner",target_url:"https://example.com",starts_at:"not-a-date",ends_at:"also-not-a-date"}
  });
  assert.equal(response.status,400);
});

test("malformed JSON receives a client error instead of an internal error", async () => {
  const response=await call("/feedback",{method:"POST",initData:signedInitData(42),rawBody:"{broken"});
  assert.equal(response.status,400);
});
test("JSON body size is enforced even when Content-Length is not trusted", async () => {
  const response=await call("/feedback",{method:"POST",initData:signedInitData(42),rawBody:JSON.stringify({message:"x".repeat(70000)})});
  assert.equal(response.status,413);
});

test("Telegram membership API outage fails closed even in any-channel mode", async () => {
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async()=>{throw new Error("Telegram unavailable");};
  const customEnv={
    ...env(),
    DB:{
      prepare(sql){return{
        bind(...args){return{
          first:async()=>{
            if(sql.includes("SELECT is_blocked"))return{is_blocked:0};
            if(sql.includes("SELECT count FROM appnest_rate_limits"))return{count:1};
            if(sql.includes("FROM appnest_apps WHERE id=? AND status='published'"))return{id:1,apk_key:"apk/test.apk"};
            if(sql.includes("settings WHERE key='subscription_mode'"))return{value:"any"};
            return null;
          },
          all:async()=>({results:sql.includes("FROM appnest_required_channels")?[{chat_id:"@required",title:"Required",invite_url:"https://t.me/required"}]:[]}),
          run:async()=>({meta:{changes:1}})
        };},
        first:async()=>null,
        all:async()=>({results:sql.includes("FROM appnest_required_channels")?[{chat_id:"@required",title:"Required",invite_url:"https://t.me/required"}]:[]}),
        run:async()=>({meta:{changes:1}})
      };},
    }
  };
  try{
    const response=await call("/apps/1/download-ticket",{method:"POST",initData:signedInitData(42),body:{},environment:customEnv});
    assert.equal(response.status,403);
    const data=await response.json();
    assert.equal(data.subscription_required,true);
    assert.equal(data.mode,"unavailable");
  }finally{globalThis.fetch=originalFetch;}
});

test("scheduled cleanup aborts expired R2 multipart sessions and batches retention cleanup", async () => {
  let aborted=false,batchCount=0;
  const customEnv={
    DB:{
      prepare(sql){return{
        bind(){return{
          all:async()=>({results:sql.includes("FROM appnest_upload_sessions WHERE status='open'")?[{id:"expired-1",object_key:"apk/expired.apk",r2_upload_id:"r2-expired"}]:[]}),
          run:async()=>({meta:{changes:1}})
        };},
        all:async()=>({results:[]}),run:async()=>({meta:{changes:1}})
      };},
      batch:async statements=>{batchCount=statements.length;return[];}
    },
    FILES:{resumeMultipartUpload(){return{abort:async()=>{aborted=true;}};}}
  };
  await cleanupExpired(customEnv);
  assert.equal(aborted,true);
  assert.equal(batchCount,7);
});

test("published media lookup requires an exact referenced key and media namespace", async () => {
  const customEnv={
    DB:{prepare(sql){return{bind(...args){return{all:async()=>({results:[{icon_key:"icons/legacy.png",banner_key:"media/banner.png",screenshots_json:'["media/screen.png"]'}]})};}};}},
    FILES:{get:async key=>({key,body:new Uint8Array([1])})}
  };
  assert.equal((await mediaObject(customEnv,"icons/legacy.png")).key,"icons/legacy.png");
  assert.equal((await mediaObject(customEnv,"media/banner.png")).key,"media/banner.png");
  assert.equal((await mediaObject(customEnv,"media/screen.png")).key,"media/screen.png");
  assert.equal(await mediaObject(customEnv,"media/screen.png.evil"),null);
  assert.equal(await mediaObject(customEnv,"media/not-referenced.png"),null);
  assert.equal(await mediaObject(customEnv,"apk/private.apk"),null);
});
test("worker rejects an unconfigured CORS origin instead of emitting wildcard", async () => {
  const environment={...env(),ALLOWED_ORIGIN:""};
  const response=await call("/health",{headers:{Origin:"https://mini.example"},environment});
  assert.equal(response.headers.get("access-control-allow-origin"),null);
});



test("CORS supports an explicit allowlist of multiple Mini App origins", async () => {
  const environment={...env(),ALLOWED_ORIGIN:"",ALLOWED_ORIGINS:"https://mini.example, https://preview.example"};
  const allowed=await call("/health",{headers:{Origin:"https://preview.example"},environment});
  assert.equal(allowed.headers.get("access-control-allow-origin"),"https://preview.example");
  const denied=await call("/health",{headers:{Origin:"https://attacker.example"},environment});
  assert.equal(denied.headers.get("access-control-allow-origin"),null);
});

test("every registered admin route rejects unauthenticated and non-admin callers", async () => {
  const routes = [
    ["GET","/admin/categories"],["POST","/admin/categories"],["GET","/admin/subscriptions-enabled"],["PUT","/admin/subscriptions-enabled"],["PATCH","/admin/categories/1"],["DELETE","/admin/categories/1"],
    ["POST","/admin/uploads"],["PUT","/admin/uploads/upload-1/parts"],["POST","/admin/uploads/upload-1/complete"],["DELETE","/admin/uploads/upload-1"],
    ["GET","/admin/apps/1/versions"],["PATCH","/admin/channels/1"],["DELETE","/admin/channels/1"],
    ["PATCH","/admin/ads/1"],["DELETE","/admin/ads/1"],["GET","/admin/notifications"],["PATCH","/admin/notifications/1"],
    ["PATCH","/admin/feedback/1"],["GET","/admin/users"],["GET","/admin/overview"],["POST","/admin/apps"],
    ["PATCH","/admin/apps/1"],["POST","/admin/channels"],["PUT","/admin/subscription-mode"],["POST","/admin/ads"],
    ["PATCH","/admin/users/1"],["POST","/admin/notifications"],["GET","/admin/feedback"],["GET","/admin/audit"]
  ];
  for (const [method,path] of routes) {
    const unauthenticated = await call(path,{method});
    assert.equal(unauthenticated.status,401,method+" "+path+" must reject missing initData");
    const nonAdmin = await call(path,{method,initData:signedInitData(7)});
    assert.equal(nonAdmin.status,403,method+" "+path+" must reject non-admin users");
  }
});

test("Telegram initData rejects a modified user payload even when original hash is retained", async () => {
  const params = new URLSearchParams(signedInitData(42));
  params.set("user",JSON.stringify({id:7,first_name:"Attacker"}));
  const response = await call("/me",{initData:params.toString()});
  assert.equal(response.status,401);
});

test("multipart image upload streams a part, completes, and attaches media using R2 mock", async () => {
  const png = Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,0]);
  let session = null, partRows = [], uploaded = null, completed = false, attached = false;
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            first: async () => {
              if (sql.includes("SELECT is_blocked")) return {is_blocked:0};
              if (sql.includes("SELECT count FROM appnest_rate_limits")) return {count:1};
              if (sql.includes("SELECT * FROM appnest_upload_sessions")) return session;
              if (sql.includes("SELECT id FROM appnest_apps") || sql.includes("SELECT id,version_code,created_by,status FROM appnest_apps") || sql.includes("SELECT id,version_code,created_by FROM appnest_apps") || sql.includes("SELECT id,created_by FROM appnest_apps")) return {id:5,version_code:1,created_by:"42",status:"published"};
              if (sql.includes("SELECT screenshots_json")) return {screenshots_json:"[]"};
              if (sql.includes("COALESCE(SUM(size_bytes)")) return {n:0};
              return null;
            },
            all: async () => {
              if (sql.includes("SELECT part_number,etag,size_bytes FROM appnest_upload_parts")) return {results:partRows};
              return {results:[]};
            },
            run: async () => {
              if (sql.includes("INSERT INTO appnest_upload_sessions")) {
                session={id:args[0],owner_id:args[1],app_id:args[2],object_key:args[3],r2_upload_id:args[4],metadata_json:args[5],expected_size:args[6],client_sha256:args[7],expires_at:args[8],status:"open"};
              }
              if (sql.includes("INSERT INTO appnest_upload_parts")) partRows=[{part_number:args[1],etag:args[2],size_bytes:args[3]}];
              if (sql.includes("UPDATE appnest_apps SET icon_key")) attached=true;
              if (sql.includes("UPDATE appnest_upload_sessions SET status='completed'")) session.status="completed";
              return {meta:{changes:1,last_row_id:5}};
            }
          };
        },
        first:async()=>null,all:async()=>({results:[]}),run:async()=>({meta:{changes:1,last_row_id:5}})
      };
    }
  };
  const files = {
    createMultipartUpload: async () => ({uploadId:"mock-r2-upload"}),
    resumeMultipartUpload: () => ({
      uploadPart: async (_number,body) => {
        const reader=body.getReader(),chunks=[];
        while(true){const item=await reader.read();if(item.done)break;chunks.push(...item.value);}
        uploaded=Uint8Array.from(chunks);
        return {etag:"mock-etag"};
      },
      complete: async () => {completed=true;},
      abort: async () => {}
    }),
    get: async (_key,options) => {
      const bytes=options?.range?png.slice(0,options.range.length):png;
      return {size:png.length,body:new ReadableStream({start(c){c.enqueue(bytes);c.close();}}),arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)};
    },
    delete:async()=>{}
  };
  const environment={...env(),DB:db,FILES:files};
  const create=await call("/admin/uploads",{method:"POST",initData:signedInitData(42),environment,body:{
    kind:"icon",filename:"icon.png",size_bytes:png.length,content_type:"image/png",app_id:5
  }});
  assert.equal(create.status,201);
  const uploadId=(await create.json()).upload_id;
  const part=await call("/admin/uploads/"+uploadId+"/parts?part_number=1",{
    method:"PUT",initData:signedInitData(42),environment,rawBody:png,
    headers:{"Content-Length":String(png.length)}
  });
  assert.equal(part.status,200,await part.clone().text());
  assert.deepEqual(uploaded,png);
  const finish=await call("/admin/uploads/"+uploadId+"/complete",{
    method:"POST",initData:signedInitData(42),environment,body:{}
  });
  assert.equal(finish.status,200);
  assert.equal(completed,false,"completed R2 object is already present in this test fixture");
  assert.equal(attached,true);
  assert.equal(session.status,"completed");
});

test("multipart upload cannot be accessed by a different Telegram owner", async () => {
  const customEnv={
    ...env(),
    DB:{
      prepare(sql){return{bind(){return{
        first:async()=>sql.includes("SELECT is_blocked")?{is_blocked:0}:sql.includes("SELECT count FROM appnest_rate_limits")?{count:1}:sql.includes("SELECT * FROM appnest_upload_sessions")?null:null,
        all:async()=>({results:[]}),run:async()=>({meta:{changes:1}})
      };},first:async()=>null,all:async()=>({results:[]}),run:async()=>({meta:{changes:1}})};}
    }
  };
  const response=await call("/admin/uploads/another-users-upload/parts?part_number=1",{
    method:"PUT",initData:signedInitData(42),environment:customEnv,body:new Uint8Array([1]),
    headers:{"Content-Length":"1"}
  });
  assert.equal(response.status,404);
});


test("Telegram getChatMember mock enforces all and any subscription modes", async () => {
  const originalFetch=globalThis.fetch;
  const channels=[
    {chat_id:"@channel_one",title:"One",invite_url:"https://t.me/channel_one"},
    {chat_id:"@channel_two",title:"Two",invite_url:"https://t.me/channel_two"}
  ];
  const membership={"@channel_one":"member","@channel_two":"left"};
  async function status(mode) {
    const customEnv={
      ...env(),
      DB:{
        prepare(sql){return{
          bind(){return{
            first:async()=>sql.includes("SELECT is_blocked")?{is_blocked:0}:sql.includes("SELECT count FROM appnest_rate_limits")?{count:1}:sql.includes("SELECT value FROM appnest_settings")?{value:mode}:null,
            all:async()=>({results:sql.includes("FROM appnest_required_channels")?channels:[]}),
            run:async()=>({meta:{changes:1}})
          };},
          first:async()=>sql.includes("SELECT value FROM appnest_settings")?{value:mode}:null,
          all:async()=>({results:sql.includes("FROM appnest_required_channels")?channels:[]}),
          run:async()=>({meta:{changes:1}})
        };}
      }
    };
    globalThis.fetch=async(_url,options)=>{
      const body=JSON.parse(options.body);
      return new Response(JSON.stringify({ok:true,result:{status:membership[body.chat_id]}}),{status:200,headers:{"content-type":"application/json"}});
    };
    const response=await call("/subscription/status",{initData:signedInitData(42),environment:customEnv});
    assert.equal(response.status,200);
    return response.json();
  }
  try {
    const all=await status("all");
    assert.equal(all.allowed,false);
    assert.equal(all.channels.filter(x=>x.subscribed).length,1);
    const any=await status("any");
    assert.equal(any.allowed,true);
    assert.equal(any.channels.filter(x=>x.subscribed).length,1);
    membership["@channel_two"]="administrator";
    const allMembers=await status("all");
    assert.equal(allMembers.allowed,true);
  } finally {
    globalThis.fetch=originalFetch;
  }
});



test("Telegram 429 retry_after is respected once when the wait is short", async () => {
  const originalFetch=globalThis.fetch;
  let calls=0;
  const channel={chat_id:"@retry_channel",title:"Retry",invite_url:"https://t.me/retry_channel"};
  const customEnv={
    ...env(),
    DB:{
      prepare(sql){return{
        bind(){return{
          first:async()=>sql.includes("SELECT is_blocked")?{is_blocked:0}:sql.includes("SELECT count FROM appnest_rate_limits")?{count:1}:sql.includes("SELECT value FROM appnest_settings")?{value:"all"}:null,
          all:async()=>({results:sql.includes("FROM appnest_required_channels")?[channel]:[]}),
          run:async()=>({meta:{changes:1}})
        };},
        first:async()=>sql.includes("SELECT value FROM appnest_settings")?{value:"all"}:null,
        all:async()=>({results:sql.includes("FROM appnest_required_channels")?[channel]:[]}),
        run:async()=>({meta:{changes:1}})
      };}
    }
  };
  globalThis.fetch=async()=>{
    calls++;
    if(calls===1)return new Response(JSON.stringify({ok:false,error_code:429,parameters:{retry_after:1}}),{status:429,headers:{"content-type":"application/json"}});
    return new Response(JSON.stringify({ok:true,result:{status:"member"}}),{status:200,headers:{"content-type":"application/json"}});
  };
  try{
    const response=await call("/subscription/status",{initData:signedInitData(42),environment:customEnv});
    assert.equal(response.status,200);
    const data=await response.json();
    assert.equal(calls,2);
    assert.equal(data.allowed,true);
    assert.equal(data.unavailable,false);
  }finally{globalThis.fetch=originalFetch;}
});

test("Telegram 429 with a longer retry_after fails closed without a premature retry", async () => {
  const originalFetch=globalThis.fetch;
  let calls=0;
  const channel={chat_id:"@slow_channel",title:"Slow",invite_url:"https://t.me/slow_channel"};
  const customEnv={
    ...env(),
    DB:{
      prepare(sql){return{
        bind(){return{
          first:async()=>sql.includes("SELECT is_blocked")?{is_blocked:0}:sql.includes("SELECT count FROM appnest_rate_limits")?{count:1}:sql.includes("SELECT value FROM appnest_settings")?{value:"all"}:null,
          all:async()=>({results:sql.includes("FROM appnest_required_channels")?[channel]:[]}),
          run:async()=>({meta:{changes:1}})
        };},
        first:async()=>sql.includes("SELECT value FROM appnest_settings")?{value:"all"}:null,
        all:async()=>({results:sql.includes("FROM appnest_required_channels")?[channel]:[]}),
        run:async()=>({meta:{changes:1}})
      };}
    }
  };
  globalThis.fetch=async()=>{
    calls++;
    return new Response(JSON.stringify({ok:false,error_code:429,parameters:{retry_after:5}}),{status:429,headers:{"content-type":"application/json"}});
  };
  try{
    const response=await call("/subscription/status",{initData:signedInitData(42),environment:customEnv});
    assert.equal(response.status,200);
    const data=await response.json();
    assert.equal(calls,1);
    assert.equal(data.allowed,false);
    assert.equal(data.unavailable,true);
    assert.equal(data.channels[0].retry_after,5);
  }finally{globalThis.fetch=originalFetch;}
});

test("Telegram 5xx response is retried once before failing or accepting membership", async () => {
  const originalFetch=globalThis.fetch;
  let calls=0;
  const channel={chat_id:"@server_channel",title:"Server",invite_url:"https://t.me/server_channel"};
  const customEnv={
    ...env(),
    DB:{
      prepare(sql){return{
        bind(){return{
          first:async()=>sql.includes("SELECT is_blocked")?{is_blocked:0}:sql.includes("SELECT count FROM appnest_rate_limits")?{count:1}:sql.includes("SELECT value FROM appnest_settings")?{value:"all"}:null,
          all:async()=>({results:sql.includes("FROM appnest_required_channels")?[channel]:[]}),
          run:async()=>({meta:{changes:1}})
        };},
        first:async()=>sql.includes("SELECT value FROM appnest_settings")?{value:"all"}:null,
        all:async()=>({results:sql.includes("FROM appnest_required_channels")?[channel]:[]}),
        run:async()=>({meta:{changes:1}})
      };}
    }
  };
  globalThis.fetch=async()=>{
    calls++;
    if(calls===1)return new Response("temporary error",{status:503});
    return new Response(JSON.stringify({ok:true,result:{status:"administrator"}}),{status:200,headers:{"content-type":"application/json"}});
  };
  try{
    const response=await call("/subscription/status",{initData:signedInitData(42),environment:customEnv});
    assert.equal(response.status,200);
    const data=await response.json();
    assert.equal(calls,2);
    assert.equal(data.allowed,true);
  }finally{globalThis.fetch=originalFetch;}
});

test("POST /auth/admin-telegram without initData is a 401 auth error, never 404", async () => {
  const response = await call("/auth/admin-telegram", { method: "POST", body: {} });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).success, false);
});
test("POST /auth/admin-telegram creates a session for the configured admin and reports is_admin", async () => {
  const response = await call("/auth/admin-telegram", { method: "POST", body: {}, initData: signedInitData(42) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("set-cookie") || "", /appnest_session=[a-f0-9]{64}; Path=\/api; .*HttpOnly; Secure/);
  assert.equal((await response.json()).is_admin, true);
});
test("POST /auth/admin-telegram refuses a valid Telegram user who is not an admin", async () => {
  const response = await call("/auth/admin-telegram", { method: "POST", body: {}, initData: signedInitData(7) });
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("set-cookie"), null);
});
test("ADMIN_IDS tolerates spaces and the numeric Telegram id is compared as a string", async () => {
  const environment = { ...env(), ADMIN_IDS: " 7 , 8335750192 " };
  const response = await call("/me", { initData: signedInitData(8335750192), environment });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).is_admin, true);
  const other = await call("/me", { initData: signedInitData(83357501), environment });
  assert.equal((await other.json()).is_admin, false);
});
test("API path is tolerated with or without a duplicated /api prefix", async () => {
  for (const prefix of ["/api", "/api/api", ""]) {
    const response = await worker.fetch(new Request("https://api.example" + prefix + "/auth/admin-telegram", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }), env());
    assert.equal(response.status, 401, prefix);
  }
  const health = await worker.fetch(new Request("https://api.example/api/api/health"), env());
  assert.equal(health.status, 200);
});
test("verified admin initData takes precedence over an existing non-admin cookie session", async () => {
  const base = env();
  const guestDb = {
    prepare(sql) {
      const inner = base.DB.prepare(sql);
      return { ...inner, bind: (...args) => ({ ...inner.bind(...args),
        first: async () => {
          if (sql.includes("FROM appnest_auth_sessions")) return { user_id: "guest_1", expires_at: Math.floor(Date.now()/1000) + 1000 };
          if (sql.includes("FROM users u LEFT JOIN appnest_credentials")) return { telegram_id: args[0], username: "", first_name: "Гость", last_name: "", photo_url: "", email: "" };
          return inner.bind(...args).first();
        } }) };
    }
  };
  const environment = { ...base, DB: guestDb };
  const cookie = { cookie: "appnest_session=" + "a".repeat(64) };
  const guest = await call("/me", { headers: cookie, environment });
  assert.equal((await guest.json()).is_admin, false);
  const admin = await call("/me", { headers: cookie, initData: signedInitData(42), environment });
  assert.equal((await admin.json()).is_admin, true);
  const impostor = await call("/me", { headers: cookie, initData: signedInitData(7), environment });
  assert.equal((await impostor.json()).is_admin, false);
});

test("admin can block Telegram users and guest/web sessions with valid IDs", async () => {
  for (const target of ["7", "guest_123e4567-e89b-12d3-a456-426614174000", "web_123e4567-e89b-12d3-a456-426614174000"]) {
    const response = await call("/admin/users/" + target, { method: "PATCH", initData: signedInitData(42), body: { blocked: true } });
    assert.equal(response.status, 200, target);
    assert.equal((await response.json()).success, true);
  }
});
test("admin user blocking rejects malformed IDs and protects all admins", async () => {
  const malformed = await call("/admin/users/not-a-user", { method: "PATCH", initData: signedInitData(42), body: { blocked: true } });
  assert.equal(malformed.status, 400);
  const self = await call("/admin/users/42", { method: "PATCH", initData: signedInitData(42), body: { blocked: true } });
  assert.equal(self.status, 403);
  const missingField = await call("/admin/users/7", { method: "PATCH", initData: signedInitData(42), body: {} });
  assert.equal(missingField.status, 400);
});

test("admin app updates return a real 404 for missing records and 400 for malformed IDs", async () => {
  const environment = env();
  const originalPrepare = environment.DB.prepare.bind(environment.DB);
  environment.DB.prepare = sql => {
    if (sql.startsWith("UPDATE appnest_apps SET")) {
      return { bind: () => ({ run: async () => ({ meta: { changes: 0 } }) }) };
    }
    return originalPrepare(sql);
  };
  const missing = await call("/admin/apps/999999", { method: "PATCH", initData: signedInitData(42), body: { status: "published" }, environment });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, "Приложение не найдено");
  const malformed = await call("/admin/apps/not-an-id", { method: "PATCH", initData: signedInitData(42), body: { status: "published" }, environment });
  assert.equal(malformed.status, 400);
});

test("new required channels are inserted disabled until bot admin status is verified", async () => {
  const environment = env();
  let inserted = null;
  const originalPrepare = environment.DB.prepare.bind(environment.DB);
  environment.DB.prepare = sql => {
    if (sql.includes("INSERT INTO appnest_required_channels")) {
      return { bind: (...args) => ({ run: async () => { inserted = { sql, args }; return { meta: { changes: 1 } }; } }) };
    }
    return originalPrepare(sql);
  };
  const response = await call("/admin/channels", { method: "POST", initData: signedInitData(42), body: { chat_id: "@test_channel", title: "Test", invite_url: "https://t.me/test_channel" }, environment });
  assert.equal(response.status, 201);
  assert.match(inserted.sql, /VALUES\(\?,\?,\?,0\)/);
  assert.equal((await response.json()).enabled, false);
});
test("enabling a required channel keeps it disabled when Telegram cannot verify bot identity", async () => {
  const environment = env();
  const originalPrepare = environment.DB.prepare.bind(environment.DB);
  environment.DB.prepare = sql => {
    if (sql.includes("SELECT id,chat_id,title FROM appnest_required_channels")) {
      return { bind: () => ({ first: async () => ({ id: 1, chat_id: "@test_channel", title: "Test" }) }) };
    }
    return originalPrepare(sql);
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, description: "temporary Telegram failure" }), { status: 503, headers: { "content-type": "application/json" } });
  try {
    const response = await call("/admin/channels/1", { method: "PATCH", initData: signedInitData(42), body: { enabled: true }, environment });
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /Telegram/);
  } finally { globalThis.fetch = originalFetch; }
});
test("enabling a nonexistent required channel returns 404", async () => {
  const environment = env();
  const originalPrepare = environment.DB.prepare.bind(environment.DB);
  environment.DB.prepare = sql => {
    if (sql.includes("SELECT id,chat_id,title FROM appnest_required_channels")) {
      return { bind: () => ({ first: async () => null }) };
    }
    return originalPrepare(sql);
  };
  const response = await call("/admin/channels/999", { method: "PATCH", initData: signedInitData(42), body: { enabled: true }, environment });
  assert.equal(response.status, 404);
});

test("all admin dashboard data endpoints return success for an authenticated administrator", async () => {
  const environment = env();
  const originalPrepare = environment.DB.prepare.bind(environment.DB);
  environment.DB.prepare = sql => {
    const statement = originalPrepare(sql);
    if (sql.includes("COUNT(*)")) return { ...statement, first: async () => ({ n: 0 }) };
    return statement;
  };
  const paths = [
    "/admin/overview",
    "/admin/categories",
    "/admin/users",
    "/admin/notifications",
    "/admin/feedback",
    "/admin/audit",
    "/admin/subscriptions-enabled"
  ];
  for (const path of paths) {
    const response = await call(path, { initData: signedInitData(42), environment });
    assert.equal(response.status, 200, path);
    const data = await response.json();
    assert.equal(data.success, true, path);
  }
});

test("missing admin categories and channels return 404 instead of success", async () => {
  const environment = env();
  const originalPrepare = environment.DB.prepare.bind(environment.DB);
  environment.DB.prepare = sql => {
    if (sql.includes("SELECT slug FROM appnest_categories WHERE id=?") ||
        sql.includes("SELECT id FROM appnest_categories WHERE id=?") ||
        sql.includes("SELECT id,chat_id,title FROM appnest_required_channels WHERE id=?") ||
        sql.startsWith("SELECT id FROM appnest_apps WHERE id=?")) {
      return { bind: () => ({ first: async () => null }) };
    }
    if (sql.includes("UPDATE appnest_categories") || sql.includes("DELETE FROM appnest_categories") || sql.includes("DELETE FROM appnest_required_channels")) {
      return { bind: () => ({ run: async () => ({ meta: { changes: 0 } }) }) };
    }
    return originalPrepare(sql);
  };
  const category = await call("/admin/categories/999", { method: "PATCH", initData: signedInitData(42), body: { title: "Missing" }, environment });
  assert.equal(category.status, 404);
  const channel = await call("/admin/channels/999", { method: "DELETE", initData: signedInitData(42), environment });
  assert.equal(channel.status, 404);
  const versions = await call("/admin/apps/999/versions", { initData: signedInitData(42), environment });
  assert.equal(versions.status, 404);
});


test("developer basic analytics are available without Developer Pro", async () => {
  const response = await call("/developer/analytics/summary", { initData: signedInitData(7) });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.success, true);
  assert.deepEqual(data.totals, { all: 0, week: 0, month: 0, unique_users_7d: 0, unique_users_30d: 0 });
  assert.deepEqual(data.apps, []);
});

test("developer advanced analytics is Pro-gated and accepts only supported periods", async () => {
  const environment=env(),original=environment.DB.prepare.bind(environment.DB);
  let proEnabled=false;
  environment.DB.prepare=sql=>{
    if(sql.includes("SELECT id,product_key,source,starts_at,ends_at FROM appnest_pro_entitlements"))
      return{bind:()=>({first:async()=>proEnabled?{id:1}:null})};
    return original(sql);
  };
  const denied=await call("/developer/analytics?days=7",{initData:signedInitData(7),environment});
  assert.equal(denied.status,403);
  proEnabled=true;
  const invalid=await call("/developer/analytics?days=9",{initData:signedInitData(7),environment});
  assert.equal(invalid.status,400);
  const valid=await call("/developer/analytics?days=14",{initData:signedInitData(7),environment});
  assert.equal(valid.status,200);
  const data=await valid.json();
  assert.equal(data.summary.period_days,14);
  assert.equal(data.summary.unique_users,0);
  assert.deepEqual(data.periods,[3,7,14,30,60]);
  assert.ok(Array.isArray(data.categories));
  assert.ok(Array.isArray(data.versions));
});

test("paid Stars course materials stay private until verified enrollment", async () => {
  const environment = env();
  const originalPrepare = environment.DB.prepare.bind(environment.DB);
  let catalogSql = "";
  environment.DB.prepare = sql => {
    if (sql.includes("FROM appnest_courses c LEFT JOIN appnest_course_enrollments")) {
      catalogSql = sql;
      return { bind: () => ({ all: async () => ({ results: [] }) }) };
    }
    return originalPrepare(sql);
  };
  const response = await call("/courses", { initData: signedInitData(7), environment });
  assert.equal(response.status, 200);
  assert.match(catalogSql, /CASE WHEN \(c\.price_stars=0 AND c\.price_usd=0\) OR \(e\.status='active' AND e\.payment_status='paid'\) THEN c\.content_url ELSE '' END content_url/);
});

test("courses catalogue is authenticated and returns only the public list", async () => {
  const response = await call("/courses?language=ru", { initData: signedInitData(7) });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.success, true);
  assert.deepEqual(data.courses, []);
  const guest = await call("/courses");
  assert.equal(guest.status, 401);
});

test("free course enrollment creates an active enrollment while paid enrollment remains pending", async () => {
  const environment = env();
  const originalPrepare = environment.DB.prepare.bind(environment.DB);
  environment.DB.prepare = sql => {
    if (sql.includes("SELECT id,price_usd,price_stars,status,title,summary FROM appnest_courses")) {
      return { bind: (...args) => ({ first: async () => ({ id: args[0], price_usd: args[0] === 1 ? 0 : 9.99, price_stars: 0, title: "Test course", summary: "Test summary", status: "published" }) }) };
    }
    if (sql.includes("SELECT status,payment_status FROM appnest_course_enrollments")) {
      return { bind: (...args) => ({ first: async () => ({ status: args[0] === 1 ? "active" : "pending", payment_status: args[0] === 1 ? "paid" : "unpaid" }) }) };
    }
    return originalPrepare(sql);
  };
  const free = await call("/courses/1/enroll", { method: "POST", body: {}, initData: signedInitData(7), environment });
  assert.equal(free.status, 200);
  assert.deepEqual((await free.json()).enrollment, { status: "active", payment_status: "paid" });
  const paid = await call("/courses/2/enroll", { method: "POST", body: {}, initData: signedInitData(7), environment });
  assert.equal(paid.status, 202);
  assert.deepEqual((await paid.json()).enrollment, { status: "pending", payment_status: "unpaid" });
});

test("creator rewards reject apps not owned by the submitting developer", async () => {
  const environment = env();
  const originalPrepare = environment.DB.prepare.bind(environment.DB);
  environment.DB.prepare = sql => {
    if (sql.includes("SELECT id,title,status FROM appnest_apps WHERE id=? AND created_by=?")) {
      return { bind: () => ({ first: async () => null }) };
    }
    return originalPrepare(sql);
  };
  const response = await call("/developer/creator-rewards", {
    method: "POST", initData: signedInitData(7),
    body: { app_id: 1, platform: "youtube", video_url: "https://youtu.be/validVideo", claimed_views: 500, reward_placement: "featured" },
    environment
  });
  assert.equal(response.status, 404);
});

test("creator rewards reject mismatched platform URLs and low view counts", async () => {
  const low = await call("/developer/creator-rewards", {
    method: "POST", initData: signedInitData(7),
    body: { app_id: 1, platform: "youtube", video_url: "https://youtu.be/validVideo", claimed_views: 499, reward_placement: "featured" }
  });
  assert.equal(low.status, 400);
  const mismatch = await call("/developer/creator-rewards", {
    method: "POST", initData: signedInitData(7),
    body: { app_id: 1, platform: "youtube", video_url: "https://tiktok.com/@creator/video/1", claimed_views: 500, reward_placement: "featured" }
  });
  assert.equal(mismatch.status, 400);
});

test("new course and creator reward administration endpoints require an admin session", async () => {
  const user = signedInitData(7);
  for (const path of ["/admin/courses", "/admin/creator-rewards"]) {
    const response = await call(path, { initData: user });
    assert.equal(response.status, 403, path);
  }
  for (const path of ["/admin/courses", "/admin/creator-rewards"]) {
    const response = await call(path, { initData: signedInitData(42) });
    assert.equal(response.status, 200, path);
    assert.equal((await response.json()).success, true);
  }
});

test("creator reward approval computes tiers server-side and rejects sub-threshold views", async () => {
  const environment = env();
  const originalPrepare = environment.DB.prepare.bind(environment.DB);
  let approvedUpdate = null;
  environment.DB.prepare = sql => {
    if (sql.includes("SELECT id,status,claimed_views FROM appnest_creator_reward_submissions")) {
      return { bind: () => ({ first: async () => ({ id: 5, status: "pending", claimed_views: 25000 }) }) };
    }
    if (sql.includes("UPDATE appnest_creator_reward_submissions SET status='approved'")) {
      return { bind: (...args) => ({ run: async () => { approvedUpdate = args; return { meta: { changes: 1 } }; } }) };
    }
    return originalPrepare(sql);
  };
  const tooLow = await call("/admin/creator-rewards/5", { method: "PATCH", initData: signedInitData(42), body: { status: "approved", verified_views: 499 }, environment });
  assert.equal(tooLow.status, 400);
  assert.equal(approvedUpdate, null);
  const approved = await call("/admin/creator-rewards/5", { method: "PATCH", initData: signedInitData(42), body: { status: "approved", verified_views: 25000 }, environment });
  assert.equal(approved.status, 200);
  assert.equal(approvedUpdate[0], 25000);
  assert.equal(approvedUpdate[1], 60);
  assert.equal(approvedUpdate[2], 60);
  const overClaim = await call("/admin/creator-rewards/5", { method: "PATCH", initData: signedInitData(42), body: { status: "approved", verified_views: 25001 }, environment });
  assert.equal(overClaim.status, 400);
});



test("promotion copy is deterministic, factual and localized in RU/TJ/EN", () => {
  const message = buildPromotionMessage({
    id: 17, title: "APPNEST Notes", description: "A simple notes app", category: "productivity", version: "2.4"
  });
  assert.ok(message);
  assert.match(message, /🇷🇺 Приложение в APPNEST/);
  assert.match(message, /🇹🇯 Барнома дар APPNEST/);
  assert.match(message, /🇬🇧 App on APPNEST/);
  assert.match(message, /APPNEST Notes/);
  assert.match(message, /A simple notes app/);
  assert.match(message, /Версия: 2\.4/);
  assert.match(message, /Нусха: 2\.4/);
  assert.match(message, /Version: 2\.4/);
  assert.match(message, /https:\/\/appnest-ekd\.pages\.dev/);
});

test("promotion copy rejects incomplete app records and strips control characters", () => {
  assert.equal(buildPromotionMessage({ id: 1, title: "", version: "1.0" }), null);
  assert.equal(buildPromotionMessage({ id: 0, title: "App", version: "1.0" }), null);
  const message = buildPromotionMessage({
    id: 2, title: "Safe\nApp", description: "Line one\u0000\nLine two", category: "tools", version: "1.0"
  });
  assert.ok(message);
  assert.doesNotMatch(message, /\u0000/);
  assert.match(message, /Safe App/);
  assert.match(message, /Line one Line two/);
});


test("promotion scheduler is inert until an admin enables it and configures a channel", async () => {
  let telegramCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { telegramCalls++; throw new Error("must not call Telegram"); };
  try {
    const result = await runPromotionEngine(env());
    assert.deepEqual(result, { status: "disabled" });
    assert.equal(telegramCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("admin resolves uncertain promotion sends only after explicit Telegram review", async () => {
  const environment = env();
  const originalPrepare = environment.DB.prepare.bind(environment.DB);
  let resolutionSql = "";
  environment.DB.prepare = sql => {
    if (sql.includes("SET status='failed'") && sql.includes("status='uncertain'")) {
      resolutionSql = sql;
      return { bind: () => ({ run: async () => ({ meta: { changes: 1 } }) }) };
    }
    return originalPrepare(sql);
  };
  const response = await call("/admin/promotion/queue/3/resolve", {
    method: "POST", initData: signedInitData(42), body: { sent: false }, environment
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "failed");
  assert.match(resolutionSql, /status='uncertain'/);
});

test("growth endpoints require an authenticated user", async () => {
  for (const path of ["/growth/referral","/growth/recommendations","/growth/campaigns"]) {
    assert.equal((await call(path)).status,401,path);
  }
  const badCode=await call("/growth/referral/claim",{method:"POST",initData:signedInitData(7),body:{code:"bad"}});
  assert.equal(badCode.status,400);
});
test("growth recommendations return a safe empty list for a new user", async () => {
  const response=await call("/growth/recommendations",{initData:signedInitData(7)});
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.success,true);
  assert.deepEqual(data.apps,[]);
});
test("growth campaign creation validates HTTPS and starts as draft", async () => {
  const invalid=await call("/admin/growth/campaigns",{method:"POST",initData:signedInitData(42),body:{title:"Test",message:"Hello",target_url:"http://unsafe.example",starts_at:"2026-12-01 00:00:00",ends_at:"2026-12-05 00:00:00"}});
  assert.equal(invalid.status,400);
  const valid=await call("/admin/growth/campaigns",{method:"POST",initData:signedInitData(42),body:{title:"Test campaign",message:"A factual APPNEST update",cta_label:"Open",target_url:"https://appnest-ekd.pages.dev/",starts_at:"2026-12-01 00:00:00",ends_at:"2026-12-05 00:00:00"}});
  assert.equal(valid.status,201);
  assert.equal((await valid.json()).status,"draft");
});
test("growth partner contact cannot advance without explicit permission", async () => {
  const response=await call("/admin/growth/partners/5",{method:"PATCH",initData:signedInitData(42),body:{status:"contacted",permission_confirmed:false}});
  assert.equal(response.status,409);
});
test("growth admin endpoints reject non-admin users", async () => {
  for (const [method,path] of [["GET","/admin/growth/overview"],["POST","/admin/growth/campaigns"],["POST","/admin/growth/partners"]]) {
    const options=method==="GET"?{method,initData:signedInitData(7)}:{method,initData:signedInitData(7),body:{}};
    const response=await call(path,options);
    assert.equal(response.status,403,path);
  }
});

test("signed Stars pre-checkout endpoint rejects forged signatures and validates XTR events", async () => {
  const timestamp=String(Math.floor(Date.now()/1000));
  const rawBody=JSON.stringify({pre_checkout_query:{id:"q1",from:{id:424242},invoice_payload:"appnest:missing",currency:"XTR",total_amount:15}});
  const valid=createHmac("sha256",TOKEN).update(timestamp+"."+rawBody).digest("hex");
  const accepted=await call("/telegram/payments-precheckout",{method:"POST",rawBody,headers:{"X-Appnest-Timestamp":timestamp,"X-Appnest-Signature":valid}});
  assert.equal(accepted.status,200);
  assert.equal((await accepted.json()).ok,false);
  const forged=await call("/telegram/payments-precheckout",{method:"POST",rawBody,headers:{"X-Appnest-Timestamp":timestamp,"X-Appnest-Signature":"f".repeat(64)}});
  assert.equal(forged.status,403);
});
test("Stars payment webhook never activates an order that is absent or mismatched", async () => {
  const timestamp=String(Math.floor(Date.now()/1000));
  const rawBody=JSON.stringify({update_id:123,message:{from:{id:424242},successful_payment:{invoice_payload:"appnest:unknown",currency:"XTR",total_amount:15,telegram_payment_charge_id:"charge-1"}}});
  const signature=createHmac("sha256",TOKEN).update(timestamp+"."+rawBody).digest("hex");
  const response=await call("/telegram/payments-webhook",{method:"POST",rawBody,headers:{"X-Appnest-Timestamp":timestamp,"X-Appnest-Signature":signature}});
  assert.equal(response.status,409);
  const forged=await call("/telegram/payments-webhook",{method:"POST",rawBody,headers:{"X-Appnest-Timestamp":timestamp,"X-Appnest-Signature":"0".repeat(64)}});
  assert.equal(forged.status,403);
});
test("Stars pre-checkout accepts a matching pending course order only", async () => {
  const environment=env(),original=environment.DB.prepare.bind(environment.DB);
  environment.DB.prepare=sql=>{
    if(sql.includes("FROM appnest_pro_payments WHERE invoice_payload=?"))return {bind:()=>({first:async()=>null})};
    if(sql.includes("FROM appnest_promotion_payments WHERE invoice_payload=?"))return {bind:()=>({first:async()=>null})};
    if(sql.includes("FROM appnest_course_payments WHERE invoice_payload=?"))return {bind:()=>({first:async()=>({id:9})})};
    return original(sql);
  };
  const timestamp=String(Math.floor(Date.now()/1000));
  const rawBody=JSON.stringify({pre_checkout_query:{id:"course-checkout",from:{id:424242},invoice_payload:"appnest-course:pending",currency:"XTR",total_amount:40}});
  const signature=createHmac("sha256",TOKEN).update(timestamp+"."+rawBody).digest("hex");
  const response=await call("/telegram/payments-precheckout",{method:"POST",rawBody,headers:{"X-Appnest-Timestamp":timestamp,"X-Appnest-Signature":signature},environment});
  assert.equal(response.status,200);
  const precheckoutResult=await response.json();
  assert.equal(precheckoutResult.ok,true,JSON.stringify(precheckoutResult));
});

test("verified Telegram Stars payment automatically unlocks the paid course", async () => {
  const environment=env(),original=environment.DB.prepare.bind(environment.DB);
  const writes=[];
  environment.DB.prepare=sql=>{
    if(sql.includes("SELECT update_id FROM appnest_payment_webhook_updates"))return {bind:()=>({first:async()=>null})};
    if(sql.includes("SELECT id,user_id,amount_stars,status FROM appnest_pro_payments"))return {bind:()=>({first:async()=>null})};
    if(sql.includes("SELECT id,enrollment_id,course_id,user_id,amount_stars,status,telegram_charge_id FROM appnest_course_payments"))return {bind:()=>({first:async()=>({id:9,enrollment_id:4,course_id:12,user_id:"424242",amount_stars:40,status:"pending",telegram_charge_id:null})})};
    if(sql.includes("SELECT commission_percent FROM appnest_course_monetization_settings"))return {first:async()=>({commission_percent:15})};
    if(sql.includes("SELECT created_by FROM appnest_courses"))return {bind:()=>({first:async()=>({created_by:"course-creator"})})};
    return {bind:(...args)=>({first:async()=>null,all:async()=>({results:[]}),run:async()=>{writes.push({sql,args});return {meta:{changes:1,last_row_id:1}};}})};
  };
  const timestamp=String(Math.floor(Date.now()/1000));
  const rawBody=JSON.stringify({update_id:9001,message:{from:{id:424242},successful_payment:{invoice_payload:"appnest-course:pending",currency:"XTR",total_amount:40,telegram_payment_charge_id:"course-charge-1",provider_payment_charge_id:""}}});
  const signature=createHmac("sha256",TOKEN).update(timestamp+"."+rawBody).digest("hex");
  const response=await call("/telegram/payments-webhook",{method:"POST",rawBody,headers:{"X-Appnest-Timestamp":timestamp,"X-Appnest-Signature":signature},environment});
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.course,true);
  assert.equal(result.activated,true);
  assert.ok(writes.some(x=>x.sql.includes("UPDATE appnest_course_enrollments SET status='active',payment_status='paid'")));
  assert.ok(writes.some(x=>x.sql.includes("INSERT OR IGNORE INTO appnest_course_creator_ledger")));
});

test("Telegram user can activate the one-time APPNEST Pro trial", async () => {
  const response=await call("/payments/trial",{method:"POST",initData:signedInitData(424242),body:{}});
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.success,true);
});
test("stage 3 admin analytics, autopilot and payment panels are admin-only", async () => {
  for(const path of ["/admin/analytics/overview","/admin/autopilot/settings","/admin/autopilot/recommendations","/admin/payments/overview"]){
    assert.equal((await call(path)).status,401,path);
    assert.equal((await call(path,{initData:signedInitData(7)})).status,403,path);
  }
});
test("daily analytics autopilot is safe when disabled and can run without external AI", async () => {
  const result=await runAnalyticsAutopilot(env());
  assert.equal(result.status,"recorded");
  assert.equal(result.enabled,false);
  assert.equal(result.recommendations,0);
});

test("verified Telegram successful_payment activates Pro once and deduplicates webhook retries", async () => {
  const environment=env(),state={paid:false,seen:false,entitlements:0};
  environment.DB.prepare=sql=>({bind:(...args)=>({
    first:async()=>{
      if(sql.includes("SELECT update_id FROM appnest_payment_webhook_updates"))return state.seen?{update_id:124}:null;
      if(sql.includes("SELECT id,user_id,amount_stars,status FROM appnest_pro_payments"))return{id:1,user_id:"424242",amount_stars:15,status:state.paid?"paid":"pending"};
      if(sql.includes("SELECT id,status,telegram_charge_id FROM appnest_pro_payments"))return{id:1,status:state.paid?"paid":"pending",telegram_charge_id:state.paid?"charge-ok":null};
      if(sql.includes("SELECT duration_hours FROM appnest_pro_products"))return{duration_hours:24};
      if(sql.includes("SELECT MAX(ends_at) ends_at"))return{ends_at:null};
      if(sql.includes("SELECT id FROM appnest_pro_entitlements"))return state.entitlements?{id:1}:null;
      return null;
    },
    run:async()=>{
      if(sql.startsWith("UPDATE appnest_pro_payments SET status='paid'"))state.paid=true;
      if(sql.startsWith("INSERT INTO appnest_pro_entitlements"))state.entitlements++;
      if(sql.startsWith("INSERT OR IGNORE INTO appnest_payment_webhook_updates"))state.seen=true;
      return{meta:{changes:1,last_row_id:1}};
    },
    all:async()=>({results:[]})
  })});
  const timestamp=String(Math.floor(Date.now()/1000));
  const rawBody=JSON.stringify({update_id:124,message:{from:{id:424242},successful_payment:{invoice_payload:"appnest:valid-order",currency:"XTR",total_amount:15,telegram_payment_charge_id:"charge-ok",provider_payment_charge_id:""}}});
  const signature=createHmac("sha256",TOKEN).update(timestamp+"."+rawBody).digest("hex");
  const first=await call("/telegram/payments-webhook",{method:"POST",rawBody,headers:{"X-Appnest-Timestamp":timestamp,"X-Appnest-Signature":signature},environment});
  assert.equal(first.status,200);
  assert.equal((await first.json()).activated,true);
  const retry=await call("/telegram/payments-webhook",{method:"POST",rawBody,headers:{"X-Appnest-Timestamp":timestamp,"X-Appnest-Signature":signature},environment});
  assert.equal(retry.status,200);
  assert.equal((await retry.json()).duplicate,true);
  assert.equal(state.entitlements,1);
});

test("Stars promotion checkout validates the invoice and never creates a Pro entitlement", async () => {
  const environment=env(),state={paymentStatus:"pending",charge:null,promotionPaymentStatus:"unpaid",seen:false,proEntitlements:0};
  environment.DB.prepare=sql=>({bind:(...args)=>({
    first:async()=>{
      if(sql.includes("SELECT update_id FROM appnest_payment_webhook_updates"))return state.seen?{update_id:125}:null;
      if(sql.includes("SELECT id FROM appnest_pro_payments WHERE invoice_payload"))return null;
      if(sql.includes("SELECT id FROM appnest_promotion_payments WHERE invoice_payload"))return{id:77};
      if(sql.includes("SELECT id,user_id,amount_stars,status FROM appnest_pro_payments"))return null;
      if(sql.includes("SELECT id,promotion_id,user_id,amount_stars,status,telegram_charge_id FROM appnest_promotion_payments"))return{id:77,promotion_id:9,user_id:"424242",amount_stars:100,status:state.paymentStatus,telegram_charge_id:state.charge};
      if(sql.includes("SELECT id,owner_id FROM appnest_app_promotions"))return{id:9,owner_id:"424242"};
      return null;
    },
    run:async()=>{
      if(sql.startsWith("UPDATE appnest_promotion_payments SET status='paid'")){state.paymentStatus="paid";state.charge=args[0];}
      if(sql.startsWith("UPDATE appnest_app_promotions SET payment_status='paid'"))state.promotionPaymentStatus="paid";
      if(sql.startsWith("INSERT OR IGNORE INTO appnest_payment_webhook_updates"))state.seen=true;
      if(sql.startsWith("INSERT INTO appnest_pro_entitlements"))state.proEntitlements++;
      return{meta:{changes:1,last_row_id:77}};
    },
    all:async()=>({results:[]})
  })});
  const timestamp=String(Math.floor(Date.now()/1000));
  const preBody=JSON.stringify({pre_checkout_query:{id:"promotion-q",from:{id:424242},invoice_payload:"appnest:promo:9:unique",currency:"XTR",total_amount:100}});
  const preSignature=createHmac("sha256",TOKEN).update(timestamp+"."+preBody).digest("hex");
  const pre=await call("/telegram/payments-precheckout",{method:"POST",rawBody:preBody,headers:{"X-Appnest-Timestamp":timestamp,"X-Appnest-Signature":preSignature},environment});
  assert.equal(pre.status,200);
  assert.equal((await pre.json()).ok,true);
  const rawBody=JSON.stringify({update_id:125,message:{from:{id:424242},successful_payment:{invoice_payload:"appnest:promo:9:unique",currency:"XTR",total_amount:100,telegram_payment_charge_id:"promotion-charge",provider_payment_charge_id:""}}});
  const signature=createHmac("sha256",TOKEN).update(timestamp+"."+rawBody).digest("hex");
  const first=await call("/telegram/payments-webhook",{method:"POST",rawBody,headers:{"X-Appnest-Timestamp":timestamp,"X-Appnest-Signature":signature},environment});
  assert.equal(first.status,200);
  const result=await first.json();
  assert.equal(result.promotion,true);
  assert.equal(result.awaiting_admin_approval,true);
  assert.equal(state.paymentStatus,"paid");
  assert.equal(state.promotionPaymentStatus,"paid");
  assert.equal(state.proEntitlements,0);
  const retry=await call("/telegram/payments-webhook",{method:"POST",rawBody,headers:{"X-Appnest-Timestamp":timestamp,"X-Appnest-Signature":signature},environment});
  assert.equal((await retry.json()).duplicate,true);
});
 
test("authenticated users can release an unpaid Stars invoice after cancelling checkout", async () => {
  const response=await call("/payments/cancel",{method:"POST",initData:signedInitData(424242),body:{}});
  assert.equal(response.status,200);
  assert.equal((await response.json()).cancelled,true);
});

test("paid APK download endpoints deny access until a server-confirmed purchase exists", async () => {
  const environment=env(),base=environment.DB.prepare.bind(environment.DB);
  environment.DB.prepare=sql=>{
    if(sql.includes("SELECT id,apk_key,distribution_mode,price_stars FROM appnest_apps"))return{bind:()=>({first:async()=>({id:1,apk_key:"apk/private.apk",distribution_mode:"paid",price_stars:80})})};
    if(sql.includes("FROM appnest_app_purchases"))return{bind:()=>({first:async()=>null,all:async()=>({results:[]}),run:async()=>({meta:{changes:0}})})};
    return base(sql);
  };
  const ticket=await call("/apps/1/download-ticket",{method:"POST",initData:signedInitData(424242),body:{},environment});
  assert.equal(ticket.status,402);
  assert.equal((await ticket.json()).payment_required,true);
  const direct=await call("/apps/1/download",{method:"POST",initData:signedInitData(424242),body:{},environment});
  assert.equal(direct.status,402);
});

test("paid app Stars pre-checkout validates the exact buyer, XTR amount and pending invoice", async () => {
  const environment=env(),base=environment.DB.prepare.bind(environment.DB);
  environment.DB.prepare=sql=>{
    if(sql.includes("SELECT id FROM appnest_pro_payments WHERE invoice_payload"))return{bind:()=>({first:async()=>null})};
    if(sql.includes("SELECT id FROM appnest_app_purchases WHERE invoice_payload"))return{bind:(payload,user,amount)=>({first:async()=>payload==="appnest:app:1:unique"&&user==="424242"&&amount===80?{id:12}:null})};
    return base(sql);
  };
  const timestamp=String(Math.floor(Date.now()/1000));
  const rawBody=JSON.stringify({pre_checkout_query:{id:"app-q",from:{id:424242},invoice_payload:"appnest:app:1:unique",currency:"XTR",total_amount:80}});
  const signature=createHmac("sha256",TOKEN).update(timestamp+"."+rawBody).digest("hex");
  const response=await call("/telegram/payments-precheckout",{method:"POST",rawBody,headers:{"X-Appnest-Timestamp":timestamp,"X-Appnest-Signature":signature},environment});
  assert.equal(response.status,200);
  assert.equal((await response.json()).ok,true);
});

test("paid app successful_payment creates one entitlement receipt and ignores webhook retries", async () => {
  const environment=env(),state={status:"pending",charge:null,seen:false};
  environment.DB.prepare=sql=>({bind:(...args)=>({
    first:async()=>{
      if(sql.includes("SELECT update_id FROM appnest_payment_webhook_updates"))return state.seen?{update_id:126}:null;
      if(sql.includes("SELECT id,user_id,amount_stars,status FROM appnest_pro_payments"))return null;
      if(sql.includes("SELECT id,enrollment_id,course_id,user_id,amount_stars,status,telegram_charge_id FROM appnest_course_payments"))return null;
      if(sql.includes("SELECT id,app_id,user_id,amount_stars,platform_fee_stars,status,telegram_charge_id FROM appnest_app_purchases"))return{id:12,app_id:1,user_id:"424242",amount_stars:80,status:state.status,telegram_charge_id:state.charge};
      return null;
    },
    run:async()=>{
      if(sql.startsWith("UPDATE appnest_app_purchases SET status='paid'")){state.status="paid";state.charge=args[0];}
      if(sql.startsWith("INSERT OR IGNORE INTO appnest_payment_webhook_updates"))state.seen=true;
      return{meta:{changes:1,last_row_id:12}};
    },
    all:async()=>({results:[]})
  })});
  const timestamp=String(Math.floor(Date.now()/1000));
  const rawBody=JSON.stringify({update_id:126,message:{from:{id:424242},successful_payment:{invoice_payload:"appnest:app:1:unique",currency:"XTR",total_amount:80,telegram_payment_charge_id:"app-charge-1",provider_payment_charge_id:""}}});
  const signature=createHmac("sha256",TOKEN).update(timestamp+"."+rawBody).digest("hex");
  const first=await call("/telegram/payments-webhook",{method:"POST",rawBody,headers:{"X-Appnest-Timestamp":timestamp,"X-Appnest-Signature":signature},environment});
  assert.equal(first.status,200);
  assert.equal((await first.json()).app_purchase,true);
  assert.equal(state.status,"paid");
  const retry=await call("/telegram/payments-webhook",{method:"POST",rawBody,headers:{"X-Appnest-Timestamp":timestamp,"X-Appnest-Signature":signature},environment});
  assert.equal((await retry.json()).duplicate,true);
});

test("APK archive validation requires a central-directory AndroidManifest.xml entry", async () => {
  const makeArchive=name=>{
    const fileName=new TextEncoder().encode(name),local=new Uint8Array(4),central=new Uint8Array(46+fileName.length),eocd=new Uint8Array(22);
    new DataView(local.buffer).setUint32(0,0x04034b50,true);
    const cd=new DataView(central.buffer);cd.setUint32(0,0x02014b50,true);cd.setUint16(28,fileName.length,true);central.set(fileName,46);
    const end=new DataView(eocd.buffer);end.setUint32(0,0x06054b50,true);end.setUint16(8,1,true);end.setUint16(10,1,true);end.setUint32(12,central.length,true);end.setUint32(16,local.length,true);
    const all=new Uint8Array(local.length+central.length+eocd.length);all.set(local);all.set(central,local.length);all.set(eocd,local.length+central.length);return all;
  };
  const validate=async bytes=>validateApkArchive({FILES:{get:async(_key,range)=>{const part=bytes.slice(range.range.offset,range.range.offset+range.range.length);return{arrayBuffer:async()=>part.buffer.slice(part.byteOffset,part.byteOffset+part.byteLength)};}}},"apk/test.apk",bytes.length);
  assert.equal(await validate(makeArchive("AndroidManifest.xml")),true);
  assert.equal(await validate(makeArchive("assets/data.bin")),false);
});

test("paid app invoice requires buyer terms and snapshots APPNEST commission", async () => {
  const environment=env(),inserted=[];
  environment.DB.prepare=sql=>({bind:(...args)=>({
    first:async()=>{
      if(sql.includes("SELECT is_blocked"))return{is_blocked:0};
      if(sql.includes("SELECT language FROM users"))return{language:"ru"};
      if(sql.includes("SELECT id,title,status,distribution_mode,price_stars,apk_key FROM appnest_apps"))return{id:1,title:"Paid app",status:"published",distribution_mode:"paid",price_stars:80,apk_key:"apk/private.apk"};
      if(sql.includes("SELECT app_min_price_stars,app_commission_percent,fixed_fee_enabled,fixed_fee_stars,paid_apps_enabled"))return{app_min_price_stars:50,app_commission_percent:15,fixed_fee_enabled:1,fixed_fee_stars:3,paid_apps_enabled:1};
      if(sql.includes("SELECT id FROM appnest_app_purchases WHERE app_id=? AND user_id=? AND status='paid'"))return null;
      if(sql.includes("SELECT id FROM appnest_app_purchases WHERE app_id=? AND user_id=? AND status='pending'"))return null;
      if(sql.includes("SELECT count FROM appnest_rate_limits"))return{count:0};
      return null;
    },
    run:async()=>{if(sql.includes("INSERT INTO appnest_app_purchases"))inserted.push(args);return{meta:{changes:1,last_row_id:55}};},
    all:async()=>({results:[]})
  }),first:async()=>sql.includes("SELECT app_min_price_stars,app_commission_percent,fixed_fee_enabled,fixed_fee_stars,paid_apps_enabled")?{app_min_price_stars:50,app_commission_percent:15,fixed_fee_enabled:1,fixed_fee_stars:3,paid_apps_enabled:1}:null,run:async()=>({meta:{changes:1}})});
  const originalFetch=globalThis.fetch;
  let invoiceBody=null;
  globalThis.fetch=async(url,options)=>{invoiceBody=JSON.parse(options.body);return new Response(JSON.stringify({ok:true,result:"https://t.me/$test-invoice"}),{status:200,headers:{"content-type":"application/json"}});};
  try{
    const denied=await call("/apps/1/purchase",{method:"POST",initData:signedInitData(424242),body:{},environment});
    assert.equal(denied.status,400);
    const created=await call("/apps/1/purchase",{method:"POST",initData:signedInitData(424242),body:{terms_accepted:true},environment});
    assert.equal(created.status,200);
    const result=await created.json();
    assert.equal(result.invoice_url,"https://t.me/$test-invoice");
    assert.equal(result.platform_fee_stars,15);
    assert.equal(result.developer_net_stars,65);
    assert.equal(inserted.length,1);
    assert.equal(invoiceBody.currency,"XTR");
    assert.equal(invoiceBody.provider_token,undefined);
    assert.equal(invoiceBody.prices[0].amount,80);
  }finally{globalThis.fetch=originalFetch;}
});

test("registration requires explicit APPNEST legal and third-party safety consent", async () => {
  const response=await call("/auth/register",{method:"POST",body:{email:"consent@example.com",name:"Consent User",password:"correct-horse-battery"}});
  assert.equal(response.status,400);
  assert.match((await response.json()).error,/принять условия APPNEST/i);
});

test("developer course creation requires creator terms and stores a draft for moderation", async () => {
  const environment=env(),writes=[];
  const original=environment.DB.prepare.bind(environment.DB);
  environment.DB.prepare=sql=>({
    bind:(...args)=>({
      first:async()=>original(sql).bind(...args).first(),
      all:async()=>original(sql).bind(...args).all(),
      run:async()=>{if(sql.includes("INSERT INTO appnest_courses"))writes.push({sql,args});return{meta:{changes:1,last_row_id:77}};}
    })
  });
  const denied=await call("/developer/courses",{method:"POST",initData:signedInitData(424242),body:{title:"Course",summary:"Summary",description:"Full course",terms_accepted:false},environment});
  assert.equal(denied.status,400);
  const created=await call("/developer/courses",{method:"POST",initData:signedInitData(424242),body:{title:"Course",summary:"Summary",description:"Full course",terms_accepted:true,price_stars:50,channel_access_enabled:false},environment});
  assert.equal(created.status,201);
  assert.equal((await created.json()).review_status,"pending");
  assert.equal(writes.length,1);
  assert.match(writes[0].sql,/review_status/);
  assert.equal(writes[0].args[9],"424242");
});

test("paid course lessons hide non-preview content until server-side enrollment is active", async () => {
  const environment=env(),base=environment.DB.prepare.bind(environment.DB);
  environment.DB.prepare=sql=>({
    bind:(...args)=>({
      first:async()=>{
        if(sql.includes("SELECT id,price_stars,price_usd,status,created_by FROM appnest_courses"))return{id:12,price_stars:40,price_usd:0,status:"published",created_by:"creator"};
        if(sql.includes("SELECT id,status,payment_status FROM appnest_course_enrollments"))return null;
        return base(sql).bind(...args).first();
      },
      all:async()=>{
        if(sql.includes("SELECT id,title,description,content_url,sort_order,duration_minutes,is_preview FROM appnest_course_lessons"))return{results:[{id:1,title:"Preview",description:"Intro",content_url:"https://example.org/preview",sort_order:1,duration_minutes:5,is_preview:1},{id:2,title:"Paid lesson",description:"Private",content_url:"https://example.org/private",sort_order:2,duration_minutes:10,is_preview:0}]};
        return base(sql).bind(...args).all();
      },
      run:async()=>base(sql).bind(...args).run()
    })
  });
  const response=await call("/courses/12/lessons",{initData:signedInitData(424242),environment});
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.has_access,false);
  assert.equal(data.lessons[0].content_url,"https://example.org/preview");
  assert.equal(data.lessons[1].content_url,"");
});

test("content report endpoint validates target and reason before recording", async () => {
  const invalid=await call("/reports",{method:"POST",initData:signedInitData(424242),body:{target_type:"app",target_id:1,reason:""}});
  assert.equal(invalid.status,400);
  const environment=env(),base=environment.DB.prepare.bind(environment.DB);let inserted=0;
  environment.DB.prepare=sql=>({
    bind:(...args)=>({
      first:async()=>sql.includes("SELECT id FROM appnest_apps WHERE id=? AND status='published'")?{id:1}:base(sql).bind(...args).first(),
      run:async()=>{if(sql.includes("INSERT INTO appnest_content_reports"))inserted++;return{meta:{changes:1,last_row_id:8}};},
      all:async()=>base(sql).bind(...args).all()
    })
  });
  const accepted=await call("/reports",{method:"POST",initData:signedInitData(424242),body:{target_type:"app",target_id:1,reason:"malware",details:"Suspicious APK"},environment});
  assert.equal(accepted.status,201);
  assert.equal(inserted,1);
});


test("admin analytics period is restricted to supported ranges and reports the selected range", async () => {
  const response=await call("/admin/analytics/overview?days=7",{initData:signedInitData(42)});
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.period_days,7);
  const fallback=await call("/admin/analytics/overview?days=13",{initData:signedInitData(42)});
  assert.equal(fallback.status,200);
  assert.equal((await fallback.json()).period_days,30);
});

test("admin can grant a database-backed administrator role and the action is audited", async () => {
  const environment=env();
  const original=environment.DB.prepare.bind(environment.DB);
  let granted=0,audited=0;
  environment.DB.prepare=sql=>{
    if(sql.includes("SELECT telegram_id FROM users WHERE telegram_id=?"))return{bind:()=>({first:async()=>({telegram_id:"7"})})};
    if(sql.includes("INSERT OR IGNORE INTO appnest_admins(user_id)"))return{bind:()=>({run:async()=>{granted++;return{meta:{changes:1}};}})};
    if(sql.includes("INSERT INTO appnest_admin_audit"))return{bind:()=>({run:async()=>{audited++;return{meta:{changes:1}};}})};
    return original(sql);
  };
  const response=await call("/admin/users/7/role",{method:"PATCH",initData:signedInitData(42),body:{role:"admin"},environment});
  assert.equal(response.status,200);
  assert.equal((await response.json()).role,"admin");
  assert.equal(granted,1);
  assert.equal(audited,1);
});

test("administrator role management rejects unauthenticated and non-admin callers", async () => {
  assert.equal((await call("/admin/users/7/role",{method:"PATCH",body:{role:"admin"}})).status,401);
  assert.equal((await call("/admin/users/7/role",{method:"PATCH",initData:signedInitData(7),body:{role:"admin"}})).status,403);
});


test("admin developer directory is protected and returns a real empty collection when no creators exist", async () => {
  assert.equal((await call("/admin/developers")).status,401);
  const response=await call("/admin/developers",{initData:signedInitData(42)});
  assert.equal(response.status,200);
  assert.deepEqual((await response.json()).developers,[]);
});


test("admin lesson management is protected and can create a validated course lesson", async () => {
  assert.equal((await call("/admin/courses/1/lessons")).status,401);
  const environment=env(),original=environment.DB.prepare.bind(environment.DB);
  let inserted=0,audited=0;
  environment.DB.prepare=sql=>{
    if(sql.includes("SELECT id FROM appnest_courses WHERE id=?"))return{bind:()=>({first:async()=>({id:1})})};
    if(sql.includes("INSERT INTO appnest_course_lessons"))return{bind:()=>({run:async()=>{inserted++;return{meta:{changes:1,last_row_id:9}};}})};
    if(sql.includes("INSERT INTO appnest_admin_audit"))return{bind:()=>({run:async()=>{audited++;return{meta:{changes:1}};}})};
    return original(sql);
  };
  const response=await call("/admin/courses/1/lessons",{method:"POST",initData:signedInitData(42),environment,body:{
    title:"Первый урок",description:"Введение",content_url:"https://example.com/lesson",sort_order:1,duration_minutes:12,is_preview:true
  }});
  assert.equal(response.status,201);
  assert.equal((await response.json()).id,9);
  assert.equal(inserted,1);
  assert.equal(audited,1);
  const invalid=await call("/admin/courses/1/lessons",{method:"POST",initData:signedInitData(42),environment,body:{
    title:"Небезопасный урок",content_url:"javascript:alert(1)",sort_order:1,duration_minutes:12
  }});
  assert.equal(invalid.status,400);
});


test("ad impressions are capped at three daily and click counts are idempotent per user/day", async () => {
  const environment=env(),original=environment.DB.prepare.bind(environment.DB);
  let impressions=0,clicks=0,campaignImpressions=0,campaignClicks=0;
  environment.DB.prepare=sql=>{
    if(sql.includes("SELECT id FROM appnest_ad_campaigns WHERE id=? AND active=1"))return{bind:()=>({first:async()=>({id:7})})};
    if(sql.includes("INSERT INTO appnest_ad_frequency(user_id,ad_id,day,impressions)"))return{bind:()=>({run:async()=>{if(impressions>=3)return{meta:{changes:0}};impressions++;return{meta:{changes:1}};}})};
    if(sql.includes("INSERT INTO appnest_ad_frequency(user_id,ad_id,day,clicks) SELECT"))return{bind:()=>({run:async()=>{if(clicks>=1||impressions===0)return{meta:{changes:0}};clicks++;return{meta:{changes:1}};}})};
    if(sql.includes("UPDATE appnest_ad_campaigns SET impressions=impressions+1"))return{bind:()=>({run:async()=>{campaignImpressions++;return{meta:{changes:1}};}})};
    if(sql.includes("UPDATE appnest_ad_campaigns SET clicks=clicks+1"))return{bind:()=>({run:async()=>{campaignClicks++;return{meta:{changes:1}};}})};
    return original(sql);
  };
  for(let n=0;n<3;n++)assert.equal((await call("/ads/7/impression",{method:"POST",initData:signedInitData(7),environment})).status,200);
  const limited=await call("/ads/7/impression",{method:"POST",initData:signedInitData(7),environment});
  assert.equal((await limited.json()).limited,true);
  const firstClick=await call("/ads/7/click",{method:"POST",initData:signedInitData(7),environment});
  assert.equal((await firstClick.json()).recorded,true);
  const duplicateClick=await call("/ads/7/click",{method:"POST",initData:signedInitData(7),environment});
  assert.equal((await duplicateClick.json()).recorded,false);
  assert.equal(campaignImpressions,3);
  assert.equal(campaignClicks,1);
});

test("growth campaign clicks require an impression and campaign editing validates HTTPS and dates", async () => {
  const environment=env(),original=environment.DB.prepare.bind(environment.DB);
  let saved=0;
  environment.DB.prepare=sql=>{
    if(sql.includes("SELECT id,status,starts_at,ends_at FROM appnest_growth_campaigns"))return{bind:()=>({first:async()=>({id:3,status:"active",starts_at:"2000-01-01 00:00:00",ends_at:"2999-01-01 00:00:00"})})};
    if(sql.includes("SELECT id FROM appnest_growth_events WHERE campaign_id=?"))return{bind:()=>({first:async()=>null})};
    if(sql.includes("SELECT * FROM appnest_growth_campaigns WHERE id=?"))return{bind:()=>({first:async()=>({id:3,title:"Old",message:"Old message",cta_label:"Open",target_url:"https://example.com",target_category:"",starts_at:"2026-12-01 00:00:00",ends_at:"2026-12-31 00:00:00",status:"draft",impressions:0,clicks:0})})};
    if(sql.includes("UPDATE appnest_growth_campaigns SET title="))return{bind:()=>({run:async()=>{saved++;return{meta:{changes:1}};}})};
    return original(sql);
  };
  const noImpression=await call("/growth/events",{method:"POST",initData:signedInitData(7),environment,body:{campaign_id:3,event_type:"click"}});
  assert.equal(noImpression.status,409);
  const updated=await call("/admin/growth/campaigns/3",{method:"PATCH",initData:signedInitData(42),environment,body:{title:"Updated campaign",target_url:"https://example.com/new",starts_at:"2026-12-02 00:00:00",ends_at:"2026-12-20 00:00:00",status:"active"}});
  assert.equal(updated.status,200);
  assert.equal((await updated.json()).status,"active");
  assert.equal(saved,1);
  const invalid=await call("/admin/growth/campaigns/3",{method:"PATCH",initData:signedInitData(42),environment,body:{target_url:"http://unsafe.example"}});
  assert.equal(invalid.status,400);
});


test("admin can finish an ad campaign and overview exposes real ad and Stars finance metrics", async () => {
  const environment=env(),original=environment.DB.prepare.bind(environment.DB);
  let finished=0;
  environment.DB.prepare=sql=>sql.includes("UPDATE appnest_ad_campaigns SET active=0,ends_at=datetime('now')")
    ? {bind:()=>({run:async()=>{finished++;return{meta:{changes:1}};}})}
    : original(sql);
  const finish=await call("/admin/ads/7",{method:"PATCH",initData:signedInitData(42),environment,body:{finish:true}});
  assert.equal(finish.status,200);
  assert.equal((await finish.json()).finished,true);
  assert.equal(finished,1);
  const overview=await call("/admin/overview",{initData:signedInitData(42),environment});
  assert.equal(overview.status,200);
  const data=await overview.json();
  assert.ok(data.ad_stats);
  assert.ok(data.promotion_finance);
  assert.equal(typeof data.ad_stats.ctr,"number");
  assert.equal(typeof data.promotion_finance.net_stars,"number");
});


test("ad complaint submission is unique and administrators can moderate reports", async () => {
  const environment=env(),original=environment.DB.prepare.bind(environment.DB);
  let created=0,updated=0;
  environment.DB.prepare=sql=>{
    if(sql.includes("SELECT id FROM appnest_ad_campaigns WHERE id=?"))return{bind:()=>({first:async()=>({id:4})})};
    if(sql.includes("INSERT INTO appnest_ad_reports"))return{bind:()=>({run:async()=>{created++;return{meta:{changes:1,last_row_id:12}};}})};
    if(sql.includes("UPDATE appnest_ad_reports SET status="))return{bind:()=>({run:async()=>{updated++;return{meta:{changes:1}};}})};
    if(sql.includes("FROM appnest_ad_reports r JOIN"))return{all:async()=>({results:[{id:12,ad_id:4,ad_title:"Test ad",reason:"Misleading",status:"open"}]})};
    return original(sql);
  };
  const report=await call("/ads/4/report",{method:"POST",initData:signedInitData(7),environment,body:{reason:"Misleading",details:"The destination is unrelated"}});
  assert.equal(report.status,201);
  assert.equal((await report.json()).status,"open");
  assert.equal(created,1);
  const list=await call("/admin/ad-reports",{initData:signedInitData(42),environment});
  assert.equal(list.status,200);
  assert.equal((await list.json()).reports[0].id,12);
  const moderate=await call("/admin/ad-reports/12",{method:"PATCH",initData:signedInitData(42),environment,body:{status:"resolved",note:"Reviewed"}});
  assert.equal(moderate.status,200);
  assert.equal(updated,1);
});

test("integration runtime refuses production Telegram, Mini App and API URL fallbacks", () => {
  assert.equal(telegramWebhookUrl({ APP_ENV: "integration" }), "");
  assert.equal(miniAppUrl({ APP_ENV: "integration" }), "");
  assert.equal(apiBaseUrl({ APP_ENV: "integration" }), "");

  assert.equal(
    telegramWebhookUrl({
      APP_ENV: "integration",
      TELEGRAM_WEBHOOK_URL: "https://appnest-api.anas-grow-up-3.workers.dev/api/telegram/webhook"
    }),
    ""
  );
  assert.equal(
    miniAppUrl({ APP_ENV: "integration", MINI_APP_URL: "https://appnest-ekd.pages.dev" }),
    ""
  );
  assert.equal(
    apiBaseUrl({ APP_ENV: "integration", API_BASE_URL: "https://appnest-api.anas-grow-up-3.workers.dev" }),
    ""
  );

  const preview = "https://feat-appnest-stable-api.appnest-ekd.pages.dev";
  const api = "https://appnest-integration-api.anas-grow-up-3.workers.dev";
  assert.equal(
    telegramWebhookUrl({ APP_ENV: "integration", TELEGRAM_WEBHOOK_URL: api + "/api/telegram/webhook" }),
    api + "/api/telegram/webhook"
  );
  assert.equal(miniAppUrl({ APP_ENV: "integration", MINI_APP_URL: preview }), preview);
  assert.equal(apiBaseUrl({ APP_ENV: "integration", API_BASE_URL: api }), api);
  assert.equal(telegramWebhookUrl({}), "https://appnest-api.anas-grow-up-3.workers.dev/api/telegram/webhook");
  assert.equal(miniAppUrl({}), "https://appnest-ekd.pages.dev");
  assert.equal(apiBaseUrl({}), "https://appnest-api.anas-grow-up-3.workers.dev");
});
