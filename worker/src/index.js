import { verifyTonWalletProof, getTonTreasuryStatus, broadcastTonPayout, findTonPayoutReceipt } from "./ton-payouts.js";
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const MAX_JSON = 64 * 1024;
const TON_CONNECT_ICON_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAALQAAAC0CAIAAACyr5FlAAAB50lEQVR42u3asQ2AMAxFQS+RJjtkRZZjkWwCXSq6CAnji94C37oy0fqQHgsnEByCQ3AIDsEhOASH4BAcgkOCQ3AIDsEhOASH4BAcgkNwSHAIDlXFcX3+wQEHHHDAAQcccMABBxxwwAEHHHDAAQcccMABBxxwwAEHHHDAAQcccMABBxxw1MHx19On3gWHXXDYBQcccMABBxxwwAEHHHDAAYcjwuGIcDiiXXDYBQcccMABBxxwwAEHHHDAAYcjwuGIcDiiXXDYBYddcMABBxxwwAEHHHDAAQcccDgiHI5oFxx2wWEXHHDAAQccZR8ccMABBxxwwAEHHHDAAQcccMABBxxwwAEHHHDAAQcccMABBxxwwAEHHHDAAYdvgr4JwgEHHHDAAQcccMABBxyOCIcjwuGIdsFhFxx2wQEHHHDAAQcccMABBxxwwOGIcDiiXXDYBYddcMABBxxwwAEHHHDAAQcccDgiHI4IhyPaBYddcMABBxxwwAEHHHDAAQcccDgiHI4IhyPaBYddcNgFBxxwwAEHHHDAAQcccGx3zFMrOOCAAw444IADDjjggAMOOOCAAw444IADDjjggAMOpQsOwSE4BIfgEByCQ3AIDsEhOCQ4BIfgEByCQ3AIDsEhOASHBIfgEBx6oxs5HkaXxABlWQAAAABJRU5ErkJggg==";

const LEGAL_TERMS_VERSION = "2026-12-04";
const encoder = new TextEncoder();

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } });
}
function fail(message, status = 400) { return json({ success: false, error: message }, status); }
function clean(value, max = 5000) { return typeof value === "string" ? value.trim().slice(0, max) : ""; }
function hex(buffer) { return [...new Uint8Array(buffer)].map(x => x.toString(16).padStart(2, "0")).join(""); }
function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function hmac(key, data) {
  const imported = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", imported, data));
}
async function verifyTelegram(initData, token, maxAge = 86400) {
  if (typeof initData !== "string" || !initData || typeof token !== "string" || !token || initData.length > 8192) return null;
  const ageLimit = Number(maxAge);
  if (!Number.isSafeInteger(ageLimit) || ageLimit < 60 || ageLimit > 86400) return null;
  const params = new URLSearchParams(initData);
  const seen = new Set();
  for (const [key] of params) { if (seen.has(key)) return null; seen.add(key); }
  const hash = params.get("hash");
  const authDate = Number(params.get("auth_date"));
  if (!hash || !/^[a-f0-9]{64}$/i.test(hash) || !Number.isSafeInteger(authDate) || authDate <= 0) return null;
  const now = Math.floor(Date.now() / 1000);
  if (authDate > now + 30 || now - authDate > ageLimit) return null;
  params.delete("hash");
  const check = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k,v]) => `${k}=${v}`).join("\n");
  const secret = await hmac(encoder.encode("WebAppData"), encoder.encode(token));
  const expected = hex(await hmac(secret, encoder.encode(check)));
  if (!constantTimeEqual(expected, hash.toLowerCase())) return null;
  try {
    const user = JSON.parse(params.get("user") || "null");
    const telegramId = Number(user?.id);
    if (!user || !Number.isSafeInteger(telegramId) || telegramId <= 0) return null;
    return { id: String(telegramId), username: clean(user.username, 64), first_name: clean(user.first_name, 128), last_name: clean(user.last_name, 128), photo_url: clean(user.photo_url, 1024) };
  } catch { return null; }
}

function cookieValue(request,name) {
  const raw=request.headers.get("Cookie")||"";
  for(const part of raw.split(";")){const i=part.indexOf("=");if(i<0)continue;if(part.slice(0,i).trim()===name)return decodeURIComponent(part.slice(i+1).trim());}
  return "";
}
function sessionCookie(token,maxAge=2592000){return `appnest_session=${encodeURIComponent(token)}; Path=/api; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=None`;}
async function passwordHash(password,saltHex) {
  const salt=saltHex?Uint8Array.from(saltHex.match(/../g).map(x=>parseInt(x,16))):crypto.getRandomValues(new Uint8Array(16));
  const key=await crypto.subtle.importKey("raw",encoder.encode(password),"PBKDF2",false,["deriveBits"]);
  const bits=await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt,iterations:210000},key,256);
  return {salt:hex(salt),hash:hex(bits)};
}
async function issueWebSession(env,userId) {
  const token=hex(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash=hex(await crypto.subtle.digest("SHA-256",encoder.encode(token)));
  const expires=Math.floor(Date.now()/1000)+2592000;
  await env.DB.prepare("INSERT INTO appnest_auth_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind(tokenHash,userId,expires).run();
  return token;
}
async function webUserById(env,userId) {
  const row=await env.DB.prepare("SELECT u.telegram_id,u.username,u.first_name,u.last_name,'' AS photo_url,u.is_blocked,c.email FROM users u LEFT JOIN appnest_credentials c ON c.user_id=u.telegram_id WHERE u.telegram_id=?").bind(userId).first();
  if(!row)return null;
  return {id:String(row.telegram_id),username:row.username||"",first_name:row.first_name||"",last_name:row.last_name||"",photo_url:row.photo_url||"",email:row.email||""};
}
async function ensureLegalAcceptance(env,userId,accepted) {
  const existing=await env.DB.prepare("SELECT id FROM appnest_user_legal_acceptances WHERE user_id=? AND terms_version=?").bind(String(userId),LEGAL_TERMS_VERSION).first();
  if(existing)return true;
  if(accepted!==true)return false;
  await env.DB.prepare("INSERT OR IGNORE INTO appnest_user_legal_acceptances(user_id,terms_version) VALUES(?,?)").bind(String(userId),LEGAL_TERMS_VERSION).run();
  return true;
}
async function webAdmin(env,userId) {
  const ids=(env.ADMIN_IDS||"").split(",").map(x=>x.trim()).filter(Boolean);
  if(ids.includes(String(userId)))return true;
  const row=await env.DB.prepare("SELECT user_id FROM appnest_admins WHERE user_id=?").bind(String(userId)).first();
  return !!row;
}
async function createGuestAccount(env) {
  const userId="guest_"+crypto.randomUUID();
  const name="Гость";
  await env.DB.prepare("INSERT INTO users(telegram_id,username,first_name) VALUES(?,?,?)").bind(userId,"",name).run();
  await env.DB.prepare("INSERT OR IGNORE INTO appnest_user_legal_acceptances(user_id,terms_version) VALUES(?,?)").bind(userId,LEGAL_TERMS_VERSION).run();
  const token=await issueWebSession(env,userId);
  return {user:await webUserById(env,userId),token};
}
async function authEndpoint(request,env,path,method) {
  if(path==="/auth/admin-telegram"&&method==="POST"){
    const ip=request.headers.get("CF-Connecting-IP")||"unknown";
    if(await rateLimit(env,"admin-telegram:"+ip,5,900))return fail("Слишком много попыток. Подождите 15 минут.",429);
    const b=await readJson(request);
    const tg=await verifyTelegram(request.headers.get("X-Telegram-Init-Data")||"",env.BOT_TOKEN,Number(env.TELEGRAM_AUTH_MAX_AGE||86400));
    if(!tg||!(await webAdmin(env,tg.id)))return fail("Откройте APPNEST через Telegram-бота с главным аккаунтом администратора.",401);
    const consent=await env.DB.prepare("SELECT id FROM appnest_user_legal_acceptances WHERE user_id=? AND terms_version=?").bind(String(tg.id),LEGAL_TERMS_VERSION).first();
    if(!consent&&b.terms_accepted!==true)return fail("Перед первым входом примите условия APPNEST и правила безопасности сторонних приложений.",428);
    await env.DB.prepare("INSERT INTO users(telegram_id,username,first_name,last_name) VALUES(?,?,?,?) ON CONFLICT(telegram_id) DO UPDATE SET username=excluded.username,first_name=excluded.first_name,last_name=excluded.last_name").bind(tg.id,tg.username,tg.first_name,tg.last_name).run();
    const blocked=await env.DB.prepare("SELECT is_blocked FROM users WHERE telegram_id=?").bind(tg.id).first();
    if(blocked?.is_blocked)return fail("Доступ к сервису ограничен",403);
    if(!consent)await env.DB.prepare("INSERT OR IGNORE INTO appnest_user_legal_acceptances(user_id,terms_version) VALUES(?,?)").bind(String(tg.id),LEGAL_TERMS_VERSION).run();
    const token=await issueWebSession(env,tg.id);
    await audit(env,tg.id,"admin.telegram_login","verified-initData");
    return json({success:true,user:await webUserById(env,tg.id),is_admin:true,session_token:token},200,{"set-cookie":sessionCookie(token)});
  }
  if(path==="/auth/guest"&&method==="POST"){
    const ip=request.headers.get("CF-Connecting-IP")||"unknown";
    if(await rateLimit(env,"guest:"+ip,10,3600))return fail("Слишком много гостевых сессий с этого подключения. Попробуйте позже.",429);
    const b=await readJson(request);
    if(b.terms_accepted!==true)return fail("Для гостевого доступа необходимо принять условия APPNEST и правила безопасности сторонних приложений.",400);
    const account=await createGuestAccount(env);
    return json({success:true,user:account.user,is_admin:false,guest:true,session_token:account.token},201,{"set-cookie":sessionCookie(account.token)});
  }
  if(path==="/auth/register"&&method==="POST"){
    const b=await readJson(request),email=clean(b.email,254).toLowerCase(),password=typeof b.password==="string"?b.password:"",name=clean(b.name,80);
    if(b.terms_accepted!==true)return fail("Для регистрации необходимо принять условия APPNEST и правила безопасности сторонних приложений",400);
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return fail("Укажите корректную почту");
    if(password.length<10||password.length>128)return fail("Пароль должен содержать от 10 до 128 символов");
    if(name.length<2)return fail("Укажите имя (минимум 2 символа)");
    if(await rateLimit(env,"register:"+hex(await crypto.subtle.digest("SHA-256",encoder.encode(email))),5,3600))return fail("Слишком много попыток. Попробуйте позже.",429);
    let userId="web_"+crypto.randomUUID();
    const tg=await verifyTelegram(request.headers.get("X-Telegram-Init-Data")||"",env.BOT_TOKEN,Number(env.TELEGRAM_AUTH_MAX_AGE||86400));
    if(tg){
      userId=tg.id;
      await env.DB.prepare("INSERT INTO users(telegram_id,username,first_name,last_name) VALUES(?,?,?,?) ON CONFLICT(telegram_id) DO UPDATE SET username=excluded.username,first_name=excluded.first_name,last_name=excluded.last_name").bind(userId,tg.username,name,tg.last_name).run();
    }else{
      await env.DB.prepare("INSERT INTO users(telegram_id,username,first_name) VALUES(?,?,?)").bind(userId,email.split("@")[0].slice(0,64),name).run();
    }
    const existing=await env.DB.prepare("SELECT user_id FROM appnest_credentials WHERE email=? OR user_id=?").bind(email,userId).first();
    if(existing){if(userId.startsWith("web_"))await env.DB.prepare("DELETE FROM users WHERE telegram_id=?").bind(userId).run();return fail("Эта почта уже зарегистрирована или профиль уже привязан",409);}
    const derived=await passwordHash(password);
    await env.DB.prepare("INSERT INTO appnest_credentials(user_id,email,password_salt,password_hash) VALUES(?,?,?,?)").bind(userId,email,derived.salt,derived.hash).run();
    await env.DB.prepare("INSERT OR IGNORE INTO appnest_user_legal_acceptances(user_id,terms_version) VALUES(?,?)").bind(userId,LEGAL_TERMS_VERSION).run();
    const token=await issueWebSession(env,userId),user=await webUserById(env,userId);
    return json({success:true,user,is_admin:await webAdmin(env,userId),session_token:token},201,{"set-cookie":sessionCookie(token)});
  }
  if(path==="/auth/login"&&method==="POST"){
    const b=await readJson(request),email=clean(b.email,254).toLowerCase(),password=typeof b.password==="string"?b.password:"";
    if(!email||password.length>128)return fail("Проверьте почту и пароль");
    if(await rateLimit(env,"login:"+hex(await crypto.subtle.digest("SHA-256",encoder.encode(email))),10,900))return fail("Слишком много попыток. Подождите 15 минут.",429);
    const row=await env.DB.prepare("SELECT c.user_id,c.password_salt,c.password_hash,u.is_blocked FROM appnest_credentials c JOIN users u ON u.telegram_id=c.user_id WHERE c.email=?").bind(email).first();
    if(!row){await passwordHash(password,"00000000000000000000000000000000");return fail("Неверная почта или пароль",401);}
    const candidate=await passwordHash(password,row.password_salt);
    if(!constantTimeEqual(candidate.hash,row.password_hash))return fail("Неверная почта или пароль",401);
    if(row.is_blocked)return fail("Доступ к сервису ограничен",403);
    if(!(await ensureLegalAcceptance(env,row.user_id,b.terms_accepted)))return fail("Перед входом примите актуальные условия APPNEST и правила безопасности сторонних приложений.",428);
    const token=await issueWebSession(env,row.user_id),user=await webUserById(env,row.user_id);
    return json({success:true,user,is_admin:await webAdmin(env,row.user_id),session_token:token},200,{"set-cookie":sessionCookie(token)});
  }
  if(path==="/auth/admin-recovery"&&method==="POST"){
    const ip=request.headers.get("CF-Connecting-IP")||"unknown";
    if(await rateLimit(env,"admin-recovery:"+ip,5,900))return fail("Слишком много попыток. Подождите 15 минут.",429);
    const b=await readJson(request),code=clean(b.code,80).toUpperCase().replace(/[^A-F0-9]/g,"");
    if(!/^[A-F0-9]{32}$/.test(code))return fail("Неверный или использованный резервный код",401);
    const codeHash=hex(await crypto.subtle.digest("SHA-256",encoder.encode(code)));
    const row=await env.DB.prepare("SELECT id,user_id FROM appnest_admin_recovery_codes WHERE code_hash=? AND used_at IS NULL").bind(codeHash).first();
    if(!row||!(await webAdmin(env,row.user_id)))return fail("Неверный или использованный резервный код",401);
    const consent=await env.DB.prepare("SELECT id FROM appnest_user_legal_acceptances WHERE user_id=? AND terms_version=?").bind(String(row.user_id),LEGAL_TERMS_VERSION).first();
    if(!consent&&b.terms_accepted!==true)return fail("Перед входом примите актуальные условия APPNEST и правила безопасности сторонних приложений.",428);
    const blocked=await env.DB.prepare("SELECT is_blocked FROM users WHERE telegram_id=?").bind(row.user_id).first();
    if(blocked?.is_blocked)return fail("Доступ к сервису ограничен",403);
    const used=await env.DB.prepare("UPDATE appnest_admin_recovery_codes SET used_at=datetime('now') WHERE id=? AND used_at IS NULL").bind(row.id).run();
    if(!used.meta?.changes)return fail("Неверный или использованный резервный код",401);
    if(!consent)await env.DB.prepare("INSERT OR IGNORE INTO appnest_user_legal_acceptances(user_id,terms_version) VALUES(?,?)").bind(String(row.user_id),LEGAL_TERMS_VERSION).run();
    const token=await issueWebSession(env,row.user_id),user=await webUserById(env,row.user_id);
    await audit(env,row.user_id,"admin.recovery_login","single-use-code");
    return json({success:true,user,is_admin:true,session_token:token},200,{"set-cookie":sessionCookie(token)});
  }
  if(path==="/auth/logout"&&method==="POST"){
    const token=cookieValue(request,"appnest_session") || (request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"").trim();
    if(token){const hash=hex(await crypto.subtle.digest("SHA-256",encoder.encode(token)));await env.DB.prepare("DELETE FROM appnest_auth_sessions WHERE token_hash=?").bind(hash).run();}
    return json({success:true},200,{"set-cookie":sessionCookie("",0)});
  }
  return null;
}

async function readJson(request) {
  const body=await request.text();
  if(encoder.encode(body).byteLength>MAX_JSON) throw Object.assign(new Error("Слишком большой запрос"),{status:413});
  let value;
  try{value=JSON.parse(body);}catch{throw Object.assign(new Error("Некорректный JSON"),{status:400});}
  if(!value||typeof value!=="object"||Array.isArray(value)) throw Object.assign(new Error("Ожидается JSON-объект"),{status:400});
  return value;
}
async function rateLimit(env, key, limit = 60, windowSeconds = 60) {
  if (!env.DB) return false;
  const bucket = Math.floor(Date.now() / 1000 / windowSeconds);
  const id = `${key}:${bucket}`;
  await env.DB.prepare("INSERT INTO appnest_rate_limits (key, count, expires_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count=count+1").bind(id, (bucket + 2) * windowSeconds).run();
  const row = await env.DB.prepare("SELECT count FROM appnest_rate_limits WHERE key=?").bind(id).first();
  if (bucket % 10 === 0) await env.DB.prepare("DELETE FROM appnest_rate_limits WHERE expires_at < ?").bind(Math.floor(Date.now()/1000)).run();
  return (row?.count || 0) > limit;
}
async function auth(request, env) {
  const cookie=cookieValue(request,"appnest_session");
  const bearer=(request.headers.get("Authorization")||"").match(/^Bearer\s+([a-f0-9]{64})$/i)?.[1]||"";
  const sessionToken=bearer||cookie;
  // A cryptographically verified Telegram initData of a configured administrator always wins over a
  // pre-existing (e.g. guest) cookie session: this is the original "open the bot as admin" login.
  const rawInitData=request.headers.get("X-Telegram-Init-Data")||"";
  const telegramUser=rawInitData?await verifyTelegram(rawInitData,env.BOT_TOKEN,Number(env.TELEGRAM_AUTH_MAX_AGE||86400)):null;
  const telegramAdmin=!!(telegramUser&&await webAdmin(env,telegramUser.id));
  if(sessionToken&&!telegramAdmin){
    const tokenHash=hex(await crypto.subtle.digest("SHA-256",encoder.encode(sessionToken)));
    const row=await env.DB.prepare("SELECT user_id,expires_at FROM appnest_auth_sessions WHERE token_hash=?").bind(tokenHash).first();
    if(row&&row.expires_at>Math.floor(Date.now()/1000)){
      const user=await webUserById(env,row.user_id);
      if(!user)return {error:fail("Сессия недействительна. Войдите снова.",401)};
      const blocked=await env.DB.prepare("SELECT is_blocked FROM users WHERE telegram_id=?").bind(row.user_id).first();
      if(blocked?.is_blocked)return {error:fail("Доступ к сервису ограничен",403)};
      if(await rateLimit(env,"user:"+row.user_id,120))return {error:fail("Слишком много запросов",429)};
      return {user,isAdmin:await webAdmin(env,row.user_id)};
    }
    if(row)await env.DB.prepare("DELETE FROM appnest_auth_sessions WHERE token_hash=?").bind(tokenHash).run();
  }
  const user=telegramUser;
  if(!user)return {error:fail("Войдите в APPNEST по почте и паролю",401)};
  const uploadPartRequest=new URL(request.url).pathname.startsWith("/api/admin/uploads/")&&new URL(request.url).pathname.endsWith("/parts");
  if(await rateLimit(env,"user:"+user.id,uploadPartRequest?600:120))return {error:fail("Слишком много запросов",429)};
  const blocked=await env.DB.prepare("SELECT is_blocked FROM users WHERE telegram_id=?").bind(user.id).first();
  if(!blocked)return {error:fail("Перед первым входом примите условия APPNEST и правила безопасности сторонних приложений через регистрацию.",428)};
  if(blocked.is_blocked)return {error:fail("Доступ к сервису ограничен",403)};
  await env.DB.prepare("INSERT INTO users(telegram_id,username,first_name,last_name) VALUES(?,?,?,?) ON CONFLICT(telegram_id) DO UPDATE SET username=excluded.username,first_name=excluded.first_name,last_name=excluded.last_name").bind(user.id,user.username,user.first_name,user.last_name).run();
  return {user,isAdmin:await webAdmin(env,user.id)};
}
async function adminAuth(request, env) {
  const session = await auth(request, env);
  if (session.error) return session;
  if (!session.isAdmin) return { error: fail("Недостаточно прав", 403) };
  return session;
}
async function audit(env, actor, action, target, details = "") {
  await env.DB.prepare("INSERT INTO appnest_admin_audit (actor_id, action, target, details) VALUES (?, ?, ?, ?)").bind(actor, action, target, clean(details, 1000)).run();
}
async function notifyUser(env, userId, kind, title, message, referenceType = "", referenceId = "") {
  const uid=String(userId||""); if(!uid||!["version","purchase","course","system"].includes(kind))return;
  const refType=clean(referenceType,40),refId=clean(String(referenceId||""),100);
  const dedupe=refType&&refId?`${kind}:${refType}:${refId}:${uid}`:`${kind}:${crypto.randomUUID()}:${uid}`;
  await env.DB.prepare("INSERT OR IGNORE INTO appnest_user_notifications(user_id,kind,title,message,reference_type,reference_id,dedupe_key) VALUES(?,?,?,?,?,?,?)")
    .bind(uid,kind,clean(title,120),clean(message,2000),refType,refId,dedupe).run();
}
async function createCourseInvite(env, enrollmentId, userId) {
  const row=await env.DB.prepare("SELECT e.id,e.user_id,e.invite_url,e.invite_expires_at,c.id course_id,c.title,c.telegram_channel_id,c.channel_access_enabled FROM appnest_course_enrollments e JOIN appnest_courses c ON c.id=e.course_id WHERE e.id=? AND e.user_id=? AND e.status='active' AND e.payment_status='paid'").bind(enrollmentId,String(userId)).first();
  if(!row)return {success:false,error:"Доступ к курсу не подтверждён"};
  if(Number(row.channel_access_enabled)!==1||!row.telegram_channel_id)return {success:true,required:false};
  if(row.invite_url&&row.invite_expires_at&&Date.parse(String(row.invite_expires_at).replace(" ","T")+"Z")>Date.now())return {success:true,required:true,invite_url:row.invite_url,invite_expires_at:row.invite_expires_at};
  if(!env.BOT_TOKEN){await env.DB.prepare("UPDATE appnest_course_enrollments SET invite_error='Telegram bot is not configured' WHERE id=?").bind(enrollmentId).run();return {success:false,error:"Бот Telegram не настроен"};}
  const response=await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/createChatInviteLink",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:row.telegram_channel_id,member_limit:1,expire_date:Math.floor(Date.now()/1000)+86400,name:("APPNEST course "+row.course_id+" user "+String(userId)).slice(0,32)})});
  const data=await response.json().catch(()=>({}));
  if(!response.ok||!data.ok||!data.result?.invite_link){const message=clean(data.description||"Telegram не смог создать персональное приглашение",300);await env.DB.prepare("UPDATE appnest_course_enrollments SET invite_error=? WHERE id=?").bind(message,enrollmentId).run();return {success:false,error:message};}
  const expires=Number(data.result.expire_date)||Math.floor(Date.now()/1000)+86400;
  await env.DB.prepare("UPDATE appnest_course_enrollments SET invite_url=?,invite_expires_at=datetime(?,'unixepoch'),invite_error='' WHERE id=? AND user_id=?").bind(data.result.invite_link,expires,enrollmentId,String(userId)).run();
  return {success:true,required:true,invite_url:data.result.invite_link,invite_expires_at:expires};
}

async function notifyAppAudience(env, appId, versionId, title, version) {
  await env.DB.prepare(`INSERT OR IGNORE INTO appnest_user_notifications(user_id,kind,title,message,reference_type,reference_id,dedupe_key)
    SELECT audience.user_id,'version',?,?, 'app', ?, 'app-version:'||?||':'||audience.user_id
    FROM (
      SELECT user_id FROM appnest_downloads WHERE app_id=?
      UNION SELECT user_id FROM appnest_favorites WHERE app_id=?
      UNION SELECT user_id FROM appnest_app_purchases WHERE app_id=? AND status='paid'
    ) audience`)
    .bind("Доступно обновление: "+clean(title,100),"Опубликована новая версия "+clean(version,40)+". Открой APPNEST, чтобы посмотреть историю версий.",String(versionId),String(versionId),appId,appId,appId).run();
}
async function subscriptionCheck(env, userId) {
  const { results = [] } = await env.DB.prepare("SELECT chat_id, title, invite_url FROM appnest_required_channels WHERE enabled=1").all();
  const enabledSetting=await env.DB.prepare("SELECT value FROM appnest_settings WHERE key='subscriptions_enabled'").first();
  const subscriptionsEnabled=enabledSetting && ["true","false"].includes(enabledSetting.value) ? enabledSetting.value==="true" : env.TELEGRAM_SUBSCRIPTIONS_ENABLED==="true";
  if (!results.length || !subscriptionsEnabled) return { allowed: true, channels: [] };
  if (!/^\d+$/.test(String(userId)) || !Number.isSafeInteger(Number(userId))) {
    return { allowed: false, unavailable: false, telegram_required: true, channels: results };
  }
  if (!env.BOT_TOKEN) return { allowed: false, unavailable: true, channels: results };
  const checks = await Promise.all(results.map(async channel => {
    try {
      // Telegram documents retry_after in ResponseParameters for flood-control errors.
      // Retry once only when Telegram asks us to wait no more than one second; longer
      // waits fail closed and are returned to the client instead of holding a Worker open.
      const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
      for (let attempt = 0; attempt < 2; attempt++) {
        let response, payload;
        try {
          response = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/getChatMember`, {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ chat_id: channel.chat_id, user_id: Number(userId) })
          });
          payload = await response.json();
        } catch (error) {
          if (attempt === 0) { await pause(250); continue; }
          throw error;
        }
        if (response.status === 429) {
          const retryAfter = Number(payload?.parameters?.retry_after);
          if (attempt === 0 && Number.isInteger(retryAfter) && retryAfter >= 0 && retryAfter <= 1) {
            await pause(retryAfter * 1000);
            continue;
          }
          return { ...channel, subscribed: false, unavailable: true,
            ...(Number.isInteger(retryAfter) && retryAfter >= 0 ? { retry_after: retryAfter } : {}) };
        }
        if (response.status >= 500 && response.status <= 599 && attempt === 0) {
          await pause(250);
          continue;
        }
        if (!response.ok || !payload?.ok) throw new Error("Telegram unavailable");
        const status = payload.result?.status;
        return { ...channel, subscribed: ["creator","administrator","member"].includes(status) || (status === "restricted" && payload.result?.is_member === true) };
      }
      throw new Error("Telegram unavailable");
    } catch { return { ...channel, subscribed: false, unavailable: true }; }
  }));
  const mode = await env.DB.prepare("SELECT value FROM appnest_settings WHERE key='subscription_mode'").first();
  const any = mode?.value === "any";
  const unavailable = checks.some(x => x.unavailable);
  const allowed = !unavailable && (any ? checks.some(x => x.subscribed) : checks.every(x => x.subscribed));
  return { allowed, unavailable, channels: checks };
}
async function logDownload(env, userId, appId, versionId = null) {
  await env.DB.prepare("INSERT INTO appnest_downloads (user_id, app_id, version_id) VALUES (?, ?, ?)").bind(userId, appId, versionId || null).run();
  await env.DB.prepare("UPDATE appnest_referral_attributions SET status='activated',activated_at=COALESCE(activated_at,datetime('now')) WHERE referred_user_id=? AND status='registered'").bind(String(userId)).run();
  await env.DB.prepare("UPDATE appnest_apps SET downloads=downloads+1 WHERE id=?").bind(appId).run();
}


const SHA256_K = new Uint32Array([
0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
]);
export async function validateApkArchive(env,key,size){
  if(!env?.FILES||!Number.isSafeInteger(size)||size<64)return false;
  const tailLength=Math.min(size,65557);
  const tailObject=await env.FILES.get(key,{range:{offset:size-tailLength,length:tailLength}});
  if(!tailObject)return false;
  const tail=new Uint8Array(await tailObject.arrayBuffer());
  const view=new DataView(tail.buffer,tail.byteOffset,tail.byteLength);
  let eocd=-1;
  for(let i=tail.length-22;i>=Math.max(0,tail.length-65557);i--){
    if(view.getUint32(i,true)===0x06054b50){eocd=i;break;}
  }
  if(eocd<0||eocd+22>tail.length)return false;
  if(view.getUint16(eocd+4,true)!==0||view.getUint16(eocd+6,true)!==0)return false;
  const entries=view.getUint16(eocd+10,true),directorySize=view.getUint32(eocd+12,true),directoryOffset=view.getUint32(eocd+16,true);
  if(!entries||entries===0xffff||directorySize===0xffffffff||directoryOffset===0xffffffff||directoryOffset+directorySize>size||directorySize>32*1024*1024)return false;
  const directoryObject=await env.FILES.get(key,{range:{offset:directoryOffset,length:directorySize}});
  if(!directoryObject)return false;
  const directory=new Uint8Array(await directoryObject.arrayBuffer()),dv=new DataView(directory.buffer,directory.byteOffset,directory.byteLength);
  let offset=0,manifest=false,parsed=0;
  while(offset+46<=directory.length&&parsed<entries){
    if(dv.getUint32(offset,true)!==0x02014b50)return false;
    const nameLength=dv.getUint16(offset+28,true),extraLength=dv.getUint16(offset+30,true),commentLength=dv.getUint16(offset+32,true);
    const end=offset+46+nameLength+extraLength+commentLength;
    if(end>directory.length||!nameLength)return false;
    const name=new TextDecoder("utf-8").decode(directory.subarray(offset+46,offset+46+nameLength));
    if(name==="AndroidManifest.xml")manifest=true;
    offset=end;parsed++;
  }
  return manifest&&parsed===entries;
}

async function sha256Readable(stream) {
  const H=new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
  const reader=stream.getReader();let carry=new Uint8Array(0),length=0;
  const rotr=(x,n)=>(x>>>n)|(x<<(32-n));
  function compress(block){
    const w=new Uint32Array(64);
    for(let i=0;i<16;i++){const j=i*4;w[i]=((block[j]<<24)|(block[j+1]<<16)|(block[j+2]<<8)|block[j+3])>>>0;}
    for(let i=16;i<64;i++){const a=w[i-15],b=w[i-2],s0=rotr(a,7)^rotr(a,18)^(a>>>3),s1=rotr(b,17)^rotr(b,19)^(b>>>10);w[i]=(w[i-16]+s0+w[i-7]+s1)>>>0;}
    let [a,b,c,d,e,f,g,h]=H;
    for(let i=0;i<64;i++){const S1=rotr(e,6)^rotr(e,11)^rotr(e,25),ch=(e&f)^(~e&g),t1=(h+S1+ch+SHA256_K[i]+w[i])>>>0,S0=rotr(a,2)^rotr(a,13)^rotr(a,22),maj=(a&b)^(a&c)^(b&c),t2=(S0+maj)>>>0;h=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;}
    H[0]=(H[0]+a)>>>0;H[1]=(H[1]+b)>>>0;H[2]=(H[2]+c)>>>0;H[3]=(H[3]+d)>>>0;H[4]=(H[4]+e)>>>0;H[5]=(H[5]+f)>>>0;H[6]=(H[6]+g)>>>0;H[7]=(H[7]+h)>>>0;
  }
  while(true){const {value,done}=await reader.read();if(done)break;length+=value.length;const merged=new Uint8Array(carry.length+value.length);merged.set(carry);merged.set(value,carry.length);let offset=0;while(offset+64<=merged.length){compress(merged.subarray(offset,offset+64));offset+=64;}carry=merged.slice(offset);}
  const padLength=carry.length<56?64:128,padded=new Uint8Array(padLength);padded.set(carry);padded[carry.length]=0x80;
  const bits=BigInt(length)*8n;for(let i=0;i<8;i++)padded[padLength-1-i]=Number((bits>>BigInt(i*8))&255n);
  for(let i=0;i<padLength;i+=64)compress(padded.subarray(i,i+64));
  return [...H].map(v=>v.toString(16).padStart(8,"0")).join("");
}

function safeJson(value, fallback = {}) { try { return JSON.parse(value || ""); } catch { return fallback; } }
function validHttpUrl(value) { try { const u=new URL(value); return u.protocol==="https:" && !u.username && !u.password; } catch { return false; } }
async function adminSession(request, env) { const a=await adminAuth(request,env); return a.error ? null : a; }
async function createMultipart(env,key,type) {
  return await env.FILES.createMultipartUpload(key,{httpMetadata:{contentType:type}});
}
async function uploadOwner(env,id,userId) {
  return await env.DB.prepare("SELECT * FROM appnest_upload_sessions WHERE id=? AND owner_id=? AND status='open' AND expires_at>?").bind(id,userId,Math.floor(Date.now()/1000)).first();
}
async function mediaObject(env,key) {
  if(typeof key!=="string"||(!key.startsWith("media/")&&!key.startsWith("icons/"))||key.length>200) return null;
  const {results=[]}=await env.DB.prepare("SELECT icon_key,banner_key,screenshots_json FROM appnest_apps WHERE status='published' AND (icon_key=? OR banner_key=? OR instr(screenshots_json,?)>0)").bind(key,key,key).all();
  const referenced=results.some(app=>app.icon_key===key||app.banner_key===key||safeArray(app.screenshots_json).includes(key));
  if(!referenced) return null;
  return await env.FILES.get(key);
}

function isTelegramUserId(value){return /^\d{5,15}$/.test(String(value||""));}
async function ensurePromotionProducts(env){
  const products=[
    ["promo_featured_7","Продвижение · Главная · 7 дней","Поднять приложение в главной подборке APPNEST на 7 дней",100,7],
    ["promo_featured_30","Продвижение · Главная · 30 дней","Поднять приложение в главной подборке APPNEST на 30 дней",300,30],
    ["promo_category_7","Продвижение · Категория · 7 дней","Поднять приложение в категории APPNEST на 7 дней",50,7],
    ["promo_category_30","Продвижение · Категория · 30 дней","Поднять приложение в категории APPNEST на 30 дней",150,30]
  ];
  for(const p of products)await env.DB.prepare("INSERT OR IGNORE INTO appnest_promotion_products(product_key,title,description,price_stars,duration_days,active,updated_at) VALUES(?,?,?,?,?,1,datetime('now'))").bind(...p).run();
}
async function activeProEntitlement(env,userId){
  return await env.DB.prepare("SELECT id,product_key,source,starts_at,ends_at FROM appnest_pro_entitlements WHERE user_id=? AND status='active' AND starts_at<=datetime('now') AND ends_at>=datetime('now') ORDER BY ends_at DESC LIMIT 1").bind(userId).first();
}
async function runAnalyticsAutopilot(env){
  if(!env||!env.DB)return {status:"unconfigured"};
  const settings=await env.DB.prepare("SELECT enabled,last_run_day FROM appnest_autopilot_settings WHERE id=1").first();
  const day=new Date(Date.now()-86400000).toISOString().slice(0,10);
  if(settings&&settings.last_run_day===day)return {status:"already_recorded",day};
  const [downloads,users,active,referrals,campaigns,apps]=await Promise.all([
    env.DB.prepare("SELECT COUNT(*) total FROM appnest_downloads WHERE date(created_at)=?").bind(day).first(),
    env.DB.prepare("SELECT COUNT(*) total FROM users WHERE date(created_at)=?").bind(day).first(),
    env.DB.prepare("SELECT COUNT(DISTINCT user_id) total FROM appnest_downloads WHERE date(created_at)=?").bind(day).first(),
    env.DB.prepare("SELECT COUNT(*) total FROM appnest_referral_attributions WHERE date(created_at)=?").bind(day).first(),
    env.DB.prepare("SELECT SUM(CASE WHEN event_type='impression' THEN 1 ELSE 0 END) impressions,SUM(CASE WHEN event_type='click' THEN 1 ELSE 0 END) clicks FROM appnest_growth_events WHERE event_day=?").bind(day).first(),
    env.DB.prepare("SELECT a.id,a.title,COUNT(d.id) downloads FROM appnest_apps a LEFT JOIN appnest_downloads d ON d.app_id=a.id AND date(d.created_at)=? WHERE a.status='published' GROUP BY a.id,a.title ORDER BY downloads DESC,a.id LIMIT 100").bind(day).all()
  ]);
  await env.DB.prepare("INSERT OR REPLACE INTO appnest_analytics_daily(day,scope_key,downloads,new_users,active_users,referrals,campaign_impressions,campaign_clicks) VALUES(?,?,?,?,?,?,?,?)").bind(day,"all",Number(downloads&&downloads.total||0),Number(users&&users.total||0),Number(active&&active.total||0),Number(referrals&&referrals.total||0),Number(campaigns&&campaigns.impressions||0),Number(campaigns&&campaigns.clicks||0)).run();
  for(const app of (apps.results||[]))await env.DB.prepare("INSERT OR REPLACE INTO appnest_analytics_daily(day,scope_key,app_id,downloads) VALUES(?,?,?,?)").bind(day,"app:"+app.id,app.id,Number(app.downloads||0)).run();
  const trending=(apps.results||[]).filter(x=>Number(x.downloads)>=3).slice(0,3);
  for(const app of trending){
    const key="trending_app:"+day+":"+app.id;
    await env.DB.prepare("INSERT OR IGNORE INTO appnest_autopilot_recommendations(recommendation_key,kind,title,description,priority,metrics_json) VALUES(?,'trending_app',?,?, 'high',?)").bind(key,"Растёт интерес к приложению «"+clean(app.title,100)+"»","За "+day+" приложение скачали "+Number(app.downloads)+" раз. Проверьте карточку и рассмотрите размещение в подборке.",JSON.stringify({app_id:app.id,downloads:Number(app.downloads),day})).run();
  }
  const low=(await env.DB.prepare("SELECT a.id,a.title,COUNT(d.id) downloads FROM appnest_apps a LEFT JOIN appnest_downloads d ON d.app_id=a.id AND d.created_at>=datetime('now','-7 days') WHERE a.status='published' AND a.created_at<=datetime('now','-7 days') GROUP BY a.id,a.title HAVING COUNT(d.id)=0 ORDER BY a.created_at ASC LIMIT 10").all()).results||[];
  for(const app of low){
    const key="low_downloads:"+day+":"+app.id;
    await env.DB.prepare("INSERT OR IGNORE INTO appnest_autopilot_recommendations(recommendation_key,kind,title,description,priority,metrics_json) VALUES(?,'low_downloads',?,?, 'normal',?)").bind(key,"Мало скачиваний: «"+clean(app.title,100)+"»","У приложения не было скачиваний за последние 7 дней. Проверьте описание, иконку и категорию.",JSON.stringify({app_id:app.id,downloads_7d:0,day})).run();
  }
  const weak=(await env.DB.prepare("SELECT id,title,impressions,clicks FROM appnest_growth_campaigns WHERE status='active' AND impressions>=100 AND clicks*100.0/impressions<1 ORDER BY impressions DESC LIMIT 10").all()).results||[];
  for(const campaign of weak){
    const key="campaign_conversion:"+day+":"+campaign.id;
    await env.DB.prepare("INSERT OR IGNORE INTO appnest_autopilot_recommendations(recommendation_key,kind,title,description,priority,metrics_json) VALUES(?,'campaign_conversion',?,?, 'normal',?)").bind(key,"Низкая конверсия кампании «"+clean(campaign.title,100)+"»","Меньше 1% переходов при 100+ показах. Проверьте текст и целевую страницу; автопилот ничего не меняет без подтверждения.",JSON.stringify({campaign_id:campaign.id,impressions:Number(campaign.impressions),clicks:Number(campaign.clicks)})).run();
  }
  if(Number(settings&&settings.enabled)===1)await env.DB.prepare("UPDATE appnest_growth_campaigns SET status='paused',updated_at=datetime('now') WHERE status='active' AND ends_at<datetime('now')").run();
  await env.DB.prepare("UPDATE appnest_autopilot_settings SET last_run_day=?,updated_at=datetime('now') WHERE id=1").bind(day).run();
  return {status:"recorded",day,apps:(apps.results||[]).length,recommendations:trending.length+low.length+weak.length,enabled:Number(settings&&settings.enabled)===1};
}

async function rebuildStarEntitlements(env,userId){
  const payments=(await env.DB.prepare("SELECT id,product_key,paid_at,duration_hours FROM appnest_pro_payments WHERE user_id=? AND status='paid' ORDER BY paid_at,id").bind(userId).all()).results||[];
  await env.DB.prepare("DELETE FROM appnest_pro_entitlements WHERE user_id=? AND source='stars'").bind(userId).run();
  let cursor=null;
  for(const payment of payments){
    const paidAt=String(payment.paid_at||new Date().toISOString().replace("T"," ").slice(0,19));
    const startAt=cursor&&cursor>paidAt?cursor:paidAt;
    const startDate=new Date(startAt.replace(" ","T")+"Z");
    const endAt=new Date(startDate.getTime()+Number(payment.duration_hours)*3600000).toISOString().replace("T"," ").slice(0,19);
    await env.DB.prepare("INSERT INTO appnest_pro_entitlements(user_id,product_key,source,payment_id,status,starts_at,ends_at) VALUES(?,?,'stars',?,'active',?,?)").bind(userId,payment.product_key,payment.id,startAt,endAt).run();
    cursor=endAt;
  }
}

const PRODUCTION_TELEGRAM_WEBHOOK_URL = "https://appnest-api.anas-grow-up-3.workers.dev/api/telegram/webhook";
const PRODUCTION_MINI_APP_URL = "https://appnest-ekd.pages.dev";
function telegramWebhookUrl(env) {
  const configured = clean(env.TELEGRAM_WEBHOOK_URL, 500);
  if (env.APP_ENV === "integration") {
    try {
      const url = new URL(configured);
      return url.protocol === "https:" && url.hostname.startsWith("appnest-integration-api.") && url.pathname === "/api/telegram/webhook" ? url.href : "";
    } catch { return ""; }
  }
  return configured || PRODUCTION_TELEGRAM_WEBHOOK_URL;
}
function miniAppUrl(env) {
  const configured = clean(env.MINI_APP_URL, 500).replace(/\/$/, "");
  if (env.APP_ENV === "integration") {
    try {
      const url = new URL(configured);
      return url.protocol === "https:" && url.hostname.endsWith(".appnest-ekd.pages.dev") && url.hostname !== "appnest-ekd.pages.dev" && url.pathname === "/" ? url.origin : "";
    } catch { return ""; }
  }
  return (configured || PRODUCTION_MINI_APP_URL).replace(/\/$/, "");
}
function apiBaseUrl(env) {
  const configured = clean(env.API_BASE_URL, 500).replace(/\/$/, "");
  if (env.APP_ENV === "integration") {
    try {
      const url = new URL(configured);
      return url.protocol === "https:" && url.hostname.startsWith("appnest-integration-api.") && url.pathname === "/" ? url.origin : "";
    } catch { return ""; }
  }
  return configured || "https://appnest-api.anas-grow-up-3.workers.dev";
}
let telegramWebhookCheckAt = 0;

async function telegramApi(env, method, payload = {}) {
  const response = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/" + method, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) throw new Error("Telegram " + method + " failed: " + (result.description || response.status));
  return result.result;
}
async function telegramWebhookSecret(env) {
  return hex(await hmac(encoder.encode(env.BOT_TOKEN), encoder.encode("APPNEST_TELEGRAM_WEBHOOK_V1")));
}
async function ensureTelegramWebhook(env) {
  if (!env.BOT_TOKEN) return { status: "missing_bot_token" };
  const webhookUrl = telegramWebhookUrl(env);
  if (!webhookUrl) return { status: env.APP_ENV === "integration" ? "missing_integration_webhook_url" : "missing_webhook_url" };
  const secret = await telegramWebhookSecret(env);
  const commandSets = {
    ru: [
      { command: "start", description: "Запустить APPNEST" },
      { command: "apps", description: "Каталог приложений" },
      { command: "open", description: "Открыть каталог" },
      { command: "about", description: "Что такое APPNEST" },
      { command: "support", description: "Помощь и поддержка" },
      { command: "feedback", description: "Отправить отзыв" },
      { command: "language", description: "Сменить язык" },
      { command: "terms", description: "Правила и условия" },
      { command: "help", description: "Список команд" },
      { command: "paysupport", description: "Поддержка платежей" },
      { command: "id", description: "Мой Telegram ID" }
    ],
    tj: [
      { command: "start", description: "Оғози APPNEST" },
      { command: "apps", description: "Каталоги барномаҳо" },
      { command: "open", description: "Кушодани каталог" },
      { command: "about", description: "Дар бораи APPNEST" },
      { command: "support", description: "Ёрӣ ва дастгирӣ" },
      { command: "feedback", description: "Фиристодани пешниҳод" },
      { command: "language", description: "Иваз кардани забон" },
      { command: "terms", description: "Шартҳо ва қоидаҳо" },
      { command: "help", description: "Рӯйхати фармонҳо" },
      { command: "paysupport", description: "Дастгирии пардохт" },
      { command: "id", description: "Telegram ID-и ман" }
    ],
    en: [
      { command: "start", description: "Start APPNEST" },
      { command: "apps", description: "Browse the app catalog" },
      { command: "open", description: "Open the catalog" },
      { command: "about", description: "About APPNEST" },
      { command: "support", description: "Help and support" },
      { command: "feedback", description: "Send feedback" },
      { command: "language", description: "Change language" },
      { command: "terms", description: "Terms and conditions" },
      { command: "help", description: "Show available commands" },
      { command: "paysupport", description: "Payment support" },
      { command: "id", description: "Show my Telegram ID" }
    ]
  };  await telegramApi(env, "setWebhook", {
    url: webhookUrl,
    secret_token: secret,
    allowed_updates: ["message", "callback_query", "pre_checkout_query", "chat_member", "my_chat_member"],
    drop_pending_updates: false,
    max_connections: 40
  });
  await telegramApi(env, "setMyCommands", { commands: commandSets.ru });
  await telegramApi(env, "setMyCommands", { commands: commandSets.tj, language_code: "tj" });
  await telegramApi(env, "setMyCommands", { commands: commandSets.en, language_code: "en" });
  return { status: "configured", url: telegramWebhookUrl(env) };
}
async function telegramSend(env, chatId, text, replyMarkup) {
  const payload = { chat_id: chatId, text, disable_web_page_preview: true };
  if (replyMarkup) payload.reply_markup = replyMarkup;
  return telegramApi(env, "sendMessage", payload);
}
const TELEGRAM_BOT_TEXT = {
  ru: {
    welcome: "Добро пожаловать в APPNEST!\n\nОткрывай каталог, изучай приложения и скачивай APK через защищённую систему.",
    open: "📱 Открыть APPNEST",
    hint: "Нажми кнопку ниже, чтобы открыть каталог APPNEST.",
    language: "Выбери язык:",
    help: "APPNEST — каталог Android-приложений.\n\n/apps — каталог приложений\n/about — информация о проекте\n/support — помощь и поддержка\n/feedback — отправить отзыв\n/language — сменить язык\n/terms — правила и условия\n/id — узнать свой Telegram ID\n/paysupport — поддержка платежей",
    about: "📱 APPNEST — каталог Android-приложений прямо в Telegram. Изучай приложения, смотри версии и обновления, находи полезные инструменты и скачивай APK через защищённую систему. Каталог развивается — новые приложения будут появляться постепенно.",
    support: "🛟 Нужна помощь с APPNEST? Открой мини-приложение → Профиль → Обратная связь. Опиши проблему и укажи, что именно не работает. По вопросам оплаты используй /paysupport. Никогда не отправляй пароли и коды входа.",
    feedback: "💬 Мы хотим сделать APPNEST лучше! Открой мини-приложение → Профиль → Обратная связь и отправь идею, предложение или сообщение об ошибке. Спасибо за помощь проекту!",
    terms: "📄 Правила и условия APPNEST: используй /terms, чтобы прочитать условия цифровых покупок и использования сервиса.",
    paysupport: "Поддержка платежей APPNEST: откройте мини-приложение → Профиль → Обратная связь и укажите дату, сумму в Stars и проблему. Не отправляйте коды входа или пароли.",
    document: "Загрузка APK через чат отключена. Добавляй приложения и файлы через панель администратора APPNEST.",
    paid: "Оплата подтверждена. APPNEST Pro активирован. Спасибо за поддержку проекта! ✨",
    pending: "Платёж получен Telegram, но подтверждение APPNEST ещё обрабатывается. Не оплачивайте повторно; если доступ не появится, используйте /paysupport."
  },
  tj: {
    welcome: "Ба APPNEST хуш омадед!\n\nКаталогро кушоед, барномаҳоро бинед ва APK-ро тавассути низоми муҳофизатшуда зеркашӣ кунед.",
    open: "📱 Кушодани APPNEST",
    hint: "Барои кушодани каталоги APPNEST тугмаи поёнро пахш кунед.",
    language: "Забонро интихоб кунед:",
    help: "APPNEST — каталоги барномаҳои Android.\n\n/apps — каталоги барномаҳо\n/about — маълумот дар бораи лоиҳа\n/support — ёрӣ ва дастгирӣ\n/feedback — фиристодани пешниҳод\n/language — иваз кардани забон\n/terms — шартҳо\n/id — гирифтани Telegram ID\n/paysupport — дастгирии пардохт",
    about: "📱 APPNEST — каталоги барномаҳои Android дар Telegram. Барномаҳоро омӯз, версияҳо ва навсозиҳоро бин ва APK-ро тавассути низоми муҳофизатшуда зеркашӣ кун. Каталог тадриҷан васеъ мешавад.",
    support: "🛟 Ба ёрӣ ниёз дорӣ? Mini App-ро кушо → Профил → Алоқа. Мушкилро шарҳ деҳ. Барои масъалаҳои пардохт /paysupport-ро истифода бар. Парол ё рамзи воридшавиро нафирист.",
    feedback: "💬 Биё APPNEST-ро беҳтар кунем! Mini App-ро кушо → Профил → Алоқа ва фикр, пешниҳод ё хатогиро фирист. Барои кӯмак ба лоиҳа ташаккур!",
    terms: "📄 Шартҳо ва қоидаҳои APPNEST: барои хондани шартҳои хариди рақамӣ ва истифодаи хизматрасонӣ фармони /terms-ро истифода бар.",
    paysupport: "Дастгирии пардохтҳои APPNEST: мини-барномаро кушоед → Профил → Алоқа ва сана, маблағи Stars ва мушкилро нависед. Рамз ё парол нафиристед.",
    document: "Боркунии APK тавассути чат хомӯш аст. Барномаҳо ва файлҳоро аз панели администратори APPNEST илова кунед.",
    paid: "Пардохт тасдиқ шуд. APPNEST Pro фаъол гардид. Барои дастгирии лоиҳа ташаккур! ✨",
    pending: "Telegram пардохтро қабул кард, аммо тасдиқи APPNEST ҳоло коркард мешавад. Такроран пардохт накунед; агар дастрасӣ фаъол нашавад, /paysupport-ро истифода баред."
  },
  en: {
    welcome: "Welcome to APPNEST!\n\nExplore the catalog, discover apps, and download APK files through the protected download system.",
    open: "📱 Open APPNEST",
    hint: "Tap the button below to open the APPNEST catalog.",
    language: "Choose your language:",
    help: "APPNEST is an Android app catalog.\n\n/apps — browse apps\n/about — about the project\n/support — help and support\n/feedback — send feedback\n/language — change language\n/terms — terms and conditions\n/id — show your Telegram ID\n/paysupport — payment support",
    about: "📱 APPNEST is an Android app catalog inside Telegram. Explore apps, check versions and updates, discover useful tools, and download APKs through a protected system. The catalog will keep growing.",
    support: "🛟 Need help with APPNEST? Open the Mini App → Profile → Feedback and describe the issue. For payment questions, use /paysupport. Never share passwords or login codes.",
    feedback: "💬 Help us make APPNEST better! Open the Mini App → Profile → Feedback to send an idea, suggestion, or bug report. Thanks for supporting the project!",
    terms: "📄 APPNEST terms and conditions: use /terms to read the rules for digital purchases and service usage.",
    paysupport: "APPNEST payment support: open the Mini App → Profile → Feedback and include the date, Stars amount and issue. Never share login codes or passwords.",
    document: "APK uploads through chat are disabled. Add apps and files through the APPNEST admin panel.",
    paid: "Payment confirmed. APPNEST Pro is now active. Thank you for supporting the project! ✨",
    pending: "Telegram received the payment, but APPNEST confirmation is still processing. Do not pay again; if access does not appear, use /paysupport."
  }
};
function telegramKeyboard(language, env) {
  const t = TELEGRAM_BOT_TEXT[language] || TELEGRAM_BOT_TEXT.ru;
  const url = miniAppUrl(env);
  return url ? { inline_keyboard: [[{ text: t.open, web_app: { url } }]] } : null;
}
function telegramLanguageKeyboard() {
  return { inline_keyboard: [[
    { text: "🇷🇺 Русский", callback_data: "lang_ru" },
    { text: "🇹🇯 Тоҷикӣ", callback_data: "lang_tj" },
    { text: "🇬🇧 English", callback_data: "lang_en" }
  ]] };
}
async function telegramUserLanguage(env, user) {
  const id = String(user?.id || "");
  if (!/^\\d{1,20}$/.test(id)) return "ru";
  await env.DB.prepare("INSERT INTO users(telegram_id,username,first_name,last_name) VALUES(?,?,?,?) ON CONFLICT(telegram_id) DO UPDATE SET username=excluded.username,first_name=excluded.first_name,last_name=excluded.last_name")
    .bind(id, clean(user.username, 64), clean(user.first_name, 128), clean(user.last_name, 128)).run();
  const row = await env.DB.prepare("SELECT language FROM users WHERE telegram_id=?").bind(id).first();
  return ["ru", "tj", "en"].includes(row?.language) ? row.language : "ru";
}
async function telegramSaveLanguage(env, userId, language) {
  if (!["ru", "tj", "en"].includes(language)) return;
  await env.DB.prepare("UPDATE users SET language=? WHERE telegram_id=?").bind(language, String(userId)).run();
}
async function signedInternalTelegramEvent(env, path, event) {
  const baseUrl = apiBaseUrl(env);
  if (!baseUrl) {
    const response = fail("APPNEST API base URL is not configured", 503);
    return { response, data: { success: false, error: "APPNEST API base URL is not configured" } };
  }
  const body = JSON.stringify(event);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = hex(await hmac(encoder.encode(env.BOT_TOKEN), encoder.encode(timestamp + "." + body)));
  const request = new Request(baseUrl + "/api" + path, {
    method: "POST",
    headers: { "content-type": "application/json", "X-Appnest-Timestamp": timestamp, "X-Appnest-Signature": signature },
    body
  });
  const response = await handle(request, env);
  return { response, data: await response.json().catch(() => ({})) };
}
async function handleTelegramUpdate(request, env) {
  const expected = await telegramWebhookSecret(env);
  const supplied = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
  if (!constantTimeEqual(expected, supplied)) return fail("Unauthorized Telegram webhook", 403);
  const update = await request.json().catch(() => null);
  if (!update || !Number.isSafeInteger(update.update_id)) return fail("Invalid Telegram update", 400);

  if (update.pre_checkout_query) {
    const q = update.pre_checkout_query;
    const forwarded = await signedInternalTelegramEvent(env, "/telegram/payments-precheckout", {
      pre_checkout_query: { id: q.id, from: { id: q.from?.id }, invoice_payload: q.invoice_payload, currency: q.currency, total_amount: q.total_amount }
    });
    const approved = forwarded.response.ok && forwarded.data?.ok === true;
    await telegramApi(env, "answerPreCheckoutQuery", {
      pre_checkout_query_id: q.id,
      ok: approved,
      ...(!approved ? { error_message: "Счёт APPNEST истёк или не совпадает. Создайте новый заказ." } : {})
    });
    return json({ success: true, pre_checkout: approved });
  }

  if (update.message?.successful_payment) {
    const forwarded = await signedInternalTelegramEvent(env, "/telegram/payments-webhook", update);
    const language = await telegramUserLanguage(env, update.message.from);
    const text = forwarded.response.ok && forwarded.data?.success
      ? (forwarded.data?.app_purchase ? "Покупка приложения APPNEST подтверждена ⭐ Теперь приложение доступно в разделе покупок." : forwarded.data?.course ? "Оплата курса APPNEST подтверждена ⭐ Доступ к материалам открыт в каталоге курсов." : forwarded.data?.promotion ? "Оплата продвижения APPNEST подтверждена ⭐ Заявка передана администратору на проверку." : TELEGRAM_BOT_TEXT[language].paid)
      : TELEGRAM_BOT_TEXT[language].pending;
    await telegramSend(env, update.message.chat.id, text);
    if(forwarded.data?.app_purchase&&forwarded.data?.app_id){
      try{
        const app=await env.DB.prepare("SELECT title,created_by FROM appnest_apps WHERE id=?").bind(forwarded.data.app_id).first();
        const developerId=String(app?.created_by||"");
        if(app&&/^\d{5,15}$/.test(developerId)&&developerId!==String(update.message.from.id)){
          await telegramSend(env,Number(developerId),"Твоё приложение «"+app.title+"» купили за "+Number(update.message.successful_payment?.total_amount||0)+" ⭐. Покупка подтверждена сервером. Начисление после комиссии отражено в кабинете разработчика.");
        }
      }catch{console.warn("APPNEST developer purchase notification unavailable");}
    }
    return json({ success: true, payment_forwarded: !!forwarded.data?.success });
  }

  if (update.my_chat_member) {
    const change=update.my_chat_member,chat=change.chat||{},userId=String(chat.id||"");
    if(chat.type==="private"&&/^\d{1,20}$/.test(userId)){
      const status=change.new_chat_member?.status;
      const blocked=["kicked","left"].includes(status)?1:["member","administrator"].includes(status)?0:null;
      if(blocked!==null){
        await env.DB.prepare("INSERT INTO users(telegram_id,first_name) VALUES(?,?) ON CONFLICT(telegram_id) DO NOTHING").bind(userId,"Telegram user").run();
        await env.DB.prepare("INSERT INTO appnest_user_preferences(user_id,telegram_blocked) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET telegram_blocked=excluded.telegram_blocked,updated_at=datetime('now')").bind(userId,blocked).run();
      }
    }
    return json({success:true,bot_access_updated:true});
  }
  if (update.chat_member) {
    const forwarded = await signedInternalTelegramEvent(env, "/telegram/sponsors-webhook", update);
    if (!forwarded.response.ok) throw new Error("Could not process Telegram channel membership update");
    return json({ success: true, membership_forwarded: true });
  }

  if (update.callback_query) {
    const call = update.callback_query;
    if (typeof call.data === "string" && call.data.startsWith("lang_")) {
      const language = call.data.slice(5);
      if (!["ru", "tj", "en"].includes(language)) {
        await telegramApi(env, "answerCallbackQuery", { callback_query_id: call.id, text: "Unknown language" });
        return json({ success: true });
      }
      await telegramSaveLanguage(env, call.from.id, language);
      await telegramApi(env, "answerCallbackQuery", { callback_query_id: call.id });
      const t = TELEGRAM_BOT_TEXT[language];
      await telegramSend(env, call.message.chat.id, t.welcome, telegramKeyboard(language, env));
    }
    return json({ success: true });
  }

  const message = update.message;
  if (!message?.chat?.id || !message.from?.id) return json({ success: true, ignored: true });
  const language = await telegramUserLanguage(env, message.from);
  const t = TELEGRAM_BOT_TEXT[language];
  const raw = typeof message.text === "string" ? message.text.trim() : "";
  const command = raw.split(/\\s+/, 1)[0].split("@", 1)[0].toLowerCase();

  if (command === "/start") {
    await telegramSend(env, message.chat.id, t.welcome, telegramKeyboard(language, env));
  } else if (["/open", "/catalog", "/apps", "/admin", "/addapp", "/editapp", "/deleteapp", "/stats"].includes(command)) {
    await telegramSend(env, message.chat.id, t.hint, telegramKeyboard(language, env));
  } else if (command === "/about") {
    await telegramSend(env, message.chat.id, t.about, telegramKeyboard(language, env));
  } else if (command === "/support") {
    await telegramSend(env, message.chat.id, t.support);
  } else if (command === "/feedback") {
    await telegramSend(env, message.chat.id, t.feedback, telegramKeyboard(language, env));
  } else if (command === "/language") {
    await telegramSend(env, message.chat.id, t.language, telegramLanguageKeyboard());
  } else if (command === "/help") {
    await telegramSend(env, message.chat.id, t.help, telegramKeyboard(language, env));
  } else if(command==="/terms"){
    const termsUrl=env.TERMS_URL||"";
    const text=language==="en"?"APPNEST digital goods terms: paid digital apps are sold only in Telegram Stars (XTR). Access is granted only after the bot receives and verifies successful_payment. Developer earnings are recorded after the platform fee; payouts are not automatic and remain subject to manual processing. Refund and purchase disputes: use /paysupport.":language==="tj"?"Шартҳои APPNEST: барномаҳои рақамӣ танҳо бо Telegram Stars (XTR) фурӯхта мешаванд. Дастрасӣ танҳо баъди тасдиқи successful_payment дода мешавад. Даромади таҳиягар пас аз комиссия ҳисоб мешавад; пардохт автоматӣ нест ва дастӣ баррасӣ мешавад. Барои масъалаи пардохт /paysupport-ро истифода баред.":"Шартҳои APPNEST: цифровые приложения продаются только за Telegram Stars (XTR). Доступ выдаётся только после проверки successful_payment сервером. Доход разработчика учитывается за вычетом комиссии платформы; автоматических выплат пока нет, начисления ожидают ручной обработки. По возвратам и спорам используйте /paysupport.";
    await telegramSend(env,message.chat.id,text+(termsUrl?"\n\n"+termsUrl:""));
  } else if(command==="/paysupport"){
    const text=language==="en"?"APPNEST payment support: open the Mini App → Profile → Feedback and include the purchase ID, app name and approximate payment date. Do not send passwords or card details.":language==="tj"?"Дастгирии пардохти APPNEST: Mini App-ро кушоед → Профил → Бозхӯрд ва ID-и харид, номи барнома ва санаи тахминии пардохтро фиристед. Парол ё маълумоти кортро нафиристед.":"Поддержка платежей APPNEST: открой Mini App → Профиль → Обратная связь и укажи ID покупки, название приложения и примерную дату оплаты. Не отправляй пароли и данные карт.";
    await telegramSend(env,message.chat.id,text);
  } else if (command === "/id") {
    const idText = language === "tj" ? "Telegram ID-и шумо: " : language === "en" ? "Your Telegram ID: " : "Твой Telegram ID: ";
    await telegramSend(env, message.chat.id, idText + String(message.from.id));
  } else if (message.document) {
    await telegramSend(env, message.chat.id, t.document);
  } else if (raw && !raw.startsWith("/")) {
    await telegramSend(env, message.chat.id, t.hint, telegramKeyboard(language, env));
  }
  return json({ success: true });
}

async function handle(request, env) {
  const url = new URL(request.url);
  let path = url.pathname.replace(/^(?:\/api)+(?=\/|$)/, "").replace(/\/+$/, "") || "/";
  const developerRequest=path.startsWith("/developer/");
  if(path==="/developer/apps/catalog")path="/admin/apps/catalog";
  else if(/^\/developer\/apps\/\d+$/.test(path))path=path.replace("/developer/apps/","/admin/apps/");
  else if(path==="/developer/uploads")path="/admin/uploads";
  else if(path.startsWith("/developer/uploads/"))path=path.replace("/developer/uploads/","/admin/uploads/");
  const method = request.method;
  if (method === "OPTIONS") return new Response(null, { status: 204, headers: { "access-control-allow-methods": "GET,POST,PUT,DELETE,PATCH,OPTIONS", "access-control-allow-headers": "Content-Type,X-Telegram-Init-Data,Authorization", "access-control-allow-credentials": "true", "access-control-max-age": "86400" } });
  if(path==="/ton-connect-icon.png"&&method==="GET"){
    const bytes=Uint8Array.from(atob(TON_CONNECT_ICON_PNG_BASE64),character=>character.charCodeAt(0));
    return new Response(bytes,{headers:{"content-type":"image/png","cache-control":"public,max-age=86400"}});
  }
  if(path==="/ton-connect-manifest.json"&&method==="GET"){
    const appUrl=clean(env.TON_CONNECT_APP_URL||env.MINI_APP_URL||env.ALLOWED_ORIGIN||env.ALLOWED_ORIGINS||PRODUCTION_MINI_APP_URL,300).split(",")[0].trim().replace(/\/$/,"");
    let validUrl=miniAppUrl(env);
    try{const parsed=new URL(appUrl);if(parsed.protocol==="https:")validUrl=parsed.origin;}catch{}
    const apiOrigin=new URL(request.url).origin;
    return json({url:validUrl,name:"APPNEST",iconUrl:apiOrigin+"/api/ton-connect-icon.png"},200,{"cache-control":"public,max-age=3600"});
  }
  if (!env.DB) return fail("D1 binding DB не настроен", 503);
  if (path === "/telegram/webhook" && method === "POST") return handleTelegramUpdate(request, env);
  if (path === "/health" && method === "GET") {
    const checks = { d1: false, r2: false };
    try {
      const probe = await env.DB.prepare("SELECT 1 AS ok").first();
      checks.d1 = Number(probe?.ok) === 1;
    } catch {}
    try {
      if (env.FILES && typeof env.FILES.list === "function") {
        await env.FILES.list({ limit: 1 });
        checks.r2 = true;
      }
    } catch {}
    const healthy = checks.d1 && checks.r2;
    return json({ success: healthy, service: "APPNEST API", status: healthy ? "online" : "degraded", storage: checks.r2, checks, features: { admin_telegram_login: true, admin_recovery: true, telegram_webhook: true, page_analytics: true } }, healthy ? 200 : 503);
  }
  if (path === "/analytics/visit" && method === "POST") {
    const body = await readJson(request);
    const visitor = clean(body.visitor_key, 64), session = clean(body.session_key, 64), page = clean(body.page_key, 24);
    if (!/^[a-f0-9]{32,64}$/i.test(visitor) || !/^[a-f0-9]{32,64}$/i.test(session) || !["home","catalog","details","courses","profile","favorites","admin"].includes(page)) return fail("Некорректное событие посещения", 400);
    await env.DB.prepare("INSERT OR IGNORE INTO appnest_page_visits(visitor_key,session_key,page_key,visit_day) VALUES(?,?,?,date('now'))").bind(visitor.toLowerCase(),session.toLowerCase(),page).run();
    return json({success:true});
  }
  if(path==="/telegram/payments-precheckout"&&method==="POST"){
    if(!env.BOT_TOKEN)return fail("Bot authentication is not configured",503);
    const timestamp=request.headers.get("X-Appnest-Timestamp")||"",signature=request.headers.get("X-Appnest-Signature")||"",ts=Number(timestamp),now=Math.floor(Date.now()/1000);
    if(!/^\d{10}$/.test(timestamp)||!Number.isInteger(ts)||Math.abs(now-ts)>300)return fail("Expired payment event signature",401);
    const body=await request.text();if(encoder.encode(body).byteLength>MAX_JSON)return fail("Event too large",413);
    const expected=hex(await hmac(encoder.encode(env.BOT_TOKEN),encoder.encode(timestamp+"."+body)));
    if(!/^[a-f0-9]{64}$/i.test(signature)||!constantTimeEqual(signature.toLowerCase(),expected))return fail("Unauthorized payment event",403);
    const event=safeJson(body,null),q=event&&event.pre_checkout_query,payload=clean(q&&q.invoice_payload,128),tgId=String(q&&q.from&&q.from.id||"");
    if(!q||!q.id||!isTelegramUserId(tgId)||q.currency!=="XTR")return json({ok:false,reason:"invalid_checkout"});
    const order=await env.DB.prepare("SELECT id FROM appnest_pro_payments WHERE invoice_payload=? AND user_id=? AND currency='XTR' AND amount_stars=? AND status='pending' AND created_at>=datetime('now','-30 minutes')").bind(payload,tgId,Number(q.total_amount)).first();
    const appPurchase=order?null:await env.DB.prepare("SELECT id FROM appnest_app_purchases WHERE invoice_payload=? AND user_id=? AND currency='XTR' AND amount_stars=? AND status='pending' AND created_at>=datetime('now','-30 minutes')").bind(payload,tgId,Number(q.total_amount)).first();
    const promotionOrder=order||appPurchase?null:await env.DB.prepare("SELECT id FROM appnest_promotion_payments WHERE invoice_payload=? AND user_id=? AND currency='XTR' AND amount_stars=? AND status='pending' AND created_at>=datetime('now','-30 minutes')").bind(payload,tgId,Number(q.total_amount)).first();
    const courseOrder=order||appPurchase||promotionOrder?null:await env.DB.prepare("SELECT id FROM appnest_course_payments WHERE invoice_payload=? AND user_id=? AND currency='XTR' AND amount_stars=? AND status='pending' AND created_at>=datetime('now','-30 minutes')").bind(payload,tgId,Number(q.total_amount)).first();
    const valid=!!(order||appPurchase||promotionOrder||courseOrder);
    return json({ok:valid,reason:valid?"ready":"order_not_found_or_expired"});
  }
  if(path==="/telegram/payments-webhook"&&method==="POST"){
    if(!env.BOT_TOKEN)return fail("Bot authentication is not configured",503);
    const timestamp=request.headers.get("X-Appnest-Timestamp")||"",signature=request.headers.get("X-Appnest-Signature")||"",ts=Number(timestamp),now=Math.floor(Date.now()/1000);
    if(!/^\d{10}$/.test(timestamp)||!Number.isInteger(ts)||Math.abs(now-ts)>300)return fail("Expired payment event signature",401);
    const body=await request.text();if(encoder.encode(body).byteLength>MAX_JSON)return fail("Event too large",413);
    const expected=hex(await hmac(encoder.encode(env.BOT_TOKEN),encoder.encode(timestamp+"."+body)));
    if(!/^[a-f0-9]{64}$/i.test(signature)||!constantTimeEqual(signature.toLowerCase(),expected))return fail("Unauthorized payment event",403);
    const event=safeJson(body,null),message=event&&event.message,payment=message&&message.successful_payment,tgId=String(message&&message.from&&message.from.id||"");
    if(!event||!Number.isSafeInteger(event.update_id)||!payment||!isTelegramUserId(tgId)||payment.currency!=="XTR"||!payment.telegram_payment_charge_id)return fail("Invalid successful payment update",400);
    const seen=await env.DB.prepare("SELECT update_id FROM appnest_payment_webhook_updates WHERE update_id=?").bind(event.update_id).first();
    if(seen)return json({success:true,duplicate:true});
    const order=await env.DB.prepare("SELECT id,user_id,amount_stars,status FROM appnest_pro_payments WHERE invoice_payload=?").bind(clean(payment.invoice_payload,128)).first();
    if(!order){
      const courseOrder=await env.DB.prepare("SELECT id,enrollment_id,course_id,user_id,amount_stars,status,telegram_charge_id FROM appnest_course_payments WHERE invoice_payload=?").bind(clean(payment.invoice_payload,128)).first();
      if(courseOrder){
        if(String(courseOrder.user_id)!==tgId||Number(courseOrder.amount_stars)!==Number(payment.total_amount))return fail("Course payment does not match an APPNEST order",409);
        const alreadyPaid=courseOrder.status==="paid"&&courseOrder.telegram_charge_id===String(payment.telegram_payment_charge_id);
        if(courseOrder.status==="paid"&&!alreadyPaid)return fail("Course payment receipt does not match",409);
        if(courseOrder.status!=="pending"&&!alreadyPaid)return fail("Course payment order is not pending",409);
        if(!alreadyPaid){
          const claimed=await env.DB.prepare("UPDATE appnest_course_payments SET status='paid',telegram_charge_id=?,provider_charge_id=?,paid_at=datetime('now') WHERE id=? AND user_id=? AND status='pending' AND amount_stars=?")
            .bind(String(payment.telegram_payment_charge_id),clean(payment.provider_payment_charge_id,200),courseOrder.id,tgId,Number(payment.total_amount)).run();
          if(!claimed.meta?.changes)return fail("Course payment was already processed or does not match",409);
        }
        await env.DB.prepare("UPDATE appnest_course_enrollments SET status='active',payment_status='paid',reviewed_by=NULL,updated_at=datetime('now') WHERE id=? AND user_id=?")
          .bind(courseOrder.enrollment_id,tgId).run();
        const courseOwner=await env.DB.prepare("SELECT created_by FROM appnest_courses WHERE id=?").bind(courseOrder.course_id).first();
        const commission=await env.DB.prepare("SELECT commission_percent FROM appnest_course_monetization_settings WHERE id=1").first();
        const percent=Math.max(0,Math.min(50,Number(commission?.commission_percent??15)));
        const gross=Number(payment.total_amount),fee=Math.min(gross,Math.round(gross*percent/100)),net=gross-fee;
        if(courseOwner?.created_by){
          await env.DB.prepare("INSERT OR IGNORE INTO appnest_course_creator_ledger(payment_id,course_id,creator_id,gross_stars,platform_fee_stars,creator_net_stars) VALUES(?,?,?,?,?,?)")
            .bind(courseOrder.id,courseOrder.course_id,String(courseOwner.created_by),gross,fee,net).run();
          await env.DB.prepare("INSERT OR IGNORE INTO appnest_platform_fee_ledger(source_type,source_id,creator_id,gross_stars,platform_fee_stars) VALUES('course',?,?,?,?)")
            .bind(courseOrder.id,String(courseOwner.created_by),gross,fee).run();
        }
        await env.DB.prepare("INSERT OR IGNORE INTO appnest_payment_webhook_updates(update_id) VALUES(?)").bind(event.update_id).run();
        await notifyUser(env,tgId,"course","Оплата курса подтверждена","Оплата курса подтверждена. Доступ к материалам открыт.","course",courseOrder.course_id);
        const invite=await createCourseInvite(env,courseOrder.enrollment_id,tgId);
        await audit(env,tgId,"course.stars.success",String(courseOrder.course_id),String(payment.total_amount)+" XTR; creator net "+net);
        return json({success:true,activated:true,course:true,invite_url:invite.invite_url||null,invite_required:invite.required===true});
      }
      const appOrder=await env.DB.prepare("SELECT id,app_id,user_id,amount_stars,platform_fee_stars,status,telegram_charge_id FROM appnest_app_purchases WHERE invoice_payload=?").bind(clean(payment.invoice_payload,128)).first();
      if(appOrder){
        const chargeId=clean(payment.telegram_payment_charge_id,200);
        if(payment.currency!=="XTR"||!chargeId||String(appOrder.user_id)!==tgId||Number(appOrder.amount_stars)!==Number(payment.total_amount))return fail("Paid app receipt does not match the order",409);
        const sameReceipt=appOrder.status==="paid"&&appOrder.telegram_charge_id===chargeId;
        if(appOrder.status==="paid"&&!sameReceipt)return fail("Paid app charge ID does not match",409);
        if(!["pending","cancelled"].includes(appOrder.status)&&!sameReceipt)return fail("Paid app order is not pending",409);
        if(!sameReceipt){
          const claimed=await env.DB.prepare("UPDATE appnest_app_purchases SET status='paid',telegram_charge_id=?,provider_charge_id=?,paid_at=datetime('now') WHERE id=? AND user_id=? AND status IN ('pending','cancelled') AND amount_stars=?").bind(chargeId,clean(payment.provider_payment_charge_id,200),appOrder.id,tgId,Number(payment.total_amount)).run();
          if(!claimed.meta?.changes)return fail("Paid app order was already processed",409);
        }
        await env.DB.prepare("INSERT OR IGNORE INTO appnest_payment_webhook_updates(update_id) VALUES(?)").bind(event.update_id).run();
        const purchasedApp=await env.DB.prepare("SELECT title,created_by FROM appnest_apps WHERE id=?").bind(appOrder.app_id).first();
        await env.DB.prepare("INSERT OR IGNORE INTO appnest_platform_fee_ledger(source_type,source_id,creator_id,gross_stars,platform_fee_stars) VALUES('app',?,?,?,?)")
          .bind(appOrder.id,String(purchasedApp?.created_by||""),Number(appOrder.amount_stars),Number(appOrder.platform_fee_stars||0)).run();
        await notifyUser(env,tgId,"purchase","Покупка подтверждена","Покупка приложения «"+clean(purchasedApp?.title,100)+"» подтверждена. Теперь оно доступно в разделе покупок.","app",appOrder.app_id);
        await audit(env,tgId,"app.purchase.success",String(appOrder.app_id),String(payment.total_amount)+" XTR");
        return json({success:true,activated:true,app_purchase:true,app_id:appOrder.app_id});
      }
      const promoOrder=await env.DB.prepare("SELECT id,promotion_id,user_id,amount_stars,status,telegram_charge_id FROM appnest_promotion_payments WHERE invoice_payload=?").bind(clean(payment.invoice_payload,128)).first();
      if(!promoOrder||String(promoOrder.user_id)!==tgId||Number(promoOrder.amount_stars)!==Number(payment.total_amount))return fail("Payment does not match an APPNEST order",409);
      const alreadyPaid=promoOrder.status==="paid"&&promoOrder.telegram_charge_id===String(payment.telegram_payment_charge_id);
      if(promoOrder.status==="paid"&&!alreadyPaid)return fail("Payment charge ID does not match the stored receipt",409);
      if(promoOrder.status!=="pending"&&!alreadyPaid)return fail("Promotion payment order is not pending",409);
      if(!alreadyPaid){
        const claimed=await env.DB.prepare("UPDATE appnest_promotion_payments SET status='paid',telegram_charge_id=?,provider_charge_id=?,paid_at=datetime('now') WHERE id=? AND user_id=? AND status='pending' AND amount_stars=?")
          .bind(String(payment.telegram_payment_charge_id),clean(payment.provider_payment_charge_id,200),promoOrder.id,tgId,Number(payment.total_amount)).run();
        if(!claimed.meta?.changes)return fail("Promotion payment was already processed or does not match",409);
      }
      const promotion=await env.DB.prepare("SELECT id,owner_id FROM appnest_app_promotions WHERE id=?").bind(promoOrder.promotion_id).first();
      if(!promotion||String(promotion.owner_id)!==tgId)return fail("Promotion order does not belong to this user",409);
      await env.DB.prepare("UPDATE appnest_app_promotions SET payment_status='paid',updated_at=datetime('now') WHERE id=? AND owner_id=?").bind(promoOrder.promotion_id,tgId).run();
      await env.DB.prepare("INSERT OR IGNORE INTO appnest_payment_webhook_updates(update_id) VALUES(?)").bind(event.update_id).run();
      await audit(env,tgId,"promotion.stars.success",String(promoOrder.promotion_id),String(payment.total_amount)+" XTR");
      return json({success:true,activated:true,promotion:true,awaiting_admin_approval:true});
    }
    if(String(order.user_id)!==tgId||Number(order.amount_stars)!==Number(payment.total_amount))return fail("Payment does not match an APPNEST order",409);
    const prior=await env.DB.prepare("SELECT id,status,telegram_charge_id FROM appnest_pro_payments WHERE id=?").bind(order.id).first();
    const alreadyPaid=prior&&prior.status==="paid"&&prior.telegram_charge_id===String(payment.telegram_payment_charge_id);
    if(prior&&prior.status==="paid"&&!alreadyPaid)return fail("Payment charge ID does not match the stored receipt",409);
    if(!prior||(!alreadyPaid&&prior.status!=="pending"))return fail("Payment order is not pending",409);
    if(alreadyPaid){
      const entitlement=await env.DB.prepare("SELECT id FROM appnest_pro_entitlements WHERE payment_id=?").bind(order.id).first();
      if(entitlement){await env.DB.prepare("INSERT OR IGNORE INTO appnest_payment_webhook_updates(update_id) VALUES(?)").bind(event.update_id).run();return json({success:true,duplicate:true});}
    }else{
      const claimed=await env.DB.prepare("UPDATE appnest_pro_payments SET status='paid',telegram_charge_id=?,provider_charge_id=?,paid_at=datetime('now') WHERE id=? AND user_id=? AND status='pending' AND amount_stars=?")
        .bind(String(payment.telegram_payment_charge_id),clean(payment.provider_payment_charge_id,200),order.id,tgId,Number(payment.total_amount)).run();
      if(!claimed.meta||!claimed.meta.changes)return fail("Payment was already processed or does not match",409);
    }
    const product=await env.DB.prepare("SELECT duration_hours FROM appnest_pro_products WHERE product_key=(SELECT product_key FROM appnest_pro_payments WHERE id=?)").bind(order.id).first();
    if(!product)return fail("Payment product is unavailable",409);
    const nowIso=new Date().toISOString().replace("T"," ").slice(0,19);
    const current=await env.DB.prepare("SELECT MAX(ends_at) ends_at FROM appnest_pro_entitlements WHERE user_id=? AND status='active'").bind(tgId).first();
    const startAt=current&&current.ends_at&&current.ends_at>nowIso?current.ends_at:nowIso;
    const startDate=new Date(startAt.replace(" ","T")+"Z"),endDate=new Date(startDate.getTime()+Number(product.duration_hours)*3600000);
    await env.DB.prepare("INSERT INTO appnest_pro_entitlements(user_id,product_key,source,payment_id,status,starts_at,ends_at) VALUES(?,(SELECT product_key FROM appnest_pro_payments WHERE id=?),'stars',?,'active',?,?)")
      .bind(tgId,order.id,order.id,startAt,endDate.toISOString().replace("T"," ").slice(0,19)).run();
    await env.DB.prepare("INSERT OR IGNORE INTO appnest_payment_webhook_updates(update_id) VALUES(?)").bind(event.update_id).run();
    await notifyUser(env,tgId,"purchase","APPNEST Pro активирован","Платёж Telegram Stars подтверждён. Подписка APPNEST Pro активирована.","pro",order.id);
    await audit(env,tgId,"payment.stars.success",String(order.id),String(payment.total_amount)+" XTR");
    return json({success:true,activated:true});
  }
  // Authenticated membership event forwarder from the existing Python long-polling bot.
  // The HMAC is derived from BOT_TOKEN, so no additional secret needs to be distributed.
  if(path==="/telegram/sponsors-webhook"&&method==="POST"){
    if(!env.BOT_TOKEN)return fail("Bot authentication is not configured",503);
    const timestamp=request.headers.get("X-Appnest-Timestamp")||"";
    const signature=request.headers.get("X-Appnest-Signature")||"";
    const timestampNumber=Number(timestamp);
    const now=Math.floor(Date.now()/1000);
    if(!/^\d{10}$/.test(timestamp)||!Number.isInteger(timestampNumber)||Math.abs(now-timestampNumber)>300)return fail("Expired event signature",401);
    const body=await request.text();
    if(encoder.encode(body).byteLength>MAX_JSON)return fail("Event too large",413);
    const expected=hex(await hmac(encoder.encode(env.BOT_TOKEN),encoder.encode(timestamp+"."+body)));
    if(!/^[a-f0-9]{64}$/i.test(signature)||!constantTimeEqual(signature.toLowerCase(),expected))return fail("Unauthorized bot event",403);
    const update=await (async()=>{try{return JSON.parse(body);}catch{return null;}})();
    if(!update||!Number.isSafeInteger(update.update_id))return fail("Invalid Telegram update",400);
    const dedupe=await env.DB.prepare("INSERT OR IGNORE INTO appnest_sponsor_webhook_updates(update_id) VALUES(?)").bind(update.update_id).run();
    if(!dedupe.meta?.changes)return json({success:true,duplicate:true});
    const change=update.chat_member;
    if(change?.new_chat_member?.user?.id){
      const member=change.new_chat_member,telegramUser=String(member.user.id),chatId=String(change.chat?.id);
      const joined=["creator","administrator","member"].includes(member.status)||(member.status==="restricted"&&member.is_member===true);
      const left=["left","kicked"].includes(member.status);
      if(joined&&change.invite_link?.invite_link){
        const invite=change.invite_link.invite_link;
        const mapped=await env.DB.prepare("SELECT i.campaign_id,i.user_id,c.channel_id FROM appnest_sponsor_invites i JOIN appnest_sponsor_campaigns c ON c.id=i.campaign_id WHERE i.invite_url=?").bind(invite).first();
        if(mapped&&chatId===String(mapped.channel_id)&&telegramUser===String(mapped.user_id)){
          await env.DB.prepare("INSERT INTO appnest_sponsor_members(campaign_id,user_id,invite_url,status) VALUES(?,?,?,'joined') ON CONFLICT(campaign_id,user_id) DO UPDATE SET invite_url=excluded.invite_url,status='joined',left_at=NULL").bind(mapped.campaign_id,telegramUser,invite).run();
        }
      }else if(left){
        await env.DB.prepare("UPDATE appnest_sponsor_members SET status='left',left_at=datetime('now') WHERE user_id=? AND campaign_id IN (SELECT id FROM appnest_sponsor_campaigns WHERE channel_id=?)").bind(telegramUser,chatId).run();
      }
    }
    return json({success:true});
  }

  const authResponse=await authEndpoint(request,env,path,method);
  if(authResponse)return authResponse;
  if (path === "/categories" && method === "GET") { const {results=[]}=await env.DB.prepare("SELECT slug,title,icon FROM appnest_categories ORDER BY sort_order,title").all(); return json({success:true,categories:results}); }
  if (path === "/apps" && method === "GET") {
    const category = clean(url.searchParams.get("category"), 80);
    const query = clean(url.searchParams.get("q"), 100);
    let sql = "SELECT id,title,description,developer,category,version,version_code,min_android,size_bytes,icon_key,banner_key,screenshots_json,downloads,created_at,updated_at,platforms_json,ios_url,ios_version,web_url,web_version,distribution_mode,price_stars, CASE WHEN EXISTS(SELECT 1 FROM appnest_app_promotions p WHERE p.app_id=appnest_apps.id AND p.status='approved' AND p.payment_status='paid' AND p.starts_at<=datetime('now') AND p.ends_at>=datetime('now')) OR EXISTS(SELECT 1 FROM appnest_creator_reward_submissions r WHERE r.app_id=appnest_apps.id AND r.status='approved' AND r.starts_at<=datetime('now') AND r.ends_at>=datetime('now')) THEN 1 ELSE 0 END AS is_promoted, EXISTS(SELECT 1 FROM appnest_manual_promotions mp WHERE mp.app_id=appnest_apps.id AND mp.active=1 AND mp.starts_at<=datetime('now') AND mp.ends_at>=datetime('now')) AS is_manually_promoted, COALESCE((SELECT MAX(mp.priority) FROM appnest_manual_promotions mp WHERE mp.app_id=appnest_apps.id AND mp.active=1 AND mp.starts_at<=datetime('now') AND mp.ends_at>=datetime('now')),0) AS manual_priority, COALESCE((SELECT mp.placement FROM appnest_manual_promotions mp WHERE mp.app_id=appnest_apps.id AND mp.active=1 AND mp.starts_at<=datetime('now') AND mp.ends_at>=datetime('now') ORDER BY mp.priority DESC,mp.id DESC LIMIT 1),'') AS manual_placement, COALESCE((SELECT p.placement FROM appnest_app_promotions p WHERE p.app_id=appnest_apps.id AND p.status='approved' AND p.payment_status='paid' AND p.starts_at<=datetime('now') AND p.ends_at>=datetime('now') ORDER BY CASE p.placement WHEN 'featured' THEN 0 ELSE 1 END LIMIT 1),(SELECT r.reward_placement FROM appnest_creator_reward_submissions r WHERE r.app_id=appnest_apps.id AND r.status='approved' AND r.starts_at<=datetime('now') AND r.ends_at>=datetime('now') ORDER BY CASE r.reward_placement WHEN 'featured' THEN 0 ELSE 1 END LIMIT 1)) AS promotion_placement FROM appnest_apps WHERE status='published'";
    const args = [];
    if (category) { sql += " AND category=?"; args.push(category); }
    if (query) { sql += " AND (title LIKE ? OR description LIKE ? OR developer LIKE ?)"; args.push("%"+query+"%","%"+query+"%","%"+query+"%"); }
    sql += category ? " ORDER BY CASE WHEN is_manually_promoted=1 THEN 0 ELSE 1 END, manual_priority DESC, CASE promotion_placement WHEN 'featured' THEN 0 WHEN 'category_top' THEN 1 ELSE 2 END, created_at DESC LIMIT 100" : " ORDER BY CASE WHEN is_manually_promoted=1 THEN 0 ELSE 1 END, manual_priority DESC, CASE promotion_placement WHEN 'featured' THEN 0 ELSE 1 END, created_at DESC LIMIT 100";
    const { results = [] } = await env.DB.prepare(sql).bind(...args).all();
    return json({ success: true, apps: results.map(a => ({ ...a, platforms: safeArray(a.platforms_json).filter(p=>["android","ios","web"].includes(p)), size: a.size_bytes ? (a.size_bytes / 1048576).toFixed(1) + " MB" : null, icon_url: a.icon_key ? "/api/media/" + encodeURIComponent(a.icon_key) : null, banner_url: a.banner_key ? "/api/media/" + encodeURIComponent(a.banner_key) : null, screenshots: safeArray(a.screenshots_json).map(key=>"/api/media/"+encodeURIComponent(key)) })) });
  }
  if (path.startsWith("/download/") && method === "GET") {
    const token=path.split("/")[2];
    if(!/^[a-f0-9]{64}$/.test(token)||!env.FILES) return fail("Ссылка на скачивание недействительна",404);
    const tokenHash=hex(await crypto.subtle.digest("SHA-256",encoder.encode(token)));
    const ticket=await env.DB.prepare("SELECT user_id,app_id,version_id FROM appnest_download_tokens WHERE token_hash=? AND used_at IS NULL AND expires_at>?").bind(tokenHash,Math.floor(Date.now()/1000)).first();
    if(!ticket) return fail("Ссылка истекла или уже использована",410);
    const consumed=await env.DB.prepare("UPDATE appnest_download_tokens SET used_at=datetime('now') WHERE token_hash=? AND used_at IS NULL AND expires_at>?").bind(tokenHash,Math.floor(Date.now()/1000)).run();
    if(!consumed.meta?.changes) return fail("Ссылка уже использована",410);
    const app=await env.DB.prepare("SELECT a.id,COALESCE(v.apk_key,a.apk_key) apk_key,a.distribution_mode FROM appnest_apps a LEFT JOIN appnest_app_versions v ON v.id=? AND v.app_id=a.id WHERE a.id=? AND a.status='published'").bind(ticket.version_id||null,ticket.app_id).first();
    if(!app) return fail("Приложение не найдено",404);
    if(app.distribution_mode==="paid"){const owned=await env.DB.prepare("SELECT id FROM appnest_app_purchases WHERE app_id=? AND user_id=? AND status='paid' LIMIT 1").bind(ticket.app_id,ticket.user_id).first();if(!owned)return fail("Покупка не подтверждена или доступ отозван",402);}
    const object=await env.FILES.get(app.apk_key);
    if(!object) return fail("APK-файл временно недоступен",404);
    await logDownload(env,ticket.user_id,ticket.app_id,ticket.version_id);
    return new Response(object.body,{headers:{"content-type":"application/vnd.android.package-archive","content-disposition":`attachment; filename="app-${app.id}.apk"`,"content-length":String(object.size),"x-content-type-options":"nosniff","cache-control":"private, no-store","etag":object.httpEtag||""}});
  }
  if (path.startsWith("/media/") && method === "GET") {
    if (!env.FILES) return fail("R2 binding FILES не настроен", 503);
    const key = decodeURIComponent(path.slice(7));
    const object = await mediaObject(env,key);
    if (!object) return fail("Файл не найден", 404);
    return new Response(object.body, { headers: { "content-type": object.httpMetadata?.contentType || "application/octet-stream", "cache-control": "public, max-age=300", "x-content-type-options": "nosniff" } });
  }
  const session = await auth(request, env);
  if (session.error) return session.error;
  const userId = session.user.id;
  if(path.startsWith("/apps/")&&path.endsWith("/purchase-cancel")&&method==="POST"){
    const appId=Number(path.split("/")[2]);
    const changed=await env.DB.prepare("UPDATE appnest_app_purchases SET status='cancelled' WHERE app_id=? AND user_id=? AND status='pending' AND created_at>=datetime('now','-30 minutes')").bind(appId,userId).run();
    return json({success:true,cancelled:Number(changed.meta?.changes||0)>0});
  }
  if(path.startsWith("/apps/")&&path.endsWith("/purchase-status")&&method==="GET"){
    const appId=Number(path.split("/")[2]);
    const purchase=await env.DB.prepare("SELECT id,amount_stars,status,paid_at,refunded_at FROM appnest_app_purchases WHERE app_id=? AND user_id=? ORDER BY id DESC LIMIT 1").bind(appId,userId).first();
    return json({success:true,owned:purchase?.status==="paid",purchase:purchase||null});
  }
  if(path==="/purchases"&&method==="GET"){
    const {results=[]}=await env.DB.prepare("SELECT p.id,p.app_id,a.title,p.amount_stars,p.currency,p.status,p.created_at,p.paid_at,p.refunded_at FROM appnest_app_purchases p JOIN appnest_apps a ON a.id=p.app_id WHERE p.user_id=? ORDER BY p.id DESC LIMIT 100").bind(userId).all();
    return json({success:true,purchases:results});
  }
  if(path==="/developer/ton-wallet"&&method==="GET"){
    const wallet=await env.DB.prepare("SELECT wallet_address,network,verified_at,updated_at FROM appnest_creator_ton_wallets WHERE creator_id=?").bind(String(userId)).first();
    const settings=await env.DB.prepare("SELECT network,min_payout_stars,hold_days,enabled FROM appnest_ton_payout_settings WHERE id=1").first();
    return json({success:true,wallet:wallet||null,payout_settings:{network:settings?.network||"testnet",min_payout_stars:Number(settings?.min_payout_stars||100),hold_days:Number(settings?.hold_days??7),automatic_enabled:settings?.enabled===1&&env.TON_PAYOUT_ENABLED==="true"}});
  }
  if(path==="/developer/ton-wallet/challenge"&&method==="POST"){
    const challengeId=crypto.randomUUID(),payload=hex(crypto.getRandomValues(new Uint8Array(24))),expires=Math.floor(Date.now()/1000)+600;
    await env.DB.prepare("INSERT INTO appnest_ton_wallet_challenges(challenge_id,creator_id,payload,expires_at) VALUES(?,?,?,?)").bind(challengeId,String(userId),payload,expires).run();
    const network=String(env.TON_PAYOUT_NETWORK||"testnet")==="mainnet"?"-239":"-3";
    return json({success:true,challenge_id:challengeId,payload,expires_at:expires,network});
  }
  if(path==="/developer/ton-wallet/verify"&&method==="POST"){
    const b=await readJson(request),challengeId=clean(b.challenge_id,80);
    const challenge=await env.DB.prepare("SELECT challenge_id,payload,expires_at,consumed_at FROM appnest_ton_wallet_challenges WHERE challenge_id=? AND creator_id=?").bind(challengeId,String(userId)).first();
    if(!challenge||challenge.consumed_at||Number(challenge.expires_at)<=Math.floor(Date.now()/1000))return fail("Запрос подтверждения TON-кошелька истёк. Начни подключение заново.",409);
    const verified=await verifyTonWalletProof(env,b,challenge);
    if(!verified.ok)return fail("Не удалось подтвердить TON-кошелёк: "+verified.reason,400);
    const network=verified.network==="-239"?"mainnet":"testnet";
    if(network!==String(env.TON_PAYOUT_NETWORK||"testnet"))return fail("Кошелёк подключён к другой сети. Выбери "+String(env.TON_PAYOUT_NETWORK||"testnet")+".",409);
    try{
      const results=await env.DB.batch([
        env.DB.prepare("UPDATE appnest_ton_wallet_challenges SET consumed_at=datetime('now') WHERE challenge_id=? AND creator_id=? AND consumed_at IS NULL AND expires_at>?").bind(challengeId,String(userId),Math.floor(Date.now()/1000)),
        env.DB.prepare("INSERT INTO appnest_creator_ton_wallets(creator_id,wallet_address,wallet_address_raw,network,public_key_hex,proof_domain) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM appnest_ton_wallet_challenges WHERE challenge_id=? AND creator_id=? AND consumed_at IS NOT NULL) ON CONFLICT(creator_id) DO UPDATE SET wallet_address=excluded.wallet_address,wallet_address_raw=excluded.wallet_address_raw,network=excluded.network,public_key_hex=excluded.public_key_hex,proof_domain=excluded.proof_domain,verified_at=datetime('now'),updated_at=datetime('now')")
          .bind(String(userId),verified.address,verified.address_raw,network,verified.public_key,verified.domain,challengeId,String(userId))
      ]);
      if(!results?.[0]?.meta?.changes||!results?.[1]?.meta?.changes)return fail("Подтверждение уже использовано или истекло",409);
    }catch(error){
      return fail("Этот TON-кошелёк уже привязан к другому аккаунту или не прошёл проверку",409);
    }
    await audit(env,userId,"creator.ton_wallet.verified",verified.address,network);
    return json({success:true,wallet:{address:verified.address,network,verified_at:new Date().toISOString()},message:"Владение TON-кошельком подтверждено."});
  }
  if(path==="/developer/earnings"&&method==="GET"){
    const [apps,courses,payouts,wallet,tonPayouts]=await Promise.all([
      env.DB.prepare("SELECT COUNT(*) purchases,COALESCE(SUM(amount_stars),0) gross_stars,COALESCE(SUM(platform_fee_stars),0) platform_fee_stars,COALESCE(SUM(developer_net_stars),0) developer_net_stars FROM appnest_app_purchases p JOIN appnest_apps a ON a.id=p.app_id WHERE a.created_by=? AND p.status='paid'").bind(userId).first(),
      env.DB.prepare("SELECT COUNT(*) purchases,COALESCE(SUM(gross_stars),0) gross_stars,COALESCE(SUM(platform_fee_stars),0) platform_fee_stars,COALESCE(SUM(creator_net_stars),0) developer_net_stars FROM appnest_course_creator_ledger WHERE creator_id=? AND payout_status<>'refunded'").bind(String(userId)).first(),
      env.DB.prepare("SELECT id,amount_stars,status,created_at,paid_at FROM appnest_creator_payout_requests WHERE creator_id=? ORDER BY id DESC LIMIT 20").bind(String(userId)).all(),
      env.DB.prepare("SELECT wallet_address,network,verified_at FROM appnest_creator_ton_wallets WHERE creator_id=?").bind(String(userId)).first(),
      env.DB.prepare("SELECT id,amount_stars,amount_nano,network,status,tx_hash,created_at,confirmed_at,last_error FROM appnest_ton_payouts WHERE creator_id=? ORDER BY id DESC LIMIT 20").bind(String(userId)).all()
    ]);
    const sum=key=>Number(apps?.[key]||0)+Number(courses?.[key]||0);
    const twaUrl=clean(env.TON_CONNECT_TWA_RETURN_URL||"",500);
    let twaReturnUrl="";
    try{const parsed=new URL(twaUrl);if(parsed.protocol==="https:"&&["t.me","telegram.me"].includes(parsed.hostname.toLowerCase()))twaReturnUrl=parsed.href;}catch{}
    return json({success:true,totals:{purchases:sum("purchases"),gross_stars:sum("gross_stars"),platform_fee_stars:sum("platform_fee_stars"),developer_net_stars:sum("developer_net_stars"),payout_status:"ton_queue_or_manual_review",apps:apps||{},courses:courses||{}},payout_requests:payouts.results||[],ton_wallet:wallet||null,ton_payouts:tonPayouts.results||[],ton_connect_twa_return_url:twaReturnUrl});
  }
  if(path==="/developer/earnings/payout-request"&&method==="POST"){
    const b=await readJson(request),note=clean(b.note,500);
    const settings=await env.DB.prepare("SELECT network,enabled,rate_nano_per_star,min_payout_stars,hold_days FROM appnest_ton_payout_settings WHERE id=1").first();
    const holdDays=Math.max(0,Math.min(90,Number(settings?.hold_days??7)));
    const [courseRows,appRows,wallet]=await Promise.all([
      env.DB.prepare("SELECT id,creator_net_stars amount FROM appnest_course_creator_ledger WHERE creator_id=? AND payout_status='pending' AND created_at<=datetime('now','-'||?||' days') AND creator_net_stars>0 ORDER BY id").bind(String(userId),holdDays).all(),
      env.DB.prepare("SELECT p.id,p.developer_net_stars amount FROM appnest_app_purchases p JOIN appnest_apps a ON a.id=p.app_id WHERE a.created_by=? AND p.status='paid' AND p.refunded_at IS NULL AND p.payout_status='pending' AND p.paid_at<=datetime('now','-'||?||' days') AND p.developer_net_stars>0 ORDER BY p.id").bind(String(userId),holdDays).all(),
      env.DB.prepare("SELECT wallet_address,network FROM appnest_creator_ton_wallets WHERE creator_id=?").bind(String(userId)).first()
    ]);
    const courseItems=courseRows.results||[],appItems=appRows.results||[];
    const amount=courseItems.reduce((sum,x)=>sum+Number(x.amount||0),0)+appItems.reduce((sum,x)=>sum+Number(x.amount||0),0);
    if(!Number.isSafeInteger(amount)||amount<1)return fail("Пока нет доступного начисленного баланса с учётом защитного срока "+holdDays+" дн.",409);
    const rate=String(settings?.rate_nano_per_star||"0"),network=String(settings?.network||"testnet");
    const runtimeNetwork=String(env.TON_PAYOUT_NETWORK||"testnet");
    const automaticCandidate=!!(wallet&&wallet.network===network&&network===runtimeNetwork&&settings?.enabled===1&&env.TON_PAYOUT_ENABLED==="true"&&/^[1-9][0-9]{0,17}$/.test(rate)&&amount>=Number(settings?.min_payout_stars||100));
    const treasuryStatus=automaticCandidate?await getTonTreasuryStatus(env,network):null;
    const automatic=automaticCandidate&&treasuryStatus?.configured&&treasuryStatus?.deployed;
    let ins;
    try{
      ins=await env.DB.prepare("INSERT INTO appnest_creator_payout_requests(creator_id,amount_stars,payout_note,status) SELECT ?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM appnest_creator_payout_requests WHERE creator_id=? AND status IN ('pending','approved'))").bind(String(userId),amount,note,automatic?"approved":"pending",String(userId)).run();
    }catch{return fail("У тебя уже есть активная заявка на выплату. Дождись её обработки.",409);}
    if(!ins.meta?.changes)return fail("У тебя уже есть активная заявка на выплату. Дождись её обработки.",409);
    const requestId=Number(ins.meta.last_row_id);
    try{
      await env.DB.batch([
        env.DB.prepare("INSERT INTO appnest_creator_payout_items(payout_request_id,source_type,source_id,amount_stars) SELECT ?,'course',id,creator_net_stars FROM appnest_course_creator_ledger WHERE creator_id=? AND payout_status='pending' AND created_at<=datetime('now','-'||?||' days') AND creator_net_stars>0").bind(requestId,String(userId),holdDays),
        env.DB.prepare("UPDATE appnest_course_creator_ledger SET payout_status='requested' WHERE creator_id=? AND payout_status='pending' AND created_at<=datetime('now','-'||?||' days') AND creator_net_stars>0").bind(String(userId),holdDays),
        env.DB.prepare("INSERT INTO appnest_creator_payout_items(payout_request_id,source_type,source_id,amount_stars) SELECT ?,'app',p.id,p.developer_net_stars FROM appnest_app_purchases p JOIN appnest_apps a ON a.id=p.app_id WHERE a.created_by=? AND p.status='paid' AND p.refunded_at IS NULL AND p.payout_status='pending' AND p.paid_at<=datetime('now','-'||?||' days') AND p.developer_net_stars>0").bind(requestId,String(userId),holdDays),
        env.DB.prepare("UPDATE appnest_app_purchases SET payout_status='requested' WHERE id IN (SELECT p.id FROM appnest_app_purchases p JOIN appnest_apps a ON a.id=p.app_id WHERE a.created_by=? AND p.status='paid' AND p.refunded_at IS NULL AND p.payout_status='pending' AND p.paid_at<=datetime('now','-'||?||' days') AND p.developer_net_stars>0)").bind(String(userId),holdDays)
      ]);
      const reserved=await env.DB.prepare("SELECT COALESCE(SUM(amount_stars),0) amount FROM appnest_creator_payout_items WHERE payout_request_id=?").bind(requestId).first();
      if(Number(reserved?.amount||0)!==amount)throw new Error("Creator balance changed while the payout was being reserved");
      if(automatic){
        const amountNano=(BigInt(amount)*BigInt(rate)).toString();
        await env.DB.prepare("INSERT INTO appnest_ton_payouts(payout_request_id,creator_id,wallet_address,network,amount_stars,rate_nano_per_star,amount_nano,status,idempotency_key) VALUES(?,?,?,?,?,?,?,'queued',?)")
          .bind(requestId,String(userId),wallet.wallet_address,network,amount,rate,amountNano,"creator-payout-"+requestId).run();
      }
    }catch(error){
      await env.DB.batch([
        env.DB.prepare("UPDATE appnest_course_creator_ledger SET payout_status='pending' WHERE id IN (SELECT source_id FROM appnest_creator_payout_items WHERE payout_request_id=? AND source_type='course') AND payout_status='requested'").bind(requestId),
        env.DB.prepare("UPDATE appnest_app_purchases SET payout_status='pending' WHERE id IN (SELECT source_id FROM appnest_creator_payout_items WHERE payout_request_id=? AND source_type='app') AND payout_status='requested'").bind(requestId),
        env.DB.prepare("DELETE FROM appnest_creator_payout_requests WHERE id=?").bind(requestId)
      ]);
      return fail("Не удалось безопасно зарезервировать начисления. Обнови баланс и попробуй снова.",409);
    }
    await audit(env,userId,"creator.payout.request",String(requestId),String(amount)+" XTR; "+(automatic?"TON queued":"manual review"));
    return json({success:true,id:requestId,amount_stars:amount,status:automatic?"approved":"pending",automatic,network:automatic?network:null,message:automatic?"Заявка зарезервирована. Перевод TON будет отправлен автоматически после проверки очереди.":"Заявка создана. Для автоматических выплат подключи подтверждённый TON-кошелёк и дождись включения тестовой выплаты администратором."},201);
  }
  if(path.startsWith("/apps/")&&path.endsWith("/purchase")&&method==="POST"){
    const appId=Number(path.split("/")[2]);
    if(!Number.isSafeInteger(appId)||appId<1)return fail("Некорректное приложение");
    if(!isTelegramUserId(userId))return fail("Для оплаты Stars войдите через Telegram",403);
    if(!env.BOT_TOKEN)return fail("Telegram Bot не настроен",503);
    const app=await env.DB.prepare("SELECT id,title,status,distribution_mode,price_stars,apk_key FROM appnest_apps WHERE id=?").bind(appId).first();
    if(!app||app.status!=="published")return fail("Приложение не найдено",404);
    if(app.distribution_mode!=="paid"||Number(app.price_stars)<1)return json({success:true,free:true,price_stars:0});
    if(!app.apk_key)return fail("У платного приложения пока нет доступного APK",409);
    const purchaseBody=await readJson(request);
    if(purchaseBody.terms_accepted!==true)return fail("Перед покупкой подтвердите условия цифровых товаров APPNEST",400);
    const settings=await env.DB.prepare("SELECT app_min_price_stars,app_commission_percent,fixed_fee_enabled,fixed_fee_stars,paid_apps_enabled FROM appnest_monetization_settings WHERE id=1").first();
    if(settings&&Number(settings.paid_apps_enabled)!==1)return fail("Покупка платных приложений временно отключена",503);
    const owned=await env.DB.prepare("SELECT id FROM appnest_app_purchases WHERE app_id=? AND user_id=? AND status='paid' LIMIT 1").bind(appId,userId).first();
    if(owned)return json({success:true,owned:true,app_id:appId});
    await env.DB.prepare("UPDATE appnest_app_purchases SET status='expired' WHERE user_id=? AND status='pending' AND created_at<datetime('now','-30 minutes')").bind(userId).run();
    const pending=await env.DB.prepare("SELECT id FROM appnest_app_purchases WHERE app_id=? AND user_id=? AND status='pending' AND created_at>=datetime('now','-30 minutes')").bind(appId,userId).first();
    if(pending)return fail("У вас уже есть неоплаченный счёт. Завершите его в Telegram или попробуйте позже.",409);
    if(await rateLimit(env,"app-purchase:"+userId,4,60))return fail("Слишком много попыток. Подождите минуту.",429);
    const amount=Number(app.price_stars);
    const minPrice=Number(settings?.app_min_price_stars||50),commission=Math.max(0,Math.min(50,Number(settings?.app_commission_percent??15)));
    if(!Number.isSafeInteger(amount)||amount<minPrice||amount>100000)return fail("Цена приложения меньше установленного минимума или настроена некорректно",409);
    const fixedFee=settings&&Number(settings.fixed_fee_enabled)===1?Math.max(0,Number(settings.fixed_fee_stars)||0):0;
    const fee=Math.min(amount,Math.round(amount*commission/100)+fixedFee),developerNet=amount-fee;
    const payload="appnest:app:"+appId+":"+crypto.randomUUID();
    let inserted;
    try{
      inserted=await env.DB.prepare("INSERT INTO appnest_app_purchases(app_id,user_id,invoice_payload,amount_stars,platform_fee_stars,developer_net_stars,terms_accepted_at) VALUES(?,?,?,?,?,?,datetime('now'))").bind(appId,userId,payload,amount,fee,developerNet).run();
    }catch{
      return fail("Заказ уже создаётся или ожидает оплаты. Обновите страницу и проверьте покупки.",409);
    }
    let invoiceData={};
    try{
      const response=await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/createInvoiceLink",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({title:("APPNEST · "+app.title).slice(0,32),description:("Покупка приложения "+app.title).slice(0,255),payload,currency:"XTR",prices:[{label:app.title.slice(0,32),amount}]})});
      invoiceData=await response.json().catch(()=>({}));
      if(!response.ok||!invoiceData.ok||!invoiceData.result)throw new Error("invoice");
    }catch{
      await env.DB.prepare("UPDATE appnest_app_purchases SET status='failed' WHERE id=? AND status='pending'").bind(inserted.meta.last_row_id).run();
      return fail("Telegram не смог создать счёт. Попробуйте позже.",502);
    }
    return json({success:true,purchase_id:inserted.meta.last_row_id,invoice_url:invoiceData.result,price_stars:amount,platform_fee_stars:fee,developer_net_stars:developerNet,currency:"XTR",status:"pending"});
  }
  if(path==="/developer/apps"&&method==="GET"){
    const {results=[]}=await env.DB.prepare("SELECT id,title,description,developer,category,status,distribution_mode,price_stars,version,created_at,updated_at FROM appnest_apps WHERE created_by=? ORDER BY id DESC LIMIT 100").bind(userId).all();
    return json({success:true,apps:results});
  }
  if(path.startsWith("/developer/apps/")&&path.endsWith("/monetization")&&method==="PUT"){
    const appId=Number(path.split("/")[3]),b=await readJson(request),mode=b.distribution_mode==="paid"?"paid":"free",price=mode==="paid"?Number(b.price_stars):0;
    const config=await env.DB.prepare("SELECT app_min_price_stars,paid_apps_enabled,free_apps_enabled FROM appnest_monetization_settings WHERE id=1").first();
    const minPrice=Number(config?.app_min_price_stars||50);
    if(!Number.isSafeInteger(appId)||appId<1||!Number.isSafeInteger(price)||price<0||price>100000||(mode==="paid"&&price<minPrice))return fail("Цена платного приложения должна быть не ниже "+minPrice+" Stars и не выше 100000 Stars");
    if(mode==="paid"&&b.terms_accepted!==true)return fail("Подтвердите условия продажи цифрового товара через Telegram Stars");
    if(mode==="paid"&&config&&Number(config.paid_apps_enabled)!==1)return fail("Платные публикации временно отключены администратором",503);
    if(mode==="free"&&config&&Number(config.free_apps_enabled)!==1)return fail("Бесплатные публикации временно отключены администратором",503);
    const app=await env.DB.prepare("SELECT id,distribution_mode,price_stars,platforms_json FROM appnest_apps WHERE id=? AND created_by=?").bind(appId,userId).first();
    if(!app)return fail("Приложение не найдено среди ваших",404);
    if(mode==="paid"&&!safeArray(app.platforms_json).includes("android"))return fail("Платные приложения должны включать Android APK");
    if(Number(app.price_stars)!==price||app.distribution_mode!==mode){
      await env.DB.prepare("INSERT INTO appnest_app_price_history(app_id,changed_by,old_mode,old_price_stars,new_mode,new_price_stars) VALUES(?,?,?,?,?,?)").bind(appId,userId,app.distribution_mode||"free",Number(app.price_stars||0),mode,price).run();
      await env.DB.prepare("UPDATE appnest_apps SET distribution_mode=?,price_stars=?,seller_terms_accepted_at=CASE WHEN ?='paid' THEN datetime('now') ELSE seller_terms_accepted_at END,updated_at=datetime('now') WHERE id=? AND created_by=?").bind(mode,price,mode,appId,userId).run();
      await audit(env,userId,"app.price.update",String(appId),mode==="paid"?String(price)+" XTR":"free");
    }
    return json({success:true,distribution_mode:mode,price_stars:price});
  }
  if(path.startsWith("/developer/apps/")&&path.endsWith("/submit")&&method==="POST"){
    const appId=Number(path.split("/")[3]);
    if(!Number.isSafeInteger(appId)||appId<1)return fail("Некорректное приложение");
    const app=await env.DB.prepare("SELECT id,status,apk_key,apk_sha256,platforms_json FROM appnest_apps WHERE id=? AND created_by=?").bind(appId,userId).first();
    if(!app)return fail("Приложение не найдено среди ваших",404);
    if(!app.apk_key&&safeArray(app.platforms_json).includes("android"))return fail("Сначала загрузите APK");
    if(!["draft","rejected","archived"].includes(app.status))return fail("Приложение уже отправлено или опубликовано",409);
    await env.DB.prepare("UPDATE appnest_apps SET status='pending_review',updated_at=datetime('now') WHERE id=? AND created_by=?").bind(appId,userId).run();
    if(app.apk_key&&app.apk_sha256){
      await env.DB.prepare("INSERT OR IGNORE INTO appnest_apk_security_reviews(app_id,apk_sha256,status,scanner_name,findings_json) VALUES(?,?,'not_scanned','APPNEST archive integrity only','[]')").bind(appId,String(app.apk_sha256)).run();
    }
    await audit(env,userId,"app.submit_review",String(appId),"APK security scan not configured; queued for moderation");

    return json({success:true,status:"pending_review"});
  }
  if(path==="/payments/products"&&method==="GET"){
    const [products,entitlement,trial,paidBefore]=await Promise.all([
      env.DB.prepare("SELECT product_key,title,description,price_stars,duration_hours FROM appnest_pro_products WHERE active=1 ORDER BY duration_hours").all(),
      activeProEntitlement(env,userId),
      env.DB.prepare("SELECT id FROM appnest_pro_entitlements WHERE user_id=? AND source='trial' LIMIT 1").bind(userId).first(),
      env.DB.prepare("SELECT id FROM appnest_pro_payments WHERE user_id=? AND status='paid' LIMIT 1").bind(userId).first()
    ]);
    return json({success:true,products:products.results||[],entitlement:entitlement||null,trial_available:isTelegramUserId(userId)&&!trial&&!entitlement&&!paidBefore,can_pay:isTelegramUserId(userId)});
  }
  if(path==="/payments/trial"&&method==="POST"){
    if(!isTelegramUserId(userId))return fail("Бесплатный пробный период доступен после входа через Telegram",403);
    const active=await activeProEntitlement(env,userId);if(active)return fail("У вас уже активен APPNEST Pro",409);
    const [old,paidBefore]=await Promise.all([env.DB.prepare("SELECT id FROM appnest_pro_entitlements WHERE user_id=? AND source='trial'").bind(userId).first(),env.DB.prepare("SELECT id FROM appnest_pro_payments WHERE user_id=? AND status='paid' LIMIT 1").bind(userId).first()]);
    if(old||paidBefore)return fail("Пробный период уже использован или вы уже покупали Pro",409);
    try{
      await env.DB.prepare("INSERT INTO appnest_pro_entitlements(user_id,product_key,source,status,starts_at,ends_at) VALUES(?,'pro_trial_7d','trial','active',datetime('now'),datetime('now','+7 days'))").bind(userId).run();
    }catch(error){if(String(error&&error.message||"").includes("UNIQUE"))return fail("Пробный период уже использован",409);throw error;}
    await audit(env,userId,"pro.trial.activate","7-days");
    return json({success:true,ends_at:(await activeProEntitlement(env,userId))?.ends_at});
  }
  if(path==="/payments/create"&&method==="POST"){
    if(!isTelegramUserId(userId))return fail("Для оплаты Stars войдите в APPNEST через Telegram",403);
    if(!env.BOT_TOKEN)return fail("Telegram Bot не настроен",503);
    if(await rateLimit(env,"stars-order:"+userId,4,60))return fail("Слишком много попыток оплаты. Подождите минуту.",429);
    await env.DB.prepare("UPDATE appnest_pro_payments SET status='failed' WHERE user_id=? AND status='pending' AND created_at<datetime('now','-30 minutes')").bind(userId).run();
    const pending=await env.DB.prepare("SELECT id FROM appnest_pro_payments WHERE user_id=? AND status='pending' AND created_at>=datetime('now','-30 minutes') LIMIT 1").bind(userId).first();
    if(pending)return fail("У вас уже есть неоплаченный счёт. Завершите или отмените его в Telegram.",409);
    const b=await readJson(request),key=clean(b.product_key,24);
    const product=await env.DB.prepare("SELECT product_key,title,description,price_stars,duration_hours FROM appnest_pro_products WHERE product_key=? AND active=1").bind(key).first();
    if(!product)return fail("Тариф временно недоступен",404);
    const payload="appnest:"+crypto.randomUUID();
    const inserted=await env.DB.prepare("INSERT INTO appnest_pro_payments(user_id,product_key,invoice_payload,amount_stars,duration_hours) VALUES(?,?,?,?,?)").bind(userId,key,payload,product.price_stars,product.duration_hours).run();
    let invoiceOk=false;
    let invoiceData={};
    try{
      const invoice=await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/createInvoiceLink",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({title:product.title.slice(0,32),description:product.description.slice(0,255),payload,provider_token:"",currency:"XTR",prices:[{label:product.title,amount:Number(product.price_stars)}]})});
      invoiceData=await invoice.json().catch(()=>({}));
      invoiceOk=invoice.ok;
    }catch{invoiceData.ok=false;}
    if(!invoiceOk||!invoiceData||!invoiceData.ok||!invoiceData.result){await env.DB.prepare("UPDATE appnest_pro_payments SET status='failed' WHERE id=? AND status='pending'").bind(inserted.meta&&inserted.meta.last_row_id).run();return fail("Telegram не смог создать счёт. Попробуйте позже.",502);}
    return json({success:true,payment_id:inserted.meta&&inserted.meta.last_row_id,invoice_url:invoiceData.result,amount_stars:Number(product.price_stars),currency:"XTR"});
  }
  if(path==="/payments/cancel"&&method==="POST"){
    const b=await readJson(request);
    if(b.kind==="promotion")await env.DB.prepare("UPDATE appnest_promotion_payments SET status='failed' WHERE user_id=? AND status='pending' AND created_at>=datetime('now','-30 minutes')").bind(userId).run();
    else if(b.kind==="course")await env.DB.prepare("UPDATE appnest_course_payments SET status='failed' WHERE user_id=? AND status='pending' AND created_at>=datetime('now','-30 minutes')").bind(userId).run();
    else await env.DB.prepare("UPDATE appnest_pro_payments SET status='failed' WHERE user_id=? AND status='pending' AND created_at>=datetime('now','-30 minutes')").bind(userId).run();
    return json({success:true,cancelled:true});
  }
  if(path==="/payments/status"&&method==="GET"){
    const [entitlement,payments]=await Promise.all([
      activeProEntitlement(env,userId),
      env.DB.prepare("SELECT id,product_key,amount_stars,currency,status,created_at,paid_at,refunded_at FROM appnest_pro_payments WHERE user_id=? ORDER BY id DESC LIMIT 20").bind(userId).all()
    ]);
    return json({success:true,entitlement:entitlement||null,payments:payments.results||[]});
  }
  if(path==="/growth/referral"&&method==="GET"){
    let referral=await env.DB.prepare("SELECT code FROM appnest_referral_codes WHERE user_id=?").bind(userId).first();
    if(!referral){
      for(let attempt=0;attempt<4&&!referral;attempt++){
        const code=hex(crypto.getRandomValues(new Uint8Array(6))).toUpperCase();
        await env.DB.prepare("INSERT OR IGNORE INTO appnest_referral_codes(user_id,code) VALUES(?,?)").bind(userId,code).run();
        referral=await env.DB.prepare("SELECT code FROM appnest_referral_codes WHERE user_id=?").bind(userId).first();
      }
    }
    if(!referral)return fail("Не удалось создать реферальный код. Повторите позже.",503);
    const stats=await env.DB.prepare("SELECT COUNT(*) total,SUM(CASE WHEN status='activated' THEN 1 ELSE 0 END) activated FROM appnest_referral_attributions WHERE referrer_id=?").bind(userId).first();
    return json({success:true,code:referral.code,share_url:miniAppUrl(env)+"/?ref="+referral.code,total:Number(stats?.total||0),activated:Number(stats?.activated||0),reward_policy:"Учитывается только приглашение нового аккаунта; денежные или платные награды не обещаются."});
  }
  if(path==="/growth/referral/claim"&&method==="POST"){
    const b=await readJson(request),code=clean(b.code,16).toUpperCase();
    if(!/^[A-F0-9]{12}$/.test(code))return fail("Реферальный код некорректен");
    const referrer=await env.DB.prepare("SELECT user_id FROM appnest_referral_codes WHERE code=?").bind(code).first();
    if(!referrer)return fail("Реферальный код не найден",404);
    if(String(referrer.user_id)===String(userId))return fail("Нельзя использовать собственный код",409);
    const already=await env.DB.prepare("SELECT id FROM appnest_referral_attributions WHERE referred_user_id=?").bind(userId).first();
    if(already)return json({success:true,claimed:false,reason:"already_attributed"});
    const inserted=await env.DB.prepare("INSERT OR IGNORE INTO appnest_referral_attributions(referrer_id,referred_user_id,code) VALUES(?,?,?)").bind(String(referrer.user_id),String(userId),code).run();
    return json({success:true,claimed:!!inserted.meta?.changes});
  }
  if(path==="/growth/recommendations"&&method==="GET"){
    const preferred=await env.DB.prepare("SELECT a.category,COUNT(*) score FROM appnest_favorites f JOIN appnest_apps a ON a.id=f.app_id WHERE f.user_id=? AND a.status='published' GROUP BY a.category ORDER BY score DESC LIMIT 1").bind(userId).first()
      || await env.DB.prepare("SELECT a.category,COUNT(*) score FROM appnest_downloads d JOIN appnest_apps a ON a.id=d.app_id WHERE d.user_id=? AND a.status='published' GROUP BY a.category ORDER BY score DESC LIMIT 1").bind(userId).first();
    const category=preferred?.category||"";
    const {results=[]}=await env.DB.prepare("SELECT a.id,a.title,a.description,a.category,a.version,a.downloads,a.icon_key FROM appnest_apps a WHERE a.status='published' AND NOT EXISTS(SELECT 1 FROM appnest_favorites f WHERE f.user_id=? AND f.app_id=a.id) ORDER BY CASE WHEN ?<>'' AND a.category=? THEN 0 ELSE 1 END,a.downloads DESC,a.created_at DESC LIMIT 8").bind(userId,category,category).all();
    return json({success:true,based_on:category?"your_activity":"popular_apps",category:category||null,apps:results.map(a=>({...a,icon_url:a.icon_key?"/api/media/"+encodeURIComponent(a.icon_key):null}))});
  }
  if(path==="/growth/campaigns"&&method==="GET"){
    const {results=[]}=await env.DB.prepare("SELECT id,title,message,cta_label,target_url,target_category FROM appnest_growth_campaigns WHERE status='active' AND starts_at<=datetime('now') AND ends_at>=datetime('now') AND (target_category='' OR target_category IN (SELECT a.category FROM appnest_favorites f JOIN appnest_apps a ON a.id=f.app_id WHERE f.user_id=? UNION SELECT a.category FROM appnest_downloads d JOIN appnest_apps a ON a.id=d.app_id WHERE d.user_id=?)) ORDER BY created_at DESC LIMIT 10").bind(userId,userId).all();
    return json({success:true,campaigns:results});
  }
  if(path==="/growth/events"&&method==="POST"){
    const b=await readJson(request),campaignId=Number(b.campaign_id),eventType=clean(b.event_type,16);
    if(!Number.isSafeInteger(campaignId)||campaignId<1||!["impression","click"].includes(eventType))return fail("Некорректное событие кампании");
    const campaign=await env.DB.prepare("SELECT id,status,starts_at,ends_at FROM appnest_growth_campaigns WHERE id=?").bind(campaignId).first();
    if(!campaign||campaign.status!=="active"||campaign.starts_at>new Date().toISOString().replace("T"," ").slice(0,19)||campaign.ends_at<new Date().toISOString().replace("T"," ").slice(0,19))return fail("Кампания сейчас неактивна",404);
     if(eventType==="click"){
       const impression=await env.DB.prepare("SELECT id FROM appnest_growth_events WHERE campaign_id=? AND user_id=? AND event_type='impression' AND event_day=date('now')").bind(campaignId,userId).first();
       if(!impression)return fail("Переход можно учитывать только после показа кампании",409);
     }
    const inserted=await env.DB.prepare("INSERT OR IGNORE INTO appnest_growth_events(campaign_id,user_id,event_type) VALUES(?,?,?)").bind(campaignId,userId,eventType).run();
    if(inserted.meta?.changes)await env.DB.prepare("UPDATE appnest_growth_campaigns SET "+(eventType==="impression"?"impressions=impressions+1":"clicks=clicks+1")+" WHERE id=?").bind(campaignId).run();
    return json({success:true,recorded:!!inserted.meta?.changes});
  }
  if(path==="/developer/promotions"&&method==="GET"){
    await ensurePromotionProducts(env);
    const {results=[]}=await env.DB.prepare("SELECT p.id,p.app_id,a.title,p.placement,p.duration_days,p.price_usd,p.status,p.payment_status,p.starts_at,p.ends_at,p.created_at,(SELECT amount_stars FROM appnest_promotion_payments sp WHERE sp.promotion_id=p.id ORDER BY sp.id DESC LIMIT 1) price_stars FROM appnest_app_promotions p JOIN appnest_apps a ON a.id=p.app_id WHERE p.owner_id=? ORDER BY p.id DESC LIMIT 50").bind(userId).all();
    const prices=await env.DB.prepare("SELECT product_key,price_stars,active FROM appnest_promotion_products").all();
    return json({success:true,promotions:results,prices:Object.fromEntries((prices.results||[]).map(p=>[p.product_key,{stars:Number(p.price_stars),active:!!p.active}]))});
  }
  if(path==="/developer/promotions"&&method==="POST"){
    if(!isTelegramUserId(userId)||!env.BOT_TOKEN)return fail("Для оплаты продвижения откройте APPNEST через Telegram",403);
    if(await rateLimit(env,"promotion-order:"+userId,3,60))return fail("Слишком много заявок. Подождите минуту.",429);
    await ensurePromotionProducts(env);
    await env.DB.prepare("UPDATE appnest_promotion_payments SET status='failed' WHERE user_id=? AND status='pending' AND created_at<datetime('now','-30 minutes')").bind(userId).run();
    const pendingPromotion=await env.DB.prepare("SELECT id FROM appnest_promotion_payments WHERE user_id=? AND status='pending' AND created_at>=datetime('now','-30 minutes') LIMIT 1").bind(userId).first();
    if(pendingPromotion)return fail("У вас уже есть неоплаченный счёт за продвижение. Завершите или отмените его в Telegram.",409);
    const b=await readJson(request),appId=Number(b.app_id),placement=clean(b.placement,20),days=Number(b.duration_days);
    if(!Number.isSafeInteger(appId)||appId<1||!["featured","category_top"].includes(placement)||![7,30].includes(days))return fail("Выберите приложение, место и срок продвижения",400);
    const app=await env.DB.prepare("SELECT id,title,status FROM appnest_apps WHERE id=? AND created_by=?").bind(appId,userId).first();
    if(!app)return fail("Приложение не найдено среди ваших приложений",404);
    if(app.status!=="published")return fail("Продвигать можно только опубликованное приложение",409);
    const existingPromotion=await env.DB.prepare("SELECT id FROM appnest_app_promotions WHERE app_id=? AND status IN ('pending','approved') AND (status='pending' OR ends_at IS NULL OR ends_at>=datetime('now')) LIMIT 1").bind(appId).first();
    if(existingPromotion)return fail("Для этого приложения уже есть заявка или активное продвижение",409);
    const productKey="promo_"+(placement==="featured"?"featured":"category")+"_"+days;
    const product=await env.DB.prepare("SELECT price_stars,active FROM appnest_promotion_products WHERE product_key=?").bind(productKey).first();
    if(!product||!product.active||!Number.isSafeInteger(Number(product.price_stars))||Number(product.price_stars)<1)return fail("Этот тариф продвижения временно недоступен",409);
    const priceStars=Number(product.price_stars);
    const ins=await env.DB.prepare("INSERT INTO appnest_app_promotions(app_id,owner_id,placement,duration_days,price_usd) VALUES(?,?,?,?,0)").bind(appId,userId,placement,days).run();
    const promotionId=Number(ins.meta.last_row_id),payload="appnest:promo:"+promotionId+":"+crypto.randomUUID();
    const payment=await env.DB.prepare("INSERT INTO appnest_promotion_payments(promotion_id,user_id,product_key,invoice_payload,amount_stars) VALUES(?,?,?,?,?)").bind(promotionId,userId,productKey,payload,priceStars).run();
    let invoiceData={};
    try{
      const response=await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/createInvoiceLink",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({title:("APPNEST · "+app.title).slice(0,32),description:("Продвижение приложения · "+(placement==="featured"?"главная подборка":"топ категории")+" · "+days+" дней").slice(0,255),payload,provider_token:"",currency:"XTR",prices:[{label:"Продвижение APPNEST",amount:priceStars}]})});
      invoiceData=await response.json().catch(()=>({}));
      if(!response.ok||!invoiceData.ok||!invoiceData.result)throw new Error("invoice");
    }catch{
      await env.DB.prepare("UPDATE appnest_promotion_payments SET status='failed' WHERE id=? AND status='pending'").bind(payment.meta.last_row_id).run();
      await env.DB.prepare("UPDATE appnest_app_promotions SET status='rejected' WHERE id=?").bind(promotionId).run();
      return fail("Telegram не смог создать счёт. Попробуйте позже.",502);
    }
    await audit(env,userId,"promotion.stars.invoice",String(promotionId),String(priceStars)+" XTR");
    return json({success:true,id:promotionId,invoice_url:invoiceData.result,price_stars:priceStars,currency:"XTR",status:"pending",message:"Счёт создан. После подтверждения оплаты заявка появится у администратора."},201);
  }
  if(path==="/developer/plans"&&method==="GET"){
    const {results=[]}=await env.DB.prepare("SELECT id,plan_key,price_usd,status,payment_status,starts_at,ends_at,created_at FROM appnest_developer_plan_requests WHERE user_id=? ORDER BY id DESC LIMIT 20").bind(userId).all();
    const active=await activeProEntitlement(env,userId);
    return json({success:true,plans:results,active:!!active,offers:{pro_month:4.99,pro_year:49}});
  }
  if(path==="/developer/plans/request"&&method==="POST"){
    return fail("Ручные заявки на Developer Pro отключены. Используйте оплату APPNEST Pro через Telegram Stars.",410);
  }

  if(path==="/developer/analytics/summary"&&method==="GET"){
    const {results=[]}=await env.DB.prepare(`SELECT a.id,a.title,a.downloads,
      (SELECT COUNT(*) FROM appnest_downloads d WHERE d.app_id=a.id AND d.created_at>=datetime('now','-7 days')) downloads_7d,
      (SELECT COUNT(*) FROM appnest_downloads d WHERE d.app_id=a.id AND d.created_at>=datetime('now','-30 days')) downloads_30d,
      (SELECT COUNT(DISTINCT d.user_id) FROM appnest_downloads d WHERE d.app_id=a.id AND d.created_at>=datetime('now','-30 days')) users_30d
      FROM appnest_apps a WHERE a.created_by=? ORDER BY downloads_30d DESC,a.created_at DESC LIMIT 100`).bind(userId).all();
    const [unique7,unique30]=await Promise.all([
      env.DB.prepare("SELECT COUNT(DISTINCT d.user_id) total FROM appnest_downloads d JOIN appnest_apps a ON a.id=d.app_id WHERE a.created_by=? AND d.created_at>=datetime('now','-7 days')").bind(userId).first(),
      env.DB.prepare("SELECT COUNT(DISTINCT d.user_id) total FROM appnest_downloads d JOIN appnest_apps a ON a.id=d.app_id WHERE a.created_by=? AND d.created_at>=datetime('now','-30 days')").bind(userId).first()
    ]);
    const totals=results.reduce((acc,a)=>({all:acc.all+Number(a.downloads||0),week:acc.week+Number(a.downloads_7d||0),month:acc.month+Number(a.downloads_30d||0)}),{all:0,week:0,month:0});
    totals.unique_users_7d=Number(unique7?.total||0);totals.unique_users_30d=Number(unique30?.total||0);
    return json({success:true,totals,apps:results,metric_source:"appnest_downloads",periods:[7,30]});
  }
  if(path==="/developer/courses"&&method==="GET"){
    const {results=[]}=await env.DB.prepare("SELECT c.id,c.title,c.summary,c.description,c.category,c.level,c.language,c.price_stars,c.cover_url,c.status,c.review_status,c.telegram_channel_id,c.channel_access_enabled,c.created_at,(SELECT COUNT(*) FROM appnest_course_lessons l WHERE l.course_id=c.id) lesson_count,(SELECT COALESCE(SUM(creator_net_stars),0) FROM appnest_course_creator_ledger x WHERE x.course_id=c.id) earned_stars FROM appnest_courses c WHERE c.created_by=? ORDER BY c.id DESC LIMIT 100").bind(String(userId)).all();
    return json({success:true,courses:results});
  }
  if(path==="/developer/courses"&&method==="POST"){
    const b=await readJson(request),title=clean(b.title,140),summary=clean(b.summary,300),description=clean(b.description,5000),category=clean(b.category,60)||"general",level=clean(b.level,20)||"beginner",language=clean(b.language,2)||"ru",priceStars=Number(b.price_stars||0),cover=clean(b.cover_url,500);let channel=clean(b.telegram_channel_id,120);const channelEnabled=b.channel_access_enabled===true;
    if(b.terms_accepted!==true)return fail("Подтвердите право публиковать курс и согласие с правилами APPNEST",400);
    if(!title||!summary||!description||!["beginner","intermediate","advanced","all"].includes(level)||!["ru","tj","en"].includes(language)||!Number.isSafeInteger(priceStars)||priceStars<0||priceStars>10000)return fail("Проверьте название, описание, язык, уровень и цену курса");
    if(cover&&!validHttpUrl(cover))return fail("Ссылка на обложку должна использовать HTTPS");
    if(channelEnabled&&!/^(-100\d{5,}|@[A-Za-z0-9_]{5,32})$/.test(channel))return fail("Укажите Telegram-канал как @username или числовой ID");
    if(channelEnabled){
      if(!env.BOT_TOKEN)return fail("Для персональных приглашений необходимо настроить Telegram-бота",503);
      const [chatResponse,meResponse]=await Promise.all([
        fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getChat",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:channel})}),
        fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getMe")
      ]);
      const [chatData,meData]=await Promise.all([chatResponse.json().catch(()=>({})),meResponse.json().catch(()=>({}))]);
      if(!chatResponse.ok||!chatData.ok||!meResponse.ok||!meData.ok)return fail("Telegram не смог проверить канал или бота",502);
      const memberResponse=await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getChatMember",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:chatData.result.id,user_id:meData.result.id})});
      const memberData=await memberResponse.json().catch(()=>({}));
      if(!memberResponse.ok||!memberData.ok||!["creator","administrator"].includes(memberData.result?.status))return fail("Добавь APPNEST-бота администратором канала, чтобы он мог выдавать персональные приглашения",409);
      channel=String(chatData.result.id);
    }
    const ins=await env.DB.prepare("INSERT INTO appnest_courses(title,summary,description,category,level,language,price_usd,price_stars,cover_url,content_url,status,created_by,telegram_channel_id,channel_access_enabled,terms_accepted_at,review_status) VALUES(?,?,?,?,?,?,0,?,?,?,'draft',?,?,?,datetime('now'),'pending')")
      .bind(title,summary,description,category,level,language,priceStars,cover,"",String(userId),channel,channelEnabled?1:0).run();
    await audit(env,userId,"course.creator.create",String(ins.meta.last_row_id),title);
    return json({success:true,id:ins.meta.last_row_id,status:"draft",review_status:"pending"},201);
  }
  if(path.startsWith("/developer/courses/")&&path.endsWith("/submit")&&method==="POST"){
    const id=Number(path.split("/")[3]);
    if(!Number.isSafeInteger(id)||id<1)return fail("Некорректный курс");
    const course=await env.DB.prepare("SELECT id,title FROM appnest_courses WHERE id=? AND created_by=?").bind(id,String(userId)).first();
    if(!course)return fail("Курс не найден среди ваших курсов",404);
    const lesson=await env.DB.prepare("SELECT id FROM appnest_course_lessons WHERE course_id=? LIMIT 1").bind(id).first();
    if(!lesson)return fail("Добавьте хотя бы один урок перед отправкой на модерацию",409);
    await env.DB.prepare("UPDATE appnest_courses SET status='draft',review_status='pending' WHERE id=? AND created_by=?").bind(id,String(userId)).run();
    await audit(env,userId,"course.creator.submit",String(id),course.title);
    return json({success:true,status:"draft",review_status:"pending"});
  }
  if(path.startsWith("/developer/courses/")&&path.endsWith("/lessons")&&method==="POST"){
    const id=Number(path.split("/")[3]),b=await readJson(request),title=clean(b.title,140),description=clean(b.description,2000),content=clean(b.content_url,1000),duration=Number(b.duration_minutes||0),sort=Number(b.sort_order||0);
    if(!Number.isSafeInteger(id)||id<1||!title||!Number.isSafeInteger(duration)||duration<0||duration>10000||!Number.isSafeInteger(sort)||sort<0)return fail("Проверьте название, длительность и порядок урока");
    if(content&&!validHttpUrl(content))return fail("Ссылка на урок должна использовать HTTPS");
    const owner=await env.DB.prepare("SELECT id FROM appnest_courses WHERE id=? AND created_by=?").bind(id,String(userId)).first();
    if(!owner)return fail("Курс не найден среди ваших курсов",404);
    const ins=await env.DB.prepare("INSERT INTO appnest_course_lessons(course_id,title,description,content_url,sort_order,duration_minutes,is_preview) VALUES(?,?,?,?,?,?,?)").bind(id,title,description,content,sort,duration,b.is_preview===true?1:0).run();
    await env.DB.prepare("UPDATE appnest_courses SET status='draft',review_status='pending' WHERE id=?").bind(id).run();
    return json({success:true,id:ins.meta.last_row_id},201);
  }
  if(/^\/developer\/courses\/\d+$/.test(path)&&method==="PATCH"){
    const id=Number(path.split("/")[3]),b=await readJson(request);
    if(!Number.isSafeInteger(id)||id<1)return fail("Некорректный курс");
    const owner=await env.DB.prepare("SELECT id FROM appnest_courses WHERE id=? AND created_by=?").bind(id,String(userId)).first();
    if(!owner)return fail("Курс не найден среди ваших курсов",404);
    const fields={title:140,summary:300,description:5000,category:60,cover_url:500,telegram_channel_id:120};
    const sets=[],values=[];
    for(const [key,max] of Object.entries(fields))if(b[key]!==undefined){const value=clean(b[key],max);if(key==="cover_url"&&value&&!validHttpUrl(value))return fail("Обложка должна использовать HTTPS");sets.push(key+"=?");values.push(value);}
    if(b.price_stars!==undefined){const price=Number(b.price_stars);if(!Number.isSafeInteger(price)||price<0||price>10000)return fail("Некорректная цена в Stars");sets.push("price_stars=?");values.push(price);}
    if(b.channel_access_enabled!==undefined){if(typeof b.channel_access_enabled!=="boolean")return fail("Некорректный переключатель канала");sets.push("channel_access_enabled=?");values.push(b.channel_access_enabled?1:0);}
    if(b.channel_access_enabled===true){
      const channel=clean(b.telegram_channel_id,120);
      if(!/^(-100\\d{5,}|@[A-Za-z0-9_]{5,32})$/.test(channel))return fail("Для персональных приглашений укажите @username или ID канала");
      if(!env.BOT_TOKEN)return fail("Telegram-бот не настроен",503);
      const [chatResponse,meResponse]=await Promise.all([
        fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getChat",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:channel})}),
        fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getMe")
      ]);
      const [chatData,meData]=await Promise.all([chatResponse.json().catch(()=>({})),meResponse.json().catch(()=>({}))]);
      if(!chatResponse.ok||!chatData.ok||!meResponse.ok||!meData.ok)return fail("Telegram не смог проверить канал или бота",502);
      const memberResponse=await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getChatMember",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:chatData.result.id,user_id:meData.result.id})});
      const memberData=await memberResponse.json().catch(()=>({}));
      if(!memberResponse.ok||!memberData.ok||!["creator","administrator"].includes(memberData.result?.status))return fail("APPNEST-бот должен быть администратором канала",409);
      const channelIndex=sets.indexOf("telegram_channel_id=?");
      if(channelIndex>=0)values[channelIndex]=String(chatData.result.id);else{sets.push("telegram_channel_id=?");values.push(String(chatData.result.id));}
    }
    if(b.language!==undefined){if(!["ru","tj","en"].includes(b.language))return fail("Некорректный язык");sets.push("language=?");values.push(b.language);}
    if(b.level!==undefined){if(!["beginner","intermediate","advanced","all"].includes(b.level))return fail("Некорректный уровень");sets.push("level=?");values.push(b.level);}
    if(!sets.length)return fail("Нет изменений для сохранения");
    sets.push("status='draft'","review_status='pending'");
    values.push(id,String(userId));
    await env.DB.prepare("UPDATE appnest_courses SET "+sets.join(",")+",updated_at=datetime('now') WHERE id=? AND created_by=?").bind(...values).run();
    await audit(env,userId,"course.creator.update",String(id));
    return json({success:true,status:"draft",review_status:"pending"});
  }
  if(path==="/course-purchases"&&method==="GET"){
    const {results=[]}=await env.DB.prepare("SELECT p.id,p.course_id,c.title,p.amount_stars,p.status,p.created_at,p.paid_at,p.refunded_at,e.invite_url,e.invite_expires_at FROM appnest_course_payments p JOIN appnest_courses c ON c.id=p.course_id JOIN appnest_course_enrollments e ON e.id=p.enrollment_id WHERE p.user_id=? ORDER BY p.id DESC LIMIT 100").bind(String(userId)).all();
    return json({success:true,purchases:results});
  }
  if(path==="/courses"&&method==="GET"){
    const language=clean(url.searchParams.get("language"),2);
    const category=clean(url.searchParams.get("category"),60);
    let sql=`SELECT c.id,c.title,c.summary,c.description,c.category,c.level,c.language,c.price_usd,c.price_stars,c.cover_url,c.status,c.review_status,c.created_by,c.channel_access_enabled,c.created_at,(SELECT COALESCE(NULLIF(u.first_name,''),NULLIF(u.username,''),'Автор') FROM users u WHERE u.telegram_id=c.created_by LIMIT 1) author_name,(SELECT COUNT(*) FROM appnest_course_lessons l WHERE l.course_id=c.id) lesson_count,(SELECT COUNT(*) FROM appnest_course_enrollments ce WHERE ce.course_id=c.id AND ce.status='active' AND ce.payment_status='paid') enrolled_count,
      e.status enrollment_status,e.payment_status,
      CASE WHEN (c.price_stars=0 AND c.price_usd=0) OR (e.status='active' AND e.payment_status='paid') THEN c.content_url ELSE '' END content_url
      FROM appnest_courses c LEFT JOIN appnest_course_enrollments e ON e.course_id=c.id AND e.user_id=?
      WHERE c.status='published'`;
    const args=[userId];
    if(["ru","tj","en"].includes(language)){sql+=" AND c.language=?";args.push(language);}
    if(category){sql+=" AND c.category=?";args.push(category);}
    sql+=" ORDER BY c.created_at DESC LIMIT 100";
    const {results=[]}=await env.DB.prepare(sql).bind(...args).all();
    return json({success:true,courses:results});
  }
  if(path.startsWith("/developer/courses/")&&path.includes("/lessons/")&&method==="PATCH"){
    const match=path.match(/^\/developer\/courses\/(\d+)\/lessons\/(\d+)$/),courseId=Number(match?.[1]),lessonId=Number(match?.[2]),b=await readJson(request);
    if(!match||!Number.isSafeInteger(courseId)||!Number.isSafeInteger(lessonId))return fail("Некорректный урок");
    const owner=await env.DB.prepare("SELECT id FROM appnest_courses WHERE id=? AND created_by=?").bind(courseId,String(userId)).first();
    if(!owner)return fail("Курс не найден среди ваших курсов",404);
    const fields={title:140,description:2000,content_url:1000},sets=[],values=[];
    for(const [key,max] of Object.entries(fields))if(b[key]!==undefined){const value=clean(b[key],max);if(key==="content_url"&&value&&!validHttpUrl(value))return fail("Материал урока должен использовать HTTPS");sets.push(key+"=?");values.push(value);}
    if(b.duration_minutes!==undefined){const n=Number(b.duration_minutes);if(!Number.isSafeInteger(n)||n<0||n>10000)return fail("Некорректная длительность");sets.push("duration_minutes=?");values.push(n);}
    if(b.sort_order!==undefined){const n=Number(b.sort_order);if(!Number.isSafeInteger(n)||n<0)return fail("Некорректный порядок");sets.push("sort_order=?");values.push(n);}
    if(b.is_preview!==undefined){if(typeof b.is_preview!=="boolean")return fail("Некорректный статус предпросмотра");sets.push("is_preview=?");values.push(b.is_preview?1:0);}
    if(!sets.length)return fail("Нет изменений");
    sets.push("updated_at=datetime('now')");values.push(lessonId,courseId);
    const changed=await env.DB.prepare("UPDATE appnest_course_lessons SET "+sets.join(",")+" WHERE id=? AND course_id=?").bind(...values).run();
    if(!changed.meta?.changes)return fail("Урок не найден",404);
    await env.DB.prepare("UPDATE appnest_courses SET status='draft',review_status='pending' WHERE id=?").bind(courseId).run();
    return json({success:true});
  }
  if(path.startsWith("/developer/courses/")&&path.includes("/lessons/")&&method==="DELETE"){
    const match=path.match(/^\/developer\/courses\/(\d+)\/lessons\/(\d+)$/),courseId=Number(match?.[1]),lessonId=Number(match?.[2]);
    if(!match||!Number.isSafeInteger(courseId)||!Number.isSafeInteger(lessonId))return fail("Некорректный урок");
    const owner=await env.DB.prepare("SELECT id FROM appnest_courses WHERE id=? AND created_by=?").bind(courseId,String(userId)).first();
    if(!owner)return fail("Курс не найден среди ваших курсов",404);
    const changed=await env.DB.prepare("DELETE FROM appnest_course_lessons WHERE id=? AND course_id=?").bind(lessonId,courseId).run();
    if(!changed.meta?.changes)return fail("Урок не найден",404);
    await env.DB.prepare("UPDATE appnest_courses SET status='draft',review_status='pending' WHERE id=?").bind(courseId).run();
    return json({success:true});
  }
  if(path.startsWith("/courses/")&&path.endsWith("/lessons")&&method==="GET"){
    const id=Number(path.split("/")[2]);
    if(!Number.isSafeInteger(id)||id<1)return fail("Некорректный курс");
    const course=await env.DB.prepare("SELECT id,price_stars,price_usd,status,created_by FROM appnest_courses WHERE id=?").bind(id).first();
    const isCreator=!!course&&String(course.created_by)===String(userId);
    if(!course||(course.status!=="published"&&!isCreator))return fail("Курс не найден",404);
    const enrollment=await env.DB.prepare("SELECT id,status,payment_status FROM appnest_course_enrollments WHERE course_id=? AND user_id=?").bind(id,String(userId)).first();
    const hasAccess=isCreator||((Number(course.price_stars)===0&&Number(course.price_usd)===0)||(enrollment?.status==="active"&&enrollment?.payment_status==="paid"));
    const {results=[]}=await env.DB.prepare("SELECT id,title,description,content_url,sort_order,duration_minutes,is_preview FROM appnest_course_lessons WHERE course_id=? ORDER BY sort_order,id").bind(id).all();
    const progress=hasAccess&&enrollment?.id?await env.DB.prepare("SELECT lesson_id FROM appnest_course_progress WHERE enrollment_id=?").bind(enrollment.id).all():{results:[]};
    const done=new Set((progress.results||[]).map(x=>Number(x.lesson_id)));
    return json({success:true,has_access:hasAccess,is_creator:isCreator,lessons:results.map(x=>({...x,content_url:hasAccess||Number(x.is_preview)===1?x.content_url:"",completed:done.has(Number(x.id))}))});
  }
  if(path.startsWith("/courses/")&&path.includes("/lessons/")&&path.endsWith("/progress")&&method==="POST"){
    const match=path.match(/^\/courses\/(\d+)\/lessons\/(\d+)\/progress$/),courseId=Number(match?.[1]),lessonId=Number(match?.[2]);
    if(!match||!Number.isSafeInteger(courseId)||!Number.isSafeInteger(lessonId))return fail("Некорректный урок");
    const course=await env.DB.prepare("SELECT id,price_stars,price_usd,status FROM appnest_courses WHERE id=?").bind(courseId).first();
    if(!course||course.status!=="published")return fail("Курс не найден",404);
    const lesson=await env.DB.prepare("SELECT id FROM appnest_course_lessons WHERE id=? AND course_id=?").bind(lessonId,courseId).first();
    if(!lesson)return fail("Урок не найден",404);
    let enrollment=await env.DB.prepare("SELECT id,status,payment_status FROM appnest_course_enrollments WHERE course_id=? AND user_id=?").bind(courseId,String(userId)).first();
    if(!(Number(course.price_stars)===0&&Number(course.price_usd)===0)&&!(enrollment?.status==="active"&&enrollment?.payment_status==="paid"))return fail("Сначала получи доступ к курсу",403);
    if(!enrollment){await env.DB.prepare("INSERT INTO appnest_course_enrollments(course_id,user_id,status,payment_status) VALUES(?,?,'active','paid')").bind(courseId,String(userId)).run();enrollment=await env.DB.prepare("SELECT id FROM appnest_course_enrollments WHERE course_id=? AND user_id=?").bind(courseId,String(userId)).first();}
    await env.DB.prepare("INSERT OR IGNORE INTO appnest_course_progress(enrollment_id,lesson_id) VALUES(?,?)").bind(enrollment.id,lessonId).run();
    const totals=await env.DB.prepare("SELECT COUNT(*) total FROM appnest_course_lessons WHERE course_id=?").bind(courseId).first();
    const completed=await env.DB.prepare("SELECT COUNT(*) total FROM appnest_course_progress WHERE enrollment_id=?").bind(enrollment.id).first();
    return json({success:true,completed:Number(completed?.total||0),total:Number(totals?.total||0),percent:totals?.total?Math.round(Number(completed?.total||0)*100/Number(totals.total)):0});
  }
  if(path.startsWith("/courses/")&&path.endsWith("/invite")&&method==="POST"){
    const id=Number(path.split("/")[2]);
    if(!Number.isSafeInteger(id)||id<1)return fail("Некорректный курс");
    const enrollment=await env.DB.prepare("SELECT id,invite_url,invite_expires_at FROM appnest_course_enrollments WHERE course_id=? AND user_id=? AND status='active' AND payment_status='paid'").bind(id,String(userId)).first();
    if(!enrollment)return fail("Доступ к курсу не подтверждён",403);
    if(enrollment.invite_url&&enrollment.invite_expires_at&&Date.parse(enrollment.invite_expires_at.replace(" ","T")+"Z")>Date.now())return json({success:true,invite_url:enrollment.invite_url,invite_expires_at:enrollment.invite_expires_at});
    const invite=await createCourseInvite(env,enrollment.id,userId);
    if(!invite.success)return fail(invite.error||"Не удалось создать приглашение",502);
    return json(invite);
  }
  if(path.startsWith("/courses/")&&path.endsWith("/enroll")&&method==="POST"){
    const id=Number(path.split("/")[2]);
    if(!Number.isSafeInteger(id)||id<1)return fail("Некорректный курс");
    const course=await env.DB.prepare("SELECT id,price_usd,price_stars,status,title,summary FROM appnest_courses WHERE id=?").bind(id).first();
    if(!course||course.status!=="published")return fail("Курс не найден",404);
    const existing=await env.DB.prepare("SELECT id,status,payment_status FROM appnest_course_enrollments WHERE course_id=? AND user_id=?").bind(id,userId).first();
    if(existing?.status==="active"&&existing.payment_status==="paid")return json({success:true,enrolled:true,message:"У вас уже есть доступ к курсу."});
    if(Number(course.price_stars)>0){
      if(!isTelegramUserId(userId)||!env.BOT_TOKEN)return fail("Для оплаты курса Stars откройте APPNEST через Telegram",403);
      if(await rateLimit(env,"course-order:"+userId,4,60))return fail("Слишком много попыток оплаты. Подождите минуту.",429);
      await env.DB.prepare("INSERT INTO appnest_course_enrollments(course_id,user_id,status,payment_status) VALUES(?,?,'pending','unpaid') ON CONFLICT(course_id,user_id) DO UPDATE SET status=CASE WHEN appnest_course_enrollments.payment_status='paid' THEN 'active' ELSE 'pending' END,updated_at=datetime('now')").bind(id,userId).run();
      const enrollment=await env.DB.prepare("SELECT id,status,payment_status FROM appnest_course_enrollments WHERE course_id=? AND user_id=?").bind(id,userId).first();
      if(enrollment.status==="active"&&enrollment.payment_status==="paid")return json({success:true,enrolled:true,message:"У вас уже есть доступ к курсу."});
      await env.DB.prepare("UPDATE appnest_course_payments SET status='failed' WHERE enrollment_id=? AND status='pending'").bind(enrollment.id).run();
      const payload="appnest-course:"+crypto.randomUUID();
      const inserted=await env.DB.prepare("INSERT INTO appnest_course_payments(enrollment_id,course_id,user_id,invoice_payload,amount_stars) VALUES(?,?,?,?,?)").bind(enrollment.id,id,userId,payload,Number(course.price_stars)).run();
      let invoiceData={};
      try{
        const response=await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/createInvoiceLink",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({title:("Курс: "+course.title).slice(0,32),description:String(course.summary||course.title).slice(0,255),payload,provider_token:"",currency:"XTR",prices:[{label:String(course.title).slice(0,32),amount:Number(course.price_stars)}]})});
        invoiceData=await response.json().catch(()=>({}));
        if(!response.ok||!invoiceData.ok||!invoiceData.result)throw new Error("invoice");
      }catch{
        await env.DB.prepare("UPDATE appnest_course_payments SET status='failed' WHERE id=? AND status='pending'").bind(inserted.meta?.last_row_id).run();
        return fail("Telegram не смог создать счёт за курс. Попробуйте позже.",502);
      }
      await audit(env,userId,"course.stars.invoice",String(id),String(course.price_stars)+" XTR");
      return json({success:true,invoice_url:invoiceData.result,amount_stars:Number(course.price_stars),currency:"XTR",message:"Оплатите курс в Telegram Stars. Доступ откроется автоматически после подтверждения Telegram."});
    }
    if(Number(course.price_usd)>0){
      await env.DB.prepare("INSERT INTO appnest_course_enrollments(course_id,user_id,status,payment_status) VALUES(?,?,'pending','unpaid') ON CONFLICT(course_id,user_id) DO NOTHING").bind(id,userId).run();
      await notifyUser(env,userId,"course","Заявка на курс отправлена","Заявка на курс «"+clean(course.title,100)+"» ожидает подтверждения администратора.","course_enrollment",id);
      return json({success:true,enrollment:{status:"pending",payment_status:"unpaid"},message:"Для этого старого курса требуется ручное подтверждение оплаты администратором."},202);
    }
    await env.DB.prepare("INSERT INTO appnest_course_enrollments(course_id,user_id,status,payment_status) VALUES(?,?,'active','paid') ON CONFLICT(course_id,user_id) DO UPDATE SET status='active',payment_status='paid',updated_at=datetime('now')").bind(id,userId).run();
    await notifyUser(env,userId,"course","Вы записаны на курс","Запись на бесплатный курс «"+clean(course.title,100)+"» подтверждена.","course_enrollment",id);
    return json({success:true,enrollment:{status:"active",payment_status:"paid"},message:"Вы записаны на бесплатный курс."});
  }
  if(path==="/developer/creator-rewards"&&method==="GET"){
    const {results=[]}=await env.DB.prepare("SELECT r.id,r.app_id,a.title,r.platform,r.video_url,r.claimed_views,r.verified_views,r.reward_placement,r.status,r.reward_days,r.starts_at,r.ends_at,r.admin_notes,r.created_at,r.updated_at FROM appnest_creator_reward_submissions r JOIN appnest_apps a ON a.id=r.app_id WHERE r.owner_id=? ORDER BY r.id DESC LIMIT 50").bind(userId).all();
    const history=(await env.DB.prepare("SELECT h.submission_id,h.status,h.verified_views,h.reward_days,h.moderator_note,h.created_at FROM appnest_creator_reward_reviews h JOIN appnest_creator_reward_submissions r ON r.id=h.submission_id WHERE r.owner_id=? ORDER BY h.id DESC LIMIT 100").bind(userId).all()).results||[];
    return json({success:true,submissions:results,history,tiers:[{views:500,days:3},{views:2000,days:7},{views:5000,days:14},{views:10000,days:30},{views:25000,days:60}]});
  }
  if(path==="/developer/creator-rewards"&&method==="POST"){
    const b=await readJson(request),appId=Number(b.app_id),platform=clean(b.platform,20),claimed=Math.max(0,Math.min(100000000,Math.floor(Number(b.claimed_views)||0))),placement=clean(b.reward_placement,20);
    let videoUrl=clean(b.video_url,500);
    if(!Number.isSafeInteger(appId)||appId<1||!["tiktok","youtube","instagram"].includes(platform)||!["featured","category_top"].includes(placement)||claimed<500)return fail("Укажите приложение, платформу, ссылку и не менее 500 заявленных просмотров");
    if(await rateLimit(env,"creator-reward:"+userId,5,86400))return fail("Лимит заявок достигнут. Попробуйте завтра.",429);
    let parsed;try{parsed=new URL(videoUrl);}catch{return fail("Некорректная ссылка на видео");}
    const host=parsed.hostname.toLowerCase().replace(/^www\./,"");
    const allowed=platform==="tiktok"?["tiktok.com"]:platform==="youtube"?["youtube.com","youtu.be"]:["instagram.com"];
    if(parsed.protocol!=="https:"||!allowed.some(domain=>host===domain||host.endsWith("."+domain))||parsed.username||parsed.password)return fail("Ссылка не соответствует выбранной платформе");
    parsed.hash="";
    for(const key of [...parsed.searchParams.keys()])if(/^utm_/i.test(key)||["fbclid","igsh","si","feature"].includes(key.toLowerCase()))parsed.searchParams.delete(key);
    videoUrl=parsed.toString();
    const app=await env.DB.prepare("SELECT id,title,status FROM appnest_apps WHERE id=? AND created_by=?").bind(appId,userId).first();
    if(!app||app.status!=="published")return fail("Выберите своё опубликованное приложение",404);
    const pending=await env.DB.prepare("SELECT id FROM appnest_creator_reward_submissions WHERE owner_id=? AND app_id=? AND status='pending'").bind(userId,appId).first();
    if(pending)return fail("Для этого приложения уже есть заявка на проверке",409);
    try{
      const ins=await env.DB.prepare("INSERT INTO appnest_creator_reward_submissions(app_id,owner_id,platform,video_url,claimed_views,reward_placement) VALUES(?,?,?,?,?,?)").bind(appId,userId,platform,videoUrl,claimed,placement).run();
      await notifyUser(env,userId,"system","Заявка Creator Rewards получена","Видео принято в очередь ручной проверки. Заявленные просмотры не считаются подтверждёнными до решения модератора.","creator_reward",ins.meta.last_row_id);
      await audit(env,userId,"creator.reward.request",String(ins.meta.last_row_id),app.title);
      return json({success:true,id:ins.meta.last_row_id,status:"pending",message:"Заявка отправлена на ручную проверку. Просмотры и срок продвижения подтвердит модератор."},201);
    }catch(error){if(String(error?.message||"").includes("UNIQUE"))return fail("Это видео уже отправлено на проверку",409);throw error;}
  }

  if(path==="/developer/analytics"&&method==="GET"){
    const active=await activeProEntitlement(env,userId);
    if(!active)return json({success:false,error:"Для расширенной аналитики нужен активный APPNEST Pro",premium_required:true},403);
    const days=Number(url.searchParams.get("days")||30);
    if(![3,7,14,30,60].includes(days))return fail("Период должен быть 3, 7, 14, 30 или 60 дней");
    const {results=[]}=await env.DB.prepare(`SELECT a.id,a.title,a.category,a.version,a.version_code,a.downloads,
      (SELECT COUNT(*) FROM appnest_downloads d WHERE d.app_id=a.id AND d.created_at>=datetime('now','-'||?||' days')) downloads_period,
      (SELECT COUNT(DISTINCT d.user_id) FROM appnest_downloads d WHERE d.app_id=a.id AND d.created_at>=datetime('now','-'||?||' days')) unique_users_period,
      (SELECT COUNT(*) FROM appnest_downloads d WHERE d.app_id=a.id AND d.created_at>=datetime('now','-7 days')) downloads_7d,
      (SELECT COUNT(*) FROM appnest_downloads d WHERE d.app_id=a.id AND d.created_at>=datetime('now','-30 days')) downloads_30d,
      (SELECT COUNT(*) FROM appnest_favorites f WHERE f.app_id=a.id) favorites
      FROM appnest_apps a WHERE a.created_by=? ORDER BY downloads_period DESC,a.downloads DESC LIMIT 100`).bind(days,days,userId).all();
    const [total,unique,daily,categories,versions]=await Promise.all([
      env.DB.prepare("SELECT COUNT(*) total FROM appnest_downloads d JOIN appnest_apps a ON a.id=d.app_id WHERE a.created_by=? AND d.created_at>=datetime('now','-'||?||' days')").bind(userId,days).first(),
      env.DB.prepare("SELECT COUNT(DISTINCT d.user_id) total FROM appnest_downloads d JOIN appnest_apps a ON a.id=d.app_id WHERE a.created_by=? AND d.created_at>=datetime('now','-'||?||' days')").bind(userId,days).first(),
      env.DB.prepare("SELECT date(d.created_at) day,COUNT(*) downloads,COUNT(DISTINCT d.user_id) unique_users FROM appnest_downloads d JOIN appnest_apps a ON a.id=d.app_id WHERE a.created_by=? AND d.created_at>=datetime('now','-'||?||' days') GROUP BY date(d.created_at) ORDER BY day ASC").bind(userId,days).all(),
      env.DB.prepare("SELECT COALESCE(NULLIF(a.category,''),'Без категории') category,COUNT(d.id) downloads,COUNT(DISTINCT d.user_id) unique_users FROM appnest_apps a LEFT JOIN appnest_downloads d ON d.app_id=a.id AND d.created_at>=datetime('now','-'||?||' days') WHERE a.created_by=? GROUP BY a.category ORDER BY downloads DESC,category ASC").bind(days,userId).all(),
      env.DB.prepare("SELECT a.id app_id,a.title app_title,v.version,v.version_code,v.status,v.created_at,COUNT(d.id) downloads,COUNT(DISTINCT d.user_id) unique_users FROM appnest_app_versions v JOIN appnest_apps a ON a.id=v.app_id LEFT JOIN appnest_downloads d ON d.version_id=v.id AND d.created_at>=datetime('now','-'||?||' days') WHERE a.created_by=? GROUP BY v.id,a.id,a.title,v.version,v.version_code,v.status,v.created_at ORDER BY a.id,v.version_code DESC LIMIT 200").bind(days,userId).all()
    ]);
    const summary={period_days:days,downloads:Number(total?.total||0),unique_users:Number(unique?.total||0),downloads_7d:0,downloads_30d:0};
    const [d7,d30]=await Promise.all([
      env.DB.prepare("SELECT COUNT(*) total FROM appnest_downloads d JOIN appnest_apps a ON a.id=d.app_id WHERE a.created_by=? AND d.created_at>=datetime('now','-7 days')").bind(userId).first(),
      env.DB.prepare("SELECT COUNT(*) total FROM appnest_downloads d JOIN appnest_apps a ON a.id=d.app_id WHERE a.created_by=? AND d.created_at>=datetime('now','-30 days')").bind(userId).first()
    ]);
    summary.downloads_7d=Number(d7?.total||0);summary.downloads_30d=Number(d30?.total||0);
    return json({success:true,summary,apps:results,daily:daily.results||[],categories:categories.results||[],versions:versions.results||[],periods:[3,7,14,30,60],metric_source:"appnest_downloads",version_note:"Счётчики версий учитывают только скачивания, записанные после включения version_id. Старые события без версии не распределяются задним числом."});
  }
  if(path==="/sponsors"&&method==="GET"){
    const {results=[]}=await env.DB.prepare("SELECT c.id,c.sponsor_name,c.title,c.description,c.channel_title,c.creative_url,c.pricing_model,c.subscriber_goal FROM appnest_sponsor_campaigns c WHERE c.active=1 AND c.starts_at<=datetime('now') AND c.ends_at>=datetime('now') AND (c.subscriber_goal=0 OR (SELECT COUNT(*) FROM appnest_sponsor_members m WHERE m.campaign_id=c.id AND m.status='joined')<c.subscriber_goal) ORDER BY c.id DESC LIMIT 20").all();
    return json({success:true,sponsors:results});
  }
  if(path.startsWith("/sponsors/")&&method==="POST"&&/\/(view|click)$/.test(path)){
    const bits=path.split("/"),id=Number(bits[2]),event=bits[3];
    if(!Number.isSafeInteger(id)||id<1)return fail("Invalid sponsor campaign",400);
    const active=await env.DB.prepare("SELECT id FROM appnest_sponsor_campaigns WHERE id=? AND active=1 AND starts_at<=datetime('now') AND ends_at>=datetime('now')").bind(id).first();
    if(!active)return fail("Sponsor campaign unavailable",404);
    await env.DB.prepare("INSERT INTO appnest_sponsor_events(campaign_id,user_id,event_type) VALUES(?,?,?)").bind(id,userId,event).run();
    return json({success:true});
  }
  if(path.startsWith("/sponsors/")&&path.endsWith("/join")&&method==="POST"){
    const id=Number(path.split("/")[2]);
    if(!Number.isSafeInteger(id)||id<1||!/^\d+$/.test(String(userId))||!env.BOT_TOKEN)return fail("Telegram account required",400);
    const campaign=await env.DB.prepare("SELECT id,channel_id,ends_at FROM appnest_sponsor_campaigns WHERE id=? AND active=1 AND starts_at<=datetime('now') AND ends_at>=datetime('now')").bind(id).first();
    if(!campaign)return fail("Sponsor campaign unavailable",404);
    const existingMember=await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getChatMember",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:campaign.channel_id,user_id:Number(userId)})}).then(r=>r.json()).catch(()=>null);
    if(!existingMember?.ok)return fail("Не удалось проверить вашу подписку в Telegram. Попробуйте позже.",502);
    if(["creator","administrator","member"].includes(existingMember.result?.status)||(existingMember.result?.status==="restricted"&&existingMember.result?.is_member===true))return fail("Вы уже подписаны на этот канал. Эта кампания засчитывает только новых подписчиков.",409);
    const old=await env.DB.prepare("SELECT i.invite_url,m.status FROM appnest_sponsor_invites i LEFT JOIN appnest_sponsor_members m ON m.campaign_id=i.campaign_id AND m.user_id=i.user_id WHERE i.campaign_id=? AND i.user_id=?").bind(id,userId).first();
    if(old&&old.status!=="left")return json({success:true,invite_url:old.invite_url,reused:true});
    await env.DB.prepare("INSERT INTO appnest_sponsor_events(campaign_id,user_id,event_type) VALUES(?,?,'click')").bind(id,userId).run();
    const expires=Math.min(Math.floor(Date.now()/1000)+30*86400,Math.floor(new Date(campaign.ends_at.replace(" ","T")+"Z").getTime()/1000));
    const tg=await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/createChatInviteLink",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:campaign.channel_id,name:"AN-"+id+"-"+String(userId).slice(-12),member_limit:1,expire_date:expires})});
    const payload=await tg.json().catch(()=>({}));
    if(!tg.ok||!payload.ok||!payload.result?.invite_link)return fail("Не удалось создать ссылку. Проверьте права бота в канале.",502);
    await env.DB.prepare("INSERT INTO appnest_sponsor_invites(campaign_id,user_id,invite_url) VALUES(?,?,?) ON CONFLICT(campaign_id,user_id) DO UPDATE SET invite_url=excluded.invite_url,created_at=datetime('now')").bind(id,userId,payload.result.invite_link).run();
    const saved=await env.DB.prepare("SELECT invite_url FROM appnest_sponsor_invites WHERE campaign_id=? AND user_id=?").bind(id,userId).first();
    return json({success:true,invite_url:saved.invite_url});
  }

  if (path === "/me" && method === "GET") {
    const [favs, history, notes, language, preferences] = await Promise.all([
      env.DB.prepare("SELECT app_id FROM appnest_favorites WHERE user_id=?").bind(userId).all(),
      env.DB.prepare("SELECT d.app_id,a.title,d.created_at FROM appnest_downloads d JOIN appnest_apps a ON a.id=d.app_id WHERE d.user_id=? ORDER BY d.created_at DESC LIMIT 100").bind(userId).all(),
      env.DB.prepare(`SELECT id,title,message,created_at,kind,is_read FROM (
        SELECT id,title,message,created_at,'system' AS kind,0 AS is_read,0 AS user_specific FROM appnest_notifications WHERE active=1
        UNION ALL
        SELECT id,title,message,created_at,kind,CASE WHEN read_at IS NULL THEN 0 ELSE 1 END AS is_read,1 AS user_specific FROM appnest_user_notifications WHERE user_id=?
      ) ORDER BY created_at DESC LIMIT 50`).bind(userId).all(),
      env.DB.prepare("SELECT language FROM users WHERE telegram_id=?").bind(userId).first(),
      env.DB.prepare("SELECT theme,telegram_blocked FROM appnest_user_preferences WHERE user_id=?").bind(userId).first()
    ]);
    return json({success:true,user:session.user,language:language?.language||"ru",theme:preferences?.theme||"system",telegram_blocked:!!preferences?.telegram_blocked,is_admin:session.isAdmin,favorites:(favs.results||[]).map(x=>String(x.app_id)),history:history.results||[],notifications:notes.results||[]});
  }
  if (path === "/me" && method === "PATCH") {
    const b=await readJson(request),result={success:true};
    if(b.language!==undefined){if(!["ru","tj","en"].includes(b.language))return fail("Unsupported language");await env.DB.prepare("UPDATE users SET language=? WHERE telegram_id=?").bind(b.language,userId).run();result.language=b.language;}
    if(b.theme!==undefined){if(!["system","light","dark"].includes(b.theme))return fail("Unsupported theme");await env.DB.prepare("INSERT INTO appnest_user_preferences(user_id,theme) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET theme=excluded.theme,updated_at=datetime('now')").bind(userId,b.theme).run();result.theme=b.theme;}
    if(b.language===undefined&&b.theme===undefined)return fail("No supported profile settings supplied");
    return json(result);
  }
  if(path.startsWith("/notifications/")&&path.endsWith("/read")&&method==="POST"){
    const id=Number(path.split("/")[2]);
    if(!Number.isSafeInteger(id)||id<1)return fail("Некорректный ID уведомления");
    const changed=await env.DB.prepare("UPDATE appnest_user_notifications SET read_at=COALESCE(read_at,datetime('now')) WHERE id=? AND user_id=?").bind(id,userId).run();
    if(!changed.meta?.changes)return fail("Уведомление не найдено",404);
    return json({success:true});
  }
  if (path.startsWith("/favorites/")) {
    const appId = Number(path.split("/")[2]);
    if (!Number.isSafeInteger(appId) || appId < 1) return fail("Некорректное приложение");
    if (method === "POST") {
      await env.DB.prepare("INSERT OR IGNORE INTO appnest_favorites(user_id,app_id) SELECT ?,id FROM appnest_apps WHERE id=? AND status='published'").bind(userId,appId).run();
      await env.DB.prepare("UPDATE appnest_referral_attributions SET status='activated',activated_at=COALESCE(activated_at,datetime('now')) WHERE referred_user_id=? AND status='registered'").bind(String(userId)).run();
      return json({ success:true });
    }
    if (method === "DELETE") { await env.DB.prepare("DELETE FROM appnest_favorites WHERE user_id=? AND app_id=?").bind(userId,appId).run(); return json({success:true}); }
  }
  if (path.startsWith("/apps/") && path.endsWith("/versions") && method === "GET") {
    const id=Number(path.split("/")[2]);
    if(!Number.isSafeInteger(id)||id<1) return fail("Некорректное приложение");
    const {results=[]}=await env.DB.prepare("SELECT v.version,v.version_code,v.min_android,v.size_bytes,v.release_notes,v.created_at FROM appnest_app_versions v JOIN appnest_apps a ON a.id=v.app_id WHERE v.app_id=? AND a.status='published' AND v.status IN ('published','archived') ORDER BY v.version_code DESC LIMIT 30").bind(id).all();
    return json({success:true,versions:results});
  }
  if (path.startsWith("/apps/") && path.endsWith("/download-ticket") && method === "POST") {
    const appId=Number(path.split("/")[2]);
    const app=await env.DB.prepare("SELECT id,apk_key,distribution_mode,price_stars FROM appnest_apps WHERE id=? AND status='published' AND apk_key IS NOT NULL AND apk_key<>''").bind(appId).first();
    if(!app) return fail("Для этого приложения нет Android APK. Откройте App Store или веб-версию.",404);
    if(app.distribution_mode==="paid"){const owned=await env.DB.prepare("SELECT id FROM appnest_app_purchases WHERE app_id=? AND user_id=? AND status='paid' LIMIT 1").bind(appId,userId).first();if(!owned)return json({success:false,payment_required:true,price_stars:Number(app.price_stars||0),error:"Сначала купите приложение за Telegram Stars."},402);}
    const subs=await subscriptionCheck(env,userId);
    if(!subs.allowed) return json({success:false,error:subs.telegram_required?"Для проверки подписки войдите в APPNEST через Telegram.":(subs.unavailable?"Не удалось проверить подписки. Повторите попытку позже.":"Для скачивания необходимо подписаться на каналы"),subscription_required:true,telegram_required:subs.telegram_required===true,mode:subs.telegram_required?"telegram_required":(subs.unavailable?"unavailable":"required"),channels:subs.channels.map(c=>({title:c.title,invite_url:c.invite_url,subscribed:c.subscribed}))},403);
    const bytes=crypto.getRandomValues(new Uint8Array(32)),token=hex(bytes),hash=hex(await crypto.subtle.digest("SHA-256",encoder.encode(token))),expiry=Math.floor(Date.now()/1000)+60;
    const versionRow=await env.DB.prepare("SELECT id FROM appnest_app_versions WHERE app_id=? AND apk_key=(SELECT apk_key FROM appnest_apps WHERE id=?) AND status IN ('published','archived') ORDER BY version_code DESC LIMIT 1").bind(appId,appId).first();
    await env.DB.prepare("INSERT INTO appnest_download_tokens(token_hash,user_id,app_id,version_id,expires_at) VALUES(?,?,?,?,?)").bind(hash,userId,appId,versionRow?.id||null,expiry).run();
    return json({success:true,url:"/api/download/"+token,expires_at:expiry});
  }
  if (path.startsWith("/apps/") && path.endsWith("/download") && method === "POST") {
    const appId=Number(path.split("/")[2]);
    const app=await env.DB.prepare("SELECT id,apk_key,distribution_mode,price_stars FROM appnest_apps WHERE id=? AND status='published' AND apk_key<>''").bind(appId).first();
    if(!app||!app.apk_key)return fail("Приложение не найдено",404);
    if(app.distribution_mode==="paid"){const owned=await env.DB.prepare("SELECT id FROM appnest_app_purchases WHERE app_id=? AND user_id=? AND status='paid' LIMIT 1").bind(appId,userId).first();if(!owned)return fail("Сначала купите приложение за Telegram Stars.",402);}
    const subs=await subscriptionCheck(env,userId);
    if(!subs.allowed)return json({success:false,error:"Для скачивания необходимо выполнить условия подписки",subscription_required:true,channels:subs.channels},403);
    const token=hex(crypto.getRandomValues(new Uint8Array(32))),hash=hex(await crypto.subtle.digest("SHA-256",encoder.encode(token))),expiry=Math.floor(Date.now()/1000)+60;
    await env.DB.prepare("INSERT INTO appnest_download_tokens(token_hash,user_id,app_id,expires_at) VALUES(?,?,?,?)").bind(hash,userId,appId,expiry).run();
    return json({success:true,url:"/api/download/"+token,expires_at:expiry});
  }
  if(path==="/reports"&&method==="POST"){
    const b=await readJson(request),type=clean(b.target_type,16),id=Number(b.target_id),reason=clean(b.reason,80),details=clean(b.details,2000);
    if(!["app","course","review","developer"].includes(type)||!Number.isSafeInteger(id)||id<1||reason.length<3)return fail("Укажите объект, причину и описание жалобы");
    let exists=null;
    if(type==="app")exists=await env.DB.prepare("SELECT id FROM appnest_apps WHERE id=? AND status='published'").bind(id).first();
    else if(type==="course")exists=await env.DB.prepare("SELECT id FROM appnest_courses WHERE id=? AND status='published'").bind(id).first();
    else if(type==="review")exists=await env.DB.prepare("SELECT id FROM appnest_app_reviews WHERE id=? AND status='approved'").bind(id).first();
    else exists=await env.DB.prepare("SELECT telegram_id id FROM users WHERE telegram_id=?").bind(String(id)).first();
    if(!exists)return fail("Объект жалобы не найден",404);
    try{
      const ins=await env.DB.prepare("INSERT INTO appnest_content_reports(reporter_id,target_type,target_id,reason,details) VALUES(?,?,?,?,?)").bind(String(userId),type,id,reason,details).run();
      await audit(env,userId,"content.report",String(ins.meta.last_row_id),type+":"+id);
      return json({success:true,id:ins.meta.last_row_id,status:"open"},201);
    }catch(error){if(String(error?.message||"").includes("UNIQUE"))return fail("Вы уже отправляли жалобу на этот объект",409);throw error;}
  }
  if(path.startsWith("/apps/")&&path.endsWith("/reviews")&&method==="GET"){
    const appId=Number(path.split("/")[2]);
    if(!Number.isSafeInteger(appId)||appId<1)return fail("Некорректное приложение");
    const app=await env.DB.prepare("SELECT id FROM appnest_apps WHERE id=? AND status='published'").bind(appId).first();
    if(!app)return fail("Приложение не найдено",404);
    const [rows,summary]=await Promise.all([
      env.DB.prepare("SELECT r.id,r.rating,r.review_text,r.created_at,u.first_name,u.username FROM appnest_app_reviews r JOIN users u ON u.telegram_id=r.user_id WHERE r.app_id=? AND r.status='approved' ORDER BY r.created_at DESC LIMIT 50").bind(appId).all(),
      env.DB.prepare("SELECT COUNT(*) count,ROUND(AVG(rating),1) average FROM appnest_app_reviews WHERE app_id=? AND status='approved'").bind(appId).first()
    ]);
    return json({success:true,reviews:rows.results||[],summary:{count:Number(summary?.count||0),average:Number(summary?.average||0)}});
  }
  if(path.startsWith("/apps/")&&path.endsWith("/reviews")&&method==="POST"){
    const appId=Number(path.split("/")[2]),body=await readJson(request),rating=Number(body.rating),review=clean(body.review_text,1200);
    if(!Number.isSafeInteger(appId)||appId<1||!Number.isInteger(rating)||rating<1||rating>5)return fail("Оценка должна быть от 1 до 5");
    if(review.length<3)return fail("Напишите отзыв минимум из 3 символов");
    const app=await env.DB.prepare("SELECT id FROM appnest_apps WHERE id=? AND status='published'").bind(appId).first();
    if(!app)return fail("Приложение не найдено",404);
    await env.DB.prepare("INSERT INTO appnest_app_reviews(app_id,user_id,rating,review_text,status) VALUES(?,?,?,?, 'pending') ON CONFLICT(app_id,user_id) DO UPDATE SET rating=excluded.rating,review_text=excluded.review_text,status='pending',updated_at=datetime('now')").bind(appId,userId,rating,review).run();
    return json({success:true,status:"pending",message:"Отзыв отправлен на модерацию."},201);
  }
  if (path === "/feedback" && method === "POST") {
    const body = await readJson(request); const message = clean(body.message,2000);
    if (message.length < 3) return fail("Сообщение слишком короткое");
    await env.DB.prepare("INSERT INTO appnest_feedback(user_id,message) VALUES (?,?)").bind(userId,message).run();
    return json({success:true},201);
  }
  if (path === "/ads" && method === "GET") {
    const {results=[]}=await env.DB.prepare("SELECT id,title,kind,creative_url,target_url FROM appnest_ad_campaigns WHERE active=1 AND starts_at<=datetime('now') AND ends_at>=datetime('now') ORDER BY priority DESC LIMIT 10").all();
    const safeAds=results.filter(ad=>validHttpUrl(ad.target_url)&&(!ad.creative_url||validHttpUrl(ad.creative_url))).slice(0,5);
    const today=new Date().toISOString().slice(0,10),shown=[];
    for(const ad of safeAds){const cap=await env.DB.prepare("SELECT impressions FROM appnest_ad_frequency WHERE user_id=? AND ad_id=? AND day=?").bind(userId,ad.id,today).first();if((cap?.impressions||0)<3)shown.push(ad);}
    return json({success:true,ads:shown,frequency_cap:{impressions_per_ad_per_day:3}});
  }
  if(path.startsWith("/ads/")&&path.endsWith("/report")&&method==="POST"){
    const id=Number(path.split("/")[2]),b=await readJson(request),reason=clean(b.reason,80),details=clean(b.details,2000);
    if(!Number.isSafeInteger(id)||id<1||reason.length<3)return fail("Укажите причину жалобы");
    const ad=await env.DB.prepare("SELECT id FROM appnest_ad_campaigns WHERE id=?").bind(id).first();
    if(!ad)return fail("Рекламная кампания не найдена",404);
    try{
      const inserted=await env.DB.prepare("INSERT INTO appnest_ad_reports(ad_id,reporter_id,reason,details) VALUES(?,?,?,?)").bind(id,String(userId),reason,details).run();
      await audit(env,userId,"ad.report",String(inserted.meta.last_row_id),String(id));
      return json({success:true,id:inserted.meta.last_row_id,status:"open"},201);
    }catch(error){if(String(error?.message||"").includes("UNIQUE"))return fail("Вы уже отправляли жалобу на это объявление",409);throw error;}
  }
  if (path.startsWith("/ads/") && method === "POST" && /\/(impression|click)$/.test(path)) {
    const bits=path.split("/"),id=Number(bits[2]),action=bits[3],today=new Date().toISOString().slice(0,10);
    if(!Number.isSafeInteger(id)||id<1)return fail("Некорректный ID рекламы");
    const ad=await env.DB.prepare("SELECT id FROM appnest_ad_campaigns WHERE id=? AND active=1 AND starts_at<=datetime('now') AND ends_at>=datetime('now')").bind(id).first();
    if(!ad)return fail("Реклама не найдена или кампания завершена",404);
    if(action==="impression"){
      const changed=await env.DB.prepare("INSERT INTO appnest_ad_frequency(user_id,ad_id,day,impressions) VALUES(?,?,?,1) ON CONFLICT(user_id,ad_id,day) DO UPDATE SET impressions=impressions+1 WHERE impressions<3").bind(userId,id,today).run();
      if(!changed.meta?.changes)return json({success:true,recorded:false,limited:true});
      await env.DB.prepare("UPDATE appnest_ad_campaigns SET impressions=impressions+1 WHERE id=?").bind(id).run();
      return json({success:true,recorded:true});
    }
    const clicked=await env.DB.prepare("INSERT INTO appnest_ad_frequency(user_id,ad_id,day,clicks) SELECT ?,?,?,1 WHERE EXISTS(SELECT 1 FROM appnest_ad_frequency WHERE user_id=? AND ad_id=? AND day=? AND impressions>0) ON CONFLICT(user_id,ad_id,day) DO UPDATE SET clicks=clicks+1 WHERE clicks<1").bind(userId,id,today,userId,id,today).run();
    if(!clicked.meta?.changes)return json({success:true,recorded:false,limited:true});
    await env.DB.prepare("UPDATE appnest_ad_campaigns SET clicks=clicks+1 WHERE id=?").bind(id).run();
    return json({success:true,recorded:true});
  }
  if (path === "/subscription/status" && method === "GET") return json({success:true,...await subscriptionCheck(env,userId)});
  if (path.startsWith("/admin/")) {
    const developerRoute=!session.isAdmin&&developerRequest&&(path==="/admin/uploads"||path.startsWith("/admin/uploads/")||path==="/admin/apps/catalog"||/^\/admin\/apps\/\d+$/.test(path));
    if(!session.isAdmin&&!developerRoute) return fail("Недостаточно прав",403);
    const admin = session;
    if(path==="/admin/analytics/overview"&&method==="GET"){
      const daysValue=Number(new URL(request.url).searchParams.get("days")||30);
      const days=[7,30,90,365].includes(daysValue)?daysValue:30;
      const safeFirst=async(sql)=>{try{return await env.DB.prepare(sql).first()||{};}catch(error){console.error("admin analytics query failed",String(error));throw new Error("Не удалось прочитать данные аналитики");}};
      const safeAll=async(sql)=>{try{return (await env.DB.prepare(sql).all()).results||[];}catch(error){console.error("admin analytics query failed",String(error));throw new Error("Не удалось прочитать данные аналитики");}};
      const [totals,daily,topApps,payments,proUsers,growth,visits,visitsByDay,topPages]=await Promise.all([
        safeFirst("SELECT (SELECT COUNT(*) FROM appnest_apps WHERE status='published') apps,(SELECT COUNT(*) FROM users) users,(SELECT COUNT(*) FROM appnest_downloads) downloads,(SELECT COUNT(*) FROM appnest_downloads WHERE created_at>=datetime('now','-7 days')) downloads_7d,(SELECT COUNT(*) FROM appnest_downloads WHERE created_at>=datetime('now','-30 days')) downloads_30d,(SELECT COUNT(*) FROM appnest_downloads WHERE created_at>=datetime('now','-"+days+" days')) downloads_period,(SELECT COUNT(*) FROM appnest_courses WHERE status='published') courses,(SELECT COUNT(*) FROM (SELECT id FROM appnest_pro_payments WHERE status='paid' UNION ALL SELECT id FROM appnest_promotion_payments WHERE status='paid' UNION ALL SELECT id FROM appnest_app_purchases WHERE status='paid' UNION ALL SELECT id FROM appnest_course_payments WHERE status='paid')) purchases,(SELECT COALESCE(SUM(amount_stars),0) FROM (SELECT amount_stars FROM appnest_pro_payments WHERE status='paid' UNION ALL SELECT amount_stars FROM appnest_promotion_payments WHERE status='paid' UNION ALL SELECT amount_stars FROM appnest_app_purchases WHERE status='paid' UNION ALL SELECT amount_stars FROM appnest_course_payments WHERE status='paid')) stars_revenue,(SELECT COUNT(*) FROM (SELECT id FROM appnest_pro_payments WHERE status='paid' AND paid_at>=datetime('now','-"+days+" days') UNION ALL SELECT id FROM appnest_promotion_payments WHERE status='paid' AND paid_at>=datetime('now','-"+days+" days') UNION ALL SELECT id FROM appnest_app_purchases WHERE status='paid' AND paid_at>=datetime('now','-"+days+" days') UNION ALL SELECT id FROM appnest_course_payments WHERE status='paid' AND paid_at>=datetime('now','-"+days+" days'))) purchases_period,(SELECT COALESCE(SUM(amount_stars),0) FROM (SELECT amount_stars FROM appnest_pro_payments WHERE status='paid' AND paid_at>=datetime('now','-"+days+" days') UNION ALL SELECT amount_stars FROM appnest_promotion_payments WHERE status='paid' AND paid_at>=datetime('now','-"+days+" days') UNION ALL SELECT amount_stars FROM appnest_app_purchases WHERE status='paid' AND paid_at>=datetime('now','-"+days+" days') UNION ALL SELECT amount_stars FROM appnest_course_payments WHERE status='paid' AND paid_at>=datetime('now','-"+days+" days'))) stars_revenue_period"),
        safeAll("SELECT day,downloads,new_users,active_users,referrals,campaign_impressions,campaign_clicks FROM appnest_analytics_daily WHERE scope_key='all' AND day>=date('now','-"+days+" days') ORDER BY day DESC LIMIT "+days),
        safeAll("SELECT a.id,a.title,a.downloads,COUNT(d.id) downloads_period FROM appnest_apps a LEFT JOIN appnest_downloads d ON d.app_id=a.id AND d.created_at>=datetime('now','-"+days+" days') WHERE a.status='published' GROUP BY a.id ORDER BY downloads_period DESC,a.downloads DESC LIMIT 10"),
        safeFirst("SELECT COUNT(*) paid_orders,COALESCE(SUM(amount_stars),0) stars FROM (SELECT amount_stars FROM appnest_pro_payments WHERE status='paid' AND paid_at>=datetime('now','-"+days+" days'))"),
        safeFirst("SELECT COUNT(DISTINCT user_id) total FROM appnest_pro_entitlements WHERE status='active' AND starts_at<=datetime('now') AND ends_at>=datetime('now')"),
        safeFirst("SELECT COUNT(*) referrals,(SELECT COUNT(*) FROM appnest_growth_campaigns) campaigns,(SELECT COALESCE(SUM(impressions),0) FROM appnest_growth_campaigns) impressions,(SELECT COALESCE(SUM(clicks),0) FROM appnest_growth_campaigns) clicks FROM appnest_referral_attributions"),
        safeFirst("SELECT COUNT(*) visits_total,COUNT(DISTINCT visitor_key) visitors_total,SUM(CASE WHEN visit_day>=date('now','-7 days') THEN 1 ELSE 0 END) visits_7d,SUM(CASE WHEN visit_day>=date('now','-30 days') THEN 1 ELSE 0 END) visits_30d,COUNT(DISTINCT CASE WHEN visit_day>=date('now','-7 days') THEN visitor_key END) visitors_7d,COUNT(DISTINCT CASE WHEN visit_day>=date('now','-30 days') THEN visitor_key END) visitors_30d,SUM(CASE WHEN visit_day>=date('now','-"+days+" days') THEN 1 ELSE 0 END) visits_period,COUNT(DISTINCT CASE WHEN visit_day>=date('now','-"+days+" days') THEN visitor_key END) visitors_period FROM appnest_page_visits"),
        safeAll("SELECT visit_day day,COUNT(*) visits,COUNT(DISTINCT visitor_key) visitors FROM appnest_page_visits WHERE visit_day>=date('now','-"+days+" days') GROUP BY visit_day ORDER BY visit_day DESC"),
        safeAll("SELECT page_key,COUNT(*) visits,COUNT(DISTINCT visitor_key) visitors FROM appnest_page_visits WHERE visit_day>=date('now','-"+days+" days') GROUP BY page_key ORDER BY visits DESC,page_key LIMIT 10")
      ]);
      const visitTotals={visits_total:Number(visits.visits_total||0),visitors_total:Number(visits.visitors_total||0),visits_7d:Number(visits.visits_7d||0),visits_30d:Number(visits.visits_30d||0),visitors_7d:Number(visits.visitors_7d||0),visitors_30d:Number(visits.visitors_30d||0),visits_period:Number(visits.visits_period||0),visitors_period:Number(visits.visitors_period||0)};
      return json({success:true,period_days:days,totals:{...totals,...visitTotals},daily,top_apps:topApps,payments,active_pro:Number(proUsers.total||0),growth,visits_by_day:visitsByDay,top_pages:topPages,has_activity:visitTotals.visits_total>0||Number(totals.downloads||0)>0});
    }
    if(path==="/admin/autopilot/settings"&&method==="GET"){
      const row=await env.DB.prepare("SELECT enabled,last_run_day,updated_at FROM appnest_autopilot_settings WHERE id=1").first();
      return json({success:true,settings:row||{enabled:0,last_run_day:null}});
    }
    if(path==="/admin/autopilot/settings"&&method==="PUT"){
      const b=await readJson(request);if(typeof b.enabled!=="boolean")return fail("Укажите состояние автопилота");
      await env.DB.prepare("UPDATE appnest_autopilot_settings SET enabled=?,updated_at=datetime('now') WHERE id=1").bind(b.enabled?1:0).run();
      await audit(env,userId,"autopilot.toggle",b.enabled?"enabled":"disabled");
      return json({success:true,enabled:b.enabled});
    }
    if(path==="/admin/autopilot/recommendations"&&method==="GET"){
      const rows=await env.DB.prepare("SELECT id,kind,title,description,priority,status,metrics_json,created_at FROM appnest_autopilot_recommendations ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,created_at DESC LIMIT 100").all();
      return json({success:true,recommendations:rows.results||[]});
    }
    if(path.startsWith("/admin/autopilot/recommendations/")&&method==="PATCH"){
      const id=Number(path.split("/")[4]),b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1||!["approved","dismissed","applied"].includes(b.status))return fail("Укажите корректный статус рекомендации");
      const changed=await env.DB.prepare("UPDATE appnest_autopilot_recommendations SET status=?,updated_at=datetime('now') WHERE id=?").bind(b.status,id).run();
      if(!changed.meta||!changed.meta.changes)return fail("Рекомендация не найдена",404);
      await audit(env,userId,"autopilot.recommendation",String(id),b.status);
      return json({success:true,status:b.status});
    }
    if(path==="/admin/monetization/settings"&&method==="GET"){
      const settings=await env.DB.prepare("SELECT app_min_price_stars,app_commission_percent,fixed_fee_enabled,fixed_fee_stars,paid_apps_enabled,free_apps_enabled,updated_at FROM appnest_monetization_settings WHERE id=1").first();
      return json({success:true,settings:settings||{app_min_price_stars:50,app_commission_percent:15,fixed_fee_enabled:0,fixed_fee_stars:0,paid_apps_enabled:1,free_apps_enabled:1}});
    }
    if(path==="/admin/monetization/settings"&&method==="PUT"){
      const b=await readJson(request),minimum=Number(b.app_min_price_stars),commission=Number(b.app_commission_percent),fixedFee=Number(b.fixed_fee_stars||0);
      if(!Number.isSafeInteger(minimum)||minimum<1||minimum>100000||!Number.isInteger(commission)||commission<0||commission>50||!Number.isSafeInteger(fixedFee)||fixedFee<0||fixedFee>100000||typeof b.fixed_fee_enabled!=="boolean"||typeof b.paid_apps_enabled!=="boolean"||typeof b.free_apps_enabled!=="boolean")return fail("Проверьте минимум, процент, фиксированную комиссию и переключатели");
      await env.DB.prepare("UPDATE appnest_monetization_settings SET app_min_price_stars=?,app_commission_percent=?,fixed_fee_enabled=?,fixed_fee_stars=?,paid_apps_enabled=?,free_apps_enabled=?,updated_by=?,updated_at=datetime('now') WHERE id=1").bind(minimum,commission,b.fixed_fee_enabled?1:0,fixedFee,b.paid_apps_enabled?1:0,b.free_apps_enabled?1:0,userId).run();
      await audit(env,userId,"monetization.settings.update","paid_apps",minimum+" Stars; commission "+commission+"%; fixed "+(b.fixed_fee_enabled?fixedFee:0));
      return json({success:true,settings:{app_min_price_stars:minimum,app_commission_percent:commission,fixed_fee_enabled:b.fixed_fee_enabled?1:0,fixed_fee_stars:fixedFee,paid_apps_enabled:b.paid_apps_enabled?1:0,free_apps_enabled:b.free_apps_enabled?1:0}});
    }
    if(path==="/admin/course-monetization"&&method==="GET"){
      const settings=await env.DB.prepare("SELECT commission_percent,updated_at FROM appnest_course_monetization_settings WHERE id=1").first();
      return json({success:true,settings:settings||{commission_percent:15}});
    }
    if(path==="/admin/course-monetization"&&method==="PUT"){
      const b=await readJson(request),percent=Number(b.commission_percent);
      if(!Number.isInteger(percent)||percent<0||percent>50)return fail("Комиссия курса должна быть целым числом от 0 до 50%");
      await env.DB.prepare("UPDATE appnest_course_monetization_settings SET commission_percent=?,updated_by=?,updated_at=datetime('now') WHERE id=1").bind(percent,String(userId)).run();
      await audit(env,userId,"course.monetization.update","commission",percent+"%");
      return json({success:true,settings:{commission_percent:percent}});
    }
    if(path==="/admin/payments/overview"&&method==="GET"){
      await ensurePromotionProducts(env);
      const [products,promotionProducts,payments,promotionPayments,appPurchases,coursePurchases,appTotals,totals]=await Promise.all([
        env.DB.prepare("SELECT product_key,title,description,price_stars,duration_hours,active FROM appnest_pro_products ORDER BY duration_hours").all(),
        env.DB.prepare("SELECT product_key,title,description,price_stars,duration_days,active FROM appnest_promotion_products ORDER BY duration_days,product_key").all(),
        env.DB.prepare("SELECT p.id,CAST(p.id AS TEXT) payment_ref,p.user_id,p.product_key,p.amount_stars,p.currency,p.status,p.created_at,p.paid_at,p.refunded_at,u.first_name,u.username FROM appnest_pro_payments p LEFT JOIN users u ON u.telegram_id=p.user_id ORDER BY p.id DESC LIMIT 50").all(),
        env.DB.prepare("SELECT p.id,'promo-'||p.id payment_ref,p.user_id,p.product_key,p.amount_stars,p.currency,p.status,p.created_at,p.paid_at,p.refunded_at,u.first_name,u.username FROM appnest_promotion_payments p LEFT JOIN users u ON u.telegram_id=p.user_id ORDER BY p.id DESC LIMIT 50").all(),
        env.DB.prepare("SELECT p.id,'app-'||p.id payment_ref,p.user_id,p.app_id,a.title app_title,p.amount_stars,p.platform_fee_stars,p.developer_net_stars,p.telegram_charge_id,p.provider_charge_id,p.currency,p.status,p.created_at,p.paid_at,p.refunded_at,u.first_name,u.username FROM appnest_app_purchases p JOIN appnest_apps a ON a.id=p.app_id LEFT JOIN users u ON u.telegram_id=p.user_id ORDER BY p.id DESC LIMIT 50").all(),
        env.DB.prepare("SELECT p.id,'course-'||p.id payment_ref,p.user_id,p.course_id,c.title course_title,p.amount_stars,p.telegram_charge_id,p.provider_charge_id,p.currency,p.status,p.created_at,p.paid_at,p.refunded_at,l.platform_fee_stars,l.creator_net_stars,u.first_name,u.username FROM appnest_course_payments p JOIN appnest_courses c ON c.id=p.course_id LEFT JOIN appnest_course_creator_ledger l ON l.payment_id=p.id LEFT JOIN users u ON u.telegram_id=p.user_id ORDER BY p.id DESC LIMIT 50").all(),
        env.DB.prepare("SELECT COUNT(*) orders,COALESCE(SUM(CASE WHEN status='paid' THEN amount_stars ELSE 0 END),0) stars,COALESCE(SUM(CASE WHEN status='paid' THEN platform_fee_stars ELSE 0 END),0) platform_fee_stars,COALESCE(SUM(CASE WHEN status='paid' THEN developer_net_stars ELSE 0 END),0) developer_net_stars,COUNT(DISTINCT CASE WHEN status='paid' THEN user_id END) buyers FROM appnest_app_purchases").first(),
        env.DB.prepare("SELECT COUNT(*) orders,COALESCE(SUM(CASE WHEN status='paid' THEN amount_stars ELSE 0 END),0) stars,COUNT(DISTINCT CASE WHEN status='paid' THEN user_id END) buyers FROM (SELECT user_id,status,amount_stars FROM appnest_pro_payments UNION ALL SELECT user_id,status,amount_stars FROM appnest_promotion_payments UNION ALL SELECT user_id,status,amount_stars FROM appnest_app_purchases UNION ALL SELECT user_id,status,amount_stars FROM appnest_course_payments)").first()
      ]);
      const totalOrders=Number(totals?.orders||0),totalStars=Number(totals?.stars||0),buyers=Number(totals?.buyers||0);
      return json({success:true,products:[...(products.results||[]),...(promotionProducts.results||[])],payments:[...(payments.results||[]),...(promotionPayments.results||[]),...(appPurchases.results||[]),...(coursePurchases.results||[])].sort((a,b)=>Number(b.id)-Number(a.id)).slice(0,100),app_totals:appTotals||{orders:0,stars:0,buyers:0},totals:{orders:totalOrders,stars:totalStars,buyers}});
    }
    if(path.startsWith("/admin/payments/products/")&&method==="PATCH"){
      const key=clean(path.split("/")[4],24),b=await readJson(request),stars=Number(b.price_stars),active=typeof b.active==="boolean"?b.active:null;
      const promotionKeys=["promo_featured_7","promo_featured_30","promo_category_7","promo_category_30"];
      if(!["pro_day","pro_30d",...promotionKeys].includes(key)||!Number.isInteger(stars)||stars<1||stars>10000||active===null)return fail("Цена должна быть 1–10000 Stars и укажите доступность тарифа");
      const changed=promotionKeys.includes(key)
        ? await env.DB.prepare("UPDATE appnest_promotion_products SET price_stars=?,active=?,updated_at=datetime('now') WHERE product_key=?").bind(stars,active?1:0,key).run()
        : await env.DB.prepare("UPDATE appnest_pro_products SET price_stars=?,active=?,updated_at=datetime('now') WHERE product_key=?").bind(stars,active?1:0,key).run();
      if(!changed.meta||!changed.meta.changes)return fail("Тариф не найден",404);
      await audit(env,userId,"payments.product.update",key,String(stars)+" XTR");
      return json({success:true,product_key:key,price_stars:stars,active});
    }
    if(path.startsWith("/admin/payments/")&&path.endsWith("/refund")&&method==="POST"){
      if(!env.BOT_TOKEN)return fail("Telegram Bot не настроен",503);
      const paymentRef=path.split("/")[3],appPayment=paymentRef.startsWith("app-"),promotionPayment=paymentRef.startsWith("promo-"),coursePayment=paymentRef.startsWith("course-"),id=Number(appPayment?paymentRef.slice(4):promotionPayment?paymentRef.slice(6):coursePayment?paymentRef.slice(7):paymentRef);
      if(!Number.isSafeInteger(id)||id<1)return fail("Некорректный платёж",400);
      const payment=appPayment
        ? await env.DB.prepare("SELECT id,user_id,status,telegram_charge_id,app_id,payout_status FROM appnest_app_purchases WHERE id=?").bind(id).first()
        : promotionPayment
          ? await env.DB.prepare("SELECT id,user_id,status,telegram_charge_id,product_key,promotion_id FROM appnest_promotion_payments WHERE id=?").bind(id).first()
          : coursePayment
            ? await env.DB.prepare("SELECT p.id,p.user_id,p.status,p.telegram_charge_id,p.enrollment_id,e.invite_url FROM appnest_course_payments p JOIN appnest_course_enrollments e ON e.id=p.enrollment_id WHERE p.id=?").bind(id).first()
            : await env.DB.prepare("SELECT id,user_id,status,telegram_charge_id,product_key FROM appnest_pro_payments WHERE id=?").bind(id).first();
      if(!payment)return fail("Платёж не найден",404);
      if(payment.status!=="paid"||!payment.telegram_charge_id)return fail("Возврат доступен только для подтверждённого платежа",409);
      if(appPayment||coursePayment){
        const sourceType=appPayment?"app":"course";
        const reserved=await env.DB.prepare("SELECT p.id,p.status request_status,t.status ton_status FROM appnest_creator_payout_items i JOIN appnest_creator_payout_requests p ON p.id=i.payout_request_id LEFT JOIN appnest_ton_payouts t ON t.payout_request_id=p.id WHERE i.source_type=? AND i.source_id=? ORDER BY p.id DESC LIMIT 1").bind(sourceType,id).first();
        const creatorLedger=coursePayment?await env.DB.prepare("SELECT payout_status FROM appnest_course_creator_ledger WHERE payment_id=?").bind(id).first():null;
        const sourcePayoutStatus=appPayment?String(payment.payout_status||"pending"):String(creatorLedger?.payout_status||"pending");
        if(reserved&&["pending","approved","paid"].includes(reserved.request_status))return fail("Покупка уже зарезервирована в заявке автора на выплату. Сначала отклони заявку, если перевод ещё не отправлен. Если выплата уже подтверждена, сначала требуется отдельное урегулирование с автором.",409);
        if(reserved&&["processing","broadcast","confirmed","manual_review"].includes(reserved.ton_status))return fail("Результат выплаты автору уже отправляется или требует проверки. Возврат временно заблокирован, чтобы не списать деньги у покупателя и одновременно выплатить их автору.",409);
        if(!reserved&&["requested","paid"].includes(sourcePayoutStatus))return fail("Начисление уже зарезервировано или выплачено автору. Сначала требуется урегулирование выплаты.",409);
      }
      const response=await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/refundStarPayment",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({user_id:Number(payment.user_id),telegram_payment_charge_id:payment.telegram_charge_id})});
      const data=await response.json().catch(()=>({}));
      if(!response.ok||!data.ok)return fail("Telegram не подтвердил возврат. Проверьте платёж и повторите позже.",502);
      if(appPayment){
        await env.DB.batch([
          env.DB.prepare("UPDATE appnest_app_purchases SET status='refunded',payout_status='refunded',refunded_at=datetime('now') WHERE id=? AND status='paid'").bind(id),
          env.DB.prepare("UPDATE appnest_platform_fee_ledger SET status='refunded',refunded_at=datetime('now') WHERE source_type='app' AND source_id=?").bind(id)
        ]);
      }else if(coursePayment){
        if(payment.invite_url){try{await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/revokeChatInviteLink",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:(await env.DB.prepare("SELECT telegram_channel_id FROM appnest_courses WHERE id=(SELECT course_id FROM appnest_course_payments WHERE id=?)").bind(id).first())?.telegram_channel_id,invite_link:payment.invite_url})});}catch{}}
        await env.DB.prepare("UPDATE appnest_course_payments SET status='refunded',refunded_at=datetime('now') WHERE id=? AND status='paid'").bind(id).run();
        await env.DB.prepare("UPDATE appnest_course_enrollments SET status='rejected',payment_status='unpaid',invite_url='',invite_expires_at=NULL,invite_error='Payment refunded',updated_at=datetime('now') WHERE id=?").bind(payment.enrollment_id).run();
        await env.DB.batch([
          env.DB.prepare("UPDATE appnest_course_creator_ledger SET payout_status='refunded' WHERE payment_id=?").bind(id),
          env.DB.prepare("UPDATE appnest_platform_fee_ledger SET status='refunded',refunded_at=datetime('now') WHERE source_type='course' AND source_id=?").bind(id)
        ]);
      }else if(promotionPayment){
        await env.DB.prepare("UPDATE appnest_promotion_payments SET status='refunded',refunded_at=datetime('now') WHERE id=? AND status='paid'").bind(id).run();
        await env.DB.prepare("UPDATE appnest_app_promotions SET payment_status='refunded',status='rejected',ends_at=datetime('now'),updated_at=datetime('now') WHERE id=?").bind(payment.promotion_id).run();
      }else{
        await env.DB.prepare("UPDATE appnest_pro_payments SET status='refunded',refunded_at=datetime('now') WHERE id=? AND status='paid'").bind(id).run();
        await rebuildStarEntitlements(env,payment.user_id);
      }
      await audit(env,userId,"payment.stars.refund",String(id),appPayment?"app_purchase":coursePayment?"course":promotionPayment?"promotion":"pro");
      return json({success:true,refunded:true});
    }
    if(path==="/admin/growth/overview"&&method==="GET"){
      const [referrals,campaigns,partners]=await Promise.all([
        env.DB.prepare("SELECT COUNT(*) total,COUNT(DISTINCT referrer_id) inviters FROM appnest_referral_attributions").first(),
        env.DB.prepare("SELECT id,title,message,cta_label,target_url,target_category,status,starts_at,ends_at,impressions,clicks,CASE WHEN impressions>0 THEN ROUND(clicks*100.0/impressions,2) ELSE 0 END ctr FROM appnest_growth_campaigns ORDER BY id DESC LIMIT 50").all(),
        env.DB.prepare("SELECT id,name,contact_url,notes,status,permission_confirmed,created_at FROM appnest_growth_partners ORDER BY id DESC LIMIT 100").all()
      ]);
      return json({success:true,referrals:referrals||{total:0,inviters:0},campaigns:campaigns.results||[],partners:partners.results||[]});
    }
    if(path==="/admin/growth/campaigns"&&method==="POST"){
      const b=await readJson(request),title=clean(b.title,120),message=clean(b.message,1000),cta=clean(b.cta_label,40),target=clean(b.target_url,500),category=clean(b.target_category,80),starts=clean(b.starts_at,32),ends=clean(b.ends_at,32);
      let parsed;try{parsed=new URL(target);}catch{return fail("Укажите корректную HTTPS-ссылку");}
      if(!title||!message||parsed.protocol!=="https:"||!starts||!ends||!Number.isFinite(Date.parse(starts))||!Number.isFinite(Date.parse(ends))||Date.parse(ends)<=Date.parse(starts))return fail("Заполните название, текст, HTTPS-ссылку и корректный период кампании");
      const created=await env.DB.prepare("INSERT INTO appnest_growth_campaigns(title,message,cta_label,target_url,target_category,starts_at,ends_at,created_by) VALUES(?,?,?,?,?,?,?,?)").bind(title,message,cta,target,category,starts,ends,userId).run();
      await audit(env,userId,"growth.campaign.create",String(created.meta?.last_row_id||""));
      return json({success:true,id:created.meta?.last_row_id,status:"draft"},201);
    }
    if(path.startsWith("/admin/growth/campaigns/")&&method==="PATCH"){
      const id=Number(path.split("/")[4]),b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1)return fail("Некорректный ID кампании");
      const current=await env.DB.prepare("SELECT * FROM appnest_growth_campaigns WHERE id=?").bind(id).first();
      if(!current)return fail("Кампания не найдена",404);
      const title=b.title===undefined?current.title:clean(b.title,120),message=b.message===undefined?current.message:clean(b.message,1000),cta=b.cta_label===undefined?current.cta_label:clean(b.cta_label,40),target=b.target_url===undefined?current.target_url:clean(b.target_url,500),category=b.target_category===undefined?current.target_category:clean(b.target_category,80),starts=b.starts_at===undefined?current.starts_at:clean(b.starts_at,32),ends=b.ends_at===undefined?current.ends_at:clean(b.ends_at,32),status=b.status===undefined?current.status:b.status;
      let parsed;try{parsed=new URL(target);}catch{return fail("Укажите корректную HTTPS-ссылку");}
      if(!title||!message||parsed.protocol!=="https:"||!Number.isFinite(Date.parse(starts))||!Number.isFinite(Date.parse(ends))||Date.parse(ends)<=Date.parse(starts))return fail("Проверьте название, текст, HTTPS-ссылку и период кампании");
      if(!["active","paused","draft","archived"].includes(status))return fail("Допустимые статусы: active, paused, draft, archived");
      const changed=await env.DB.prepare("UPDATE appnest_growth_campaigns SET title=?,message=?,cta_label=?,target_url=?,target_category=?,starts_at=?,ends_at=?,status=?,updated_at=datetime('now') WHERE id=?").bind(title,message,cta,target,category,starts,ends,status,id).run();
      if(!changed.meta?.changes)return fail("Кампания не обновлена",409);
      await audit(env,userId,b.status!==undefined?"growth.campaign.status":"growth.campaign.update",String(id),status);
      return json({success:true,status,ctr:Number(current.impressions)>0?Number(current.clicks)/Number(current.impressions):0});
    }
    if(path.startsWith("/admin/growth/campaigns/")&&method==="DELETE"){
      const id=Number(path.split("/")[4]);
      if(!Number.isSafeInteger(id)||id<1)return fail("Некорректный ID кампании");
      const changed=await env.DB.prepare("DELETE FROM appnest_growth_campaigns WHERE id=?").bind(id).run();
      if(!changed.meta?.changes)return fail("Кампания не найдена",404);
      await audit(env,userId,"growth.campaign.delete",String(id));
      return json({success:true});
    }
    if(path==="/admin/growth/partners"&&method==="POST"){
      const b=await readJson(request),name=clean(b.name,120),contact=clean(b.contact_url,500),notes=clean(b.notes,1000),permission= b.permission_confirmed===true;
      if(!name)return fail("Укажите имя партнёра");
      if(contact){try{if(new URL(contact).protocol!=="https:")return fail("Контактная ссылка должна использовать HTTPS");}catch{return fail("Некорректная контактная ссылка");}}
      const created=await env.DB.prepare("INSERT INTO appnest_growth_partners(name,contact_url,notes,permission_confirmed) VALUES(?,?,?,?)").bind(name,contact,notes,permission?1:0).run();
      await audit(env,userId,"growth.partner.create",String(created.meta?.last_row_id||""));
      return json({success:true,id:created.meta?.last_row_id,status:"prospect",permission_confirmed:false},201);
    }
    if(path.startsWith("/admin/growth/partners/")&&method==="PATCH"){
      const id=Number(path.split("/")[4]),b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1||!["prospect","approved","contacted","replied","active","declined"].includes(b.status)||typeof b.permission_confirmed!=="boolean")return fail("Укажите допустимый статус и подтверждение разрешения на контакт");
      if(["contacted","active"].includes(b.status)&&!b.permission_confirmed)return fail("Перед контактом или активацией необходимо подтвердить разрешение партнёра",409);
      const changed=await env.DB.prepare("UPDATE appnest_growth_partners SET status=?,permission_confirmed=?,updated_at=datetime('now') WHERE id=?").bind(b.status,b.permission_confirmed?1:0,id).run();
      if(!changed.meta?.changes)return fail("Партнёр не найден",404);
      await audit(env,userId,"growth.partner.status",String(id),b.status);
      return json({success:true,status:b.status,permission_confirmed:b.permission_confirmed});
    }

    if(path==="/admin/subscriptions-enabled"&&method==="GET"){
      const row=await env.DB.prepare("SELECT value FROM appnest_settings WHERE key='subscriptions_enabled'").first();
      return json({success:true,enabled:row?row.value==="true":env.TELEGRAM_SUBSCRIPTIONS_ENABLED==="true"});
    }
    if(path==="/admin/subscriptions-enabled"&&method==="PUT"){
      const b=await readJson(request);if(typeof b.enabled!=="boolean")return fail("Укажите enabled: true или false");
      await env.DB.prepare("INSERT INTO appnest_settings(key,value) VALUES('subscriptions_enabled',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(b.enabled?"true":"false").run();
      await audit(env,userId,"subscription.enabled",b.enabled?"true":"false");
      return json({success:true,enabled:b.enabled});
    }
    if(path==="/admin/recovery-codes"&&method==="POST"){
      const codes=Array.from({length:8},()=>hex(crypto.getRandomValues(new Uint8Array(16))));
      await env.DB.prepare("DELETE FROM appnest_admin_recovery_codes WHERE user_id=?").bind(userId).run();
      await env.DB.batch(await Promise.all(codes.map(async code=>{
        const hash=hex(await crypto.subtle.digest("SHA-256",encoder.encode(code)));
        return env.DB.prepare("INSERT INTO appnest_admin_recovery_codes(user_id,code_hash) VALUES(?,?)").bind(userId,hash);
      })));
      await audit(env,userId,"admin.recovery_codes.rotate","8 codes");
      return json({success:true,codes,warning:"Сохраните коды сейчас. Повторно показать их нельзя."});
    }
    if(path==="/admin/recovery-codes"&&method==="DELETE"){
      await env.DB.prepare("DELETE FROM appnest_admin_recovery_codes WHERE user_id=?").bind(userId).run();
      await audit(env,userId,"admin.recovery_codes.revoke","all");
      return json({success:true});
    }
    if(path==="/admin/diagnostics"&&method==="GET"){
      const result={api:{status:"ok"},database:{status:"unknown"},storage:{status:env.FILES?"configured":"missing"},telegram:{status:env.BOT_TOKEN?"unknown":"missing"}};
      try{await env.DB.prepare("SELECT 1 AS ok").first();result.database={status:"ok"};}catch{result.database={status:"error"};}
      if(env.FILES){try{await env.FILES.head("appnest-health-check-nonexistent");result.storage={status:"ok"};}catch{result.storage={status:"error"};}}
      if(env.BOT_TOKEN){
        try{const response=await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getMe");const data=await response.json();result.telegram=data.ok?{status:"ok",username:data.result?.username||null}:{status:"error"};}
        catch{result.telegram={status:"error"};}
      }
      return json({success:true,checks:result});
    }
    if(path==="/admin/diagnostics/channel"&&method==="POST"){
      if(!env.BOT_TOKEN)return fail("BOT_TOKEN не настроен",503);
      const b=await readJson(request);
      let chat=clean(b.chat_id,120);
      chat=chat.replace("https://t.me/","").replace("http://t.me/","").replace("https://telegram.me/","").replace(/^@/,"").replace(/\/$/,"");
      if(!/^[A-Za-z0-9_]{5,32}$/.test(chat))return fail("Укажите публичный канал в формате @username или https://t.me/username");
      const [chatResponse,meResponse]=await Promise.all([
        fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getChat",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:"@"+chat})}),
        fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getMe")
      ]);
      const [chatData,meData]=await Promise.all([chatResponse.json(),meResponse.json()]);
      if(!chatData.ok||!meData.ok)return fail("Telegram не смог открыть канал. Проверьте ссылку и доступ бота.",502);
      const memberResponse=await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getChatMember",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:chatData.result.id,user_id:meData.result.id})});
      const memberData=await memberResponse.json();
      const botIsAdmin=memberData.ok&&["creator","administrator"].includes(memberData.result?.status);
      if(!botIsAdmin)return json({success:false,bot_is_admin:false,channel:{id:String(chatData.result.id),title:clean(chatData.result.title,120),username:chatData.result.username||chat},error:"Бот найден, но не является администратором канала."},409);
      await env.DB.prepare("INSERT INTO appnest_required_channels(chat_id,title,invite_url,enabled) VALUES(?,?,?,0) ON CONFLICT(chat_id) DO UPDATE SET title=excluded.title,invite_url=excluded.invite_url").bind(String(chatData.result.id),clean(chatData.result.title,120),"https://t.me/"+(chatData.result.username||chat)).run();
      await audit(env,userId,"channel.verify",String(chatData.result.id),"bot admin confirmed; disabled");
      return json({success:true,bot_is_admin:true,enabled:false,channel:{id:String(chatData.result.id),title:clean(chatData.result.title,120),username:chatData.result.username||chat},message:"Канал подключён в тестовом режиме: обязательная подписка пока выключена."});
    }
    if (path === "/admin/telegram/menu-button" && method === "POST") {
      if (!env.BOT_TOKEN) return fail("BOT_TOKEN не настроен", 503);
      const telegramResponse = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/setChatMenuButton", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          menu_button: {
            type: "web_app",
            text: "Открыть APPNEST",
            web_app: { url: miniAppUrl(env) + "/" }
          }
        })
      });
      const telegramResult = await telegramResponse.json().catch(() => ({}));
      if (!telegramResponse.ok || !telegramResult.ok) {
        const retry = telegramResult.parameters?.retry_after;
        const message = clean(telegramResult.description || "Не удалось настроить кнопку Telegram", 300);
        return fail(retry ? message + " (повторите через " + retry + " сек.)" : message, telegramResponse.status === 429 ? 429 : 502);
      }
      await audit(env, userId, "telegram.menu_button", "appnest-pages");
      return json({ success: true, text: "Открыть APPNEST" });
    }


    if (path === "/admin/categories" && method === "GET") {
      const {results=[]}=await env.DB.prepare("SELECT id,slug,title,icon,sort_order FROM appnest_categories ORDER BY sort_order,title").all();
      return json({success:true,categories:results});
    }
    if (path === "/admin/categories" && method === "POST") {
      const b=await readJson(request), slug=clean(b.slug,60).toLowerCase().replace(/[^a-z0-9_-]/g,"-"),title=clean(b.title,100),icon=clean(b.icon,20);
      if(!slug||!title) return fail("Укажите slug и название категории");
      const existing=await env.DB.prepare("SELECT id FROM appnest_categories WHERE slug=?").bind(slug).first();
      if(existing) return fail("Категория с таким slug уже существует",409);
      await env.DB.prepare("INSERT INTO appnest_categories(slug,title,icon,sort_order) VALUES(?,?,?,?)").bind(slug,title,icon,Number(b.sort_order)||0).run();
      await audit(env,userId,"category.create",slug); return json({success:true},201);
    }
    if (path.startsWith("/admin/categories/") && method === "PATCH") {
      const id=Number(path.split("/")[3]), b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1) return fail("Некорректная категория");
      const title=clean(b.title,100),icon=clean(b.icon,20),order=Number(b.sort_order);
      if(!title) return fail("Укажите название");
      const changed=await env.DB.prepare("UPDATE appnest_categories SET title=?,icon=?,sort_order=? WHERE id=?").bind(title,icon,Number.isFinite(order)?order:0,id).run();
      if(!changed.meta?.changes) return fail("Категория не найдена",404);
      await audit(env,userId,"category.update",String(id)); return json({success:true});
    }
    if (path.startsWith("/admin/categories/") && method === "DELETE") {
      const id=Number(path.split("/")[3]);
      if(!Number.isSafeInteger(id)||id<1) return fail("Некорректная категория");
      const category=await env.DB.prepare("SELECT slug FROM appnest_categories WHERE id=?").bind(id).first();
      if(!category) return fail("Категория не найдена",404);
      const used=await env.DB.prepare("SELECT COUNT(*) n FROM appnest_apps WHERE category=?").bind(category.slug).first();
      if(used?.n) return fail("Категория используется приложениями",409);
      const changed=await env.DB.prepare("DELETE FROM appnest_categories WHERE id=?").bind(id).run();
      if(!changed.meta?.changes) return fail("Категория не найдена",404);
      await audit(env,userId,"category.delete",String(id)); return json({success:true});
    }
    if (path === "/admin/uploads" && method === "POST") {
      if(!env.FILES) return fail("R2 binding FILES не настроен",503);
      const b=await readJson(request),kind=clean(b.kind,20),size=Number(b.size_bytes),name=clean(b.filename,160),mime=clean(b.content_type,100);
      const appId=b.app_id==null?null:Number(b.app_id);
      if(b.app_id!=null&&(!Number.isSafeInteger(appId)||appId<1)) return fail("Некорректный app_id");
      const isApk=kind==="apk",isImage=["icon","banner","screenshot"].includes(kind);
      if((!isApk&&!isImage)||!Number.isSafeInteger(size)||size<(isApk?8:1)||size>Number(isApk?(env.MAX_APK_BYTES||2147483648):10485760)) return fail("Недопустимый тип или размер файла",413);
      if(isApk&&!name.toLowerCase().endsWith(".apk")) return fail("Требуется APK-файл");
      if(isImage&&!["image/png","image/jpeg","image/webp"].includes(mime)) return fail("Поддерживаются только PNG, JPEG и WebP");
      const meta={kind,filename:name,content_type:isApk?"application/vnd.android.package-archive":mime,app_id:appId,version:clean(b.version,40),version_code:Number(b.version_code)||0,min_android:clean(b.min_android,40),release_notes:clean(b.release_notes,2000),metadata:b.metadata||{}};
      if(isApk && (!meta.version || !Number.isSafeInteger(meta.version_code) || meta.version_code<1)) return fail("Укажите версию и version_code");
      if(isImage && size>10*1024*1024) return fail("Изображение превышает 10 МБ",413);
      if(appId && (!Number.isSafeInteger(appId)||appId<1)) return fail("Некорректный app_id");
      if(appId){
        const app=await env.DB.prepare("SELECT id,version_code,created_by,status FROM appnest_apps WHERE id=?").bind(appId).first();
        if(!app||(!session.isAdmin&&String(app.created_by)!==String(userId))) return fail("Приложение не найдено среди ваших",404);
        if(app.status==="pending_review")return fail("Сначала дождитесь решения модератора по текущей заявке",409);
        if(isApk&&meta.version_code<=Number(app.version_code||0)) return fail("version_code должен быть больше текущей версии",409);
      }
      const key=(isApk?"apk/":"media/")+crypto.randomUUID()+(isApk?".apk":mime==="image/png"?".png":mime==="image/webp"?".webp":".jpg");
      const mp=await createMultipart(env,key,meta.content_type),id=crypto.randomUUID(),expiry=Math.floor(Date.now()/1000)+86400;
      await env.DB.prepare("INSERT INTO appnest_upload_sessions(id,owner_id,app_id,object_key,r2_upload_id,metadata_json,expected_size,client_sha256,expires_at) VALUES(?,?,?,?,?,?,?,?,?)").bind(id,userId,appId,key,mp.uploadId,JSON.stringify(meta),size,clean(b.sha256,64).toLowerCase(),expiry).run();
      return json({success:true,upload_id:id,object_key:key,part_size:8388608,expires_at:expiry},201);
    }
    if(path.startsWith("/admin/uploads/")&&method==="GET"&&!path.endsWith("/parts")&&!path.endsWith("/complete")){
      const id=path.split("/")[3],session=await uploadOwner(env,id,userId);
      if(!session)return fail("Загрузка не найдена или истекла",404);
      const {results=[]}=await env.DB.prepare("SELECT part_number,size_bytes FROM appnest_upload_parts WHERE upload_id=? ORDER BY part_number").bind(id).all();
      return json({success:true,upload_id:id,status:session.status,expected_size:session.expected_size,part_size:8388608,parts:results.map(p=>Number(p.part_number))});
    }
    if (path.startsWith("/admin/uploads/") && path.endsWith("/parts") && method === "PUT") {
      if(!env.FILES) return fail("R2 binding FILES не настроен",503);
      const bits=path.split("/"),id=bits[3],part=Number(url.searchParams.get("part_number"));
      const session=await uploadOwner(env,id,userId);
      if(!session) return fail("Загрузка не найдена или истекла",404);
      if(!Number.isSafeInteger(part)||part<1||part>10000) return fail("Некорректный номер части");
      const partSize=8388608,expectedParts=Math.ceil(session.expected_size/partSize);
      if(part>expectedParts) return fail("Номер части превышает ожидаемое количество");
      const length=Number(request.headers.get("content-length")||0);
      const expectedLength=part===expectedParts?session.expected_size-partSize*(expectedParts-1):partSize;
      if(!length||length!==expectedLength) return fail("Размер части не совпадает с ожидаемым размером R2 multipart",413);
      const current=await env.DB.prepare("SELECT COALESCE(SUM(size_bytes),0) n FROM appnest_upload_parts WHERE upload_id=? AND part_number<>?").bind(id,part).first();
      if((current?.n||0)+length>session.expected_size) return fail("Части превышают заявленный размер",413);
      const upload=env.FILES.resumeMultipartUpload(session.object_key,session.r2_upload_id);
      const result=await upload.uploadPart(part,request.body);
      await env.DB.prepare("INSERT INTO appnest_upload_parts(upload_id,part_number,etag,size_bytes) VALUES(?,?,?,?) ON CONFLICT(upload_id,part_number) DO UPDATE SET etag=excluded.etag,size_bytes=excluded.size_bytes").bind(id,part,result.etag,length).run();
      return json({success:true,part_number:part,etag:result.etag,size_bytes:length});
    }
    if (path.startsWith("/admin/uploads/") && path.endsWith("/complete") && method === "POST") {
      if(!env.FILES) return fail("R2 binding FILES не настроен",503);
      const id=path.split("/")[3];
      const session=await uploadOwner(env,id,userId);
      if(!session){
        const completed=await env.DB.prepare("SELECT app_id,object_key,metadata_json FROM appnest_upload_sessions WHERE id=? AND owner_id=? AND status='completed'").bind(id,userId).first();
        if(completed){
          const meta=safeJson(completed.metadata_json);
          const app=meta.kind==="apk"&&completed.app_id
            ? await env.DB.prepare("SELECT apk_sha256 FROM appnest_apps WHERE id=?").bind(completed.app_id).first()
            : null;
          return json({success:true,app_id:completed.app_id,object_key:completed.object_key,sha256:app?.apk_sha256||null});
        }
        return fail("Загрузка не найдена или истекла",404);
      }
      const meta=safeJson(session.metadata_json);
      if(meta.kind==="apk"&&!session.app_id){
        const data=meta.metadata||{};
        if(!clean(data.title,100)||!clean(data.description,5000)||!clean(data.category,80)) return fail("Для нового приложения нужны title, description и category");
      }
      if(meta.kind!=="apk"&&!session.app_id) return fail("Для медиафайла нужен app_id");
      if(session.app_id){
        const existing=await env.DB.prepare("SELECT id,created_by FROM appnest_apps WHERE id=?").bind(session.app_id).first();
        if(!existing||(!session.isAdmin&&String(existing.created_by)!==String(userId))) return fail("Приложение не найдено среди ваших",404);
      }
      const {results:parts=[]}=await env.DB.prepare("SELECT part_number,etag,size_bytes FROM appnest_upload_parts WHERE upload_id=? ORDER BY part_number").bind(id).all();
      const total=parts.reduce((n,p)=>n+p.size_bytes,0);
      if(!parts.length||total!==session.expected_size||parts.some((p,i)=>p.part_number!==i+1)) return fail("Не все части загружены или размер не совпадает",409);
      let stored=await env.FILES.get(session.object_key);
      if(!stored){
        const upload=env.FILES.resumeMultipartUpload(session.object_key,session.r2_upload_id);
        await upload.complete(parts.map(p=>({partNumber:p.part_number,etag:p.etag})));
        stored=await env.FILES.get(session.object_key);
      }
      if(!stored||stored.size!==session.expected_size){await env.FILES.delete(session.object_key);await env.DB.prepare("UPDATE appnest_upload_sessions SET status='failed' WHERE id=?").bind(id).run();return fail("Размер готового объекта не совпадает с заявленным",422);}
      let verifiedApkSha=null;
      if(meta.kind==="apk"){
        const signatureObject=await env.FILES.get(session.object_key,{range:{offset:0,length:4}});
        const sig=new Uint8Array(await signatureObject.arrayBuffer());
        if(sig.length<4||sig[0]!==0x50||sig[1]!==0x4b||sig[2]!==0x03||sig[3]!==0x04){ await env.FILES.delete(session.object_key); await env.DB.prepare("UPDATE appnest_upload_sessions SET status='failed' WHERE id=?").bind(id).run(); return fail("Файл не имеет ZIP-сигнатуру"); }
        if(!(await validateApkArchive(env,session.object_key,stored.size))){await env.FILES.delete(session.object_key);await env.DB.prepare("UPDATE appnest_upload_sessions SET status='failed' WHERE id=?").bind(id).run();return fail("APK не является корректным Android-пакетом: отсутствует или повреждён AndroidManifest.xml",422);}
        const suppliedSha=clean(session.client_sha256,64);
        if(suppliedSha && !/^[a-f0-9]{64}$/.test(suppliedSha)){await env.FILES.delete(session.object_key);await env.DB.prepare("UPDATE appnest_upload_sessions SET status='failed' WHERE id=?").bind(id).run();return fail("Некорректный SHA-256");}
        const actualSha=await sha256Readable(stored.body);
        if(suppliedSha && actualSha!==suppliedSha){await env.FILES.delete(session.object_key);await env.DB.prepare("UPDATE appnest_upload_sessions SET status='failed' WHERE id=?").bind(id).run();return fail("SHA-256 не совпадает: файл повреждён или изменён",422);}
        const sha=actualSha; verifiedApkSha=sha;
        if(session.app_id){
          const app=await env.DB.prepare("SELECT id,apk_key,status FROM appnest_apps WHERE id=?").bind(session.app_id).first();
          if(!app)return fail("Приложение не найдено",404);
          const known=await env.DB.prepare("SELECT id FROM appnest_app_versions WHERE app_id=? AND apk_key=?").bind(session.app_id,session.object_key).first();
          if(!known){
            if(app.status==="published"){
              await env.DB.prepare("INSERT INTO appnest_app_versions(app_id,version,version_code,min_android,size_bytes,apk_key,sha256,release_notes,status) VALUES(?,?,?,?,?,?,?,?, 'pending')").bind(session.app_id,meta.version,meta.version_code,meta.min_android,total,session.object_key,sha,meta.release_notes).run();
            }else{
              await env.DB.prepare("INSERT INTO appnest_app_versions(app_id,version,version_code,min_android,size_bytes,apk_key,sha256,release_notes,status) VALUES(?,?,?,?,?,?,?,?, 'published')").bind(session.app_id,meta.version,meta.version_code,meta.min_android,total,session.object_key,sha,meta.release_notes).run();
              await env.DB.prepare("UPDATE appnest_apps SET version=?,version_code=?,min_android=?,size_bytes=?,apk_key=?,apk_sha256=?,updated_at=datetime('now') WHERE id=?").bind(meta.version,meta.version_code,meta.min_android,total,session.object_key,sha,session.app_id).run();
            }
          }
        } else {
          const data=meta.metadata||{},title=clean(data.title,100),description=clean(data.description,5000),developer=clean(data.developer,120),category=clean(data.category,80),distributionMode=data.distribution_mode==="paid"?"paid":"free",priceStars=distributionMode==="paid"?Number(data.price_stars):0;
          const monetization=await env.DB.prepare("SELECT app_min_price_stars,paid_apps_enabled,free_apps_enabled FROM appnest_monetization_settings WHERE id=1").first();
          const minPrice=Number(monetization?.app_min_price_stars||50);
          if(!Number.isSafeInteger(priceStars)||priceStars<0||priceStars>10000||(distributionMode==="paid"&&(priceStars<minPrice||data.terms_accepted!==true||!safeArray(platforms).includes("android"))))return fail("Платная публикация требует Android APK, цену не ниже "+minPrice+" Stars и согласие с условиями");
          if(monetization&&((distributionMode==="paid"&&Number(monetization.paid_apps_enabled)!==1)||(distributionMode==="free"&&Number(monetization.free_apps_enabled)!==1)))return fail("Этот тип публикации временно отключён администратором",503);
          if(!title||!description||!category){ await env.FILES.delete(session.object_key); return fail("Для нового приложения нужны title, description и category"); }
          const existingApp=await env.DB.prepare("SELECT id FROM appnest_apps WHERE apk_key=?").bind(session.object_key).first();
          if(existingApp) session.app_id=existingApp.id;
          else {
            const platforms=[...new Set(Array.isArray(data.platforms)?data.platforms:["android"])].filter(p=>["android","ios","web"].includes(p));
            const iosUrl=clean(data.ios_url,1000),webUrl=clean(data.web_url,1000);
            if(platforms.includes("ios")&&iosUrl&&!validHttpUrl(iosUrl))return fail("Ссылка iOS должна быть корректной HTTPS-ссылкой");
            if(platforms.includes("web")&&!validHttpUrl(webUrl))return fail("Для Web укажите HTTPS-ссылку");
            const ins=await env.DB.prepare("INSERT INTO appnest_apps(title,description,developer,category,version,version_code,min_android,size_bytes,apk_key,apk_sha256,status,created_by,platforms_json,ios_url,ios_version,web_url,web_version,distribution_mode,price_stars,seller_terms_accepted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,CASE WHEN ?='paid' THEN datetime('now') ELSE NULL END)").bind(title,description,developer,category,meta.version,meta.version_code,meta.min_android,total,session.object_key,sha,"draft",userId,JSON.stringify(platforms),iosUrl,clean(data.ios_version,40),webUrl,clean(data.web_version,40),distributionMode,priceStars,distributionMode).run();
            session.app_id=ins.meta.last_row_id;
            if(distributionMode==="paid")await env.DB.prepare("INSERT INTO appnest_app_price_history(app_id,changed_by,old_mode,old_price_stars,new_mode,new_price_stars) VALUES(?,?,'free',0,'paid',?)").bind(session.app_id,userId,priceStars).run();
          }
          await env.DB.prepare("UPDATE appnest_upload_sessions SET app_id=? WHERE id=?").bind(session.app_id,id).run();
          const known=await env.DB.prepare("SELECT id FROM appnest_app_versions WHERE app_id=? AND apk_key=?").bind(session.app_id,session.object_key).first();
          if(!known) await env.DB.prepare("INSERT INTO appnest_app_versions(app_id,version,version_code,min_android,size_bytes,apk_key,sha256,release_notes) VALUES(?,?,?,?,?,?,?,?)").bind(session.app_id,meta.version,meta.version_code,meta.min_android,total,session.object_key,sha,meta.release_notes).run();
        }
      } else {
        const sampleObject=await env.FILES.get(session.object_key,{range:{offset:0,length:12}});
        const sample=new Uint8Array(await sampleObject.arrayBuffer());
        const isPng=sample.length>=8&&sample[0]===137&&sample[1]===80&&sample[2]===78&&sample[3]===71&&sample[4]===13&&sample[5]===10&&sample[6]===26&&sample[7]===10;
        const isJpeg=sample[0]===255&&sample[1]===216&&sample[2]===255;
        const isWebp=sample.length>=12&&String.fromCharCode(...sample.slice(0,4))==="RIFF"&&String.fromCharCode(...sample.slice(8,12))==="WEBP";
        const mimeMatches=(meta.content_type==="image/png"&&isPng)||(meta.content_type==="image/jpeg"&&isJpeg)||(meta.content_type==="image/webp"&&isWebp);
        if(!mimeMatches){await env.FILES.delete(session.object_key);await env.DB.prepare("UPDATE appnest_upload_sessions SET status='failed' WHERE id=?").bind(id).run();return fail("Содержимое файла не соответствует заявленному MIME-типу");}
        const column=meta.kind==="icon"?"icon_key":meta.kind==="banner"?"banner_key":null;
        if(column) await env.DB.prepare("UPDATE appnest_apps SET "+column+"=?,updated_at=datetime('now') WHERE id=?").bind(session.object_key,session.app_id).run();
        else {
          const row=await env.DB.prepare("SELECT screenshots_json FROM appnest_apps WHERE id=?").bind(session.app_id).first();
          const list=safeArray(row?.screenshots_json); if(!list.includes(session.object_key)) list.push(session.object_key);
          await env.DB.prepare("UPDATE appnest_apps SET screenshots_json=?,updated_at=datetime('now') WHERE id=?").bind(JSON.stringify(list.slice(-10)),session.app_id).run();
        }
      }
      await env.DB.prepare("UPDATE appnest_upload_sessions SET status='completed' WHERE id=?").bind(id).run();
      try{await audit(env,userId,"upload.complete",id,meta.kind);}catch(error){console.warn("Upload audit event was not saved:",error?.message||"audit failed");}
      return json({success:true,app_id:session.app_id,object_key:session.object_key,sha256:verifiedApkSha});
    }
    if (path.startsWith("/admin/uploads/") && method === "DELETE") {
      const id=path.split("/")[3],session=await env.DB.prepare("SELECT * FROM appnest_upload_sessions WHERE id=? AND owner_id=? AND status='open'").bind(id,userId).first();
      if(!session) return fail("Загрузка не найдена",404);
      try{await env.FILES.resumeMultipartUpload(session.object_key,session.r2_upload_id).abort();}catch(error){console.warn("R2 multipart abort:",error?.message||"failed");}
      await env.DB.prepare("UPDATE appnest_upload_sessions SET status='aborted' WHERE id=? AND owner_id=? AND status='open'").bind(id,userId).run();
      return json({success:true});
    }
    if (path.startsWith("/admin/apps/") && path.endsWith("/versions") && method === "GET") {
      const id=Number(path.split("/")[3]);
      if(!Number.isSafeInteger(id)||id<1) return fail("Некорректный ID приложения");
      const app=await env.DB.prepare("SELECT id FROM appnest_apps WHERE id=?").bind(id).first();
      if(!app) return fail("Приложение не найдено",404);
      const {results=[]}=await env.DB.prepare("SELECT id,version,version_code,min_android,size_bytes,sha256,release_notes,status,created_at FROM appnest_app_versions WHERE app_id=? ORDER BY version_code DESC").bind(id).all();
      return json({success:true,versions:results});
    }
    if(path.startsWith("/admin/apps/")&&path.includes("/versions/")&&method==="PATCH"){
      const bits=path.split("/"),appId=Number(bits[3]),versionId=Number(bits[5]),body=await readJson(request);
      if(!Number.isSafeInteger(appId)||appId<1||!Number.isSafeInteger(versionId)||versionId<1||!["published","rejected"].includes(body.status))return fail("Некорректное решение по версии");
      const version=await env.DB.prepare("SELECT id,app_id,version,version_code,min_android,size_bytes,apk_key,sha256,release_notes,status FROM appnest_app_versions WHERE id=? AND app_id=?").bind(versionId,appId).first();
      if(!version||version.status!=="pending")return fail("Ожидающая версия не найдена",404);
      if(body.status==="rejected"){
        await env.DB.prepare("UPDATE appnest_app_versions SET status='rejected' WHERE id=? AND app_id=? AND status='pending'").bind(versionId,appId).run();
      }else{
        await env.DB.prepare("UPDATE appnest_app_versions SET status='archived' WHERE app_id=? AND status='published'").bind(appId).run();
        await env.DB.prepare("UPDATE appnest_app_versions SET status='published' WHERE id=? AND app_id=? AND status='pending'").bind(versionId,appId).run();
        await env.DB.prepare("UPDATE appnest_apps SET version=?,version_code=?,min_android=?,size_bytes=?,apk_key=?,apk_sha256=?,updated_at=datetime('now') WHERE id=?").bind(version.version,version.version_code,version.min_android,version.size_bytes,version.apk_key,version.sha256,appId).run();
        const appInfo=await env.DB.prepare("SELECT title FROM appnest_apps WHERE id=?").bind(appId).first();
        await notifyAppAudience(env,appId,versionId,appInfo?.title||"Приложение",version.version);
      }
      await audit(env,userId,"app.version.moderate",String(versionId),body.status);
      return json({success:true,status:body.status});
    }
    if (path.startsWith("/admin/channels/") && method === "PATCH") {
      const id=Number(path.split("/")[3]),b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1||typeof b.enabled!=="boolean") return fail("Некорректные данные канала");
      const channel=await env.DB.prepare("SELECT id,chat_id,title FROM appnest_required_channels WHERE id=?").bind(id).first();
      if(!channel) return fail("Канал не найден",404);
      if(b.enabled){
        if(!env.BOT_TOKEN) return fail("BOT_TOKEN не настроен: нельзя безопасно включить проверку подписки",503);
        let meResponse,meData,memberResponse,memberData;
        try{
          meResponse=await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getMe");
          meData=await meResponse.json();
          if(!meResponse.ok||!meData?.ok||!Number.isSafeInteger(meData.result?.id)) return fail("Telegram не подтвердил бота. Повторите проверку позже.",502);
          memberResponse=await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getChatMember",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:channel.chat_id,user_id:meData.result.id})});
          memberData=await memberResponse.json();
        }catch{return fail("Telegram временно недоступен. Канал оставлен выключенным.",502);}
        if(!memberResponse.ok||!memberData?.ok) return fail("Не удалось проверить права бота в канале. Проверьте chat_id и доступ бота.",502);
        if(!["creator","administrator"].includes(memberData.result?.status)) return fail("Бот должен быть администратором канала. Канал оставлен выключенным.",409);
      }
      const changed=await env.DB.prepare("UPDATE appnest_required_channels SET enabled=? WHERE id=?").bind(b.enabled?1:0,id).run();
      if(!changed.meta?.changes) return fail("Канал не найден",404);
      await audit(env,userId,"channel.toggle",String(id),b.enabled?"bot admin verified":"disabled");
      return json({success:true,enabled:b.enabled});
    }
    if (path.startsWith("/admin/channels/") && method === "DELETE") {
      const id=Number(path.split("/")[3]);
      if(!Number.isSafeInteger(id)||id<1) return fail("Некорректный ID канала");
      const changed=await env.DB.prepare("DELETE FROM appnest_required_channels WHERE id=?").bind(id).run();
      if(!changed.meta?.changes) return fail("Канал не найден",404);
      await audit(env,userId,"channel.delete",String(id)); return json({success:true});
    }
    if (path.startsWith("/admin/ads/") && method === "PATCH") {
      const id=Number(path.split("/")[3]),b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1) return fail("Некорректная кампания");
       if(Object.keys(b).length===1&&b.finish===true){
         const changed=await env.DB.prepare("UPDATE appnest_ad_campaigns SET active=0,ends_at=datetime('now') WHERE id=? AND ends_at>datetime('now')").bind(id).run();
         if(!changed.meta?.changes)return fail("Кампания уже завершена или не найдена",409);
         await audit(env,userId,"ad.finish",String(id));return json({success:true,finished:true});
       }
      if(Object.keys(b).length===1&&typeof b.active==="boolean"){
        const changed=await env.DB.prepare("UPDATE appnest_ad_campaigns SET active=? WHERE id=?").bind(b.active?1:0,id).run();
        if(!changed.meta?.changes) return fail("Рекламная кампания не найдена",404);
        await audit(env,userId,"ad.toggle",String(id)); return json({success:true});
      }
      const title=clean(b.title,120),kind=clean(b.kind,40),creative=clean(b.creative_url,1000),target=clean(b.target_url,1000),starts=clean(b.starts_at,40),ends=clean(b.ends_at,40);
      if(!title||!["banner","channel","task"].includes(kind)||!validHttpUrl(target)||(creative&&!validHttpUrl(creative))||!starts||!ends||!Number.isFinite(Date.parse(starts))||!Number.isFinite(Date.parse(ends))||new Date(starts)>=new Date(ends)) return fail("Некорректные параметры кампании");
      const changed=await env.DB.prepare("UPDATE appnest_ad_campaigns SET title=?,kind=?,creative_url=?,target_url=?,starts_at=?,ends_at=?,priority=? WHERE id=?").bind(title,kind,creative,target,starts,ends,Number(b.priority)||0,id).run();
      if(!changed.meta?.changes) return fail("Рекламная кампания не найдена",404);
      await audit(env,userId,"ad.update",String(id)); return json({success:true});
    }
    if (path.startsWith("/admin/ads/") && method === "DELETE") {
      const id=Number(path.split("/")[3]);
      if(!Number.isSafeInteger(id)||id<1) return fail("Некорректная кампания");
      const changed=await env.DB.prepare("DELETE FROM appnest_ad_campaigns WHERE id=?").bind(id).run();
      if(!changed.meta?.changes) return fail("Рекламная кампания не найдена",404);
      await audit(env,userId,"ad.delete",String(id)); return json({success:true});
    }
    if(path==="/admin/promotions"&&method==="GET"){
      const {results=[]}=await env.DB.prepare("SELECT p.*,a.title app_title,a.category,u.username,u.first_name,(SELECT amount_stars FROM appnest_promotion_payments sp WHERE sp.promotion_id=p.id ORDER BY sp.id DESC LIMIT 1) price_stars FROM appnest_app_promotions p JOIN appnest_apps a ON a.id=p.app_id LEFT JOIN users u ON u.telegram_id=p.owner_id ORDER BY CASE p.status WHEN 'pending' THEN 0 ELSE 1 END,p.id DESC LIMIT 100").all();
      return json({success:true,promotions:results});
    }
    if(path.startsWith("/admin/promotions/")&&method==="PATCH"){
      const id=Number(path.split("/")[3]),b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1)return fail("Некорректная заявка");
      const item=await env.DB.prepare("SELECT duration_days,status,payment_status FROM appnest_app_promotions WHERE id=?").bind(id).first();
      if(!item)return fail("Заявка не найдена",404);
      if(["approved","rejected"].includes(b.status)){
        const startNow=b.status==="approved"&&item.payment_status==="paid";
        await env.DB.prepare("UPDATE appnest_app_promotions SET status=?,starts_at=CASE WHEN ? THEN datetime('now') WHEN ?='rejected' THEN NULL ELSE starts_at END,ends_at=CASE WHEN ? THEN datetime('now','+' || duration_days || ' days') WHEN ?='rejected' THEN NULL ELSE ends_at END,reviewed_by=?,updated_at=datetime('now') WHERE id=?").bind(b.status,startNow?1:0,b.status,startNow?1:0,b.status,String(userId),id).run();
      }else if(["paid","unpaid"].includes(b.payment_status)){
        const startNow=b.payment_status==="paid"&&item.status==="approved";
        await env.DB.prepare("UPDATE appnest_app_promotions SET payment_status=?,starts_at=CASE WHEN ? THEN datetime('now') WHEN ?='unpaid' THEN NULL ELSE starts_at END,ends_at=CASE WHEN ? THEN datetime('now','+' || duration_days || ' days') WHEN ?='unpaid' THEN NULL ELSE ends_at END,updated_at=datetime('now') WHERE id=?").bind(b.payment_status,startNow?1:0,b.payment_status,startNow?1:0,b.payment_status,id).run();
      }else return fail("Неизвестное действие");
      await audit(env,userId,"promotion.review",String(id),JSON.stringify(b));
      return json({success:true});
    }

    if(/^\/admin\/courses\/\d+\/lessons$/.test(path)&&method==="GET"){
      const courseId=Number(path.split("/")[3]);
      const course=await env.DB.prepare("SELECT id,title FROM appnest_courses WHERE id=?").bind(courseId).first();
      if(!course)return fail("Курс не найден",404);
      const {results=[]}=await env.DB.prepare("SELECT id,course_id,title,description,content_url,sort_order,duration_minutes,is_preview,created_at,updated_at FROM appnest_course_lessons WHERE course_id=? ORDER BY sort_order,id").bind(courseId).all();
      return json({success:true,course,lessons:results});
    }
    if(/^\/admin\/courses\/\d+\/lessons$/.test(path)&&method==="POST"){
      const courseId=Number(path.split("/")[3]),body=await readJson(request);
      const title=clean(body.title,140),description=clean(body.description,2000),content=clean(body.content_url,1000);
      const duration=Number(body.duration_minutes||0),sort=Number(body.sort_order||0);
      if(!title||!Number.isSafeInteger(duration)||duration<0||duration>10000||!Number.isSafeInteger(sort)||sort<0||(content&&!validHttpUrl(content)))return fail("Проверьте название, HTTPS-ссылку, длительность и порядок урока");
      const course=await env.DB.prepare("SELECT id FROM appnest_courses WHERE id=?").bind(courseId).first();
      if(!course)return fail("Курс не найден",404);
      const created=await env.DB.prepare("INSERT INTO appnest_course_lessons(course_id,title,description,content_url,sort_order,duration_minutes,is_preview) VALUES(?,?,?,?,?,?,?)").bind(courseId,title,description,content,sort,duration,body.is_preview===true?1:0).run();
      await env.DB.prepare("UPDATE appnest_courses SET status='draft',review_status='pending',updated_at=datetime('now') WHERE id=?").bind(courseId).run();
      await audit(env,userId,"course.lesson.create",String(created.meta.last_row_id),"course="+courseId+"; "+title);
      return json({success:true,id:created.meta.last_row_id},201);
    }
    if(/^\/admin\/courses\/\d+\/lessons\/\d+$/.test(path)&&method==="PATCH"){
      const parts=path.split("/"),courseId=Number(parts[3]),lessonId=Number(parts[5]),body=await readJson(request);
      const lesson=await env.DB.prepare("SELECT id FROM appnest_course_lessons WHERE id=? AND course_id=?").bind(lessonId,courseId).first();
      if(!lesson)return fail("Урок не найден",404);
      const fields={title:140,description:2000,content_url:1000},sets=[],values=[];
      for(const [key,max] of Object.entries(fields))if(body[key]!==undefined){const value=clean(body[key],max);if(key==="title"&&!value)return fail("Название урока обязательно");if(key==="content_url"&&value&&!validHttpUrl(value))return fail("Ссылка на урок должна использовать HTTPS");sets.push(key+"=?");values.push(value);}
      for(const key of ["sort_order","duration_minutes"])if(body[key]!==undefined){const value=Number(body[key]),max=key==="duration_minutes"?10000:100000;if(!Number.isSafeInteger(value)||value<0||value>max)return fail("Проверьте порядок и длительность урока");sets.push(key+"=?");values.push(value);}
      if(body.is_preview!==undefined){if(typeof body.is_preview!=="boolean")return fail("Некорректный режим предпросмотра");sets.push("is_preview=?");values.push(body.is_preview?1:0);}
      if(!sets.length)return fail("Нет изменений для сохранения");
      sets.push("updated_at=datetime('now')");values.push(lessonId,courseId);
      await env.DB.prepare("UPDATE appnest_course_lessons SET "+sets.join(",")+" WHERE id=? AND course_id=?").bind(...values).run();
      await audit(env,userId,"course.lesson.update",String(lessonId),"course="+courseId);
      return json({success:true});
    }
    if(/^\/admin\/courses\/\d+\/lessons\/\d+$/.test(path)&&method==="DELETE"){
      const parts=path.split("/"),courseId=Number(parts[3]),lessonId=Number(parts[5]);
      const changed=await env.DB.prepare("DELETE FROM appnest_course_lessons WHERE id=? AND course_id=?").bind(lessonId,courseId).run();
      if(!changed.meta?.changes)return fail("Урок не найден",404);
      await audit(env,userId,"course.lesson.delete",String(lessonId),"course="+courseId);
      return json({success:true});
    }
    if(path==="/admin/courses"&&method==="GET"){
      const [courses,enrollments]=await Promise.all([
        env.DB.prepare("SELECT c.*, (SELECT COUNT(*) FROM appnest_course_enrollments e WHERE e.course_id=c.id AND e.status='active' AND e.payment_status='paid') enrolled_count FROM appnest_courses c ORDER BY c.id DESC LIMIT 100").all(),
        env.DB.prepare("SELECT e.id,e.course_id,e.user_id,e.status,e.payment_status,e.created_at,c.title,c.price_usd,u.first_name,u.username FROM appnest_course_enrollments e JOIN appnest_courses c ON c.id=e.course_id LEFT JOIN users u ON u.telegram_id=e.user_id ORDER BY CASE e.status WHEN 'pending' THEN 0 ELSE 1 END,e.id DESC LIMIT 200").all()
      ]);
      return json({success:true,courses:courses.results||[],enrollments:enrollments.results||[]});
    }
    if(path==="/admin/courses"&&method==="POST"){
      const b=await readJson(request),title=clean(b.title,140),summary=clean(b.summary,300),description=clean(b.description,5000),category=clean(b.category,60)||"general",level=clean(b.level,20)||"beginner",language=clean(b.language,2)||"ru",price=Number(b.price_usd||0),priceStars=Number(b.price_stars||0),cover=clean(b.cover_url,500),content=clean(b.content_url,1000),status=clean(b.status,20)||"draft";
      if(!title||!summary||!description||!["beginner","intermediate","advanced","all"].includes(level)||!["ru","tj","en"].includes(language)||!Number.isFinite(price)||price<0||price>10000||!Number.isInteger(priceStars)||priceStars<0||priceStars>10000||!["draft","published","archived"].includes(status))return fail("Проверьте название, описание, язык, уровень и цену курса");
      if(content&&!validHttpUrl(content))return fail("Ссылка на материалы должна использовать HTTPS");
      if(cover&&!validHttpUrl(cover))return fail("Ссылка на обложку должна использовать HTTPS");
      const ins=await env.DB.prepare("INSERT INTO appnest_courses(title,summary,description,category,level,language,price_usd,price_stars,cover_url,content_url,status,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").bind(title,summary,description,category,level,language,price,priceStars,cover,content,status,String(userId)).run();
      await audit(env,userId,"course.create",String(ins.meta.last_row_id),title);
      return json({success:true,id:ins.meta.last_row_id},201);
    }
    if(path.startsWith("/admin/courses/")&&method==="PATCH"){
      const id=Number(path.split("/")[3]),b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1)return fail("Некорректный ID курса");
      const fields={title:140,summary:300,description:5000,category:60,cover_url:500,content_url:1000};
      const sets=[],values=[];
      for(const [key,max] of Object.entries(fields))if(b[key]!==undefined){const value=clean(b[key],max);if((key==="content_url"||key==="cover_url")&&value&&!validHttpUrl(value))return fail("Ссылки курса должны использовать HTTPS");sets.push(key+"=?");values.push(value);}
      if(b.level!==undefined){if(!["beginner","intermediate","advanced","all"].includes(b.level))return fail("Некорректный уровень");sets.push("level=?");values.push(b.level);}
      if(b.language!==undefined){if(!["ru","tj","en"].includes(b.language))return fail("Некорректный язык");sets.push("language=?");values.push(b.language);}
      if(b.status!==undefined){if(!["draft","published","archived"].includes(b.status))return fail("Некорректный статус");sets.push("status=?");values.push(b.status);sets.push("review_status=?");values.push(b.status==="published"?"approved":b.status==="archived"?"rejected":"pending");}
      if(b.price_usd!==undefined){const price=Number(b.price_usd);if(!Number.isFinite(price)||price<0||price>10000)return fail("Некорректная цена");sets.push("price_usd=?");values.push(price);}
      if(b.price_stars!==undefined){const stars=Number(b.price_stars);if(!Number.isInteger(stars)||stars<0||stars>10000)return fail("Цена курса должна быть 0–10000 Stars");sets.push("price_stars=?");values.push(stars);}
      if(!sets.length)return fail("Нет изменений");
      values.push(id);
      const changed=await env.DB.prepare("UPDATE appnest_courses SET "+sets.join(",")+",updated_at=datetime('now') WHERE id=?").bind(...values).run();
      if(!changed.meta?.changes)return fail("Курс не найден",404);
      await audit(env,userId,"course.update",String(id),JSON.stringify(b));
      return json({success:true});
    }
    if(path.startsWith("/admin/courses/")&&method==="DELETE"){
      const id=Number(path.split("/")[3]);
      if(!Number.isSafeInteger(id)||id<1)return fail("Некорректный ID курса");
      const course=await env.DB.prepare("SELECT id,title FROM appnest_courses WHERE id=?").bind(id).first();
      if(!course)return fail("Курс не найден",404);
      await env.DB.prepare("DELETE FROM appnest_courses WHERE id=?").bind(id).run();
      await audit(env,userId,"course.delete",String(id),course.title);
      return json({success:true});
    }
    if(path.startsWith("/admin/course-enrollments/")&&method==="PATCH"){
      const id=Number(path.split("/")[3]),b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1)return fail("Некорректная заявка");
      if(b.status==="rejected"){
        const changed=await env.DB.prepare("UPDATE appnest_course_enrollments SET status='rejected',reviewed_by=?,updated_at=datetime('now') WHERE id=? AND status='pending'").bind(String(userId),id).run();
        if(!changed.meta?.changes)return fail("Заявка не найдена или уже обработана",404);
      }else if(b.payment_status==="paid"){
        const changed=await env.DB.prepare("UPDATE appnest_course_enrollments SET status='active',payment_status='paid',reviewed_by=?,updated_at=datetime('now') WHERE id=? AND status='pending'").bind(String(userId),id).run();
        if(!changed.meta?.changes)return fail("Заявка не найдена или уже обработана",404);
      }else return fail("Неизвестное действие");
      await audit(env,userId,"course.enrollment.review",String(id),JSON.stringify(b));
      return json({success:true});
    }
    if(path==="/admin/security-reviews"&&method==="GET"){
      const {results=[]}=await env.DB.prepare("SELECT s.id,s.app_id,a.title app_title,a.created_by,s.apk_sha256,s.status,s.scanner_name,s.scanner_reference,s.findings_json,s.created_at,s.reviewed_at FROM appnest_apk_security_reviews s JOIN appnest_apps a ON a.id=s.app_id ORDER BY CASE s.status WHEN 'malicious' THEN 0 WHEN 'suspicious' THEN 1 WHEN 'not_scanned' THEN 2 ELSE 3 END,s.id DESC LIMIT 200").all();
      return json({success:true,reviews:results,warning:"not_scanned означает, что антивирусная проверка не выполнялась; проверка ZIP/целостности не является malware scan."});
    }
    if(path==="/admin/ad-reports"&&method==="GET"){
      const {results=[]}=await env.DB.prepare("SELECT r.*,a.title ad_title,u.first_name,u.username FROM appnest_ad_reports r JOIN appnest_ad_campaigns a ON a.id=r.ad_id LEFT JOIN users u ON u.telegram_id=r.reporter_id ORDER BY CASE r.status WHEN 'open' THEN 0 WHEN 'investigating' THEN 1 ELSE 2 END,r.id DESC LIMIT 200").all();
      return json({success:true,reports:results});
    }
    if(path.startsWith("/admin/ad-reports/")&&method==="PATCH"){
      const id=Number(path.split("/")[3]),b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1||!["open","investigating","resolved","rejected"].includes(b.status))return fail("Укажите корректный статус жалобы");
      const changed=await env.DB.prepare("UPDATE appnest_ad_reports SET status=?,moderator_id=?,moderator_note=?,updated_at=datetime('now') WHERE id=?").bind(b.status,String(userId),clean(b.note,1000),id).run();
      if(!changed.meta?.changes)return fail("Жалоба не найдена",404);
      await audit(env,userId,"ad.report.moderate",String(id),b.status);
      return json({success:true,status:b.status});
    }
    if(path==="/admin/content-reports"&&method==="GET"){
      const {results=[]}=await env.DB.prepare("SELECT r.*,u.first_name,u.username FROM appnest_content_reports r LEFT JOIN users u ON u.telegram_id=r.reporter_id ORDER BY CASE r.status WHEN 'open' THEN 0 WHEN 'investigating' THEN 1 ELSE 2 END,r.id DESC LIMIT 200").all();
      return json({success:true,reports:results});
    }
    if(path.startsWith("/admin/content-reports/")&&method==="PATCH"){
      const id=Number(path.split("/")[3]),b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1||!["investigating","resolved","rejected"].includes(b.status))return fail("Некорректный статус жалобы");
      const changed=await env.DB.prepare("UPDATE appnest_content_reports SET status=?,moderator_id=?,moderator_note=?,updated_at=datetime('now') WHERE id=?").bind(b.status,String(userId),clean(b.note,1000),id).run();
      if(!changed.meta?.changes)return fail("Жалоба не найдена",404);
      await audit(env,userId,"content.report.moderate",String(id),b.status);
      return json({success:true,status:b.status});
    }
    if(path==="/admin/ton-payouts/config"&&method==="GET"){
      const settings=await env.DB.prepare("SELECT enabled,network,rate_nano_per_star,min_payout_stars,hold_days,updated_at FROM appnest_ton_payout_settings WHERE id=1").first();
      const runtimeNetwork=String(env.TON_PAYOUT_NETWORK||"testnet");
      const treasury=await getTonTreasuryStatus(env,runtimeNetwork);
      return json({success:true,settings:settings||null,runtime:{enabled:env.TON_PAYOUT_ENABLED==="true",network:runtimeNetwork,mainnet_approved:env.TON_MAINNET_APPROVED==="true",treasury}});
    }
    if(path==="/admin/ton-payouts/config"&&method==="PATCH"){
      const b=await readJson(request),network=clean(b.network,10),rate=String(b.rate_nano_per_star??"0"),minimum=Number(b.min_payout_stars),hold=Number(b.hold_days),enabled=b.enabled===true;
      if(!["testnet","mainnet"].includes(network)||!/^(0|[1-9][0-9]{0,17})$/.test(rate)||!Number.isSafeInteger(minimum)||minimum<1||minimum>100000000||!Number.isSafeInteger(hold)||hold<0||hold>90)return fail("Некорректные настройки TON-выплат");
      if(enabled&&env.TON_PAYOUT_ENABLED!=="true")return fail("Сначала настрой секреты TON treasury в Cloudflare. Включение из панели без секретов запрещено.",409);
      if(network!==String(env.TON_PAYOUT_NETWORK||"testnet"))return fail("Сеть в панели должна совпадать с TON_PAYOUT_NETWORK в Cloudflare.",409);
      if(network==="mainnet"&&env.TON_MAINNET_APPROVED!=="true")return fail("Mainnet заблокирован. Сначала завершите testnet-проверку и отдельно разрешите mainnet.",409);
      if(enabled&&(!/^[1-9][0-9]*$/.test(rate)))return fail("Укажи курс в nanoTON за одну Telegram Star.",400);
      if(enabled){const treasury=await getTonTreasuryStatus(env,network);if(!treasury.configured||!treasury.deployed)return fail("Нельзя включить выплаты: казна не настроена или не активирована. "+(treasury.error||""),409);}
      await env.DB.prepare("UPDATE appnest_ton_payout_settings SET enabled=?,network=?,rate_nano_per_star=?,min_payout_stars=?,hold_days=?,updated_by=?,updated_at=datetime('now') WHERE id=1").bind(enabled?1:0,network,rate,minimum,hold,String(userId)).run();
      await audit(env,userId,"ton.payout.settings",network,"enabled="+enabled+" rate="+rate+" nanoTON/Star");
      return json({success:true});
    }
    if(path==="/admin/ton-payouts"&&method==="GET"){
      const {results=[]}=await env.DB.prepare("SELECT t.*,u.first_name,u.username FROM appnest_ton_payouts t LEFT JOIN users u ON u.telegram_id=t.creator_id ORDER BY CASE t.status WHEN 'manual_review' THEN 0 WHEN 'queued' THEN 1 WHEN 'broadcast' THEN 2 ELSE 3 END,t.id DESC LIMIT 200").all();
      return json({success:true,payouts:results});
    }
    if(path==="/admin/creator-payouts"&&method==="GET"){
      const {results=[]}=await env.DB.prepare("SELECT p.*,u.first_name,u.username FROM appnest_creator_payout_requests p LEFT JOIN users u ON u.telegram_id=p.creator_id ORDER BY CASE p.status WHEN 'pending' THEN 0 ELSE 1 END,p.id DESC LIMIT 200").all();
      return json({success:true,payouts:results});
    }
    if(path.startsWith("/admin/creator-payouts/")&&method==="PATCH"){
      const id=Number(path.split("/")[3]),b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1||!["approved","paid","rejected"].includes(b.status))return fail("Некорректный статус выплаты");
      const paymentReference=clean(b.payment_reference,120);
      if(b.status==="paid"&&!/^[A-Za-z0-9._:/-]{6,120}$/.test(paymentReference))return fail("Нельзя отметить выплату завершённой без внешнего ID/квитанции перевода (минимум 6 символов).",400);
      const tonPayout=await env.DB.prepare("SELECT status FROM appnest_ton_payouts WHERE payout_request_id=?").bind(id).first();
      if(b.status==="paid"&&tonPayout&&tonPayout.status!=="confirmed")return fail("TON-перевод ещё не подтверждён в блокчейне. Нельзя закрыть заявку вручную.",409);
      if(b.status==="rejected"&&tonPayout&&["processing","broadcast","confirmed","manual_review"].includes(tonPayout.status))return fail("Перевод уже отправляется или его результат неизвестен. Сначала проверь транзакцию в блокчейне; отклонять такую заявку нельзя.",409);
      if(b.status==="rejected"&&tonPayout?.status==="queued"){
        const cancelled=await env.DB.prepare("UPDATE appnest_ton_payouts SET status='failed',last_error='Creator payout request cancelled by admin before broadcast',updated_at=datetime('now') WHERE payout_request_id=? AND status='queued'").bind(id).run();
        if(!cancelled.meta?.changes){
          const current=await env.DB.prepare("SELECT status FROM appnest_ton_payouts WHERE payout_request_id=?").bind(id).first();
          if(current&&current.status!=="failed")return fail("Очередь TON уже начала обработку. Отклонение отменено ради защиты от двойной выплаты.",409);
        }
      }
      const moderatorNote=clean(b.note,800);
      const storedNote=b.status==="paid"?"Внешняя выплата подтверждена, reference: "+paymentReference+(moderatorNote?" | "+moderatorNote:""):moderatorNote;
      const changed=await env.DB.prepare("UPDATE appnest_creator_payout_requests SET status=?,moderator_id=?,moderator_note=?,paid_at=CASE WHEN ?='paid' THEN datetime('now') ELSE paid_at END,updated_at=datetime('now') WHERE id=? AND status IN ('pending','approved')").bind(b.status,String(userId),storedNote,b.status,id).run();
      if(!changed.meta?.changes)return fail("Заявка не найдена или уже обработана",404);
      if(b.status==="paid"||b.status==="rejected"){
        const itemCount=await env.DB.prepare("SELECT COUNT(*) count FROM appnest_creator_payout_items WHERE payout_request_id=?").bind(id).first();
        const hasItems=Number(itemCount?.count||0)>0;
        if(hasItems){
          await env.DB.batch([
            env.DB.prepare("UPDATE appnest_course_creator_ledger SET payout_status=?,paid_at=CASE WHEN ?='paid' THEN datetime('now') ELSE paid_at END WHERE id IN (SELECT source_id FROM appnest_creator_payout_items WHERE payout_request_id=? AND source_type='course') AND payout_status='requested'").bind(b.status==="paid"?"paid":"pending",b.status,id),
            env.DB.prepare("UPDATE appnest_app_purchases SET payout_status=? WHERE id IN (SELECT source_id FROM appnest_creator_payout_items WHERE payout_request_id=? AND source_type='app') AND payout_status='requested'").bind(b.status==="paid"?"paid":"pending",id)
          ]);
        }else{
          const creator=await env.DB.prepare("SELECT creator_id FROM appnest_creator_payout_requests WHERE id=?").bind(id).first();
          if(creator){
            await env.DB.batch([
              env.DB.prepare("UPDATE appnest_course_creator_ledger SET payout_status=?,paid_at=CASE WHEN ?='paid' THEN datetime('now') ELSE paid_at END WHERE creator_id=? AND payout_status='requested'").bind(b.status==="paid"?"paid":"pending",b.status,String(creator.creator_id)),
              env.DB.prepare("UPDATE appnest_app_purchases SET payout_status=? WHERE app_id IN (SELECT id FROM appnest_apps WHERE created_by=?) AND payout_status='requested'").bind(b.status==="paid"?"paid":"pending",String(creator.creator_id))
            ]);
          }
        }
      }
      if(b.status==="approved"){
        const queued=await queueTonPayoutForRequest(env,id);
        if(queued.queued)await audit(env,userId,"creator.ton_payout.queued",String(id),queued.amount_nano+" nanoTON");
      }
      await audit(env,userId,"creator.payout.moderate",String(id),b.status);
      return json({success:true,status:b.status});
    }
    if(path==="/admin/reviews"&&method==="GET"){
      const {results=[]}=await env.DB.prepare("SELECT r.id,r.app_id,a.title app_title,r.user_id,u.first_name,u.username,r.rating,r.review_text,r.status,r.created_at FROM appnest_app_reviews r JOIN appnest_apps a ON a.id=r.app_id LEFT JOIN users u ON u.telegram_id=r.user_id ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END,r.id DESC LIMIT 200").all();
      return json({success:true,reviews:results});
    }
    if(path.startsWith("/admin/reviews/")&&method==="PATCH"){
      const id=Number(path.split("/")[3]),body=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1||!["approved","rejected"].includes(body.status))return fail("Некорректное решение по отзыву");
      const result=await env.DB.prepare("UPDATE appnest_app_reviews SET status=?,updated_at=datetime('now') WHERE id=?").bind(body.status,id).run();
      if(!result.meta?.changes)return fail("Отзыв не найден",404);
      await audit(env,userId,"review.moderate",String(id),body.status);
      return json({success:true});
    }
    if(path==="/admin/manual-promotions"&&method==="GET"){
      const {results=[]}=await env.DB.prepare("SELECT p.*,a.title app_title FROM appnest_manual_promotions p JOIN appnest_apps a ON a.id=p.app_id ORDER BY p.active DESC,p.priority DESC,p.id DESC LIMIT 200").all();
      return json({success:true,promotions:results});
    }
    if(path==="/admin/manual-promotions"&&method==="POST"){
      const body=await readJson(request),appId=Number(body.app_id),placement=clean(body.placement,30),priority=Number(body.priority)||0,starts=clean(body.starts_at,32),ends=clean(body.ends_at,32);
      if(!Number.isSafeInteger(appId)||appId<1||!["home_featured","top","editors_choice","recommended","search_boost"].includes(placement)||!Number.isInteger(priority)||priority<0||priority>1000||!starts||!ends||ends<=starts)return fail("Проверьте приложение, место, приоритет и даты");
      const app=await env.DB.prepare("SELECT id FROM appnest_apps WHERE id=? AND status='published'").bind(appId).first();
      if(!app)return fail("Опубликованное приложение не найдено",404);
      const inserted=await env.DB.prepare("INSERT INTO appnest_manual_promotions(app_id,placement,priority,starts_at,ends_at,created_by) VALUES(?,?,?,?,?,?)").bind(appId,placement,priority,starts,ends,String(userId)).run();
      await audit(env,userId,"promotion.manual.create",String(appId),placement);
      return json({success:true,id:inserted.meta?.last_row_id},201);
    }
    if(path.startsWith("/admin/manual-promotions/")&&method==="PATCH"){
      const id=Number(path.split("/")[3]),body=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1||typeof body.active!=="boolean")return fail("Некорректное состояние продвижения");
      const result=await env.DB.prepare("UPDATE appnest_manual_promotions SET active=?,updated_at=datetime('now') WHERE id=?").bind(body.active?1:0,id).run();
      if(!result.meta?.changes)return fail("Продвижение не найдено",404);
      await audit(env,userId,"promotion.manual.toggle",String(id),body.active?"active":"paused");
      return json({success:true});
    }
    if(path==="/admin/creator-rewards"&&method==="GET"){
      const {results=[]}=await env.DB.prepare("SELECT r.*,a.title app_title,u.first_name,u.username FROM appnest_creator_reward_submissions r JOIN appnest_apps a ON a.id=r.app_id LEFT JOIN users u ON u.telegram_id=r.owner_id ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END,r.id DESC LIMIT 200").all();
      return json({success:true,submissions:results});
    }
    if(path.startsWith("/admin/creator-rewards/")&&method==="PATCH"){
      const id=Number(path.split("/")[3]),b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1)return fail("Некорректная заявка");
      const row=await env.DB.prepare("SELECT id,status,claimed_views FROM appnest_creator_reward_submissions WHERE id=?").bind(id).first();
      if(!row)return fail("Заявка не найдена",404);
      if(row.status!=="pending")return fail("Эта заявка уже обработана",409);
      const notes=clean(b.admin_notes,1000);
      let views=0,days=0;
      if(b.status==="rejected"){
        const changed=await env.DB.prepare("UPDATE appnest_creator_reward_submissions SET status='rejected',admin_notes=?,reviewed_by=?,updated_at=datetime('now') WHERE id=? AND status='pending'").bind(notes,String(userId),id).run();
        if(!changed.meta?.changes)return fail("Заявка уже обработана",409);
      }else if(b.status==="approved"){
        views=Math.max(0,Math.min(100000000,Math.floor(Number(b.verified_views)||0)));
        days=views>=25000?60:views>=10000?30:views>=5000?14:views>=2000?7:views>=500?3:0;
        if(!days)return fail("Для награды нужно подтвердить не менее 500 просмотров");
        if(views>Number(row.claimed_views||0))return fail("Подтверждённые просмотры не могут превышать заявленное количество");
        const changed=await env.DB.prepare("UPDATE appnest_creator_reward_submissions SET status='approved',verified_views=?,reward_days=?,starts_at=datetime('now'),ends_at=datetime('now','+' || ? || ' days'),admin_notes=?,reviewed_by=?,updated_at=datetime('now') WHERE id=? AND status='pending'").bind(views,days,days,notes,String(userId),id).run();
        if(!changed.meta?.changes)return fail("Заявка уже обработана",409);
      }else return fail("Неизвестное действие");
      const owner=await env.DB.prepare("SELECT owner_id FROM appnest_creator_reward_submissions WHERE id=?").bind(id).first();
      await env.DB.prepare("INSERT INTO appnest_creator_reward_reviews(submission_id,moderator_id,status,verified_views,reward_days,moderator_note) VALUES(?,?,?,?,?,?)").bind(id,String(userId),b.status,views,days,notes).run();
      if(b.status==="approved")await notifyUser(env,owner?.owner_id,"system","Creator Rewards одобрена","Подтверждено "+views.toLocaleString("en-US")+" просмотров. Выдано бесплатное продвижение на "+days+" дней.","creator_reward",id);
      else await notifyUser(env,owner?.owner_id,"system","Заявка Creator Rewards отклонена",notes||"Модератор отклонил заявку. Проверьте ссылку и данные перед новой отправкой.","creator_reward",id);
      await audit(env,userId,"creator.reward.review",String(id),JSON.stringify({status:b.status,verified_views:views,reward_days:days}));
      return json({success:true,status:b.status,verified_views:views,reward_days:days});
    }

    if(path==="/admin/developer-plans"&&method==="GET"){
      const {results=[]}=await env.DB.prepare("SELECT p.*,u.username,u.first_name FROM appnest_developer_plan_requests p LEFT JOIN users u ON u.telegram_id=p.user_id ORDER BY CASE p.status WHEN 'pending' THEN 0 ELSE 1 END,p.id DESC LIMIT 100").all();
      return json({success:true,plans:results});
    }
    if(path.startsWith("/admin/developer-plans/")&&method==="PATCH"){
      const id=Number(path.split("/")[3]),b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1)return fail("Некорректная заявка");
      const plan=await env.DB.prepare("SELECT plan_key FROM appnest_developer_plan_requests WHERE id=?").bind(id).first();
      if(!plan)return fail("Заявка не найдена",404);
      if(b.status==="rejected"){
        await env.DB.prepare("UPDATE appnest_developer_plan_requests SET status='rejected',reviewed_by=?,updated_at=datetime('now') WHERE id=?").bind(String(userId),id).run();
      }else if(b.payment_status==="paid"){
        const months=plan.plan_key==="pro_year"?12:1;
        await env.DB.prepare("UPDATE appnest_developer_plan_requests SET status='active',payment_status='paid',starts_at=datetime('now'),ends_at=datetime('now','+' || ? || ' months'),reviewed_by=?,updated_at=datetime('now') WHERE id=?").bind(months,String(userId),id).run();
      }else if(b.payment_status==="unpaid"){
        await env.DB.prepare("UPDATE appnest_developer_plan_requests SET payment_status='unpaid',status='pending',updated_at=datetime('now') WHERE id=?").bind(id).run();
      }else return fail("Неизвестное действие");
      await audit(env,userId,"developer.pro.review",String(id),JSON.stringify(b));
      return json({success:true});
    }
    if(path==="/admin/sponsors"&&method==="GET"){
      const {results=[]}=await env.DB.prepare(`SELECT c.*,
        (SELECT COUNT(DISTINCT e.user_id) FROM appnest_sponsor_events e WHERE e.campaign_id=c.id AND e.event_type='view') views,
        (SELECT COUNT(DISTINCT e.user_id) FROM appnest_sponsor_events e WHERE e.campaign_id=c.id AND e.event_type='click') clicks,
        (SELECT COUNT(*) FROM appnest_sponsor_members m WHERE m.campaign_id=c.id AND m.status='joined') active_subscribers,
        (SELECT COUNT(*) FROM appnest_sponsor_members m WHERE m.campaign_id=c.id) total_attributed
        FROM appnest_sponsor_campaigns c ORDER BY c.id DESC LIMIT 100`).all();
      return json({success:true,campaigns:results,forwarder:{bot_token_configured:!!env.BOT_TOKEN,mode:"existing-telegram-polling+hmac"}});
    }
    if(path==="/admin/sponsors"&&method==="POST"){
      if(!env.BOT_TOKEN)return fail("BOT_TOKEN не настроен",503);
      const b=await readJson(request),sponsor=clean(b.sponsor_name,120),title=clean(b.title,120),description=clean(b.description,1000),rawChat=clean(b.channel_id,120),target=clean(b.target_url,500),creative=clean(b.creative_url,500),model=clean(b.pricing_model,10),price=Number(b.price_per_subscriber)||0,fixed=Number(b.fixed_price)||0,goal=Math.max(0,Math.min(1000000,Math.floor(Number(b.subscriber_goal)||0))),starts=clean(b.starts_at,40),ends=clean(b.ends_at,40);
      if(!sponsor||!title||!rawChat||!validHttpUrl(target)||(creative&&!validHttpUrl(creative))||!["cpa","fixed"].includes(model)||price<0||fixed<0||!starts||!ends||!Number.isFinite(Date.parse(starts))||!Number.isFinite(Date.parse(ends))||new Date(starts)>=new Date(ends))return fail("Проверьте название, Telegram-канал, ссылку, цену и даты");
      const tg=await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getChat",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:rawChat})}).then(r=>r.json()).catch(()=>null);
      if(!tg?.ok||!tg.result?.id)return fail("Telegram не смог найти канал. Используйте @username или numeric chat ID.",400);
      const me=await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getMe").then(r=>r.json()).catch(()=>null);
      const member=me?.result?.id?await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getChatMember",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:tg.result.id,user_id:me.result.id})}).then(r=>r.json()).catch(()=>null):null;
      if(!member?.ok||!["administrator","creator"].includes(member.result?.status)||member.result?.can_invite_users===false)return fail("Добавьте APPNEST-бота администратором канала с правом приглашать пользователей.",400);
      const ins=await env.DB.prepare("INSERT INTO appnest_sponsor_campaigns(sponsor_name,title,description,channel_id,channel_title,target_url,creative_url,pricing_model,price_per_subscriber,fixed_price,subscriber_goal,starts_at,ends_at,active) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(sponsor,title,description,String(tg.result.id),clean(tg.result.title,120),target,creative,model,price,fixed,goal,starts,ends,b.active===true?1:0).run();
      await audit(env,userId,"sponsor.create",String(ins.meta.last_row_id),title);
      return json({success:true,id:ins.meta.last_row_id,active:b.active===true},201);
    }
    if(path.startsWith("/admin/sponsors/")&&method==="PATCH"){
      const id=Number(path.split("/")[3]),b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1)return fail("Некорректные данные кампании");
      if(typeof b.active==="boolean"&&Object.keys(b).length===1){
        const changed=await env.DB.prepare("UPDATE appnest_sponsor_campaigns SET active=?,updated_at=datetime('now') WHERE id=?").bind(b.active?1:0,id).run();
        if(!changed.meta?.changes)return fail("Кампания не найдена",404);
        await audit(env,userId,"sponsor.toggle",String(id),b.active?"active":"paused");return json({success:true});
      }
      if(["paid","unpaid"].includes(b.payment_status)&&Object.keys(b).length===1){
        const campaign=await env.DB.prepare("SELECT pricing_model,price_per_subscriber,fixed_price FROM appnest_sponsor_campaigns WHERE id=?").bind(id).first();
        if(!campaign)return fail("Кампания не найдена",404);
        const count=await env.DB.prepare("SELECT COUNT(*) n FROM appnest_sponsor_members WHERE campaign_id=? AND status='joined'").bind(id).first();
        const amount=campaign.pricing_model==="cpa"?(Number(count?.n)||0)*Number(campaign.price_per_subscriber||0):Number(campaign.fixed_price||0);
        await env.DB.prepare("UPDATE appnest_sponsor_campaigns SET payment_status=?,paid_amount=?,paid_at=?,updated_at=datetime('now') WHERE id=?").bind(b.payment_status, b.payment_status==="paid"?amount:0, b.payment_status==="paid"?new Date().toISOString():null,id).run();
        await audit(env,userId,"sponsor.payment",String(id),b.payment_status+" "+amount.toFixed(2));
        return json({success:true,payment_status:b.payment_status,paid_amount:amount});
      }
      return fail("Неизвестное действие для кампании");
    }
    if(path.startsWith("/admin/sponsors/")&&method==="DELETE"){
      const id=Number(path.split("/")[3]);if(!Number.isSafeInteger(id)||id<1)return fail("Некорректный ID кампании");
      const changed=await env.DB.prepare("DELETE FROM appnest_sponsor_campaigns WHERE id=?").bind(id).run();
      if(!changed.meta?.changes)return fail("Кампания не найдена",404);
      await audit(env,userId,"sponsor.delete",String(id));return json({success:true});
    }
    if (path === "/admin/notifications" && method === "GET") {
      const {results=[]}=await env.DB.prepare("SELECT id,title,message,active,created_at FROM appnest_notifications ORDER BY created_at DESC LIMIT 100").all();
      return json({success:true,notifications:results});
    }
    if (path.startsWith("/admin/notifications/") && method === "PATCH") {
      const id=Number(path.split("/")[3]),b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1||typeof b.active!=="boolean") return fail("Некорректные данные уведомления");
      const changed=await env.DB.prepare("UPDATE appnest_notifications SET active=? WHERE id=?").bind(b.active?1:0,id).run();
      if(!changed.meta?.changes) return fail("Уведомление не найдено",404);
      await audit(env,userId,"notification.toggle",String(id)); return json({success:true});
    }
    if (path.startsWith("/admin/feedback/") && method === "PATCH") {
      const id=Number(path.split("/")[3]),b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1||!["open","resolved","rejected"].includes(b.status)) return fail("Некорректные данные обратной связи");
      const changed=await env.DB.prepare("UPDATE appnest_feedback SET status=? WHERE id=?").bind(b.status,id).run();
      if(!changed.meta?.changes) return fail("Обращение не найдено",404);
      await audit(env,userId,"feedback.update",String(id)); return json({success:true});
    }


    if(path==="/admin/promotion/status"&&method==="GET"){
      const settings=await env.DB.prepare("SELECT enabled,channel_id,channel_title,channel_username,channel_verified_at,started_at,updated_at FROM appnest_promotion_settings WHERE id=1").first();
      const {results=[]}=await env.DB.prepare("SELECT status,COUNT(*) AS count FROM appnest_promotion_queue GROUP BY status").all();
      return json({success:true,settings:settings||{enabled:0,channel_id:null,channel_title:"",channel_username:""},queue_counts:Object.fromEntries(results.map(row=>[row.status,Number(row.count)])),automatic_post_limit_per_day:1,uses_ai:false});
    }
    if(path==="/admin/promotion/channel/verify"&&method==="POST"){
      if(!env.BOT_TOKEN)return fail("BOT_TOKEN не настроен",503);
      const b=await readJson(request);
      let channelInput=clean(b.channel,120),chatId="";
      if(channelInput.startsWith("https://")||channelInput.startsWith("http://")){
        try{
          const parsed=new URL(channelInput);
          if(!["t.me","telegram.me","www.t.me","www.telegram.me"].includes(parsed.hostname))return fail("Допустима только ссылка t.me");
          channelInput=parsed.pathname.split("/").filter(Boolean)[0]||"";
        }catch{return fail("Некорректная ссылка канала");}
      }
      channelInput=channelInput.replace(/^@/,"").replace(/\/$/,"");
      if(/^-100\d{5,16}$/.test(channelInput)){
        const numericId=Number(channelInput);
        if(!Number.isSafeInteger(numericId))return fail("ID приватного канала имеет неверный формат");
        chatId=numericId;
      }else if(/^[A-Za-z0-9_]{5,32}$/.test(channelInput))chatId="@"+channelInput;
      else return fail("Укажите @username, ссылку https://t.me/username или ID приватного канала вида -100…");
      const [chatResponse,meResponse]=await Promise.all([
        fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getChat",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:chatId})}),
        fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getMe")
      ]);
      const [chatData,meData]=await Promise.all([chatResponse.json(),meResponse.json()]);
      if(!chatData.ok||!meData.ok||chatData.result?.type!=="channel")return fail("Telegram не смог найти канал. Проверьте ID или @username и убедитесь, что бот добавлен в канал.",502);
      const memberResponse=await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getChatMember",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:chatData.result.id,user_id:meData.result.id})});
      const memberData=await memberResponse.json();
      if(!memberData.ok||!["creator","administrator"].includes(memberData.result?.status))return json({success:false,bot_is_admin:false,error:"Бот найден, но не является администратором канала. Публикация не включена."},409);
      await env.DB.prepare("UPDATE appnest_promotion_settings SET channel_id=?,channel_title=?,channel_username=?,channel_verified_at=datetime('now'),enabled=0,started_at=NULL,updated_at=datetime('now') WHERE id=1").bind(String(chatData.result.id),promotionText(chatData.result.title,120),chatData.result.username||"").run();
      await audit(env,userId,"promotion.channel.verify",String(chatData.result.id),"bot administrator verified; publishing remains disabled");
      return json({success:true,bot_is_admin:true,enabled:false,channel:{id:String(chatData.result.id),title:promotionText(chatData.result.title,120),username:chatData.result.username||""},message:"Канал проверен и сохранён. Автопубликация выключена — включи её отдельно после проверки."});
    }
    if(path==="/admin/promotion/settings"&&method==="PUT"){
      const b=await readJson(request);
      if(typeof b.enabled!=="boolean")return fail("Укажите enabled: true или false");
      const settings=await env.DB.prepare("SELECT channel_id,enabled FROM appnest_promotion_settings WHERE id=1").first();
      if(b.enabled){
        if(!settings?.channel_id||!env.BOT_TOKEN)return fail("Сначала проверьте канал и права бота",409);
        const [chatResponse,meResponse]=await Promise.all([
          fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getChat",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:settings.channel_id})}),
          fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getMe")
        ]);
        const [chatData,meData]=await Promise.all([chatResponse.json(),meResponse.json()]);
        if(!chatData.ok||!meData.ok)return fail("Не удалось повторно проверить канал в Telegram",502);
        const memberResponse=await fetch("https://api.telegram.org/bot"+env.BOT_TOKEN+"/getChatMember",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:settings.channel_id,user_id:meData.result.id})});
        const memberData=await memberResponse.json();
        if(!memberData.ok||!["creator","administrator"].includes(memberData.result?.status))return fail("Бот больше не является администратором канала",409);
      }
      await env.DB.prepare("UPDATE appnest_promotion_settings SET enabled=?,started_at=CASE WHEN ?=1 AND enabled=0 THEN datetime('now') WHEN ?=0 THEN NULL ELSE started_at END,updated_at=datetime('now') WHERE id=1").bind(b.enabled?1:0,b.enabled?1:0,b.enabled?1:0).run();
      await audit(env,userId,"promotion.enabled",b.enabled?"true":"false");
      return json({success:true,enabled:b.enabled});
    }
    if(path==="/admin/promotion/preview"&&method==="POST"){
      const b=await readJson(request),appId=Number(b.app_id);
      if(!Number.isSafeInteger(appId)||appId<1)return fail("Некорректный ID приложения");
      const app=await env.DB.prepare("SELECT id,title,description,category,version,status FROM appnest_apps WHERE id=?").bind(appId).first();
      if(!app||app.status!=="published")return fail("Опубликованное приложение не найдено",404);
      const message=buildPromotionMessage(app);
      if(!message)return fail("Недостаточно данных приложения для безопасной публикации",409);
      return json({success:true,message,uses_ai:false});
    }
    if(path==="/admin/promotion/queue"&&method==="POST"){
      const b=await readJson(request),appId=Number(b.app_id);
      if(!Number.isSafeInteger(appId)||appId<1)return fail("Некорректный ID приложения");
      const result=await queuePromotionApp(env,appId);
      if(result.reason==="app_not_published")return fail("Опубликованное приложение не найдено",404);
      if(result.reason==="app_data_incomplete")return fail("Недостаточно данных приложения для публикации",409);
      await audit(env,userId,"promotion.queue",String(appId),result.duplicate?"duplicate":"queued");
      return json({success:true,...result},result.duplicate?200:201);
    }
    if(path==="/admin/promotion/queue"&&method==="GET"){
      const {results=[]}=await env.DB.prepare("SELECT id,app_id,message,status,attempts,next_attempt_at,telegram_message_id,last_error,created_at,sent_at FROM appnest_promotion_queue ORDER BY created_at DESC LIMIT 50").all();
      return json({success:true,jobs:results});
    }
    if(path.startsWith("/admin/promotion/queue/")&&path.endsWith("/resolve")&&method==="POST"){
      const id=Number(path.split("/")[4]),b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1||typeof b.sent!=="boolean")return fail("Укажите корректный ID и результат проверки Telegram");
      const messageId=clean(String(b.telegram_message_id||""),50);
      const changed=b.sent
        ? await env.DB.prepare("UPDATE appnest_promotion_queue SET status='sent',sent_at=COALESCE(sent_at,datetime('now')),telegram_message_id=CASE WHEN ?='' THEN telegram_message_id ELSE ? END,lease_until=NULL,last_error='',updated_at=datetime('now') WHERE id=? AND status='uncertain'").bind(messageId,messageId,id).run()
        : await env.DB.prepare("UPDATE appnest_promotion_queue SET status='failed',lease_until=NULL,last_error='Administrator confirmed the message was not sent',updated_at=datetime('now') WHERE id=? AND status='uncertain'").bind(id).run();
      if(!changed.meta?.changes)return fail("Разрешить можно только публикацию со статусом uncertain",409);
      await audit(env,userId,"promotion.resolve",String(id),b.sent?"confirmed_sent":"confirmed_not_sent");
      return json({success:true,status:b.sent?"sent":"failed"});
    }
    if(path.startsWith("/admin/promotion/queue/")&&path.endsWith("/retry")&&method==="POST"){
      const id=Number(path.split("/")[4]);
      if(!Number.isSafeInteger(id)||id<1)return fail("Некорректный ID публикации");
      const changed=await env.DB.prepare("UPDATE appnest_promotion_queue SET status='queued',attempts=0,next_attempt_at=datetime('now'),lease_until=NULL,last_error='',updated_at=datetime('now') WHERE id=? AND status='failed'").bind(id).run();
      if(!changed.meta?.changes)return fail("Повторить можно только публикацию со статусом failed. Неопределённые отправки требуют ручной проверки.",409);
      await audit(env,userId,"promotion.retry",String(id));
      return json({success:true});
    }

    if(path==="/admin/developers"&&method==="GET"){
      const {results=[]}=await env.DB.prepare("SELECT u.telegram_id,u.username,u.first_name,u.is_blocked,u.last_seen_at AS last_seen,EXISTS(SELECT 1 FROM appnest_admins ad WHERE ad.user_id=u.telegram_id) db_admin,COUNT(DISTINCT a.id) apps_count,COUNT(DISTINCT CASE WHEN a.status='published' THEN a.id END) published_apps,COUNT(DISTINCT c.id) courses_count,COUNT(DISTINCT CASE WHEN c.status='published' THEN c.id END) published_courses FROM users u LEFT JOIN appnest_apps a ON a.created_by=u.telegram_id LEFT JOIN appnest_courses c ON c.created_by=u.telegram_id WHERE a.id IS NOT NULL OR c.id IS NOT NULL GROUP BY u.telegram_id ORDER BY apps_count DESC,courses_count DESC,u.last_seen_at DESC LIMIT 200").all();
      const envAdmins=(env.ADMIN_IDS||"").split(",").map(value=>value.trim()).filter(Boolean);
      return json({success:true,developers:results.map(row=>({...row,is_admin:!!row.db_admin||envAdmins.includes(String(row.telegram_id)),can_block:!row.db_admin&&!envAdmins.includes(String(row.telegram_id))}))});
    }
    if (path === "/admin/users" && method === "GET") {
      const {results=[]}=await env.DB.prepare("SELECT u.telegram_id,u.username,u.first_name,u.is_blocked,u.created_at,u.last_seen_at AS last_seen,EXISTS(SELECT 1 FROM appnest_admins a WHERE a.user_id=u.telegram_id) db_admin,EXISTS(SELECT 1 FROM appnest_apps a WHERE a.created_by=u.telegram_id UNION SELECT 1 FROM appnest_courses c WHERE c.created_by=u.telegram_id) is_developer FROM users u ORDER BY u.last_seen_at DESC LIMIT 200").all();
      const envAdmins=(env.ADMIN_IDS||"").split(",").map(value=>value.trim()).filter(Boolean);
      return json({success:true,users:results.map(row=>({...row,is_admin:!!row.db_admin||envAdmins.includes(String(row.telegram_id)),is_developer:!!row.is_developer,can_manage_role:String(row.telegram_id)!==String(userId)&&!envAdmins.includes(String(row.telegram_id))}))});
    }
    if(path.startsWith("/admin/users/")&&path.endsWith("/role")&&method==="PATCH"){
      const id=path.split("/")[3],body=await readJson(request),role=clean(body.role,20);
      if(!/^(?:\d{1,20}|(?:guest|web)_[0-9a-f-]{36})$/.test(id)||!["admin","user"].includes(role))return fail("Укажите пользователя и роль admin/user");
      const target=await env.DB.prepare("SELECT telegram_id FROM users WHERE telegram_id=?").bind(id).first();
      if(!target)return fail("Пользователь не найден",404);
      const envAdmins=(env.ADMIN_IDS||"").split(",").map(value=>value.trim()).filter(Boolean);
      if(role==="user"){
        if(id===String(userId))return fail("Нельзя снять собственную роль администратора",403);
        if(envAdmins.includes(id))return fail("Основного администратора из ADMIN_IDS нельзя снять через панель",403);
        const current=await env.DB.prepare("SELECT COUNT(*) n FROM appnest_admins").first();
        if(Number(current?.n||0)<=1&&!envAdmins.length)return fail("Нельзя удалить последнего администратора",409);
        await env.DB.prepare("DELETE FROM appnest_admins WHERE user_id=?").bind(id).run();
      }else{
        await env.DB.prepare("INSERT OR IGNORE INTO appnest_admins(user_id) VALUES(?)").bind(id).run();
      }
      await audit(env,userId,role==="admin"?"user.role.admin":"user.role.user",id);
      return json({success:true,user_id:id,role});
    }
    if (path === "/admin/overview" && method === "GET") {
      const safeFirst=async(sql,fallback={})=>{try{return await env.DB.prepare(sql).first()||fallback;}catch(error){console.error("admin overview query failed",String(error));throw new Error("Не удалось прочитать данные панели управления");}};
      const safeAll=async(sql)=>{try{return (await env.DB.prepare(sql).all()).results||[];}catch(error){console.error("admin overview query failed",String(error));throw new Error("Не удалось прочитать данные панели управления");}};
      const [apps,users,downloads,courses,purchases,activity,feedback,allApps,ads,channels,frequency,mode,adStats,adsDaily,promotionFinance] = await Promise.all([
        safeFirst("SELECT COUNT(*) n FROM appnest_apps WHERE status='published'",{n:0}),
        safeFirst("SELECT COUNT(*) n FROM users",{n:0}),
        safeFirst("SELECT COUNT(*) n FROM appnest_downloads",{n:0}),
        safeFirst("SELECT COUNT(*) n FROM appnest_courses",{n:0}),
        safeFirst("SELECT COUNT(*) n,COALESCE(SUM(amount_stars),0) stars FROM (SELECT id,amount_stars FROM appnest_pro_payments WHERE status='paid' UNION ALL SELECT id,amount_stars FROM appnest_promotion_payments WHERE status='paid' UNION ALL SELECT id,amount_stars FROM appnest_app_purchases WHERE status='paid' UNION ALL SELECT id,amount_stars FROM appnest_course_payments WHERE status='paid')",{n:0,stars:0}),
        safeFirst("SELECT COUNT(*) n FROM users WHERE last_seen_at>=datetime('now','-7 days')",{n:0}),
        safeAll("SELECT id,user_id,message,created_at,status FROM appnest_feedback WHERE status='open' ORDER BY created_at DESC LIMIT 50"),
        safeAll("SELECT id,title,description,developer,category,version,downloads,status,platforms_json,ios_url,ios_version,web_url,web_version,distribution_mode,price_stars,created_by FROM appnest_apps ORDER BY created_at DESC LIMIT 100"),
        safeAll("SELECT id,title,kind,creative_url,target_url,active,starts_at,ends_at,priority,impressions,clicks FROM appnest_ad_campaigns ORDER BY id DESC LIMIT 50"),
        safeAll("SELECT id,chat_id,title,invite_url,enabled FROM appnest_required_channels ORDER BY id"),
        safeAll("SELECT substr(created_at,1,10) day,COUNT(*) count FROM appnest_downloads GROUP BY substr(created_at,1,10) ORDER BY day DESC LIMIT 14"),
        safeFirst("SELECT value FROM appnest_settings WHERE key='subscription_mode'",{value:"all"}),
         safeFirst("SELECT COUNT(*) campaigns,COALESCE(SUM(impressions),0) impressions,COALESCE(SUM(clicks),0) clicks,SUM(CASE WHEN active=1 AND starts_at<=datetime('now') AND ends_at>=datetime('now') THEN 1 ELSE 0 END) active_campaigns,SUM(CASE WHEN ends_at<datetime('now') THEN 1 ELSE 0 END) ended_campaigns FROM appnest_ad_campaigns",{campaigns:0,impressions:0,clicks:0,active_campaigns:0,ended_campaigns:0}),
         safeAll("SELECT day,SUM(impressions) impressions,SUM(clicks) clicks FROM appnest_ad_frequency WHERE day>=date('now','-29 days') GROUP BY day ORDER BY day DESC LIMIT 30"),
         safeFirst("SELECT SUM(CASE WHEN status='paid' THEN 1 ELSE 0 END) paid_orders,COALESCE(SUM(CASE WHEN status='paid' THEN amount_stars ELSE 0 END),0) paid_stars,SUM(CASE WHEN status='refunded' THEN 1 ELSE 0 END) refunded_orders,COALESCE(SUM(CASE WHEN status='refunded' THEN amount_stars ELSE 0 END),0) refunded_stars FROM appnest_promotion_payments",{paid_orders:0,paid_stars:0,refunded_orders:0,refunded_stars:0})
      ]);
      return json({success:true,apps_count:Number(apps.n)||0,users_count:Number(users.n)||0,downloads_count:Number(downloads.n)||0,courses_count:Number(courses.n)||0,purchases_count:Number(purchases.n)||0,stars_revenue:Number(purchases.stars)||0,active_users_7d:Number(activity.n)||0,feedback,apps:allApps,ads:ads.map(ad=>({...ad,ctr:Number(ad.impressions)>0?Number(ad.clicks)/Number(ad.impressions):0,ended:ad.ends_at<new Date().toISOString().replace("T"," ").slice(0,19)})),ad_stats:{campaigns:Number(adStats.campaigns)||0,active_campaigns:Number(adStats.active_campaigns)||0,ended_campaigns:Number(adStats.ended_campaigns)||0,impressions:Number(adStats.impressions)||0,clicks:Number(adStats.clicks)||0,ctr:Number(adStats.impressions)>0?Number(adStats.clicks)/Number(adStats.impressions):0},ads_by_day:adsDaily,promotion_finance:{paid_orders:Number(promotionFinance.paid_orders)||0,paid_stars:Number(promotionFinance.paid_stars)||0,refunded_orders:Number(promotionFinance.refunded_orders)||0,refunded_stars:Number(promotionFinance.refunded_stars)||0,net_stars:Number(promotionFinance.paid_stars||0)-Number(promotionFinance.refunded_stars||0)},channels,downloads_by_day:frequency,subscription_mode:mode?.value||"all"});
    }
    if (path === "/admin/apps/catalog" && method === "POST") {
      const b=await readJson(request),title=clean(b.title,100),description=clean(b.description,5000),developer=clean(b.developer,120),category=clean(b.category,80),version=clean(b.version,40);
      const platforms=[...new Set(Array.isArray(b.platforms)?b.platforms:[])].filter(p=>["android","ios","web"].includes(p));
      const iosUrl=clean(b.ios_url,1000),webUrl=clean(b.web_url,1000);
      if(!title||!description||!category||!platforms.length)return fail("Заполните название, описание, категорию и платформы");
      if(platforms.includes("android"))return fail("Для Android-загрузки используйте форму APK. iOS/Web можно добавить отдельно.");
      if(platforms.includes("ios")&&iosUrl&&!validHttpUrl(iosUrl))return fail("Ссылка iOS должна быть корректной HTTPS-ссылкой");
      if(platforms.includes("web")&&!validHttpUrl(webUrl))return fail("Для Web укажите корректную HTTPS-ссылку");
      const mode=b.distribution_mode==="paid"?"paid":"free",price=mode==="paid"?Number(b.price_stars):0;
      const monetization=await env.DB.prepare("SELECT app_min_price_stars,paid_apps_enabled,free_apps_enabled FROM appnest_monetization_settings WHERE id=1").first();
      const minPrice=Number(monetization?.app_min_price_stars||50);
      if(!Number.isSafeInteger(price)||price<0||price>100000||(mode==="paid"&&(price<minPrice||b.terms_accepted!==true||!platforms.includes("android"))))return fail("Платная публикация требует Android APK, цену не ниже "+minPrice+" Stars и согласие с условиями");
      if(monetization&&((mode==="paid"&&Number(monetization.paid_apps_enabled)!==1)||(mode==="free"&&Number(monetization.free_apps_enabled)!==1)))return fail("Этот тип публикации временно отключён администратором",503);
      const inserted=await env.DB.prepare("INSERT INTO appnest_apps(title,description,developer,category,version,version_code,min_android,size_bytes,apk_key,apk_sha256,status,created_by,platforms_json,ios_url,ios_version,web_url,web_version,distribution_mode,price_stars,seller_terms_accepted_at) VALUES(?,?,?,?,?,0,'',0,'','',?,?, ?,?,?,?,?,?,?,CASE WHEN ?='paid' THEN datetime('now') ELSE NULL END)")
        .bind(title,description,developer,category,version,"draft",userId,JSON.stringify(platforms),iosUrl,clean(b.ios_version,40),webUrl,clean(b.web_version,40),mode,price,mode).run();
      const id=inserted.meta.last_row_id;
      if(mode==="paid")await env.DB.prepare("INSERT INTO appnest_app_price_history(app_id,changed_by,old_mode,old_price_stars,new_mode,new_price_stars) VALUES(?,?,'free',0,'paid',?)").bind(id,userId,price).run();
      await audit(env,userId,"app.create",String(id),"platforms="+platforms.join(",")+"; mode="+mode);
      return json({success:true,id,platforms,status:"draft",distribution_mode:mode,price_stars:price},201);
    }
    if (path === "/admin/apps" && method === "POST") {
      const form=await request.formData(); const title=clean(form.get("title"),100), description=clean(form.get("description"),5000), developer=clean(form.get("developer"),120), category=clean(form.get("category"),80), version=clean(form.get("version"),40), minAndroid=clean(form.get("min_android"),40);
      const apk=form.get("apk"), icon=form.get("icon");
      if(!title || !description || !category || !(apk instanceof File) || apk.size<8 || !apk.name.toLowerCase().endsWith(".apk")) return fail("Укажите название, описание, категорию и корректный APK");
      if(apk.size>Number(env.MAX_DIRECT_APK_BYTES || 16777216)) return fail("Для файлов больше 16 МиБ используйте multipart-загрузку",413);
      const head=new Uint8Array(await apk.slice(0,4).arrayBuffer()); if(head.length<4||head[0]!==0x50||head[1]!==0x4b||head[2]!==0x03||head[3]!==0x04) return fail("APK не имеет ZIP-сигнатуру");
      if(!env.FILES) return fail("R2 binding FILES не настроен",503);
      const bytes=await apk.arrayBuffer(); const digest=hex(await crypto.subtle.digest("SHA-256",bytes)); const key="apk/"+crypto.randomUUID()+".apk";
      await env.FILES.put(key,bytes,{httpMetadata:{contentType:"application/vnd.android.package-archive"}});
      let iconKey=null;
      if(icon instanceof File && icon.size>0) {
        if(icon.size>2*1024*1024 || !/^image\/(png|jpeg|webp)$/.test(icon.type)) { await env.FILES.delete(key); return fail("Недопустимая иконка"); }
        const iconBytes=await icon.arrayBuffer(),sig=new Uint8Array(iconBytes.slice(0,12));
        const png=sig.length>=8&&sig[0]===137&&sig[1]===80&&sig[2]===78&&sig[3]===71&&sig[4]===13&&sig[5]===10&&sig[6]===26&&sig[7]===10;
        const jpeg=sig[0]===255&&sig[1]===216&&sig[2]===255;
        const webp=sig.length>=12&&String.fromCharCode(...sig.slice(0,4))==="RIFF"&&String.fromCharCode(...sig.slice(8,12))==="WEBP";
        if(!(png||jpeg||webp)) { await env.FILES.delete(key); return fail("Содержимое иконки не соответствует MIME-типу"); }
        iconKey="icons/"+crypto.randomUUID(); await env.FILES.put(iconKey,iconBytes,{httpMetadata:{contentType:icon.type}});
      }
      let createdAppId=null;
      try {
        const inserted=await env.DB.prepare("INSERT INTO appnest_apps(title,description,developer,category,version,min_android,size_bytes,apk_key,apk_sha256,icon_key,status,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").bind(title,description,developer,category,version,minAndroid,apk.size,key,digest,iconKey,"published",userId).run();
        createdAppId=inserted.meta.last_row_id;
        await env.DB.prepare("INSERT INTO appnest_app_versions(app_id,version,version_code,min_android,size_bytes,apk_key,sha256,release_notes) VALUES(?,?,?,?,?,?,?,?)").bind(createdAppId,version,0,minAndroid,apk.size,key,digest,"").run();
      } catch(error) {
        if(createdAppId) await env.DB.prepare("DELETE FROM appnest_apps WHERE id=?").bind(createdAppId).run();
        await env.FILES.delete(key); if(iconKey) await env.FILES.delete(iconKey); throw error;
      }
      try{await audit(env,userId,"app.create",String(createdAppId),`sha256=${digest}`);}catch(error){console.warn("App audit event was not saved:",error?.message||"audit failed");}
      return json({success:true,id:createdAppId,sha256:digest,size_bytes:apk.size},201);
    }
    if (path.startsWith("/admin/apps/") && method === "PATCH") {
      const id=Number(path.split("/")[3]);
      if(!Number.isSafeInteger(id)||id<1) return fail("Некорректный ID приложения");
      const body=await readJson(request);
      const ownedApp=await env.DB.prepare("SELECT id,created_by,status FROM appnest_apps WHERE id=?").bind(id).first();
      if(!ownedApp)return fail("Приложение не найдено",404);
      if(!session.isAdmin&&String(ownedApp.created_by)!==String(userId))return fail("Приложение не найдено среди ваших",404);
      if(!session.isAdmin&&body.status!==undefined)return fail("Разработчик не может самостоятельно публиковать приложение",403);
      if(!session.isAdmin&&!["draft","rejected","archived"].includes(ownedApp.status))return fail("Редактировать можно только черновик или отклонённое приложение",409);
      const fields={title:"title",description:"description",developer:"developer",category:"category",version:"version",min_android:"min_android",status:"status",ios_url:"ios_url",ios_version:"ios_version",web_url:"web_url",web_version:"web_version"};
      const sets=[],values=[];
      for(const [key,col] of Object.entries(fields)) if(body[key]!==undefined){ const value=clean(body[key],key==="description"?5000:500); if(key==="status"&&!["draft","pending_review","published","rejected","suspended","archived"].includes(value)) return fail("Недопустимый статус"); if(["ios_url","web_url"].includes(key)&&value&&!validHttpUrl(value)) return fail("Ссылка "+key+" должна быть корректным HTTPS/HTTP URL"); sets.push(col+"=?"); values.push(value); }
      if(body.platforms!==undefined){
        const platforms=[...new Set(Array.isArray(body.platforms)?body.platforms:[])].filter(p=>["android","ios","web"].includes(p));
        if(!platforms.length)return fail("Выберите хотя бы одну платформу");
        if(platforms.includes("ios")&&body.ios_url&&!validHttpUrl(body.ios_url))return fail("Ссылка iOS должна быть корректной HTTPS-ссылкой");
        if(platforms.includes("web")&&!validHttpUrl(body.web_url||""))return fail("Для Web укажите HTTPS-ссылку");
        if(platforms.includes("android")){
          const existing=await env.DB.prepare("SELECT apk_key FROM appnest_apps WHERE id=?").bind(id).first();
          if(!existing?.apk_key)return fail("Для Android требуется загрузить APK");
        }
        sets.push("platforms_json=?");values.push(JSON.stringify(platforms));
      }
      if(!sets.length) return fail("Нет изменений");
      values.push(id);
      const changed=await env.DB.prepare("UPDATE appnest_apps SET "+sets.join(",")+",updated_at=datetime('now') WHERE id=?").bind(...values).run();
      if(!changed.meta?.changes) return fail("Приложение не найдено",404);
      await audit(env,userId,"app.update",String(id)); return json({success:true});
    }
    if (path === "/admin/channels" && method === "POST") {
      const b=await readJson(request); const chatId=clean(String(b.chat_id||""),120),title=clean(b.title,120),invite=clean(b.invite_url,500);
      if(!chatId||!title||!/^https:\/\/(t\.me|telegram\.me)\//.test(invite)) return fail("Проверьте chat_id, название и ссылку канала");
      await env.DB.prepare("INSERT INTO appnest_required_channels(chat_id,title,invite_url,enabled) VALUES(?,?,?,0)").bind(chatId,title,invite).run(); await audit(env,userId,"channel.create",chatId); return json({success:true,enabled:false,message:"Канал добавлен выключенным. Сначала проверьте, что бот является администратором, затем включите обязательную подписку."},201);
    }
    if (path === "/admin/subscription-mode" && method === "PUT") {
      const b=await readJson(request); if(!["all","any"].includes(b.mode)) return fail("Режим должен быть all или any");
      await env.DB.prepare("INSERT INTO appnest_settings(key,value) VALUES('subscription_mode',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(b.mode).run(); await audit(env,userId,"subscription.mode",b.mode); return json({success:true});
    }
    if (path === "/admin/ads" && method === "POST") {
      const b=await readJson(request); const title=clean(b.title,120),kind=clean(b.kind,40),creative=clean(b.creative_url,1000),target=clean(b.target_url,1000),starts=clean(b.starts_at,40),ends=clean(b.ends_at,40);
      if(!title||!["banner","channel","task"].includes(kind)||!validHttpUrl(target)||(creative&&!validHttpUrl(creative))||!starts||!ends||!Number.isFinite(Date.parse(starts))||!Number.isFinite(Date.parse(ends))||new Date(starts)>=new Date(ends)) return fail("Некорректные параметры кампании");
      await env.DB.prepare("INSERT INTO appnest_ad_campaigns(title,kind,creative_url,target_url,starts_at,ends_at,active,priority) VALUES(?,?,?,?,?,?,?,?)").bind(title,kind,creative,target,starts,ends,b.active===false?0:1,Number(b.priority)||0).run(); await audit(env,userId,"ad.create",title); return json({success:true},201);
    }
    if (path.startsWith("/admin/users/") && method === "PATCH") {
      const id=path.split("/")[3], b=await readJson(request);
      if(!/^(?:\d{1,20}|(?:guest|web)_[0-9a-f-]{36})$/.test(id)||typeof b.blocked!=="boolean") return fail("Некорректные данные");
      if(b.blocked && (id===String(userId) || await webAdmin(env,id))) return fail("Нельзя блокировать текущего администратора или другого администратора",403);
      const changed=await env.DB.prepare("UPDATE users SET is_blocked=? WHERE telegram_id=?").bind(b.blocked?1:0,id).run();
      if(!changed.meta?.changes) return fail("Пользователь не найден",404);
      await audit(env,userId,b.blocked?"user.block":"user.unblock",id); return json({success:true});
    }
    if (path === "/admin/notifications" && method === "POST") {
      const b=await readJson(request); const title=clean(b.title,120),message=clean(b.message,2000); if(!title||!message) return fail("Заполните заголовок и сообщение");
      await env.DB.prepare("INSERT INTO appnest_notifications(title,message,active) VALUES(?,?,1)").bind(title,message).run(); await audit(env,userId,"notification.create",title); return json({success:true},201);
    }
    if (path === "/admin/feedback" && method === "GET") {
      const {results=[]}=await env.DB.prepare("SELECT * FROM appnest_feedback ORDER BY created_at DESC LIMIT 200").all(); return json({success:true,feedback:results});
    }
    if(path.startsWith("/admin/feedback/")&&method==="PATCH"){
      const id=Number(path.split("/")[3]),b=await readJson(request);
      if(!Number.isSafeInteger(id)||id<1||!["open","resolved"].includes(b.status))return fail("Укажите корректный статус обращения");
      const changed=await env.DB.prepare("UPDATE appnest_feedback SET status=? WHERE id=?").bind(b.status,id).run();
      if(!changed.meta?.changes)return fail("Обращение не найдено",404);
      await audit(env,userId,"feedback.status",String(id),b.status);
      return json({success:true,status:b.status});
    }
    if (path === "/admin/audit" && method === "GET") {
      const {results=[]}=await env.DB.prepare("SELECT actor_id,action,target,details,created_at FROM appnest_admin_audit ORDER BY id DESC LIMIT 200").all(); return json({success:true,events:results});
    }
    return fail("Endpoint not found",404);
  }
  return fail("Endpoint not found",404);
}

const PROMOTION_CATALOG_URL = PRODUCTION_MINI_APP_URL;
function promotionText(value, max = 420) {
  return clean(value, max).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}
export function buildPromotionMessage(app, catalogUrl = PROMOTION_CATALOG_URL) {
  const title = promotionText(app?.title, 100);
  const description = promotionText(app?.description, 420);
  const category = promotionText(app?.category, 60);
  const version = promotionText(app?.version, 40);
  if (!title || !version || !Number.isSafeInteger(Number(app?.id)) || Number(app.id) < 1) return null;
  const details = description ? "\n" + description : "";
  const categoryLine = category ? category : "—";
  return [
    "🇷🇺 Приложение в APPNEST",
    "",
    "📱 " + title,
    details,
    "Категория: " + categoryLine + " · Версия: " + version,
    "Открыть каталог: " + catalogUrl,
    "",
    "🇹🇯 Барнома дар APPNEST",
    "",
    "📱 " + title,
    details,
    "Категория: " + categoryLine + " · Нусха: " + version,
    "Каталогро кушоед: " + catalogUrl,
    "",
    "🇬🇧 App on APPNEST",
    "",
    "📱 " + title,
    details,
    "Category: " + categoryLine + " · Version: " + version,
    "Open the catalog: " + catalogUrl
  ].join("\n").replace(/\n{3,}/g, "\n\n").slice(0, 3900);
}
async function queuePromotionApp(env, appId) {
  const app = await env.DB.prepare("SELECT id,title,description,category,version,status FROM appnest_apps WHERE id=?").bind(appId).first();
  if (!app || app.status !== "published") return { queued: false, reason: "app_not_published" };
  const message = buildPromotionMessage(app, miniAppUrl(env));
  if (!message) return { queued: false, reason: "app_data_incomplete" };
  const digest = hex(await crypto.subtle.digest("SHA-256", encoder.encode(message)));
  const result = await env.DB.prepare("INSERT OR IGNORE INTO appnest_promotion_queue(app_id,message,content_sha256,status) VALUES(?,?,?,'queued')").bind(app.id,message,digest).run();
  return { queued: !!result.meta?.changes, duplicate: !result.meta?.changes, app_id: app.id };
}
export async function runPromotionEngine(env) {
  if (!env?.DB || !env.BOT_TOKEN) return { status: "unconfigured" };
  const settings = await env.DB.prepare("SELECT enabled,channel_id,started_at FROM appnest_promotion_settings WHERE id=1").first();
  if (!settings?.enabled || !settings.channel_id) return { status: "disabled" };

  // An expired send lease is deliberately not retried: Telegram may have accepted the
  // message before a network interruption. Manual review avoids accidental duplicate posts.
  await env.DB.prepare("UPDATE appnest_promotion_queue SET status='uncertain',lease_until=NULL,last_error='Send lease expired; check the channel before retrying',updated_at=datetime('now') WHERE status='sending' AND lease_until<=datetime('now')").run();

  if (settings.started_at) {
    const nextApp = await env.DB.prepare("SELECT a.id FROM appnest_apps a WHERE a.status='published' AND (a.created_at>=? OR a.updated_at>=?) AND NOT EXISTS(SELECT 1 FROM appnest_promotion_queue q WHERE q.app_id=a.id) ORDER BY a.created_at ASC,a.id ASC LIMIT 1").bind(settings.started_at,settings.started_at).first();
    if (nextApp) await queuePromotionApp(env, Number(nextApp.id));
  }

  const recent = await env.DB.prepare("SELECT id FROM appnest_promotion_queue WHERE (status='sent' AND sent_at>=datetime('now','-1 day')) OR (status='uncertain' AND updated_at>=datetime('now','-1 day')) LIMIT 1").first();
  if (recent) return { status: "daily_limit" };

  const job = await env.DB.prepare("SELECT id,message,attempts FROM appnest_promotion_queue WHERE status IN ('queued','retry') AND next_attempt_at<=datetime('now') ORDER BY created_at,id LIMIT 1").first();
  if (!job) return { status: "idle" };
  const claim = await env.DB.prepare("UPDATE appnest_promotion_queue SET status='sending',attempts=attempts+1,lease_until=datetime('now','+15 minutes'),updated_at=datetime('now') WHERE id=? AND status IN ('queued','retry') AND next_attempt_at<=datetime('now')").bind(job.id).run();
  if (!claim.meta?.changes) return { status: "busy" };

  const currentSettings = await env.DB.prepare("SELECT enabled,channel_id FROM appnest_promotion_settings WHERE id=1").first();
  if (!currentSettings?.enabled || currentSettings.channel_id !== settings.channel_id) {
    await env.DB.prepare("UPDATE appnest_promotion_queue SET status='queued',lease_until=NULL,updated_at=datetime('now') WHERE id=? AND status='sending'").bind(job.id).run();
    return { status: "disabled" };
  }
  const attempts = Number(job.attempts || 0) + 1;
  let response, payload;
  try {
    response = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/sendMessage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: settings.channel_id, text: job.message, disable_web_page_preview: true })
    });
    payload = await response.json();
  } catch {
    await env.DB.prepare("UPDATE appnest_promotion_queue SET status='uncertain',lease_until=NULL,last_error='Telegram request outcome is unknown; check the channel before retrying',updated_at=datetime('now') WHERE id=? AND status='sending'").bind(job.id).run();
    return { status: "uncertain", job_id: job.id };
  }

  if (response.ok && payload?.ok && payload.result?.message_id) {
    await env.DB.prepare("UPDATE appnest_promotion_queue SET status='sent',sent_at=datetime('now'),telegram_message_id=?,lease_until=NULL,last_error='',updated_at=datetime('now') WHERE id=? AND status='sending'").bind(String(payload.result.message_id),job.id).run();
    return { status: "sent", job_id: job.id };
  }
  const errorCode = Number(payload?.error_code || response.status);
  const errorText = promotionText(payload?.description || ("Telegram HTTP " + response.status), 300);
  if (errorCode === 429 && attempts < 5) {
    const requested = Number(payload?.parameters?.retry_after);
    const delay = Math.min(Number.isInteger(requested) && requested > 0 ? requested : 60 * (2 ** (attempts - 1)), 21600);
    await env.DB.prepare("UPDATE appnest_promotion_queue SET status='retry',next_attempt_at=datetime('now',?),lease_until=NULL,last_error=?,updated_at=datetime('now') WHERE id=? AND status='sending'").bind("+" + delay + " seconds",errorText,job.id).run();
    return { status: "retry", job_id: job.id, retry_after: delay };
  }
  if (response.status >= 500) {
    await env.DB.prepare("UPDATE appnest_promotion_queue SET status='uncertain',lease_until=NULL,last_error=?,updated_at=datetime('now') WHERE id=? AND status='sending'").bind(errorText,job.id).run();
    return { status: "uncertain", job_id: job.id };
  }
  await env.DB.prepare("UPDATE appnest_promotion_queue SET status='failed',lease_until=NULL,last_error=?,updated_at=datetime('now') WHERE id=? AND status='sending'").bind(errorText,job.id).run();
  return { status: "failed", job_id: job.id };
}

async function queueTonPayoutForRequest(env,requestId){
  if(env.TON_PAYOUT_ENABLED!=="true")return {queued:false,reason:"TON payout runtime is disabled"};
  const [settings,request,wallet]=await Promise.all([
    env.DB.prepare("SELECT enabled,network,rate_nano_per_star,min_payout_stars FROM appnest_ton_payout_settings WHERE id=1").first(),
    env.DB.prepare("SELECT id,creator_id,amount_stars,status FROM appnest_creator_payout_requests WHERE id=?").bind(requestId).first(),
    env.DB.prepare("SELECT wallet_address,network FROM appnest_creator_ton_wallets WHERE creator_id=(SELECT creator_id FROM appnest_creator_payout_requests WHERE id=?)").bind(requestId).first()
  ]);
  const runtimeNetwork=String(env.TON_PAYOUT_NETWORK||"testnet"),rate=String(settings?.rate_nano_per_star||"0");
  if(!request||request.status!=="approved"||!wallet||settings?.enabled!==1||settings.network!==runtimeNetwork||wallet.network!==runtimeNetwork||!/^[1-9][0-9]{0,17}$/.test(rate)||Number(request.amount_stars)<Number(settings.min_payout_stars||100))return {queued:false,reason:"TON payout configuration or verified wallet is incomplete"};
  const treasury=await getTonTreasuryStatus(env,runtimeNetwork);
  if(!treasury.configured||!treasury.deployed)return {queued:false,reason:treasury.error||"TON treasury wallet is not deployed"};
  const existingItems=await env.DB.prepare("SELECT COUNT(*) count FROM appnest_creator_payout_items WHERE payout_request_id=?").bind(requestId).first();
  if(!Number(existingItems?.count||0)){
    const [courses,apps]=await Promise.all([
      env.DB.prepare("SELECT id,creator_net_stars amount FROM appnest_course_creator_ledger WHERE creator_id=? AND payout_status='requested' AND creator_net_stars>0").bind(String(request.creator_id)).all(),
      env.DB.prepare("SELECT p.id,p.developer_net_stars amount FROM appnest_app_purchases p JOIN appnest_apps a ON a.id=p.app_id WHERE a.created_by=? AND p.status='paid' AND p.payout_status='requested' AND p.refunded_at IS NULL AND p.developer_net_stars>0").bind(String(request.creator_id)).all()
    ]);
    const backfill=[];
    for(const row of courses.results||[])backfill.push(env.DB.prepare("INSERT OR IGNORE INTO appnest_creator_payout_items(payout_request_id,source_type,source_id,amount_stars) VALUES(?,'course',?,?)").bind(requestId,row.id,Number(row.amount)));
    for(const row of apps.results||[])backfill.push(env.DB.prepare("INSERT OR IGNORE INTO appnest_creator_payout_items(payout_request_id,source_type,source_id,amount_stars) VALUES(?,'app',?,?)").bind(requestId,row.id,Number(row.amount)));
    if(backfill.length)await env.DB.batch(backfill);
  }
  const reserved=await env.DB.prepare("SELECT COALESCE(SUM(amount_stars),0) amount FROM appnest_creator_payout_items WHERE payout_request_id=?").bind(requestId).first();
  if(Number(reserved?.amount||0)!==Number(request.amount_stars))return {queued:false,reason:"Reserved source earnings do not match the payout request amount"};
  const amountNano=(BigInt(request.amount_stars)*BigInt(rate)).toString();
  await env.DB.prepare("INSERT OR IGNORE INTO appnest_ton_payouts(payout_request_id,creator_id,wallet_address,network,amount_stars,rate_nano_per_star,amount_nano,status,idempotency_key) VALUES(?,?,?,?,?,?,?,'queued',?)")
    .bind(requestId,String(request.creator_id),wallet.wallet_address,runtimeNetwork,Number(request.amount_stars),rate,amountNano,"creator-payout-"+requestId).run();
  return {queued:true,amount_nano:amountNano,network:runtimeNetwork};
}

async function processTonPayoutQueue(env){
  if(env.TON_PAYOUT_ENABLED!=="true"||!env.TON_PAYOUT_MNEMONIC||!env.TONCENTER_API_KEY)return;
  const settings=await env.DB.prepare("SELECT enabled,network FROM appnest_ton_payout_settings WHERE id=1").first();
  const network=String(env.TON_PAYOUT_NETWORK||"testnet");
  if(settings?.enabled!==1||settings.network!==network)return;
  await env.DB.prepare("UPDATE appnest_ton_payouts SET status='manual_review',last_error='Worker stopped while payout was processing; outcome must be checked before any retry',updated_at=datetime('now') WHERE status='processing' AND processing_started_at<datetime('now','-10 minutes')").run();
  await env.DB.prepare("UPDATE appnest_ton_payouts SET status='manual_review',last_error='No matching recipient transaction found within 24 hours; check the chain before retrying',updated_at=datetime('now') WHERE status='broadcast' AND broadcast_at<datetime('now','-24 hours')").run();
  const {results:broadcasts=[]}=await env.DB.prepare("SELECT * FROM appnest_ton_payouts WHERE status='broadcast' AND network=? ORDER BY id LIMIT 10").bind(network).all();
  for(const payout of broadcasts){
    try{
      const receipt=await findTonPayoutReceipt(env,payout);
      if(!receipt.confirmed)continue;
      await env.DB.batch([
        env.DB.prepare("UPDATE appnest_ton_payouts SET status='confirmed',tx_hash=CASE WHEN ?<>'' THEN ? ELSE tx_hash END,confirmed_at=datetime('now'),updated_at=datetime('now'),last_error='' WHERE id=? AND status='broadcast'").bind(receipt.tx_hash||"",receipt.tx_hash||"",payout.id),
        env.DB.prepare("UPDATE appnest_creator_payout_requests SET status='paid',paid_at=datetime('now'),updated_at=datetime('now'),moderator_note='TON confirmed on-chain: '||? WHERE id=? AND status='approved'").bind(receipt.tx_hash||payout.tx_hash,payout.payout_request_id),
        env.DB.prepare("UPDATE appnest_course_creator_ledger SET payout_status='paid',paid_at=datetime('now') WHERE id IN (SELECT source_id FROM appnest_creator_payout_items WHERE payout_request_id=? AND source_type='course') AND payout_status='requested'").bind(payout.payout_request_id),
        env.DB.prepare("UPDATE appnest_app_purchases SET payout_status='paid' WHERE id IN (SELECT source_id FROM appnest_creator_payout_items WHERE payout_request_id=? AND source_type='app') AND payout_status='requested'").bind(payout.payout_request_id)
      ]);
      await notifyUser(env,String(payout.creator_id),"creator_payout","Выплата TON подтверждена","Перевод TON по заявке #"+payout.payout_request_id+" подтверждён в блокчейне.","payout",payout.payout_request_id);
    }catch(error){console.warn("TON payout confirmation check failed:",error?.message||"unknown error");}
  }
  const {results:queued=[]}=await env.DB.prepare("SELECT * FROM appnest_ton_payouts WHERE status='queued' AND network=? ORDER BY id LIMIT 3").bind(network).all();
  for(const payout of queued){
    const claimed=await env.DB.prepare("UPDATE appnest_ton_payouts SET status='processing',processing_started_at=datetime('now'),updated_at=datetime('now') WHERE id=? AND status='queued'").bind(payout.id).run();
    if(!claimed.meta?.changes)continue;
    try{
      const sent=await broadcastTonPayout(env,payout);
      await env.DB.prepare("UPDATE appnest_ton_payouts SET status='broadcast',seqno=?,tx_hash=?,broadcast_at=datetime('now'),updated_at=datetime('now'),last_error='' WHERE id=? AND status='processing'").bind(sent.seqno,sent.tx_hash,payout.id).run();
      await audit(env,payout.creator_id,"creator.ton_payout.broadcast",String(payout.id),sent.tx_hash);
    }catch(error){
      await env.DB.prepare("UPDATE appnest_ton_payouts SET status='manual_review',last_error=?,updated_at=datetime('now') WHERE id=? AND status='processing'").bind(clean(error?.message||"TON payout failed; verify chain state before retry",500),payout.id).run();
      console.error("TON payout moved to manual review:",payout.id,error?.message||"unknown error");
    }
  }
}

async function cleanupExpired(env) {
  if(!env.DB) return;
  const now=Math.floor(Date.now()/1000);
  const {results=[]}=await env.DB.prepare("SELECT id,object_key,r2_upload_id FROM appnest_upload_sessions WHERE status='open' AND expires_at<=? LIMIT 100").bind(now).all();
  for(const session of results){
    if(env.FILES){
      try{await env.FILES.resumeMultipartUpload(session.object_key,session.r2_upload_id).abort();}
      catch(error){console.warn("Expired multipart cleanup:",error?.message||"abort failed");}
    }
    await env.DB.prepare("UPDATE appnest_upload_sessions SET status='failed' WHERE id=? AND status='open'").bind(session.id).run();
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM appnest_download_tokens WHERE expires_at<? OR used_at IS NOT NULL").bind(now),
    env.DB.prepare("DELETE FROM appnest_auth_sessions WHERE expires_at<?").bind(now),
    env.DB.prepare("DELETE FROM appnest_rate_limits WHERE expires_at<?").bind(now),
    env.DB.prepare("DELETE FROM appnest_ad_frequency WHERE day<date('now','-90 days')"),
    env.DB.prepare("DELETE FROM appnest_payment_webhook_updates WHERE created_at<datetime('now','-90 days')"),
    env.DB.prepare("DELETE FROM appnest_ton_wallet_challenges WHERE expires_at<? OR (consumed_at IS NOT NULL AND created_at<datetime('now','-1 day'))").bind(now),
    env.DB.prepare("DELETE FROM appnest_upload_sessions WHERE status IN ('completed','aborted','failed') AND created_at<datetime('now','-30 days')")
  ]);
}
function safeArray(value) { try { const x=JSON.parse(value||"[]"); return Array.isArray(x)?x:[]; } catch { return []; } }
export { sha256Readable, cleanupExpired, mediaObject, runAnalyticsAutopilot, telegramWebhookUrl, miniAppUrl, apiBaseUrl };
export default {
  async scheduled(event, env, ctx) {
    const scheduledAt = new Date(Number(event?.scheduledTime) || Date.now());
    const tasksToRun = [processTonPayoutQueue(env)];
    if (scheduledAt.getUTCMinutes() === 0) {
      tasksToRun.push(ensureTelegramWebhook(env), cleanupExpired(env), runPromotionEngine(env), runAnalyticsAutopilot(env));
    }
    const tasks = Promise.allSettled(tasksToRun).then(results => {
      for (const result of results) {
        if (result.status === "rejected") console.error("APPNEST scheduled task failed:", result.reason?.message || "unknown error");
      }
    });
    if (ctx?.waitUntil) ctx.waitUntil(tasks); else await tasks;
  },
  async fetch(request, env, ctx) {
    const requestPath = new URL(request.url).pathname;
    if (env.BOT_TOKEN && ctx?.waitUntil && requestPath !== "/api/telegram/webhook" && Date.now() - telegramWebhookCheckAt > 3600000) {
      telegramWebhookCheckAt = Date.now();
      ctx.waitUntil(ensureTelegramWebhook(env).catch(error => { telegramWebhookCheckAt = 0; console.error("APPNEST Telegram webhook setup failed:", error?.message || "unknown error"); }));
    }
    const origin = request.headers.get("Origin");
    const allowedOrigins = [...(env.ALLOWED_ORIGINS || "").split(","), ...(env.ALLOWED_ORIGIN || "").split(","), miniAppUrl(env)]
      .map(value => value.trim()).filter(Boolean);
    const cors = { "vary": "Origin", "access-control-allow-credentials": "true" };
    if (origin && allowedOrigins.includes(origin)) cors["access-control-allow-origin"] = origin;
    if (!["GET","HEAD","OPTIONS"].includes(request.method) && origin && !allowedOrigins.includes(origin)) {
      return new Response(JSON.stringify({success:false,error:"Origin not allowed"}),{status:403,headers:JSON_HEADERS});
    }
    try {
      const response = await handle(request,env);
      const headers = new Headers(response.headers);
      headers.delete("access-control-allow-origin");
      const isPublicTonAsset=/\/api\/ton-connect-(?:manifest\.json|icon\.png)$/.test(requestPath);
      if(isPublicTonAsset){
        headers.set("access-control-allow-origin","*");
        headers.delete("access-control-allow-credentials");
      }else{
        for (const [k,v] of Object.entries(cors)) headers.set(k,v);
      }
      return new Response(response.body,{status:response.status,headers});
    } catch (error) {
      const status=error?.status===413?413:error?.status===400?400:500;
      if(status===500) console.error("APPNEST API error:", error?.message || "internal error");
      const message=status===500?"Внутренняя ошибка сервера":(error?.message||"Некорректный запрос");
      return new Response(JSON.stringify({success:false,error:message}),{status,headers:{...JSON_HEADERS,...cors}});
    }
  }
};
