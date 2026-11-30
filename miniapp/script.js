(() => {
  "use strict";

  const API = new URL(document.querySelector('meta[name="appnest-api-base"]')?.content || "https://appnest-api.anas-grow-up-3.workers.dev/api", window.location.origin).href.replace(/\/+$/, "");
  const PAGE_SIZE = 12;
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  const tg = window.Telegram?.WebApp;
  tg?.ready();
  tg?.expand();

  const state = {
    page: "home",
    apps: [],
    categories: [],
    filtered: [],
    selectedApp: null,
    favorites: new Set(),
    history: [],
    notifications: [],
    user: null,
    isAdmin: false,
    language: "ru",
    category: "all",
    search: "",
    sort: "popular",
    pageNumber: 1,
    loading: false
  };

  const initData = tg?.initData || "";
  let telegramAuthDisabled = false;
  try { telegramAuthDisabled = localStorage.getItem("appnest-telegram-auth-disabled") === "1"; } catch {}


  function setUploadProgress(done,total,label="Загрузка") {
    const bar=$("#uploadProgress"),status=$("#uploadStatus");
    if(bar) bar.value=total?Math.min(100,Math.round(done/total*100)):0;
    if(status) status.textContent=label+" · "+(total?Math.round(done/total*100):0)+"%";
  }
  const uploadSessionCache = new WeakMap();

  function sendUploadPart(uploadId,partNumber,bytes,onProgress) {
    return new Promise((resolve,reject)=>{
      const xhr=new XMLHttpRequest();
      xhr.open("PUT",API+`/admin/uploads/${encodeURIComponent(uploadId)}/parts?part_number=${partNumber}`);
      xhr.withCredentials=true;
      xhr.setRequestHeader("X-Telegram-Init-Data",initData);
      try { const token=localStorage.getItem("appnest-session-token"); if(token) xhr.setRequestHeader("Authorization","Bearer "+token); } catch {}
      xhr.setRequestHeader("Content-Type","application/octet-stream");
      xhr.upload.onprogress=e=>{if(e.lengthComputable) onProgress(e.loaded,e.total);};
      xhr.onload=()=>{
        let data={};try{data=JSON.parse(xhr.responseText);}catch{}
        if(xhr.status>=200&&xhr.status<300) resolve(data);
        else {const error=new Error(data.error||"Ошибка части "+partNumber);error.status=xhr.status;reject(error);}
      };
      xhr.onerror=()=>reject(new Error("Сетевая ошибка при загрузке части "+partNumber));
      xhr.onabort=()=>reject(new Error("Загрузка отменена"));
      xhr.send(bytes);
    });
  }

  async function uploadFileMultipart(file,kind,extra={},onProgress=()=>{}) {
    let sessions=uploadSessionCache.get(file);
    if(!sessions){sessions=new Map();uploadSessionCache.set(file,sessions);}
    const cacheKey=kind+":"+JSON.stringify(Object.entries(extra).sort(([a],[b])=>a.localeCompare(b)));
    let session=sessions.get(cacheKey);
    if(!session){
      const init=await request("/admin/uploads",{method:"POST",body:JSON.stringify({
        kind,filename:file.name,size_bytes:file.size,content_type:file.type||"application/octet-stream",
        ...extra
      })});
      session={uploadId:init.upload_id,partSize:init.part_size||8388608,completedParts:new Set()};
      sessions.set(cacheKey,session);
    }
    const count=Math.ceil(file.size/session.partSize);
    let sent=[...session.completedParts].reduce((total,part)=>total+Math.min(session.partSize,file.size-(part-1)*session.partSize),0);
    onProgress(sent,file.size);
    try {
      for(let part=1;part<=count;part++){
        if(session.completedParts.has(part)) continue;
        const chunk=file.slice((part-1)*session.partSize,Math.min(part*session.partSize,file.size));
        let done=false,error;
        for(let attempt=0;attempt<3&&!done;attempt++){
          try {
            await sendUploadPart(session.uploadId,part,chunk,loaded=>{
              onProgress(sent+Math.min(loaded,chunk.size),file.size);
            });
            done=true;
            session.completedParts.add(part);
            sent+=chunk.size;
            onProgress(sent,file.size);
          } catch(e) {
            error=e;
            if(e.status===404||e.status===410) {
              sessions.delete(cacheKey);
              throw new Error("Сессия загрузки истекла. Повторите выбор файла для новой загрузки.");
            }
            if(attempt<2) await new Promise(r=>setTimeout(r,500*(attempt+1)));
          }
        }
        if(!done) throw error||new Error("Не удалось загрузить часть "+part);
      }
      let completed;
      try {
        completed=await request("/admin/uploads/"+encodeURIComponent(session.uploadId)+"/complete",{method:"POST",body:JSON.stringify({})});
      } catch(error) {
        if(error.status===404||error.status===410) {
          sessions.delete(cacheKey);
          throw new Error("Сессия загрузки истекла. Выберите файл заново для новой загрузки.");
        }
        throw error;
      }
      sessions.delete(cacheKey);
      return completed;
    } catch(error) {
      // Keep the open R2 session and acknowledged parts so the same File can resume on retry.
      // The Worker expires abandoned sessions and aborts their multipart uploads automatically.
      throw error;
    }
  }
  async function request(path, options = {}) {
    const response = await fetch(API + path, {
      credentials: "include",
      ...options,
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Init-Data": telegramAuthDisabled ? "" : initData,
        ...( (()=>{ try { const token=localStorage.getItem("appnest-session-token"); return token ? {Authorization:"Bearer "+token} : {}; } catch { return {}; } })() ),
        ...(options.headers || {})
      }
    });

    const data = await response.json().catch(() => ({}));
    if (data.session_token) { try { localStorage.setItem("appnest-session-token", data.session_token); } catch {} }
    if (path === "/auth/logout" && response.ok) { try { localStorage.removeItem("appnest-session-token"); } catch {} }

    if (!response.ok) {
      const error = new Error(data.error || `Ошибка сервера (${response.status})`);
      error.status = response.status;
      error.data = data;
      throw error;
    }

    return data;
  }

  function ensureAuthGate() {
    if($("#appnestAuthGate"))return $("#appnestAuthGate");
    const style=document.createElement("style");
    style.textContent=`
      #appnestAuthGate{position:fixed;inset:0;z-index:10000;display:none;align-items:center;justify-content:center;padding:22px;background:rgba(5,6,12,.88);backdrop-filter:blur(18px)}
      #appnestAuthGate.open{display:flex}
      #appnestAuthGate .auth-card{width:min(100%,420px);padding:26px;border:1px solid rgba(255,255,255,.12);border-radius:24px;background:#11121b;color:#f5f5f7;box-shadow:0 24px 90px #0009}
      #appnestAuthGate .auth-brand{font-size:13px;letter-spacing:.22em;color:#a99cff;font-weight:800}
      #appnestAuthGate h2{font-size:27px;margin:12px 0 7px;letter-spacing:-.04em}
      #appnestAuthGate p{color:#a6a7b4;font-size:13px;line-height:1.55;margin:0 0 20px}
      #appnestAuthGate .auth-tabs{display:grid;grid-template-columns:1fr 1fr;gap:7px;padding:4px;border-radius:12px;background:#080910;margin-bottom:18px}
      #appnestAuthGate button,#appnestAuthGate input{font:inherit}
      #appnestAuthGate .auth-tabs button{border:0;border-radius:9px;padding:10px;background:transparent;color:#aaa}
      #appnestAuthGate .auth-tabs button.active{background:#27243a;color:#fff}
      #appnestAuthGate label{display:block;font-size:12px;color:#c4c4cf;margin:13px 0 6px}
      #appnestAuthGate input{width:100%;box-sizing:border-box;border:1px solid #30313e;border-radius:11px;padding:13px;background:#090a11;color:#fff;outline:none}
      #appnestAuthGate input:focus{border-color:#9b8cff}
      #appnestAuthGate .auth-submit{width:100%;margin-top:18px;border:0;border-radius:12px;padding:14px;background:#9a87ff;color:#100e1b;font-weight:800}
      #appnestAuthGate .auth-error{min-height:18px;margin-top:10px;color:#ff9b9b;font-size:12px}
      #appnestAuthGate .auth-foot{font-size:11px;color:#77798a;margin-top:14px}
      #logoutButton{margin-top:16px;width:100%;border:1px solid rgba(255,255,255,.12);border-radius:12px;padding:13px;background:transparent;color:#ddd}
    `;
    document.head.append(style);
    const gate=document.createElement("div");
    gate.id="appnestAuthGate";
    gate.innerHTML=`<div class="auth-card" role="dialog" aria-modal="true" aria-labelledby="authTitle">
      <div class="auth-brand">APPNEST / ACCOUNT</div>
      <h2 id="authTitle">Твоя библиотека приложений</h2>
      <p>Войди или создай аккаунт. Telegram для работы APPNEST больше не обязателен.</p>
      <div class="auth-tabs"><button type="button" data-auth-mode="login" class="active">Войти</button><button type="button" data-auth-mode="register">Регистрация</button></div>
      <form id="appnestAuthForm" autocomplete="on">
        <div id="authNameWrap" hidden><label for="authName">Имя</label><input id="authName" name="name" maxlength="80" autocomplete="name" placeholder="Как тебя называть"></div>
        <label for="authEmail">Электронная почта</label><input id="authEmail" name="email" type="email" maxlength="254" required autocomplete="email" placeholder="name@example.com">
        <label for="authPassword">Пароль</label><input id="authPassword" name="password" type="password" minlength="10" maxlength="128" required autocomplete="current-password" placeholder="Минимум 10 символов">
        <button class="auth-submit" type="submit" id="authSubmit">Войти в APPNEST</button><button type="button" id="authGuest" class="auth-guest" style="width:100%;margin-top:10px;border:1px solid #3a3a4a;border-radius:12px;padding:13px;background:#191a26;color:#eee;font-weight:700">Продолжить как гость</button><button type="button" id="authRecovery" class="auth-guest" style="width:100%;margin-top:8px;border:1px solid #3a3a4a;border-radius:12px;padding:12px;background:transparent;color:#c9c7d8">Вход администратора по резервному коду</button><button type="button" id="authTelegramAdmin" class="auth-guest" style="width:100%;margin-top:8px;border:1px solid rgba(169,156,255,.5);border-radius:12px;padding:12px;background:rgba(149,101,255,.12);color:#c9c7ff" >Войти администратором через Telegram</button>
        <div class="auth-error" id="authError" role="alert"></div>
      </form>
      <div class="auth-foot">Пароль хранится в виде криптографического хеша. Не используй пароль от других сервисов.</div>
    </div>`;
    document.body.append(gate);
    let mode="login";
    gate.querySelectorAll("[data-auth-mode]").forEach(button=>button.addEventListener("click",()=>{
      mode=button.dataset.authMode;
      gate.querySelectorAll("[data-auth-mode]").forEach(x=>x.classList.toggle("active",x===button));
      $("#authNameWrap",gate).hidden=mode!=="register";
      $("#authPassword",gate).autocomplete=mode==="register"?"new-password":"current-password";
      $("#authPassword",gate).minLength=mode==="register"?10:1;
      $("#authSubmit",gate).textContent=mode==="register"?"Создать аккаунт":"Войти в APPNEST";
      $("#authError",gate).textContent="";
    }));
    $("#appnestAuthForm",gate).addEventListener("submit",async event=>{
      event.preventDefault();
      const button=$("#authSubmit",gate),error=$("#authError",gate);
      button.disabled=true;error.textContent="";
      const data=Object.fromEntries(new FormData(event.currentTarget));
      try{
        await request(mode==="register"?"/auth/register":"/auth/login",{method:"POST",body:JSON.stringify(data)});
        gate.classList.remove("open");
        await loadProfileData();
        await loadAds();
        if(state.isAdmin&&new URLSearchParams(window.location.search).get("admin")==="1"){navigate("admin");window.history.replaceState({}, "", window.location.pathname);}
        toast(mode==="register"?"Аккаунт создан":"Вход выполнен");
      }catch(e){error.textContent=e.message||"Не удалось выполнить вход";}
      finally{button.disabled=false;}
    });
    $("#authGuest",gate).addEventListener("click",async()=>{
      const button=$("#authGuest",gate),error=$("#authError",gate);
      button.disabled=true;error.textContent="";
      try{
        await request("/auth/guest",{method:"POST",body:JSON.stringify({})});
        gate.classList.remove("open");
        await loadProfileData();
        await loadAds();
        toast("Гостевой доступ открыт");
      }catch(e){error.textContent=e.message||"Не удалось открыть гостевой доступ";}
      finally{button.disabled=false;}
    });
    const telegramAdminButton=$("#authTelegramAdmin",gate);
    if(telegramAdminButton){
      telegramAdminButton.hidden=!initData;
      telegramAdminButton.addEventListener("click",async()=>{
        const error=$("#authError",gate);
        telegramAdminButton.disabled=true;error.textContent="";
        try{
          await request("/auth/admin-telegram",{method:"POST",body:JSON.stringify({}),headers:{"X-Telegram-Init-Data":initData}});
          gate.classList.remove("open");
          await loadProfileData();
          if(!state.isAdmin)throw new Error("Сервер не подтвердил права администратора");
          navigate("admin");
          window.history.replaceState({},"",window.location.pathname);
          toast("Вход администратора выполнен");
        }catch(e){error.textContent=e.message||"Не удалось войти администратором";}
        finally{telegramAdminButton.disabled=false;}
      });
    }
    $("#authRecovery",gate).addEventListener("click",async()=>{const code=prompt("Введите одноразовый резервный код администратора");if(!code)return;const button=$("#authRecovery",gate),error=$("#authError",gate);button.disabled=true;error.textContent="";try{await request("/auth/admin-recovery",{method:"POST",body:JSON.stringify({code})});gate.classList.remove("open");await loadProfileData();if(state.isAdmin){navigate("admin");toast("Вход администратора выполнен");}else{throw new Error("У этой учётной записи нет прав администратора");}}catch(e){error.textContent=e.message||"Не удалось войти";}finally{button.disabled=false;}});
    gate.addEventListener("click",event=>{if(event.target===gate)event.preventDefault();});
    return gate;
  }
  function showAuthGate(){ensureAuthGate().classList.add("open");}
  function hideAuthGate(){const gate=$("#appnestAuthGate");if(gate)gate.classList.remove("open");}
  async function logoutAccount(){
    try{await request("/auth/logout",{method:"POST",body:JSON.stringify({})});}
    catch(e){toast(e.message||"Не удалось выйти");return;}
    try { localStorage.setItem("appnest-telegram-auth-disabled", "1"); } catch {}
    telegramAuthDisabled = true;
    state.user=null;state.isAdmin=false;state.favorites.clear();state.history=[];renderProfile();showAuthGate();
  }

  function escapeHTML(value = "") {
    return String(value).replace(/[&<>"']/g, char => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#039;"
    })[char]);
  }

  function toast(message) {
    const container = $("#toastContainer");
    if (!container) return;

    const item = document.createElement("div");
    item.className = "toast";
    item.textContent = translations?.[state.language]?.[message] || message;
    container.append(item);

    setTimeout(() => item.remove(), 3200);
  }

  function navigate(page) {
    const target = $(`#page-${page}`);
    if (!target) return;

    state.page = page;

    $$(".page").forEach(el => el.classList.toggle(
      "active",
      el.id === `page-${page}`
    ));

    $$(".nav-item").forEach(el => el.classList.toggle(
      "active",
      el.dataset.page === page
    ));

    const nav = $("#bottomNav");
    if (nav) nav.hidden = ["details", "admin", "history", "notifications"].includes(page);

    window.scrollTo({ top: 0, behavior: "smooth" });

    if (page === "favorites") renderFavorites();
    if (page === "profile") renderProfile();
    if (page === "history") renderHistory();
    if (page === "notifications") renderNotifications();
    if (page === "catalog") renderCatalog();
    if (page === "admin" && state.isAdmin) loadAdmin();
  }

  function appCard(app) {
    const id = escapeHTML(app.id ?? app.code ?? "");
    const title = escapeHTML(app.title || "Без названия");
    const description = escapeHTML(app.description || "");
    const icon = app.icon_url
      ? `<img src="${escapeHTML(new URL(app.icon_url, API).href)}" alt="" loading="lazy">`
      : `<span>${escapeHTML((app.title || "A").charAt(0).toUpperCase())}</span>`;

    const favorite = state.favorites.has(String(id));

    return `
      <article class="app-card" data-app-id="${id}">
        <button class="app-card-main" data-open-app="${id}">
          <div class="app-icon">${icon}</div>
          <div class="app-card-info">
            <h3>${title} ${app.is_promoted ? `<span class="app-promo-badge">Продвигается</span>` : ""}</h3>
            <p>${description}</p>
            <span class="app-meta">
              ${escapeHTML(app.category || "Приложение")}
              ${app.version ? " · v" + escapeHTML(app.version) : ""}
            </span>
          </div>
        </button>
        <button class="favorite-button ${favorite ? "active" : ""}"
          data-favorite="${id}" aria-label="В избранное">
          ${favorite ? "♥" : "♡"}
        </button>
      </article>`;
  }

  function renderList(element, apps) {
    if (!element) return;

    if (!apps.length) {
      element.innerHTML = '<div class="empty-message">Пока приложений нет.</div>';
      return;
    }

    element.innerHTML = apps.map(appCard).join("");
  }

  async function loadApps() {
    try {
      state.loading = true;

      const data = await request("/apps");
      state.apps = Array.isArray(data) ? data : (data.apps || []);

      renderHome();
      renderCatalog();
    } catch (error) {
      console.error("APPNEST apps:", error);
      ["popularApps", "recentApps", "catalogApps"].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerHTML =
          '<div class="empty-message">Не удалось загрузить каталог. Проверьте подключение и повторите попытку.</div>';
      });
    } finally {
      state.loading = false;
      $("#loadingScreen")?.classList.add("hidden");
    }
  }

  async function loadCategories() {
    try {
      const data = await request("/categories");
      state.categories = Array.isArray(data.categories) ? data.categories : [];
      renderCategoryControls();
    } catch (error) {
      console.warn("APPNEST categories:", error.message);
    }
  }

  function categoryIconMarkup(value) {
    // Category icon values in D1 may be Material icon ligature names (for
    // example "wrench" or "gamepad"). Never print those names as visible text:
    // render a small, self-contained SVG from this allow-list instead.
    const paths = {
      wrench: '<path d="M14.7 6.3a5 5 0 0 0-6.4 6.4L3 18l3 3 5.3-5.3a5 5 0 0 0 6.4-6.4L14 13l-3-3 3.7-3.7Z"/>',
      gamepad: '<path d="M6 9h12a4 4 0 0 1 3.8 5l-1 3.2a2 2 0 0 1-3.3 1l-2.2-2H8.7l-2.2 2a2 2 0 0 1-3.3-1L2.2 14A4 4 0 0 1 6 9Z"/><path d="M7 12v4m-2-2h4m7-1h.01M18 15h.01"/>',
      gamepad2: '<path d="M6 9h12a4 4 0 0 1 3.8 5l-1 3.2a2 2 0 0 1-3.3 1l-2.2-2H8.7l-2.2 2a2 2 0 0 1-3.3-1L2.2 14A4 4 0 0 1 6 9Z"/><path d="M7 12v4m-2-2h4m7-1h.01M18 15h.01"/>',
      "gamepad-2": '<path d="M6 9h12a4 4 0 0 1 3.8 5l-1 3.2a2 2 0 0 1-3.3 1l-2.2-2H8.7l-2.2 2a2 2 0 0 1-3.3-1L2.2 14A4 4 0 0 1 6 9Z"/><path d="M7 12v4m-2-2h4m7-1h.01M18 15h.01"/>',
      users: '<path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="10" cy="7" r="4"/><path d="M20 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
      zap: '<path d="m13 2-3 9h7l-6 11 1-9H5l8-11Z"/>',
      "graduation-cap": '<path d="m2 10 10-5 10 5-10 5-10-5Z"/><path d="M6 12v5c3 3 9 3 12 0v-5m4-2v6"/>',
      play: '<path d="m8 5 12 7-12 7V5Z"/>',
      grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
      productivity: '<path d="M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.1 2.1m8.6 8.6 2.1 2.1m0-12.8-2.1 2.1m-8.6 8.6-2.1 2.1"/><circle cx="12" cy="12" r="4"/>',
      tools: '<path d="M14.7 6.3a5 5 0 0 0-6.4 6.4L3 18l3 3 5.3-5.3a5 5 0 0 0 6.4-6.4L14 13l-3-3 3.7-3.7Z"/>',
      other: '<circle cx="12" cy="12" r="8"/><path d="M12 8v8m-4-4h8"/>'
    };
    const key = String(value || "other").trim().toLowerCase();
    const path = paths[key] || paths.other;
    return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + path + '</svg>';
  }

  function renderCategoryControls() {
    const categories = state.categories || [];
    const grid = $("#categoryGrid");
    if (grid && categories.length) {
      const tones = ["purple", "orange", "blue", "green"];
      grid.innerHTML = categories.map((category, index) =>
        '<button class="category-card" type="button" data-category="' + escapeHTML(category.slug) + '">' +
        '<span class="category-icon ' + tones[index % tones.length] + '">' + categoryIconMarkup(category.icon) + '</span>' +
        '<span class="category-title">' + escapeHTML(category.title) + '</span></button>'
      ).join("");
    }
    const filter = $("#categoryFilter");
    if (filter && categories.length) {
      const selected = state.category === "all" ? "" : state.category;
      filter.innerHTML = '<option value="">Все категории</option>' + categories.map(category =>
        '<option value="' + escapeHTML(category.slug) + '">' + escapeHTML(category.title) + '</option>'
      ).join("");
      filter.value = selected;
    }
  }
  async function loadAds() {
    const slot=$("#adSlot");if(!slot||!initData)return;
    try{
      const [data,sponsorData]=await Promise.all([request("/ads"),request("/sponsors").catch(()=>({sponsors:[]}))]);
      const ads=data.ads||[],sponsors=sponsorData.sponsors||[];
      if(!ads.length&&!sponsors.length){slot.hidden=true;slot.innerHTML="";return;}
      slot.hidden=false;
      slot.innerHTML=ads.map(ad=>`<a class="ad-card" href="${escapeHTML(ad.target_url)}" target="_blank" rel="noopener noreferrer" data-ad-click="${ad.id}"><span class="ad-label">Реклама</span>${ad.creative_url?'<img src="'+escapeHTML(ad.creative_url)+'" alt="" loading="lazy">':""}<strong>${escapeHTML(ad.title)}</strong><span>Подробнее ↗</span></a>`).join("")+sponsors.map(x=>`<button type="button" class="ad-card" data-sponsor-join="${x.id}"><span class="ad-label">Спонсор</span>${x.creative_url ? '<img src="'+escapeHTML(x.creative_url)+'" alt="" loading="lazy">' : ""}<strong>${escapeHTML(x.title)}</strong><span>${escapeHTML(x.description||x.sponsor_name)} · Подписаться ↗</span></button>`).join("");
      for(const ad of ads) request("/ads/"+ad.id+"/impression",{method:"POST",body:JSON.stringify({})}).catch(()=>{});
      for(const sponsor of sponsors) request("/sponsors/"+sponsor.id+"/view",{method:"POST",body:JSON.stringify({})}).catch(()=>{});
    }catch(error){console.warn("APPNEST ads:",error.message);slot.hidden=true;}
  }

  function renderHome() {
    const popular = [...state.apps]
      .sort((a, b) => (b.downloads || 0) - (a.downloads || 0))
      .slice(0, 5);

    const recent = [...state.apps]
      .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))
      .slice(0, 5);

    renderList($("#popularApps"), popular);
    renderList($("#recentApps"), recent);
  }

  function filterApps() {
    let result = [...state.apps];

    if (state.search) {
      const query = state.search.toLowerCase();
      result = result.filter(app =>
        `${app.title || ""} ${app.description || ""} ${app.category || ""}`
          .toLowerCase().includes(query)
      );
    }

    if (state.category !== "all") {
      result = result.filter(app => app.category === state.category);
    }

    if (state.sort === "popular") {
      result.sort((a, b) => (b.downloads || 0) - (a.downloads || 0));
    } else if (state.sort === "newest") {
      result.sort((a, b) =>
        new Date(b.created_at || 0) - new Date(a.created_at || 0)
      );
    } else if (state.sort === "name") {
      result.sort((a, b) =>
        (a.title || "").localeCompare(b.title || "")
      );
    }

    return result;
  }

  function renderCatalog() {
    state.filtered = filterApps();

    const count = $("#catalogResultsCount");
    if (count) count.textContent = `Найдено: ${state.filtered.length}`;

    const start = (state.pageNumber - 1) * PAGE_SIZE;
    const visible = state.filtered.slice(start, start + PAGE_SIZE);

    renderList($("#catalogApps"), visible);

    const empty = $("#catalogEmpty");
    if (empty) empty.hidden = state.filtered.length !== 0;

    const more = $("#loadMoreButton");
    if (more) more.hidden = start + PAGE_SIZE >= state.filtered.length;
  }

  function openDetails(id) {
    const app = state.apps.find(item =>
      String(item.id ?? item.code) === String(id)
    );

    if (!app) return toast("Приложение не найдено");

    state.selectedApp = app;

    const icon = app.icon_url
      ? `<img src="${escapeHTML(new URL(app.icon_url, API).href)}" alt="">`
      : `<span>${escapeHTML((app.title || "A")[0])}</span>`;

    $("#appDetailsContent").innerHTML = `
      <div class="details-hero">
        <div class="app-icon large">${icon}</div>
        <h1>${escapeHTML(app.title)}</h1>
        <p>${escapeHTML(app.category || "Приложение")}</p>
        <p>${escapeHTML(app.description || "")}</p>
        <div class="details-meta">
          <span>Версия: ${escapeHTML(app.version || "—")}</span>
          <span>Размер: ${escapeHTML(app.size || "—")}</span>
        </div>
        <button class="primary-button full-button" data-download="${escapeHTML(app.id ?? app.code)}">
          Скачать приложение
        </button>
        <button class="secondary-button full-button" data-favorite="${escapeHTML(app.id ?? app.code)}">
          ${state.favorites.has(String(app.id ?? app.code)) ? "Убрать из избранного" : "В избранное"}
        </button>
      </div>
      ${app.banner_url ? `<img class="details-banner" src="${escapeHTML(new URL(app.banner_url,API).href)}" alt="" loading="lazy">` : ""}
      ${app.screenshots?.length ? `
        <div class="screenshots">
          ${app.screenshots.map(src =>
            `<img src="${escapeHTML(new URL(src,API).href)}" loading="lazy" alt="Скриншот приложения">`
          ).join("")}
        </div>` : ""}
      ${app.release_notes ? `
        <div class="release-notes">
          <h3>Что нового</h3>
          <p>${escapeHTML(app.release_notes)}</p>
        </div>` : ""}
    `;

    navigate("details");
    request("/apps/"+encodeURIComponent(id)+"/versions").then(data=>{const host=$("#appDetailsContent");if(!host||!data.versions?.length)return;const section=document.createElement("section");section.className="release-notes";section.innerHTML="<h3>История версий</h3>"+data.versions.map(v=>`<p><strong>v${escapeHTML(v.version)}</strong> · ${escapeHTML(v.created_at||"")}<br>${escapeHTML(v.release_notes||"")}</p>`).join("");host.append(section);}).catch(()=>{});
  }

  async function downloadApp(id) {
    try {
      const data = await request(`/apps/${encodeURIComponent(id)}/download-ticket`, {
        method: "POST",
        body: JSON.stringify({})
      });
      if (!data.url) throw new Error("Ссылка на скачивание не получена");
      const anchor = document.createElement("a");
      anchor.href = new URL(data.url, API).href;
      anchor.download = "";
      anchor.rel = "noopener";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => loadProfileData(), 2500);
    } catch (error) {
      const data = error.data || {};
      if (data.subscription_required) {
        const channels = (data.channels || []).map(channel => `<p>${escapeHTML(channel.title)} — ${channel.subscribed ? "✓ подписка есть" : "подпишитесь"}</p>
          <a class="secondary-button full-button" href="${escapeHTML(channel.invite_url)}" target="_blank" rel="noopener noreferrer">Открыть канал</a>`).join("");
        openModal(`<h2>Подписка на каналы</h2><p>${escapeHTML(error.message || "Для скачивания выполните условия подписки.")}</p>${channels}<button class="primary-button full-button" data-retry-download="${escapeHTML(id)}">Проверить снова</button>`);
        return;
      }
      toast(error.message || "Не удалось скачать приложение");
    }
  }

  async function toggleFavorite(id) {
    const key = String(id);
    const wasFavorite = state.favorites.has(key);

    try {
      await request(`/favorites/${encodeURIComponent(key)}`, {
        method: wasFavorite ? "DELETE" : "POST",
        body: JSON.stringify({})
      });

      if (wasFavorite) state.favorites.delete(key);
      else state.favorites.add(key);

      renderCatalog();
      renderHome();
      renderFavorites();
      renderProfile();
      loadDeveloperWorkspace();
    } catch (error) {
      toast(error.message || "Не удалось изменить избранное");
    }
  }

  function renderFavorites() {
    const apps = state.apps.filter(app =>
      state.favorites.has(String(app.id ?? app.code))
    );

    renderList($("#favoriteApps"), apps);

    const empty = $("#favoritesEmpty");
    if (empty) empty.hidden = apps.length > 0;
  }

  function renderProfile() {
    const user = state.user || (!telegramAuthDisabled ? tg?.initDataUnsafe?.user : null) || {};
    const name = [user.first_name, user.last_name].filter(Boolean).join(" ") || "Пользователь";

    $("#profileName") && ($("#profileName").textContent = name);
    $("#profileUsername") && ($("#profileUsername").textContent =
      user.username ? "@" + user.username : (user.email || (String(user.id||"").startsWith("guest_") ? "Гостевой аккаунт" : "APPNEST account")));

    const letter = name.charAt(0).toUpperCase();
    $("#headerAvatarLetter") && ($("#headerAvatarLetter").textContent = letter);
    $("#profileAvatarLetter") && ($("#profileAvatarLetter").textContent = letter);

    const avatar = user.photo_url;
    ["headerAvatarImage", "profileAvatarImage"].forEach(id => {
      const img = document.getElementById(id);
      if (img && avatar) {
        img.src = avatar;
        img.hidden = false;
      }
    });

    $("#favoriteCount") && ($("#favoriteCount").textContent = state.favorites.size);
    $("#downloadCount") && ($("#downloadCount").textContent = state.history.length);
    $("#adminEntry") && ($("#adminEntry").hidden = !state.isAdmin);
    const about=$("#page-profile .about-block");
    if(about && new URLSearchParams(window.location.search).get("admin")==="1" && !$("#adminRecoveryAccessButton")){
      const access=document.createElement("button");
      access.id="adminRecoveryAccessButton";
      access.type="button";
      access.textContent="Войти в админ-панель по резервному коду";
      access.style.cssText="display:block;width:100%;margin-top:14px;border:1px solid rgba(169,156,255,.45);border-radius:12px;padding:13px;background:rgba(149,101,255,.12);color:#c8bcff;font-weight:700";
      about.append(access);
    }
    if(about && !$("#logoutButton")){const out=document.createElement("button");out.id="logoutButton";out.type="button";out.textContent="Выйти из аккаунта";about.append(out);}
    if(about && initData && !state.isAdmin && !$("#profileTelegramAdminButton")){
      const adminButton=document.createElement("button");
      adminButton.id="profileTelegramAdminButton";
      adminButton.type="button";
      adminButton.textContent="Войти администратором через Telegram";
      adminButton.style.cssText="display:block;width:100%;margin-top:12px;border:1px solid rgba(169,156,255,.5);border-radius:12px;padding:13px;background:rgba(149,101,255,.12);color:#c8bcff;font-weight:700";
      adminButton.addEventListener("click",async()=>{
        adminButton.disabled=true;
        const oldText=adminButton.textContent;
        adminButton.textContent="Проверяем администратора…";
        try{
          await request("/auth/admin-telegram",{method:"POST",body:JSON.stringify({}),headers:{"X-Telegram-Init-Data":initData}});
          await loadProfileData();
          if(!state.isAdmin) throw new Error("Сервер не подтвердил права администратора");
          navigate("admin");
          toast("Вход администратора выполнен");
        }catch(error){
          adminButton.disabled=false;
          adminButton.textContent=oldText;
          toast(error.message||"Не удалось войти администратором");
        }
      });
      about.append(adminButton);
    }
    if(state.isAdmin) $("#profileTelegramAdminButton")?.remove();
  }

  async function loadProfileData() {
    try {
      const data = await request("/me");
      state.language = data.language || state.language || "ru";
      if($("#languageSelect")) $("#languageSelect").value=state.language;
      state.user = data.user || null;
      state.isAdmin = data.is_admin === true;
      // Confirm admin access against the protected API as a fallback.
      // The server remains the authority; this never grants client-side permissions.
      if (!state.isAdmin) {
        try {
          await request("/admin/overview");
          state.isAdmin = true;
        } catch (_) {
          state.isAdmin = false;
        }
      }
      state.favorites = new Set((data.favorites || []).map(String));
      state.history = data.history || [];
      state.notifications = data.notifications || [];
      renderProfile();
      loadDeveloperWorkspace();
    } catch (error) {
      if(error.status===401){showAuthGate();return;}
      console.error("APPNEST profile:", error);
    }
  }

  async function loadDeveloperWorkspace() {
    const host=$("#developerWorkspace");
    if(!host)return;
    try {
      const [apps,promotions,plans]=await Promise.all([request("/developer/apps"),request("/developer/promotions"),request("/developer/plans")]);
      host.hidden=false;
      const select=$("#developerAppSelect");
      if(select){
        const eligible=(apps.apps||[]).filter(a=>a.status==="published");
        select.innerHTML='<option value="">Выбери приложение</option>'+eligible.map(a=>'<option value="'+a.id+'">'+escapeHTML(a.title)+'</option>').join("");
        if(!eligible.length)select.innerHTML='<option value="">Пока нет опубликованных приложений</option>';
      }
      const history=$("#developerPromotionHistory");
      if(history)history.innerHTML=(promotions.promotions||[]).map(p=>'<article class="admin-data-row"><strong>'+escapeHTML(p.title)+' · '+(p.placement==="featured"?"Главная подборка":"Топ категории")+'</strong><small>'+p.duration_days+' дней · $'+Number(p.price_usd||0).toFixed(2)+' · '+escapeHTML(p.status)+' · '+escapeHTML(p.payment_status)+'</small></article>').join("")||'<p class="admin-empty">Заявок на продвижение пока нет.</p>';
      const planStatus=$("#developerPlanStatus");
      if(planStatus)planStatus.textContent=plans.active?"Developer Pro активен":((plans.plans||[]).length?"Последняя заявка: "+plans.plans[0].status+" / "+plans.plans[0].payment_status:"Тариф пока не подключён");
    } catch(error) {
      host.hidden=false;
      const status=$("#developerPlanStatus");
      if(status)status.textContent=error.message||"Не удалось загрузить инструменты разработчика";
    }
  }

  function renderHistory() {
    const element = $("#downloadHistory");
    if (!element) return;

    if (!state.history.length) {
      element.innerHTML = "";
      $("#historyEmpty") && ($("#historyEmpty").hidden = false);
      return;
    }

    $("#historyEmpty") && ($("#historyEmpty").hidden = true);

    element.innerHTML = state.history.map(item => `
      <article class="app-card">
        <div class="app-card-info">
          <h3>${escapeHTML(item.title || "Приложение")}</h3>
          <p>${(item.created_at||item.date) ? new Date(item.created_at||item.date).toLocaleString() : ""}</p>
        </div>
      </article>
    `).join("");
  }

  function renderNotifications() {
    const element = $("#notificationList");
    if (!element) return;

    const items = state.notifications;
    $("#notificationsEmpty") && ($("#notificationsEmpty").hidden = items.length > 0);

    element.innerHTML = items.map(item => `
      <article class="notification-item">
        <h3>${escapeHTML(item.title || "Обновление")}</h3>
        <p>${escapeHTML(item.message || "")}</p>
        <small>${item.created_at ? new Date(item.created_at).toLocaleString() : ""}</small>
      </article>
    `).join("");
  }

  function openModal(content) {
    $("#modalContent").innerHTML = content;
    $("#modalOverlay").hidden = false;
  }

  function closeModal() {
    $("#modalOverlay").hidden = true;
    $("#modalContent").innerHTML = "";
  }

  async function loadAdmin() {
    if (!state.isAdmin) return navigate("home");
    const sectionRequests = [
      ["overview", "/admin/overview"],
      ["categories", "/admin/categories"],
      ["users", "/admin/users"],
      ["notifications", "/admin/notifications"],
      ["feedback", "/admin/feedback"],
      ["audit", "/admin/audit"],
      ["subscription", "/admin/subscriptions-enabled"],
      ["sponsors", "/admin/sponsors"],
      ["promotions", "/admin/promotions"],
      ["developerPlans", "/admin/developer-plans"]
    ];
    const settled = await Promise.allSettled(sectionRequests.map(([, path]) => request(path)));
    const result = Object.fromEntries(sectionRequests.map(([name], index) => [
      name,
      settled[index].status === "fulfilled" ? settled[index].value : null
    ]));
    const failures = Object.fromEntries(sectionRequests.flatMap(([name], index) =>
      settled[index].status === "rejected" ? [[name, settled[index].reason]] : []
    ));
    const notice = name => failures[name]
      ? '<div class="admin-load-error" role="status"><strong>Раздел временно недоступен</strong><span>' +
        escapeHTML(failures[name].status ? "HTTP " + failures[name].status : failures[name].message || "Ошибка сети") +
        '</span><button type="button" data-admin-retry>Повторить</button></div>'
      : "";
    const data = result.overview || {};
    const categories = result.categories || { categories: state.categories || [] };
    const users = result.users || { users: [] };
    const notifications = result.notifications || { notifications: [] };
    const feedback = result.feedback || { feedback: [] };
    const audit = result.audit || { events: [] };
    const sponsors = result.sponsors || { campaigns: [], forwarder: {} };
    const promotions = result.promotions || { promotions: [] };
    const developerPlans = result.developerPlans || { plans: [] };
    const subscriptionSetting = result.subscription || {};
    if (result.categories) {
      state.categories = Array.isArray(categories.categories) ? categories.categories : [];
      renderCategoryControls();
    }
    const setText = (selector, value) => { const el = $(selector); if (el) el.textContent = value; };
    setText("#adminAppsCount", result.overview ? (data.apps_count ?? "0") : "—");
    setText("#adminUsersCount", result.overview ? (data.users_count ?? "0") : "—");
    setText("#adminDownloadsCount", result.overview ? (data.downloads_count ?? "0") : "—");

    const appsList = $("#adminAppsList");
    if (appsList) appsList.innerHTML = notice("overview") || (data.apps || []).map(app => `
      <article class="app-card admin-app-row">
        <div class="app-card-info"><h3>${escapeHTML(app.title)}</h3><p>${escapeHTML(app.category)} · v${escapeHTML(app.version)} · ${escapeHTML(app.status)}</p><small>${Number(app.downloads)||0} скачиваний</small></div>
        <div class="admin-actions">
          <button data-app-status="${app.id}" data-status="${app.status==="published"?"archived":"published"}">${app.status==="published"?"Снять с публикации":"Опубликовать"}</button>
          <button data-app-edit="${app.id}" data-title="${escapeHTML(app.title)}" data-description="${escapeHTML(app.description||"")}" data-developer="${escapeHTML(app.developer||"")}" data-category="${escapeHTML(app.category||"other")}">Изменить</button>
          <button data-app-versions="${app.id}">Версии</button><button data-app-update="${app.id}">Обновить APK</button>
        </div>
      </article>`).join("") || '<div class="admin-empty">Приложений пока нет. Добавьте первое приложение.</div>';

    const feedbackList = $("#adminFeedbackList");
    if (feedbackList) feedbackList.innerHTML = notice("feedback") || (feedback.feedback || []).map(item => `
      <article class="admin-feedback"><p>${escapeHTML(item.message)}</p><small>${escapeHTML(item.created_at||"")} · ${escapeHTML(item.user_id||"")}</small><button data-feedback-resolve="${item.id}">Закрыть обращение</button></article>`).join("") || '<div class="admin-empty">Новых обращений нет.</div>';

    const daily = data.downloads_by_day || [];
    const maxDaily = Math.max(1, ...daily.map(item => Number(item.count) || 0));
    const dailyBars = daily.length ? daily.map(item => {
      const count = Math.max(0, Number(item.count) || 0);
      const width = Math.max(2, Math.round(count / maxDaily * 100));
      const date = new Date(item.day + "T00:00:00");
      const label = Number.isNaN(date.getTime()) ? item.day : date.toLocaleDateString();
      return '<div class="admin-chart-row"><span>' + escapeHTML(label) + '</span><div class="admin-chart-track"><i style="width:' + width + '%"></i></div><strong>' + count + '</strong></div>';
    }).join("") : '<p class="admin-empty">Данных о скачиваниях пока нет.</p>';
    const campaignRows = (data.ads || []).map(ad => '<article class="admin-data-row"><div><strong>' + escapeHTML(ad.title) + '</strong><small>' + (Number(ad.impressions)||0) + ' показов · ' + (Number(ad.clicks)||0) + ' кликов</small></div><div class="admin-actions"><button data-ad-toggle="' + ad.id + '" data-active="' + (ad.active?0:1) + '">' + (ad.active?"Выключить":"Включить") + '</button><button data-ad-edit="' + ad.id + '" data-title="' + escapeHTML(ad.title) + '" data-kind="' + escapeHTML(ad.kind) + '" data-target="' + escapeHTML(ad.target_url) + '" data-creative="' + escapeHTML(ad.creative_url||"") + '" data-starts="' + escapeHTML(ad.starts_at) + '" data-ends="' + escapeHTML(ad.ends_at) + '" data-priority="' + (Number(ad.priority)||0) + '">Изменить</button><button data-ad-delete="' + ad.id + '">Удалить</button></div></article>').join("") || '<p class="admin-empty">Рекламных кампаний пока нет.</p>';
    const sponsorRows = (sponsors.campaigns||[]).map(x=>{
      const active=Number(x.active_subscribers)||0,clicks=Number(x.clicks)||0,views=Number(x.views)||0;
      const amount=x.pricing_model==="cpa"?active*(Number(x.price_per_subscriber)||0):Number(x.fixed_price)||0;
      return `<article class="admin-data-row"><div><strong>${escapeHTML(x.sponsor_name)} — ${escapeHTML(x.title)}</strong><small>${escapeHTML(x.channel_title)} · ${x.active?"активна":"выключена"}</small><small>${views} уникальных просмотров · ${clicks} уникальных переходов · ${active} активных подписчиков · всего привлечено ${Number(x.total_attributed)||0}</small><small>К оплате: ${amount.toFixed(2)} · ${x.payment_status==="paid"?"ОПЛАЧЕНО":"НЕ ОПЛАЧЕНО"}</small></div><div class="admin-actions"><button data-sponsor-paid="${x.id}" data-paid="${x.payment_status==="paid"?"unpaid":"paid"}">${x.payment_status==="paid"?"Снять отметку оплаты":"Отметить оплаченным"}</button><button data-sponsor-toggle="${x.id}" data-active="${x.active?0:1}">${x.active?"Приостановить":"Активировать"}</button><button data-sponsor-delete="${x.id}">Удалить</button></div></article>`;
    }).join("") || '<p class="admin-empty">Пока нет спонсоров. Создай первую кампанию.</p>';
    const promotionRows=(promotions.promotions||[]).map(x=>{
      const label=x.placement==="featured"?"Главная подборка":"Топ категории";
      return `<article class="admin-data-row"><div><strong>${escapeHTML(x.app_title)} — ${label}</strong><small>${escapeHTML(x.first_name||x.owner_id)} · ${x.duration_days} дней · $${Number(x.price_usd||0).toFixed(2)}</small><small>${escapeHTML(x.status)} · ${escapeHTML(x.payment_status)}</small></div><div class="admin-actions">${x.status==="pending"?`<button data-promotion-action="${x.id}" data-status="approved">Одобрить</button><button data-promotion-action="${x.id}" data-status="rejected">Отклонить</button>`:""}${x.payment_status==="unpaid"?`<button data-promotion-payment="${x.id}" data-payment="paid">Оплата получена</button>`:""}</div></article>`;
    }).join("") || '<p class="admin-empty">Заявок на продвижение пока нет.</p>';
    const planRows=(developerPlans.plans||[]).map(x=>`<article class="admin-data-row"><div><strong>${escapeHTML(x.first_name||x.user_id)} — ${x.plan_key==="pro_year"?"Developer Pro / год":"Developer Pro / месяц"}</strong><small>$${Number(x.price_usd||0).toFixed(2)} · ${escapeHTML(x.status)} · ${escapeHTML(x.payment_status)}</small></div><div class="admin-actions">${x.status==="pending"?`<button data-plan-action="${x.id}" data-status="rejected">Отклонить</button>`:""}${x.payment_status==="unpaid"&&x.status==="pending"?`<button data-plan-payment="${x.id}" data-payment="paid">Подтвердить оплату</button>`:""}</div></article>`).join("") || '<p class="admin-empty">Заявок Developer Pro пока нет.</p>';
    const auditRows = (audit.events || []).map(event => '<article class="admin-audit-row"><strong>' + escapeHTML(event.action) + '</strong><span>' + escapeHTML(event.target||"—") + '</span><small>' + escapeHTML(event.created_at||"") + ' · ID ' + escapeHTML(event.actor_id||"") + '</small></article>').join("") || '<p class="admin-empty">Журнал пока пуст.</p>';
    const analytics = $("#adminAnalytics");
    if (analytics) analytics.innerHTML = notice("overview") + (result.overview ? (
      '<div class="admin-metric-grid"><p>Пользователи: <strong>' + (Number(data.users_count)||0) + '</strong></p><p>Опубликовано: <strong>' + (Number(data.apps_count)||0) + '</strong></p><p>Скачивания: <strong>' + (Number(data.downloads_count)||0) + '</strong></p></div><h3>Скачивания по дням</h3><div class="admin-chart">' + dailyBars + '</div><h3>Рекламные кампании</h3>' + campaignRows
    ) : "") + '<h3>Последние действия администратора</h3>' + (failures.audit ? notice("audit") : auditRows);

    let extra = $("#adminExtras");
    if (!extra) {
      extra = document.createElement("section");
      extra.id = "adminExtras";
      extra.className = "admin-extras";
      $("#page-admin").append(extra);
    }
    extra.innerHTML = `
      <div class="admin-section-heading"><span class="eyebrow">WORKSPACE</span><h2>Управление платформой</h2><p>Каждый раздел работает независимо — сбой одного не блокирует остальные.</p></div>
      <div class="admin-tabs admin-extra-tabs">
        <button data-extra-tab="categories">Категории</button><button data-extra-tab="channels">Каналы</button><button data-extra-tab="ads">Реклама</button><button data-extra-tab="sponsors">Спонсоры</button><button data-extra-tab="monetization">Монетизация</button><button data-extra-tab="users">Пользователи</button><button data-extra-tab="notifications">Уведомления</button><button data-extra-tab="audit">Журнал</button><button data-extra-tab="telegram">Telegram</button>
      </div>
      <section data-extra-panel="categories"><h3>Категории</h3>${notice("categories")}<form id="categoryForm"><input name="slug" placeholder="slug" required><input name="title" placeholder="Название" required><input name="icon" placeholder="Иконка"><button>Добавить</button></form><div>${(categories.categories||[]).map(c=>`<article class="admin-data-row"><strong>${escapeHTML(c.title)} <small>(${escapeHTML(c.slug)})</small></strong><div class="admin-actions"><button data-category-edit="${c.id}" data-title="${escapeHTML(c.title)}" data-icon="${escapeHTML(c.icon||"")}">Изменить</button><button data-category-delete="${c.id}">Удалить</button></div></article>`).join("") || (failures.categories ? "" : '<p class="admin-empty">Категорий пока нет.</p>')}</div></section>
      <section data-extra-panel="channels" hidden><h3>Обязательные каналы</h3>${notice("overview")}<form id="channelForm"><input name="chat_id" placeholder="@channel или -100…" required><input name="title" placeholder="Название" required><input name="invite_url" placeholder="https://t.me/..." required><button>Добавить канал</button></form><label>Условие подписки<select id="subscriptionMode"><option value="all">На все каналы</option><option value="any">На любой канал</option></select></label><label class="setting-row"><input id="subscriptionsEnabled" type="checkbox"> Требовать подписку при скачивании</label><div>${(data.channels||[]).map(c=>`<article class="admin-data-row"><strong>${escapeHTML(c.title)} <small>· ${c.enabled?"включён":"выключен"}</small></strong><div class="admin-actions"><button data-channel-toggle="${c.id}" data-enabled="${c.enabled?0:1}">${c.enabled?"Отключить":"Включить"}</button><button data-channel-delete="${c.id}">Удалить</button></div></article>`).join("") || (failures.overview ? "" : '<p class="admin-empty">Каналы не добавлены.</p>')}</div></section>
      <section data-extra-panel="ads" hidden><h3>Рекламная кампания</h3><form id="adForm"><input name="title" placeholder="Название кампании" required><select name="kind"><option value="banner">Баннер</option><option value="channel">Telegram-канал</option><option value="task">Задание</option></select><input name="creative_url" placeholder="URL изображения (необязательно)"><input name="target_url" placeholder="HTTPS ссылка" required><label>Начало<input name="starts_at" type="datetime-local" required></label><label>Окончание<input name="ends_at" type="datetime-local" required></label><button>Создать кампанию</button></form><p>Частота: не более 3 показов одного объявления пользователю в день.</p>${notice("overview")}</section>
      <section data-extra-panel="sponsors" hidden>
        <h3>Спонсорские кампании</h3>
        <p>Оплата за подтверждённого нового подписчика или фиксированное размещение. Бот должен быть администратором канала с правом приглашать пользователей.</p>
        <form id="sponsorForm">
          <label>Компания / спонсор<input name="sponsor_name" maxlength="120" required></label>
          <label>Заголовок предложения<input name="title" maxlength="120" required></label>
          <label>Описание<textarea name="description" maxlength="1000"></textarea></label>
          <label>Telegram-канал (@username или -100…)<input name="channel_id" required></label>
          <label>Ссылка на канал<input name="target_url" type="url" required placeholder="https://t.me/channel"></label>
          <label>Логотип URL<input name="creative_url" type="url"></label>
          <label>Модель оплаты<select name="pricing_model"><option value="cpa">За активного подписчика</option><option value="fixed">Фиксированная цена</option></select></label>
          <label>Цена за подписчика (USD)<input name="price_per_subscriber" type="number" min="0" step="0.01" value="0"></label>
          <label>Фиксированная цена (USD)<input name="fixed_price" type="number" min="0" step="0.01" value="0"></label>
          <label>Цель подписчиков (0 = без лимита)<input name="subscriber_goal" type="number" min="0" value="0"></label>
          <label>Начало<input name="starts_at" type="datetime-local" required></label>
          <label>Окончание<input name="ends_at" type="datetime-local" required></label>
          <label class="setting-row"><input name="active" type="checkbox"> Запустить сразу</label>
          <button class="primary-button full-button">Создать кампанию</button>
        </form>
        <hr><h3>Учёт подписок Telegram</h3>
        <p>Бот продолжает работать через polling. Одинаковый секрет <code>SPONSOR_WEBHOOK_SECRET</code> нужно задать в Cloudflare Worker и в окружении Python-бота. Бот должен быть администратором рекламируемого канала.</p>
        <p>Секрет Worker: <strong>${sponsors.forwarder?.secret_configured?"настроен":"не настроен"}</strong>. После добавления секрета перезапусти Python-бота.</p>
        <h3>Кампании</h3>${sponsorRows}
      </section>
      <section data-extra-panel="monetization" hidden><h3>Платное продвижение приложений</h3><p>Заявки на платные места в каталоге.</p>${notice("promotions")}${promotionRows}<hr><h3>Developer Pro</h3><p>Расширенная аналитика скачиваний.</p>${notice("developerPlans")}${planRows}</section>
      <section data-extra-panel="users" hidden><h3>Пользователи</h3>${notice("users")}${(users.users||[]).map(u=>`<article class="admin-data-row"><div><strong>${escapeHTML(u.first_name)} @${escapeHTML(u.username||"")}</strong><small>${escapeHTML(u.telegram_id)} · ${u.is_blocked?"заблокирован":"активен"}</small></div><button data-user-block="${escapeHTML(u.telegram_id)}" data-blocked="${u.is_blocked?0:1}">${u.is_blocked?"Разблокировать":"Заблокировать"}</button></article>`).join("") || (failures.users ? "" : '<p class="admin-empty">Пользователей пока нет.</p>')}</section>
      <section data-extra-panel="notifications" hidden><h3>Уведомления</h3>${notice("notifications")}<form id="notificationForm"><input name="title" placeholder="Заголовок" required><textarea name="message" placeholder="Сообщение" required></textarea><button>Опубликовать</button></form><h3>Опубликованные уведомления</h3>${(notifications.notifications||[]).map(n=>`<article class="admin-data-row"><strong>${escapeHTML(n.title)} <small>· ${n.active?"активно":"скрыто"}</small></strong><button data-notification-toggle="${n.id}" data-active="${n.active?0:1}">${n.active?"Скрыть":"Показать"}</button></article>`).join("") || (failures.notifications ? "" : '<p class="admin-empty">Уведомлений пока нет.</p>')}</section>
      <section data-extra-panel="audit" hidden><h3>Журнал действий</h3>${notice("audit")}${auditRows}</section>
      <section data-extra-panel="telegram" hidden><h3>Подключение Telegram</h3><p>Установить кнопку запуска APPNEST в меню бота.</p><button class="primary-button" id="telegramMenuButton" type="button">Установить кнопку «Открыть APPNEST»</button><hr><h3>Проверка канала</h3><p>Добавь бота администратором канала. Обязательная подписка останется выключенной до твоего решения.</p><form id="channelVerifyForm"><input name="chat_id" placeholder="@username или ссылка на канал" required><button class="secondary-button">Проверить и подключить канал</button></form><div id="channelVerifyResult"></div><hr><h3>Диагностика APPNEST</h3><button type="button" class="secondary-button" id="runDiagnostics">Проверить API, D1, R2 и Telegram</button><div id="diagnosticsResult"></div><hr><h3>Резервный доступ администратора</h3><p>Одноразовые коды для входа, если Telegram и обычный вход недоступны.</p><button type="button" class="secondary-button" id="generateRecoveryCodes">Создать 8 резервных кодов</button><button type="button" class="secondary-button" id="revokeRecoveryCodes">Отозвать все коды</button></section>`;
    const modeSelect = $("#subscriptionMode");
    if (modeSelect) modeSelect.value = data.subscription_mode || "all";
    const subscriptionsToggle = $("#subscriptionsEnabled");
    if (subscriptionsToggle) subscriptionsToggle.checked = subscriptionSetting.enabled === true;
    $("#adminAppsList")?.querySelectorAll(".admin-actions button").forEach(button => button.classList.add("secondary-button"));
    if (Object.keys(failures).length) {
      const count = Object.keys(failures).length;
      toast("Админка открыта. Не загрузилось разделов: " + count);
    }
  }

  function adminAddAppForm() {
    if (!state.isAdmin) return;

    openModal(`
      <h2>Добавить приложение</h2>
      <form id="addAppForm">
        <label>Название<input name="title" required maxlength="100"></label>
        <label>Описание<textarea name="description" required maxlength="5000"></textarea></label>
        <label>Разработчик<input name="developer" maxlength="120"></label>
        <label>Категория<select name="category">${(state.categories?.length?state.categories:[{slug:"productivity",title:"Продуктивность"},{slug:"games",title:"Игры"},{slug:"tools",title:"Инструменты"},{slug:"other",title:"Другое"}]).map(c=>`<option value="${escapeHTML(c.slug)}">${escapeHTML(c.title)}</option>`).join("")}</select></label>
        <label>Версия<input name="version" placeholder="1.0.0" required></label>
        <label>Version code<input name="version_code" type="number" min="1" required></label>
        <label>Минимальный Android<input name="min_android" placeholder="8.0"></label>
        <label>Описание обновления<textarea name="release_notes" maxlength="2000"></textarea></label>
        <label>APK-файл<input name="apk" type="file" accept=".apk,application/vnd.android.package-archive" required></label>
        <label>Иконка<input name="icon" type="file" accept="image/png,image/jpeg,image/webp"></label>
        <label>Баннер<input name="banner" type="file" accept="image/png,image/jpeg,image/webp"></label>
        <label>Скриншоты<input name="screenshots" type="file" accept="image/png,image/jpeg,image/webp" multiple></label>
        <progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden>Подготовка загрузки</p>
        <button class="primary-button full-button" type="submit">Загрузить и опубликовать</button>
      </form>
    `);
  }

  async function submitApp(form) {
    const data=new FormData(form),apk=data.get("apk"),icon=data.get("icon"),banner=data.get("banner"),screens=[...(data.getAll("screenshots")||[])].filter(x=>x instanceof File&&x.size);
    const button=form.querySelector('button[type="submit"]');if(button)button.disabled=true;
    const status=$("#uploadStatus");if(status)status.hidden=false;
    try{
      if(!form.dataset.appId){
        if(!(apk instanceof File)||!apk.size)throw new Error("Выберите APK-файл");
        const result=await uploadFileMultipart(apk,"apk",{version:data.get("version"),version_code:Number(data.get("version_code")),min_android:data.get("min_android"),release_notes:data.get("release_notes"),metadata:{title:data.get("title"),description:data.get("description"),developer:data.get("developer"),category:data.get("category")}},setUploadProgress);
        form.dataset.appId=String(result.app_id);
      }
      const appId=Number(form.dataset.appId);
      const media=[[icon,"icon"],[banner,"banner"],...screens.map(file=>[file,"screenshot"])];
      let next=Number(form.dataset.mediaIndex)||0;
      for(;next<media.length;next++){
        const [file,kind]=media[next];
        if(file instanceof File&&file.size)await uploadFileMultipart(file,kind,{app_id:appId},setUploadProgress);
        form.dataset.mediaIndex=String(next+1);
      }
      if(!form.dataset.published){
        await request("/admin/apps/"+appId,{method:"PATCH",body:JSON.stringify({status:"published"})});
        form.dataset.published="1";
      }
      closeModal();toast("Приложение загружено и опубликовано");
      await loadApps();await loadAdmin();
    }catch(error){
      if(status)status.textContent="Ошибка: "+error.message+" · Повторите загрузку — завершённые этапы будут пропущены";
      if(button){button.disabled=false;button.textContent="Повторить загрузку";}
      toast(error.message||"Ошибка загрузки");
    }
  }

  async function sendFeedback() {
    openModal(`
      <h2>Обратная связь</h2>
      <form id="feedbackForm">
        <label>Сообщение
          <textarea name="message" required maxlength="2000"
            placeholder="Опишите проблему или предложение..."></textarea>
        </label>
        <button class="primary-button full-button" type="submit">Отправить</button>
      </form>
    `);
  }

  async function submitFeedback(form) {
    const message = new FormData(form).get("message")?.toString().trim();
    if (!message) return;

    try {
      await request("/feedback", {
        method: "POST",
        body: JSON.stringify({ message })
      });
      closeModal();
      toast("Сообщение отправлено");
    } catch (error) {
      toast(error.message || "Не удалось отправить сообщение");
    }
  }

  const translations = {
    tj: {
      "Главная":"Асосӣ","Каталог":"Феҳрист","Избранное":"Маҳбубҳо","Профиль":"Профил",
      "Открой что-то":"Чизи навро","новое.":"кашф кун.","Лучшие приложения в одном месте.":"Барномаҳои беҳтарин дар як ҷо.",
      "Найти приложение...":"Барномаро ҷустуҷӯ кунед...","Найти":"Ҷустуҷӯ","Категории":"Категорияҳо",
      "Все":"Ҳама","Популярное":"Машҳур","Недавно добавлены":"Ба наздикӣ илова шуд",
      "Продуктивность":"Самаранокӣ","Игры":"Бозиҳо","Инструменты":"Асбобҳо","Другое":"Дигар",
      "Исследуй приложения и находи полезные инструменты.":"Барномаҳоро омӯзед ва воситаҳои муфидро пайдо кунед.",
      "Название или описание...":"Ном ё тавсиф...","Все категории":"Ҳамаи категорияҳо",
      "Сначала новые":"Аввал навҳо","Популярные":"Машҳур","По названию":"Аз рӯи ном",
      "Ничего не найдено":"Ҳеҷ чиз ёфт нашуд","Пока здесь пусто":"Ҳоло холӣ аст",
      "Открыть каталог":"Кушодани феҳрист","Язык приложения":"Забони барнома",
      "Выбери удобный язык":"Забони мувофиқро интихоб кунед","История скачиваний":"Таърихи боргириҳо",
      "Обратная связь":"Алоқа","Связаться с нами":"Бо мо тамос гиред",
      "Открыть панель управления":"Кушодани панели идоракунӣ","Уведомления":"Огоҳиномаҳо",
      "Загрузки":"Боргириҳо","Назад":"Бозгашт","Пока нет уведомлений":"Ҳоло огоҳинома нест",
      "Администрирование":"Идоракунӣ","Добавить приложение":"Иловаи барнома","Отзывы":"Шарҳҳо",
      "Статистика":"Омор","Приложения":"Барномаҳо","Пользователи":"Истифодабарандагон",
      "Скачивания":"Боргириҳо","Настройки":"Танзимот","Избранное.":"Маҳбубҳо.",
      "Подготавливаем APPNEST":"APPNEST омода шуда истодааст","Приложения, которые ты сохранил.":"Барномаҳое, ки нигоҳ доштаед.",
      "Пока здесь пусто":"Ҳоло ин ҷо холӣ аст","Добавляй приложения в избранное, чтобы быстро находить их.":"Барномаҳоро ба маҳбубҳо илова кунед, то зуд пайдо кунед.",
      "Пользователь":"Истифодабаранда","APPNEST MEMBER":"УЗВИ APPNEST","Твои последние загрузки":"Боргириҳои охирини шумо",
      "Сообщить о проблеме или предложить идею":"Дар бораи мушкилот хабар диҳед ё пешниҳод фиристед",
      "Управление каталогом и платформой.":"Идоракунии феҳрист ва платформа.","Здесь появятся приложения, которые ты скачивал.":"Барномаҳои боркардаи шумо дар ин ҷо пайдо мешаванд.",
      "Важные новости и обновления появятся здесь.":"Хабарҳо ва навсозиҳои муҳим дар ин ҷо пайдо мешаванд.",
      "Административная панель APPNEST.":"Панели идоракунии APPNEST.","Скачать приложение":"Боргирии барнома",
      "В избранное":"Ба маҳбубҳо","Убрать из избранного":"Аз маҳбубҳо хориҷ кардан","Версия:":"Версия:","Размер:":"Андоза:",
      "Что нового":"Чӣ нав аст","История версий":"Таърихи версияҳо","Подписка на каналы":"Обуна ба каналҳо",
      "Открыть канал":"Кушодани канал","Проверить снова":"Боз санҷидан","Реклама":"Реклама",
      "Добавить приложение":"Илова кардани барнома","Опубликовать":"Нашр кардан","Загрузить обновление":"Бор кардани навсозӣ",
      "Обновить APK":"Нав кардани APK","Архив":"Бойгонӣ","Изменить":"Тағйир додан","Версии":"Версияҳо",
      "Категории":"Категорияҳо","Каналы":"Каналҳо","Пользователи":"Истифодабарандагон","Уведомления":"Огоҳиномаҳо",
      "На все каналы":"Ба ҳамаи каналҳо","На любой канал":"Ба яке аз каналҳо","Добавить канал":"Илова кардани канал",
      "Новое уведомление":"Огоҳиномаи нав","Опубликованные уведомления":"Огоҳиномаҳои нашршуда",
      "Заблокировать":"Маҳкам кардан","Разблокировать":"Кушодани дастрасӣ","Выключить":"Хомӯш кардан","Включить":"Фаъол кардан",
      "Удалить":"Нест кардан","Закрыть":"Пӯшидан","Сохранить":"Нигоҳ доштан","Начало":"Оғоз","Окончание":"Анҷом",
      "Кампании":"Маъракаҳо","Последние действия администратора":"Амалҳои охирини маъмур",
      "Скачивания по дням":"Боргириҳо аз рӯи рӯз","Пока нет данных о скачиваниях.":"Ҳоло маълумоти боргирӣ нест.","Журнал действий":"Сабти амалҳо",
      "Редактировать кампанию":"Тағйири маърака","Баннер":"Баннер","Telegram-канал":"Канали Telegram","Задание":"Вазифа",
      "Изображение URL":"Суроғаи тасвир","Целевая HTTPS-ссылка":"Пайванди HTTPS","Приоритет":"Афзалият",
      "Сохранить кампанию":"Нигоҳ доштани маърака","Редактировать приложение":"Тағйири барнома",
      "Новая иконка":"Нишонаи нав","Новый баннер":"Баннери нав","Добавить скриншоты":"Илова кардани аксҳои экран",
      "Сохранить изменения":"Нигоҳ доштани тағйирот","Версия APK изменяется через «Обновить APK».":"Версияи APK тавассути «Нав кардани APK» иваз мешавад.",
      "Приложение загружено и опубликовано":"Барнома бор ва нашр шуд","Обновление загружено":"Навсозӣ бор шуд",
      "Изменения сохранены":"Тағйирот нигоҳ дошта шуд","Сообщение отправлено":"Паём фиристода шуд",
      "Проверьте сеть и нажмите «Повторить»":"Шабакаро санҷед ва «Такрор» -ро пахш кунед",
      "Повторите загрузку — завершённые этапы будут пропущены":"Боргириро такрор кунед — марҳилаҳои анҷомшуда гузаронида мешаванд",
      "Не удалось скачать приложение":"Боргирии барнома муяссар нашуд","Ошибка сервера":"Хатои сервер",
      "Частота: не более 3 показов одного объявления пользователю в день.":"Басомад: як эълон барои ҳар корбар дар як рӯз на бештар аз 3 маротиба нишон дода мешавад.",
      "Пока приложений нет.":"Ҳоло барнома нест.",
      "Не удалось загрузить каталог. Проверьте подключение и повторите попытку.":"Феҳристро бор кардан нашуд. Пайвастро санҷед ва дубора кӯшиш кунед.",
      "Приложение не найдено":"Барнома ёфт нашуд","Не удалось изменить избранное":"Маҳбубҳоро тағйир додан нашуд",
      "Ошибка части":"Хатои қисми файл","Сетевая ошибка при загрузке части":"Ҳангоми бор кардани қисми файл хатои шабака",
      "Загрузка отменена":"Боргирӣ бекор карда шуд","Не удалось загрузить часть":"Қисми файл бор карда нашуд",
      "подпишитесь":"обуна шавед","Обязательные каналы":"Каналҳои ҳатмӣ","Условие подписки":"Шарти обуна",
      "активен":"фаъол","скрыто":"пинҳон","включён":"фаъол","выключен":"ғайрифаъол",
      "Отключить":"Хомӯш кардан","Скрыть":"Пинҳон кардан","Показать":"Намоиш додан",
      "Рекламная кампания":"Маъракаи рекламавӣ","Новое уведомление":"Огоҳиномаи нав",
      "Не удалось загрузить панель:":"Панелро бор кардан нашуд:",
      "Описание обновления":"Тавсифи навсозӣ","Загрузить и опубликовать":"Бор кардан ва нашр намудан",
      "Выберите APK-файл":"Файли APK-ро интихоб кунед","Опишите проблему или предложение...":"Мушкилот ё пешниҳоди худро тавсиф кунед...",
      "Язык изменён":"Забон иваз шуд","Не удалось скачать приложение":"Боргирии барнома муяссар нашуд",
      "Приложение загружено и опубликовано":"Барнома бор ва нашр шуд","Сообщение отправлено":"Паём фиристода шуд",

      "Название":"Ном","Описание":"Тавсиф","Разработчик":"Таҳиягар","Категория":"Категория","Версия":"Версия","Размер":"Андоза","Минимальный Android":"Android-и ҳадди ақал","Что нового":"Чӣ нав аст","APK-файл":"Файли APK","Иконка":"Нишона","Баннер":"Баннер","Скриншоты":"Суратҳои экран","Обновить APK":"Нав кардани APK","Загрузить обновление":"Бор кардани навсозӣ","Проверить снова":"Боз санҷидан","Начало":"Оғоз","Окончание":"Анҷом"
    },
    en: {
      "Главная":"Home","Каталог":"Catalog","Избранное":"Favorites","Профиль":"Profile",
      "Открой что-то":"Discover something","новое.":"new.","Лучшие приложения в одном месте.":"The best apps in one place.",
      "Найти приложение...":"Search apps...","Найти":"Search","Категории":"Categories",
      "Все":"All","Популярное":"Popular","Недавно добавлены":"Recently added",
      "Продуктивность":"Productivity","Игры":"Games","Инструменты":"Tools","Другое":"Other",
      "Исследуй приложения и находи полезные инструменты.":"Explore apps and find useful tools.",
      "Название или описание...":"Name or description...","Все категории":"All categories",
      "Сначала новые":"Newest first","Популярные":"Popular","По названию":"By name",
      "Ничего не найдено":"Nothing found","Пока здесь пусто":"Nothing here yet",
      "Открыть каталог":"Open catalog","Язык приложения":"App language",
      "Выбери удобный язык":"Choose your preferred language","История скачиваний":"Download history",
      "Обратная связь":"Feedback","Связаться с нами":"Contact us",
      "Открыть панель управления":"Open admin panel","Уведомления":"Notifications",
      "Загрузки":"Downloads","Назад":"Back","Пока нет уведомлений":"No notifications yet",
      "Администрирование":"Administration","Добавить приложение":"Add app","Отзывы":"Feedback",
      "Статистика":"Analytics","Приложения":"Apps","Пользователи":"Users",
      "Скачивания":"Downloads","Настройки":"Settings","Избранное.":"Favorites.",
      "Подготавливаем APPNEST":"Preparing APPNEST","Приложения, которые ты сохранил.":"Apps you have saved.",
      "Добавляй приложения в избранное, чтобы быстро находить их.":"Save apps to find them quickly.",
      "Пользователь":"User","APPNEST MEMBER":"APPNEST MEMBER","Твои последние загрузки":"Your recent downloads",
      "Сообщить о проблеме или предложить идею":"Report a problem or suggest an idea",
      "Управление каталогом и платформой.":"Manage the catalog and platform.","Здесь появятся приложения, которые ты скачивал.":"Apps you download will appear here.",
      "Важные новости и обновления появятся здесь.":"Important news and updates will appear here.",
      "Административная панель APPNEST.":"APPNEST admin panel.","Скачать приложение":"Download app",
      "В избранное":"Add to favorites","Убрать из избранного":"Remove from favorites","Что нового":"What's new",
      "История версий":"Version history","Подписка на каналы":"Channel subscriptions","Открыть канал":"Open channel",
      "Проверить снова":"Check again","Реклама":"Advertisement","Добавить приложение":"Add app",
      "Опубликовать":"Publish","Загрузить обновление":"Upload update","Обновить APK":"Update APK",
      "Архив":"Archive","Изменить":"Edit","Версии":"Versions","Категории":"Categories","Каналы":"Channels",
      "Пользователи":"Users","Уведомления":"Notifications","На все каналы":"All channels","На любой канал":"Any channel",
      "Добавить канал":"Add channel","Новое уведомление":"New notification","Опубликованные уведомления":"Published notifications",
      "Заблокировать":"Block","Разблокировать":"Unblock","Выключить":"Disable","Включить":"Enable",
      "Удалить":"Delete","Закрыть":"Close","Сохранить":"Save","Название":"Name","Описание":"Description","Разработчик":"Developer","Категория":"Category","Версия":"Version","Размер":"Size","Минимальный Android":"Minimum Android","Что нового":"Release notes","APK-файл":"APK file","Иконка":"Icon","Баннер":"Banner","Скриншоты":"Screenshots"      ,"Кампании":"Campaigns","Последние действия администратора":"Recent administrator activity",
      "Скачивания по дням":"Downloads by day","Пока нет данных о скачиваниях.":"No download data yet.","Журнал действий":"Activity log",
      "Редактировать кампанию":"Edit campaign","Telegram-канал":"Telegram channel","Задание":"Task",
      "Изображение URL":"Creative image URL","Целевая HTTPS-ссылка":"Target HTTPS URL","Приоритет":"Priority",
      "Сохранить кампанию":"Save campaign","Редактировать приложение":"Edit app","Новая иконка":"New icon",
      "Новый баннер":"New banner","Добавить скриншоты":"Add screenshots","Сохранить изменения":"Save changes",
      "Версия APK изменяется через «Обновить APK».":"APK version is changed using “Update APK”.",
      "Приложение загружено и опубликовано":"App uploaded and published","Обновление загружено":"Update uploaded",
      "Изменения сохранены":"Changes saved","Сообщение отправлено":"Message sent",
      "Проверьте сеть и нажмите «Повторить»":"Check your connection and retry",
      "Повторите загрузку — завершённые этапы будут пропущены":"Retry the upload; completed stages will be skipped",
      "Не удалось скачать приложение":"Could not download the app","Ошибка сервера":"Server error",
      "Частота: не более 3 показов одного объявления пользователю в день.":"Frequency: each user sees an ad no more than 3 times per day.",
      "Пока приложений нет.":"No apps yet.",
      "Не удалось загрузить каталог. Проверьте подключение и повторите попытку.":"Could not load the catalog. Check your connection and try again.",
      "Приложение не найдено":"App not found","Не удалось изменить избранное":"Could not update favorites",
      "Ошибка части":"Upload part error","Сетевая ошибка при загрузке части":"Network error while uploading a part",
      "Загрузка отменена":"Upload cancelled","Не удалось загрузить часть":"Could not upload part",
      "подпишитесь":"subscribe","Обязательные каналы":"Required channels","Условие подписки":"Subscription requirement",
      "активен":"active","скрыто":"hidden","включён":"enabled","выключен":"disabled",
      "Отключить":"Disable","Скрыть":"Hide","Показать":"Show","Рекламная кампания":"Ad campaign",
      "Новое уведомление":"New notification","Не удалось загрузить панель:":"Could not load admin panel:",
      "Описание обновления":"Release notes","Загрузить и опубликовать":"Upload and publish",
      "Выберите APK-файл":"Choose an APK file","Опишите проблему или предложение...":"Describe a problem or suggestion...",
      "Язык изменён":"Language updated","Не удалось скачать приложение":"Could not download the app",
      "Приложение загружено и опубликовано":"App uploaded and published","Сообщение отправлено":"Message sent"
    }
  };
  function applyTranslations(root=document) {
    const dict=translations[state.language]||{};
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    const nodes=[];while(walker.nextNode())nodes.push(walker.currentNode);
    for(const node of nodes){if(node.__appnestOriginal===undefined)node.__appnestOriginal=node.nodeValue;const original=node.__appnestOriginal,trimmed=original.trim();if(!trimmed)continue;const translated=state.language==="ru"?original:(dict[trimmed]?original.replace(trimmed,dict[trimmed]):original);if(node.nodeValue!==translated)node.nodeValue=translated;}
    root.querySelectorAll?.("input[placeholder],textarea[placeholder]").forEach(el=>{if(!el.dataset.originalPlaceholder)el.dataset.originalPlaceholder=el.getAttribute("placeholder")||"";const original=el.dataset.originalPlaceholder;el.setAttribute("placeholder",state.language==="ru"?original:(dict[original]||original));});
  }
  function setLanguage(language) {
    if(!["ru","tj","en"].includes(language)) return;
    state.language = language;
    try { localStorage.setItem("appnest-language", language); } catch {}
    request("/me",{method:"PATCH",body:JSON.stringify({language})}).catch(error=>toast(error.message));
    document.documentElement.lang=language==="tj"?"tg":language;
    applyTranslations();
    toast(language==="ru"?"Язык изменён":language==="tj"?"Забон иваз шуд":"Language updated");
  }

  document.addEventListener("click", event => {
    if(event.target.closest("#adminRecoveryAccessButton")){
      const code=prompt("Введите одноразовый резервный код главного администратора");
      if(!code)return;
      const button=$("#adminRecoveryAccessButton");
      if(button)button.disabled=true;
      request("/auth/admin-recovery",{method:"POST",body:JSON.stringify({code})})
        .then(async()=>{await loadProfileData();if(state.isAdmin){navigate("admin");window.history.replaceState({},"",window.location.pathname);toast("Вход администратора выполнен");}else{throw new Error("Права администратора не подтверждены");}})
        .catch(error=>toast(error.message||"Не удалось войти в админ-панель"))
        .finally(()=>{if(button)button.disabled=false;});
      return;
    }
    if(event.target.closest("#logoutButton")){logoutAccount();return;}
    const proMonth=event.target.closest("#requestDeveloperProMonth");
    const proYear=event.target.closest("#requestDeveloperProYear");
    if(proMonth||proYear){
      const button=proMonth||proYear;button.disabled=true;
      request("/developer/plans/request",{method:"POST",body:JSON.stringify({plan_key:proMonth?"pro_month":"pro_year"})})
        .then(d=>{toast(d.message||"Заявка отправлена");loadDeveloperWorkspace();})
        .catch(e=>toast(e.message||"Не удалось отправить заявку"))
        .finally(()=>{button.disabled=false;});
      return;
    }
    if(event.target.closest("#developerAnalyticsButton")){
      const button=$("#developerAnalyticsButton"),host=$("#developerAnalyticsResults");button.disabled=true;
      request("/developer/analytics").then(d=>{host.innerHTML=(d.apps||[]).map(a=>'<article class="admin-data-row"><strong>'+escapeHTML(a.title)+'</strong><small>Всего скачиваний: '+Number(a.downloads||0)+' · За 30 дней: '+Number(a.downloads_30d||0)+'</small></article>').join("")||'<p>Пока нет статистики.</p>';})
        .catch(e=>{host.textContent=e.message||"Нужен активный Developer Pro";})
        .finally(()=>{button.disabled=false;});
      return;
    }

    const pageButton = event.target.closest("[data-page]");
    if (pageButton) {
      event.preventDefault();
      navigate(pageButton.dataset.page);
      return;
    }

    const promotionAction=event.target.closest("[data-promotion-action]");
    if(promotionAction){request("/admin/promotions/"+promotionAction.dataset.promotionAction,{method:"PATCH",body:JSON.stringify({status:promotionAction.dataset.status})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const promotionPayment=event.target.closest("[data-promotion-payment]");
    if(promotionPayment){request("/admin/promotions/"+promotionPayment.dataset.promotionPayment,{method:"PATCH",body:JSON.stringify({payment_status:promotionPayment.dataset.payment})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const planAction=event.target.closest("[data-plan-action]");
    if(planAction){request("/admin/developer-plans/"+planAction.dataset.planAction,{method:"PATCH",body:JSON.stringify({status:planAction.dataset.status})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const planPayment=event.target.closest("[data-plan-payment]");
    if(planPayment){if(confirm("Подтвердить фактически полученную оплату и активировать Developer Pro?"))request("/admin/developer-plans/"+planPayment.dataset.planPayment,{method:"PATCH",body:JSON.stringify({payment_status:planPayment.dataset.payment})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const sponsorJoin=event.target.closest("[data-sponsor-join]");
    if(sponsorJoin){const popup=window.open("about:blank","_blank");sponsorJoin.disabled=true;request("/sponsors/"+sponsorJoin.dataset.sponsorJoin+"/join",{method:"POST",body:JSON.stringify({})}).then(data=>{if(data.invite_url){if(popup)popup.location.href=data.invite_url;else window.location.href=data.invite_url;}else throw new Error("Не удалось создать ссылку");}).catch(error=>{if(popup)popup.close();toast(error.message||"Не удалось открыть канал");}).finally(()=>{sponsorJoin.disabled=false;});return;}
    const adLink=event.target.closest("[data-ad-click]");
    if(adLink){event.preventDefault();const id=adLink.dataset.adClick;const destination=adLink.href;window.open(destination,"_blank","noopener,noreferrer");request("/ads/"+id+"/click",{method:"POST",body:JSON.stringify({})}).catch(()=>{});return;}

    const openButton = event.target.closest("[data-open-app]");
    if (openButton) {
      openDetails(openButton.dataset.openApp);
      return;
    }

    const favoriteButton = event.target.closest("[data-favorite]");
    if (favoriteButton) {
      toggleFavorite(favoriteButton.dataset.favorite);
      return;
    }

    const retryButton = event.target.closest("[data-retry-download]");
    if (retryButton) { const retryId = retryButton.dataset.retryDownload; closeModal(); downloadApp(retryId); return; }

    const downloadButton = event.target.closest("[data-download]");
    if (downloadButton) {
      downloadApp(downloadButton.dataset.download);
      return;
    }

    const categoryButton = event.target.closest("[data-category]");
    if (categoryButton) {
      state.category = categoryButton.dataset.category;
      state.pageNumber = 1;
      navigate("catalog");
      renderCatalog();
      return;
    }

    const recoveryGenerate=event.target.closest("#generateRecoveryCodes");
    if(recoveryGenerate){
      if(!confirm("Создать новые коды? Все предыдущие перестанут работать."))return;
      recoveryGenerate.disabled=true;
      request("/admin/recovery-codes",{method:"POST",body:JSON.stringify({})}).then(data=>{
        const codes=(data.codes||[]).join("\n");
        openModal("<h2>Резервные коды</h2><p>Сохрани их сейчас. Каждый код одноразовый; повторно показать их нельзя.</p><textarea id=\"recoveryCodesText\" readonly rows=\"10\" style=\"width:100%;font-family:monospace\">"+escapeHTML(codes)+"</textarea><button type=\"button\" class=\"primary-button full-button\" id=\"copyRecoveryCodes\">Скопировать коды</button>");
      }).catch(e=>toast(e.message)).finally(()=>{recoveryGenerate.disabled=false;});return;
    }
    const recoveryRevoke=event.target.closest("#revokeRecoveryCodes");
    if(recoveryRevoke){if(!confirm("Отозвать все резервные коды?"))return;request("/admin/recovery-codes",{method:"DELETE",body:JSON.stringify({})}).then(()=>toast("Резервные коды отозваны")).catch(e=>toast(e.message));return;}
    const copyRecovery=event.target.closest("#copyRecoveryCodes");
    if(copyRecovery){const value=$("#recoveryCodesText")?.value||"";if(navigator.clipboard?.writeText)navigator.clipboard.writeText(value).then(()=>toast("Скопировано")).catch(()=>toast("Скопируй коды вручную"));else toast("Выдели и скопируй коды вручную");return;}
    const runDiagnostics=event.target.closest("#runDiagnostics");
    if(runDiagnostics){runDiagnostics.disabled=true;request("/admin/diagnostics").then(data=>{$("#diagnosticsResult").innerHTML=Object.entries(data.checks||{}).map(([key,item])=>"<p><strong>"+escapeHTML(key)+":</strong> "+escapeHTML(item.status||"unknown")+(item.username?" · @"+escapeHTML(item.username):"")+"</p>").join("");}).catch(e=>$("#diagnosticsResult").textContent=e.message).finally(()=>{runDiagnostics.disabled=false;});return;}
    const telegramMenuButton=event.target.closest("#telegramMenuButton");
    if(telegramMenuButton){
      telegramMenuButton.disabled=true;
      telegramMenuButton.textContent="Подключаем...";
      request("/admin/telegram/menu-button",{method:"POST",body:JSON.stringify({})})
        .then(()=>{telegramMenuButton.textContent="Кнопка подключена";toast("Кнопка Telegram настроена");})
        .catch(error=>{telegramMenuButton.disabled=false;telegramMenuButton.textContent="Повторить подключение";toast(error.message||"Не удалось подключить Telegram");});
      return;
    }
    const adminRetry=event.target.closest("[data-admin-retry]");
    if(adminRetry){adminRetry.disabled=true;adminRetry.textContent="Загружаем...";loadAdmin().finally(()=>{adminRetry.disabled=false;adminRetry.textContent="Повторить";});return;}
    const extraTab=event.target.closest("[data-extra-tab]");
    if(extraTab){
      const root=$("#adminExtras");
      root.querySelectorAll("[data-extra-panel]").forEach(panel=>panel.hidden=panel.dataset.extraPanel!==extraTab.dataset.extraTab);
      root.querySelectorAll("[data-extra-tab]").forEach(button=>button.classList.toggle("active",button===extraTab));
      return;
    }
    const sponsorPaid=event.target.closest("[data-sponsor-paid]");
    if(sponsorPaid){const paid=sponsorPaid.dataset.paid;if(confirm(paid==="paid"?"Отметить сумму как оплаченную?":"Снять отметку об оплате?"))request("/admin/sponsors/"+sponsorPaid.dataset.sponsorPaid,{method:"PATCH",body:JSON.stringify({payment_status:paid})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const sponsorDelete=event.target.closest("[data-sponsor-delete]");
    if(sponsorDelete){if(confirm("Удалить кампанию вместе со статистикой?"))request("/admin/sponsors/"+sponsorDelete.dataset.sponsorDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const sponsorToggle=event.target.closest("[data-sponsor-toggle]");
    if(sponsorToggle){request("/admin/sponsors/"+sponsorToggle.dataset.sponsorToggle,{method:"PATCH",body:JSON.stringify({active:sponsorToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const statusButton=event.target.closest("[data-app-status]");
    if(statusButton){request("/admin/apps/"+statusButton.dataset.appStatus,{method:"PATCH",body:JSON.stringify({status:statusButton.dataset.status})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const editApp=event.target.closest("[data-app-edit]");
    if(editApp){openModal(`<h2>Редактировать приложение</h2><form id="editAppForm" data-app-id="${editApp.dataset.appEdit}">
      <label>Название<input name="title" value="${escapeHTML(editApp.dataset.title)}" required maxlength="100"></label>
      <label>Описание<textarea name="description" maxlength="5000">${escapeHTML(editApp.dataset.description)}</textarea></label>
      <label>Категория<select name="category">${(state.categories||[]).map(c=>`<option value="${escapeHTML(c.slug)}" ${c.slug===editApp.dataset.category?"selected":""}>${escapeHTML(c.title)}</option>`).join("")}</select></label>
      <label>Разработчик<input name="developer" value="${escapeHTML(editApp.dataset.developer)}" maxlength="120"></label>
      <p>Версия APK изменяется через «Обновить APK».</p>
      <label>Новая иконка<input name="icon" type="file" accept="image/png,image/jpeg,image/webp"></label>
      <label>Новый баннер<input name="banner" type="file" accept="image/png,image/jpeg,image/webp"></label>
      <label>Добавить скриншоты<input name="screenshots" type="file" accept="image/png,image/jpeg,image/webp" multiple></label>
      <progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden></p>
      <button class="primary-button full-button">Сохранить изменения</button></form>`);return;}
    const categoryEdit=event.target.closest("[data-category-edit]");
    if(categoryEdit){const title=prompt("Название категории",categoryEdit.dataset.title);if(title)request("/admin/categories/"+categoryEdit.dataset.categoryEdit,{method:"PATCH",body:JSON.stringify({title,icon:categoryEdit.dataset.icon})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const categoryDelete=event.target.closest("[data-category-delete]");
    if(categoryDelete){if(confirm("Удалить категорию?"))request("/admin/categories/"+categoryDelete.dataset.categoryDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const channelDelete=event.target.closest("[data-channel-delete]");
    if(channelDelete){if(confirm("Удалить канал из обязательных?"))request("/admin/channels/"+channelDelete.dataset.channelDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const adEdit=event.target.closest("[data-ad-edit]");
    if(adEdit){
      const localValue=value=>(value||"").replace(" ","T").slice(0,16);
      openModal(`<h2>Редактировать кампанию</h2><form id="editAdForm" data-ad-id="${adEdit.dataset.adEdit}">
        <label>Название<input name="title" value="${escapeHTML(adEdit.dataset.title)}" required></label>
        <label>Тип<select name="kind"><option value="banner">Баннер</option><option value="channel">Telegram-канал</option><option value="task">Задание</option></select></label>
        <label>Изображение URL<input name="creative_url" value="${escapeHTML(adEdit.dataset.creative)}"></label>
        <label>Целевая HTTPS-ссылка<input name="target_url" value="${escapeHTML(adEdit.dataset.target)}" required></label>
        <label>Начало<input name="starts_at" type="datetime-local" value="${escapeHTML(localValue(adEdit.dataset.starts))}" required></label>
        <label>Окончание<input name="ends_at" type="datetime-local" value="${escapeHTML(localValue(adEdit.dataset.ends))}" required></label>
        <label>Приоритет<input name="priority" type="number" value="${adEdit.dataset.priority}"></label>
        <button class="primary-button full-button">Сохранить кампанию</button></form>`);
      const kind=$("#editAdForm select[name=kind]");if(kind)kind.value=adEdit.dataset.kind;return;
    }
    const adDelete=event.target.closest("[data-ad-delete]");
    if(adDelete){if(confirm("Удалить рекламную кампанию?"))request("/admin/ads/"+adDelete.dataset.adDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const notificationToggle=event.target.closest("[data-notification-toggle]");
    if(notificationToggle){request("/admin/notifications/"+notificationToggle.dataset.notificationToggle,{method:"PATCH",body:JSON.stringify({active:notificationToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const updateButton=event.target.closest("[data-app-update]");
    if(updateButton){openModal(`<h2>Обновить APK</h2><form id="updateApkForm" data-app-id="${updateButton.dataset.appUpdate}"><label>Версия<input name="version" required></label><label>Version code<input name="version_code" type="number" min="1" required></label><label>Минимальный Android<input name="min_android"></label><label>Что нового<textarea name="release_notes"></textarea></label><label>APK<input name="apk" type="file" accept=".apk,application/vnd.android.package-archive" required></label><progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden></p><button class="primary-button full-button" type="submit">Загрузить обновление</button></form>`);return;}
    const versionsButton=event.target.closest("[data-app-versions]");
    if(versionsButton){request("/admin/apps/"+versionsButton.dataset.appVersions+"/versions").then(d=>openModal("<h2>История версий</h2>"+(d.versions||[]).map(v=>"<p>v"+escapeHTML(v.version)+" · "+escapeHTML(v.created_at)+"<br>"+escapeHTML(v.release_notes||"")+"</p>").join("") )).catch(e=>toast(e.message));return;}
    const adToggle=event.target.closest("[data-ad-toggle]");
    if(adToggle){request("/admin/ads/"+adToggle.dataset.adToggle,{method:"PATCH",body:JSON.stringify({active:adToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const channelToggle=event.target.closest("[data-channel-toggle]");
    if(channelToggle){request("/admin/channels/"+channelToggle.dataset.channelToggle,{method:"PATCH",body:JSON.stringify({enabled:channelToggle.dataset.enabled==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const userBlock=event.target.closest("[data-user-block]");
    if(userBlock){request("/admin/users/"+userBlock.dataset.userBlock,{method:"PATCH",body:JSON.stringify({blocked:userBlock.dataset.blocked==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const feedbackResolve=event.target.closest("[data-feedback-resolve]");
    if(feedbackResolve){request("/admin/feedback/"+feedbackResolve.dataset.feedbackResolve,{method:"PATCH",body:JSON.stringify({status:"resolved"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const adminTab = event.target.closest("[data-admin-tab]");
    if (adminTab) {
      $$(".admin-tab").forEach(el => el.classList.toggle("active", el === adminTab));
      $$(".admin-panel").forEach(el => el.classList.toggle(
        "active",
        el.id === `adminPanel-${adminTab.dataset.adminTab}`
      ));
    }
  });

  $("#homeSearchForm")?.addEventListener("submit", event => {
    event.preventDefault();
    state.search = $("#homeSearch").value.trim();
    state.category = "all";
    state.pageNumber = 1;
    $("#catalogSearch").value = state.search;
    navigate("catalog");
    renderCatalog();
  });

  $("#catalogSearchForm")?.addEventListener("submit", event => {
    event.preventDefault();
    state.search = $("#catalogSearch").value.trim();
    state.pageNumber = 1;
    renderCatalog();
  });

  $("#catalogSearch")?.addEventListener("input", event => {
    state.search = event.target.value.trim();
    state.pageNumber = 1;
    renderCatalog();
  });

  $("#categoryFilter")?.addEventListener("change", event => {
    state.category = event.target.value || "all";
    state.pageNumber = 1;
    renderCatalog();
  });

  $("#sortFilter")?.addEventListener("change", event => {
    state.sort = event.target.value || "popular";
    renderCatalog();
  });

  $("#loadMoreButton")?.addEventListener("click", () => {
    state.pageNumber++;
    renderCatalog();
  });

  $("#headerAvatar")?.addEventListener("click", () => navigate("profile"));
  $("#detailsBackButton")?.addEventListener("click", () => navigate("catalog"));
  $("#notificationButton")?.addEventListener("click", () => navigate("notifications"));
  $("#modalClose")?.addEventListener("click", closeModal);

  $("#modalOverlay")?.addEventListener("click", event => {
    if (event.target.id === "modalOverlay") closeModal();
  });

  $("#feedbackButton")?.addEventListener("click", sendFeedback);
  $("#contactButton")?.addEventListener("click", () => {
    const username = "Appnest1_bot";
    if (tg?.openTelegramLink) {
      tg.openTelegramLink(`https://t.me/${username}`);
    } else {
      window.open(`https://t.me/${username}`, "_blank");
    }
  });

  $("#historyButton")?.addEventListener("click", () => navigate("history"));
  $("#addAppButton")?.addEventListener("click", adminAddAppForm);

  document.addEventListener("change",event=>{if(event.target.id==="subscriptionMode")request("/admin/subscription-mode",{method:"PUT",body:JSON.stringify({mode:event.target.value})}).catch(e=>toast(e.message));if(event.target.id==="subscriptionsEnabled"){const toggle=event.target;toggle.disabled=true;request("/admin/subscriptions-enabled",{method:"PUT",body:JSON.stringify({enabled:toggle.checked})}).then(()=>toast(toggle.checked?"Проверка подписки включена":"Проверка подписки выключена")).catch(e=>{toggle.checked=!toggle.checked;toast(e.message);}).finally(()=>{toggle.disabled=false;});}});
  $("#languageSelect")?.addEventListener("change", event => {
    setLanguage(event.target.value);
  });

  document.addEventListener("submit", event => {
    if (event.target.id === "addAppForm") {
      event.preventDefault();
      submitApp(event.target);
    }

    const form=event.target;
    if(form.id==="editAppForm"){event.preventDefault();const data=new FormData(form),appId=Number(form.dataset.appId),payload={title:data.get("title"),description:data.get("description"),category:data.get("category"),developer:data.get("developer")},button=form.querySelector("button");button.disabled=true;const status=$("#uploadStatus");if(status)status.hidden=false;(async()=>{if(!form.dataset.metadataSaved){await request("/admin/apps/"+appId,{method:"PATCH",body:JSON.stringify(payload)});form.dataset.metadataSaved="1";}const media=[[data.get("icon"),"icon"],[data.get("banner"),"banner"],...[...(data.getAll("screenshots")||[])].map(file=>[file,"screenshot"])];let next=Number(form.dataset.mediaIndex)||0;for(;next<media.length;next++){const [file,kind]=media[next];if(file instanceof File&&file.size)await uploadFileMultipart(file,kind,{app_id:appId},setUploadProgress);form.dataset.mediaIndex=String(next+1);}closeModal();toast("Изменения сохранены");await loadAdmin();await loadApps();})().catch(e=>{if(status)status.textContent="Ошибка: "+e.message+" · Повторите сохранение — завершённые этапы будут пропущены";button.disabled=false;toast(e.message);});}
    if(form.id==="updateApkForm"){event.preventDefault();const d=new FormData(form),file=d.get("apk"),button=form.querySelector("button");button.disabled=true;const status=$("#uploadStatus");status.hidden=false;uploadFileMultipart(file,"apk",{app_id:Number(form.dataset.appId),version:d.get("version"),version_code:Number(d.get("version_code")),min_android:d.get("min_android"),release_notes:d.get("release_notes")},setUploadProgress).then(()=>{closeModal();toast("Обновление загружено");loadAdmin();loadApps();}).catch(e=>{status.textContent="Ошибка: "+e.message+" · Нажмите повторить";button.disabled=false;button.textContent="Повторить загрузку";toast(e.message);});}
    if(form.id==="categoryForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/categories",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if(form.id==="channelForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/channels",{method:"POST",body:JSON.stringify(d)}).then(data=>{toast(data.message||"Канал добавлен");loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="channelVerifyForm"){event.preventDefault();const button=form.querySelector("button"),result=$("#channelVerifyResult");button.disabled=true;result.textContent="Проверяем права бота…";request("/admin/diagnostics/channel",{method:"POST",body:JSON.stringify({chat_id:new FormData(form).get("chat_id")})}).then(data=>{result.textContent="Канал подключён: "+data.channel.title+" · ID "+data.channel.id+". Обязательная подписка выключена.";toast("Бот подтверждён как администратор");loadAdmin();}).catch(e=>{result.textContent=e.message;toast(e.message);}).finally(()=>{button.disabled=false;});}
    if(form.id==="editAdForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);d.priority=Number(d.priority)||0;request("/admin/ads/"+form.dataset.adId,{method:"PATCH",body:JSON.stringify(d)}).then(()=>{closeModal();loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="developerPromotionForm"){
      event.preventDefault();const d=Object.fromEntries(new FormData(form));d.app_id=Number(d.app_id);d.duration_days=Number(d.duration_days);
      const button=form.querySelector("button");button.disabled=true;
      request("/developer/promotions",{method:"POST",body:JSON.stringify(d)})
        .then(result=>{toast("Заявка создана: $"+Number(result.price_usd||0).toFixed(2));loadDeveloperWorkspace();})
        .catch(e=>toast(e.message||"Не удалось создать заявку"))
        .finally(()=>{button.disabled=false;});
    }
    if(form.id==="sponsorForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.active=!!form.querySelector('[name="active"]').checked;d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);request("/admin/sponsors",{method:"POST",body:JSON.stringify(d)}).then(()=>{toast("Спонсорская кампания создана");loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="adForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);request("/admin/ads",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if(form.id==="notificationForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/notifications",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if (event.target.id === "feedbackForm") {
      event.preventDefault();
      submitFeedback(event.target);
    }
  });

  try {
    state.language = localStorage.getItem("appnest-language") || "ru";
    if ($("#languageSelect")) $("#languageSelect").value = state.language;
  } catch {}

  const translationObserver = new MutationObserver(records=>{for(const record of records){if(record.addedNodes.length) applyTranslations(record.target.nodeType===1?record.target:record.target.parentElement||document);}});
  translationObserver.observe(document.body,{childList:true,subtree:true});

  async function start() {
    await Promise.all([
      loadCategories(),
      loadApps(),
      loadProfileData(),
      loadAds()
    ]);

    renderProfile();
    applyTranslations();
    if(new URLSearchParams(window.location.search).get("admin")==="1"&&state.isAdmin){navigate("admin");window.history.replaceState({}, "", window.location.pathname);}
  }

  start();
})();+Number(x.price_usd||0).toFixed(2)+'</small><small>'+escapeHTML(x.status)+' · '+escapeHTML(x.payment_status)+'</small></div><div class="admin-actions">'+(x.status==="pending"?'<button data-promotion-action="'+x.id+'" data-status="approved">Одобрить</button><button data-promotion-action="'+x.id+'" data-status="rejected">Отклонить</button>':"")+(x.payment_status==="unpaid"?'<button data-promotion-payment="'+x.id+'" data-payment="paid">Оплата получена</button>':"")+'</div></article>';
    }).join("")||'<p class="admin-empty">Заявок на продвижение пока нет.</p>';
    const planRows=(developerPlans.plans||[]).map(x=>'<article class="admin-data-row"><div><strong>'+escapeHTML(x.first_name||x.user_id)+' — '+(x.plan_key==="pro_year"?"Developer Pro / год":"Developer Pro / месяц")+'</strong><small> (audit.events || []).map(event => '<article class="admin-audit-row"><strong>' + escapeHTML(event.action) + '</strong><span>' + escapeHTML(event.target||"—") + '</span><small>' + escapeHTML(event.created_at||"") + ' · ID ' + escapeHTML(event.actor_id||"") + '</small></article>').join("") || '<p class="admin-empty">Журнал пока пуст.</p>';
    const analytics = $("#adminAnalytics");
    if (analytics) analytics.innerHTML = notice("overview") + (result.overview ? (
      '<div class="admin-metric-grid"><p>Пользователи: <strong>' + (Number(data.users_count)||0) + '</strong></p><p>Опубликовано: <strong>' + (Number(data.apps_count)||0) + '</strong></p><p>Скачивания: <strong>' + (Number(data.downloads_count)||0) + '</strong></p></div><h3>Скачивания по дням</h3><div class="admin-chart">' + dailyBars + '</div><h3>Рекламные кампании</h3>' + campaignRows
    ) : "") + '<h3>Последние действия администратора</h3>' + (failures.audit ? notice("audit") : auditRows);

    let extra = $("#adminExtras");
    if (!extra) {
      extra = document.createElement("section");
      extra.id = "adminExtras";
      extra.className = "admin-extras";
      $("#page-admin").append(extra);
    }
    extra.innerHTML = `
      <div class="admin-section-heading"><span class="eyebrow">WORKSPACE</span><h2>Управление платформой</h2><p>Каждый раздел работает независимо — сбой одного не блокирует остальные.</p></div>
      <div class="admin-tabs admin-extra-tabs">
        <button data-extra-tab="categories">Категории</button><button data-extra-tab="channels">Каналы</button><button data-extra-tab="ads">Реклама</button><button data-extra-tab="sponsors">Спонсоры</button><button data-extra-tab="users">Пользователи</button><button data-extra-tab="notifications">Уведомления</button><button data-extra-tab="audit">Журнал</button><button data-extra-tab="telegram">Telegram</button>
      </div>
      <section data-extra-panel="categories"><h3>Категории</h3>${notice("categories")}<form id="categoryForm"><input name="slug" placeholder="slug" required><input name="title" placeholder="Название" required><input name="icon" placeholder="Иконка"><button>Добавить</button></form><div>${(categories.categories||[]).map(c=>`<article class="admin-data-row"><strong>${escapeHTML(c.title)} <small>(${escapeHTML(c.slug)})</small></strong><div class="admin-actions"><button data-category-edit="${c.id}" data-title="${escapeHTML(c.title)}" data-icon="${escapeHTML(c.icon||"")}">Изменить</button><button data-category-delete="${c.id}">Удалить</button></div></article>`).join("") || (failures.categories ? "" : '<p class="admin-empty">Категорий пока нет.</p>')}</div></section>
      <section data-extra-panel="channels" hidden><h3>Обязательные каналы</h3>${notice("overview")}<form id="channelForm"><input name="chat_id" placeholder="@channel или -100…" required><input name="title" placeholder="Название" required><input name="invite_url" placeholder="https://t.me/..." required><button>Добавить канал</button></form><label>Условие подписки<select id="subscriptionMode"><option value="all">На все каналы</option><option value="any">На любой канал</option></select></label><label class="setting-row"><input id="subscriptionsEnabled" type="checkbox"> Требовать подписку при скачивании</label><div>${(data.channels||[]).map(c=>`<article class="admin-data-row"><strong>${escapeHTML(c.title)} <small>· ${c.enabled?"включён":"выключен"}</small></strong><div class="admin-actions"><button data-channel-toggle="${c.id}" data-enabled="${c.enabled?0:1}">${c.enabled?"Отключить":"Включить"}</button><button data-channel-delete="${c.id}">Удалить</button></div></article>`).join("") || (failures.overview ? "" : '<p class="admin-empty">Каналы не добавлены.</p>')}</div></section>
      <section data-extra-panel="ads" hidden><h3>Рекламная кампания</h3><form id="adForm"><input name="title" placeholder="Название кампании" required><select name="kind"><option value="banner">Баннер</option><option value="channel">Telegram-канал</option><option value="task">Задание</option></select><input name="creative_url" placeholder="URL изображения (необязательно)"><input name="target_url" placeholder="HTTPS ссылка" required><label>Начало<input name="starts_at" type="datetime-local" required></label><label>Окончание<input name="ends_at" type="datetime-local" required></label><button>Создать кампанию</button></form><p>Частота: не более 3 показов одного объявления пользователю в день.</p>${notice("overview")}</section>
      <section data-extra-panel="sponsors" hidden>
        <h3>Спонсорские кампании</h3>
        <p>Оплата за подтверждённого нового подписчика или фиксированное размещение. Бот должен быть администратором канала с правом приглашать пользователей.</p>
        <form id="sponsorForm">
          <label>Компания / спонсор<input name="sponsor_name" maxlength="120" required></label>
          <label>Заголовок предложения<input name="title" maxlength="120" required></label>
          <label>Описание<textarea name="description" maxlength="1000"></textarea></label>
          <label>Telegram-канал (@username или -100…)<input name="channel_id" required></label>
          <label>Ссылка на канал<input name="target_url" type="url" required placeholder="https://t.me/channel"></label>
          <label>Логотип URL<input name="creative_url" type="url"></label>
          <label>Модель оплаты<select name="pricing_model"><option value="cpa">За активного подписчика</option><option value="fixed">Фиксированная цена</option></select></label>
          <label>Цена за подписчика (USD)<input name="price_per_subscriber" type="number" min="0" step="0.01" value="0"></label>
          <label>Фиксированная цена (USD)<input name="fixed_price" type="number" min="0" step="0.01" value="0"></label>
          <label>Цель подписчиков (0 = без лимита)<input name="subscriber_goal" type="number" min="0" value="0"></label>
          <label>Начало<input name="starts_at" type="datetime-local" required></label>
          <label>Окончание<input name="ends_at" type="datetime-local" required></label>
          <label class="setting-row"><input name="active" type="checkbox"> Запустить сразу</label>
          <button class="primary-button full-button">Создать кампанию</button>
        </form>
        <hr><h3>Учёт подписок Telegram</h3>
        <p>Добавь <code>SPONSOR_WEBHOOK_SECRET</code> в Cloudflare Worker Secrets. Если у бота уже есть другой webhook, APPNEST не заменит его автоматически.</p>
        <p>Состояние: <strong>${sponsors.webhook?.sponsor_endpoint_active?"подключён":(sponsors.webhook?.url?"уже занят другим webhook":"не подключён")}</strong></p>
        <button type="button" class="secondary-button" id="setupSponsorWebhook">Подключить учёт подписок</button><div id="sponsorWebhookStatus" role="status"></div>
        <h3>Кампании</h3>${sponsorRows}
      </section>
      <section data-extra-panel="users" hidden><h3>Пользователи</h3>${notice("users")}${(users.users||[]).map(u=>`<article class="admin-data-row"><div><strong>${escapeHTML(u.first_name)} @${escapeHTML(u.username||"")}</strong><small>${escapeHTML(u.telegram_id)} · ${u.is_blocked?"заблокирован":"активен"}</small></div><button data-user-block="${escapeHTML(u.telegram_id)}" data-blocked="${u.is_blocked?0:1}">${u.is_blocked?"Разблокировать":"Заблокировать"}</button></article>`).join("") || (failures.users ? "" : '<p class="admin-empty">Пользователей пока нет.</p>')}</section>
      <section data-extra-panel="notifications" hidden><h3>Уведомления</h3>${notice("notifications")}<form id="notificationForm"><input name="title" placeholder="Заголовок" required><textarea name="message" placeholder="Сообщение" required></textarea><button>Опубликовать</button></form><h3>Опубликованные уведомления</h3>${(notifications.notifications||[]).map(n=>`<article class="admin-data-row"><strong>${escapeHTML(n.title)} <small>· ${n.active?"активно":"скрыто"}</small></strong><button data-notification-toggle="${n.id}" data-active="${n.active?0:1}">${n.active?"Скрыть":"Показать"}</button></article>`).join("") || (failures.notifications ? "" : '<p class="admin-empty">Уведомлений пока нет.</p>')}</section>
      <section data-extra-panel="audit" hidden><h3>Журнал действий</h3>${notice("audit")}${auditRows}</section>
      <section data-extra-panel="telegram" hidden><h3>Подключение Telegram</h3><p>Установить кнопку запуска APPNEST в меню бота.</p><button class="primary-button" id="telegramMenuButton" type="button">Установить кнопку «Открыть APPNEST»</button><hr><h3>Проверка канала</h3><p>Добавь бота администратором канала. Обязательная подписка останется выключенной до твоего решения.</p><form id="channelVerifyForm"><input name="chat_id" placeholder="@username или ссылка на канал" required><button class="secondary-button">Проверить и подключить канал</button></form><div id="channelVerifyResult"></div><hr><h3>Диагностика APPNEST</h3><button type="button" class="secondary-button" id="runDiagnostics">Проверить API, D1, R2 и Telegram</button><div id="diagnosticsResult"></div><hr><h3>Резервный доступ администратора</h3><p>Одноразовые коды для входа, если Telegram и обычный вход недоступны.</p><button type="button" class="secondary-button" id="generateRecoveryCodes">Создать 8 резервных кодов</button><button type="button" class="secondary-button" id="revokeRecoveryCodes">Отозвать все коды</button></section>`;
    const modeSelect = $("#subscriptionMode");
    if (modeSelect) modeSelect.value = data.subscription_mode || "all";
    const subscriptionsToggle = $("#subscriptionsEnabled");
    if (subscriptionsToggle) subscriptionsToggle.checked = subscriptionSetting.enabled === true;
    $("#adminAppsList")?.querySelectorAll(".admin-actions button").forEach(button => button.classList.add("secondary-button"));
    if (Object.keys(failures).length) {
      const count = Object.keys(failures).length;
      toast("Админка открыта. Не загрузилось разделов: " + count);
    }
  }

  function adminAddAppForm() {
    if (!state.isAdmin) return;

    openModal(`
      <h2>Добавить приложение</h2>
      <form id="addAppForm">
        <label>Название<input name="title" required maxlength="100"></label>
        <label>Описание<textarea name="description" required maxlength="5000"></textarea></label>
        <label>Разработчик<input name="developer" maxlength="120"></label>
        <label>Категория<select name="category">${(state.categories?.length?state.categories:[{slug:"productivity",title:"Продуктивность"},{slug:"games",title:"Игры"},{slug:"tools",title:"Инструменты"},{slug:"other",title:"Другое"}]).map(c=>`<option value="${escapeHTML(c.slug)}">${escapeHTML(c.title)}</option>`).join("")}</select></label>
        <label>Версия<input name="version" placeholder="1.0.0" required></label>
        <label>Version code<input name="version_code" type="number" min="1" required></label>
        <label>Минимальный Android<input name="min_android" placeholder="8.0"></label>
        <label>Описание обновления<textarea name="release_notes" maxlength="2000"></textarea></label>
        <label>APK-файл<input name="apk" type="file" accept=".apk,application/vnd.android.package-archive" required></label>
        <label>Иконка<input name="icon" type="file" accept="image/png,image/jpeg,image/webp"></label>
        <label>Баннер<input name="banner" type="file" accept="image/png,image/jpeg,image/webp"></label>
        <label>Скриншоты<input name="screenshots" type="file" accept="image/png,image/jpeg,image/webp" multiple></label>
        <progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden>Подготовка загрузки</p>
        <button class="primary-button full-button" type="submit">Загрузить и опубликовать</button>
      </form>
    `);
  }

  async function submitApp(form) {
    const data=new FormData(form),apk=data.get("apk"),icon=data.get("icon"),banner=data.get("banner"),screens=[...(data.getAll("screenshots")||[])].filter(x=>x instanceof File&&x.size);
    const button=form.querySelector('button[type="submit"]');if(button)button.disabled=true;
    const status=$("#uploadStatus");if(status)status.hidden=false;
    try{
      if(!form.dataset.appId){
        if(!(apk instanceof File)||!apk.size)throw new Error("Выберите APK-файл");
        const result=await uploadFileMultipart(apk,"apk",{version:data.get("version"),version_code:Number(data.get("version_code")),min_android:data.get("min_android"),release_notes:data.get("release_notes"),metadata:{title:data.get("title"),description:data.get("description"),developer:data.get("developer"),category:data.get("category")}},setUploadProgress);
        form.dataset.appId=String(result.app_id);
      }
      const appId=Number(form.dataset.appId);
      const media=[[icon,"icon"],[banner,"banner"],...screens.map(file=>[file,"screenshot"])];
      let next=Number(form.dataset.mediaIndex)||0;
      for(;next<media.length;next++){
        const [file,kind]=media[next];
        if(file instanceof File&&file.size)await uploadFileMultipart(file,kind,{app_id:appId},setUploadProgress);
        form.dataset.mediaIndex=String(next+1);
      }
      if(!form.dataset.published){
        await request("/admin/apps/"+appId,{method:"PATCH",body:JSON.stringify({status:"published"})});
        form.dataset.published="1";
      }
      closeModal();toast("Приложение загружено и опубликовано");
      await loadApps();await loadAdmin();
    }catch(error){
      if(status)status.textContent="Ошибка: "+error.message+" · Повторите загрузку — завершённые этапы будут пропущены";
      if(button){button.disabled=false;button.textContent="Повторить загрузку";}
      toast(error.message||"Ошибка загрузки");
    }
  }

  async function sendFeedback() {
    openModal(`
      <h2>Обратная связь</h2>
      <form id="feedbackForm">
        <label>Сообщение
          <textarea name="message" required maxlength="2000"
            placeholder="Опишите проблему или предложение..."></textarea>
        </label>
        <button class="primary-button full-button" type="submit">Отправить</button>
      </form>
    `);
  }

  async function submitFeedback(form) {
    const message = new FormData(form).get("message")?.toString().trim();
    if (!message) return;

    try {
      await request("/feedback", {
        method: "POST",
        body: JSON.stringify({ message })
      });
      closeModal();
      toast("Сообщение отправлено");
    } catch (error) {
      toast(error.message || "Не удалось отправить сообщение");
    }
  }

  const translations = {
    tj: {
      "Главная":"Асосӣ","Каталог":"Феҳрист","Избранное":"Маҳбубҳо","Профиль":"Профил",
      "Открой что-то":"Чизи навро","новое.":"кашф кун.","Лучшие приложения в одном месте.":"Барномаҳои беҳтарин дар як ҷо.",
      "Найти приложение...":"Барномаро ҷустуҷӯ кунед...","Найти":"Ҷустуҷӯ","Категории":"Категорияҳо",
      "Все":"Ҳама","Популярное":"Машҳур","Недавно добавлены":"Ба наздикӣ илова шуд",
      "Продуктивность":"Самаранокӣ","Игры":"Бозиҳо","Инструменты":"Асбобҳо","Другое":"Дигар",
      "Исследуй приложения и находи полезные инструменты.":"Барномаҳоро омӯзед ва воситаҳои муфидро пайдо кунед.",
      "Название или описание...":"Ном ё тавсиф...","Все категории":"Ҳамаи категорияҳо",
      "Сначала новые":"Аввал навҳо","Популярные":"Машҳур","По названию":"Аз рӯи ном",
      "Ничего не найдено":"Ҳеҷ чиз ёфт нашуд","Пока здесь пусто":"Ҳоло холӣ аст",
      "Открыть каталог":"Кушодани феҳрист","Язык приложения":"Забони барнома",
      "Выбери удобный язык":"Забони мувофиқро интихоб кунед","История скачиваний":"Таърихи боргириҳо",
      "Обратная связь":"Алоқа","Связаться с нами":"Бо мо тамос гиред",
      "Открыть панель управления":"Кушодани панели идоракунӣ","Уведомления":"Огоҳиномаҳо",
      "Загрузки":"Боргириҳо","Назад":"Бозгашт","Пока нет уведомлений":"Ҳоло огоҳинома нест",
      "Администрирование":"Идоракунӣ","Добавить приложение":"Иловаи барнома","Отзывы":"Шарҳҳо",
      "Статистика":"Омор","Приложения":"Барномаҳо","Пользователи":"Истифодабарандагон",
      "Скачивания":"Боргириҳо","Настройки":"Танзимот","Избранное.":"Маҳбубҳо.",
      "Подготавливаем APPNEST":"APPNEST омода шуда истодааст","Приложения, которые ты сохранил.":"Барномаҳое, ки нигоҳ доштаед.",
      "Пока здесь пусто":"Ҳоло ин ҷо холӣ аст","Добавляй приложения в избранное, чтобы быстро находить их.":"Барномаҳоро ба маҳбубҳо илова кунед, то зуд пайдо кунед.",
      "Пользователь":"Истифодабаранда","APPNEST MEMBER":"УЗВИ APPNEST","Твои последние загрузки":"Боргириҳои охирини шумо",
      "Сообщить о проблеме или предложить идею":"Дар бораи мушкилот хабар диҳед ё пешниҳод фиристед",
      "Управление каталогом и платформой.":"Идоракунии феҳрист ва платформа.","Здесь появятся приложения, которые ты скачивал.":"Барномаҳои боркардаи шумо дар ин ҷо пайдо мешаванд.",
      "Важные новости и обновления появятся здесь.":"Хабарҳо ва навсозиҳои муҳим дар ин ҷо пайдо мешаванд.",
      "Административная панель APPNEST.":"Панели идоракунии APPNEST.","Скачать приложение":"Боргирии барнома",
      "В избранное":"Ба маҳбубҳо","Убрать из избранного":"Аз маҳбубҳо хориҷ кардан","Версия:":"Версия:","Размер:":"Андоза:",
      "Что нового":"Чӣ нав аст","История версий":"Таърихи версияҳо","Подписка на каналы":"Обуна ба каналҳо",
      "Открыть канал":"Кушодани канал","Проверить снова":"Боз санҷидан","Реклама":"Реклама",
      "Добавить приложение":"Илова кардани барнома","Опубликовать":"Нашр кардан","Загрузить обновление":"Бор кардани навсозӣ",
      "Обновить APK":"Нав кардани APK","Архив":"Бойгонӣ","Изменить":"Тағйир додан","Версии":"Версияҳо",
      "Категории":"Категорияҳо","Каналы":"Каналҳо","Пользователи":"Истифодабарандагон","Уведомления":"Огоҳиномаҳо",
      "На все каналы":"Ба ҳамаи каналҳо","На любой канал":"Ба яке аз каналҳо","Добавить канал":"Илова кардани канал",
      "Новое уведомление":"Огоҳиномаи нав","Опубликованные уведомления":"Огоҳиномаҳои нашршуда",
      "Заблокировать":"Маҳкам кардан","Разблокировать":"Кушодани дастрасӣ","Выключить":"Хомӯш кардан","Включить":"Фаъол кардан",
      "Удалить":"Нест кардан","Закрыть":"Пӯшидан","Сохранить":"Нигоҳ доштан","Начало":"Оғоз","Окончание":"Анҷом",
      "Кампании":"Маъракаҳо","Последние действия администратора":"Амалҳои охирини маъмур",
      "Скачивания по дням":"Боргириҳо аз рӯи рӯз","Пока нет данных о скачиваниях.":"Ҳоло маълумоти боргирӣ нест.","Журнал действий":"Сабти амалҳо",
      "Редактировать кампанию":"Тағйири маърака","Баннер":"Баннер","Telegram-канал":"Канали Telegram","Задание":"Вазифа",
      "Изображение URL":"Суроғаи тасвир","Целевая HTTPS-ссылка":"Пайванди HTTPS","Приоритет":"Афзалият",
      "Сохранить кампанию":"Нигоҳ доштани маърака","Редактировать приложение":"Тағйири барнома",
      "Новая иконка":"Нишонаи нав","Новый баннер":"Баннери нав","Добавить скриншоты":"Илова кардани аксҳои экран",
      "Сохранить изменения":"Нигоҳ доштани тағйирот","Версия APK изменяется через «Обновить APK».":"Версияи APK тавассути «Нав кардани APK» иваз мешавад.",
      "Приложение загружено и опубликовано":"Барнома бор ва нашр шуд","Обновление загружено":"Навсозӣ бор шуд",
      "Изменения сохранены":"Тағйирот нигоҳ дошта шуд","Сообщение отправлено":"Паём фиристода шуд",
      "Проверьте сеть и нажмите «Повторить»":"Шабакаро санҷед ва «Такрор» -ро пахш кунед",
      "Повторите загрузку — завершённые этапы будут пропущены":"Боргириро такрор кунед — марҳилаҳои анҷомшуда гузаронида мешаванд",
      "Не удалось скачать приложение":"Боргирии барнома муяссар нашуд","Ошибка сервера":"Хатои сервер",
      "Частота: не более 3 показов одного объявления пользователю в день.":"Басомад: як эълон барои ҳар корбар дар як рӯз на бештар аз 3 маротиба нишон дода мешавад.",
      "Пока приложений нет.":"Ҳоло барнома нест.",
      "Не удалось загрузить каталог. Проверьте подключение и повторите попытку.":"Феҳристро бор кардан нашуд. Пайвастро санҷед ва дубора кӯшиш кунед.",
      "Приложение не найдено":"Барнома ёфт нашуд","Не удалось изменить избранное":"Маҳбубҳоро тағйир додан нашуд",
      "Ошибка части":"Хатои қисми файл","Сетевая ошибка при загрузке части":"Ҳангоми бор кардани қисми файл хатои шабака",
      "Загрузка отменена":"Боргирӣ бекор карда шуд","Не удалось загрузить часть":"Қисми файл бор карда нашуд",
      "подпишитесь":"обуна шавед","Обязательные каналы":"Каналҳои ҳатмӣ","Условие подписки":"Шарти обуна",
      "активен":"фаъол","скрыто":"пинҳон","включён":"фаъол","выключен":"ғайрифаъол",
      "Отключить":"Хомӯш кардан","Скрыть":"Пинҳон кардан","Показать":"Намоиш додан",
      "Рекламная кампания":"Маъракаи рекламавӣ","Новое уведомление":"Огоҳиномаи нав",
      "Не удалось загрузить панель:":"Панелро бор кардан нашуд:",
      "Описание обновления":"Тавсифи навсозӣ","Загрузить и опубликовать":"Бор кардан ва нашр намудан",
      "Выберите APK-файл":"Файли APK-ро интихоб кунед","Опишите проблему или предложение...":"Мушкилот ё пешниҳоди худро тавсиф кунед...",
      "Язык изменён":"Забон иваз шуд","Не удалось скачать приложение":"Боргирии барнома муяссар нашуд",
      "Приложение загружено и опубликовано":"Барнома бор ва нашр шуд","Сообщение отправлено":"Паём фиристода шуд",

      "Название":"Ном","Описание":"Тавсиф","Разработчик":"Таҳиягар","Категория":"Категория","Версия":"Версия","Размер":"Андоза","Минимальный Android":"Android-и ҳадди ақал","Что нового":"Чӣ нав аст","APK-файл":"Файли APK","Иконка":"Нишона","Баннер":"Баннер","Скриншоты":"Суратҳои экран","Обновить APK":"Нав кардани APK","Загрузить обновление":"Бор кардани навсозӣ","Проверить снова":"Боз санҷидан","Начало":"Оғоз","Окончание":"Анҷом"
    },
    en: {
      "Главная":"Home","Каталог":"Catalog","Избранное":"Favorites","Профиль":"Profile",
      "Открой что-то":"Discover something","новое.":"new.","Лучшие приложения в одном месте.":"The best apps in one place.",
      "Найти приложение...":"Search apps...","Найти":"Search","Категории":"Categories",
      "Все":"All","Популярное":"Popular","Недавно добавлены":"Recently added",
      "Продуктивность":"Productivity","Игры":"Games","Инструменты":"Tools","Другое":"Other",
      "Исследуй приложения и находи полезные инструменты.":"Explore apps and find useful tools.",
      "Название или описание...":"Name or description...","Все категории":"All categories",
      "Сначала новые":"Newest first","Популярные":"Popular","По названию":"By name",
      "Ничего не найдено":"Nothing found","Пока здесь пусто":"Nothing here yet",
      "Открыть каталог":"Open catalog","Язык приложения":"App language",
      "Выбери удобный язык":"Choose your preferred language","История скачиваний":"Download history",
      "Обратная связь":"Feedback","Связаться с нами":"Contact us",
      "Открыть панель управления":"Open admin panel","Уведомления":"Notifications",
      "Загрузки":"Downloads","Назад":"Back","Пока нет уведомлений":"No notifications yet",
      "Администрирование":"Administration","Добавить приложение":"Add app","Отзывы":"Feedback",
      "Статистика":"Analytics","Приложения":"Apps","Пользователи":"Users",
      "Скачивания":"Downloads","Настройки":"Settings","Избранное.":"Favorites.",
      "Подготавливаем APPNEST":"Preparing APPNEST","Приложения, которые ты сохранил.":"Apps you have saved.",
      "Добавляй приложения в избранное, чтобы быстро находить их.":"Save apps to find them quickly.",
      "Пользователь":"User","APPNEST MEMBER":"APPNEST MEMBER","Твои последние загрузки":"Your recent downloads",
      "Сообщить о проблеме или предложить идею":"Report a problem or suggest an idea",
      "Управление каталогом и платформой.":"Manage the catalog and platform.","Здесь появятся приложения, которые ты скачивал.":"Apps you download will appear here.",
      "Важные новости и обновления появятся здесь.":"Important news and updates will appear here.",
      "Административная панель APPNEST.":"APPNEST admin panel.","Скачать приложение":"Download app",
      "В избранное":"Add to favorites","Убрать из избранного":"Remove from favorites","Что нового":"What's new",
      "История версий":"Version history","Подписка на каналы":"Channel subscriptions","Открыть канал":"Open channel",
      "Проверить снова":"Check again","Реклама":"Advertisement","Добавить приложение":"Add app",
      "Опубликовать":"Publish","Загрузить обновление":"Upload update","Обновить APK":"Update APK",
      "Архив":"Archive","Изменить":"Edit","Версии":"Versions","Категории":"Categories","Каналы":"Channels",
      "Пользователи":"Users","Уведомления":"Notifications","На все каналы":"All channels","На любой канал":"Any channel",
      "Добавить канал":"Add channel","Новое уведомление":"New notification","Опубликованные уведомления":"Published notifications",
      "Заблокировать":"Block","Разблокировать":"Unblock","Выключить":"Disable","Включить":"Enable",
      "Удалить":"Delete","Закрыть":"Close","Сохранить":"Save","Название":"Name","Описание":"Description","Разработчик":"Developer","Категория":"Category","Версия":"Version","Размер":"Size","Минимальный Android":"Minimum Android","Что нового":"Release notes","APK-файл":"APK file","Иконка":"Icon","Баннер":"Banner","Скриншоты":"Screenshots"      ,"Кампании":"Campaigns","Последние действия администратора":"Recent administrator activity",
      "Скачивания по дням":"Downloads by day","Пока нет данных о скачиваниях.":"No download data yet.","Журнал действий":"Activity log",
      "Редактировать кампанию":"Edit campaign","Telegram-канал":"Telegram channel","Задание":"Task",
      "Изображение URL":"Creative image URL","Целевая HTTPS-ссылка":"Target HTTPS URL","Приоритет":"Priority",
      "Сохранить кампанию":"Save campaign","Редактировать приложение":"Edit app","Новая иконка":"New icon",
      "Новый баннер":"New banner","Добавить скриншоты":"Add screenshots","Сохранить изменения":"Save changes",
      "Версия APK изменяется через «Обновить APK».":"APK version is changed using “Update APK”.",
      "Приложение загружено и опубликовано":"App uploaded and published","Обновление загружено":"Update uploaded",
      "Изменения сохранены":"Changes saved","Сообщение отправлено":"Message sent",
      "Проверьте сеть и нажмите «Повторить»":"Check your connection and retry",
      "Повторите загрузку — завершённые этапы будут пропущены":"Retry the upload; completed stages will be skipped",
      "Не удалось скачать приложение":"Could not download the app","Ошибка сервера":"Server error",
      "Частота: не более 3 показов одного объявления пользователю в день.":"Frequency: each user sees an ad no more than 3 times per day.",
      "Пока приложений нет.":"No apps yet.",
      "Не удалось загрузить каталог. Проверьте подключение и повторите попытку.":"Could not load the catalog. Check your connection and try again.",
      "Приложение не найдено":"App not found","Не удалось изменить избранное":"Could not update favorites",
      "Ошибка части":"Upload part error","Сетевая ошибка при загрузке части":"Network error while uploading a part",
      "Загрузка отменена":"Upload cancelled","Не удалось загрузить часть":"Could not upload part",
      "подпишитесь":"subscribe","Обязательные каналы":"Required channels","Условие подписки":"Subscription requirement",
      "активен":"active","скрыто":"hidden","включён":"enabled","выключен":"disabled",
      "Отключить":"Disable","Скрыть":"Hide","Показать":"Show","Рекламная кампания":"Ad campaign",
      "Новое уведомление":"New notification","Не удалось загрузить панель:":"Could not load admin panel:",
      "Описание обновления":"Release notes","Загрузить и опубликовать":"Upload and publish",
      "Выберите APK-файл":"Choose an APK file","Опишите проблему или предложение...":"Describe a problem or suggestion...",
      "Язык изменён":"Language updated","Не удалось скачать приложение":"Could not download the app",
      "Приложение загружено и опубликовано":"App uploaded and published","Сообщение отправлено":"Message sent"
    }
  };
  function applyTranslations(root=document) {
    const dict=translations[state.language]||{};
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    const nodes=[];while(walker.nextNode())nodes.push(walker.currentNode);
    for(const node of nodes){if(node.__appnestOriginal===undefined)node.__appnestOriginal=node.nodeValue;const original=node.__appnestOriginal,trimmed=original.trim();if(!trimmed)continue;const translated=state.language==="ru"?original:(dict[trimmed]?original.replace(trimmed,dict[trimmed]):original);if(node.nodeValue!==translated)node.nodeValue=translated;}
    root.querySelectorAll?.("input[placeholder],textarea[placeholder]").forEach(el=>{if(!el.dataset.originalPlaceholder)el.dataset.originalPlaceholder=el.getAttribute("placeholder")||"";const original=el.dataset.originalPlaceholder;el.setAttribute("placeholder",state.language==="ru"?original:(dict[original]||original));});
  }
  function setLanguage(language) {
    if(!["ru","tj","en"].includes(language)) return;
    state.language = language;
    try { localStorage.setItem("appnest-language", language); } catch {}
    request("/me",{method:"PATCH",body:JSON.stringify({language})}).catch(error=>toast(error.message));
    document.documentElement.lang=language==="tj"?"tg":language;
    applyTranslations();
    toast(language==="ru"?"Язык изменён":language==="tj"?"Забон иваз шуд":"Language updated");
  }

  document.addEventListener("click", event => {
    if(event.target.closest("#adminRecoveryAccessButton")){
      const code=prompt("Введите одноразовый резервный код главного администратора");
      if(!code)return;
      const button=$("#adminRecoveryAccessButton");
      if(button)button.disabled=true;
      request("/auth/admin-recovery",{method:"POST",body:JSON.stringify({code})})
        .then(async()=>{await loadProfileData();if(state.isAdmin){navigate("admin");window.history.replaceState({},"",window.location.pathname);toast("Вход администратора выполнен");}else{throw new Error("Права администратора не подтверждены");}})
        .catch(error=>toast(error.message||"Не удалось войти в админ-панель"))
        .finally(()=>{if(button)button.disabled=false;});
      return;
    }
    if(event.target.closest("#logoutButton")){logoutAccount();return;}
    const pageButton = event.target.closest("[data-page]");
    if (pageButton) {
      event.preventDefault();
      navigate(pageButton.dataset.page);
      return;
    }

    const sponsorJoin=event.target.closest("[data-sponsor-join]");
    if(sponsorJoin){const popup=window.open("about:blank","_blank");sponsorJoin.disabled=true;request("/sponsors/"+sponsorJoin.dataset.sponsorJoin+"/join",{method:"POST",body:JSON.stringify({})}).then(data=>{if(data.invite_url){if(popup)popup.location.href=data.invite_url;else window.location.href=data.invite_url;}else throw new Error("Не удалось создать ссылку");}).catch(error=>{if(popup)popup.close();toast(error.message||"Не удалось открыть канал");}).finally(()=>{sponsorJoin.disabled=false;});return;}
    const adLink=event.target.closest("[data-ad-click]");
    if(adLink){event.preventDefault();const id=adLink.dataset.adClick;const destination=adLink.href;window.open(destination,"_blank","noopener,noreferrer");request("/ads/"+id+"/click",{method:"POST",body:JSON.stringify({})}).catch(()=>{});return;}

    const openButton = event.target.closest("[data-open-app]");
    if (openButton) {
      openDetails(openButton.dataset.openApp);
      return;
    }

    const favoriteButton = event.target.closest("[data-favorite]");
    if (favoriteButton) {
      toggleFavorite(favoriteButton.dataset.favorite);
      return;
    }

    const retryButton = event.target.closest("[data-retry-download]");
    if (retryButton) { const retryId = retryButton.dataset.retryDownload; closeModal(); downloadApp(retryId); return; }

    const downloadButton = event.target.closest("[data-download]");
    if (downloadButton) {
      downloadApp(downloadButton.dataset.download);
      return;
    }

    const categoryButton = event.target.closest("[data-category]");
    if (categoryButton) {
      state.category = categoryButton.dataset.category;
      state.pageNumber = 1;
      navigate("catalog");
      renderCatalog();
      return;
    }

    const recoveryGenerate=event.target.closest("#generateRecoveryCodes");
    if(recoveryGenerate){
      if(!confirm("Создать новые коды? Все предыдущие перестанут работать."))return;
      recoveryGenerate.disabled=true;
      request("/admin/recovery-codes",{method:"POST",body:JSON.stringify({})}).then(data=>{
        const codes=(data.codes||[]).join("\n");
        openModal("<h2>Резервные коды</h2><p>Сохрани их сейчас. Каждый код одноразовый; повторно показать их нельзя.</p><textarea id=\"recoveryCodesText\" readonly rows=\"10\" style=\"width:100%;font-family:monospace\">"+escapeHTML(codes)+"</textarea><button type=\"button\" class=\"primary-button full-button\" id=\"copyRecoveryCodes\">Скопировать коды</button>");
      }).catch(e=>toast(e.message)).finally(()=>{recoveryGenerate.disabled=false;});return;
    }
    const recoveryRevoke=event.target.closest("#revokeRecoveryCodes");
    if(recoveryRevoke){if(!confirm("Отозвать все резервные коды?"))return;request("/admin/recovery-codes",{method:"DELETE",body:JSON.stringify({})}).then(()=>toast("Резервные коды отозваны")).catch(e=>toast(e.message));return;}
    const copyRecovery=event.target.closest("#copyRecoveryCodes");
    if(copyRecovery){const value=$("#recoveryCodesText")?.value||"";if(navigator.clipboard?.writeText)navigator.clipboard.writeText(value).then(()=>toast("Скопировано")).catch(()=>toast("Скопируй коды вручную"));else toast("Выдели и скопируй коды вручную");return;}
    const runDiagnostics=event.target.closest("#runDiagnostics");
    if(runDiagnostics){runDiagnostics.disabled=true;request("/admin/diagnostics").then(data=>{$("#diagnosticsResult").innerHTML=Object.entries(data.checks||{}).map(([key,item])=>"<p><strong>"+escapeHTML(key)+":</strong> "+escapeHTML(item.status||"unknown")+(item.username?" · @"+escapeHTML(item.username):"")+"</p>").join("");}).catch(e=>$("#diagnosticsResult").textContent=e.message).finally(()=>{runDiagnostics.disabled=false;});return;}
    const telegramMenuButton=event.target.closest("#telegramMenuButton");
    if(telegramMenuButton){
      telegramMenuButton.disabled=true;
      telegramMenuButton.textContent="Подключаем...";
      request("/admin/telegram/menu-button",{method:"POST",body:JSON.stringify({})})
        .then(()=>{telegramMenuButton.textContent="Кнопка подключена";toast("Кнопка Telegram настроена");})
        .catch(error=>{telegramMenuButton.disabled=false;telegramMenuButton.textContent="Повторить подключение";toast(error.message||"Не удалось подключить Telegram");});
      return;
    }
    const adminRetry=event.target.closest("[data-admin-retry]");
    if(adminRetry){adminRetry.disabled=true;adminRetry.textContent="Загружаем...";loadAdmin().finally(()=>{adminRetry.disabled=false;adminRetry.textContent="Повторить";});return;}
    const extraTab=event.target.closest("[data-extra-tab]");
    if(extraTab){
      const root=$("#adminExtras");
      root.querySelectorAll("[data-extra-panel]").forEach(panel=>panel.hidden=panel.dataset.extraPanel!==extraTab.dataset.extraTab);
      root.querySelectorAll("[data-extra-tab]").forEach(button=>button.classList.toggle("active",button===extraTab));
      return;
    }
    const sponsorPaid=event.target.closest("[data-sponsor-paid]");
    if(sponsorPaid){const paid=sponsorPaid.dataset.paid;if(confirm(paid==="paid"?"Отметить сумму как оплаченную?":"Снять отметку об оплате?"))request("/admin/sponsors/"+sponsorPaid.dataset.sponsorPaid,{method:"PATCH",body:JSON.stringify({payment_status:paid})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const sponsorDelete=event.target.closest("[data-sponsor-delete]");
    if(sponsorDelete){if(confirm("Удалить кампанию вместе со статистикой?"))request("/admin/sponsors/"+sponsorDelete.dataset.sponsorDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const sponsorToggle=event.target.closest("[data-sponsor-toggle]");
    if(sponsorToggle){request("/admin/sponsors/"+sponsorToggle.dataset.sponsorToggle,{method:"PATCH",body:JSON.stringify({active:sponsorToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const statusButton=event.target.closest("[data-app-status]");
    if(statusButton){request("/admin/apps/"+statusButton.dataset.appStatus,{method:"PATCH",body:JSON.stringify({status:statusButton.dataset.status})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const editApp=event.target.closest("[data-app-edit]");
    if(editApp){openModal(`<h2>Редактировать приложение</h2><form id="editAppForm" data-app-id="${editApp.dataset.appEdit}">
      <label>Название<input name="title" value="${escapeHTML(editApp.dataset.title)}" required maxlength="100"></label>
      <label>Описание<textarea name="description" maxlength="5000">${escapeHTML(editApp.dataset.description)}</textarea></label>
      <label>Категория<select name="category">${(state.categories||[]).map(c=>`<option value="${escapeHTML(c.slug)}" ${c.slug===editApp.dataset.category?"selected":""}>${escapeHTML(c.title)}</option>`).join("")}</select></label>
      <label>Разработчик<input name="developer" value="${escapeHTML(editApp.dataset.developer)}" maxlength="120"></label>
      <p>Версия APK изменяется через «Обновить APK».</p>
      <label>Новая иконка<input name="icon" type="file" accept="image/png,image/jpeg,image/webp"></label>
      <label>Новый баннер<input name="banner" type="file" accept="image/png,image/jpeg,image/webp"></label>
      <label>Добавить скриншоты<input name="screenshots" type="file" accept="image/png,image/jpeg,image/webp" multiple></label>
      <progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden></p>
      <button class="primary-button full-button">Сохранить изменения</button></form>`);return;}
    const categoryEdit=event.target.closest("[data-category-edit]");
    if(categoryEdit){const title=prompt("Название категории",categoryEdit.dataset.title);if(title)request("/admin/categories/"+categoryEdit.dataset.categoryEdit,{method:"PATCH",body:JSON.stringify({title,icon:categoryEdit.dataset.icon})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const categoryDelete=event.target.closest("[data-category-delete]");
    if(categoryDelete){if(confirm("Удалить категорию?"))request("/admin/categories/"+categoryDelete.dataset.categoryDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const channelDelete=event.target.closest("[data-channel-delete]");
    if(channelDelete){if(confirm("Удалить канал из обязательных?"))request("/admin/channels/"+channelDelete.dataset.channelDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const adEdit=event.target.closest("[data-ad-edit]");
    if(adEdit){
      const localValue=value=>(value||"").replace(" ","T").slice(0,16);
      openModal(`<h2>Редактировать кампанию</h2><form id="editAdForm" data-ad-id="${adEdit.dataset.adEdit}">
        <label>Название<input name="title" value="${escapeHTML(adEdit.dataset.title)}" required></label>
        <label>Тип<select name="kind"><option value="banner">Баннер</option><option value="channel">Telegram-канал</option><option value="task">Задание</option></select></label>
        <label>Изображение URL<input name="creative_url" value="${escapeHTML(adEdit.dataset.creative)}"></label>
        <label>Целевая HTTPS-ссылка<input name="target_url" value="${escapeHTML(adEdit.dataset.target)}" required></label>
        <label>Начало<input name="starts_at" type="datetime-local" value="${escapeHTML(localValue(adEdit.dataset.starts))}" required></label>
        <label>Окончание<input name="ends_at" type="datetime-local" value="${escapeHTML(localValue(adEdit.dataset.ends))}" required></label>
        <label>Приоритет<input name="priority" type="number" value="${adEdit.dataset.priority}"></label>
        <button class="primary-button full-button">Сохранить кампанию</button></form>`);
      const kind=$("#editAdForm select[name=kind]");if(kind)kind.value=adEdit.dataset.kind;return;
    }
    const adDelete=event.target.closest("[data-ad-delete]");
    if(adDelete){if(confirm("Удалить рекламную кампанию?"))request("/admin/ads/"+adDelete.dataset.adDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const notificationToggle=event.target.closest("[data-notification-toggle]");
    if(notificationToggle){request("/admin/notifications/"+notificationToggle.dataset.notificationToggle,{method:"PATCH",body:JSON.stringify({active:notificationToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const updateButton=event.target.closest("[data-app-update]");
    if(updateButton){openModal(`<h2>Обновить APK</h2><form id="updateApkForm" data-app-id="${updateButton.dataset.appUpdate}"><label>Версия<input name="version" required></label><label>Version code<input name="version_code" type="number" min="1" required></label><label>Минимальный Android<input name="min_android"></label><label>Что нового<textarea name="release_notes"></textarea></label><label>APK<input name="apk" type="file" accept=".apk,application/vnd.android.package-archive" required></label><progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden></p><button class="primary-button full-button" type="submit">Загрузить обновление</button></form>`);return;}
    const versionsButton=event.target.closest("[data-app-versions]");
    if(versionsButton){request("/admin/apps/"+versionsButton.dataset.appVersions+"/versions").then(d=>openModal("<h2>История версий</h2>"+(d.versions||[]).map(v=>"<p>v"+escapeHTML(v.version)+" · "+escapeHTML(v.created_at)+"<br>"+escapeHTML(v.release_notes||"")+"</p>").join("") )).catch(e=>toast(e.message));return;}
    const adToggle=event.target.closest("[data-ad-toggle]");
    if(adToggle){request("/admin/ads/"+adToggle.dataset.adToggle,{method:"PATCH",body:JSON.stringify({active:adToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const channelToggle=event.target.closest("[data-channel-toggle]");
    if(channelToggle){request("/admin/channels/"+channelToggle.dataset.channelToggle,{method:"PATCH",body:JSON.stringify({enabled:channelToggle.dataset.enabled==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const userBlock=event.target.closest("[data-user-block]");
    if(userBlock){request("/admin/users/"+userBlock.dataset.userBlock,{method:"PATCH",body:JSON.stringify({blocked:userBlock.dataset.blocked==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const feedbackResolve=event.target.closest("[data-feedback-resolve]");
    if(feedbackResolve){request("/admin/feedback/"+feedbackResolve.dataset.feedbackResolve,{method:"PATCH",body:JSON.stringify({status:"resolved"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const adminTab = event.target.closest("[data-admin-tab]");
    if (adminTab) {
      $$(".admin-tab").forEach(el => el.classList.toggle("active", el === adminTab));
      $$(".admin-panel").forEach(el => el.classList.toggle(
        "active",
        el.id === `adminPanel-${adminTab.dataset.adminTab}`
      ));
    }
  });

  $("#homeSearchForm")?.addEventListener("submit", event => {
    event.preventDefault();
    state.search = $("#homeSearch").value.trim();
    state.category = "all";
    state.pageNumber = 1;
    $("#catalogSearch").value = state.search;
    navigate("catalog");
    renderCatalog();
  });

  $("#catalogSearchForm")?.addEventListener("submit", event => {
    event.preventDefault();
    state.search = $("#catalogSearch").value.trim();
    state.pageNumber = 1;
    renderCatalog();
  });

  $("#catalogSearch")?.addEventListener("input", event => {
    state.search = event.target.value.trim();
    state.pageNumber = 1;
    renderCatalog();
  });

  $("#categoryFilter")?.addEventListener("change", event => {
    state.category = event.target.value || "all";
    state.pageNumber = 1;
    renderCatalog();
  });

  $("#sortFilter")?.addEventListener("change", event => {
    state.sort = event.target.value || "popular";
    renderCatalog();
  });

  $("#loadMoreButton")?.addEventListener("click", () => {
    state.pageNumber++;
    renderCatalog();
  });

  $("#headerAvatar")?.addEventListener("click", () => navigate("profile"));
  $("#detailsBackButton")?.addEventListener("click", () => navigate("catalog"));
  $("#notificationButton")?.addEventListener("click", () => navigate("notifications"));
  $("#modalClose")?.addEventListener("click", closeModal);

  $("#modalOverlay")?.addEventListener("click", event => {
    if (event.target.id === "modalOverlay") closeModal();
  });

  $("#feedbackButton")?.addEventListener("click", sendFeedback);
  $("#contactButton")?.addEventListener("click", () => {
    const username = "Appnest1_bot";
    if (tg?.openTelegramLink) {
      tg.openTelegramLink(`https://t.me/${username}`);
    } else {
      window.open(`https://t.me/${username}`, "_blank");
    }
  });

  $("#historyButton")?.addEventListener("click", () => navigate("history"));
  $("#addAppButton")?.addEventListener("click", adminAddAppForm);

  document.addEventListener("change",event=>{if(event.target.id==="subscriptionMode")request("/admin/subscription-mode",{method:"PUT",body:JSON.stringify({mode:event.target.value})}).catch(e=>toast(e.message));if(event.target.id==="subscriptionsEnabled"){const toggle=event.target;toggle.disabled=true;request("/admin/subscriptions-enabled",{method:"PUT",body:JSON.stringify({enabled:toggle.checked})}).then(()=>toast(toggle.checked?"Проверка подписки включена":"Проверка подписки выключена")).catch(e=>{toggle.checked=!toggle.checked;toast(e.message);}).finally(()=>{toggle.disabled=false;});}});
  $("#languageSelect")?.addEventListener("change", event => {
    setLanguage(event.target.value);
  });

  document.addEventListener("submit", event => {
    if (event.target.id === "addAppForm") {
      event.preventDefault();
      submitApp(event.target);
    }

    const form=event.target;
    if(form.id==="editAppForm"){event.preventDefault();const data=new FormData(form),appId=Number(form.dataset.appId),payload={title:data.get("title"),description:data.get("description"),category:data.get("category"),developer:data.get("developer")},button=form.querySelector("button");button.disabled=true;const status=$("#uploadStatus");if(status)status.hidden=false;(async()=>{if(!form.dataset.metadataSaved){await request("/admin/apps/"+appId,{method:"PATCH",body:JSON.stringify(payload)});form.dataset.metadataSaved="1";}const media=[[data.get("icon"),"icon"],[data.get("banner"),"banner"],...[...(data.getAll("screenshots")||[])].map(file=>[file,"screenshot"])];let next=Number(form.dataset.mediaIndex)||0;for(;next<media.length;next++){const [file,kind]=media[next];if(file instanceof File&&file.size)await uploadFileMultipart(file,kind,{app_id:appId},setUploadProgress);form.dataset.mediaIndex=String(next+1);}closeModal();toast("Изменения сохранены");await loadAdmin();await loadApps();})().catch(e=>{if(status)status.textContent="Ошибка: "+e.message+" · Повторите сохранение — завершённые этапы будут пропущены";button.disabled=false;toast(e.message);});}
    if(form.id==="updateApkForm"){event.preventDefault();const d=new FormData(form),file=d.get("apk"),button=form.querySelector("button");button.disabled=true;const status=$("#uploadStatus");status.hidden=false;uploadFileMultipart(file,"apk",{app_id:Number(form.dataset.appId),version:d.get("version"),version_code:Number(d.get("version_code")),min_android:d.get("min_android"),release_notes:d.get("release_notes")},setUploadProgress).then(()=>{closeModal();toast("Обновление загружено");loadAdmin();loadApps();}).catch(e=>{status.textContent="Ошибка: "+e.message+" · Нажмите повторить";button.disabled=false;button.textContent="Повторить загрузку";toast(e.message);});}
    if(form.id==="categoryForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/categories",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if(form.id==="channelForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/channels",{method:"POST",body:JSON.stringify(d)}).then(data=>{toast(data.message||"Канал добавлен");loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="channelVerifyForm"){event.preventDefault();const button=form.querySelector("button"),result=$("#channelVerifyResult");button.disabled=true;result.textContent="Проверяем права бота…";request("/admin/diagnostics/channel",{method:"POST",body:JSON.stringify({chat_id:new FormData(form).get("chat_id")})}).then(data=>{result.textContent="Канал подключён: "+data.channel.title+" · ID "+data.channel.id+". Обязательная подписка выключена.";toast("Бот подтверждён как администратор");loadAdmin();}).catch(e=>{result.textContent=e.message;toast(e.message);}).finally(()=>{button.disabled=false;});}
    if(form.id==="editAdForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);d.priority=Number(d.priority)||0;request("/admin/ads/"+form.dataset.adId,{method:"PATCH",body:JSON.stringify(d)}).then(()=>{closeModal();loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="sponsorForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.active=!!form.querySelector('[name="active"]').checked;d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);request("/admin/sponsors",{method:"POST",body:JSON.stringify(d)}).then(()=>{toast("Спонсорская кампания создана");loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="adForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);request("/admin/ads",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if(form.id==="notificationForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/notifications",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if (event.target.id === "feedbackForm") {
      event.preventDefault();
      submitFeedback(event.target);
    }
  });

  try {
    state.language = localStorage.getItem("appnest-language") || "ru";
    if ($("#languageSelect")) $("#languageSelect").value = state.language;
  } catch {}

  const translationObserver = new MutationObserver(records=>{for(const record of records){if(record.addedNodes.length) applyTranslations(record.target.nodeType===1?record.target:record.target.parentElement||document);}});
  translationObserver.observe(document.body,{childList:true,subtree:true});

  async function start() {
    await Promise.all([
      loadCategories(),
      loadApps(),
      loadProfileData(),
      loadAds()
    ]);

    renderProfile();
    applyTranslations();
    if(new URLSearchParams(window.location.search).get("admin")==="1"&&state.isAdmin){navigate("admin");window.history.replaceState({}, "", window.location.pathname);}
  }

  start();
})();+Number(x.price_usd||0).toFixed(2)+' · '+escapeHTML(x.status)+' · '+escapeHTML(x.payment_status)+'</small></div><div class="admin-actions">'+(x.status==="pending"?'<button data-plan-action="'+x.id+'" data-status="rejected">Отклонить</button>':"")+(x.payment_status==="unpaid"&&x.status==="pending"?'<button data-plan-payment="'+x.id+'" data-payment="paid">Подтвердить оплату</button>':"")+'</div></article>').join("")||'<p class="admin-empty">Заявок Developer Pro пока нет.</p>';
    const auditRows = (audit.events || []).map(event => '<article class="admin-audit-row"><strong>' + escapeHTML(event.action) + '</strong><span>' + escapeHTML(event.target||"—") + '</span><small>' + escapeHTML(event.created_at||"") + ' · ID ' + escapeHTML(event.actor_id||"") + '</small></article>').join("") || '<p class="admin-empty">Журнал пока пуст.</p>';
    const analytics = $("#adminAnalytics");
    if (analytics) analytics.innerHTML = notice("overview") + (result.overview ? (
      '<div class="admin-metric-grid"><p>Пользователи: <strong>' + (Number(data.users_count)||0) + '</strong></p><p>Опубликовано: <strong>' + (Number(data.apps_count)||0) + '</strong></p><p>Скачивания: <strong>' + (Number(data.downloads_count)||0) + '</strong></p></div><h3>Скачивания по дням</h3><div class="admin-chart">' + dailyBars + '</div><h3>Рекламные кампании</h3>' + campaignRows
    ) : "") + '<h3>Последние действия администратора</h3>' + (failures.audit ? notice("audit") : auditRows);

    let extra = $("#adminExtras");
    if (!extra) {
      extra = document.createElement("section");
      extra.id = "adminExtras";
      extra.className = "admin-extras";
      $("#page-admin").append(extra);
    }
    extra.innerHTML = `
      <div class="admin-section-heading"><span class="eyebrow">WORKSPACE</span><h2>Управление платформой</h2><p>Каждый раздел работает независимо — сбой одного не блокирует остальные.</p></div>
      <div class="admin-tabs admin-extra-tabs">
        <button data-extra-tab="categories">Категории</button><button data-extra-tab="channels">Каналы</button><button data-extra-tab="ads">Реклама</button><button data-extra-tab="sponsors">Спонсоры</button><button data-extra-tab="users">Пользователи</button><button data-extra-tab="notifications">Уведомления</button><button data-extra-tab="audit">Журнал</button><button data-extra-tab="telegram">Telegram</button>
      </div>
      <section data-extra-panel="categories"><h3>Категории</h3>${notice("categories")}<form id="categoryForm"><input name="slug" placeholder="slug" required><input name="title" placeholder="Название" required><input name="icon" placeholder="Иконка"><button>Добавить</button></form><div>${(categories.categories||[]).map(c=>`<article class="admin-data-row"><strong>${escapeHTML(c.title)} <small>(${escapeHTML(c.slug)})</small></strong><div class="admin-actions"><button data-category-edit="${c.id}" data-title="${escapeHTML(c.title)}" data-icon="${escapeHTML(c.icon||"")}">Изменить</button><button data-category-delete="${c.id}">Удалить</button></div></article>`).join("") || (failures.categories ? "" : '<p class="admin-empty">Категорий пока нет.</p>')}</div></section>
      <section data-extra-panel="channels" hidden><h3>Обязательные каналы</h3>${notice("overview")}<form id="channelForm"><input name="chat_id" placeholder="@channel или -100…" required><input name="title" placeholder="Название" required><input name="invite_url" placeholder="https://t.me/..." required><button>Добавить канал</button></form><label>Условие подписки<select id="subscriptionMode"><option value="all">На все каналы</option><option value="any">На любой канал</option></select></label><label class="setting-row"><input id="subscriptionsEnabled" type="checkbox"> Требовать подписку при скачивании</label><div>${(data.channels||[]).map(c=>`<article class="admin-data-row"><strong>${escapeHTML(c.title)} <small>· ${c.enabled?"включён":"выключен"}</small></strong><div class="admin-actions"><button data-channel-toggle="${c.id}" data-enabled="${c.enabled?0:1}">${c.enabled?"Отключить":"Включить"}</button><button data-channel-delete="${c.id}">Удалить</button></div></article>`).join("") || (failures.overview ? "" : '<p class="admin-empty">Каналы не добавлены.</p>')}</div></section>
      <section data-extra-panel="ads" hidden><h3>Рекламная кампания</h3><form id="adForm"><input name="title" placeholder="Название кампании" required><select name="kind"><option value="banner">Баннер</option><option value="channel">Telegram-канал</option><option value="task">Задание</option></select><input name="creative_url" placeholder="URL изображения (необязательно)"><input name="target_url" placeholder="HTTPS ссылка" required><label>Начало<input name="starts_at" type="datetime-local" required></label><label>Окончание<input name="ends_at" type="datetime-local" required></label><button>Создать кампанию</button></form><p>Частота: не более 3 показов одного объявления пользователю в день.</p>${notice("overview")}</section>
      <section data-extra-panel="sponsors" hidden>
        <h3>Спонсорские кампании</h3>
        <p>Оплата за подтверждённого нового подписчика или фиксированное размещение. Бот должен быть администратором канала с правом приглашать пользователей.</p>
        <form id="sponsorForm">
          <label>Компания / спонсор<input name="sponsor_name" maxlength="120" required></label>
          <label>Заголовок предложения<input name="title" maxlength="120" required></label>
          <label>Описание<textarea name="description" maxlength="1000"></textarea></label>
          <label>Telegram-канал (@username или -100…)<input name="channel_id" required></label>
          <label>Ссылка на канал<input name="target_url" type="url" required placeholder="https://t.me/channel"></label>
          <label>Логотип URL<input name="creative_url" type="url"></label>
          <label>Модель оплаты<select name="pricing_model"><option value="cpa">За активного подписчика</option><option value="fixed">Фиксированная цена</option></select></label>
          <label>Цена за подписчика (USD)<input name="price_per_subscriber" type="number" min="0" step="0.01" value="0"></label>
          <label>Фиксированная цена (USD)<input name="fixed_price" type="number" min="0" step="0.01" value="0"></label>
          <label>Цель подписчиков (0 = без лимита)<input name="subscriber_goal" type="number" min="0" value="0"></label>
          <label>Начало<input name="starts_at" type="datetime-local" required></label>
          <label>Окончание<input name="ends_at" type="datetime-local" required></label>
          <label class="setting-row"><input name="active" type="checkbox"> Запустить сразу</label>
          <button class="primary-button full-button">Создать кампанию</button>
        </form>
        <hr><h3>Учёт подписок Telegram</h3>
        <p>Добавь <code>SPONSOR_WEBHOOK_SECRET</code> в Cloudflare Worker Secrets. Если у бота уже есть другой webhook, APPNEST не заменит его автоматически.</p>
        <p>Состояние: <strong>${sponsors.webhook?.sponsor_endpoint_active?"подключён":(sponsors.webhook?.url?"уже занят другим webhook":"не подключён")}</strong></p>
        <button type="button" class="secondary-button" id="setupSponsorWebhook">Подключить учёт подписок</button><div id="sponsorWebhookStatus" role="status"></div>
        <h3>Кампании</h3>${sponsorRows}
      </section>
      <section data-extra-panel="users" hidden><h3>Пользователи</h3>${notice("users")}${(users.users||[]).map(u=>`<article class="admin-data-row"><div><strong>${escapeHTML(u.first_name)} @${escapeHTML(u.username||"")}</strong><small>${escapeHTML(u.telegram_id)} · ${u.is_blocked?"заблокирован":"активен"}</small></div><button data-user-block="${escapeHTML(u.telegram_id)}" data-blocked="${u.is_blocked?0:1}">${u.is_blocked?"Разблокировать":"Заблокировать"}</button></article>`).join("") || (failures.users ? "" : '<p class="admin-empty">Пользователей пока нет.</p>')}</section>
      <section data-extra-panel="notifications" hidden><h3>Уведомления</h3>${notice("notifications")}<form id="notificationForm"><input name="title" placeholder="Заголовок" required><textarea name="message" placeholder="Сообщение" required></textarea><button>Опубликовать</button></form><h3>Опубликованные уведомления</h3>${(notifications.notifications||[]).map(n=>`<article class="admin-data-row"><strong>${escapeHTML(n.title)} <small>· ${n.active?"активно":"скрыто"}</small></strong><button data-notification-toggle="${n.id}" data-active="${n.active?0:1}">${n.active?"Скрыть":"Показать"}</button></article>`).join("") || (failures.notifications ? "" : '<p class="admin-empty">Уведомлений пока нет.</p>')}</section>
      <section data-extra-panel="audit" hidden><h3>Журнал действий</h3>${notice("audit")}${auditRows}</section>
      <section data-extra-panel="telegram" hidden><h3>Подключение Telegram</h3><p>Установить кнопку запуска APPNEST в меню бота.</p><button class="primary-button" id="telegramMenuButton" type="button">Установить кнопку «Открыть APPNEST»</button><hr><h3>Проверка канала</h3><p>Добавь бота администратором канала. Обязательная подписка останется выключенной до твоего решения.</p><form id="channelVerifyForm"><input name="chat_id" placeholder="@username или ссылка на канал" required><button class="secondary-button">Проверить и подключить канал</button></form><div id="channelVerifyResult"></div><hr><h3>Диагностика APPNEST</h3><button type="button" class="secondary-button" id="runDiagnostics">Проверить API, D1, R2 и Telegram</button><div id="diagnosticsResult"></div><hr><h3>Резервный доступ администратора</h3><p>Одноразовые коды для входа, если Telegram и обычный вход недоступны.</p><button type="button" class="secondary-button" id="generateRecoveryCodes">Создать 8 резервных кодов</button><button type="button" class="secondary-button" id="revokeRecoveryCodes">Отозвать все коды</button></section>`;
    const modeSelect = $("#subscriptionMode");
    if (modeSelect) modeSelect.value = data.subscription_mode || "all";
    const subscriptionsToggle = $("#subscriptionsEnabled");
    if (subscriptionsToggle) subscriptionsToggle.checked = subscriptionSetting.enabled === true;
    $("#adminAppsList")?.querySelectorAll(".admin-actions button").forEach(button => button.classList.add("secondary-button"));
    if (Object.keys(failures).length) {
      const count = Object.keys(failures).length;
      toast("Админка открыта. Не загрузилось разделов: " + count);
    }
  }

  function adminAddAppForm() {
    if (!state.isAdmin) return;

    openModal(`
      <h2>Добавить приложение</h2>
      <form id="addAppForm">
        <label>Название<input name="title" required maxlength="100"></label>
        <label>Описание<textarea name="description" required maxlength="5000"></textarea></label>
        <label>Разработчик<input name="developer" maxlength="120"></label>
        <label>Категория<select name="category">${(state.categories?.length?state.categories:[{slug:"productivity",title:"Продуктивность"},{slug:"games",title:"Игры"},{slug:"tools",title:"Инструменты"},{slug:"other",title:"Другое"}]).map(c=>`<option value="${escapeHTML(c.slug)}">${escapeHTML(c.title)}</option>`).join("")}</select></label>
        <label>Версия<input name="version" placeholder="1.0.0" required></label>
        <label>Version code<input name="version_code" type="number" min="1" required></label>
        <label>Минимальный Android<input name="min_android" placeholder="8.0"></label>
        <label>Описание обновления<textarea name="release_notes" maxlength="2000"></textarea></label>
        <label>APK-файл<input name="apk" type="file" accept=".apk,application/vnd.android.package-archive" required></label>
        <label>Иконка<input name="icon" type="file" accept="image/png,image/jpeg,image/webp"></label>
        <label>Баннер<input name="banner" type="file" accept="image/png,image/jpeg,image/webp"></label>
        <label>Скриншоты<input name="screenshots" type="file" accept="image/png,image/jpeg,image/webp" multiple></label>
        <progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden>Подготовка загрузки</p>
        <button class="primary-button full-button" type="submit">Загрузить и опубликовать</button>
      </form>
    `);
  }

  async function submitApp(form) {
    const data=new FormData(form),apk=data.get("apk"),icon=data.get("icon"),banner=data.get("banner"),screens=[...(data.getAll("screenshots")||[])].filter(x=>x instanceof File&&x.size);
    const button=form.querySelector('button[type="submit"]');if(button)button.disabled=true;
    const status=$("#uploadStatus");if(status)status.hidden=false;
    try{
      if(!form.dataset.appId){
        if(!(apk instanceof File)||!apk.size)throw new Error("Выберите APK-файл");
        const result=await uploadFileMultipart(apk,"apk",{version:data.get("version"),version_code:Number(data.get("version_code")),min_android:data.get("min_android"),release_notes:data.get("release_notes"),metadata:{title:data.get("title"),description:data.get("description"),developer:data.get("developer"),category:data.get("category")}},setUploadProgress);
        form.dataset.appId=String(result.app_id);
      }
      const appId=Number(form.dataset.appId);
      const media=[[icon,"icon"],[banner,"banner"],...screens.map(file=>[file,"screenshot"])];
      let next=Number(form.dataset.mediaIndex)||0;
      for(;next<media.length;next++){
        const [file,kind]=media[next];
        if(file instanceof File&&file.size)await uploadFileMultipart(file,kind,{app_id:appId},setUploadProgress);
        form.dataset.mediaIndex=String(next+1);
      }
      if(!form.dataset.published){
        await request("/admin/apps/"+appId,{method:"PATCH",body:JSON.stringify({status:"published"})});
        form.dataset.published="1";
      }
      closeModal();toast("Приложение загружено и опубликовано");
      await loadApps();await loadAdmin();
    }catch(error){
      if(status)status.textContent="Ошибка: "+error.message+" · Повторите загрузку — завершённые этапы будут пропущены";
      if(button){button.disabled=false;button.textContent="Повторить загрузку";}
      toast(error.message||"Ошибка загрузки");
    }
  }

  async function sendFeedback() {
    openModal(`
      <h2>Обратная связь</h2>
      <form id="feedbackForm">
        <label>Сообщение
          <textarea name="message" required maxlength="2000"
            placeholder="Опишите проблему или предложение..."></textarea>
        </label>
        <button class="primary-button full-button" type="submit">Отправить</button>
      </form>
    `);
  }

  async function submitFeedback(form) {
    const message = new FormData(form).get("message")?.toString().trim();
    if (!message) return;

    try {
      await request("/feedback", {
        method: "POST",
        body: JSON.stringify({ message })
      });
      closeModal();
      toast("Сообщение отправлено");
    } catch (error) {
      toast(error.message || "Не удалось отправить сообщение");
    }
  }

  const translations = {
    tj: {
      "Главная":"Асосӣ","Каталог":"Феҳрист","Избранное":"Маҳбубҳо","Профиль":"Профил",
      "Открой что-то":"Чизи навро","новое.":"кашф кун.","Лучшие приложения в одном месте.":"Барномаҳои беҳтарин дар як ҷо.",
      "Найти приложение...":"Барномаро ҷустуҷӯ кунед...","Найти":"Ҷустуҷӯ","Категории":"Категорияҳо",
      "Все":"Ҳама","Популярное":"Машҳур","Недавно добавлены":"Ба наздикӣ илова шуд",
      "Продуктивность":"Самаранокӣ","Игры":"Бозиҳо","Инструменты":"Асбобҳо","Другое":"Дигар",
      "Исследуй приложения и находи полезные инструменты.":"Барномаҳоро омӯзед ва воситаҳои муфидро пайдо кунед.",
      "Название или описание...":"Ном ё тавсиф...","Все категории":"Ҳамаи категорияҳо",
      "Сначала новые":"Аввал навҳо","Популярные":"Машҳур","По названию":"Аз рӯи ном",
      "Ничего не найдено":"Ҳеҷ чиз ёфт нашуд","Пока здесь пусто":"Ҳоло холӣ аст",
      "Открыть каталог":"Кушодани феҳрист","Язык приложения":"Забони барнома",
      "Выбери удобный язык":"Забони мувофиқро интихоб кунед","История скачиваний":"Таърихи боргириҳо",
      "Обратная связь":"Алоқа","Связаться с нами":"Бо мо тамос гиред",
      "Открыть панель управления":"Кушодани панели идоракунӣ","Уведомления":"Огоҳиномаҳо",
      "Загрузки":"Боргириҳо","Назад":"Бозгашт","Пока нет уведомлений":"Ҳоло огоҳинома нест",
      "Администрирование":"Идоракунӣ","Добавить приложение":"Иловаи барнома","Отзывы":"Шарҳҳо",
      "Статистика":"Омор","Приложения":"Барномаҳо","Пользователи":"Истифодабарандагон",
      "Скачивания":"Боргириҳо","Настройки":"Танзимот","Избранное.":"Маҳбубҳо.",
      "Подготавливаем APPNEST":"APPNEST омода шуда истодааст","Приложения, которые ты сохранил.":"Барномаҳое, ки нигоҳ доштаед.",
      "Пока здесь пусто":"Ҳоло ин ҷо холӣ аст","Добавляй приложения в избранное, чтобы быстро находить их.":"Барномаҳоро ба маҳбубҳо илова кунед, то зуд пайдо кунед.",
      "Пользователь":"Истифодабаранда","APPNEST MEMBER":"УЗВИ APPNEST","Твои последние загрузки":"Боргириҳои охирини шумо",
      "Сообщить о проблеме или предложить идею":"Дар бораи мушкилот хабар диҳед ё пешниҳод фиристед",
      "Управление каталогом и платформой.":"Идоракунии феҳрист ва платформа.","Здесь появятся приложения, которые ты скачивал.":"Барномаҳои боркардаи шумо дар ин ҷо пайдо мешаванд.",
      "Важные новости и обновления появятся здесь.":"Хабарҳо ва навсозиҳои муҳим дар ин ҷо пайдо мешаванд.",
      "Административная панель APPNEST.":"Панели идоракунии APPNEST.","Скачать приложение":"Боргирии барнома",
      "В избранное":"Ба маҳбубҳо","Убрать из избранного":"Аз маҳбубҳо хориҷ кардан","Версия:":"Версия:","Размер:":"Андоза:",
      "Что нового":"Чӣ нав аст","История версий":"Таърихи версияҳо","Подписка на каналы":"Обуна ба каналҳо",
      "Открыть канал":"Кушодани канал","Проверить снова":"Боз санҷидан","Реклама":"Реклама",
      "Добавить приложение":"Илова кардани барнома","Опубликовать":"Нашр кардан","Загрузить обновление":"Бор кардани навсозӣ",
      "Обновить APK":"Нав кардани APK","Архив":"Бойгонӣ","Изменить":"Тағйир додан","Версии":"Версияҳо",
      "Категории":"Категорияҳо","Каналы":"Каналҳо","Пользователи":"Истифодабарандагон","Уведомления":"Огоҳиномаҳо",
      "На все каналы":"Ба ҳамаи каналҳо","На любой канал":"Ба яке аз каналҳо","Добавить канал":"Илова кардани канал",
      "Новое уведомление":"Огоҳиномаи нав","Опубликованные уведомления":"Огоҳиномаҳои нашршуда",
      "Заблокировать":"Маҳкам кардан","Разблокировать":"Кушодани дастрасӣ","Выключить":"Хомӯш кардан","Включить":"Фаъол кардан",
      "Удалить":"Нест кардан","Закрыть":"Пӯшидан","Сохранить":"Нигоҳ доштан","Начало":"Оғоз","Окончание":"Анҷом",
      "Кампании":"Маъракаҳо","Последние действия администратора":"Амалҳои охирини маъмур",
      "Скачивания по дням":"Боргириҳо аз рӯи рӯз","Пока нет данных о скачиваниях.":"Ҳоло маълумоти боргирӣ нест.","Журнал действий":"Сабти амалҳо",
      "Редактировать кампанию":"Тағйири маърака","Баннер":"Баннер","Telegram-канал":"Канали Telegram","Задание":"Вазифа",
      "Изображение URL":"Суроғаи тасвир","Целевая HTTPS-ссылка":"Пайванди HTTPS","Приоритет":"Афзалият",
      "Сохранить кампанию":"Нигоҳ доштани маърака","Редактировать приложение":"Тағйири барнома",
      "Новая иконка":"Нишонаи нав","Новый баннер":"Баннери нав","Добавить скриншоты":"Илова кардани аксҳои экран",
      "Сохранить изменения":"Нигоҳ доштани тағйирот","Версия APK изменяется через «Обновить APK».":"Версияи APK тавассути «Нав кардани APK» иваз мешавад.",
      "Приложение загружено и опубликовано":"Барнома бор ва нашр шуд","Обновление загружено":"Навсозӣ бор шуд",
      "Изменения сохранены":"Тағйирот нигоҳ дошта шуд","Сообщение отправлено":"Паём фиристода шуд",
      "Проверьте сеть и нажмите «Повторить»":"Шабакаро санҷед ва «Такрор» -ро пахш кунед",
      "Повторите загрузку — завершённые этапы будут пропущены":"Боргириро такрор кунед — марҳилаҳои анҷомшуда гузаронида мешаванд",
      "Не удалось скачать приложение":"Боргирии барнома муяссар нашуд","Ошибка сервера":"Хатои сервер",
      "Частота: не более 3 показов одного объявления пользователю в день.":"Басомад: як эълон барои ҳар корбар дар як рӯз на бештар аз 3 маротиба нишон дода мешавад.",
      "Пока приложений нет.":"Ҳоло барнома нест.",
      "Не удалось загрузить каталог. Проверьте подключение и повторите попытку.":"Феҳристро бор кардан нашуд. Пайвастро санҷед ва дубора кӯшиш кунед.",
      "Приложение не найдено":"Барнома ёфт нашуд","Не удалось изменить избранное":"Маҳбубҳоро тағйир додан нашуд",
      "Ошибка части":"Хатои қисми файл","Сетевая ошибка при загрузке части":"Ҳангоми бор кардани қисми файл хатои шабака",
      "Загрузка отменена":"Боргирӣ бекор карда шуд","Не удалось загрузить часть":"Қисми файл бор карда нашуд",
      "подпишитесь":"обуна шавед","Обязательные каналы":"Каналҳои ҳатмӣ","Условие подписки":"Шарти обуна",
      "активен":"фаъол","скрыто":"пинҳон","включён":"фаъол","выключен":"ғайрифаъол",
      "Отключить":"Хомӯш кардан","Скрыть":"Пинҳон кардан","Показать":"Намоиш додан",
      "Рекламная кампания":"Маъракаи рекламавӣ","Новое уведомление":"Огоҳиномаи нав",
      "Не удалось загрузить панель:":"Панелро бор кардан нашуд:",
      "Описание обновления":"Тавсифи навсозӣ","Загрузить и опубликовать":"Бор кардан ва нашр намудан",
      "Выберите APK-файл":"Файли APK-ро интихоб кунед","Опишите проблему или предложение...":"Мушкилот ё пешниҳоди худро тавсиф кунед...",
      "Язык изменён":"Забон иваз шуд","Не удалось скачать приложение":"Боргирии барнома муяссар нашуд",
      "Приложение загружено и опубликовано":"Барнома бор ва нашр шуд","Сообщение отправлено":"Паём фиристода шуд",

      "Название":"Ном","Описание":"Тавсиф","Разработчик":"Таҳиягар","Категория":"Категория","Версия":"Версия","Размер":"Андоза","Минимальный Android":"Android-и ҳадди ақал","Что нового":"Чӣ нав аст","APK-файл":"Файли APK","Иконка":"Нишона","Баннер":"Баннер","Скриншоты":"Суратҳои экран","Обновить APK":"Нав кардани APK","Загрузить обновление":"Бор кардани навсозӣ","Проверить снова":"Боз санҷидан","Начало":"Оғоз","Окончание":"Анҷом"
    },
    en: {
      "Главная":"Home","Каталог":"Catalog","Избранное":"Favorites","Профиль":"Profile",
      "Открой что-то":"Discover something","новое.":"new.","Лучшие приложения в одном месте.":"The best apps in one place.",
      "Найти приложение...":"Search apps...","Найти":"Search","Категории":"Categories",
      "Все":"All","Популярное":"Popular","Недавно добавлены":"Recently added",
      "Продуктивность":"Productivity","Игры":"Games","Инструменты":"Tools","Другое":"Other",
      "Исследуй приложения и находи полезные инструменты.":"Explore apps and find useful tools.",
      "Название или описание...":"Name or description...","Все категории":"All categories",
      "Сначала новые":"Newest first","Популярные":"Popular","По названию":"By name",
      "Ничего не найдено":"Nothing found","Пока здесь пусто":"Nothing here yet",
      "Открыть каталог":"Open catalog","Язык приложения":"App language",
      "Выбери удобный язык":"Choose your preferred language","История скачиваний":"Download history",
      "Обратная связь":"Feedback","Связаться с нами":"Contact us",
      "Открыть панель управления":"Open admin panel","Уведомления":"Notifications",
      "Загрузки":"Downloads","Назад":"Back","Пока нет уведомлений":"No notifications yet",
      "Администрирование":"Administration","Добавить приложение":"Add app","Отзывы":"Feedback",
      "Статистика":"Analytics","Приложения":"Apps","Пользователи":"Users",
      "Скачивания":"Downloads","Настройки":"Settings","Избранное.":"Favorites.",
      "Подготавливаем APPNEST":"Preparing APPNEST","Приложения, которые ты сохранил.":"Apps you have saved.",
      "Добавляй приложения в избранное, чтобы быстро находить их.":"Save apps to find them quickly.",
      "Пользователь":"User","APPNEST MEMBER":"APPNEST MEMBER","Твои последние загрузки":"Your recent downloads",
      "Сообщить о проблеме или предложить идею":"Report a problem or suggest an idea",
      "Управление каталогом и платформой.":"Manage the catalog and platform.","Здесь появятся приложения, которые ты скачивал.":"Apps you download will appear here.",
      "Важные новости и обновления появятся здесь.":"Important news and updates will appear here.",
      "Административная панель APPNEST.":"APPNEST admin panel.","Скачать приложение":"Download app",
      "В избранное":"Add to favorites","Убрать из избранного":"Remove from favorites","Что нового":"What's new",
      "История версий":"Version history","Подписка на каналы":"Channel subscriptions","Открыть канал":"Open channel",
      "Проверить снова":"Check again","Реклама":"Advertisement","Добавить приложение":"Add app",
      "Опубликовать":"Publish","Загрузить обновление":"Upload update","Обновить APK":"Update APK",
      "Архив":"Archive","Изменить":"Edit","Версии":"Versions","Категории":"Categories","Каналы":"Channels",
      "Пользователи":"Users","Уведомления":"Notifications","На все каналы":"All channels","На любой канал":"Any channel",
      "Добавить канал":"Add channel","Новое уведомление":"New notification","Опубликованные уведомления":"Published notifications",
      "Заблокировать":"Block","Разблокировать":"Unblock","Выключить":"Disable","Включить":"Enable",
      "Удалить":"Delete","Закрыть":"Close","Сохранить":"Save","Название":"Name","Описание":"Description","Разработчик":"Developer","Категория":"Category","Версия":"Version","Размер":"Size","Минимальный Android":"Minimum Android","Что нового":"Release notes","APK-файл":"APK file","Иконка":"Icon","Баннер":"Banner","Скриншоты":"Screenshots"      ,"Кампании":"Campaigns","Последние действия администратора":"Recent administrator activity",
      "Скачивания по дням":"Downloads by day","Пока нет данных о скачиваниях.":"No download data yet.","Журнал действий":"Activity log",
      "Редактировать кампанию":"Edit campaign","Telegram-канал":"Telegram channel","Задание":"Task",
      "Изображение URL":"Creative image URL","Целевая HTTPS-ссылка":"Target HTTPS URL","Приоритет":"Priority",
      "Сохранить кампанию":"Save campaign","Редактировать приложение":"Edit app","Новая иконка":"New icon",
      "Новый баннер":"New banner","Добавить скриншоты":"Add screenshots","Сохранить изменения":"Save changes",
      "Версия APK изменяется через «Обновить APK».":"APK version is changed using “Update APK”.",
      "Приложение загружено и опубликовано":"App uploaded and published","Обновление загружено":"Update uploaded",
      "Изменения сохранены":"Changes saved","Сообщение отправлено":"Message sent",
      "Проверьте сеть и нажмите «Повторить»":"Check your connection and retry",
      "Повторите загрузку — завершённые этапы будут пропущены":"Retry the upload; completed stages will be skipped",
      "Не удалось скачать приложение":"Could not download the app","Ошибка сервера":"Server error",
      "Частота: не более 3 показов одного объявления пользователю в день.":"Frequency: each user sees an ad no more than 3 times per day.",
      "Пока приложений нет.":"No apps yet.",
      "Не удалось загрузить каталог. Проверьте подключение и повторите попытку.":"Could not load the catalog. Check your connection and try again.",
      "Приложение не найдено":"App not found","Не удалось изменить избранное":"Could not update favorites",
      "Ошибка части":"Upload part error","Сетевая ошибка при загрузке части":"Network error while uploading a part",
      "Загрузка отменена":"Upload cancelled","Не удалось загрузить часть":"Could not upload part",
      "подпишитесь":"subscribe","Обязательные каналы":"Required channels","Условие подписки":"Subscription requirement",
      "активен":"active","скрыто":"hidden","включён":"enabled","выключен":"disabled",
      "Отключить":"Disable","Скрыть":"Hide","Показать":"Show","Рекламная кампания":"Ad campaign",
      "Новое уведомление":"New notification","Не удалось загрузить панель:":"Could not load admin panel:",
      "Описание обновления":"Release notes","Загрузить и опубликовать":"Upload and publish",
      "Выберите APK-файл":"Choose an APK file","Опишите проблему или предложение...":"Describe a problem or suggestion...",
      "Язык изменён":"Language updated","Не удалось скачать приложение":"Could not download the app",
      "Приложение загружено и опубликовано":"App uploaded and published","Сообщение отправлено":"Message sent"
    }
  };
  function applyTranslations(root=document) {
    const dict=translations[state.language]||{};
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    const nodes=[];while(walker.nextNode())nodes.push(walker.currentNode);
    for(const node of nodes){if(node.__appnestOriginal===undefined)node.__appnestOriginal=node.nodeValue;const original=node.__appnestOriginal,trimmed=original.trim();if(!trimmed)continue;const translated=state.language==="ru"?original:(dict[trimmed]?original.replace(trimmed,dict[trimmed]):original);if(node.nodeValue!==translated)node.nodeValue=translated;}
    root.querySelectorAll?.("input[placeholder],textarea[placeholder]").forEach(el=>{if(!el.dataset.originalPlaceholder)el.dataset.originalPlaceholder=el.getAttribute("placeholder")||"";const original=el.dataset.originalPlaceholder;el.setAttribute("placeholder",state.language==="ru"?original:(dict[original]||original));});
  }
  function setLanguage(language) {
    if(!["ru","tj","en"].includes(language)) return;
    state.language = language;
    try { localStorage.setItem("appnest-language", language); } catch {}
    request("/me",{method:"PATCH",body:JSON.stringify({language})}).catch(error=>toast(error.message));
    document.documentElement.lang=language==="tj"?"tg":language;
    applyTranslations();
    toast(language==="ru"?"Язык изменён":language==="tj"?"Забон иваз шуд":"Language updated");
  }

  document.addEventListener("click", event => {
    if(event.target.closest("#adminRecoveryAccessButton")){
      const code=prompt("Введите одноразовый резервный код главного администратора");
      if(!code)return;
      const button=$("#adminRecoveryAccessButton");
      if(button)button.disabled=true;
      request("/auth/admin-recovery",{method:"POST",body:JSON.stringify({code})})
        .then(async()=>{await loadProfileData();if(state.isAdmin){navigate("admin");window.history.replaceState({},"",window.location.pathname);toast("Вход администратора выполнен");}else{throw new Error("Права администратора не подтверждены");}})
        .catch(error=>toast(error.message||"Не удалось войти в админ-панель"))
        .finally(()=>{if(button)button.disabled=false;});
      return;
    }
    if(event.target.closest("#logoutButton")){logoutAccount();return;}
    const pageButton = event.target.closest("[data-page]");
    if (pageButton) {
      event.preventDefault();
      navigate(pageButton.dataset.page);
      return;
    }

    const sponsorJoin=event.target.closest("[data-sponsor-join]");
    if(sponsorJoin){const popup=window.open("about:blank","_blank");sponsorJoin.disabled=true;request("/sponsors/"+sponsorJoin.dataset.sponsorJoin+"/join",{method:"POST",body:JSON.stringify({})}).then(data=>{if(data.invite_url){if(popup)popup.location.href=data.invite_url;else window.location.href=data.invite_url;}else throw new Error("Не удалось создать ссылку");}).catch(error=>{if(popup)popup.close();toast(error.message||"Не удалось открыть канал");}).finally(()=>{sponsorJoin.disabled=false;});return;}
    const adLink=event.target.closest("[data-ad-click]");
    if(adLink){event.preventDefault();const id=adLink.dataset.adClick;const destination=adLink.href;window.open(destination,"_blank","noopener,noreferrer");request("/ads/"+id+"/click",{method:"POST",body:JSON.stringify({})}).catch(()=>{});return;}

    const openButton = event.target.closest("[data-open-app]");
    if (openButton) {
      openDetails(openButton.dataset.openApp);
      return;
    }

    const favoriteButton = event.target.closest("[data-favorite]");
    if (favoriteButton) {
      toggleFavorite(favoriteButton.dataset.favorite);
      return;
    }

    const retryButton = event.target.closest("[data-retry-download]");
    if (retryButton) { const retryId = retryButton.dataset.retryDownload; closeModal(); downloadApp(retryId); return; }

    const downloadButton = event.target.closest("[data-download]");
    if (downloadButton) {
      downloadApp(downloadButton.dataset.download);
      return;
    }

    const categoryButton = event.target.closest("[data-category]");
    if (categoryButton) {
      state.category = categoryButton.dataset.category;
      state.pageNumber = 1;
      navigate("catalog");
      renderCatalog();
      return;
    }

    const recoveryGenerate=event.target.closest("#generateRecoveryCodes");
    if(recoveryGenerate){
      if(!confirm("Создать новые коды? Все предыдущие перестанут работать."))return;
      recoveryGenerate.disabled=true;
      request("/admin/recovery-codes",{method:"POST",body:JSON.stringify({})}).then(data=>{
        const codes=(data.codes||[]).join("\n");
        openModal("<h2>Резервные коды</h2><p>Сохрани их сейчас. Каждый код одноразовый; повторно показать их нельзя.</p><textarea id=\"recoveryCodesText\" readonly rows=\"10\" style=\"width:100%;font-family:monospace\">"+escapeHTML(codes)+"</textarea><button type=\"button\" class=\"primary-button full-button\" id=\"copyRecoveryCodes\">Скопировать коды</button>");
      }).catch(e=>toast(e.message)).finally(()=>{recoveryGenerate.disabled=false;});return;
    }
    const recoveryRevoke=event.target.closest("#revokeRecoveryCodes");
    if(recoveryRevoke){if(!confirm("Отозвать все резервные коды?"))return;request("/admin/recovery-codes",{method:"DELETE",body:JSON.stringify({})}).then(()=>toast("Резервные коды отозваны")).catch(e=>toast(e.message));return;}
    const copyRecovery=event.target.closest("#copyRecoveryCodes");
    if(copyRecovery){const value=$("#recoveryCodesText")?.value||"";if(navigator.clipboard?.writeText)navigator.clipboard.writeText(value).then(()=>toast("Скопировано")).catch(()=>toast("Скопируй коды вручную"));else toast("Выдели и скопируй коды вручную");return;}
    const runDiagnostics=event.target.closest("#runDiagnostics");
    if(runDiagnostics){runDiagnostics.disabled=true;request("/admin/diagnostics").then(data=>{$("#diagnosticsResult").innerHTML=Object.entries(data.checks||{}).map(([key,item])=>"<p><strong>"+escapeHTML(key)+":</strong> "+escapeHTML(item.status||"unknown")+(item.username?" · @"+escapeHTML(item.username):"")+"</p>").join("");}).catch(e=>$("#diagnosticsResult").textContent=e.message).finally(()=>{runDiagnostics.disabled=false;});return;}
    const telegramMenuButton=event.target.closest("#telegramMenuButton");
    if(telegramMenuButton){
      telegramMenuButton.disabled=true;
      telegramMenuButton.textContent="Подключаем...";
      request("/admin/telegram/menu-button",{method:"POST",body:JSON.stringify({})})
        .then(()=>{telegramMenuButton.textContent="Кнопка подключена";toast("Кнопка Telegram настроена");})
        .catch(error=>{telegramMenuButton.disabled=false;telegramMenuButton.textContent="Повторить подключение";toast(error.message||"Не удалось подключить Telegram");});
      return;
    }
    const adminRetry=event.target.closest("[data-admin-retry]");
    if(adminRetry){adminRetry.disabled=true;adminRetry.textContent="Загружаем...";loadAdmin().finally(()=>{adminRetry.disabled=false;adminRetry.textContent="Повторить";});return;}
    const extraTab=event.target.closest("[data-extra-tab]");
    if(extraTab){
      const root=$("#adminExtras");
      root.querySelectorAll("[data-extra-panel]").forEach(panel=>panel.hidden=panel.dataset.extraPanel!==extraTab.dataset.extraTab);
      root.querySelectorAll("[data-extra-tab]").forEach(button=>button.classList.toggle("active",button===extraTab));
      return;
    }
    const sponsorPaid=event.target.closest("[data-sponsor-paid]");
    if(sponsorPaid){const paid=sponsorPaid.dataset.paid;if(confirm(paid==="paid"?"Отметить сумму как оплаченную?":"Снять отметку об оплате?"))request("/admin/sponsors/"+sponsorPaid.dataset.sponsorPaid,{method:"PATCH",body:JSON.stringify({payment_status:paid})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const sponsorDelete=event.target.closest("[data-sponsor-delete]");
    if(sponsorDelete){if(confirm("Удалить кампанию вместе со статистикой?"))request("/admin/sponsors/"+sponsorDelete.dataset.sponsorDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const sponsorToggle=event.target.closest("[data-sponsor-toggle]");
    if(sponsorToggle){request("/admin/sponsors/"+sponsorToggle.dataset.sponsorToggle,{method:"PATCH",body:JSON.stringify({active:sponsorToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const statusButton=event.target.closest("[data-app-status]");
    if(statusButton){request("/admin/apps/"+statusButton.dataset.appStatus,{method:"PATCH",body:JSON.stringify({status:statusButton.dataset.status})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const editApp=event.target.closest("[data-app-edit]");
    if(editApp){openModal(`<h2>Редактировать приложение</h2><form id="editAppForm" data-app-id="${editApp.dataset.appEdit}">
      <label>Название<input name="title" value="${escapeHTML(editApp.dataset.title)}" required maxlength="100"></label>
      <label>Описание<textarea name="description" maxlength="5000">${escapeHTML(editApp.dataset.description)}</textarea></label>
      <label>Категория<select name="category">${(state.categories||[]).map(c=>`<option value="${escapeHTML(c.slug)}" ${c.slug===editApp.dataset.category?"selected":""}>${escapeHTML(c.title)}</option>`).join("")}</select></label>
      <label>Разработчик<input name="developer" value="${escapeHTML(editApp.dataset.developer)}" maxlength="120"></label>
      <p>Версия APK изменяется через «Обновить APK».</p>
      <label>Новая иконка<input name="icon" type="file" accept="image/png,image/jpeg,image/webp"></label>
      <label>Новый баннер<input name="banner" type="file" accept="image/png,image/jpeg,image/webp"></label>
      <label>Добавить скриншоты<input name="screenshots" type="file" accept="image/png,image/jpeg,image/webp" multiple></label>
      <progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden></p>
      <button class="primary-button full-button">Сохранить изменения</button></form>`);return;}
    const categoryEdit=event.target.closest("[data-category-edit]");
    if(categoryEdit){const title=prompt("Название категории",categoryEdit.dataset.title);if(title)request("/admin/categories/"+categoryEdit.dataset.categoryEdit,{method:"PATCH",body:JSON.stringify({title,icon:categoryEdit.dataset.icon})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const categoryDelete=event.target.closest("[data-category-delete]");
    if(categoryDelete){if(confirm("Удалить категорию?"))request("/admin/categories/"+categoryDelete.dataset.categoryDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const channelDelete=event.target.closest("[data-channel-delete]");
    if(channelDelete){if(confirm("Удалить канал из обязательных?"))request("/admin/channels/"+channelDelete.dataset.channelDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const adEdit=event.target.closest("[data-ad-edit]");
    if(adEdit){
      const localValue=value=>(value||"").replace(" ","T").slice(0,16);
      openModal(`<h2>Редактировать кампанию</h2><form id="editAdForm" data-ad-id="${adEdit.dataset.adEdit}">
        <label>Название<input name="title" value="${escapeHTML(adEdit.dataset.title)}" required></label>
        <label>Тип<select name="kind"><option value="banner">Баннер</option><option value="channel">Telegram-канал</option><option value="task">Задание</option></select></label>
        <label>Изображение URL<input name="creative_url" value="${escapeHTML(adEdit.dataset.creative)}"></label>
        <label>Целевая HTTPS-ссылка<input name="target_url" value="${escapeHTML(adEdit.dataset.target)}" required></label>
        <label>Начало<input name="starts_at" type="datetime-local" value="${escapeHTML(localValue(adEdit.dataset.starts))}" required></label>
        <label>Окончание<input name="ends_at" type="datetime-local" value="${escapeHTML(localValue(adEdit.dataset.ends))}" required></label>
        <label>Приоритет<input name="priority" type="number" value="${adEdit.dataset.priority}"></label>
        <button class="primary-button full-button">Сохранить кампанию</button></form>`);
      const kind=$("#editAdForm select[name=kind]");if(kind)kind.value=adEdit.dataset.kind;return;
    }
    const adDelete=event.target.closest("[data-ad-delete]");
    if(adDelete){if(confirm("Удалить рекламную кампанию?"))request("/admin/ads/"+adDelete.dataset.adDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const notificationToggle=event.target.closest("[data-notification-toggle]");
    if(notificationToggle){request("/admin/notifications/"+notificationToggle.dataset.notificationToggle,{method:"PATCH",body:JSON.stringify({active:notificationToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const updateButton=event.target.closest("[data-app-update]");
    if(updateButton){openModal(`<h2>Обновить APK</h2><form id="updateApkForm" data-app-id="${updateButton.dataset.appUpdate}"><label>Версия<input name="version" required></label><label>Version code<input name="version_code" type="number" min="1" required></label><label>Минимальный Android<input name="min_android"></label><label>Что нового<textarea name="release_notes"></textarea></label><label>APK<input name="apk" type="file" accept=".apk,application/vnd.android.package-archive" required></label><progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden></p><button class="primary-button full-button" type="submit">Загрузить обновление</button></form>`);return;}
    const versionsButton=event.target.closest("[data-app-versions]");
    if(versionsButton){request("/admin/apps/"+versionsButton.dataset.appVersions+"/versions").then(d=>openModal("<h2>История версий</h2>"+(d.versions||[]).map(v=>"<p>v"+escapeHTML(v.version)+" · "+escapeHTML(v.created_at)+"<br>"+escapeHTML(v.release_notes||"")+"</p>").join("") )).catch(e=>toast(e.message));return;}
    const adToggle=event.target.closest("[data-ad-toggle]");
    if(adToggle){request("/admin/ads/"+adToggle.dataset.adToggle,{method:"PATCH",body:JSON.stringify({active:adToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const channelToggle=event.target.closest("[data-channel-toggle]");
    if(channelToggle){request("/admin/channels/"+channelToggle.dataset.channelToggle,{method:"PATCH",body:JSON.stringify({enabled:channelToggle.dataset.enabled==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const userBlock=event.target.closest("[data-user-block]");
    if(userBlock){request("/admin/users/"+userBlock.dataset.userBlock,{method:"PATCH",body:JSON.stringify({blocked:userBlock.dataset.blocked==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const feedbackResolve=event.target.closest("[data-feedback-resolve]");
    if(feedbackResolve){request("/admin/feedback/"+feedbackResolve.dataset.feedbackResolve,{method:"PATCH",body:JSON.stringify({status:"resolved"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const adminTab = event.target.closest("[data-admin-tab]");
    if (adminTab) {
      $$(".admin-tab").forEach(el => el.classList.toggle("active", el === adminTab));
      $$(".admin-panel").forEach(el => el.classList.toggle(
        "active",
        el.id === `adminPanel-${adminTab.dataset.adminTab}`
      ));
    }
  });

  $("#homeSearchForm")?.addEventListener("submit", event => {
    event.preventDefault();
    state.search = $("#homeSearch").value.trim();
    state.category = "all";
    state.pageNumber = 1;
    $("#catalogSearch").value = state.search;
    navigate("catalog");
    renderCatalog();
  });

  $("#catalogSearchForm")?.addEventListener("submit", event => {
    event.preventDefault();
    state.search = $("#catalogSearch").value.trim();
    state.pageNumber = 1;
    renderCatalog();
  });

  $("#catalogSearch")?.addEventListener("input", event => {
    state.search = event.target.value.trim();
    state.pageNumber = 1;
    renderCatalog();
  });

  $("#categoryFilter")?.addEventListener("change", event => {
    state.category = event.target.value || "all";
    state.pageNumber = 1;
    renderCatalog();
  });

  $("#sortFilter")?.addEventListener("change", event => {
    state.sort = event.target.value || "popular";
    renderCatalog();
  });

  $("#loadMoreButton")?.addEventListener("click", () => {
    state.pageNumber++;
    renderCatalog();
  });

  $("#headerAvatar")?.addEventListener("click", () => navigate("profile"));
  $("#detailsBackButton")?.addEventListener("click", () => navigate("catalog"));
  $("#notificationButton")?.addEventListener("click", () => navigate("notifications"));
  $("#modalClose")?.addEventListener("click", closeModal);

  $("#modalOverlay")?.addEventListener("click", event => {
    if (event.target.id === "modalOverlay") closeModal();
  });

  $("#feedbackButton")?.addEventListener("click", sendFeedback);
  $("#contactButton")?.addEventListener("click", () => {
    const username = "Appnest1_bot";
    if (tg?.openTelegramLink) {
      tg.openTelegramLink(`https://t.me/${username}`);
    } else {
      window.open(`https://t.me/${username}`, "_blank");
    }
  });

  $("#historyButton")?.addEventListener("click", () => navigate("history"));
  $("#addAppButton")?.addEventListener("click", adminAddAppForm);

  document.addEventListener("change",event=>{if(event.target.id==="subscriptionMode")request("/admin/subscription-mode",{method:"PUT",body:JSON.stringify({mode:event.target.value})}).catch(e=>toast(e.message));if(event.target.id==="subscriptionsEnabled"){const toggle=event.target;toggle.disabled=true;request("/admin/subscriptions-enabled",{method:"PUT",body:JSON.stringify({enabled:toggle.checked})}).then(()=>toast(toggle.checked?"Проверка подписки включена":"Проверка подписки выключена")).catch(e=>{toggle.checked=!toggle.checked;toast(e.message);}).finally(()=>{toggle.disabled=false;});}});
  $("#languageSelect")?.addEventListener("change", event => {
    setLanguage(event.target.value);
  });

  document.addEventListener("submit", event => {
    if (event.target.id === "addAppForm") {
      event.preventDefault();
      submitApp(event.target);
    }

    const form=event.target;
    if(form.id==="editAppForm"){event.preventDefault();const data=new FormData(form),appId=Number(form.dataset.appId),payload={title:data.get("title"),description:data.get("description"),category:data.get("category"),developer:data.get("developer")},button=form.querySelector("button");button.disabled=true;const status=$("#uploadStatus");if(status)status.hidden=false;(async()=>{if(!form.dataset.metadataSaved){await request("/admin/apps/"+appId,{method:"PATCH",body:JSON.stringify(payload)});form.dataset.metadataSaved="1";}const media=[[data.get("icon"),"icon"],[data.get("banner"),"banner"],...[...(data.getAll("screenshots")||[])].map(file=>[file,"screenshot"])];let next=Number(form.dataset.mediaIndex)||0;for(;next<media.length;next++){const [file,kind]=media[next];if(file instanceof File&&file.size)await uploadFileMultipart(file,kind,{app_id:appId},setUploadProgress);form.dataset.mediaIndex=String(next+1);}closeModal();toast("Изменения сохранены");await loadAdmin();await loadApps();})().catch(e=>{if(status)status.textContent="Ошибка: "+e.message+" · Повторите сохранение — завершённые этапы будут пропущены";button.disabled=false;toast(e.message);});}
    if(form.id==="updateApkForm"){event.preventDefault();const d=new FormData(form),file=d.get("apk"),button=form.querySelector("button");button.disabled=true;const status=$("#uploadStatus");status.hidden=false;uploadFileMultipart(file,"apk",{app_id:Number(form.dataset.appId),version:d.get("version"),version_code:Number(d.get("version_code")),min_android:d.get("min_android"),release_notes:d.get("release_notes")},setUploadProgress).then(()=>{closeModal();toast("Обновление загружено");loadAdmin();loadApps();}).catch(e=>{status.textContent="Ошибка: "+e.message+" · Нажмите повторить";button.disabled=false;button.textContent="Повторить загрузку";toast(e.message);});}
    if(form.id==="categoryForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/categories",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if(form.id==="channelForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/channels",{method:"POST",body:JSON.stringify(d)}).then(data=>{toast(data.message||"Канал добавлен");loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="channelVerifyForm"){event.preventDefault();const button=form.querySelector("button"),result=$("#channelVerifyResult");button.disabled=true;result.textContent="Проверяем права бота…";request("/admin/diagnostics/channel",{method:"POST",body:JSON.stringify({chat_id:new FormData(form).get("chat_id")})}).then(data=>{result.textContent="Канал подключён: "+data.channel.title+" · ID "+data.channel.id+". Обязательная подписка выключена.";toast("Бот подтверждён как администратор");loadAdmin();}).catch(e=>{result.textContent=e.message;toast(e.message);}).finally(()=>{button.disabled=false;});}
    if(form.id==="editAdForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);d.priority=Number(d.priority)||0;request("/admin/ads/"+form.dataset.adId,{method:"PATCH",body:JSON.stringify(d)}).then(()=>{closeModal();loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="sponsorForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.active=!!form.querySelector('[name="active"]').checked;d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);request("/admin/sponsors",{method:"POST",body:JSON.stringify(d)}).then(()=>{toast("Спонсорская кампания создана");loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="adForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);request("/admin/ads",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if(form.id==="notificationForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/notifications",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if (event.target.id === "feedbackForm") {
      event.preventDefault();
      submitFeedback(event.target);
    }
  });

  try {
    state.language = localStorage.getItem("appnest-language") || "ru";
    if ($("#languageSelect")) $("#languageSelect").value = state.language;
  } catch {}

  const translationObserver = new MutationObserver(records=>{for(const record of records){if(record.addedNodes.length) applyTranslations(record.target.nodeType===1?record.target:record.target.parentElement||document);}});
  translationObserver.observe(document.body,{childList:true,subtree:true});

  async function start() {
    await Promise.all([
      loadCategories(),
      loadApps(),
      loadProfileData(),
      loadAds()
    ]);

    renderProfile();
    applyTranslations();
    if(new URLSearchParams(window.location.search).get("admin")==="1"&&state.isAdmin){navigate("admin");window.history.replaceState({}, "", window.location.pathname);}
  }

  start();
})();+Number(p.price_usd||0).toFixed(2)+' · '+escapeHTML(p.status)+' · '+escapeHTML(p.payment_status)+'</small></article>').join("")||'<p class="admin-empty">Заявок на продвижение пока нет.</p>';
      const planStatus=$("#developerPlanStatus");
      if(planStatus)planStatus.textContent=plans.active?"Developer Pro активен":(plans.plans||[]).length?"Последняя заявка: "+plans.plans[0].status+" / "+plans.plans[0].payment_status:"Тариф пока не подключён";
    }catch(error){
      host.hidden=false;
      const status=$("#developerPlanStatus");
      if(status)status.textContent=error.message||"Не удалось загрузить инструменты разработчика";
    }
  }

  function renderHistory() {
    const element = $("#downloadHistory");
    if (!element) return;

    if (!state.history.length) {
      element.innerHTML = "";
      $("#historyEmpty") && ($("#historyEmpty").hidden = false);
      return;
    }

    $("#historyEmpty") && ($("#historyEmpty").hidden = true);

    element.innerHTML = state.history.map(item => `
      <article class="app-card">
        <div class="app-card-info">
          <h3>${escapeHTML(item.title || "Приложение")}</h3>
          <p>${(item.created_at||item.date) ? new Date(item.created_at||item.date).toLocaleString() : ""}</p>
        </div>
      </article>
    `).join("");
  }

  function renderNotifications() {
    const element = $("#notificationList");
    if (!element) return;

    const items = state.notifications;
    $("#notificationsEmpty") && ($("#notificationsEmpty").hidden = items.length > 0);

    element.innerHTML = items.map(item => `
      <article class="notification-item">
        <h3>${escapeHTML(item.title || "Обновление")}</h3>
        <p>${escapeHTML(item.message || "")}</p>
        <small>${item.created_at ? new Date(item.created_at).toLocaleString() : ""}</small>
      </article>
    `).join("");
  }

  function openModal(content) {
    $("#modalContent").innerHTML = content;
    $("#modalOverlay").hidden = false;
  }

  function closeModal() {
    $("#modalOverlay").hidden = true;
    $("#modalContent").innerHTML = "";
  }

  async function loadAdmin() {
    if (!state.isAdmin) return navigate("home");
    const sectionRequests = [
      ["overview", "/admin/overview"],
      ["categories", "/admin/categories"],
      ["users", "/admin/users"],
      ["notifications", "/admin/notifications"],
      ["feedback", "/admin/feedback"],
      ["audit", "/admin/audit"],
      ["subscription", "/admin/subscriptions-enabled"],
      ["sponsors", "/admin/sponsors"],
      ["promotions", "/admin/promotions"],
      ["developerPlans", "/admin/developer-plans"]
    ];
    const settled = await Promise.allSettled(sectionRequests.map(([, path]) => request(path)));
    const result = Object.fromEntries(sectionRequests.map(([name], index) => [
      name,
      settled[index].status === "fulfilled" ? settled[index].value : null
    ]));
    const failures = Object.fromEntries(sectionRequests.flatMap(([name], index) =>
      settled[index].status === "rejected" ? [[name, settled[index].reason]] : []
    ));
    const notice = name => failures[name]
      ? '<div class="admin-load-error" role="status"><strong>Раздел временно недоступен</strong><span>' +
        escapeHTML(failures[name].status ? "HTTP " + failures[name].status : failures[name].message || "Ошибка сети") +
        '</span><button type="button" data-admin-retry>Повторить</button></div>'
      : "";
    const data = result.overview || {};
    const categories = result.categories || { categories: state.categories || [] };
    const users = result.users || { users: [] };
    const notifications = result.notifications || { notifications: [] };
    const feedback = result.feedback || { feedback: [] };
    const audit = result.audit || { events: [] };
    const sponsors = result.sponsors || { campaigns: [], forwarder: {} };
    const promotions = result.promotions || { promotions: [] };
    const developerPlans = result.developerPlans || { plans: [] };
    const subscriptionSetting = result.subscription || {};
    if (result.categories) {
      state.categories = Array.isArray(categories.categories) ? categories.categories : [];
      renderCategoryControls();
    }
    const setText = (selector, value) => { const el = $(selector); if (el) el.textContent = value; };
    setText("#adminAppsCount", result.overview ? (data.apps_count ?? "0") : "—");
    setText("#adminUsersCount", result.overview ? (data.users_count ?? "0") : "—");
    setText("#adminDownloadsCount", result.overview ? (data.downloads_count ?? "0") : "—");

    const appsList = $("#adminAppsList");
    if (appsList) appsList.innerHTML = notice("overview") || (data.apps || []).map(app => `
      <article class="app-card admin-app-row">
        <div class="app-card-info"><h3>${escapeHTML(app.title)}</h3><p>${escapeHTML(app.category)} · v${escapeHTML(app.version)} · ${escapeHTML(app.status)}</p><small>${Number(app.downloads)||0} скачиваний</small></div>
        <div class="admin-actions">
          <button data-app-status="${app.id}" data-status="${app.status==="published"?"archived":"published"}">${app.status==="published"?"Снять с публикации":"Опубликовать"}</button>
          <button data-app-edit="${app.id}" data-title="${escapeHTML(app.title)}" data-description="${escapeHTML(app.description||"")}" data-developer="${escapeHTML(app.developer||"")}" data-category="${escapeHTML(app.category||"other")}">Изменить</button>
          <button data-app-versions="${app.id}">Версии</button><button data-app-update="${app.id}">Обновить APK</button>
        </div>
      </article>`).join("") || '<div class="admin-empty">Приложений пока нет. Добавьте первое приложение.</div>';

    const feedbackList = $("#adminFeedbackList");
    if (feedbackList) feedbackList.innerHTML = notice("feedback") || (feedback.feedback || []).map(item => `
      <article class="admin-feedback"><p>${escapeHTML(item.message)}</p><small>${escapeHTML(item.created_at||"")} · ${escapeHTML(item.user_id||"")}</small><button data-feedback-resolve="${item.id}">Закрыть обращение</button></article>`).join("") || '<div class="admin-empty">Новых обращений нет.</div>';

    const daily = data.downloads_by_day || [];
    const maxDaily = Math.max(1, ...daily.map(item => Number(item.count) || 0));
    const dailyBars = daily.length ? daily.map(item => {
      const count = Math.max(0, Number(item.count) || 0);
      const width = Math.max(2, Math.round(count / maxDaily * 100));
      const date = new Date(item.day + "T00:00:00");
      const label = Number.isNaN(date.getTime()) ? item.day : date.toLocaleDateString();
      return '<div class="admin-chart-row"><span>' + escapeHTML(label) + '</span><div class="admin-chart-track"><i style="width:' + width + '%"></i></div><strong>' + count + '</strong></div>';
    }).join("") : '<p class="admin-empty">Данных о скачиваниях пока нет.</p>';
    const campaignRows = (data.ads || []).map(ad => '<article class="admin-data-row"><div><strong>' + escapeHTML(ad.title) + '</strong><small>' + (Number(ad.impressions)||0) + ' показов · ' + (Number(ad.clicks)||0) + ' кликов</small></div><div class="admin-actions"><button data-ad-toggle="' + ad.id + '" data-active="' + (ad.active?0:1) + '">' + (ad.active?"Выключить":"Включить") + '</button><button data-ad-edit="' + ad.id + '" data-title="' + escapeHTML(ad.title) + '" data-kind="' + escapeHTML(ad.kind) + '" data-target="' + escapeHTML(ad.target_url) + '" data-creative="' + escapeHTML(ad.creative_url||"") + '" data-starts="' + escapeHTML(ad.starts_at) + '" data-ends="' + escapeHTML(ad.ends_at) + '" data-priority="' + (Number(ad.priority)||0) + '">Изменить</button><button data-ad-delete="' + ad.id + '">Удалить</button></div></article>').join("") || '<p class="admin-empty">Рекламных кампаний пока нет.</p>';
    const sponsorRows = (sponsors.campaigns||[]).map(x=>{
      const active=Number(x.active_subscribers)||0,clicks=Number(x.clicks)||0,views=Number(x.views)||0;
      const amount=x.pricing_model==="cpa"?active*(Number(x.price_per_subscriber)||0):Number(x.fixed_price)||0;
      return `<article class="admin-data-row"><div><strong>${escapeHTML(x.sponsor_name)} — ${escapeHTML(x.title)}</strong><small>${escapeHTML(x.channel_title)} · ${x.active?"активна":"выключена"}</small><small>${views} уникальных просмотров · ${clicks} уникальных переходов · ${active} активных подписчиков · всего привлечено ${Number(x.total_attributed)||0}</small><small>К оплате: ${amount.toFixed(2)} · ${x.payment_status==="paid"?"ОПЛАЧЕНО":"НЕ ОПЛАЧЕНО"}</small></div><div class="admin-actions"><button data-sponsor-paid="${x.id}" data-paid="${x.payment_status==="paid"?"unpaid":"paid"}">${x.payment_status==="paid"?"Снять отметку оплаты":"Отметить оплаченным"}</button><button data-sponsor-toggle="${x.id}" data-active="${x.active?0:1}">${x.active?"Приостановить":"Активировать"}</button><button data-sponsor-delete="${x.id}">Удалить</button></div></article>`;
    }).join("") || '<p class="admin-empty">Пока нет спонсоров. Создай первую кампанию.</p>';
    const promotionRows=(promotions.promotions||[]).map(x=>{
      const label=x.placement==="featured"?"Главная подборка":"Топ категории";
      return '<article class="admin-data-row"><div><strong>'+escapeHTML(x.app_title)+' — '+label+'</strong><small>'+escapeHTML(x.first_name||x.owner_id)+' · '+x.duration_days+' дней ·  (audit.events || []).map(event => '<article class="admin-audit-row"><strong>' + escapeHTML(event.action) + '</strong><span>' + escapeHTML(event.target||"—") + '</span><small>' + escapeHTML(event.created_at||"") + ' · ID ' + escapeHTML(event.actor_id||"") + '</small></article>').join("") || '<p class="admin-empty">Журнал пока пуст.</p>';
    const analytics = $("#adminAnalytics");
    if (analytics) analytics.innerHTML = notice("overview") + (result.overview ? (
      '<div class="admin-metric-grid"><p>Пользователи: <strong>' + (Number(data.users_count)||0) + '</strong></p><p>Опубликовано: <strong>' + (Number(data.apps_count)||0) + '</strong></p><p>Скачивания: <strong>' + (Number(data.downloads_count)||0) + '</strong></p></div><h3>Скачивания по дням</h3><div class="admin-chart">' + dailyBars + '</div><h3>Рекламные кампании</h3>' + campaignRows
    ) : "") + '<h3>Последние действия администратора</h3>' + (failures.audit ? notice("audit") : auditRows);

    let extra = $("#adminExtras");
    if (!extra) {
      extra = document.createElement("section");
      extra.id = "adminExtras";
      extra.className = "admin-extras";
      $("#page-admin").append(extra);
    }
    extra.innerHTML = `
      <div class="admin-section-heading"><span class="eyebrow">WORKSPACE</span><h2>Управление платформой</h2><p>Каждый раздел работает независимо — сбой одного не блокирует остальные.</p></div>
      <div class="admin-tabs admin-extra-tabs">
        <button data-extra-tab="categories">Категории</button><button data-extra-tab="channels">Каналы</button><button data-extra-tab="ads">Реклама</button><button data-extra-tab="sponsors">Спонсоры</button><button data-extra-tab="monetization">Монетизация</button><button data-extra-tab="users">Пользователи</button><button data-extra-tab="notifications">Уведомления</button><button data-extra-tab="audit">Журнал</button><button data-extra-tab="telegram">Telegram</button>
      </div>
      <section data-extra-panel="categories"><h3>Категории</h3>${notice("categories")}<form id="categoryForm"><input name="slug" placeholder="slug" required><input name="title" placeholder="Название" required><input name="icon" placeholder="Иконка"><button>Добавить</button></form><div>${(categories.categories||[]).map(c=>`<article class="admin-data-row"><strong>${escapeHTML(c.title)} <small>(${escapeHTML(c.slug)})</small></strong><div class="admin-actions"><button data-category-edit="${c.id}" data-title="${escapeHTML(c.title)}" data-icon="${escapeHTML(c.icon||"")}">Изменить</button><button data-category-delete="${c.id}">Удалить</button></div></article>`).join("") || (failures.categories ? "" : '<p class="admin-empty">Категорий пока нет.</p>')}</div></section>
      <section data-extra-panel="channels" hidden><h3>Обязательные каналы</h3>${notice("overview")}<form id="channelForm"><input name="chat_id" placeholder="@channel или -100…" required><input name="title" placeholder="Название" required><input name="invite_url" placeholder="https://t.me/..." required><button>Добавить канал</button></form><label>Условие подписки<select id="subscriptionMode"><option value="all">На все каналы</option><option value="any">На любой канал</option></select></label><label class="setting-row"><input id="subscriptionsEnabled" type="checkbox"> Требовать подписку при скачивании</label><div>${(data.channels||[]).map(c=>`<article class="admin-data-row"><strong>${escapeHTML(c.title)} <small>· ${c.enabled?"включён":"выключен"}</small></strong><div class="admin-actions"><button data-channel-toggle="${c.id}" data-enabled="${c.enabled?0:1}">${c.enabled?"Отключить":"Включить"}</button><button data-channel-delete="${c.id}">Удалить</button></div></article>`).join("") || (failures.overview ? "" : '<p class="admin-empty">Каналы не добавлены.</p>')}</div></section>
      <section data-extra-panel="ads" hidden><h3>Рекламная кампания</h3><form id="adForm"><input name="title" placeholder="Название кампании" required><select name="kind"><option value="banner">Баннер</option><option value="channel">Telegram-канал</option><option value="task">Задание</option></select><input name="creative_url" placeholder="URL изображения (необязательно)"><input name="target_url" placeholder="HTTPS ссылка" required><label>Начало<input name="starts_at" type="datetime-local" required></label><label>Окончание<input name="ends_at" type="datetime-local" required></label><button>Создать кампанию</button></form><p>Частота: не более 3 показов одного объявления пользователю в день.</p>${notice("overview")}</section>
      <section data-extra-panel="sponsors" hidden>
        <h3>Спонсорские кампании</h3>
        <p>Оплата за подтверждённого нового подписчика или фиксированное размещение. Бот должен быть администратором канала с правом приглашать пользователей.</p>
        <form id="sponsorForm">
          <label>Компания / спонсор<input name="sponsor_name" maxlength="120" required></label>
          <label>Заголовок предложения<input name="title" maxlength="120" required></label>
          <label>Описание<textarea name="description" maxlength="1000"></textarea></label>
          <label>Telegram-канал (@username или -100…)<input name="channel_id" required></label>
          <label>Ссылка на канал<input name="target_url" type="url" required placeholder="https://t.me/channel"></label>
          <label>Логотип URL<input name="creative_url" type="url"></label>
          <label>Модель оплаты<select name="pricing_model"><option value="cpa">За активного подписчика</option><option value="fixed">Фиксированная цена</option></select></label>
          <label>Цена за подписчика (USD)<input name="price_per_subscriber" type="number" min="0" step="0.01" value="0"></label>
          <label>Фиксированная цена (USD)<input name="fixed_price" type="number" min="0" step="0.01" value="0"></label>
          <label>Цель подписчиков (0 = без лимита)<input name="subscriber_goal" type="number" min="0" value="0"></label>
          <label>Начало<input name="starts_at" type="datetime-local" required></label>
          <label>Окончание<input name="ends_at" type="datetime-local" required></label>
          <label class="setting-row"><input name="active" type="checkbox"> Запустить сразу</label>
          <button class="primary-button full-button">Создать кампанию</button>
        </form>
        <hr><h3>Учёт подписок Telegram</h3>
        <p>Бот продолжает работать через polling. Одинаковый секрет <code>SPONSOR_WEBHOOK_SECRET</code> нужно задать в Cloudflare Worker и в окружении Python-бота. Бот должен быть администратором рекламируемого канала.</p>
        <p>Секрет Worker: <strong>${sponsors.forwarder?.secret_configured?"настроен":"не настроен"}</strong>. После добавления секрета перезапусти Python-бота.</p>
        <h3>Кампании</h3>${sponsorRows}
      </section>
      <section data-extra-panel="monetization" hidden><h3>Платное продвижение приложений</h3><p>Заявки на платные места в каталоге.</p>${notice("promotions")}${promotionRows}<hr><h3>Developer Pro</h3><p>Расширенная аналитика скачиваний.</p>${notice("developerPlans")}${planRows}</section>
      <section data-extra-panel="users" hidden><h3>Пользователи</h3>${notice("users")}${(users.users||[]).map(u=>`<article class="admin-data-row"><div><strong>${escapeHTML(u.first_name)} @${escapeHTML(u.username||"")}</strong><small>${escapeHTML(u.telegram_id)} · ${u.is_blocked?"заблокирован":"активен"}</small></div><button data-user-block="${escapeHTML(u.telegram_id)}" data-blocked="${u.is_blocked?0:1}">${u.is_blocked?"Разблокировать":"Заблокировать"}</button></article>`).join("") || (failures.users ? "" : '<p class="admin-empty">Пользователей пока нет.</p>')}</section>
      <section data-extra-panel="notifications" hidden><h3>Уведомления</h3>${notice("notifications")}<form id="notificationForm"><input name="title" placeholder="Заголовок" required><textarea name="message" placeholder="Сообщение" required></textarea><button>Опубликовать</button></form><h3>Опубликованные уведомления</h3>${(notifications.notifications||[]).map(n=>`<article class="admin-data-row"><strong>${escapeHTML(n.title)} <small>· ${n.active?"активно":"скрыто"}</small></strong><button data-notification-toggle="${n.id}" data-active="${n.active?0:1}">${n.active?"Скрыть":"Показать"}</button></article>`).join("") || (failures.notifications ? "" : '<p class="admin-empty">Уведомлений пока нет.</p>')}</section>
      <section data-extra-panel="audit" hidden><h3>Журнал действий</h3>${notice("audit")}${auditRows}</section>
      <section data-extra-panel="telegram" hidden><h3>Подключение Telegram</h3><p>Установить кнопку запуска APPNEST в меню бота.</p><button class="primary-button" id="telegramMenuButton" type="button">Установить кнопку «Открыть APPNEST»</button><hr><h3>Проверка канала</h3><p>Добавь бота администратором канала. Обязательная подписка останется выключенной до твоего решения.</p><form id="channelVerifyForm"><input name="chat_id" placeholder="@username или ссылка на канал" required><button class="secondary-button">Проверить и подключить канал</button></form><div id="channelVerifyResult"></div><hr><h3>Диагностика APPNEST</h3><button type="button" class="secondary-button" id="runDiagnostics">Проверить API, D1, R2 и Telegram</button><div id="diagnosticsResult"></div><hr><h3>Резервный доступ администратора</h3><p>Одноразовые коды для входа, если Telegram и обычный вход недоступны.</p><button type="button" class="secondary-button" id="generateRecoveryCodes">Создать 8 резервных кодов</button><button type="button" class="secondary-button" id="revokeRecoveryCodes">Отозвать все коды</button></section>`;
    const modeSelect = $("#subscriptionMode");
    if (modeSelect) modeSelect.value = data.subscription_mode || "all";
    const subscriptionsToggle = $("#subscriptionsEnabled");
    if (subscriptionsToggle) subscriptionsToggle.checked = subscriptionSetting.enabled === true;
    $("#adminAppsList")?.querySelectorAll(".admin-actions button").forEach(button => button.classList.add("secondary-button"));
    if (Object.keys(failures).length) {
      const count = Object.keys(failures).length;
      toast("Админка открыта. Не загрузилось разделов: " + count);
    }
  }

  function adminAddAppForm() {
    if (!state.isAdmin) return;

    openModal(`
      <h2>Добавить приложение</h2>
      <form id="addAppForm">
        <label>Название<input name="title" required maxlength="100"></label>
        <label>Описание<textarea name="description" required maxlength="5000"></textarea></label>
        <label>Разработчик<input name="developer" maxlength="120"></label>
        <label>Категория<select name="category">${(state.categories?.length?state.categories:[{slug:"productivity",title:"Продуктивность"},{slug:"games",title:"Игры"},{slug:"tools",title:"Инструменты"},{slug:"other",title:"Другое"}]).map(c=>`<option value="${escapeHTML(c.slug)}">${escapeHTML(c.title)}</option>`).join("")}</select></label>
        <label>Версия<input name="version" placeholder="1.0.0" required></label>
        <label>Version code<input name="version_code" type="number" min="1" required></label>
        <label>Минимальный Android<input name="min_android" placeholder="8.0"></label>
        <label>Описание обновления<textarea name="release_notes" maxlength="2000"></textarea></label>
        <label>APK-файл<input name="apk" type="file" accept=".apk,application/vnd.android.package-archive" required></label>
        <label>Иконка<input name="icon" type="file" accept="image/png,image/jpeg,image/webp"></label>
        <label>Баннер<input name="banner" type="file" accept="image/png,image/jpeg,image/webp"></label>
        <label>Скриншоты<input name="screenshots" type="file" accept="image/png,image/jpeg,image/webp" multiple></label>
        <progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden>Подготовка загрузки</p>
        <button class="primary-button full-button" type="submit">Загрузить и опубликовать</button>
      </form>
    `);
  }

  async function submitApp(form) {
    const data=new FormData(form),apk=data.get("apk"),icon=data.get("icon"),banner=data.get("banner"),screens=[...(data.getAll("screenshots")||[])].filter(x=>x instanceof File&&x.size);
    const button=form.querySelector('button[type="submit"]');if(button)button.disabled=true;
    const status=$("#uploadStatus");if(status)status.hidden=false;
    try{
      if(!form.dataset.appId){
        if(!(apk instanceof File)||!apk.size)throw new Error("Выберите APK-файл");
        const result=await uploadFileMultipart(apk,"apk",{version:data.get("version"),version_code:Number(data.get("version_code")),min_android:data.get("min_android"),release_notes:data.get("release_notes"),metadata:{title:data.get("title"),description:data.get("description"),developer:data.get("developer"),category:data.get("category")}},setUploadProgress);
        form.dataset.appId=String(result.app_id);
      }
      const appId=Number(form.dataset.appId);
      const media=[[icon,"icon"],[banner,"banner"],...screens.map(file=>[file,"screenshot"])];
      let next=Number(form.dataset.mediaIndex)||0;
      for(;next<media.length;next++){
        const [file,kind]=media[next];
        if(file instanceof File&&file.size)await uploadFileMultipart(file,kind,{app_id:appId},setUploadProgress);
        form.dataset.mediaIndex=String(next+1);
      }
      if(!form.dataset.published){
        await request("/admin/apps/"+appId,{method:"PATCH",body:JSON.stringify({status:"published"})});
        form.dataset.published="1";
      }
      closeModal();toast("Приложение загружено и опубликовано");
      await loadApps();await loadAdmin();
    }catch(error){
      if(status)status.textContent="Ошибка: "+error.message+" · Повторите загрузку — завершённые этапы будут пропущены";
      if(button){button.disabled=false;button.textContent="Повторить загрузку";}
      toast(error.message||"Ошибка загрузки");
    }
  }

  async function sendFeedback() {
    openModal(`
      <h2>Обратная связь</h2>
      <form id="feedbackForm">
        <label>Сообщение
          <textarea name="message" required maxlength="2000"
            placeholder="Опишите проблему или предложение..."></textarea>
        </label>
        <button class="primary-button full-button" type="submit">Отправить</button>
      </form>
    `);
  }

  async function submitFeedback(form) {
    const message = new FormData(form).get("message")?.toString().trim();
    if (!message) return;

    try {
      await request("/feedback", {
        method: "POST",
        body: JSON.stringify({ message })
      });
      closeModal();
      toast("Сообщение отправлено");
    } catch (error) {
      toast(error.message || "Не удалось отправить сообщение");
    }
  }

  const translations = {
    tj: {
      "Главная":"Асосӣ","Каталог":"Феҳрист","Избранное":"Маҳбубҳо","Профиль":"Профил",
      "Открой что-то":"Чизи навро","новое.":"кашф кун.","Лучшие приложения в одном месте.":"Барномаҳои беҳтарин дар як ҷо.",
      "Найти приложение...":"Барномаро ҷустуҷӯ кунед...","Найти":"Ҷустуҷӯ","Категории":"Категорияҳо",
      "Все":"Ҳама","Популярное":"Машҳур","Недавно добавлены":"Ба наздикӣ илова шуд",
      "Продуктивность":"Самаранокӣ","Игры":"Бозиҳо","Инструменты":"Асбобҳо","Другое":"Дигар",
      "Исследуй приложения и находи полезные инструменты.":"Барномаҳоро омӯзед ва воситаҳои муфидро пайдо кунед.",
      "Название или описание...":"Ном ё тавсиф...","Все категории":"Ҳамаи категорияҳо",
      "Сначала новые":"Аввал навҳо","Популярные":"Машҳур","По названию":"Аз рӯи ном",
      "Ничего не найдено":"Ҳеҷ чиз ёфт нашуд","Пока здесь пусто":"Ҳоло холӣ аст",
      "Открыть каталог":"Кушодани феҳрист","Язык приложения":"Забони барнома",
      "Выбери удобный язык":"Забони мувофиқро интихоб кунед","История скачиваний":"Таърихи боргириҳо",
      "Обратная связь":"Алоқа","Связаться с нами":"Бо мо тамос гиред",
      "Открыть панель управления":"Кушодани панели идоракунӣ","Уведомления":"Огоҳиномаҳо",
      "Загрузки":"Боргириҳо","Назад":"Бозгашт","Пока нет уведомлений":"Ҳоло огоҳинома нест",
      "Администрирование":"Идоракунӣ","Добавить приложение":"Иловаи барнома","Отзывы":"Шарҳҳо",
      "Статистика":"Омор","Приложения":"Барномаҳо","Пользователи":"Истифодабарандагон",
      "Скачивания":"Боргириҳо","Настройки":"Танзимот","Избранное.":"Маҳбубҳо.",
      "Подготавливаем APPNEST":"APPNEST омода шуда истодааст","Приложения, которые ты сохранил.":"Барномаҳое, ки нигоҳ доштаед.",
      "Пока здесь пусто":"Ҳоло ин ҷо холӣ аст","Добавляй приложения в избранное, чтобы быстро находить их.":"Барномаҳоро ба маҳбубҳо илова кунед, то зуд пайдо кунед.",
      "Пользователь":"Истифодабаранда","APPNEST MEMBER":"УЗВИ APPNEST","Твои последние загрузки":"Боргириҳои охирини шумо",
      "Сообщить о проблеме или предложить идею":"Дар бораи мушкилот хабар диҳед ё пешниҳод фиристед",
      "Управление каталогом и платформой.":"Идоракунии феҳрист ва платформа.","Здесь появятся приложения, которые ты скачивал.":"Барномаҳои боркардаи шумо дар ин ҷо пайдо мешаванд.",
      "Важные новости и обновления появятся здесь.":"Хабарҳо ва навсозиҳои муҳим дар ин ҷо пайдо мешаванд.",
      "Административная панель APPNEST.":"Панели идоракунии APPNEST.","Скачать приложение":"Боргирии барнома",
      "В избранное":"Ба маҳбубҳо","Убрать из избранного":"Аз маҳбубҳо хориҷ кардан","Версия:":"Версия:","Размер:":"Андоза:",
      "Что нового":"Чӣ нав аст","История версий":"Таърихи версияҳо","Подписка на каналы":"Обуна ба каналҳо",
      "Открыть канал":"Кушодани канал","Проверить снова":"Боз санҷидан","Реклама":"Реклама",
      "Добавить приложение":"Илова кардани барнома","Опубликовать":"Нашр кардан","Загрузить обновление":"Бор кардани навсозӣ",
      "Обновить APK":"Нав кардани APK","Архив":"Бойгонӣ","Изменить":"Тағйир додан","Версии":"Версияҳо",
      "Категории":"Категорияҳо","Каналы":"Каналҳо","Пользователи":"Истифодабарандагон","Уведомления":"Огоҳиномаҳо",
      "На все каналы":"Ба ҳамаи каналҳо","На любой канал":"Ба яке аз каналҳо","Добавить канал":"Илова кардани канал",
      "Новое уведомление":"Огоҳиномаи нав","Опубликованные уведомления":"Огоҳиномаҳои нашршуда",
      "Заблокировать":"Маҳкам кардан","Разблокировать":"Кушодани дастрасӣ","Выключить":"Хомӯш кардан","Включить":"Фаъол кардан",
      "Удалить":"Нест кардан","Закрыть":"Пӯшидан","Сохранить":"Нигоҳ доштан","Начало":"Оғоз","Окончание":"Анҷом",
      "Кампании":"Маъракаҳо","Последние действия администратора":"Амалҳои охирини маъмур",
      "Скачивания по дням":"Боргириҳо аз рӯи рӯз","Пока нет данных о скачиваниях.":"Ҳоло маълумоти боргирӣ нест.","Журнал действий":"Сабти амалҳо",
      "Редактировать кампанию":"Тағйири маърака","Баннер":"Баннер","Telegram-канал":"Канали Telegram","Задание":"Вазифа",
      "Изображение URL":"Суроғаи тасвир","Целевая HTTPS-ссылка":"Пайванди HTTPS","Приоритет":"Афзалият",
      "Сохранить кампанию":"Нигоҳ доштани маърака","Редактировать приложение":"Тағйири барнома",
      "Новая иконка":"Нишонаи нав","Новый баннер":"Баннери нав","Добавить скриншоты":"Илова кардани аксҳои экран",
      "Сохранить изменения":"Нигоҳ доштани тағйирот","Версия APK изменяется через «Обновить APK».":"Версияи APK тавассути «Нав кардани APK» иваз мешавад.",
      "Приложение загружено и опубликовано":"Барнома бор ва нашр шуд","Обновление загружено":"Навсозӣ бор шуд",
      "Изменения сохранены":"Тағйирот нигоҳ дошта шуд","Сообщение отправлено":"Паём фиристода шуд",
      "Проверьте сеть и нажмите «Повторить»":"Шабакаро санҷед ва «Такрор» -ро пахш кунед",
      "Повторите загрузку — завершённые этапы будут пропущены":"Боргириро такрор кунед — марҳилаҳои анҷомшуда гузаронида мешаванд",
      "Не удалось скачать приложение":"Боргирии барнома муяссар нашуд","Ошибка сервера":"Хатои сервер",
      "Частота: не более 3 показов одного объявления пользователю в день.":"Басомад: як эълон барои ҳар корбар дар як рӯз на бештар аз 3 маротиба нишон дода мешавад.",
      "Пока приложений нет.":"Ҳоло барнома нест.",
      "Не удалось загрузить каталог. Проверьте подключение и повторите попытку.":"Феҳристро бор кардан нашуд. Пайвастро санҷед ва дубора кӯшиш кунед.",
      "Приложение не найдено":"Барнома ёфт нашуд","Не удалось изменить избранное":"Маҳбубҳоро тағйир додан нашуд",
      "Ошибка части":"Хатои қисми файл","Сетевая ошибка при загрузке части":"Ҳангоми бор кардани қисми файл хатои шабака",
      "Загрузка отменена":"Боргирӣ бекор карда шуд","Не удалось загрузить часть":"Қисми файл бор карда нашуд",
      "подпишитесь":"обуна шавед","Обязательные каналы":"Каналҳои ҳатмӣ","Условие подписки":"Шарти обуна",
      "активен":"фаъол","скрыто":"пинҳон","включён":"фаъол","выключен":"ғайрифаъол",
      "Отключить":"Хомӯш кардан","Скрыть":"Пинҳон кардан","Показать":"Намоиш додан",
      "Рекламная кампания":"Маъракаи рекламавӣ","Новое уведомление":"Огоҳиномаи нав",
      "Не удалось загрузить панель:":"Панелро бор кардан нашуд:",
      "Описание обновления":"Тавсифи навсозӣ","Загрузить и опубликовать":"Бор кардан ва нашр намудан",
      "Выберите APK-файл":"Файли APK-ро интихоб кунед","Опишите проблему или предложение...":"Мушкилот ё пешниҳоди худро тавсиф кунед...",
      "Язык изменён":"Забон иваз шуд","Не удалось скачать приложение":"Боргирии барнома муяссар нашуд",
      "Приложение загружено и опубликовано":"Барнома бор ва нашр шуд","Сообщение отправлено":"Паём фиристода шуд",

      "Название":"Ном","Описание":"Тавсиф","Разработчик":"Таҳиягар","Категория":"Категория","Версия":"Версия","Размер":"Андоза","Минимальный Android":"Android-и ҳадди ақал","Что нового":"Чӣ нав аст","APK-файл":"Файли APK","Иконка":"Нишона","Баннер":"Баннер","Скриншоты":"Суратҳои экран","Обновить APK":"Нав кардани APK","Загрузить обновление":"Бор кардани навсозӣ","Проверить снова":"Боз санҷидан","Начало":"Оғоз","Окончание":"Анҷом"
    },
    en: {
      "Главная":"Home","Каталог":"Catalog","Избранное":"Favorites","Профиль":"Profile",
      "Открой что-то":"Discover something","новое.":"new.","Лучшие приложения в одном месте.":"The best apps in one place.",
      "Найти приложение...":"Search apps...","Найти":"Search","Категории":"Categories",
      "Все":"All","Популярное":"Popular","Недавно добавлены":"Recently added",
      "Продуктивность":"Productivity","Игры":"Games","Инструменты":"Tools","Другое":"Other",
      "Исследуй приложения и находи полезные инструменты.":"Explore apps and find useful tools.",
      "Название или описание...":"Name or description...","Все категории":"All categories",
      "Сначала новые":"Newest first","Популярные":"Popular","По названию":"By name",
      "Ничего не найдено":"Nothing found","Пока здесь пусто":"Nothing here yet",
      "Открыть каталог":"Open catalog","Язык приложения":"App language",
      "Выбери удобный язык":"Choose your preferred language","История скачиваний":"Download history",
      "Обратная связь":"Feedback","Связаться с нами":"Contact us",
      "Открыть панель управления":"Open admin panel","Уведомления":"Notifications",
      "Загрузки":"Downloads","Назад":"Back","Пока нет уведомлений":"No notifications yet",
      "Администрирование":"Administration","Добавить приложение":"Add app","Отзывы":"Feedback",
      "Статистика":"Analytics","Приложения":"Apps","Пользователи":"Users",
      "Скачивания":"Downloads","Настройки":"Settings","Избранное.":"Favorites.",
      "Подготавливаем APPNEST":"Preparing APPNEST","Приложения, которые ты сохранил.":"Apps you have saved.",
      "Добавляй приложения в избранное, чтобы быстро находить их.":"Save apps to find them quickly.",
      "Пользователь":"User","APPNEST MEMBER":"APPNEST MEMBER","Твои последние загрузки":"Your recent downloads",
      "Сообщить о проблеме или предложить идею":"Report a problem or suggest an idea",
      "Управление каталогом и платформой.":"Manage the catalog and platform.","Здесь появятся приложения, которые ты скачивал.":"Apps you download will appear here.",
      "Важные новости и обновления появятся здесь.":"Important news and updates will appear here.",
      "Административная панель APPNEST.":"APPNEST admin panel.","Скачать приложение":"Download app",
      "В избранное":"Add to favorites","Убрать из избранного":"Remove from favorites","Что нового":"What's new",
      "История версий":"Version history","Подписка на каналы":"Channel subscriptions","Открыть канал":"Open channel",
      "Проверить снова":"Check again","Реклама":"Advertisement","Добавить приложение":"Add app",
      "Опубликовать":"Publish","Загрузить обновление":"Upload update","Обновить APK":"Update APK",
      "Архив":"Archive","Изменить":"Edit","Версии":"Versions","Категории":"Categories","Каналы":"Channels",
      "Пользователи":"Users","Уведомления":"Notifications","На все каналы":"All channels","На любой канал":"Any channel",
      "Добавить канал":"Add channel","Новое уведомление":"New notification","Опубликованные уведомления":"Published notifications",
      "Заблокировать":"Block","Разблокировать":"Unblock","Выключить":"Disable","Включить":"Enable",
      "Удалить":"Delete","Закрыть":"Close","Сохранить":"Save","Название":"Name","Описание":"Description","Разработчик":"Developer","Категория":"Category","Версия":"Version","Размер":"Size","Минимальный Android":"Minimum Android","Что нового":"Release notes","APK-файл":"APK file","Иконка":"Icon","Баннер":"Banner","Скриншоты":"Screenshots"      ,"Кампании":"Campaigns","Последние действия администратора":"Recent administrator activity",
      "Скачивания по дням":"Downloads by day","Пока нет данных о скачиваниях.":"No download data yet.","Журнал действий":"Activity log",
      "Редактировать кампанию":"Edit campaign","Telegram-канал":"Telegram channel","Задание":"Task",
      "Изображение URL":"Creative image URL","Целевая HTTPS-ссылка":"Target HTTPS URL","Приоритет":"Priority",
      "Сохранить кампанию":"Save campaign","Редактировать приложение":"Edit app","Новая иконка":"New icon",
      "Новый баннер":"New banner","Добавить скриншоты":"Add screenshots","Сохранить изменения":"Save changes",
      "Версия APK изменяется через «Обновить APK».":"APK version is changed using “Update APK”.",
      "Приложение загружено и опубликовано":"App uploaded and published","Обновление загружено":"Update uploaded",
      "Изменения сохранены":"Changes saved","Сообщение отправлено":"Message sent",
      "Проверьте сеть и нажмите «Повторить»":"Check your connection and retry",
      "Повторите загрузку — завершённые этапы будут пропущены":"Retry the upload; completed stages will be skipped",
      "Не удалось скачать приложение":"Could not download the app","Ошибка сервера":"Server error",
      "Частота: не более 3 показов одного объявления пользователю в день.":"Frequency: each user sees an ad no more than 3 times per day.",
      "Пока приложений нет.":"No apps yet.",
      "Не удалось загрузить каталог. Проверьте подключение и повторите попытку.":"Could not load the catalog. Check your connection and try again.",
      "Приложение не найдено":"App not found","Не удалось изменить избранное":"Could not update favorites",
      "Ошибка части":"Upload part error","Сетевая ошибка при загрузке части":"Network error while uploading a part",
      "Загрузка отменена":"Upload cancelled","Не удалось загрузить часть":"Could not upload part",
      "подпишитесь":"subscribe","Обязательные каналы":"Required channels","Условие подписки":"Subscription requirement",
      "активен":"active","скрыто":"hidden","включён":"enabled","выключен":"disabled",
      "Отключить":"Disable","Скрыть":"Hide","Показать":"Show","Рекламная кампания":"Ad campaign",
      "Новое уведомление":"New notification","Не удалось загрузить панель:":"Could not load admin panel:",
      "Описание обновления":"Release notes","Загрузить и опубликовать":"Upload and publish",
      "Выберите APK-файл":"Choose an APK file","Опишите проблему или предложение...":"Describe a problem or suggestion...",
      "Язык изменён":"Language updated","Не удалось скачать приложение":"Could not download the app",
      "Приложение загружено и опубликовано":"App uploaded and published","Сообщение отправлено":"Message sent"
    }
  };
  function applyTranslations(root=document) {
    const dict=translations[state.language]||{};
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    const nodes=[];while(walker.nextNode())nodes.push(walker.currentNode);
    for(const node of nodes){if(node.__appnestOriginal===undefined)node.__appnestOriginal=node.nodeValue;const original=node.__appnestOriginal,trimmed=original.trim();if(!trimmed)continue;const translated=state.language==="ru"?original:(dict[trimmed]?original.replace(trimmed,dict[trimmed]):original);if(node.nodeValue!==translated)node.nodeValue=translated;}
    root.querySelectorAll?.("input[placeholder],textarea[placeholder]").forEach(el=>{if(!el.dataset.originalPlaceholder)el.dataset.originalPlaceholder=el.getAttribute("placeholder")||"";const original=el.dataset.originalPlaceholder;el.setAttribute("placeholder",state.language==="ru"?original:(dict[original]||original));});
  }
  function setLanguage(language) {
    if(!["ru","tj","en"].includes(language)) return;
    state.language = language;
    try { localStorage.setItem("appnest-language", language); } catch {}
    request("/me",{method:"PATCH",body:JSON.stringify({language})}).catch(error=>toast(error.message));
    document.documentElement.lang=language==="tj"?"tg":language;
    applyTranslations();
    toast(language==="ru"?"Язык изменён":language==="tj"?"Забон иваз шуд":"Language updated");
  }

  document.addEventListener("click", event => {
    if(event.target.closest("#adminRecoveryAccessButton")){
      const code=prompt("Введите одноразовый резервный код главного администратора");
      if(!code)return;
      const button=$("#adminRecoveryAccessButton");
      if(button)button.disabled=true;
      request("/auth/admin-recovery",{method:"POST",body:JSON.stringify({code})})
        .then(async()=>{await loadProfileData();if(state.isAdmin){navigate("admin");window.history.replaceState({},"",window.location.pathname);toast("Вход администратора выполнен");}else{throw new Error("Права администратора не подтверждены");}})
        .catch(error=>toast(error.message||"Не удалось войти в админ-панель"))
        .finally(()=>{if(button)button.disabled=false;});
      return;
    }
    if(event.target.closest("#logoutButton")){logoutAccount();return;}
    const pageButton = event.target.closest("[data-page]");
    if (pageButton) {
      event.preventDefault();
      navigate(pageButton.dataset.page);
      return;
    }

    const promotionAction=event.target.closest("[data-promotion-action]");
    if(promotionAction){request("/admin/promotions/"+promotionAction.dataset.promotionAction,{method:"PATCH",body:JSON.stringify({status:promotionAction.dataset.status})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const promotionPayment=event.target.closest("[data-promotion-payment]");
    if(promotionPayment){request("/admin/promotions/"+promotionPayment.dataset.promotionPayment,{method:"PATCH",body:JSON.stringify({payment_status:promotionPayment.dataset.payment})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const planAction=event.target.closest("[data-plan-action]");
    if(planAction){request("/admin/developer-plans/"+planAction.dataset.planAction,{method:"PATCH",body:JSON.stringify({status:planAction.dataset.status})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const planPayment=event.target.closest("[data-plan-payment]");
    if(planPayment){if(confirm("Подтвердить фактически полученную оплату и активировать Developer Pro?"))request("/admin/developer-plans/"+planPayment.dataset.planPayment,{method:"PATCH",body:JSON.stringify({payment_status:planPayment.dataset.payment})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const sponsorJoin=event.target.closest("[data-sponsor-join]");
    if(sponsorJoin){const popup=window.open("about:blank","_blank");sponsorJoin.disabled=true;request("/sponsors/"+sponsorJoin.dataset.sponsorJoin+"/join",{method:"POST",body:JSON.stringify({})}).then(data=>{if(data.invite_url){if(popup)popup.location.href=data.invite_url;else window.location.href=data.invite_url;}else throw new Error("Не удалось создать ссылку");}).catch(error=>{if(popup)popup.close();toast(error.message||"Не удалось открыть канал");}).finally(()=>{sponsorJoin.disabled=false;});return;}
    const adLink=event.target.closest("[data-ad-click]");
    if(adLink){event.preventDefault();const id=adLink.dataset.adClick;const destination=adLink.href;window.open(destination,"_blank","noopener,noreferrer");request("/ads/"+id+"/click",{method:"POST",body:JSON.stringify({})}).catch(()=>{});return;}

    const openButton = event.target.closest("[data-open-app]");
    if (openButton) {
      openDetails(openButton.dataset.openApp);
      return;
    }

    const favoriteButton = event.target.closest("[data-favorite]");
    if (favoriteButton) {
      toggleFavorite(favoriteButton.dataset.favorite);
      return;
    }

    const retryButton = event.target.closest("[data-retry-download]");
    if (retryButton) { const retryId = retryButton.dataset.retryDownload; closeModal(); downloadApp(retryId); return; }

    const downloadButton = event.target.closest("[data-download]");
    if (downloadButton) {
      downloadApp(downloadButton.dataset.download);
      return;
    }

    const categoryButton = event.target.closest("[data-category]");
    if (categoryButton) {
      state.category = categoryButton.dataset.category;
      state.pageNumber = 1;
      navigate("catalog");
      renderCatalog();
      return;
    }

    const recoveryGenerate=event.target.closest("#generateRecoveryCodes");
    if(recoveryGenerate){
      if(!confirm("Создать новые коды? Все предыдущие перестанут работать."))return;
      recoveryGenerate.disabled=true;
      request("/admin/recovery-codes",{method:"POST",body:JSON.stringify({})}).then(data=>{
        const codes=(data.codes||[]).join("\n");
        openModal("<h2>Резервные коды</h2><p>Сохрани их сейчас. Каждый код одноразовый; повторно показать их нельзя.</p><textarea id=\"recoveryCodesText\" readonly rows=\"10\" style=\"width:100%;font-family:monospace\">"+escapeHTML(codes)+"</textarea><button type=\"button\" class=\"primary-button full-button\" id=\"copyRecoveryCodes\">Скопировать коды</button>");
      }).catch(e=>toast(e.message)).finally(()=>{recoveryGenerate.disabled=false;});return;
    }
    const recoveryRevoke=event.target.closest("#revokeRecoveryCodes");
    if(recoveryRevoke){if(!confirm("Отозвать все резервные коды?"))return;request("/admin/recovery-codes",{method:"DELETE",body:JSON.stringify({})}).then(()=>toast("Резервные коды отозваны")).catch(e=>toast(e.message));return;}
    const copyRecovery=event.target.closest("#copyRecoveryCodes");
    if(copyRecovery){const value=$("#recoveryCodesText")?.value||"";if(navigator.clipboard?.writeText)navigator.clipboard.writeText(value).then(()=>toast("Скопировано")).catch(()=>toast("Скопируй коды вручную"));else toast("Выдели и скопируй коды вручную");return;}
    const runDiagnostics=event.target.closest("#runDiagnostics");
    if(runDiagnostics){runDiagnostics.disabled=true;request("/admin/diagnostics").then(data=>{$("#diagnosticsResult").innerHTML=Object.entries(data.checks||{}).map(([key,item])=>"<p><strong>"+escapeHTML(key)+":</strong> "+escapeHTML(item.status||"unknown")+(item.username?" · @"+escapeHTML(item.username):"")+"</p>").join("");}).catch(e=>$("#diagnosticsResult").textContent=e.message).finally(()=>{runDiagnostics.disabled=false;});return;}
    const telegramMenuButton=event.target.closest("#telegramMenuButton");
    if(telegramMenuButton){
      telegramMenuButton.disabled=true;
      telegramMenuButton.textContent="Подключаем...";
      request("/admin/telegram/menu-button",{method:"POST",body:JSON.stringify({})})
        .then(()=>{telegramMenuButton.textContent="Кнопка подключена";toast("Кнопка Telegram настроена");})
        .catch(error=>{telegramMenuButton.disabled=false;telegramMenuButton.textContent="Повторить подключение";toast(error.message||"Не удалось подключить Telegram");});
      return;
    }
    const adminRetry=event.target.closest("[data-admin-retry]");
    if(adminRetry){adminRetry.disabled=true;adminRetry.textContent="Загружаем...";loadAdmin().finally(()=>{adminRetry.disabled=false;adminRetry.textContent="Повторить";});return;}
    const extraTab=event.target.closest("[data-extra-tab]");
    if(extraTab){
      const root=$("#adminExtras");
      root.querySelectorAll("[data-extra-panel]").forEach(panel=>panel.hidden=panel.dataset.extraPanel!==extraTab.dataset.extraTab);
      root.querySelectorAll("[data-extra-tab]").forEach(button=>button.classList.toggle("active",button===extraTab));
      return;
    }
    const sponsorPaid=event.target.closest("[data-sponsor-paid]");
    if(sponsorPaid){const paid=sponsorPaid.dataset.paid;if(confirm(paid==="paid"?"Отметить сумму как оплаченную?":"Снять отметку об оплате?"))request("/admin/sponsors/"+sponsorPaid.dataset.sponsorPaid,{method:"PATCH",body:JSON.stringify({payment_status:paid})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const sponsorDelete=event.target.closest("[data-sponsor-delete]");
    if(sponsorDelete){if(confirm("Удалить кампанию вместе со статистикой?"))request("/admin/sponsors/"+sponsorDelete.dataset.sponsorDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const sponsorToggle=event.target.closest("[data-sponsor-toggle]");
    if(sponsorToggle){request("/admin/sponsors/"+sponsorToggle.dataset.sponsorToggle,{method:"PATCH",body:JSON.stringify({active:sponsorToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const statusButton=event.target.closest("[data-app-status]");
    if(statusButton){request("/admin/apps/"+statusButton.dataset.appStatus,{method:"PATCH",body:JSON.stringify({status:statusButton.dataset.status})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const editApp=event.target.closest("[data-app-edit]");
    if(editApp){openModal(`<h2>Редактировать приложение</h2><form id="editAppForm" data-app-id="${editApp.dataset.appEdit}">
      <label>Название<input name="title" value="${escapeHTML(editApp.dataset.title)}" required maxlength="100"></label>
      <label>Описание<textarea name="description" maxlength="5000">${escapeHTML(editApp.dataset.description)}</textarea></label>
      <label>Категория<select name="category">${(state.categories||[]).map(c=>`<option value="${escapeHTML(c.slug)}" ${c.slug===editApp.dataset.category?"selected":""}>${escapeHTML(c.title)}</option>`).join("")}</select></label>
      <label>Разработчик<input name="developer" value="${escapeHTML(editApp.dataset.developer)}" maxlength="120"></label>
      <p>Версия APK изменяется через «Обновить APK».</p>
      <label>Новая иконка<input name="icon" type="file" accept="image/png,image/jpeg,image/webp"></label>
      <label>Новый баннер<input name="banner" type="file" accept="image/png,image/jpeg,image/webp"></label>
      <label>Добавить скриншоты<input name="screenshots" type="file" accept="image/png,image/jpeg,image/webp" multiple></label>
      <progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden></p>
      <button class="primary-button full-button">Сохранить изменения</button></form>`);return;}
    const categoryEdit=event.target.closest("[data-category-edit]");
    if(categoryEdit){const title=prompt("Название категории",categoryEdit.dataset.title);if(title)request("/admin/categories/"+categoryEdit.dataset.categoryEdit,{method:"PATCH",body:JSON.stringify({title,icon:categoryEdit.dataset.icon})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const categoryDelete=event.target.closest("[data-category-delete]");
    if(categoryDelete){if(confirm("Удалить категорию?"))request("/admin/categories/"+categoryDelete.dataset.categoryDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const channelDelete=event.target.closest("[data-channel-delete]");
    if(channelDelete){if(confirm("Удалить канал из обязательных?"))request("/admin/channels/"+channelDelete.dataset.channelDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const adEdit=event.target.closest("[data-ad-edit]");
    if(adEdit){
      const localValue=value=>(value||"").replace(" ","T").slice(0,16);
      openModal(`<h2>Редактировать кампанию</h2><form id="editAdForm" data-ad-id="${adEdit.dataset.adEdit}">
        <label>Название<input name="title" value="${escapeHTML(adEdit.dataset.title)}" required></label>
        <label>Тип<select name="kind"><option value="banner">Баннер</option><option value="channel">Telegram-канал</option><option value="task">Задание</option></select></label>
        <label>Изображение URL<input name="creative_url" value="${escapeHTML(adEdit.dataset.creative)}"></label>
        <label>Целевая HTTPS-ссылка<input name="target_url" value="${escapeHTML(adEdit.dataset.target)}" required></label>
        <label>Начало<input name="starts_at" type="datetime-local" value="${escapeHTML(localValue(adEdit.dataset.starts))}" required></label>
        <label>Окончание<input name="ends_at" type="datetime-local" value="${escapeHTML(localValue(adEdit.dataset.ends))}" required></label>
        <label>Приоритет<input name="priority" type="number" value="${adEdit.dataset.priority}"></label>
        <button class="primary-button full-button">Сохранить кампанию</button></form>`);
      const kind=$("#editAdForm select[name=kind]");if(kind)kind.value=adEdit.dataset.kind;return;
    }
    const adDelete=event.target.closest("[data-ad-delete]");
    if(adDelete){if(confirm("Удалить рекламную кампанию?"))request("/admin/ads/"+adDelete.dataset.adDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const notificationToggle=event.target.closest("[data-notification-toggle]");
    if(notificationToggle){request("/admin/notifications/"+notificationToggle.dataset.notificationToggle,{method:"PATCH",body:JSON.stringify({active:notificationToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const updateButton=event.target.closest("[data-app-update]");
    if(updateButton){openModal(`<h2>Обновить APK</h2><form id="updateApkForm" data-app-id="${updateButton.dataset.appUpdate}"><label>Версия<input name="version" required></label><label>Version code<input name="version_code" type="number" min="1" required></label><label>Минимальный Android<input name="min_android"></label><label>Что нового<textarea name="release_notes"></textarea></label><label>APK<input name="apk" type="file" accept=".apk,application/vnd.android.package-archive" required></label><progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden></p><button class="primary-button full-button" type="submit">Загрузить обновление</button></form>`);return;}
    const versionsButton=event.target.closest("[data-app-versions]");
    if(versionsButton){request("/admin/apps/"+versionsButton.dataset.appVersions+"/versions").then(d=>openModal("<h2>История версий</h2>"+(d.versions||[]).map(v=>"<p>v"+escapeHTML(v.version)+" · "+escapeHTML(v.created_at)+"<br>"+escapeHTML(v.release_notes||"")+"</p>").join("") )).catch(e=>toast(e.message));return;}
    const adToggle=event.target.closest("[data-ad-toggle]");
    if(adToggle){request("/admin/ads/"+adToggle.dataset.adToggle,{method:"PATCH",body:JSON.stringify({active:adToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const channelToggle=event.target.closest("[data-channel-toggle]");
    if(channelToggle){request("/admin/channels/"+channelToggle.dataset.channelToggle,{method:"PATCH",body:JSON.stringify({enabled:channelToggle.dataset.enabled==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const userBlock=event.target.closest("[data-user-block]");
    if(userBlock){request("/admin/users/"+userBlock.dataset.userBlock,{method:"PATCH",body:JSON.stringify({blocked:userBlock.dataset.blocked==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const feedbackResolve=event.target.closest("[data-feedback-resolve]");
    if(feedbackResolve){request("/admin/feedback/"+feedbackResolve.dataset.feedbackResolve,{method:"PATCH",body:JSON.stringify({status:"resolved"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const adminTab = event.target.closest("[data-admin-tab]");
    if (adminTab) {
      $$(".admin-tab").forEach(el => el.classList.toggle("active", el === adminTab));
      $$(".admin-panel").forEach(el => el.classList.toggle(
        "active",
        el.id === `adminPanel-${adminTab.dataset.adminTab}`
      ));
    }
  });

  $("#homeSearchForm")?.addEventListener("submit", event => {
    event.preventDefault();
    state.search = $("#homeSearch").value.trim();
    state.category = "all";
    state.pageNumber = 1;
    $("#catalogSearch").value = state.search;
    navigate("catalog");
    renderCatalog();
  });

  $("#catalogSearchForm")?.addEventListener("submit", event => {
    event.preventDefault();
    state.search = $("#catalogSearch").value.trim();
    state.pageNumber = 1;
    renderCatalog();
  });

  $("#catalogSearch")?.addEventListener("input", event => {
    state.search = event.target.value.trim();
    state.pageNumber = 1;
    renderCatalog();
  });

  $("#categoryFilter")?.addEventListener("change", event => {
    state.category = event.target.value || "all";
    state.pageNumber = 1;
    renderCatalog();
  });

  $("#sortFilter")?.addEventListener("change", event => {
    state.sort = event.target.value || "popular";
    renderCatalog();
  });

  $("#loadMoreButton")?.addEventListener("click", () => {
    state.pageNumber++;
    renderCatalog();
  });

  $("#headerAvatar")?.addEventListener("click", () => navigate("profile"));
  $("#detailsBackButton")?.addEventListener("click", () => navigate("catalog"));
  $("#notificationButton")?.addEventListener("click", () => navigate("notifications"));
  $("#modalClose")?.addEventListener("click", closeModal);

  $("#modalOverlay")?.addEventListener("click", event => {
    if (event.target.id === "modalOverlay") closeModal();
  });

  $("#feedbackButton")?.addEventListener("click", sendFeedback);
  $("#contactButton")?.addEventListener("click", () => {
    const username = "Appnest1_bot";
    if (tg?.openTelegramLink) {
      tg.openTelegramLink(`https://t.me/${username}`);
    } else {
      window.open(`https://t.me/${username}`, "_blank");
    }
  });

  $("#historyButton")?.addEventListener("click", () => navigate("history"));
  $("#addAppButton")?.addEventListener("click", adminAddAppForm);

  document.addEventListener("change",event=>{if(event.target.id==="subscriptionMode")request("/admin/subscription-mode",{method:"PUT",body:JSON.stringify({mode:event.target.value})}).catch(e=>toast(e.message));if(event.target.id==="subscriptionsEnabled"){const toggle=event.target;toggle.disabled=true;request("/admin/subscriptions-enabled",{method:"PUT",body:JSON.stringify({enabled:toggle.checked})}).then(()=>toast(toggle.checked?"Проверка подписки включена":"Проверка подписки выключена")).catch(e=>{toggle.checked=!toggle.checked;toast(e.message);}).finally(()=>{toggle.disabled=false;});}});
  $("#languageSelect")?.addEventListener("change", event => {
    setLanguage(event.target.value);
  });

  document.addEventListener("submit", event => {
    if (event.target.id === "addAppForm") {
      event.preventDefault();
      submitApp(event.target);
    }

    const form=event.target;
    if(form.id==="editAppForm"){event.preventDefault();const data=new FormData(form),appId=Number(form.dataset.appId),payload={title:data.get("title"),description:data.get("description"),category:data.get("category"),developer:data.get("developer")},button=form.querySelector("button");button.disabled=true;const status=$("#uploadStatus");if(status)status.hidden=false;(async()=>{if(!form.dataset.metadataSaved){await request("/admin/apps/"+appId,{method:"PATCH",body:JSON.stringify(payload)});form.dataset.metadataSaved="1";}const media=[[data.get("icon"),"icon"],[data.get("banner"),"banner"],...[...(data.getAll("screenshots")||[])].map(file=>[file,"screenshot"])];let next=Number(form.dataset.mediaIndex)||0;for(;next<media.length;next++){const [file,kind]=media[next];if(file instanceof File&&file.size)await uploadFileMultipart(file,kind,{app_id:appId},setUploadProgress);form.dataset.mediaIndex=String(next+1);}closeModal();toast("Изменения сохранены");await loadAdmin();await loadApps();})().catch(e=>{if(status)status.textContent="Ошибка: "+e.message+" · Повторите сохранение — завершённые этапы будут пропущены";button.disabled=false;toast(e.message);});}
    if(form.id==="updateApkForm"){event.preventDefault();const d=new FormData(form),file=d.get("apk"),button=form.querySelector("button");button.disabled=true;const status=$("#uploadStatus");status.hidden=false;uploadFileMultipart(file,"apk",{app_id:Number(form.dataset.appId),version:d.get("version"),version_code:Number(d.get("version_code")),min_android:d.get("min_android"),release_notes:d.get("release_notes")},setUploadProgress).then(()=>{closeModal();toast("Обновление загружено");loadAdmin();loadApps();}).catch(e=>{status.textContent="Ошибка: "+e.message+" · Нажмите повторить";button.disabled=false;button.textContent="Повторить загрузку";toast(e.message);});}
    if(form.id==="categoryForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/categories",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if(form.id==="channelForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/channels",{method:"POST",body:JSON.stringify(d)}).then(data=>{toast(data.message||"Канал добавлен");loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="channelVerifyForm"){event.preventDefault();const button=form.querySelector("button"),result=$("#channelVerifyResult");button.disabled=true;result.textContent="Проверяем права бота…";request("/admin/diagnostics/channel",{method:"POST",body:JSON.stringify({chat_id:new FormData(form).get("chat_id")})}).then(data=>{result.textContent="Канал подключён: "+data.channel.title+" · ID "+data.channel.id+". Обязательная подписка выключена.";toast("Бот подтверждён как администратор");loadAdmin();}).catch(e=>{result.textContent=e.message;toast(e.message);}).finally(()=>{button.disabled=false;});}
    if(form.id==="editAdForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);d.priority=Number(d.priority)||0;request("/admin/ads/"+form.dataset.adId,{method:"PATCH",body:JSON.stringify(d)}).then(()=>{closeModal();loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="sponsorForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.active=!!form.querySelector('[name="active"]').checked;d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);request("/admin/sponsors",{method:"POST",body:JSON.stringify(d)}).then(()=>{toast("Спонсорская кампания создана");loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="adForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);request("/admin/ads",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if(form.id==="notificationForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/notifications",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if (event.target.id === "feedbackForm") {
      event.preventDefault();
      submitFeedback(event.target);
    }
  });

  try {
    state.language = localStorage.getItem("appnest-language") || "ru";
    if ($("#languageSelect")) $("#languageSelect").value = state.language;
  } catch {}

  const translationObserver = new MutationObserver(records=>{for(const record of records){if(record.addedNodes.length) applyTranslations(record.target.nodeType===1?record.target:record.target.parentElement||document);}});
  translationObserver.observe(document.body,{childList:true,subtree:true});

  async function start() {
    await Promise.all([
      loadCategories(),
      loadApps(),
      loadProfileData(),
      loadAds()
    ]);

    renderProfile();
    applyTranslations();
    if(new URLSearchParams(window.location.search).get("admin")==="1"&&state.isAdmin){navigate("admin");window.history.replaceState({}, "", window.location.pathname);}
  }

  start();
})();+Number(x.price_usd||0).toFixed(2)+'</small><small>'+escapeHTML(x.status)+' · '+escapeHTML(x.payment_status)+'</small></div><div class="admin-actions">'+(x.status==="pending"?'<button data-promotion-action="'+x.id+'" data-status="approved">Одобрить</button><button data-promotion-action="'+x.id+'" data-status="rejected">Отклонить</button>':"")+(x.payment_status==="unpaid"?'<button data-promotion-payment="'+x.id+'" data-payment="paid">Оплата получена</button>':"")+'</div></article>';
    }).join("")||'<p class="admin-empty">Заявок на продвижение пока нет.</p>';
    const planRows=(developerPlans.plans||[]).map(x=>'<article class="admin-data-row"><div><strong>'+escapeHTML(x.first_name||x.user_id)+' — '+(x.plan_key==="pro_year"?"Developer Pro / год":"Developer Pro / месяц")+'</strong><small> (audit.events || []).map(event => '<article class="admin-audit-row"><strong>' + escapeHTML(event.action) + '</strong><span>' + escapeHTML(event.target||"—") + '</span><small>' + escapeHTML(event.created_at||"") + ' · ID ' + escapeHTML(event.actor_id||"") + '</small></article>').join("") || '<p class="admin-empty">Журнал пока пуст.</p>';
    const analytics = $("#adminAnalytics");
    if (analytics) analytics.innerHTML = notice("overview") + (result.overview ? (
      '<div class="admin-metric-grid"><p>Пользователи: <strong>' + (Number(data.users_count)||0) + '</strong></p><p>Опубликовано: <strong>' + (Number(data.apps_count)||0) + '</strong></p><p>Скачивания: <strong>' + (Number(data.downloads_count)||0) + '</strong></p></div><h3>Скачивания по дням</h3><div class="admin-chart">' + dailyBars + '</div><h3>Рекламные кампании</h3>' + campaignRows
    ) : "") + '<h3>Последние действия администратора</h3>' + (failures.audit ? notice("audit") : auditRows);

    let extra = $("#adminExtras");
    if (!extra) {
      extra = document.createElement("section");
      extra.id = "adminExtras";
      extra.className = "admin-extras";
      $("#page-admin").append(extra);
    }
    extra.innerHTML = `
      <div class="admin-section-heading"><span class="eyebrow">WORKSPACE</span><h2>Управление платформой</h2><p>Каждый раздел работает независимо — сбой одного не блокирует остальные.</p></div>
      <div class="admin-tabs admin-extra-tabs">
        <button data-extra-tab="categories">Категории</button><button data-extra-tab="channels">Каналы</button><button data-extra-tab="ads">Реклама</button><button data-extra-tab="sponsors">Спонсоры</button><button data-extra-tab="users">Пользователи</button><button data-extra-tab="notifications">Уведомления</button><button data-extra-tab="audit">Журнал</button><button data-extra-tab="telegram">Telegram</button>
      </div>
      <section data-extra-panel="categories"><h3>Категории</h3>${notice("categories")}<form id="categoryForm"><input name="slug" placeholder="slug" required><input name="title" placeholder="Название" required><input name="icon" placeholder="Иконка"><button>Добавить</button></form><div>${(categories.categories||[]).map(c=>`<article class="admin-data-row"><strong>${escapeHTML(c.title)} <small>(${escapeHTML(c.slug)})</small></strong><div class="admin-actions"><button data-category-edit="${c.id}" data-title="${escapeHTML(c.title)}" data-icon="${escapeHTML(c.icon||"")}">Изменить</button><button data-category-delete="${c.id}">Удалить</button></div></article>`).join("") || (failures.categories ? "" : '<p class="admin-empty">Категорий пока нет.</p>')}</div></section>
      <section data-extra-panel="channels" hidden><h3>Обязательные каналы</h3>${notice("overview")}<form id="channelForm"><input name="chat_id" placeholder="@channel или -100…" required><input name="title" placeholder="Название" required><input name="invite_url" placeholder="https://t.me/..." required><button>Добавить канал</button></form><label>Условие подписки<select id="subscriptionMode"><option value="all">На все каналы</option><option value="any">На любой канал</option></select></label><label class="setting-row"><input id="subscriptionsEnabled" type="checkbox"> Требовать подписку при скачивании</label><div>${(data.channels||[]).map(c=>`<article class="admin-data-row"><strong>${escapeHTML(c.title)} <small>· ${c.enabled?"включён":"выключен"}</small></strong><div class="admin-actions"><button data-channel-toggle="${c.id}" data-enabled="${c.enabled?0:1}">${c.enabled?"Отключить":"Включить"}</button><button data-channel-delete="${c.id}">Удалить</button></div></article>`).join("") || (failures.overview ? "" : '<p class="admin-empty">Каналы не добавлены.</p>')}</div></section>
      <section data-extra-panel="ads" hidden><h3>Рекламная кампания</h3><form id="adForm"><input name="title" placeholder="Название кампании" required><select name="kind"><option value="banner">Баннер</option><option value="channel">Telegram-канал</option><option value="task">Задание</option></select><input name="creative_url" placeholder="URL изображения (необязательно)"><input name="target_url" placeholder="HTTPS ссылка" required><label>Начало<input name="starts_at" type="datetime-local" required></label><label>Окончание<input name="ends_at" type="datetime-local" required></label><button>Создать кампанию</button></form><p>Частота: не более 3 показов одного объявления пользователю в день.</p>${notice("overview")}</section>
      <section data-extra-panel="sponsors" hidden>
        <h3>Спонсорские кампании</h3>
        <p>Оплата за подтверждённого нового подписчика или фиксированное размещение. Бот должен быть администратором канала с правом приглашать пользователей.</p>
        <form id="sponsorForm">
          <label>Компания / спонсор<input name="sponsor_name" maxlength="120" required></label>
          <label>Заголовок предложения<input name="title" maxlength="120" required></label>
          <label>Описание<textarea name="description" maxlength="1000"></textarea></label>
          <label>Telegram-канал (@username или -100…)<input name="channel_id" required></label>
          <label>Ссылка на канал<input name="target_url" type="url" required placeholder="https://t.me/channel"></label>
          <label>Логотип URL<input name="creative_url" type="url"></label>
          <label>Модель оплаты<select name="pricing_model"><option value="cpa">За активного подписчика</option><option value="fixed">Фиксированная цена</option></select></label>
          <label>Цена за подписчика (USD)<input name="price_per_subscriber" type="number" min="0" step="0.01" value="0"></label>
          <label>Фиксированная цена (USD)<input name="fixed_price" type="number" min="0" step="0.01" value="0"></label>
          <label>Цель подписчиков (0 = без лимита)<input name="subscriber_goal" type="number" min="0" value="0"></label>
          <label>Начало<input name="starts_at" type="datetime-local" required></label>
          <label>Окончание<input name="ends_at" type="datetime-local" required></label>
          <label class="setting-row"><input name="active" type="checkbox"> Запустить сразу</label>
          <button class="primary-button full-button">Создать кампанию</button>
        </form>
        <hr><h3>Учёт подписок Telegram</h3>
        <p>Добавь <code>SPONSOR_WEBHOOK_SECRET</code> в Cloudflare Worker Secrets. Если у бота уже есть другой webhook, APPNEST не заменит его автоматически.</p>
        <p>Состояние: <strong>${sponsors.webhook?.sponsor_endpoint_active?"подключён":(sponsors.webhook?.url?"уже занят другим webhook":"не подключён")}</strong></p>
        <button type="button" class="secondary-button" id="setupSponsorWebhook">Подключить учёт подписок</button><div id="sponsorWebhookStatus" role="status"></div>
        <h3>Кампании</h3>${sponsorRows}
      </section>
      <section data-extra-panel="users" hidden><h3>Пользователи</h3>${notice("users")}${(users.users||[]).map(u=>`<article class="admin-data-row"><div><strong>${escapeHTML(u.first_name)} @${escapeHTML(u.username||"")}</strong><small>${escapeHTML(u.telegram_id)} · ${u.is_blocked?"заблокирован":"активен"}</small></div><button data-user-block="${escapeHTML(u.telegram_id)}" data-blocked="${u.is_blocked?0:1}">${u.is_blocked?"Разблокировать":"Заблокировать"}</button></article>`).join("") || (failures.users ? "" : '<p class="admin-empty">Пользователей пока нет.</p>')}</section>
      <section data-extra-panel="notifications" hidden><h3>Уведомления</h3>${notice("notifications")}<form id="notificationForm"><input name="title" placeholder="Заголовок" required><textarea name="message" placeholder="Сообщение" required></textarea><button>Опубликовать</button></form><h3>Опубликованные уведомления</h3>${(notifications.notifications||[]).map(n=>`<article class="admin-data-row"><strong>${escapeHTML(n.title)} <small>· ${n.active?"активно":"скрыто"}</small></strong><button data-notification-toggle="${n.id}" data-active="${n.active?0:1}">${n.active?"Скрыть":"Показать"}</button></article>`).join("") || (failures.notifications ? "" : '<p class="admin-empty">Уведомлений пока нет.</p>')}</section>
      <section data-extra-panel="audit" hidden><h3>Журнал действий</h3>${notice("audit")}${auditRows}</section>
      <section data-extra-panel="telegram" hidden><h3>Подключение Telegram</h3><p>Установить кнопку запуска APPNEST в меню бота.</p><button class="primary-button" id="telegramMenuButton" type="button">Установить кнопку «Открыть APPNEST»</button><hr><h3>Проверка канала</h3><p>Добавь бота администратором канала. Обязательная подписка останется выключенной до твоего решения.</p><form id="channelVerifyForm"><input name="chat_id" placeholder="@username или ссылка на канал" required><button class="secondary-button">Проверить и подключить канал</button></form><div id="channelVerifyResult"></div><hr><h3>Диагностика APPNEST</h3><button type="button" class="secondary-button" id="runDiagnostics">Проверить API, D1, R2 и Telegram</button><div id="diagnosticsResult"></div><hr><h3>Резервный доступ администратора</h3><p>Одноразовые коды для входа, если Telegram и обычный вход недоступны.</p><button type="button" class="secondary-button" id="generateRecoveryCodes">Создать 8 резервных кодов</button><button type="button" class="secondary-button" id="revokeRecoveryCodes">Отозвать все коды</button></section>`;
    const modeSelect = $("#subscriptionMode");
    if (modeSelect) modeSelect.value = data.subscription_mode || "all";
    const subscriptionsToggle = $("#subscriptionsEnabled");
    if (subscriptionsToggle) subscriptionsToggle.checked = subscriptionSetting.enabled === true;
    $("#adminAppsList")?.querySelectorAll(".admin-actions button").forEach(button => button.classList.add("secondary-button"));
    if (Object.keys(failures).length) {
      const count = Object.keys(failures).length;
      toast("Админка открыта. Не загрузилось разделов: " + count);
    }
  }

  function adminAddAppForm() {
    if (!state.isAdmin) return;

    openModal(`
      <h2>Добавить приложение</h2>
      <form id="addAppForm">
        <label>Название<input name="title" required maxlength="100"></label>
        <label>Описание<textarea name="description" required maxlength="5000"></textarea></label>
        <label>Разработчик<input name="developer" maxlength="120"></label>
        <label>Категория<select name="category">${(state.categories?.length?state.categories:[{slug:"productivity",title:"Продуктивность"},{slug:"games",title:"Игры"},{slug:"tools",title:"Инструменты"},{slug:"other",title:"Другое"}]).map(c=>`<option value="${escapeHTML(c.slug)}">${escapeHTML(c.title)}</option>`).join("")}</select></label>
        <label>Версия<input name="version" placeholder="1.0.0" required></label>
        <label>Version code<input name="version_code" type="number" min="1" required></label>
        <label>Минимальный Android<input name="min_android" placeholder="8.0"></label>
        <label>Описание обновления<textarea name="release_notes" maxlength="2000"></textarea></label>
        <label>APK-файл<input name="apk" type="file" accept=".apk,application/vnd.android.package-archive" required></label>
        <label>Иконка<input name="icon" type="file" accept="image/png,image/jpeg,image/webp"></label>
        <label>Баннер<input name="banner" type="file" accept="image/png,image/jpeg,image/webp"></label>
        <label>Скриншоты<input name="screenshots" type="file" accept="image/png,image/jpeg,image/webp" multiple></label>
        <progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden>Подготовка загрузки</p>
        <button class="primary-button full-button" type="submit">Загрузить и опубликовать</button>
      </form>
    `);
  }

  async function submitApp(form) {
    const data=new FormData(form),apk=data.get("apk"),icon=data.get("icon"),banner=data.get("banner"),screens=[...(data.getAll("screenshots")||[])].filter(x=>x instanceof File&&x.size);
    const button=form.querySelector('button[type="submit"]');if(button)button.disabled=true;
    const status=$("#uploadStatus");if(status)status.hidden=false;
    try{
      if(!form.dataset.appId){
        if(!(apk instanceof File)||!apk.size)throw new Error("Выберите APK-файл");
        const result=await uploadFileMultipart(apk,"apk",{version:data.get("version"),version_code:Number(data.get("version_code")),min_android:data.get("min_android"),release_notes:data.get("release_notes"),metadata:{title:data.get("title"),description:data.get("description"),developer:data.get("developer"),category:data.get("category")}},setUploadProgress);
        form.dataset.appId=String(result.app_id);
      }
      const appId=Number(form.dataset.appId);
      const media=[[icon,"icon"],[banner,"banner"],...screens.map(file=>[file,"screenshot"])];
      let next=Number(form.dataset.mediaIndex)||0;
      for(;next<media.length;next++){
        const [file,kind]=media[next];
        if(file instanceof File&&file.size)await uploadFileMultipart(file,kind,{app_id:appId},setUploadProgress);
        form.dataset.mediaIndex=String(next+1);
      }
      if(!form.dataset.published){
        await request("/admin/apps/"+appId,{method:"PATCH",body:JSON.stringify({status:"published"})});
        form.dataset.published="1";
      }
      closeModal();toast("Приложение загружено и опубликовано");
      await loadApps();await loadAdmin();
    }catch(error){
      if(status)status.textContent="Ошибка: "+error.message+" · Повторите загрузку — завершённые этапы будут пропущены";
      if(button){button.disabled=false;button.textContent="Повторить загрузку";}
      toast(error.message||"Ошибка загрузки");
    }
  }

  async function sendFeedback() {
    openModal(`
      <h2>Обратная связь</h2>
      <form id="feedbackForm">
        <label>Сообщение
          <textarea name="message" required maxlength="2000"
            placeholder="Опишите проблему или предложение..."></textarea>
        </label>
        <button class="primary-button full-button" type="submit">Отправить</button>
      </form>
    `);
  }

  async function submitFeedback(form) {
    const message = new FormData(form).get("message")?.toString().trim();
    if (!message) return;

    try {
      await request("/feedback", {
        method: "POST",
        body: JSON.stringify({ message })
      });
      closeModal();
      toast("Сообщение отправлено");
    } catch (error) {
      toast(error.message || "Не удалось отправить сообщение");
    }
  }

  const translations = {
    tj: {
      "Главная":"Асосӣ","Каталог":"Феҳрист","Избранное":"Маҳбубҳо","Профиль":"Профил",
      "Открой что-то":"Чизи навро","новое.":"кашф кун.","Лучшие приложения в одном месте.":"Барномаҳои беҳтарин дар як ҷо.",
      "Найти приложение...":"Барномаро ҷустуҷӯ кунед...","Найти":"Ҷустуҷӯ","Категории":"Категорияҳо",
      "Все":"Ҳама","Популярное":"Машҳур","Недавно добавлены":"Ба наздикӣ илова шуд",
      "Продуктивность":"Самаранокӣ","Игры":"Бозиҳо","Инструменты":"Асбобҳо","Другое":"Дигар",
      "Исследуй приложения и находи полезные инструменты.":"Барномаҳоро омӯзед ва воситаҳои муфидро пайдо кунед.",
      "Название или описание...":"Ном ё тавсиф...","Все категории":"Ҳамаи категорияҳо",
      "Сначала новые":"Аввал навҳо","Популярные":"Машҳур","По названию":"Аз рӯи ном",
      "Ничего не найдено":"Ҳеҷ чиз ёфт нашуд","Пока здесь пусто":"Ҳоло холӣ аст",
      "Открыть каталог":"Кушодани феҳрист","Язык приложения":"Забони барнома",
      "Выбери удобный язык":"Забони мувофиқро интихоб кунед","История скачиваний":"Таърихи боргириҳо",
      "Обратная связь":"Алоқа","Связаться с нами":"Бо мо тамос гиред",
      "Открыть панель управления":"Кушодани панели идоракунӣ","Уведомления":"Огоҳиномаҳо",
      "Загрузки":"Боргириҳо","Назад":"Бозгашт","Пока нет уведомлений":"Ҳоло огоҳинома нест",
      "Администрирование":"Идоракунӣ","Добавить приложение":"Иловаи барнома","Отзывы":"Шарҳҳо",
      "Статистика":"Омор","Приложения":"Барномаҳо","Пользователи":"Истифодабарандагон",
      "Скачивания":"Боргириҳо","Настройки":"Танзимот","Избранное.":"Маҳбубҳо.",
      "Подготавливаем APPNEST":"APPNEST омода шуда истодааст","Приложения, которые ты сохранил.":"Барномаҳое, ки нигоҳ доштаед.",
      "Пока здесь пусто":"Ҳоло ин ҷо холӣ аст","Добавляй приложения в избранное, чтобы быстро находить их.":"Барномаҳоро ба маҳбубҳо илова кунед, то зуд пайдо кунед.",
      "Пользователь":"Истифодабаранда","APPNEST MEMBER":"УЗВИ APPNEST","Твои последние загрузки":"Боргириҳои охирини шумо",
      "Сообщить о проблеме или предложить идею":"Дар бораи мушкилот хабар диҳед ё пешниҳод фиристед",
      "Управление каталогом и платформой.":"Идоракунии феҳрист ва платформа.","Здесь появятся приложения, которые ты скачивал.":"Барномаҳои боркардаи шумо дар ин ҷо пайдо мешаванд.",
      "Важные новости и обновления появятся здесь.":"Хабарҳо ва навсозиҳои муҳим дар ин ҷо пайдо мешаванд.",
      "Административная панель APPNEST.":"Панели идоракунии APPNEST.","Скачать приложение":"Боргирии барнома",
      "В избранное":"Ба маҳбубҳо","Убрать из избранного":"Аз маҳбубҳо хориҷ кардан","Версия:":"Версия:","Размер:":"Андоза:",
      "Что нового":"Чӣ нав аст","История версий":"Таърихи версияҳо","Подписка на каналы":"Обуна ба каналҳо",
      "Открыть канал":"Кушодани канал","Проверить снова":"Боз санҷидан","Реклама":"Реклама",
      "Добавить приложение":"Илова кардани барнома","Опубликовать":"Нашр кардан","Загрузить обновление":"Бор кардани навсозӣ",
      "Обновить APK":"Нав кардани APK","Архив":"Бойгонӣ","Изменить":"Тағйир додан","Версии":"Версияҳо",
      "Категории":"Категорияҳо","Каналы":"Каналҳо","Пользователи":"Истифодабарандагон","Уведомления":"Огоҳиномаҳо",
      "На все каналы":"Ба ҳамаи каналҳо","На любой канал":"Ба яке аз каналҳо","Добавить канал":"Илова кардани канал",
      "Новое уведомление":"Огоҳиномаи нав","Опубликованные уведомления":"Огоҳиномаҳои нашршуда",
      "Заблокировать":"Маҳкам кардан","Разблокировать":"Кушодани дастрасӣ","Выключить":"Хомӯш кардан","Включить":"Фаъол кардан",
      "Удалить":"Нест кардан","Закрыть":"Пӯшидан","Сохранить":"Нигоҳ доштан","Начало":"Оғоз","Окончание":"Анҷом",
      "Кампании":"Маъракаҳо","Последние действия администратора":"Амалҳои охирини маъмур",
      "Скачивания по дням":"Боргириҳо аз рӯи рӯз","Пока нет данных о скачиваниях.":"Ҳоло маълумоти боргирӣ нест.","Журнал действий":"Сабти амалҳо",
      "Редактировать кампанию":"Тағйири маърака","Баннер":"Баннер","Telegram-канал":"Канали Telegram","Задание":"Вазифа",
      "Изображение URL":"Суроғаи тасвир","Целевая HTTPS-ссылка":"Пайванди HTTPS","Приоритет":"Афзалият",
      "Сохранить кампанию":"Нигоҳ доштани маърака","Редактировать приложение":"Тағйири барнома",
      "Новая иконка":"Нишонаи нав","Новый баннер":"Баннери нав","Добавить скриншоты":"Илова кардани аксҳои экран",
      "Сохранить изменения":"Нигоҳ доштани тағйирот","Версия APK изменяется через «Обновить APK».":"Версияи APK тавассути «Нав кардани APK» иваз мешавад.",
      "Приложение загружено и опубликовано":"Барнома бор ва нашр шуд","Обновление загружено":"Навсозӣ бор шуд",
      "Изменения сохранены":"Тағйирот нигоҳ дошта шуд","Сообщение отправлено":"Паём фиристода шуд",
      "Проверьте сеть и нажмите «Повторить»":"Шабакаро санҷед ва «Такрор» -ро пахш кунед",
      "Повторите загрузку — завершённые этапы будут пропущены":"Боргириро такрор кунед — марҳилаҳои анҷомшуда гузаронида мешаванд",
      "Не удалось скачать приложение":"Боргирии барнома муяссар нашуд","Ошибка сервера":"Хатои сервер",
      "Частота: не более 3 показов одного объявления пользователю в день.":"Басомад: як эълон барои ҳар корбар дар як рӯз на бештар аз 3 маротиба нишон дода мешавад.",
      "Пока приложений нет.":"Ҳоло барнома нест.",
      "Не удалось загрузить каталог. Проверьте подключение и повторите попытку.":"Феҳристро бор кардан нашуд. Пайвастро санҷед ва дубора кӯшиш кунед.",
      "Приложение не найдено":"Барнома ёфт нашуд","Не удалось изменить избранное":"Маҳбубҳоро тағйир додан нашуд",
      "Ошибка части":"Хатои қисми файл","Сетевая ошибка при загрузке части":"Ҳангоми бор кардани қисми файл хатои шабака",
      "Загрузка отменена":"Боргирӣ бекор карда шуд","Не удалось загрузить часть":"Қисми файл бор карда нашуд",
      "подпишитесь":"обуна шавед","Обязательные каналы":"Каналҳои ҳатмӣ","Условие подписки":"Шарти обуна",
      "активен":"фаъол","скрыто":"пинҳон","включён":"фаъол","выключен":"ғайрифаъол",
      "Отключить":"Хомӯш кардан","Скрыть":"Пинҳон кардан","Показать":"Намоиш додан",
      "Рекламная кампания":"Маъракаи рекламавӣ","Новое уведомление":"Огоҳиномаи нав",
      "Не удалось загрузить панель:":"Панелро бор кардан нашуд:",
      "Описание обновления":"Тавсифи навсозӣ","Загрузить и опубликовать":"Бор кардан ва нашр намудан",
      "Выберите APK-файл":"Файли APK-ро интихоб кунед","Опишите проблему или предложение...":"Мушкилот ё пешниҳоди худро тавсиф кунед...",
      "Язык изменён":"Забон иваз шуд","Не удалось скачать приложение":"Боргирии барнома муяссар нашуд",
      "Приложение загружено и опубликовано":"Барнома бор ва нашр шуд","Сообщение отправлено":"Паём фиристода шуд",

      "Название":"Ном","Описание":"Тавсиф","Разработчик":"Таҳиягар","Категория":"Категория","Версия":"Версия","Размер":"Андоза","Минимальный Android":"Android-и ҳадди ақал","Что нового":"Чӣ нав аст","APK-файл":"Файли APK","Иконка":"Нишона","Баннер":"Баннер","Скриншоты":"Суратҳои экран","Обновить APK":"Нав кардани APK","Загрузить обновление":"Бор кардани навсозӣ","Проверить снова":"Боз санҷидан","Начало":"Оғоз","Окончание":"Анҷом"
    },
    en: {
      "Главная":"Home","Каталог":"Catalog","Избранное":"Favorites","Профиль":"Profile",
      "Открой что-то":"Discover something","новое.":"new.","Лучшие приложения в одном месте.":"The best apps in one place.",
      "Найти приложение...":"Search apps...","Найти":"Search","Категории":"Categories",
      "Все":"All","Популярное":"Popular","Недавно добавлены":"Recently added",
      "Продуктивность":"Productivity","Игры":"Games","Инструменты":"Tools","Другое":"Other",
      "Исследуй приложения и находи полезные инструменты.":"Explore apps and find useful tools.",
      "Название или описание...":"Name or description...","Все категории":"All categories",
      "Сначала новые":"Newest first","Популярные":"Popular","По названию":"By name",
      "Ничего не найдено":"Nothing found","Пока здесь пусто":"Nothing here yet",
      "Открыть каталог":"Open catalog","Язык приложения":"App language",
      "Выбери удобный язык":"Choose your preferred language","История скачиваний":"Download history",
      "Обратная связь":"Feedback","Связаться с нами":"Contact us",
      "Открыть панель управления":"Open admin panel","Уведомления":"Notifications",
      "Загрузки":"Downloads","Назад":"Back","Пока нет уведомлений":"No notifications yet",
      "Администрирование":"Administration","Добавить приложение":"Add app","Отзывы":"Feedback",
      "Статистика":"Analytics","Приложения":"Apps","Пользователи":"Users",
      "Скачивания":"Downloads","Настройки":"Settings","Избранное.":"Favorites.",
      "Подготавливаем APPNEST":"Preparing APPNEST","Приложения, которые ты сохранил.":"Apps you have saved.",
      "Добавляй приложения в избранное, чтобы быстро находить их.":"Save apps to find them quickly.",
      "Пользователь":"User","APPNEST MEMBER":"APPNEST MEMBER","Твои последние загрузки":"Your recent downloads",
      "Сообщить о проблеме или предложить идею":"Report a problem or suggest an idea",
      "Управление каталогом и платформой.":"Manage the catalog and platform.","Здесь появятся приложения, которые ты скачивал.":"Apps you download will appear here.",
      "Важные новости и обновления появятся здесь.":"Important news and updates will appear here.",
      "Административная панель APPNEST.":"APPNEST admin panel.","Скачать приложение":"Download app",
      "В избранное":"Add to favorites","Убрать из избранного":"Remove from favorites","Что нового":"What's new",
      "История версий":"Version history","Подписка на каналы":"Channel subscriptions","Открыть канал":"Open channel",
      "Проверить снова":"Check again","Реклама":"Advertisement","Добавить приложение":"Add app",
      "Опубликовать":"Publish","Загрузить обновление":"Upload update","Обновить APK":"Update APK",
      "Архив":"Archive","Изменить":"Edit","Версии":"Versions","Категории":"Categories","Каналы":"Channels",
      "Пользователи":"Users","Уведомления":"Notifications","На все каналы":"All channels","На любой канал":"Any channel",
      "Добавить канал":"Add channel","Новое уведомление":"New notification","Опубликованные уведомления":"Published notifications",
      "Заблокировать":"Block","Разблокировать":"Unblock","Выключить":"Disable","Включить":"Enable",
      "Удалить":"Delete","Закрыть":"Close","Сохранить":"Save","Название":"Name","Описание":"Description","Разработчик":"Developer","Категория":"Category","Версия":"Version","Размер":"Size","Минимальный Android":"Minimum Android","Что нового":"Release notes","APK-файл":"APK file","Иконка":"Icon","Баннер":"Banner","Скриншоты":"Screenshots"      ,"Кампании":"Campaigns","Последние действия администратора":"Recent administrator activity",
      "Скачивания по дням":"Downloads by day","Пока нет данных о скачиваниях.":"No download data yet.","Журнал действий":"Activity log",
      "Редактировать кампанию":"Edit campaign","Telegram-канал":"Telegram channel","Задание":"Task",
      "Изображение URL":"Creative image URL","Целевая HTTPS-ссылка":"Target HTTPS URL","Приоритет":"Priority",
      "Сохранить кампанию":"Save campaign","Редактировать приложение":"Edit app","Новая иконка":"New icon",
      "Новый баннер":"New banner","Добавить скриншоты":"Add screenshots","Сохранить изменения":"Save changes",
      "Версия APK изменяется через «Обновить APK».":"APK version is changed using “Update APK”.",
      "Приложение загружено и опубликовано":"App uploaded and published","Обновление загружено":"Update uploaded",
      "Изменения сохранены":"Changes saved","Сообщение отправлено":"Message sent",
      "Проверьте сеть и нажмите «Повторить»":"Check your connection and retry",
      "Повторите загрузку — завершённые этапы будут пропущены":"Retry the upload; completed stages will be skipped",
      "Не удалось скачать приложение":"Could not download the app","Ошибка сервера":"Server error",
      "Частота: не более 3 показов одного объявления пользователю в день.":"Frequency: each user sees an ad no more than 3 times per day.",
      "Пока приложений нет.":"No apps yet.",
      "Не удалось загрузить каталог. Проверьте подключение и повторите попытку.":"Could not load the catalog. Check your connection and try again.",
      "Приложение не найдено":"App not found","Не удалось изменить избранное":"Could not update favorites",
      "Ошибка части":"Upload part error","Сетевая ошибка при загрузке части":"Network error while uploading a part",
      "Загрузка отменена":"Upload cancelled","Не удалось загрузить часть":"Could not upload part",
      "подпишитесь":"subscribe","Обязательные каналы":"Required channels","Условие подписки":"Subscription requirement",
      "активен":"active","скрыто":"hidden","включён":"enabled","выключен":"disabled",
      "Отключить":"Disable","Скрыть":"Hide","Показать":"Show","Рекламная кампания":"Ad campaign",
      "Новое уведомление":"New notification","Не удалось загрузить панель:":"Could not load admin panel:",
      "Описание обновления":"Release notes","Загрузить и опубликовать":"Upload and publish",
      "Выберите APK-файл":"Choose an APK file","Опишите проблему или предложение...":"Describe a problem or suggestion...",
      "Язык изменён":"Language updated","Не удалось скачать приложение":"Could not download the app",
      "Приложение загружено и опубликовано":"App uploaded and published","Сообщение отправлено":"Message sent"
    }
  };
  function applyTranslations(root=document) {
    const dict=translations[state.language]||{};
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    const nodes=[];while(walker.nextNode())nodes.push(walker.currentNode);
    for(const node of nodes){if(node.__appnestOriginal===undefined)node.__appnestOriginal=node.nodeValue;const original=node.__appnestOriginal,trimmed=original.trim();if(!trimmed)continue;const translated=state.language==="ru"?original:(dict[trimmed]?original.replace(trimmed,dict[trimmed]):original);if(node.nodeValue!==translated)node.nodeValue=translated;}
    root.querySelectorAll?.("input[placeholder],textarea[placeholder]").forEach(el=>{if(!el.dataset.originalPlaceholder)el.dataset.originalPlaceholder=el.getAttribute("placeholder")||"";const original=el.dataset.originalPlaceholder;el.setAttribute("placeholder",state.language==="ru"?original:(dict[original]||original));});
  }
  function setLanguage(language) {
    if(!["ru","tj","en"].includes(language)) return;
    state.language = language;
    try { localStorage.setItem("appnest-language", language); } catch {}
    request("/me",{method:"PATCH",body:JSON.stringify({language})}).catch(error=>toast(error.message));
    document.documentElement.lang=language==="tj"?"tg":language;
    applyTranslations();
    toast(language==="ru"?"Язык изменён":language==="tj"?"Забон иваз шуд":"Language updated");
  }

  document.addEventListener("click", event => {
    if(event.target.closest("#adminRecoveryAccessButton")){
      const code=prompt("Введите одноразовый резервный код главного администратора");
      if(!code)return;
      const button=$("#adminRecoveryAccessButton");
      if(button)button.disabled=true;
      request("/auth/admin-recovery",{method:"POST",body:JSON.stringify({code})})
        .then(async()=>{await loadProfileData();if(state.isAdmin){navigate("admin");window.history.replaceState({},"",window.location.pathname);toast("Вход администратора выполнен");}else{throw new Error("Права администратора не подтверждены");}})
        .catch(error=>toast(error.message||"Не удалось войти в админ-панель"))
        .finally(()=>{if(button)button.disabled=false;});
      return;
    }
    if(event.target.closest("#logoutButton")){logoutAccount();return;}
    const pageButton = event.target.closest("[data-page]");
    if (pageButton) {
      event.preventDefault();
      navigate(pageButton.dataset.page);
      return;
    }

    const sponsorJoin=event.target.closest("[data-sponsor-join]");
    if(sponsorJoin){const popup=window.open("about:blank","_blank");sponsorJoin.disabled=true;request("/sponsors/"+sponsorJoin.dataset.sponsorJoin+"/join",{method:"POST",body:JSON.stringify({})}).then(data=>{if(data.invite_url){if(popup)popup.location.href=data.invite_url;else window.location.href=data.invite_url;}else throw new Error("Не удалось создать ссылку");}).catch(error=>{if(popup)popup.close();toast(error.message||"Не удалось открыть канал");}).finally(()=>{sponsorJoin.disabled=false;});return;}
    const adLink=event.target.closest("[data-ad-click]");
    if(adLink){event.preventDefault();const id=adLink.dataset.adClick;const destination=adLink.href;window.open(destination,"_blank","noopener,noreferrer");request("/ads/"+id+"/click",{method:"POST",body:JSON.stringify({})}).catch(()=>{});return;}

    const openButton = event.target.closest("[data-open-app]");
    if (openButton) {
      openDetails(openButton.dataset.openApp);
      return;
    }

    const favoriteButton = event.target.closest("[data-favorite]");
    if (favoriteButton) {
      toggleFavorite(favoriteButton.dataset.favorite);
      return;
    }

    const retryButton = event.target.closest("[data-retry-download]");
    if (retryButton) { const retryId = retryButton.dataset.retryDownload; closeModal(); downloadApp(retryId); return; }

    const downloadButton = event.target.closest("[data-download]");
    if (downloadButton) {
      downloadApp(downloadButton.dataset.download);
      return;
    }

    const categoryButton = event.target.closest("[data-category]");
    if (categoryButton) {
      state.category = categoryButton.dataset.category;
      state.pageNumber = 1;
      navigate("catalog");
      renderCatalog();
      return;
    }

    const recoveryGenerate=event.target.closest("#generateRecoveryCodes");
    if(recoveryGenerate){
      if(!confirm("Создать новые коды? Все предыдущие перестанут работать."))return;
      recoveryGenerate.disabled=true;
      request("/admin/recovery-codes",{method:"POST",body:JSON.stringify({})}).then(data=>{
        const codes=(data.codes||[]).join("\n");
        openModal("<h2>Резервные коды</h2><p>Сохрани их сейчас. Каждый код одноразовый; повторно показать их нельзя.</p><textarea id=\"recoveryCodesText\" readonly rows=\"10\" style=\"width:100%;font-family:monospace\">"+escapeHTML(codes)+"</textarea><button type=\"button\" class=\"primary-button full-button\" id=\"copyRecoveryCodes\">Скопировать коды</button>");
      }).catch(e=>toast(e.message)).finally(()=>{recoveryGenerate.disabled=false;});return;
    }
    const recoveryRevoke=event.target.closest("#revokeRecoveryCodes");
    if(recoveryRevoke){if(!confirm("Отозвать все резервные коды?"))return;request("/admin/recovery-codes",{method:"DELETE",body:JSON.stringify({})}).then(()=>toast("Резервные коды отозваны")).catch(e=>toast(e.message));return;}
    const copyRecovery=event.target.closest("#copyRecoveryCodes");
    if(copyRecovery){const value=$("#recoveryCodesText")?.value||"";if(navigator.clipboard?.writeText)navigator.clipboard.writeText(value).then(()=>toast("Скопировано")).catch(()=>toast("Скопируй коды вручную"));else toast("Выдели и скопируй коды вручную");return;}
    const runDiagnostics=event.target.closest("#runDiagnostics");
    if(runDiagnostics){runDiagnostics.disabled=true;request("/admin/diagnostics").then(data=>{$("#diagnosticsResult").innerHTML=Object.entries(data.checks||{}).map(([key,item])=>"<p><strong>"+escapeHTML(key)+":</strong> "+escapeHTML(item.status||"unknown")+(item.username?" · @"+escapeHTML(item.username):"")+"</p>").join("");}).catch(e=>$("#diagnosticsResult").textContent=e.message).finally(()=>{runDiagnostics.disabled=false;});return;}
    const telegramMenuButton=event.target.closest("#telegramMenuButton");
    if(telegramMenuButton){
      telegramMenuButton.disabled=true;
      telegramMenuButton.textContent="Подключаем...";
      request("/admin/telegram/menu-button",{method:"POST",body:JSON.stringify({})})
        .then(()=>{telegramMenuButton.textContent="Кнопка подключена";toast("Кнопка Telegram настроена");})
        .catch(error=>{telegramMenuButton.disabled=false;telegramMenuButton.textContent="Повторить подключение";toast(error.message||"Не удалось подключить Telegram");});
      return;
    }
    const adminRetry=event.target.closest("[data-admin-retry]");
    if(adminRetry){adminRetry.disabled=true;adminRetry.textContent="Загружаем...";loadAdmin().finally(()=>{adminRetry.disabled=false;adminRetry.textContent="Повторить";});return;}
    const extraTab=event.target.closest("[data-extra-tab]");
    if(extraTab){
      const root=$("#adminExtras");
      root.querySelectorAll("[data-extra-panel]").forEach(panel=>panel.hidden=panel.dataset.extraPanel!==extraTab.dataset.extraTab);
      root.querySelectorAll("[data-extra-tab]").forEach(button=>button.classList.toggle("active",button===extraTab));
      return;
    }
    const sponsorPaid=event.target.closest("[data-sponsor-paid]");
    if(sponsorPaid){const paid=sponsorPaid.dataset.paid;if(confirm(paid==="paid"?"Отметить сумму как оплаченную?":"Снять отметку об оплате?"))request("/admin/sponsors/"+sponsorPaid.dataset.sponsorPaid,{method:"PATCH",body:JSON.stringify({payment_status:paid})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const sponsorDelete=event.target.closest("[data-sponsor-delete]");
    if(sponsorDelete){if(confirm("Удалить кампанию вместе со статистикой?"))request("/admin/sponsors/"+sponsorDelete.dataset.sponsorDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const sponsorToggle=event.target.closest("[data-sponsor-toggle]");
    if(sponsorToggle){request("/admin/sponsors/"+sponsorToggle.dataset.sponsorToggle,{method:"PATCH",body:JSON.stringify({active:sponsorToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const statusButton=event.target.closest("[data-app-status]");
    if(statusButton){request("/admin/apps/"+statusButton.dataset.appStatus,{method:"PATCH",body:JSON.stringify({status:statusButton.dataset.status})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const editApp=event.target.closest("[data-app-edit]");
    if(editApp){openModal(`<h2>Редактировать приложение</h2><form id="editAppForm" data-app-id="${editApp.dataset.appEdit}">
      <label>Название<input name="title" value="${escapeHTML(editApp.dataset.title)}" required maxlength="100"></label>
      <label>Описание<textarea name="description" maxlength="5000">${escapeHTML(editApp.dataset.description)}</textarea></label>
      <label>Категория<select name="category">${(state.categories||[]).map(c=>`<option value="${escapeHTML(c.slug)}" ${c.slug===editApp.dataset.category?"selected":""}>${escapeHTML(c.title)}</option>`).join("")}</select></label>
      <label>Разработчик<input name="developer" value="${escapeHTML(editApp.dataset.developer)}" maxlength="120"></label>
      <p>Версия APK изменяется через «Обновить APK».</p>
      <label>Новая иконка<input name="icon" type="file" accept="image/png,image/jpeg,image/webp"></label>
      <label>Новый баннер<input name="banner" type="file" accept="image/png,image/jpeg,image/webp"></label>
      <label>Добавить скриншоты<input name="screenshots" type="file" accept="image/png,image/jpeg,image/webp" multiple></label>
      <progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden></p>
      <button class="primary-button full-button">Сохранить изменения</button></form>`);return;}
    const categoryEdit=event.target.closest("[data-category-edit]");
    if(categoryEdit){const title=prompt("Название категории",categoryEdit.dataset.title);if(title)request("/admin/categories/"+categoryEdit.dataset.categoryEdit,{method:"PATCH",body:JSON.stringify({title,icon:categoryEdit.dataset.icon})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const categoryDelete=event.target.closest("[data-category-delete]");
    if(categoryDelete){if(confirm("Удалить категорию?"))request("/admin/categories/"+categoryDelete.dataset.categoryDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const channelDelete=event.target.closest("[data-channel-delete]");
    if(channelDelete){if(confirm("Удалить канал из обязательных?"))request("/admin/channels/"+channelDelete.dataset.channelDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const adEdit=event.target.closest("[data-ad-edit]");
    if(adEdit){
      const localValue=value=>(value||"").replace(" ","T").slice(0,16);
      openModal(`<h2>Редактировать кампанию</h2><form id="editAdForm" data-ad-id="${adEdit.dataset.adEdit}">
        <label>Название<input name="title" value="${escapeHTML(adEdit.dataset.title)}" required></label>
        <label>Тип<select name="kind"><option value="banner">Баннер</option><option value="channel">Telegram-канал</option><option value="task">Задание</option></select></label>
        <label>Изображение URL<input name="creative_url" value="${escapeHTML(adEdit.dataset.creative)}"></label>
        <label>Целевая HTTPS-ссылка<input name="target_url" value="${escapeHTML(adEdit.dataset.target)}" required></label>
        <label>Начало<input name="starts_at" type="datetime-local" value="${escapeHTML(localValue(adEdit.dataset.starts))}" required></label>
        <label>Окончание<input name="ends_at" type="datetime-local" value="${escapeHTML(localValue(adEdit.dataset.ends))}" required></label>
        <label>Приоритет<input name="priority" type="number" value="${adEdit.dataset.priority}"></label>
        <button class="primary-button full-button">Сохранить кампанию</button></form>`);
      const kind=$("#editAdForm select[name=kind]");if(kind)kind.value=adEdit.dataset.kind;return;
    }
    const adDelete=event.target.closest("[data-ad-delete]");
    if(adDelete){if(confirm("Удалить рекламную кампанию?"))request("/admin/ads/"+adDelete.dataset.adDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const notificationToggle=event.target.closest("[data-notification-toggle]");
    if(notificationToggle){request("/admin/notifications/"+notificationToggle.dataset.notificationToggle,{method:"PATCH",body:JSON.stringify({active:notificationToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const updateButton=event.target.closest("[data-app-update]");
    if(updateButton){openModal(`<h2>Обновить APK</h2><form id="updateApkForm" data-app-id="${updateButton.dataset.appUpdate}"><label>Версия<input name="version" required></label><label>Version code<input name="version_code" type="number" min="1" required></label><label>Минимальный Android<input name="min_android"></label><label>Что нового<textarea name="release_notes"></textarea></label><label>APK<input name="apk" type="file" accept=".apk,application/vnd.android.package-archive" required></label><progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden></p><button class="primary-button full-button" type="submit">Загрузить обновление</button></form>`);return;}
    const versionsButton=event.target.closest("[data-app-versions]");
    if(versionsButton){request("/admin/apps/"+versionsButton.dataset.appVersions+"/versions").then(d=>openModal("<h2>История версий</h2>"+(d.versions||[]).map(v=>"<p>v"+escapeHTML(v.version)+" · "+escapeHTML(v.created_at)+"<br>"+escapeHTML(v.release_notes||"")+"</p>").join("") )).catch(e=>toast(e.message));return;}
    const adToggle=event.target.closest("[data-ad-toggle]");
    if(adToggle){request("/admin/ads/"+adToggle.dataset.adToggle,{method:"PATCH",body:JSON.stringify({active:adToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const channelToggle=event.target.closest("[data-channel-toggle]");
    if(channelToggle){request("/admin/channels/"+channelToggle.dataset.channelToggle,{method:"PATCH",body:JSON.stringify({enabled:channelToggle.dataset.enabled==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const userBlock=event.target.closest("[data-user-block]");
    if(userBlock){request("/admin/users/"+userBlock.dataset.userBlock,{method:"PATCH",body:JSON.stringify({blocked:userBlock.dataset.blocked==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const feedbackResolve=event.target.closest("[data-feedback-resolve]");
    if(feedbackResolve){request("/admin/feedback/"+feedbackResolve.dataset.feedbackResolve,{method:"PATCH",body:JSON.stringify({status:"resolved"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const adminTab = event.target.closest("[data-admin-tab]");
    if (adminTab) {
      $$(".admin-tab").forEach(el => el.classList.toggle("active", el === adminTab));
      $$(".admin-panel").forEach(el => el.classList.toggle(
        "active",
        el.id === `adminPanel-${adminTab.dataset.adminTab}`
      ));
    }
  });

  $("#homeSearchForm")?.addEventListener("submit", event => {
    event.preventDefault();
    state.search = $("#homeSearch").value.trim();
    state.category = "all";
    state.pageNumber = 1;
    $("#catalogSearch").value = state.search;
    navigate("catalog");
    renderCatalog();
  });

  $("#catalogSearchForm")?.addEventListener("submit", event => {
    event.preventDefault();
    state.search = $("#catalogSearch").value.trim();
    state.pageNumber = 1;
    renderCatalog();
  });

  $("#catalogSearch")?.addEventListener("input", event => {
    state.search = event.target.value.trim();
    state.pageNumber = 1;
    renderCatalog();
  });

  $("#categoryFilter")?.addEventListener("change", event => {
    state.category = event.target.value || "all";
    state.pageNumber = 1;
    renderCatalog();
  });

  $("#sortFilter")?.addEventListener("change", event => {
    state.sort = event.target.value || "popular";
    renderCatalog();
  });

  $("#loadMoreButton")?.addEventListener("click", () => {
    state.pageNumber++;
    renderCatalog();
  });

  $("#headerAvatar")?.addEventListener("click", () => navigate("profile"));
  $("#detailsBackButton")?.addEventListener("click", () => navigate("catalog"));
  $("#notificationButton")?.addEventListener("click", () => navigate("notifications"));
  $("#modalClose")?.addEventListener("click", closeModal);

  $("#modalOverlay")?.addEventListener("click", event => {
    if (event.target.id === "modalOverlay") closeModal();
  });

  $("#feedbackButton")?.addEventListener("click", sendFeedback);
  $("#contactButton")?.addEventListener("click", () => {
    const username = "Appnest1_bot";
    if (tg?.openTelegramLink) {
      tg.openTelegramLink(`https://t.me/${username}`);
    } else {
      window.open(`https://t.me/${username}`, "_blank");
    }
  });

  $("#historyButton")?.addEventListener("click", () => navigate("history"));
  $("#addAppButton")?.addEventListener("click", adminAddAppForm);

  document.addEventListener("change",event=>{if(event.target.id==="subscriptionMode")request("/admin/subscription-mode",{method:"PUT",body:JSON.stringify({mode:event.target.value})}).catch(e=>toast(e.message));if(event.target.id==="subscriptionsEnabled"){const toggle=event.target;toggle.disabled=true;request("/admin/subscriptions-enabled",{method:"PUT",body:JSON.stringify({enabled:toggle.checked})}).then(()=>toast(toggle.checked?"Проверка подписки включена":"Проверка подписки выключена")).catch(e=>{toggle.checked=!toggle.checked;toast(e.message);}).finally(()=>{toggle.disabled=false;});}});
  $("#languageSelect")?.addEventListener("change", event => {
    setLanguage(event.target.value);
  });

  document.addEventListener("submit", event => {
    if (event.target.id === "addAppForm") {
      event.preventDefault();
      submitApp(event.target);
    }

    const form=event.target;
    if(form.id==="editAppForm"){event.preventDefault();const data=new FormData(form),appId=Number(form.dataset.appId),payload={title:data.get("title"),description:data.get("description"),category:data.get("category"),developer:data.get("developer")},button=form.querySelector("button");button.disabled=true;const status=$("#uploadStatus");if(status)status.hidden=false;(async()=>{if(!form.dataset.metadataSaved){await request("/admin/apps/"+appId,{method:"PATCH",body:JSON.stringify(payload)});form.dataset.metadataSaved="1";}const media=[[data.get("icon"),"icon"],[data.get("banner"),"banner"],...[...(data.getAll("screenshots")||[])].map(file=>[file,"screenshot"])];let next=Number(form.dataset.mediaIndex)||0;for(;next<media.length;next++){const [file,kind]=media[next];if(file instanceof File&&file.size)await uploadFileMultipart(file,kind,{app_id:appId},setUploadProgress);form.dataset.mediaIndex=String(next+1);}closeModal();toast("Изменения сохранены");await loadAdmin();await loadApps();})().catch(e=>{if(status)status.textContent="Ошибка: "+e.message+" · Повторите сохранение — завершённые этапы будут пропущены";button.disabled=false;toast(e.message);});}
    if(form.id==="updateApkForm"){event.preventDefault();const d=new FormData(form),file=d.get("apk"),button=form.querySelector("button");button.disabled=true;const status=$("#uploadStatus");status.hidden=false;uploadFileMultipart(file,"apk",{app_id:Number(form.dataset.appId),version:d.get("version"),version_code:Number(d.get("version_code")),min_android:d.get("min_android"),release_notes:d.get("release_notes")},setUploadProgress).then(()=>{closeModal();toast("Обновление загружено");loadAdmin();loadApps();}).catch(e=>{status.textContent="Ошибка: "+e.message+" · Нажмите повторить";button.disabled=false;button.textContent="Повторить загрузку";toast(e.message);});}
    if(form.id==="categoryForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/categories",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if(form.id==="channelForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/channels",{method:"POST",body:JSON.stringify(d)}).then(data=>{toast(data.message||"Канал добавлен");loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="channelVerifyForm"){event.preventDefault();const button=form.querySelector("button"),result=$("#channelVerifyResult");button.disabled=true;result.textContent="Проверяем права бота…";request("/admin/diagnostics/channel",{method:"POST",body:JSON.stringify({chat_id:new FormData(form).get("chat_id")})}).then(data=>{result.textContent="Канал подключён: "+data.channel.title+" · ID "+data.channel.id+". Обязательная подписка выключена.";toast("Бот подтверждён как администратор");loadAdmin();}).catch(e=>{result.textContent=e.message;toast(e.message);}).finally(()=>{button.disabled=false;});}
    if(form.id==="editAdForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);d.priority=Number(d.priority)||0;request("/admin/ads/"+form.dataset.adId,{method:"PATCH",body:JSON.stringify(d)}).then(()=>{closeModal();loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="sponsorForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.active=!!form.querySelector('[name="active"]').checked;d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);request("/admin/sponsors",{method:"POST",body:JSON.stringify(d)}).then(()=>{toast("Спонсорская кампания создана");loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="adForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);request("/admin/ads",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if(form.id==="notificationForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/notifications",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if (event.target.id === "feedbackForm") {
      event.preventDefault();
      submitFeedback(event.target);
    }
  });

  try {
    state.language = localStorage.getItem("appnest-language") || "ru";
    if ($("#languageSelect")) $("#languageSelect").value = state.language;
  } catch {}

  const translationObserver = new MutationObserver(records=>{for(const record of records){if(record.addedNodes.length) applyTranslations(record.target.nodeType===1?record.target:record.target.parentElement||document);}});
  translationObserver.observe(document.body,{childList:true,subtree:true});

  async function start() {
    await Promise.all([
      loadCategories(),
      loadApps(),
      loadProfileData(),
      loadAds()
    ]);

    renderProfile();
    applyTranslations();
    if(new URLSearchParams(window.location.search).get("admin")==="1"&&state.isAdmin){navigate("admin");window.history.replaceState({}, "", window.location.pathname);}
  }

  start();
})();+Number(x.price_usd||0).toFixed(2)+' · '+escapeHTML(x.status)+' · '+escapeHTML(x.payment_status)+'</small></div><div class="admin-actions">'+(x.status==="pending"?'<button data-plan-action="'+x.id+'" data-status="rejected">Отклонить</button>':"")+(x.payment_status==="unpaid"&&x.status==="pending"?'<button data-plan-payment="'+x.id+'" data-payment="paid">Подтвердить оплату</button>':"")+'</div></article>').join("")||'<p class="admin-empty">Заявок Developer Pro пока нет.</p>';
    const auditRows = (audit.events || []).map(event => '<article class="admin-audit-row"><strong>' + escapeHTML(event.action) + '</strong><span>' + escapeHTML(event.target||"—") + '</span><small>' + escapeHTML(event.created_at||"") + ' · ID ' + escapeHTML(event.actor_id||"") + '</small></article>').join("") || '<p class="admin-empty">Журнал пока пуст.</p>';
    const analytics = $("#adminAnalytics");
    if (analytics) analytics.innerHTML = notice("overview") + (result.overview ? (
      '<div class="admin-metric-grid"><p>Пользователи: <strong>' + (Number(data.users_count)||0) + '</strong></p><p>Опубликовано: <strong>' + (Number(data.apps_count)||0) + '</strong></p><p>Скачивания: <strong>' + (Number(data.downloads_count)||0) + '</strong></p></div><h3>Скачивания по дням</h3><div class="admin-chart">' + dailyBars + '</div><h3>Рекламные кампании</h3>' + campaignRows
    ) : "") + '<h3>Последние действия администратора</h3>' + (failures.audit ? notice("audit") : auditRows);

    let extra = $("#adminExtras");
    if (!extra) {
      extra = document.createElement("section");
      extra.id = "adminExtras";
      extra.className = "admin-extras";
      $("#page-admin").append(extra);
    }
    extra.innerHTML = `
      <div class="admin-section-heading"><span class="eyebrow">WORKSPACE</span><h2>Управление платформой</h2><p>Каждый раздел работает независимо — сбой одного не блокирует остальные.</p></div>
      <div class="admin-tabs admin-extra-tabs">
        <button data-extra-tab="categories">Категории</button><button data-extra-tab="channels">Каналы</button><button data-extra-tab="ads">Реклама</button><button data-extra-tab="sponsors">Спонсоры</button><button data-extra-tab="users">Пользователи</button><button data-extra-tab="notifications">Уведомления</button><button data-extra-tab="audit">Журнал</button><button data-extra-tab="telegram">Telegram</button>
      </div>
      <section data-extra-panel="categories"><h3>Категории</h3>${notice("categories")}<form id="categoryForm"><input name="slug" placeholder="slug" required><input name="title" placeholder="Название" required><input name="icon" placeholder="Иконка"><button>Добавить</button></form><div>${(categories.categories||[]).map(c=>`<article class="admin-data-row"><strong>${escapeHTML(c.title)} <small>(${escapeHTML(c.slug)})</small></strong><div class="admin-actions"><button data-category-edit="${c.id}" data-title="${escapeHTML(c.title)}" data-icon="${escapeHTML(c.icon||"")}">Изменить</button><button data-category-delete="${c.id}">Удалить</button></div></article>`).join("") || (failures.categories ? "" : '<p class="admin-empty">Категорий пока нет.</p>')}</div></section>
      <section data-extra-panel="channels" hidden><h3>Обязательные каналы</h3>${notice("overview")}<form id="channelForm"><input name="chat_id" placeholder="@channel или -100…" required><input name="title" placeholder="Название" required><input name="invite_url" placeholder="https://t.me/..." required><button>Добавить канал</button></form><label>Условие подписки<select id="subscriptionMode"><option value="all">На все каналы</option><option value="any">На любой канал</option></select></label><label class="setting-row"><input id="subscriptionsEnabled" type="checkbox"> Требовать подписку при скачивании</label><div>${(data.channels||[]).map(c=>`<article class="admin-data-row"><strong>${escapeHTML(c.title)} <small>· ${c.enabled?"включён":"выключен"}</small></strong><div class="admin-actions"><button data-channel-toggle="${c.id}" data-enabled="${c.enabled?0:1}">${c.enabled?"Отключить":"Включить"}</button><button data-channel-delete="${c.id}">Удалить</button></div></article>`).join("") || (failures.overview ? "" : '<p class="admin-empty">Каналы не добавлены.</p>')}</div></section>
      <section data-extra-panel="ads" hidden><h3>Рекламная кампания</h3><form id="adForm"><input name="title" placeholder="Название кампании" required><select name="kind"><option value="banner">Баннер</option><option value="channel">Telegram-канал</option><option value="task">Задание</option></select><input name="creative_url" placeholder="URL изображения (необязательно)"><input name="target_url" placeholder="HTTPS ссылка" required><label>Начало<input name="starts_at" type="datetime-local" required></label><label>Окончание<input name="ends_at" type="datetime-local" required></label><button>Создать кампанию</button></form><p>Частота: не более 3 показов одного объявления пользователю в день.</p>${notice("overview")}</section>
      <section data-extra-panel="sponsors" hidden>
        <h3>Спонсорские кампании</h3>
        <p>Оплата за подтверждённого нового подписчика или фиксированное размещение. Бот должен быть администратором канала с правом приглашать пользователей.</p>
        <form id="sponsorForm">
          <label>Компания / спонсор<input name="sponsor_name" maxlength="120" required></label>
          <label>Заголовок предложения<input name="title" maxlength="120" required></label>
          <label>Описание<textarea name="description" maxlength="1000"></textarea></label>
          <label>Telegram-канал (@username или -100…)<input name="channel_id" required></label>
          <label>Ссылка на канал<input name="target_url" type="url" required placeholder="https://t.me/channel"></label>
          <label>Логотип URL<input name="creative_url" type="url"></label>
          <label>Модель оплаты<select name="pricing_model"><option value="cpa">За активного подписчика</option><option value="fixed">Фиксированная цена</option></select></label>
          <label>Цена за подписчика (USD)<input name="price_per_subscriber" type="number" min="0" step="0.01" value="0"></label>
          <label>Фиксированная цена (USD)<input name="fixed_price" type="number" min="0" step="0.01" value="0"></label>
          <label>Цель подписчиков (0 = без лимита)<input name="subscriber_goal" type="number" min="0" value="0"></label>
          <label>Начало<input name="starts_at" type="datetime-local" required></label>
          <label>Окончание<input name="ends_at" type="datetime-local" required></label>
          <label class="setting-row"><input name="active" type="checkbox"> Запустить сразу</label>
          <button class="primary-button full-button">Создать кампанию</button>
        </form>
        <hr><h3>Учёт подписок Telegram</h3>
        <p>Добавь <code>SPONSOR_WEBHOOK_SECRET</code> в Cloudflare Worker Secrets. Если у бота уже есть другой webhook, APPNEST не заменит его автоматически.</p>
        <p>Состояние: <strong>${sponsors.webhook?.sponsor_endpoint_active?"подключён":(sponsors.webhook?.url?"уже занят другим webhook":"не подключён")}</strong></p>
        <button type="button" class="secondary-button" id="setupSponsorWebhook">Подключить учёт подписок</button><div id="sponsorWebhookStatus" role="status"></div>
        <h3>Кампании</h3>${sponsorRows}
      </section>
      <section data-extra-panel="users" hidden><h3>Пользователи</h3>${notice("users")}${(users.users||[]).map(u=>`<article class="admin-data-row"><div><strong>${escapeHTML(u.first_name)} @${escapeHTML(u.username||"")}</strong><small>${escapeHTML(u.telegram_id)} · ${u.is_blocked?"заблокирован":"активен"}</small></div><button data-user-block="${escapeHTML(u.telegram_id)}" data-blocked="${u.is_blocked?0:1}">${u.is_blocked?"Разблокировать":"Заблокировать"}</button></article>`).join("") || (failures.users ? "" : '<p class="admin-empty">Пользователей пока нет.</p>')}</section>
      <section data-extra-panel="notifications" hidden><h3>Уведомления</h3>${notice("notifications")}<form id="notificationForm"><input name="title" placeholder="Заголовок" required><textarea name="message" placeholder="Сообщение" required></textarea><button>Опубликовать</button></form><h3>Опубликованные уведомления</h3>${(notifications.notifications||[]).map(n=>`<article class="admin-data-row"><strong>${escapeHTML(n.title)} <small>· ${n.active?"активно":"скрыто"}</small></strong><button data-notification-toggle="${n.id}" data-active="${n.active?0:1}">${n.active?"Скрыть":"Показать"}</button></article>`).join("") || (failures.notifications ? "" : '<p class="admin-empty">Уведомлений пока нет.</p>')}</section>
      <section data-extra-panel="audit" hidden><h3>Журнал действий</h3>${notice("audit")}${auditRows}</section>
      <section data-extra-panel="telegram" hidden><h3>Подключение Telegram</h3><p>Установить кнопку запуска APPNEST в меню бота.</p><button class="primary-button" id="telegramMenuButton" type="button">Установить кнопку «Открыть APPNEST»</button><hr><h3>Проверка канала</h3><p>Добавь бота администратором канала. Обязательная подписка останется выключенной до твоего решения.</p><form id="channelVerifyForm"><input name="chat_id" placeholder="@username или ссылка на канал" required><button class="secondary-button">Проверить и подключить канал</button></form><div id="channelVerifyResult"></div><hr><h3>Диагностика APPNEST</h3><button type="button" class="secondary-button" id="runDiagnostics">Проверить API, D1, R2 и Telegram</button><div id="diagnosticsResult"></div><hr><h3>Резервный доступ администратора</h3><p>Одноразовые коды для входа, если Telegram и обычный вход недоступны.</p><button type="button" class="secondary-button" id="generateRecoveryCodes">Создать 8 резервных кодов</button><button type="button" class="secondary-button" id="revokeRecoveryCodes">Отозвать все коды</button></section>`;
    const modeSelect = $("#subscriptionMode");
    if (modeSelect) modeSelect.value = data.subscription_mode || "all";
    const subscriptionsToggle = $("#subscriptionsEnabled");
    if (subscriptionsToggle) subscriptionsToggle.checked = subscriptionSetting.enabled === true;
    $("#adminAppsList")?.querySelectorAll(".admin-actions button").forEach(button => button.classList.add("secondary-button"));
    if (Object.keys(failures).length) {
      const count = Object.keys(failures).length;
      toast("Админка открыта. Не загрузилось разделов: " + count);
    }
  }

  function adminAddAppForm() {
    if (!state.isAdmin) return;

    openModal(`
      <h2>Добавить приложение</h2>
      <form id="addAppForm">
        <label>Название<input name="title" required maxlength="100"></label>
        <label>Описание<textarea name="description" required maxlength="5000"></textarea></label>
        <label>Разработчик<input name="developer" maxlength="120"></label>
        <label>Категория<select name="category">${(state.categories?.length?state.categories:[{slug:"productivity",title:"Продуктивность"},{slug:"games",title:"Игры"},{slug:"tools",title:"Инструменты"},{slug:"other",title:"Другое"}]).map(c=>`<option value="${escapeHTML(c.slug)}">${escapeHTML(c.title)}</option>`).join("")}</select></label>
        <label>Версия<input name="version" placeholder="1.0.0" required></label>
        <label>Version code<input name="version_code" type="number" min="1" required></label>
        <label>Минимальный Android<input name="min_android" placeholder="8.0"></label>
        <label>Описание обновления<textarea name="release_notes" maxlength="2000"></textarea></label>
        <label>APK-файл<input name="apk" type="file" accept=".apk,application/vnd.android.package-archive" required></label>
        <label>Иконка<input name="icon" type="file" accept="image/png,image/jpeg,image/webp"></label>
        <label>Баннер<input name="banner" type="file" accept="image/png,image/jpeg,image/webp"></label>
        <label>Скриншоты<input name="screenshots" type="file" accept="image/png,image/jpeg,image/webp" multiple></label>
        <progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden>Подготовка загрузки</p>
        <button class="primary-button full-button" type="submit">Загрузить и опубликовать</button>
      </form>
    `);
  }

  async function submitApp(form) {
    const data=new FormData(form),apk=data.get("apk"),icon=data.get("icon"),banner=data.get("banner"),screens=[...(data.getAll("screenshots")||[])].filter(x=>x instanceof File&&x.size);
    const button=form.querySelector('button[type="submit"]');if(button)button.disabled=true;
    const status=$("#uploadStatus");if(status)status.hidden=false;
    try{
      if(!form.dataset.appId){
        if(!(apk instanceof File)||!apk.size)throw new Error("Выберите APK-файл");
        const result=await uploadFileMultipart(apk,"apk",{version:data.get("version"),version_code:Number(data.get("version_code")),min_android:data.get("min_android"),release_notes:data.get("release_notes"),metadata:{title:data.get("title"),description:data.get("description"),developer:data.get("developer"),category:data.get("category")}},setUploadProgress);
        form.dataset.appId=String(result.app_id);
      }
      const appId=Number(form.dataset.appId);
      const media=[[icon,"icon"],[banner,"banner"],...screens.map(file=>[file,"screenshot"])];
      let next=Number(form.dataset.mediaIndex)||0;
      for(;next<media.length;next++){
        const [file,kind]=media[next];
        if(file instanceof File&&file.size)await uploadFileMultipart(file,kind,{app_id:appId},setUploadProgress);
        form.dataset.mediaIndex=String(next+1);
      }
      if(!form.dataset.published){
        await request("/admin/apps/"+appId,{method:"PATCH",body:JSON.stringify({status:"published"})});
        form.dataset.published="1";
      }
      closeModal();toast("Приложение загружено и опубликовано");
      await loadApps();await loadAdmin();
    }catch(error){
      if(status)status.textContent="Ошибка: "+error.message+" · Повторите загрузку — завершённые этапы будут пропущены";
      if(button){button.disabled=false;button.textContent="Повторить загрузку";}
      toast(error.message||"Ошибка загрузки");
    }
  }

  async function sendFeedback() {
    openModal(`
      <h2>Обратная связь</h2>
      <form id="feedbackForm">
        <label>Сообщение
          <textarea name="message" required maxlength="2000"
            placeholder="Опишите проблему или предложение..."></textarea>
        </label>
        <button class="primary-button full-button" type="submit">Отправить</button>
      </form>
    `);
  }

  async function submitFeedback(form) {
    const message = new FormData(form).get("message")?.toString().trim();
    if (!message) return;

    try {
      await request("/feedback", {
        method: "POST",
        body: JSON.stringify({ message })
      });
      closeModal();
      toast("Сообщение отправлено");
    } catch (error) {
      toast(error.message || "Не удалось отправить сообщение");
    }
  }

  const translations = {
    tj: {
      "Главная":"Асосӣ","Каталог":"Феҳрист","Избранное":"Маҳбубҳо","Профиль":"Профил",
      "Открой что-то":"Чизи навро","новое.":"кашф кун.","Лучшие приложения в одном месте.":"Барномаҳои беҳтарин дар як ҷо.",
      "Найти приложение...":"Барномаро ҷустуҷӯ кунед...","Найти":"Ҷустуҷӯ","Категории":"Категорияҳо",
      "Все":"Ҳама","Популярное":"Машҳур","Недавно добавлены":"Ба наздикӣ илова шуд",
      "Продуктивность":"Самаранокӣ","Игры":"Бозиҳо","Инструменты":"Асбобҳо","Другое":"Дигар",
      "Исследуй приложения и находи полезные инструменты.":"Барномаҳоро омӯзед ва воситаҳои муфидро пайдо кунед.",
      "Название или описание...":"Ном ё тавсиф...","Все категории":"Ҳамаи категорияҳо",
      "Сначала новые":"Аввал навҳо","Популярные":"Машҳур","По названию":"Аз рӯи ном",
      "Ничего не найдено":"Ҳеҷ чиз ёфт нашуд","Пока здесь пусто":"Ҳоло холӣ аст",
      "Открыть каталог":"Кушодани феҳрист","Язык приложения":"Забони барнома",
      "Выбери удобный язык":"Забони мувофиқро интихоб кунед","История скачиваний":"Таърихи боргириҳо",
      "Обратная связь":"Алоқа","Связаться с нами":"Бо мо тамос гиред",
      "Открыть панель управления":"Кушодани панели идоракунӣ","Уведомления":"Огоҳиномаҳо",
      "Загрузки":"Боргириҳо","Назад":"Бозгашт","Пока нет уведомлений":"Ҳоло огоҳинома нест",
      "Администрирование":"Идоракунӣ","Добавить приложение":"Иловаи барнома","Отзывы":"Шарҳҳо",
      "Статистика":"Омор","Приложения":"Барномаҳо","Пользователи":"Истифодабарандагон",
      "Скачивания":"Боргириҳо","Настройки":"Танзимот","Избранное.":"Маҳбубҳо.",
      "Подготавливаем APPNEST":"APPNEST омода шуда истодааст","Приложения, которые ты сохранил.":"Барномаҳое, ки нигоҳ доштаед.",
      "Пока здесь пусто":"Ҳоло ин ҷо холӣ аст","Добавляй приложения в избранное, чтобы быстро находить их.":"Барномаҳоро ба маҳбубҳо илова кунед, то зуд пайдо кунед.",
      "Пользователь":"Истифодабаранда","APPNEST MEMBER":"УЗВИ APPNEST","Твои последние загрузки":"Боргириҳои охирини шумо",
      "Сообщить о проблеме или предложить идею":"Дар бораи мушкилот хабар диҳед ё пешниҳод фиристед",
      "Управление каталогом и платформой.":"Идоракунии феҳрист ва платформа.","Здесь появятся приложения, которые ты скачивал.":"Барномаҳои боркардаи шумо дар ин ҷо пайдо мешаванд.",
      "Важные новости и обновления появятся здесь.":"Хабарҳо ва навсозиҳои муҳим дар ин ҷо пайдо мешаванд.",
      "Административная панель APPNEST.":"Панели идоракунии APPNEST.","Скачать приложение":"Боргирии барнома",
      "В избранное":"Ба маҳбубҳо","Убрать из избранного":"Аз маҳбубҳо хориҷ кардан","Версия:":"Версия:","Размер:":"Андоза:",
      "Что нового":"Чӣ нав аст","История версий":"Таърихи версияҳо","Подписка на каналы":"Обуна ба каналҳо",
      "Открыть канал":"Кушодани канал","Проверить снова":"Боз санҷидан","Реклама":"Реклама",
      "Добавить приложение":"Илова кардани барнома","Опубликовать":"Нашр кардан","Загрузить обновление":"Бор кардани навсозӣ",
      "Обновить APK":"Нав кардани APK","Архив":"Бойгонӣ","Изменить":"Тағйир додан","Версии":"Версияҳо",
      "Категории":"Категорияҳо","Каналы":"Каналҳо","Пользователи":"Истифодабарандагон","Уведомления":"Огоҳиномаҳо",
      "На все каналы":"Ба ҳамаи каналҳо","На любой канал":"Ба яке аз каналҳо","Добавить канал":"Илова кардани канал",
      "Новое уведомление":"Огоҳиномаи нав","Опубликованные уведомления":"Огоҳиномаҳои нашршуда",
      "Заблокировать":"Маҳкам кардан","Разблокировать":"Кушодани дастрасӣ","Выключить":"Хомӯш кардан","Включить":"Фаъол кардан",
      "Удалить":"Нест кардан","Закрыть":"Пӯшидан","Сохранить":"Нигоҳ доштан","Начало":"Оғоз","Окончание":"Анҷом",
      "Кампании":"Маъракаҳо","Последние действия администратора":"Амалҳои охирини маъмур",
      "Скачивания по дням":"Боргириҳо аз рӯи рӯз","Пока нет данных о скачиваниях.":"Ҳоло маълумоти боргирӣ нест.","Журнал действий":"Сабти амалҳо",
      "Редактировать кампанию":"Тағйири маърака","Баннер":"Баннер","Telegram-канал":"Канали Telegram","Задание":"Вазифа",
      "Изображение URL":"Суроғаи тасвир","Целевая HTTPS-ссылка":"Пайванди HTTPS","Приоритет":"Афзалият",
      "Сохранить кампанию":"Нигоҳ доштани маърака","Редактировать приложение":"Тағйири барнома",
      "Новая иконка":"Нишонаи нав","Новый баннер":"Баннери нав","Добавить скриншоты":"Илова кардани аксҳои экран",
      "Сохранить изменения":"Нигоҳ доштани тағйирот","Версия APK изменяется через «Обновить APK».":"Версияи APK тавассути «Нав кардани APK» иваз мешавад.",
      "Приложение загружено и опубликовано":"Барнома бор ва нашр шуд","Обновление загружено":"Навсозӣ бор шуд",
      "Изменения сохранены":"Тағйирот нигоҳ дошта шуд","Сообщение отправлено":"Паём фиристода шуд",
      "Проверьте сеть и нажмите «Повторить»":"Шабакаро санҷед ва «Такрор» -ро пахш кунед",
      "Повторите загрузку — завершённые этапы будут пропущены":"Боргириро такрор кунед — марҳилаҳои анҷомшуда гузаронида мешаванд",
      "Не удалось скачать приложение":"Боргирии барнома муяссар нашуд","Ошибка сервера":"Хатои сервер",
      "Частота: не более 3 показов одного объявления пользователю в день.":"Басомад: як эълон барои ҳар корбар дар як рӯз на бештар аз 3 маротиба нишон дода мешавад.",
      "Пока приложений нет.":"Ҳоло барнома нест.",
      "Не удалось загрузить каталог. Проверьте подключение и повторите попытку.":"Феҳристро бор кардан нашуд. Пайвастро санҷед ва дубора кӯшиш кунед.",
      "Приложение не найдено":"Барнома ёфт нашуд","Не удалось изменить избранное":"Маҳбубҳоро тағйир додан нашуд",
      "Ошибка части":"Хатои қисми файл","Сетевая ошибка при загрузке части":"Ҳангоми бор кардани қисми файл хатои шабака",
      "Загрузка отменена":"Боргирӣ бекор карда шуд","Не удалось загрузить часть":"Қисми файл бор карда нашуд",
      "подпишитесь":"обуна шавед","Обязательные каналы":"Каналҳои ҳатмӣ","Условие подписки":"Шарти обуна",
      "активен":"фаъол","скрыто":"пинҳон","включён":"фаъол","выключен":"ғайрифаъол",
      "Отключить":"Хомӯш кардан","Скрыть":"Пинҳон кардан","Показать":"Намоиш додан",
      "Рекламная кампания":"Маъракаи рекламавӣ","Новое уведомление":"Огоҳиномаи нав",
      "Не удалось загрузить панель:":"Панелро бор кардан нашуд:",
      "Описание обновления":"Тавсифи навсозӣ","Загрузить и опубликовать":"Бор кардан ва нашр намудан",
      "Выберите APK-файл":"Файли APK-ро интихоб кунед","Опишите проблему или предложение...":"Мушкилот ё пешниҳоди худро тавсиф кунед...",
      "Язык изменён":"Забон иваз шуд","Не удалось скачать приложение":"Боргирии барнома муяссар нашуд",
      "Приложение загружено и опубликовано":"Барнома бор ва нашр шуд","Сообщение отправлено":"Паём фиристода шуд",

      "Название":"Ном","Описание":"Тавсиф","Разработчик":"Таҳиягар","Категория":"Категория","Версия":"Версия","Размер":"Андоза","Минимальный Android":"Android-и ҳадди ақал","Что нового":"Чӣ нав аст","APK-файл":"Файли APK","Иконка":"Нишона","Баннер":"Баннер","Скриншоты":"Суратҳои экран","Обновить APK":"Нав кардани APK","Загрузить обновление":"Бор кардани навсозӣ","Проверить снова":"Боз санҷидан","Начало":"Оғоз","Окончание":"Анҷом"
    },
    en: {
      "Главная":"Home","Каталог":"Catalog","Избранное":"Favorites","Профиль":"Profile",
      "Открой что-то":"Discover something","новое.":"new.","Лучшие приложения в одном месте.":"The best apps in one place.",
      "Найти приложение...":"Search apps...","Найти":"Search","Категории":"Categories",
      "Все":"All","Популярное":"Popular","Недавно добавлены":"Recently added",
      "Продуктивность":"Productivity","Игры":"Games","Инструменты":"Tools","Другое":"Other",
      "Исследуй приложения и находи полезные инструменты.":"Explore apps and find useful tools.",
      "Название или описание...":"Name or description...","Все категории":"All categories",
      "Сначала новые":"Newest first","Популярные":"Popular","По названию":"By name",
      "Ничего не найдено":"Nothing found","Пока здесь пусто":"Nothing here yet",
      "Открыть каталог":"Open catalog","Язык приложения":"App language",
      "Выбери удобный язык":"Choose your preferred language","История скачиваний":"Download history",
      "Обратная связь":"Feedback","Связаться с нами":"Contact us",
      "Открыть панель управления":"Open admin panel","Уведомления":"Notifications",
      "Загрузки":"Downloads","Назад":"Back","Пока нет уведомлений":"No notifications yet",
      "Администрирование":"Administration","Добавить приложение":"Add app","Отзывы":"Feedback",
      "Статистика":"Analytics","Приложения":"Apps","Пользователи":"Users",
      "Скачивания":"Downloads","Настройки":"Settings","Избранное.":"Favorites.",
      "Подготавливаем APPNEST":"Preparing APPNEST","Приложения, которые ты сохранил.":"Apps you have saved.",
      "Добавляй приложения в избранное, чтобы быстро находить их.":"Save apps to find them quickly.",
      "Пользователь":"User","APPNEST MEMBER":"APPNEST MEMBER","Твои последние загрузки":"Your recent downloads",
      "Сообщить о проблеме или предложить идею":"Report a problem or suggest an idea",
      "Управление каталогом и платформой.":"Manage the catalog and platform.","Здесь появятся приложения, которые ты скачивал.":"Apps you download will appear here.",
      "Важные новости и обновления появятся здесь.":"Important news and updates will appear here.",
      "Административная панель APPNEST.":"APPNEST admin panel.","Скачать приложение":"Download app",
      "В избранное":"Add to favorites","Убрать из избранного":"Remove from favorites","Что нового":"What's new",
      "История версий":"Version history","Подписка на каналы":"Channel subscriptions","Открыть канал":"Open channel",
      "Проверить снова":"Check again","Реклама":"Advertisement","Добавить приложение":"Add app",
      "Опубликовать":"Publish","Загрузить обновление":"Upload update","Обновить APK":"Update APK",
      "Архив":"Archive","Изменить":"Edit","Версии":"Versions","Категории":"Categories","Каналы":"Channels",
      "Пользователи":"Users","Уведомления":"Notifications","На все каналы":"All channels","На любой канал":"Any channel",
      "Добавить канал":"Add channel","Новое уведомление":"New notification","Опубликованные уведомления":"Published notifications",
      "Заблокировать":"Block","Разблокировать":"Unblock","Выключить":"Disable","Включить":"Enable",
      "Удалить":"Delete","Закрыть":"Close","Сохранить":"Save","Название":"Name","Описание":"Description","Разработчик":"Developer","Категория":"Category","Версия":"Version","Размер":"Size","Минимальный Android":"Minimum Android","Что нового":"Release notes","APK-файл":"APK file","Иконка":"Icon","Баннер":"Banner","Скриншоты":"Screenshots"      ,"Кампании":"Campaigns","Последние действия администратора":"Recent administrator activity",
      "Скачивания по дням":"Downloads by day","Пока нет данных о скачиваниях.":"No download data yet.","Журнал действий":"Activity log",
      "Редактировать кампанию":"Edit campaign","Telegram-канал":"Telegram channel","Задание":"Task",
      "Изображение URL":"Creative image URL","Целевая HTTPS-ссылка":"Target HTTPS URL","Приоритет":"Priority",
      "Сохранить кампанию":"Save campaign","Редактировать приложение":"Edit app","Новая иконка":"New icon",
      "Новый баннер":"New banner","Добавить скриншоты":"Add screenshots","Сохранить изменения":"Save changes",
      "Версия APK изменяется через «Обновить APK».":"APK version is changed using “Update APK”.",
      "Приложение загружено и опубликовано":"App uploaded and published","Обновление загружено":"Update uploaded",
      "Изменения сохранены":"Changes saved","Сообщение отправлено":"Message sent",
      "Проверьте сеть и нажмите «Повторить»":"Check your connection and retry",
      "Повторите загрузку — завершённые этапы будут пропущены":"Retry the upload; completed stages will be skipped",
      "Не удалось скачать приложение":"Could not download the app","Ошибка сервера":"Server error",
      "Частота: не более 3 показов одного объявления пользователю в день.":"Frequency: each user sees an ad no more than 3 times per day.",
      "Пока приложений нет.":"No apps yet.",
      "Не удалось загрузить каталог. Проверьте подключение и повторите попытку.":"Could not load the catalog. Check your connection and try again.",
      "Приложение не найдено":"App not found","Не удалось изменить избранное":"Could not update favorites",
      "Ошибка части":"Upload part error","Сетевая ошибка при загрузке части":"Network error while uploading a part",
      "Загрузка отменена":"Upload cancelled","Не удалось загрузить часть":"Could not upload part",
      "подпишитесь":"subscribe","Обязательные каналы":"Required channels","Условие подписки":"Subscription requirement",
      "активен":"active","скрыто":"hidden","включён":"enabled","выключен":"disabled",
      "Отключить":"Disable","Скрыть":"Hide","Показать":"Show","Рекламная кампания":"Ad campaign",
      "Новое уведомление":"New notification","Не удалось загрузить панель:":"Could not load admin panel:",
      "Описание обновления":"Release notes","Загрузить и опубликовать":"Upload and publish",
      "Выберите APK-файл":"Choose an APK file","Опишите проблему или предложение...":"Describe a problem or suggestion...",
      "Язык изменён":"Language updated","Не удалось скачать приложение":"Could not download the app",
      "Приложение загружено и опубликовано":"App uploaded and published","Сообщение отправлено":"Message sent"
    }
  };
  function applyTranslations(root=document) {
    const dict=translations[state.language]||{};
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    const nodes=[];while(walker.nextNode())nodes.push(walker.currentNode);
    for(const node of nodes){if(node.__appnestOriginal===undefined)node.__appnestOriginal=node.nodeValue;const original=node.__appnestOriginal,trimmed=original.trim();if(!trimmed)continue;const translated=state.language==="ru"?original:(dict[trimmed]?original.replace(trimmed,dict[trimmed]):original);if(node.nodeValue!==translated)node.nodeValue=translated;}
    root.querySelectorAll?.("input[placeholder],textarea[placeholder]").forEach(el=>{if(!el.dataset.originalPlaceholder)el.dataset.originalPlaceholder=el.getAttribute("placeholder")||"";const original=el.dataset.originalPlaceholder;el.setAttribute("placeholder",state.language==="ru"?original:(dict[original]||original));});
  }
  function setLanguage(language) {
    if(!["ru","tj","en"].includes(language)) return;
    state.language = language;
    try { localStorage.setItem("appnest-language", language); } catch {}
    request("/me",{method:"PATCH",body:JSON.stringify({language})}).catch(error=>toast(error.message));
    document.documentElement.lang=language==="tj"?"tg":language;
    applyTranslations();
    toast(language==="ru"?"Язык изменён":language==="tj"?"Забон иваз шуд":"Language updated");
  }

  document.addEventListener("click", event => {
    if(event.target.closest("#adminRecoveryAccessButton")){
      const code=prompt("Введите одноразовый резервный код главного администратора");
      if(!code)return;
      const button=$("#adminRecoveryAccessButton");
      if(button)button.disabled=true;
      request("/auth/admin-recovery",{method:"POST",body:JSON.stringify({code})})
        .then(async()=>{await loadProfileData();if(state.isAdmin){navigate("admin");window.history.replaceState({},"",window.location.pathname);toast("Вход администратора выполнен");}else{throw new Error("Права администратора не подтверждены");}})
        .catch(error=>toast(error.message||"Не удалось войти в админ-панель"))
        .finally(()=>{if(button)button.disabled=false;});
      return;
    }
    if(event.target.closest("#logoutButton")){logoutAccount();return;}
    const pageButton = event.target.closest("[data-page]");
    if (pageButton) {
      event.preventDefault();
      navigate(pageButton.dataset.page);
      return;
    }

    const sponsorJoin=event.target.closest("[data-sponsor-join]");
    if(sponsorJoin){const popup=window.open("about:blank","_blank");sponsorJoin.disabled=true;request("/sponsors/"+sponsorJoin.dataset.sponsorJoin+"/join",{method:"POST",body:JSON.stringify({})}).then(data=>{if(data.invite_url){if(popup)popup.location.href=data.invite_url;else window.location.href=data.invite_url;}else throw new Error("Не удалось создать ссылку");}).catch(error=>{if(popup)popup.close();toast(error.message||"Не удалось открыть канал");}).finally(()=>{sponsorJoin.disabled=false;});return;}
    const adLink=event.target.closest("[data-ad-click]");
    if(adLink){event.preventDefault();const id=adLink.dataset.adClick;const destination=adLink.href;window.open(destination,"_blank","noopener,noreferrer");request("/ads/"+id+"/click",{method:"POST",body:JSON.stringify({})}).catch(()=>{});return;}

    const openButton = event.target.closest("[data-open-app]");
    if (openButton) {
      openDetails(openButton.dataset.openApp);
      return;
    }

    const favoriteButton = event.target.closest("[data-favorite]");
    if (favoriteButton) {
      toggleFavorite(favoriteButton.dataset.favorite);
      return;
    }

    const retryButton = event.target.closest("[data-retry-download]");
    if (retryButton) { const retryId = retryButton.dataset.retryDownload; closeModal(); downloadApp(retryId); return; }

    const downloadButton = event.target.closest("[data-download]");
    if (downloadButton) {
      downloadApp(downloadButton.dataset.download);
      return;
    }

    const categoryButton = event.target.closest("[data-category]");
    if (categoryButton) {
      state.category = categoryButton.dataset.category;
      state.pageNumber = 1;
      navigate("catalog");
      renderCatalog();
      return;
    }

    const recoveryGenerate=event.target.closest("#generateRecoveryCodes");
    if(recoveryGenerate){
      if(!confirm("Создать новые коды? Все предыдущие перестанут работать."))return;
      recoveryGenerate.disabled=true;
      request("/admin/recovery-codes",{method:"POST",body:JSON.stringify({})}).then(data=>{
        const codes=(data.codes||[]).join("\n");
        openModal("<h2>Резервные коды</h2><p>Сохрани их сейчас. Каждый код одноразовый; повторно показать их нельзя.</p><textarea id=\"recoveryCodesText\" readonly rows=\"10\" style=\"width:100%;font-family:monospace\">"+escapeHTML(codes)+"</textarea><button type=\"button\" class=\"primary-button full-button\" id=\"copyRecoveryCodes\">Скопировать коды</button>");
      }).catch(e=>toast(e.message)).finally(()=>{recoveryGenerate.disabled=false;});return;
    }
    const recoveryRevoke=event.target.closest("#revokeRecoveryCodes");
    if(recoveryRevoke){if(!confirm("Отозвать все резервные коды?"))return;request("/admin/recovery-codes",{method:"DELETE",body:JSON.stringify({})}).then(()=>toast("Резервные коды отозваны")).catch(e=>toast(e.message));return;}
    const copyRecovery=event.target.closest("#copyRecoveryCodes");
    if(copyRecovery){const value=$("#recoveryCodesText")?.value||"";if(navigator.clipboard?.writeText)navigator.clipboard.writeText(value).then(()=>toast("Скопировано")).catch(()=>toast("Скопируй коды вручную"));else toast("Выдели и скопируй коды вручную");return;}
    const runDiagnostics=event.target.closest("#runDiagnostics");
    if(runDiagnostics){runDiagnostics.disabled=true;request("/admin/diagnostics").then(data=>{$("#diagnosticsResult").innerHTML=Object.entries(data.checks||{}).map(([key,item])=>"<p><strong>"+escapeHTML(key)+":</strong> "+escapeHTML(item.status||"unknown")+(item.username?" · @"+escapeHTML(item.username):"")+"</p>").join("");}).catch(e=>$("#diagnosticsResult").textContent=e.message).finally(()=>{runDiagnostics.disabled=false;});return;}
    const telegramMenuButton=event.target.closest("#telegramMenuButton");
    if(telegramMenuButton){
      telegramMenuButton.disabled=true;
      telegramMenuButton.textContent="Подключаем...";
      request("/admin/telegram/menu-button",{method:"POST",body:JSON.stringify({})})
        .then(()=>{telegramMenuButton.textContent="Кнопка подключена";toast("Кнопка Telegram настроена");})
        .catch(error=>{telegramMenuButton.disabled=false;telegramMenuButton.textContent="Повторить подключение";toast(error.message||"Не удалось подключить Telegram");});
      return;
    }
    const adminRetry=event.target.closest("[data-admin-retry]");
    if(adminRetry){adminRetry.disabled=true;adminRetry.textContent="Загружаем...";loadAdmin().finally(()=>{adminRetry.disabled=false;adminRetry.textContent="Повторить";});return;}
    const extraTab=event.target.closest("[data-extra-tab]");
    if(extraTab){
      const root=$("#adminExtras");
      root.querySelectorAll("[data-extra-panel]").forEach(panel=>panel.hidden=panel.dataset.extraPanel!==extraTab.dataset.extraTab);
      root.querySelectorAll("[data-extra-tab]").forEach(button=>button.classList.toggle("active",button===extraTab));
      return;
    }
    const sponsorPaid=event.target.closest("[data-sponsor-paid]");
    if(sponsorPaid){const paid=sponsorPaid.dataset.paid;if(confirm(paid==="paid"?"Отметить сумму как оплаченную?":"Снять отметку об оплате?"))request("/admin/sponsors/"+sponsorPaid.dataset.sponsorPaid,{method:"PATCH",body:JSON.stringify({payment_status:paid})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const sponsorDelete=event.target.closest("[data-sponsor-delete]");
    if(sponsorDelete){if(confirm("Удалить кампанию вместе со статистикой?"))request("/admin/sponsors/"+sponsorDelete.dataset.sponsorDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const sponsorToggle=event.target.closest("[data-sponsor-toggle]");
    if(sponsorToggle){request("/admin/sponsors/"+sponsorToggle.dataset.sponsorToggle,{method:"PATCH",body:JSON.stringify({active:sponsorToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const statusButton=event.target.closest("[data-app-status]");
    if(statusButton){request("/admin/apps/"+statusButton.dataset.appStatus,{method:"PATCH",body:JSON.stringify({status:statusButton.dataset.status})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const editApp=event.target.closest("[data-app-edit]");
    if(editApp){openModal(`<h2>Редактировать приложение</h2><form id="editAppForm" data-app-id="${editApp.dataset.appEdit}">
      <label>Название<input name="title" value="${escapeHTML(editApp.dataset.title)}" required maxlength="100"></label>
      <label>Описание<textarea name="description" maxlength="5000">${escapeHTML(editApp.dataset.description)}</textarea></label>
      <label>Категория<select name="category">${(state.categories||[]).map(c=>`<option value="${escapeHTML(c.slug)}" ${c.slug===editApp.dataset.category?"selected":""}>${escapeHTML(c.title)}</option>`).join("")}</select></label>
      <label>Разработчик<input name="developer" value="${escapeHTML(editApp.dataset.developer)}" maxlength="120"></label>
      <p>Версия APK изменяется через «Обновить APK».</p>
      <label>Новая иконка<input name="icon" type="file" accept="image/png,image/jpeg,image/webp"></label>
      <label>Новый баннер<input name="banner" type="file" accept="image/png,image/jpeg,image/webp"></label>
      <label>Добавить скриншоты<input name="screenshots" type="file" accept="image/png,image/jpeg,image/webp" multiple></label>
      <progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden></p>
      <button class="primary-button full-button">Сохранить изменения</button></form>`);return;}
    const categoryEdit=event.target.closest("[data-category-edit]");
    if(categoryEdit){const title=prompt("Название категории",categoryEdit.dataset.title);if(title)request("/admin/categories/"+categoryEdit.dataset.categoryEdit,{method:"PATCH",body:JSON.stringify({title,icon:categoryEdit.dataset.icon})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const categoryDelete=event.target.closest("[data-category-delete]");
    if(categoryDelete){if(confirm("Удалить категорию?"))request("/admin/categories/"+categoryDelete.dataset.categoryDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const channelDelete=event.target.closest("[data-channel-delete]");
    if(channelDelete){if(confirm("Удалить канал из обязательных?"))request("/admin/channels/"+channelDelete.dataset.channelDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const adEdit=event.target.closest("[data-ad-edit]");
    if(adEdit){
      const localValue=value=>(value||"").replace(" ","T").slice(0,16);
      openModal(`<h2>Редактировать кампанию</h2><form id="editAdForm" data-ad-id="${adEdit.dataset.adEdit}">
        <label>Название<input name="title" value="${escapeHTML(adEdit.dataset.title)}" required></label>
        <label>Тип<select name="kind"><option value="banner">Баннер</option><option value="channel">Telegram-канал</option><option value="task">Задание</option></select></label>
        <label>Изображение URL<input name="creative_url" value="${escapeHTML(adEdit.dataset.creative)}"></label>
        <label>Целевая HTTPS-ссылка<input name="target_url" value="${escapeHTML(adEdit.dataset.target)}" required></label>
        <label>Начало<input name="starts_at" type="datetime-local" value="${escapeHTML(localValue(adEdit.dataset.starts))}" required></label>
        <label>Окончание<input name="ends_at" type="datetime-local" value="${escapeHTML(localValue(adEdit.dataset.ends))}" required></label>
        <label>Приоритет<input name="priority" type="number" value="${adEdit.dataset.priority}"></label>
        <button class="primary-button full-button">Сохранить кампанию</button></form>`);
      const kind=$("#editAdForm select[name=kind]");if(kind)kind.value=adEdit.dataset.kind;return;
    }
    const adDelete=event.target.closest("[data-ad-delete]");
    if(adDelete){if(confirm("Удалить рекламную кампанию?"))request("/admin/ads/"+adDelete.dataset.adDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const notificationToggle=event.target.closest("[data-notification-toggle]");
    if(notificationToggle){request("/admin/notifications/"+notificationToggle.dataset.notificationToggle,{method:"PATCH",body:JSON.stringify({active:notificationToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const updateButton=event.target.closest("[data-app-update]");
    if(updateButton){openModal(`<h2>Обновить APK</h2><form id="updateApkForm" data-app-id="${updateButton.dataset.appUpdate}"><label>Версия<input name="version" required></label><label>Version code<input name="version_code" type="number" min="1" required></label><label>Минимальный Android<input name="min_android"></label><label>Что нового<textarea name="release_notes"></textarea></label><label>APK<input name="apk" type="file" accept=".apk,application/vnd.android.package-archive" required></label><progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden></p><button class="primary-button full-button" type="submit">Загрузить обновление</button></form>`);return;}
    const versionsButton=event.target.closest("[data-app-versions]");
    if(versionsButton){request("/admin/apps/"+versionsButton.dataset.appVersions+"/versions").then(d=>openModal("<h2>История версий</h2>"+(d.versions||[]).map(v=>"<p>v"+escapeHTML(v.version)+" · "+escapeHTML(v.created_at)+"<br>"+escapeHTML(v.release_notes||"")+"</p>").join("") )).catch(e=>toast(e.message));return;}
    const adToggle=event.target.closest("[data-ad-toggle]");
    if(adToggle){request("/admin/ads/"+adToggle.dataset.adToggle,{method:"PATCH",body:JSON.stringify({active:adToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const channelToggle=event.target.closest("[data-channel-toggle]");
    if(channelToggle){request("/admin/channels/"+channelToggle.dataset.channelToggle,{method:"PATCH",body:JSON.stringify({enabled:channelToggle.dataset.enabled==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const userBlock=event.target.closest("[data-user-block]");
    if(userBlock){request("/admin/users/"+userBlock.dataset.userBlock,{method:"PATCH",body:JSON.stringify({blocked:userBlock.dataset.blocked==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const feedbackResolve=event.target.closest("[data-feedback-resolve]");
    if(feedbackResolve){request("/admin/feedback/"+feedbackResolve.dataset.feedbackResolve,{method:"PATCH",body:JSON.stringify({status:"resolved"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const adminTab = event.target.closest("[data-admin-tab]");
    if (adminTab) {
      $$(".admin-tab").forEach(el => el.classList.toggle("active", el === adminTab));
      $$(".admin-panel").forEach(el => el.classList.toggle(
        "active",
        el.id === `adminPanel-${adminTab.dataset.adminTab}`
      ));
    }
  });

  $("#homeSearchForm")?.addEventListener("submit", event => {
    event.preventDefault();
    state.search = $("#homeSearch").value.trim();
    state.category = "all";
    state.pageNumber = 1;
    $("#catalogSearch").value = state.search;
    navigate("catalog");
    renderCatalog();
  });

  $("#catalogSearchForm")?.addEventListener("submit", event => {
    event.preventDefault();
    state.search = $("#catalogSearch").value.trim();
    state.pageNumber = 1;
    renderCatalog();
  });

  $("#catalogSearch")?.addEventListener("input", event => {
    state.search = event.target.value.trim();
    state.pageNumber = 1;
    renderCatalog();
  });

  $("#categoryFilter")?.addEventListener("change", event => {
    state.category = event.target.value || "all";
    state.pageNumber = 1;
    renderCatalog();
  });

  $("#sortFilter")?.addEventListener("change", event => {
    state.sort = event.target.value || "popular";
    renderCatalog();
  });

  $("#loadMoreButton")?.addEventListener("click", () => {
    state.pageNumber++;
    renderCatalog();
  });

  $("#headerAvatar")?.addEventListener("click", () => navigate("profile"));
  $("#detailsBackButton")?.addEventListener("click", () => navigate("catalog"));
  $("#notificationButton")?.addEventListener("click", () => navigate("notifications"));
  $("#modalClose")?.addEventListener("click", closeModal);

  $("#modalOverlay")?.addEventListener("click", event => {
    if (event.target.id === "modalOverlay") closeModal();
  });

  $("#feedbackButton")?.addEventListener("click", sendFeedback);
  $("#contactButton")?.addEventListener("click", () => {
    const username = "Appnest1_bot";
    if (tg?.openTelegramLink) {
      tg.openTelegramLink(`https://t.me/${username}`);
    } else {
      window.open(`https://t.me/${username}`, "_blank");
    }
  });

  $("#historyButton")?.addEventListener("click", () => navigate("history"));
  $("#addAppButton")?.addEventListener("click", adminAddAppForm);

  document.addEventListener("change",event=>{if(event.target.id==="subscriptionMode")request("/admin/subscription-mode",{method:"PUT",body:JSON.stringify({mode:event.target.value})}).catch(e=>toast(e.message));if(event.target.id==="subscriptionsEnabled"){const toggle=event.target;toggle.disabled=true;request("/admin/subscriptions-enabled",{method:"PUT",body:JSON.stringify({enabled:toggle.checked})}).then(()=>toast(toggle.checked?"Проверка подписки включена":"Проверка подписки выключена")).catch(e=>{toggle.checked=!toggle.checked;toast(e.message);}).finally(()=>{toggle.disabled=false;});}});
  $("#languageSelect")?.addEventListener("change", event => {
    setLanguage(event.target.value);
  });

  document.addEventListener("submit", event => {
    if (event.target.id === "addAppForm") {
      event.preventDefault();
      submitApp(event.target);
    }

    const form=event.target;
    if(form.id==="editAppForm"){event.preventDefault();const data=new FormData(form),appId=Number(form.dataset.appId),payload={title:data.get("title"),description:data.get("description"),category:data.get("category"),developer:data.get("developer")},button=form.querySelector("button");button.disabled=true;const status=$("#uploadStatus");if(status)status.hidden=false;(async()=>{if(!form.dataset.metadataSaved){await request("/admin/apps/"+appId,{method:"PATCH",body:JSON.stringify(payload)});form.dataset.metadataSaved="1";}const media=[[data.get("icon"),"icon"],[data.get("banner"),"banner"],...[...(data.getAll("screenshots")||[])].map(file=>[file,"screenshot"])];let next=Number(form.dataset.mediaIndex)||0;for(;next<media.length;next++){const [file,kind]=media[next];if(file instanceof File&&file.size)await uploadFileMultipart(file,kind,{app_id:appId},setUploadProgress);form.dataset.mediaIndex=String(next+1);}closeModal();toast("Изменения сохранены");await loadAdmin();await loadApps();})().catch(e=>{if(status)status.textContent="Ошибка: "+e.message+" · Повторите сохранение — завершённые этапы будут пропущены";button.disabled=false;toast(e.message);});}
    if(form.id==="updateApkForm"){event.preventDefault();const d=new FormData(form),file=d.get("apk"),button=form.querySelector("button");button.disabled=true;const status=$("#uploadStatus");status.hidden=false;uploadFileMultipart(file,"apk",{app_id:Number(form.dataset.appId),version:d.get("version"),version_code:Number(d.get("version_code")),min_android:d.get("min_android"),release_notes:d.get("release_notes")},setUploadProgress).then(()=>{closeModal();toast("Обновление загружено");loadAdmin();loadApps();}).catch(e=>{status.textContent="Ошибка: "+e.message+" · Нажмите повторить";button.disabled=false;button.textContent="Повторить загрузку";toast(e.message);});}
    if(form.id==="categoryForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/categories",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if(form.id==="channelForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/channels",{method:"POST",body:JSON.stringify(d)}).then(data=>{toast(data.message||"Канал добавлен");loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="channelVerifyForm"){event.preventDefault();const button=form.querySelector("button"),result=$("#channelVerifyResult");button.disabled=true;result.textContent="Проверяем права бота…";request("/admin/diagnostics/channel",{method:"POST",body:JSON.stringify({chat_id:new FormData(form).get("chat_id")})}).then(data=>{result.textContent="Канал подключён: "+data.channel.title+" · ID "+data.channel.id+". Обязательная подписка выключена.";toast("Бот подтверждён как администратор");loadAdmin();}).catch(e=>{result.textContent=e.message;toast(e.message);}).finally(()=>{button.disabled=false;});}
    if(form.id==="editAdForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);d.priority=Number(d.priority)||0;request("/admin/ads/"+form.dataset.adId,{method:"PATCH",body:JSON.stringify(d)}).then(()=>{closeModal();loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="sponsorForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.active=!!form.querySelector('[name="active"]').checked;d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);request("/admin/sponsors",{method:"POST",body:JSON.stringify(d)}).then(()=>{toast("Спонсорская кампания создана");loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="adForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);request("/admin/ads",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if(form.id==="notificationForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/notifications",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if (event.target.id === "feedbackForm") {
      event.preventDefault();
      submitFeedback(event.target);
    }
  });

  try {
    state.language = localStorage.getItem("appnest-language") || "ru";
    if ($("#languageSelect")) $("#languageSelect").value = state.language;
  } catch {}

  const translationObserver = new MutationObserver(records=>{for(const record of records){if(record.addedNodes.length) applyTranslations(record.target.nodeType===1?record.target:record.target.parentElement||document);}});
  translationObserver.observe(document.body,{childList:true,subtree:true});

  async function start() {
    await Promise.all([
      loadCategories(),
      loadApps(),
      loadProfileData(),
      loadAds()
    ]);

    renderProfile();
    applyTranslations();
    if(new URLSearchParams(window.location.search).get("admin")==="1"&&state.isAdmin){navigate("admin");window.history.replaceState({}, "", window.location.pathname);}
  }

  start();
})();