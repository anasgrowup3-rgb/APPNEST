(() => {
  "use strict";

  const API = new URL(document.querySelector('meta[name="appnest-api-base"]')?.content || "https://appnest-integration-api.anas-grow-up-3.workers.dev/api", window.location.origin).href.replace(/\/+$/, "");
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
    adminAnalyticsDays: 30,
    loading: false
  };

  const initData = tg?.initData || "";
  let tonConnectUi = null;
  let activeTonChallengeId = "";
  function setupTonWallet(earnings = {}) {
    const status = $("#developerTonWalletStatus");
    const button = $("#developerTonConnectButton");
    if (!status || !button) return;
    const savedWallet = earnings.ton_wallet;
    if (savedWallet?.wallet_address) {
      status.textContent = "Подтверждён: " + savedWallet.wallet_address + " · " + savedWallet.network;
    } else {
      status.textContent = "TON-кошелёк пока не подтверждён. Подключи его через кнопку ниже.";
    }
    if (!window.TON_CONNECT_UI?.TonConnectUI) {
      status.textContent += " · Компонент TON Connect пока не загрузился.";
      return;
    }
    if (!tonConnectUi) {
      try {
        const missingTwaReturn = Boolean(window.Telegram?.WebApp?.initData && !earnings.ton_connect_twa_return_url);
        tonConnectUi = new window.TON_CONNECT_UI.TonConnectUI({
          manifestUrl: API + "/ton-connect-manifest.json",
          buttonRootId: null,
          language: "ru",
          analytics: { mode: "off" }
        });
        if (earnings.ton_connect_twa_return_url) {
          tonConnectUi.uiOptions = { actionsConfiguration: { twaReturnUrl: earnings.ton_connect_twa_return_url } };
        }
        tonConnectUi.onStatusChange(async wallet => {
          if (!wallet) {
            if (!activeTonChallengeId) status.textContent = savedWallet?.wallet_address ? "Подтверждённый кошелёк сохранён на сервере." : "TON-кошелёк не подключён.";
            if (missingTwaReturn) status.textContent += " · Для возврата из TON Wallet в Telegram настрой TON_CONNECT_TWA_RETURN_URL в Cloudflare.";
            return;
          }
          if (!activeTonChallengeId) {
            status.textContent = "Кошелёк подключён. Для выплат требуется серверное подтверждение владения.";
            if (missingTwaReturn) status.textContent += " · Для возврата из TON Wallet в Telegram настрой TON_CONNECT_TWA_RETURN_URL в Cloudflare.";
            return;
          }
          const proofItem = wallet.connectItems?.tonProof;
          if (!proofItem || !("proof" in proofItem)) {
            activeTonChallengeId = "";
            status.textContent = "Кошелёк не предоставил TON proof. Отключи его и повтори подключение.";
            return;
          }
          const challengeId = activeTonChallengeId;
          status.textContent = "Проверяем подпись TON-кошелька…";
          try {
            const account = wallet.account || {};
            const result = await request("/developer/ton-wallet/verify", {
              method: "POST",
              body: JSON.stringify({
                challenge_id: challengeId,
                address: account.address,
                network: account.chain,
                public_key: account.publicKey,
                wallet_state_init: account.walletStateInit,
                proof: proofItem.proof
              })
            });
            activeTonChallengeId = "";
            status.textContent = "Владение подтверждено: " + result.wallet.address + " · " + result.wallet.network;
            try { tg?.HapticFeedback?.notificationOccurred?.("success"); } catch {}
            toast("TON-кошелёк подтверждён. Теперь можно получать выплаты на него.");
            await loadDeveloperWorkspace();
          } catch (error) {
            activeTonChallengeId = "";
            status.textContent = "Не удалось подтвердить кошелёк: " + (error.message || "ошибка проверки");
            toast(error.message || "Проверка TON-кошелька не пройдена");
          }
        });
      } catch (error) {
        status.textContent = "Не удалось запустить TON Connect: " + (error.message || "ошибка");
        return;
      }
    }
    if (!button.dataset.tonBound) {
      button.dataset.tonBound = "1";
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          const challenge = await request("/developer/ton-wallet/challenge", { method: "POST", body: JSON.stringify({}) });
          activeTonChallengeId = challenge.challenge_id;
          if (tonConnectUi.connectionRestored) await tonConnectUi.connectionRestored;
          if (tonConnectUi.connected) await tonConnectUi.disconnect();
          if (typeof tonConnectUi.setConnectionNetwork === "function") tonConnectUi.setConnectionNetwork(challenge.network);
          tonConnectUi.setConnectRequestParameters({ state: "ready", value: { tonProof: challenge.payload } });
          await tonConnectUi.openModal();
        } catch (error) {
          activeTonChallengeId = "";
          toast(error.message || "Не удалось начать подключение TON-кошелька");
        } finally {
          button.disabled = false;
        }
      });
    }
  }

  let telegramAuthDisabled = false;
  try { telegramAuthDisabled = localStorage.getItem("appnest-telegram-auth-disabled") === "1"; } catch {}


  function setUploadProgress(done,total,label="Загрузка") {
    const bar=$("#uploadProgress"),status=$("#uploadStatus");
    if(bar) bar.value=total?Math.min(100,Math.round(done/total*100)):0;
    if(status) status.textContent=label+" · "+(total?Math.round(done/total*100):0)+"%";
  }
  const uploadSessionCache = new WeakMap();
  let activeUploadSessionId=null;
  let activeUploadStorageKey=null;
  let activeUploadXhr=null;

  function sendUploadPart(uploadId,partNumber,bytes,onProgress) {
    return new Promise((resolve,reject)=>{
      const xhr=new XMLHttpRequest();
      activeUploadXhr=xhr;
      xhr.open("PUT",API+`/developer/uploads/${encodeURIComponent(uploadId)}/parts?part_number=${partNumber}`);
      xhr.withCredentials=true;
      xhr.setRequestHeader("X-Telegram-Init-Data",initData);
      try { const token=localStorage.getItem("appnest-session-token"); if(token) xhr.setRequestHeader("Authorization","Bearer "+token); } catch {}
      xhr.setRequestHeader("Content-Type","application/octet-stream");
      xhr.upload.onprogress=e=>{if(e.lengthComputable) onProgress(e.loaded,e.total);};
      xhr.onload=()=>{
        if(activeUploadXhr===xhr)activeUploadXhr=null;
        let data={};try{data=JSON.parse(xhr.responseText);}catch{}
        if(xhr.status>=200&&xhr.status<300) resolve(data);
        else {const error=new Error(data.error||"Ошибка части "+partNumber);error.status=xhr.status;reject(error);}
      };
      xhr.onerror=()=>{if(activeUploadXhr===xhr)activeUploadXhr=null;reject(new Error("Сетевая ошибка при загрузке части "+partNumber));};
      xhr.onabort=()=>{if(activeUploadXhr===xhr)activeUploadXhr=null;reject(new Error("Загрузка отменена"));};
      xhr.send(bytes);
    });
  }

  async function uploadFileMultipart(file,kind,extra={},onProgress=()=>{}) {
    let sessions=uploadSessionCache.get(file);
    if(!sessions){sessions=new Map();uploadSessionCache.set(file,sessions);}
    const cacheKey=kind+":"+JSON.stringify(Object.entries(extra).sort(([a],[b])=>a.localeCompare(b)));
    const storageKey="appnest-upload:"+kind+":"+file.name+":"+file.size+":"+file.lastModified+":"+JSON.stringify(Object.entries(extra).sort(([a],[b])=>a.localeCompare(b)));
    let session=sessions.get(cacheKey);
    if(!session){
      let saved=null;try{saved=JSON.parse(localStorage.getItem(storageKey)||"null");}catch{}
      if(saved?.uploadId){
        try{
          const state=await request("/developer/uploads/"+encodeURIComponent(saved.uploadId));
          if(state.status==="open"&&Number(state.expected_size)===file.size)session={uploadId:saved.uploadId,partSize:Number(state.part_size)||8388608,completedParts:new Set((state.parts||[]).map(Number))};
        }catch{}
      }
      if(!session){
        try{localStorage.removeItem(storageKey);}catch{}
        const init=await request("/developer/uploads",{method:"POST",body:JSON.stringify({
          kind,filename:file.name,size_bytes:file.size,content_type:file.type||"application/octet-stream",
          ...extra
        })});
        session={uploadId:init.upload_id,partSize:init.part_size||8388608,completedParts:new Set()};
        try{localStorage.setItem(storageKey,JSON.stringify({uploadId:session.uploadId}));}catch{}
      }
      sessions.set(cacheKey,session);
    }
    activeUploadStorageKey=storageKey;
    activeUploadSessionId=session.uploadId;
    const cancelButton=$("#cancelAppUpload");if(cancelButton)cancelButton.hidden=false;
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
              sessions.delete(cacheKey);try{localStorage.removeItem(storageKey);}catch{}
              throw new Error("Сессия загрузки истекла. Повторите выбор файла для новой загрузки.");
            }
            if(attempt<2) await new Promise(r=>setTimeout(r,500*(attempt+1)));
          }
        }
        if(!done) throw error||new Error("Не удалось загрузить часть "+part);
      }
      let completed;
      try {
        completed=await request("/developer/uploads/"+encodeURIComponent(session.uploadId)+"/complete",{method:"POST",body:JSON.stringify({})});
      } catch(error) {
        if(error.status===404||error.status===410) {
          sessions.delete(cacheKey);try{localStorage.removeItem(storageKey);}catch{}
          throw new Error("Сессия загрузки истекла. Выберите файл заново для новой загрузки.");
        }
        throw error;
      }
      sessions.delete(cacheKey);try{localStorage.removeItem(storageKey);}catch{}
      activeUploadSessionId=null;activeUploadStorageKey=null;
      const cancelButton=$("#cancelAppUpload");if(cancelButton)cancelButton.hidden=true;
      return completed;
    } catch(error) {
      // Keep the open R2 session and acknowledged parts so the same File can resume on retry.
      // The Worker expires abandoned sessions and aborts their multipart uploads automatically.
      throw error;
    }
  }
  async function request(path, options = {}) {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timeoutId = setTimeout(() => controller?.abort(), 15000);
    try {
      const response = await fetch(API + path, {
        credentials: "include",
        ...options,
        signal: options.signal || controller?.signal,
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
    } catch (error) {
      if (error?.name === "AbortError") {
        const timeoutError = new Error("Сервер не ответил за 15 секунд. Проверь соединение и повтори загрузку.");
        timeoutError.code = "APPNEST_REQUEST_TIMEOUT";
        throw timeoutError;
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  function trackPageVisit(page) {
    const allowed = ["home","catalog","details","courses","profile","favorites","admin"];
    if (!allowed.includes(page)) return;
    const makeKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2,"0")).join("");
    try {
      let visitor = localStorage.getItem("appnest-visitor-key");
      if (!/^[a-f0-9]{32}$/i.test(visitor || "")) { visitor = makeKey(); localStorage.setItem("appnest-visitor-key", visitor); }
      let session = sessionStorage.getItem("appnest-session-key");
      if (!/^[a-f0-9]{32}$/i.test(session || "")) { session = makeKey(); sessionStorage.setItem("appnest-session-key", session); }
      request("/analytics/visit",{method:"POST",body:JSON.stringify({visitor_key:visitor,session_key:session,page_key:page})}).catch(()=>{});
    } catch {}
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
        <label id="authTermsWrap" class="auth-foot"><input id="authTermsAccepted" name="terms_accepted" type="checkbox" style="width:auto;display:inline-block;margin-right:8px"> Я принимаю условия APPNEST: приложения и курсы могут публиковать независимые авторы; проверки платформы снижают риски, но не гарантируют абсолютную безопасность каждого файла. Запрещены вредоносные, мошеннические и незаконные материалы.</label>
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
      $("#authTermsWrap",gate).hidden=false;
      $("#authTermsAccepted",gate).required=mode==="register";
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
      data.terms_accepted=$("#authTermsAccepted",gate)?.checked===true;
      if(mode==="register"&&!data.terms_accepted){error.textContent="Для регистрации нужно принять правила APPNEST.";button.disabled=false;return;}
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
        if($("#authTermsAccepted",gate)?.checked!==true)throw new Error("Перед гостевым доступом прими условия APPNEST.");
        await request("/auth/guest",{method:"POST",body:JSON.stringify({terms_accepted:true})});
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
          if($("#authTermsAccepted",gate)?.checked!==true)throw new Error("Перед первым входом прими условия APPNEST.");
          await request("/auth/admin-telegram",{method:"POST",body:JSON.stringify({terms_accepted:true}),headers:{"X-Telegram-Init-Data":initData}});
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
    $("#authRecovery",gate).addEventListener("click",async()=>{const code=prompt("Введите одноразовый резервный код администратора");if(!code)return;const button=$("#authRecovery",gate),error=$("#authError",gate);button.disabled=true;error.textContent="";try{await request("/auth/admin-recovery",{method:"POST",body:JSON.stringify({code,terms_accepted:$("#authTermsAccepted",gate)?.checked===true})});gate.classList.remove("open");await loadProfileData();if(state.isAdmin){navigate("admin");toast("Вход администратора выполнен");}else{throw new Error("У этой учётной записи нет прав администратора");}}catch(e){error.textContent=e.message||"Не удалось войти";}finally{button.disabled=false;}});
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
    const notice = String(message || "");
    if (/подтвержд|оплата подтвержд|доступ открыт|покупка подтвержд|аккаунт создан|вход выполнен|успеш/i.test(notice)) item.classList.add("success");
    else if (/не удалось|ошиб|не завершил оплат|временно недоступ|повторите попытку|не найден/i.test(notice)) item.classList.add("error");
    item.setAttribute("role", "status");
    item.textContent = translations?.[state.language]?.[message] || message;
    container.append(item);

    setTimeout(() => item.remove(), 3200);
  }

  // Telegram WebViews can be inconsistent with bubbling click handlers.
  // Handle section navigation in the capture phase so taps on nested SVG/text
  // elements cannot be swallowed by other page handlers.
  document.addEventListener("click", event => {
    const origin = event.target instanceof Element ? event.target : event.target?.parentElement;
    const button = origin?.closest("[data-page]");
    if (!button) return;
    const page = button.dataset.page;
    if (!page || !$("#page-" + page)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    navigate(page);
  }, true);

  // Handle admin tabs in capture phase: Telegram WebViews can swallow
  // delegated bubble-phase clicks on nested SVG/text elements.
  document.addEventListener("click", event => {
    const origin = event.target instanceof Element ? event.target : event.target?.parentElement;
    const adminTab = origin?.closest("[data-admin-tab]");
    if (adminTab) {
      const root = $("#page-admin");
      const panel = $("#adminPanel-" + adminTab.dataset.adminTab);
      if (!root || !panel) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      root.querySelectorAll("[data-admin-tab]").forEach(button => {
        const active = button === adminTab;
        button.classList.toggle("active", active);
        button.setAttribute("aria-selected", active ? "true" : "false");
      });
      root.querySelectorAll(".admin-panel").forEach(item => {
        const active = item === panel;
        item.classList.toggle("active", active);
        item.hidden = !active;
      });
      return;
    }
    const extraBack = origin?.closest("[data-extra-back]");
    if (extraBack) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const root = $("#adminExtras");
      if (root) {
        root.classList.remove("has-open-panel");
        root.querySelectorAll("[data-extra-panel]").forEach(panel => { panel.hidden = true; });
        root.querySelectorAll("[data-extra-tab]").forEach(button => {
          button.classList.remove("active");
          button.setAttribute("aria-selected", "false");
        });
      }
      return;
    }
    const extraTab = origin?.closest("[data-extra-tab]");
    if (extraTab) {
      const root = $("#adminExtras");
      const key = extraTab.dataset.extraTab;
      const panel = root?.querySelector('[data-extra-panel="' + CSS.escape(key) + '"]');
      if (!root || !panel) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      root.querySelectorAll("[data-extra-tab]").forEach(button => {
        const active = button === extraTab;
        button.classList.toggle("active", active);
        button.setAttribute("aria-selected", active ? "true" : "false");
      });
      root.classList.add("has-open-panel");
      root.querySelectorAll("[data-extra-panel]").forEach(item => { item.hidden = item !== panel; });
      if (!panel.querySelector("[data-extra-back]")) {
        const back = document.createElement("button");
        back.type = "button";
        back.className = "admin-workspace-back";
        back.dataset.extraBack = "1";
        back.textContent = "← Все разделы";
        panel.insertBefore(back, panel.firstChild);
      }
    }
  }, true);

  function navigate(page) {
    const target = $(`#page-${page}`);
    if (!target) return;

    state.page = page;
    trackPageVisit(page);

    $$(".page").forEach(el => el.classList.toggle(
      "active",
      el.id === `page-${page}`
    ));

    $$(".nav-item").forEach(el => el.classList.toggle(
      "active",
      el.dataset.page === page
    ));

    const nav = $("#bottomNav");
    if (nav) nav.hidden = ["details", "admin", "history", "notifications", "courses"].includes(page);

    window.scrollTo({ top: 0, behavior: "smooth" });

    if (page === "favorites") renderFavorites();
    if (page === "profile") renderProfile();
    if (page === "history") renderHistory();
    if (page === "notifications") renderNotifications();
    if (page === "catalog") renderCatalog();
    if (page === "courses") loadCourses();
    if (page === "admin" && state.isAdmin) loadAdmin().catch(error => {
      const message = escapeHTML(error?.message || "Не удалось загрузить панель управления");
      const feedback = $("#adminFeedbackList"), analytics = $("#adminAnalytics");
      if (feedback) feedback.innerHTML = '<div class="admin-load-error"><strong>Не удалось открыть раздел</strong><span>'+message+'</span><button type="button" data-admin-retry>Повторить</button></div>';
      if (analytics) analytics.innerHTML = '<div class="admin-empty">Статистика пока недоступна. Попробуй обновить раздел.</div>';
      toast("Не удалось полностью загрузить админ-панель. Можно повторить загрузку.");
    });
  }

  function appCard(app) {
    const id = escapeHTML(app.id ?? app.code ?? "");
    const title = escapeHTML(app.title || "Без названия");
    const description = escapeHTML(app.description || "");
    const icon = app.icon_url
      ? `<img src="${escapeHTML(new URL(app.icon_url, API).href)}" alt="" loading="lazy">`
      : `<span>${escapeHTML((app.title || "A").charAt(0).toUpperCase())}</span>`;

    const favorite = state.favorites.has(String(id));
    const platforms=Array.isArray(app.platforms)&&app.platforms.length?app.platforms:["android"];
    const platformLabels={android:"Android",ios:"iPhone",web:"Web"};
    const platformBadges=platforms.map(p=>'<span class="app-platform-badge">'+platformLabels[p]+'</span>').join("");

    return `
      <article class="app-card" data-app-id="${id}">
        <button class="app-card-main" data-open-app="${id}">
          <div class="app-icon">${icon}${app.is_promoted ? '<span class="app-promo-ribbon">АКЦИЯ</span>' : ''} </div>
          <div class="app-card-info">
            <h3>${title} ${app.is_promoted ? `<span class="app-promo-badge">⭐ В продвижении</span>` : ""}</h3>
            <p>${description}</p>
            <span class="app-meta">
              ${escapeHTML(app.category || "Приложение")}
              ${app.version ? " · v" + escapeHTML(app.version) : ""}
              · ${app.distribution_mode==="paid" ? "⭐ "+Number(app.price_stars||0) : "Бесплатно"}
            </span>
            <span class="app-platforms">${platformBadges}</span>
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
      slot.innerHTML=ads.map(ad=>`<div class="ad-card-wrap"><a class="ad-card" href="${escapeHTML(ad.target_url)}" target="_blank" rel="noopener noreferrer" data-ad-click="${ad.id}"><span class="ad-label">Реклама</span>${ad.creative_url?'<img src="'+escapeHTML(ad.creative_url)+'" alt="" loading="lazy">':""}<strong>${escapeHTML(ad.title)}</strong><span>Подробнее ↗</span></a><button type="button" class="ad-report-button" data-ad-report="${ad.id}">Пожаловаться</button></div>`).join("")+sponsors.map(x=>`<button type="button" class="ad-card" data-sponsor-join="${x.id}"><span class="ad-label">Спонсор</span>${x.creative_url ? '<img src="'+escapeHTML(x.creative_url)+'" alt="" loading="lazy">' : ""}<strong>${escapeHTML(x.title)}</strong><span>${escapeHTML(x.description||x.sponsor_name)} · Подписаться ↗</span></button>`).join("");
      for(const ad of ads) request("/ads/"+ad.id+"/impression",{method:"POST",body:JSON.stringify({})}).catch(()=>{});
      for(const sponsor of sponsors) request("/sponsors/"+sponsor.id+"/view",{method:"POST",body:JSON.stringify({})}).catch(()=>{});
    }catch(error){console.warn("APPNEST ads:",error.message);slot.hidden=true;}
  }

  async function loadGrowthDiscovery(){
    if(!state.user)return;
    const recommendationHost=$("#recommendedApps");
    const campaignHost=$("#growthCampaigns");
    try{
      const [recommendations,campaigns]=await Promise.all([request("/growth/recommendations"),request("/growth/campaigns")]);
      const curated=state.apps.filter(app=>Number(app.is_manually_promoted)===1&&["home_featured","editors_choice","recommended"].includes(app.manual_placement)).sort((a,b)=>Number(b.manual_priority||0)-Number(a.manual_priority||0));
      if(recommendationHost)renderList(recommendationHost,curated.length?curated.slice(0,8):(recommendations.apps||[]));
      if(campaignHost){
        campaignHost.replaceChildren();
        (campaigns.campaigns||[]).forEach(c=>{
          const card=document.createElement("article");card.className="admin-data-row";
          const title=document.createElement("strong");title.textContent=c.title;
          const body=document.createElement("p");body.textContent=c.message;
          const link=document.createElement("a");link.href=c.target_url;link.target="_blank";link.rel="noopener noreferrer";link.textContent=c.cta_label||"Подробнее";link.className="secondary-button";
          link.addEventListener("click",()=>request("/growth/events",{method:"POST",body:JSON.stringify({campaign_id:c.id,event_type:"click"})}).catch(()=>{}));
          card.append(title,body,link);campaignHost.append(card);
          request("/growth/events",{method:"POST",body:JSON.stringify({campaign_id:c.id,event_type:"impression"})}).catch(()=>{});
        });
        if(!campaignHost.children.length)campaignHost.hidden=true;else campaignHost.hidden=false;
      }
    }catch(error){console.warn("Growth discovery unavailable",error?.message||"");}
  }

  function renderHome() {
    const popular = [...state.apps]
      .sort((a, b) => Number(b.is_manually_promoted||0)-Number(a.is_manually_promoted||0) || Number(b.manual_priority||0)-Number(a.manual_priority||0) || (b.downloads || 0) - (a.downloads || 0))
      .slice(0, 5);

    const recent = [...state.apps]
      .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))
      .slice(0, 5);

    renderList($("#popularApps"), popular);
    renderList($("#recentApps"), recent);
    loadGrowthDiscovery();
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

    result.sort((a,b)=>Number(b.is_manually_promoted||0)-Number(a.is_manually_promoted||0)||Number(b.manual_priority||0)-Number(a.manual_priority||0));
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
          ${(Array.isArray(app.platforms)?app.platforms:["android"]).includes("android") ? `<span>Android: v${escapeHTML(app.version || "—")}</span>` : ""}
          ${app.ios_version ? `<span>iOS: v${escapeHTML(app.ios_version)}</span>` : ""}
          ${app.web_version ? `<span>Web: v${escapeHTML(app.web_version)}</span>` : ""}
          ${app.size ? `<span>Размер APK: ${escapeHTML(app.size)}</span>` : ""}
        </div>
        ${(Array.isArray(app.platforms)?app.platforms:["android"]).includes("android") ? (app.distribution_mode==="paid" ? `<button class="primary-button full-button" data-purchase="${escapeHTML(app.id ?? app.code)}">Купить · ⭐ ${Number(app.price_stars||0)}</button>` : `<button class="primary-button full-button" data-download="${escapeHTML(app.id ?? app.code)}">Скачать бесплатно</button>`) : ""}
        <p class="app-price-label">${app.distribution_mode==="paid"?"Цена приложения: ⭐ "+Number(app.price_stars||0):"Бесплатное приложение"}</p>
        <p class="security-warning">Это приложение может быть опубликовано независимым разработчиком. Проверка целостности APK не является полной антивирусной проверкой. Перед установкой оцени разрешения и источник файла.</p>
        ${app.ios_url ? `<a class="secondary-button full-button" href="${escapeHTML(app.ios_url)}" target="_blank" rel="noopener noreferrer">${/testflight\.apple\.com/i.test(app.ios_url)?"Установить через TestFlight":"Открыть в App Store"} ↗</a>` : ((Array.isArray(app.platforms)?app.platforms:[]).includes("ios") ? `<span class="app-platform-coming-soon">iOS-версия скоро появится</span>` : "")}
        ${app.web_url ? `<a class="secondary-button full-button" href="${escapeHTML(app.web_url)}" target="_blank" rel="noopener noreferrer">Открыть Web-версию ↗</a>` : ""}
        <button class="secondary-button full-button" data-favorite="${escapeHTML(app.id ?? app.code)}">
          ${state.favorites.has(String(app.id ?? app.code)) ? "Убрать из избранного" : "В избранное"}
        </button>
        <button class="secondary-button full-button" type="button" data-report-target="app" data-report-id="${Number(app.id ?? app.code)}">Пожаловаться на приложение</button>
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
      <section class="release-notes app-reviews" id="appReviews" aria-live="polite">
        <h3>Оценки и отзывы</h3><p>Загружаем отзывы…</p>
      </section>
    `;

    navigate("details");
    loadAppReviews(id);
    request("/apps/"+encodeURIComponent(id)+"/versions").then(data=>{const host=$("#appDetailsContent");if(!host||!data.versions?.length)return;const section=document.createElement("section");section.className="release-notes";section.innerHTML="<h3>История версий</h3>"+data.versions.map(v=>`<p><strong>v${escapeHTML(v.version)}</strong> · ${escapeHTML(v.created_at||"")}<br>${escapeHTML(v.release_notes||"")}</p>`).join("");host.append(section);}).catch(()=>{});
  }

  async function loadAppReviews(appId) {
    const host=$("#appReviews");
    if(!host)return;
    host.innerHTML="<h3>Оценки и отзывы</h3><p>Загружаем отзывы…</p>";
    try{
      const data=await request("/apps/"+encodeURIComponent(appId)+"/reviews");
      const summary=data.summary||{};
      const rows=(data.reviews||[]).map(item=>'<article class="admin-data-row"><div><strong>'+ "★".repeat(Number(item.rating)||0) +'</strong><p>'+escapeHTML(item.review_text||"")+'</p><small>'+escapeHTML(item.first_name||item.username||"Пользователь")+' · '+escapeHTML(item.created_at||"")+'</small></div></article>').join("");
      host.innerHTML='<h3>Оценки и отзывы</h3><p><strong>'+Number(summary.average||0).toFixed(1)+'/5</strong> · '+Number(summary.count||0)+' подтверждённых отзывов</p>'+(rows||'<p class="admin-empty">Пока нет опубликованных отзывов. Будь первым.</p>')+'<form id="appReviewForm"><label>Твоя оценка<select name="rating" required><option value="5">5 — Отлично</option><option value="4">4 — Хорошо</option><option value="3">3 — Нормально</option><option value="2">2 — Плохо</option><option value="1">1 — Очень плохо</option></select></label><label>Отзыв<textarea name="review_text" minlength="3" maxlength="1200" required placeholder="Поделись впечатлением…"></textarea></label><button class="secondary-button full-button" type="submit">Отправить на модерацию</button><small>Отзыв появится после проверки модератором. Один отзыв на приложение; повторная отправка обновит заявку.</small></form>';
      const form=$("#appReviewForm");if(form)form.dataset.appId=String(appId);
    }catch(error){host.innerHTML='<h3>Оценки и отзывы</h3><p class="admin-load-error">'+escapeHTML(error.message||"Не удалось загрузить отзывы")+'</p><button type="button" class="secondary-button" id="retryAppReviews">Повторить</button>';}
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
      if(data.payment_required){
        openModal(`<h2>Платное приложение</h2><p>Для скачивания нужно купить приложение за ⭐ ${Number(data.price_stars||0)}. Доступ откроется только после серверного подтверждения оплаты.</p><button class="primary-button full-button" data-purchase="${escapeHTML(id)}">Купить за ⭐ ${Number(data.price_stars||0)}</button>`);
        return;
      }
      if (data.subscription_required) {
        const channels = (data.channels || []).map(channel => `<p>${escapeHTML(channel.title)} — ${channel.subscribed ? "✓ подписка есть" : "подпишитесь"}</p>
          <a class="secondary-button full-button" href="${escapeHTML(channel.invite_url)}" target="_blank" rel="noopener noreferrer">Открыть канал</a>`).join("");
        openModal(`<h2>Подписка на каналы</h2><p>${escapeHTML(error.message || "Для скачивания выполните условия подписки.")}</p>${channels}<button class="primary-button full-button" data-retry-download="${escapeHTML(id)}">Проверить снова</button>`);
        return;
      }
      toast(error.message || "Не удалось скачать приложение");
    }
  }

  function purchaseApp(id){
    openModal('<h2>Подтверди покупку</h2><p>Покупка цифрового приложения будет списана в Telegram Stars (XTR). Доступ появится только после подтверждения платежа сервером.</p><details><summary>Краткие условия</summary><p>Цена указана в Stars. Возврат рассматривается поддержкой. После подтверждённого возврата доступ прекращается.</p></details><button type="button" class="secondary-button full-button" data-open-purchase-terms>Полные условия APPNEST</button><label><input type="checkbox" id="acceptAppPurchaseTerms"> Я прочитал(а) и принимаю условия покупки.</label><button type="button" class="primary-button full-button" data-confirm-app-purchase="'+escapeHTML(id)+'">Продолжить к оплате</button>');
  }

  async function startAppPurchase(id){
    if(!tg||typeof tg.openInvoice!=="function"){toast("Открой APPNEST внутри Telegram, чтобы оплатить Stars.");return;}
    const buttons=[...document.querySelectorAll('[data-purchase="'+CSS.escape(String(id))+'"]')];buttons.forEach(b=>b.disabled=true);
    try{
      const order=await request("/apps/"+encodeURIComponent(id)+"/purchase",{method:"POST",body:JSON.stringify({terms_accepted:true})});
      if(order.owned||order.free){buttons.forEach(b=>b.disabled=false);toast(order.owned?"Это приложение уже куплено.":"Приложение бесплатное.");await downloadApp(id);return;}
      if(!order.invoice_url)throw new Error("Telegram не вернул ссылку на счёт.");
      tg.openInvoice(order.invoice_url,async status=>{
        if(status==="paid"){
          try{tg?.HapticFeedback?.notificationOccurred?.("success");}catch{}
          let confirmed=false;
          for(let attempt=0;attempt<15;attempt++){
            try{const result=await request("/apps/"+encodeURIComponent(id)+"/purchase-status");if(result.owned){confirmed=true;break;}}catch{}
            await new Promise(resolve=>setTimeout(resolve,1000));
          }
          if(confirmed){toast("Покупка подтверждена сервером. Приложение доступно!");openModal('<div class="purchase-success-icon" aria-hidden="true">✓</div><h2>Покупка успешна!</h2><p>Доступ к приложению подтверждён. Теперь можно скачать его безопасно.</p><button class="primary-button full-button" data-download="'+escapeHTML(id)+'">Скачать приложение</button>');}
          else toast("Telegram сообщил об оплате. Ждём подтверждение сервера — повторно платить не нужно.");
        }else if(status==="cancelled"){request("/apps/"+encodeURIComponent(id)+"/purchase-cancel",{method:"POST",body:JSON.stringify({})}).catch(()=>{});toast("Оплата отменена. Приложение не разблокировано.");}
        else if(status==="failed"){request("/apps/"+encodeURIComponent(id)+"/purchase-cancel",{method:"POST",body:JSON.stringify({})}).catch(()=>{});toast("Telegram не завершил оплату. Попробуйте ещё раз.");}
        buttons.forEach(b=>b.disabled=false);
      });
    }catch(error){toast(error.message||"Не удалось создать счёт Stars");buttons.forEach(b=>b.disabled=false);}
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
    if(about && state.user && !$("#profileReferralCard")){
      const card=document.createElement("section");card.id="profileReferralCard";card.className="about-block";card.style.cssText="margin-top:16px;padding:16px;border:1px solid rgba(169,156,255,.25);border-radius:16px";
      const heading=document.createElement("h3");heading.textContent="Пригласи друга в APPNEST";
      const description=document.createElement("p");description.textContent="Поделись личной ссылкой. Приглашения учитываются один раз для нового аккаунта.";
      const link=document.createElement("input");link.readOnly=true;link.style.width="100%";link.setAttribute("aria-label","Реферальная ссылка");
      const stats=document.createElement("small");stats.textContent="Загружаем статистику…";
      const button=document.createElement("button");button.type="button";button.className="secondary-button full-button";button.textContent="Скопировать ссылку";
      button.addEventListener("click",async()=>{try{await navigator.clipboard.writeText(link.value);toast("Ссылка скопирована");}catch{link.select();toast("Скопируйте ссылку вручную");}});
      card.append(heading,description,link,button,stats);about.prepend(card);
      request("/growth/referral").then(data=>{link.value=data.share_url;stats.textContent="Всего приглашено: "+data.total+" · Активировано: "+data.activated;}).catch(()=>{stats.textContent="Ссылка появится после входа в аккаунт.";});
    }
    if(about && state.isAdmin && !$("#profileAdminWorkspaceButton")){
      const open=document.createElement("button");open.id="profileAdminWorkspaceButton";open.type="button";open.textContent="Открыть панель управления";open.style.cssText="display:block;width:100%;margin-top:12px;border:1px solid rgba(169,156,255,.5);border-radius:12px;padding:13px;background:rgba(149,101,255,.12);color:#c8bcff;font-weight:700";open.addEventListener("click",()=>navigate("admin"));about.append(open);
    }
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
      // APPNEST uses one fixed brand appearance; no theme state is applied.
      const themeColor = $('meta[name="theme-color"]');
      if(themeColor) themeColor.content = "#171820";
      state.user = data.user || null;
      const pendingReferral=(()=>{try{return localStorage.getItem("appnest-pending-referral")||"";}catch{return "";}})();
      if(pendingReferral){request("/growth/referral/claim",{method:"POST",body:JSON.stringify({code:pendingReferral})}).then(()=>{try{localStorage.removeItem("appnest-pending-referral");}catch{}}).catch(()=>{});}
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
      loadGrowthDiscovery();
      renderProfile();
      loadPurchaseHistory();
      loadDeveloperWorkspace();
    } catch (error) {
      if(error.status===401||error.status===428){showAuthGate();return;}
      console.error("APPNEST profile:", error);
    }
  }

  async function loadPurchaseHistory(){
    const host=$("#appPurchaseHistory");if(!host)return;
    host.textContent="Загружаем историю покупок…";
    try{
      const data=await request("/purchases");
      host.innerHTML=(data.purchases||[]).map(p=>'<article class="admin-data-row"><div><strong>'+escapeHTML(p.title)+'</strong><small>'+Number(p.amount_stars)+' ⭐ · '+escapeHTML(p.status)+' · '+escapeHTML(p.paid_at||p.created_at||"")+'</small></div>'+(p.status==="paid"?'<button data-purchase-redownload="'+p.app_id+'">Скачать</button>':'')+'</article>').join("")||'<p class="admin-empty">Покупок пока нет.</p>';
    }catch(error){host.innerHTML='<p class="admin-load-error">'+escapeHTML(error.message||"Не удалось загрузить покупки")+'</p><button type="button" id="retryPurchaseHistory">Повторить</button>';}
    const courseHost=$("#coursePurchaseHistory");
    if(courseHost){
      courseHost.textContent="Загружаем покупки курсов…";
      try{
        const courses=await request("/course-purchases");
        courseHost.innerHTML=(courses.purchases||[]).map(p=>'<article class="admin-data-row"><div><strong>'+escapeHTML(p.title)+'</strong><small>'+Number(p.amount_stars||0)+' ⭐ · '+escapeHTML(p.status)+' · '+escapeHTML(p.paid_at||p.created_at||"")+'</small></div>'+(p.status==="paid"?'<button type="button" data-course-lessons="'+p.course_id+'">Открыть курс</button>':'')+'</article>').join("")||'<p class="admin-empty">Покупок курсов пока нет.</p>';
      }catch(error){courseHost.innerHTML='<p class="admin-load-error">'+escapeHTML(error.message||"Не удалось загрузить покупки курсов")+'</p>';}
    }
  }

  async function loadCourses() {
    const host=$("#courseList"); if(!host)return;
    host.innerHTML='<p class="admin-empty">Загружаем курсы…</p>';
    try{
      const data=await request("/courses?language="+encodeURIComponent(state.language));
      let courseRows=(data.courses||[]);
      const query=($("#courseSearch")?.value||"").trim().toLocaleLowerCase();
      if(query)courseRows=courseRows.filter(x=>(x.title+" "+x.summary+" "+x.description+" "+x.category).toLocaleLowerCase().includes(query));
      const sort=$("#courseSort")?.value||"new";
      if(sort==="price")courseRows.sort((a,b)=>Number(a.price_stars||0)-Number(b.price_stars||0));
      if(sort==="popular")courseRows.sort((a,b)=>Number(b.enrolled_count||0)-Number(a.enrolled_count||0));
      host.innerHTML=courseRows.map(course=>{
        const paid=Number(course.price_usd)>0, stars=Number(course.price_stars)>0, enrolled=course.enrollment_status==="active"&&course.payment_status==="paid", pending=course.enrollment_status==="pending"&&course.payment_status!=="paid";
        const content=course.content_url?'<a class="secondary-button" href="'+escapeHTML(course.content_url)+'" target="_blank" rel="noopener noreferrer">Открыть материалы</a>':"";
        const action=enrolled?content:pending?'<span class="course-status">Ожидает оплаты или подтверждения Telegram</span><button class="secondary-button" data-course-enroll="'+course.id+'">Повторить оплату</button>':'<button class="primary-button" data-course-enroll="'+course.id+'">'+(stars?"Купить · "+Number(course.price_stars)+" ⭐":paid?"Подать заявку · $"+Number(course.price_usd).toFixed(2):"Записаться бесплатно")+'</button>';
        const inviteButton=enrolled&&Number(course.channel_access_enabled)===1?'<button type="button" data-course-invite="'+course.id+'">Открыть канал</button>':"";
        return '<article class="admin-data-row course-card"><div>'+(course.cover_url?'<img class="course-cover" src="'+escapeHTML(course.cover_url)+'" alt="" loading="lazy">':"")+'<strong>'+escapeHTML(course.title)+'</strong><small>Автор: '+escapeHTML(course.author_name||"Автор APPNEST")+'</small><p>'+escapeHTML(course.summary||"")+'</p><details><summary>Подробнее</summary><p>'+escapeHTML(course.description||"")+'</p></details><small>'+escapeHTML(course.category||"")+' · '+escapeHTML(course.level||"")+' · '+escapeHTML(course.language||"").toUpperCase()+' · '+Number(course.lesson_count||0)+' уроков</small></div><div class="admin-actions"><span class="course-price">'+(stars?Number(course.price_stars)+" ⭐":paid?"$"+Number(course.price_usd).toFixed(2):"Бесплатно")+'</span>'+action+'<button type="button" data-course-lessons="'+course.id+'">Уроки и прогресс</button>'+inviteButton+'<button type="button" data-report-target="course" data-report-id="'+course.id+'">Пожаловаться</button></div></article>';
      }).join("")||'<p class="admin-empty">Курсы пока не опубликованы. Загляни позже.</p>';
      applyTranslations(host);
    }catch(error){host.textContent=error.message||"Не удалось загрузить курсы";}
  }

  async function openCourseLessons(courseId){
    try{
      const data=await request("/courses/"+courseId+"/lessons");
      const lessons=data.lessons||[];
      const rows=lessons.map((lesson,index)=>'<article class="admin-data-row"><div><strong>'+Number(index+1)+'. '+escapeHTML(lesson.title)+'</strong><small>'+Number(lesson.duration_minutes||0)+' мин · '+(lesson.completed?"Завершён":"Не завершён")+(Number(lesson.is_preview)===1?" · Предпросмотр":"")+'</small><p>'+escapeHTML(lesson.description||"")+'</p>'+(lesson.content_url?'<a href="'+escapeHTML(lesson.content_url)+'" target="_blank" rel="noopener noreferrer">Открыть урок</a>':(!data.has_access&&Number(lesson.is_preview)!==1?"<small>Доступ откроется после оплаты курса.</small>":"<small>Материал добавит автор курса.</small>"))+'</div><div class="admin-actions">'+(data.has_access&&!lesson.completed?'<button type="button" data-course-lesson-done="'+lesson.id+'" data-course-id="'+courseId+'">Отметить пройденным</button>':"")+(data.is_creator?'<button type="button" data-course-edit-lesson="'+lesson.id+'" data-course-id="'+courseId+'" data-title="'+escapeHTML(lesson.title)+'" data-description="'+escapeHTML(lesson.description||"")+'" data-content-url="'+escapeHTML(lesson.content_url||"")+'" data-sort-order="'+Number(lesson.sort_order||0)+'" data-duration="'+Number(lesson.duration_minutes||0)+'" data-preview="'+Number(lesson.is_preview||0)+'">Изменить</button><button type="button" data-course-delete-lesson="'+lesson.id+'" data-course-id="'+courseId+'">Удалить</button>':"")+'</div></article>').join("");
      openModal('<h2>Уроки и прогресс</h2><p>'+ (data.has_access?"Доступ открыт.":"Доступны только ознакомительные уроки.")+'</p><div class="course-lesson-list">'+(rows||'<p class="admin-empty">Уроки пока не добавлены.</p>')+'</div>'+(data.is_creator?'<button type="button" class="primary-button full-button" data-course-add-lesson="'+courseId+'">Добавить урок</button>':'<button type="button" class="secondary-button full-button" data-course-invite="'+courseId+'">Получить персональное приглашение в Telegram</button>'));
    }catch(error){toast(error.message||"Не удалось загрузить уроки курса");}
  }

  async function loadProOffers(){
    const statusHost=$("#proStatus"),historyHost=$("#proPaymentHistory");
    try{
      const [catalog,status]=await Promise.all([request("/payments/products"),request("/payments/status")]);
      const byKey=Object.fromEntries((catalog.products||[]).map(p=>[p.product_key,p]));
      const day=byKey.pro_day,month=byKey.pro_30d;
      if($("#proDayPrice"))$("#proDayPrice").textContent=day?Number(day.price_stars)+" ⭐ Telegram Stars":"Временно недоступно";
      if($("#proMonthPrice"))$("#proMonthPrice").textContent=month?Number(month.price_stars)+" ⭐ Telegram Stars":"Временно недоступно";
      $$("[data-pro-product]").forEach(button=>{const product=byKey[button.dataset.proProduct];button.disabled=!product||!catalog.can_pay;if(product)button.setAttribute("aria-label",button.textContent+" · "+product.price_stars+" Telegram Stars");});
      const trial=$("#proTrialButton");if(trial){trial.hidden=!catalog.trial_available;trial.disabled=!catalog.trial_available;}
      if(statusHost){
        const entitlement=status.entitlement;
        statusHost.classList.toggle("is-active",!!entitlement);
        statusHost.textContent=entitlement?"APPNEST Pro активен до "+entitlement.ends_at+" UTC. Все покупки подтверждаются сервером Telegram.":(catalog.trial_available?"Твой пробный доступ на 7 дней ещё доступен.":"Выбери подходящий тариф, чтобы открыть Pro.");
      }
      if(historyHost){
        historyHost.innerHTML=(status.payments||[]).map(p=>'<div class="pro-payment-row"><span>'+escapeHTML(p.product_key==="pro_day"?"Pro · 24 часа":p.product_key?.startsWith("promo_")?"Продвижение приложения":"Pro · 30 дней")+'<small>'+escapeHTML(p.paid_at||p.created_at||"")+' · '+escapeHTML(p.status)+'</small></span><strong>'+Number(p.amount_stars||0)+' ⭐</strong></div>').join("");
      }
    }catch(error){if(statusHost){statusHost.classList.add("is-error");statusHost.textContent=error.message||"Не удалось проверить Pro";}}
  }

  async function waitForProActivation(){
    for(let attempt=0;attempt<12;attempt++){
      const result=await request("/payments/status");
      if(result.entitlement){await loadProOffers();await loadDeveloperWorkspace();return true;}
      await new Promise(resolve=>setTimeout(resolve,1000));
    }
    await loadProOffers();
    return false;
  }

  async function startStarsCheckout(productKey,button){
    if(!tg||typeof tg.openInvoice!=="function"){toast("Открой APPNEST через Telegram, чтобы оплатить Stars.");return;}
    button.disabled=true;
    try{
      const invoice=await request("/payments/create",{method:"POST",body:JSON.stringify({product_key:productKey})});
      tg.openInvoice(invoice.invoice_url,async paymentStatus=>{
        if(paymentStatus==="paid"){
          try{tg?.HapticFeedback?.notificationOccurred?.("success");}catch{}
          if(await waitForProActivation())toast("Покупка подтверждена. Добро пожаловать в APPNEST Pro!");
          else toast("Telegram принял оплату. Подтверждение доступа ещё обрабатывается — повторно платить не нужно.");
        }else if(paymentStatus==="cancelled"){request("/payments/cancel",{method:"POST",body:JSON.stringify({})}).catch(()=>{});toast("Покупка отменена. Деньги не списаны.");}
        else if(paymentStatus==="failed"){request("/payments/cancel",{method:"POST",body:JSON.stringify({})}).catch(()=>{});toast("Telegram не завершил оплату. Попробуйте ещё раз.");}
        button.disabled=false;
      });
    }catch(error){toast(error.message||"Не удалось создать счёт Telegram Stars");button.disabled=false;}
  }

  async function loadDeveloperWorkspace() {
    const host=$("#developerWorkspace");
    if(!host)return;
    try {
      const [apps,promotions,plans,summary,rewards,earnings,courses]=await Promise.all([request("/developer/apps"),request("/developer/promotions"),request("/payments/products"),request("/developer/analytics/summary"),request("/developer/creator-rewards"),request("/developer/earnings"),request("/developer/courses")]);
      host.hidden=false;
      const developerAppsHost=$("#developerAppsList");
      if(developerAppsHost)developerAppsHost.innerHTML=(apps.apps||[]).map(a=>'<article class="admin-data-row"><div><strong>'+escapeHTML(a.title)+'</strong><small>'+escapeHTML(a.status)+' · '+(a.distribution_mode==="paid"?"⭐ "+Number(a.price_stars||0):"Бесплатно")+'</small></div><div class="admin-actions">'+(["draft","rejected","archived"].includes(a.status)?'<button data-dev-app-submit="'+a.id+'">Отправить на проверку</button><button data-dev-app-edit="'+a.id+'" data-title="'+escapeHTML(a.title)+'" data-description="'+escapeHTML(a.description||"")+'" data-category="'+escapeHTML(a.category||"")+'" data-developer="'+escapeHTML(a.developer||"")+'">Изменить</button>':'')+'<button data-dev-app-update="'+a.id+'">Обновить APK</button><button data-dev-app-price="'+a.id+'" data-mode="'+escapeHTML(a.distribution_mode||"free")+'" data-price="'+Number(a.price_stars||0)+'">Цена</button></div></article>').join("")||'<p class="admin-empty">Ты ещё не опубликовал приложения. Нажми «Опубликовать приложение», чтобы начать.</p>';
      const earningTotals=earnings.totals||{};
      setupTonWallet(earnings);
      if(developerAppsHost)developerAppsHost.insertAdjacentHTML("afterbegin",'<div class="admin-metric-grid"><p>Продажи: <strong>'+Number(earningTotals.purchases||0)+'</strong></p><p>Начислено: <strong>'+Number(earningTotals.developer_net_stars||0)+' ⭐</strong></p><p>Комиссия APPNEST: <strong>'+Number(earningTotals.platform_fee_stars||0)+' ⭐</strong></p><p>Заявки на выплату: <strong>'+Number((earnings.payout_requests||[]).length)+'</strong></p></div>');
      const payoutHistory=$("#developerTonPayoutHistory");
      if(payoutHistory){payoutHistory.innerHTML=(earnings.ton_payouts||[]).map(p=>'<article class="admin-data-row"><strong>Заявка #'+Number(p.id)+' · '+Number(p.amount_stars)+' ⭐ → '+(Number(p.amount_nano||0)/1e9).toFixed(4)+' TON</strong><small>'+escapeHTML(p.network)+' · '+escapeHTML(p.status)+' · '+escapeHTML(p.created_at||"")+'</small>'+(p.tx_hash?'<small>TX: '+escapeHTML(p.tx_hash)+'</small>':"")+(p.last_error?'<small>'+escapeHTML(p.last_error)+'</small>':"")+'</article>').join("")||'<p class="admin-empty">История TON-выплат пока пуста.</p>';}
      const courseHost=$("#developerCoursesList");
      if(courseHost){courseHost.innerHTML=(courses.courses||[]).map(x=>'<article class="admin-data-row"><div><strong>'+escapeHTML(x.title)+'</strong><small>'+escapeHTML(x.status)+' · модерация: '+escapeHTML(x.review_status||"pending")+' · уроков: '+Number(x.lesson_count||0)+' · начислено: '+Number(x.earned_stars||0)+' ⭐</small></div><div class="admin-actions"><button type="button" data-course-edit-owner="'+x.id+'" data-title="'+escapeHTML(x.title)+'" data-summary="'+escapeHTML(x.summary||"")+'" data-description="'+escapeHTML(x.description||"")+'" data-category="'+escapeHTML(x.category||"general")+'" data-level="'+escapeHTML(x.level||"beginner")+'" data-language="'+escapeHTML(x.language||"ru")+'" data-price-stars="'+Number(x.price_stars||0)+'" data-cover-url="'+escapeHTML(x.cover_url||"")+'" data-channel-id="'+escapeHTML(x.telegram_channel_id||"")+'" data-channel-enabled="'+Number(x.channel_access_enabled||0)+'">Изменить</button><button type="button" data-course-add-lesson="'+x.id+'">Добавить урок</button><button type="button" data-course-lessons="'+x.id+'">Уроки</button><button type="button" data-course-submit="'+x.id+'">Отправить на проверку</button></div></article>').join("")||'<p class="admin-empty">Ты ещё не создал курсы. Заполни форму ниже, чтобы начать.</p>';}
      const select=$("#developerAppSelect");
      if(select){
        const eligible=(apps.apps||[]).filter(a=>a.status==="published");
        select.innerHTML='<option value="">Выбери приложение</option>'+eligible.map(a=>'<option value="'+a.id+'">'+escapeHTML(a.title)+'</option>').join("");
        if(!eligible.length)select.innerHTML='<option value="">Пока нет опубликованных приложений</option>';
      }
      const rewardSelect=$("#creatorRewardAppSelect");
      if(rewardSelect){const eligible=(apps.apps||[]).filter(a=>a.status==="published");rewardSelect.innerHTML='<option value="">Выбери приложение</option>'+eligible.map(a=>'<option value="'+a.id+'">'+escapeHTML(a.title)+'</option>').join("");if(!eligible.length)rewardSelect.innerHTML='<option value="">Пока нет опубликованных приложений</option>';}
      const summaryHost=$("#developerAnalyticsSummary");
      if(summaryHost){summaryHost.innerHTML='<div class="admin-metric-grid"><p>Всего скачиваний: <strong>'+Number(summary.totals?.all||0)+'</strong></p><p>За 7 дней: <strong>'+Number(summary.totals?.week||0)+'</strong></p><p>За 30 дней: <strong>'+Number(summary.totals?.month||0)+'</strong></p><p>Уникальные за 7 дней: <strong>'+Number(summary.totals?.unique_users_7d||0)+'</strong></p><p>Уникальные за 30 дней: <strong>'+Number(summary.totals?.unique_users_30d||0)+'</strong></p></div>'+(summary.apps||[]).map(a=>'<article class="admin-data-row"><strong>'+escapeHTML(a.title)+'</strong><small>Всего: '+Number(a.downloads||0)+' · 7 дней: '+Number(a.downloads_7d||0)+' · 30 дней: '+Number(a.downloads_30d||0)+' · уникальные пользователи за 30 дней: '+Number(a.users_30d||0)+'</small></article>').join("")||'<p class="admin-empty">Статистика появится после первых скачиваний.</p>';applyTranslations(summaryHost);}
      const rewardHistory=$("#creatorRewardHistory");
      if(rewardHistory){const history=(rewards.history||[]).map(h=>'<article class="admin-data-row"><strong>Проверка заявки #'+Number(h.submission_id)+' · '+escapeHTML(h.status)+'</strong><small>'+Number(h.verified_views||0)+' подтверждено · '+Number(h.reward_days||0)+' дней · '+escapeHTML(h.created_at||"")+'</small>'+(h.moderator_note?'<small>'+escapeHTML(h.moderator_note)+'</small>':"")+'</article>').join("");rewardHistory.innerHTML=(rewards.submissions||[]).map(r=>'<article class="admin-data-row"><strong>'+escapeHTML(r.title)+' · '+escapeHTML(r.platform)+'</strong><small>'+Number(r.claimed_views||0)+' заявлено · '+Number(r.verified_views||0)+' подтверждено · '+escapeHTML(r.status)+' · '+Number(r.reward_days||0)+' дней · '+escapeHTML(r.updated_at||r.created_at||"")+'</small><a href="'+escapeHTML(r.video_url)+'" target="_blank" rel="noopener noreferrer">Открыть видео</a>'+(r.admin_notes?'<small>'+escapeHTML(r.admin_notes)+'</small>':"")+'</article>').join("")||'<p class="admin-empty">Заявок Creator Rewards пока нет.</p>';if(history)rewardHistory.insertAdjacentHTML("beforeend",'<h4>История модерации</h4>'+(history||'<p class="admin-empty">Проверок пока не было.</p>'));applyTranslations(rewardHistory);}
      const promotionForm=$("#developerPromotionForm");
      if(promotionForm){const place=promotionForm.elements.placement,days=promotionForm.elements.duration_days;const updatePrice=()=>{for(const option of place.options){const key="promo_"+(option.value==="featured"?"featured":"category")+"_"+days.value;const price=promotions.prices?.[key];option.textContent=(option.value==="featured"?"Главная подборка":"Топ категории")+" · "+(price?.active?price.stars+" ⭐ / "+days.value+" дней":"временно недоступно");option.disabled=!price?.active;}};place.onchange=updatePrice;days.onchange=updatePrice;updatePrice();}
      const history=$("#developerPromotionHistory");
      if(history)history.innerHTML=(promotions.promotions||[]).map(p=>'<article class="admin-data-row"><strong>'+escapeHTML(p.title)+' · '+(p.placement==="featured"?"Главная подборка":"Топ категории")+'</strong><small>'+p.duration_days+' дней · '+(Number(p.price_stars)>0?Number(p.price_stars)+" ⭐":"—")+' · '+escapeHTML(p.status)+' · '+escapeHTML(p.payment_status)+'</small></article>').join("")||'<p class="admin-empty">Заявок на продвижение пока нет.</p>';
      const planStatus=$("#developerPlanStatus");
      if(planStatus)planStatus.textContent=plans.entitlement?"APPNEST Pro активен до "+plans.entitlement.ends_at:"Выбери тариф APPNEST Pro ниже."; await loadProOffers();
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
      <article class="notification-item ${Number(item.is_read) ? "is-read" : "is-unread"}">
        <h3>${escapeHTML(item.title || "Обновление")}</h3>
        <p>${escapeHTML(item.message || "")}</p>
        <small>${item.created_at ? new Date(item.created_at).toLocaleString() : ""}</small>
        ${item.user_specific && !Number(item.is_read) ? `<button type="button" class="text-button" data-notification-read="${Number(item.id)}">Отметить прочитанным</button>` : ""}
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

  async function openAdminCourseLessons(courseId) {
    const data=await request("/admin/courses/"+encodeURIComponent(courseId)+"/lessons");
    const rows=(data.lessons||[]).map(lesson=>'<article class="admin-data-row"><div><strong>'+escapeHTML(lesson.sort_order+'. '+lesson.title)+'</strong><small>'+(Number(lesson.duration_minutes)||0)+' мин · '+(Number(lesson.is_preview)?"Предпросмотр":"Только после доступа")+' · '+escapeHTML(lesson.content_url||"Материал не прикреплён")+'</small></div><div class="admin-actions"><button type="button" data-admin-course-lesson-edit="'+Number(lesson.id)+'" data-course-id="'+Number(courseId)+'" data-title="'+escapeHTML(lesson.title)+'" data-description="'+escapeHTML(lesson.description||"")+'" data-content-url="'+escapeHTML(lesson.content_url||"")+'" data-sort-order="'+Number(lesson.sort_order||0)+'" data-duration="'+Number(lesson.duration_minutes||0)+'" data-preview="'+Number(lesson.is_preview||0)+'">Изменить</button><button type="button" data-admin-course-lesson-delete="'+Number(lesson.id)+'" data-course-id="'+Number(courseId)+'">Удалить</button></div></article>').join("")||'<p class="admin-empty">Уроков пока нет. Добавь первый урок ниже.</p>';
    openModal('<h2>Уроки курса: '+escapeHTML(data.course?.title||"Курс")+'</h2><div id="adminCourseLessonList">'+rows+'</div><form id="adminCourseLessonForm" data-course-id="'+Number(courseId)+'"><h3>Добавить урок</h3><label>Название<input name="title" maxlength="140" required></label><label>Описание<textarea name="description" maxlength="2000"></textarea></label><label>Ссылка на материал (HTTPS)<input name="content_url" type="url" placeholder="https://..."></label><label>Порядок<input name="sort_order" type="number" min="0" value="'+((data.lessons||[]).length+1)+'" required></label><label>Длительность (минуты)<input name="duration_minutes" type="number" min="0" max="10000" value="0" required></label><label class="setting-row"><input name="is_preview" type="checkbox"> Бесплатный предпросмотр</label><button type="submit" class="primary-button full-button">Добавить урок</button></form>');
    const form=$("#adminCourseLessonForm");
    form?.addEventListener("submit",async event=>{
      event.preventDefault();
      const button=form.querySelector('button[type="submit"]'),d=new FormData(form),lessonId=form.dataset.lessonId;
      const payload={title:d.get("title"),description:d.get("description"),content_url:d.get("content_url"),sort_order:Number(d.get("sort_order")),duration_minutes:Number(d.get("duration_minutes")),is_preview:d.get("is_preview")==="on"};
      button.disabled=true;
      try{
        await request("/admin/courses/"+encodeURIComponent(courseId)+"/lessons"+(lessonId?"/"+encodeURIComponent(lessonId):""),{method:lessonId?"PATCH":"POST",body:JSON.stringify(payload)});
        toast(lessonId?"Урок обновлён":"Урок добавлен");
        await openAdminCourseLessons(courseId);
      }catch(error){toast(error.message||"Не удалось сохранить урок");}
      finally{button.disabled=false;}
    });
  }

  async function loadAdmin() {
    if (!state.isAdmin) return navigate("home");
    const analyticsHost = $("#adminAnalytics");
    if (analyticsHost && !analyticsHost.innerHTML.trim()) {
      analyticsHost.innerHTML = '<div class="admin-empty" role="status">Загружаем реальные показатели из D1…</div>';
    }
    const initialLoadStatus = $("#adminLoadStatus");
    if (initialLoadStatus) initialLoadStatus.textContent = "Загружаем данные разделов…";
    const sectionRequests = [
      ["overview", "/admin/overview"],
      ["adReports", "/admin/ad-reports"],
      ["categories", "/admin/categories"],
      ["users", "/admin/users"],
      ["developers", "/admin/developers"],
      ["notifications", "/admin/notifications"],
      ["feedback", "/admin/feedback"],
      ["audit", "/admin/audit"],
      ["subscription", "/admin/subscriptions-enabled"],
      ["sponsors", "/admin/sponsors"],
      ["promotions", "/admin/promotions"],
      ["developerPlans", "/admin/developer-plans"],
      ["courses", "/admin/courses"],
      ["creatorRewards", "/admin/creator-rewards"],
      ["promotionSettings", "/admin/promotion/status"],
      ["promotionQueue", "/admin/promotion/queue"],
      ["growth", "/admin/growth/overview"],
      ["analytics", "/admin/analytics/overview?days=" + ([7,30,90,365].includes(Number(state.adminAnalyticsDays)) ? Number(state.adminAnalyticsDays) : 30)],
      ["autopilot", "/admin/autopilot/settings"],
      ["recommendations", "/admin/autopilot/recommendations"],
      ["payments", "/admin/payments/overview"],
      ["courseMonetization", "/admin/course-monetization"],
      ["monetizationSettings", "/admin/monetization/settings"],
      ["reviews", "/admin/reviews"],
      ["reports", "/admin/content-reports"],
      ["creatorPayouts", "/admin/creator-payouts"],
      ["tonConfig", "/admin/ton-payouts/config"],
      ["tonPayouts", "/admin/ton-payouts"],
      ["securityReviews", "/admin/security-reviews"],
      ["manualPromotions", "/admin/manual-promotions"]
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
    const adReportsData=result.adReports||{reports:[]};
    const categories = result.categories || { categories: state.categories || [] };
    const users = result.users || { users: [] };
    const developers = result.developers || { developers: [] };
    const notifications = result.notifications || { notifications: [] };
    const feedback = result.feedback || { feedback: [] };
    const audit = result.audit || { events: [] };
    const sponsors = result.sponsors || { campaigns: [], forwarder: {} };
    const promotions = result.promotions || { promotions: [] };
    const developerPlans = result.developerPlans || { plans: [] };
    const coursesData = result.courses || { courses: [], enrollments: [] };
    const creatorRewards = result.creatorRewards || { submissions: [] };
    const promotionSettings = result.promotionSettings || { settings: { enabled: 0 }, queue_counts: {} };
    const promotionQueue = result.promotionQueue || { jobs: [] };
    const promotionConfig = promotionSettings.settings || { enabled: 0 };
    const growthData = result.growth || { referrals: { total: 0, inviters: 0 }, campaigns: [], partners: [] };
    const analyticsData = { ...(result.analytics || {}), totals: result.analytics?.totals || {}, daily: result.analytics?.daily || [], top_apps: result.analytics?.top_apps || [], payments: result.analytics?.payments || {}, growth: result.analytics?.growth || {} };
    // Distinguish a real zero from a failed analytics request.
    const analyticsMetric = value => failures.analytics ? "—" : (Number(value) || 0);
    const autopilotSettings = result.autopilot || { settings: { enabled: 0, last_run_day: null } };
    const autopilotRecommendations = result.recommendations || { recommendations: [] };
    const paymentsData = result.payments || { products: [], payments: [], totals: {} };
    const courseMonetizationData = result.courseMonetization || { settings: { commission_percent: 15 } };
    const reviewsData = result.reviews || { reviews: [] };
    const reportsData = result.reports || { reports: [] };
    const creatorPayoutsData = result.creatorPayouts || { payouts: [] };
    const tonConfigData = result.tonConfig || { settings: {}, runtime: {} };
    const tonPayoutsData = result.tonPayouts || { payouts: [] };
    const securityReviewsData = result.securityReviews || { reviews: [], warning: "" };
    const manualPromotionsData = result.manualPromotions || { promotions: [] };
    const monetizationSettings = result.monetizationSettings?.settings || {app_min_price_stars:50,app_commission_percent:15,fixed_fee_enabled:0,fixed_fee_stars:0,paid_apps_enabled:1,free_apps_enabled:1};
    const subscriptionSetting = result.subscription || {};
    if (result.categories) {
      state.categories = Array.isArray(categories.categories) ? categories.categories : [];
      renderCategoryControls();
    }
    const setText = (selector, value) => { const el = $(selector); if (el) el.textContent = value; };
    setText("#adminAppsCount", result.overview ? (data.apps_count ?? "0") : "—");
    setText("#adminUsersCount", result.overview ? (data.users_count ?? "0") : "—");
    setText("#adminCoursesCount", result.overview ? (data.courses_count ?? "0") : "—");
    setText("#adminPurchasesCount", result.overview ? (data.purchases_count ?? "0") : "—");
    setText("#adminDownloadsCount", result.overview ? (data.downloads_count ?? "0") : "—");
    setText("#adminVisitsCount", failures.analytics ? "—" : analyticsMetric(analyticsData.totals.visits_total));
    setText("#adminActiveUsersCount", result.overview ? (data.active_users_7d ?? "0") : "—");
    setText("#adminRevenueCount", result.overview ? (data.stars_revenue ?? "0") : "—");

    const appsList = $("#adminAppsList");
    if (appsList) appsList.innerHTML = notice("overview") || (data.apps || []).map(app => `
      <article class="app-card admin-app-row">
        <div class="app-card-info"><h3>${escapeHTML(app.title)}</h3><p>${escapeHTML(app.category)} · v${escapeHTML(app.version)} · ${escapeHTML(app.status)} · ${app.distribution_mode==="paid"?"⭐ "+Number(app.price_stars||0):"Бесплатно"}</p><small>${Number(app.downloads)||0} скачиваний</small></div>
        <div class="admin-actions">
          <button data-app-status="${app.id}" data-status="${app.status==="published"?"archived":"published"}">${app.status==="published"?"Снять с публикации":app.status==="pending_review"?"Одобрить":"Опубликовать"}</button>
          ${app.status==="pending_review"?`<button data-app-status="${app.id}" data-status="rejected">Отклонить</button>`:""}
          <button data-app-edit="${app.id}" data-title="${escapeHTML(app.title)}" data-description="${escapeHTML(app.description||"")}" data-developer="${escapeHTML(app.developer||"")}" data-category="${escapeHTML(app.category||"other")}" data-platforms="${escapeHTML(app.platforms_json||'["android"]')}" data-ios-url="${escapeHTML(app.ios_url||"")}" data-ios-version="${escapeHTML(app.ios_version||"")}" data-web-url="${escapeHTML(app.web_url||"")}" data-web-version="${escapeHTML(app.web_version||"")}">Изменить</button>
          <button data-app-versions="${app.id}">Версии</button><button data-app-update="${app.id}">Обновить APK</button>
        </div>
      </article>`).join("") || '<div class="admin-empty">Приложений пока нет. Добавьте первое приложение.</div>';

    const feedbackList = $("#adminFeedbackList");
    if (feedbackList) feedbackList.innerHTML = notice("feedback") || (feedback.feedback || []).map(item => `
      <article class="admin-feedback"><p>${escapeHTML(item.message)}</p><small>${escapeHTML(item.created_at||"")} · ${escapeHTML(item.user_id||"")} · ${escapeHTML(item.status||"open")}</small><button data-feedback-resolve="${item.id}" data-status="${item.status==="resolved"?"open":"resolved"}">${item.status==="resolved"?"Вернуть в работу":"Закрыть обращение"}</button></article>`).join("") || '<div class="admin-empty">Обращений пока нет.</div>';

    const daily = data.downloads_by_day || [];
    const maxDaily = Math.max(1, ...daily.map(item => Number(item.count) || 0));
    const dailyBars = daily.length ? daily.map(item => {
      const count = Math.max(0, Number(item.count) || 0);
      const width = Math.max(2, Math.round(count / maxDaily * 100));
      const date = new Date(item.day + "T00:00:00");
      const label = Number.isNaN(date.getTime()) ? item.day : date.toLocaleDateString();
      return '<div class="admin-chart-row"><span>' + escapeHTML(label) + '</span><div class="admin-chart-track"><i style="width:' + width + '%"></i></div><strong>' + count + '</strong></div>';
    }).join("") : '<p class="admin-empty">Данных о скачиваниях пока нет.</p>';
    const campaignRows = (data.ads || []).map(ad => '<article class="admin-data-row"><div><strong>' + escapeHTML(ad.title) + '</strong><small>' + (Number(ad.impressions)||0) + ' показов · ' + (Number(ad.clicks)||0) + ' кликов · CTR ' + (Number(ad.ctr||0)*100).toFixed(2) + '%</small><small>' + escapeHTML(ad.starts_at||'') + ' — ' + escapeHTML(ad.ends_at||'') + (ad.ended?' · завершена':ad.active?' · активна':' · приостановлена') + '</small></div><div class="admin-actions"><button data-ad-toggle="' + ad.id + '" data-active="' + (ad.active?0:1) + '">' + (ad.active?"Выключить":"Включить") + '</button><button data-ad-edit="' + ad.id + '" data-title="' + escapeHTML(ad.title) + '" data-kind="' + escapeHTML(ad.kind) + '" data-target="' + escapeHTML(ad.target_url) + '" data-creative="' + escapeHTML(ad.creative_url||"") + '" data-starts="' + escapeHTML(ad.starts_at) + '" data-ends="' + escapeHTML(ad.ends_at) + '" data-priority="' + (Number(ad.priority)||0) + '">Изменить</button><button data-ad-finish="' + ad.id + '" ' + (ad.ended?'disabled':'') + '>Завершить</button><button data-ad-delete="' + ad.id + '">Удалить</button></div></article>').join("") || '<p class="admin-empty">Рекламных кампаний пока нет.</p>';
    const adDailyRows=(data.ads_by_day||[]).slice().reverse().map(row=>{const impressions=Number(row.impressions)||0,clicks=Number(row.clicks)||0;return '<article class="admin-data-row"><div><strong>'+escapeHTML(row.day)+'</strong><small>'+impressions+' показов · '+clicks+' переходов · CTR '+(impressions?((clicks/impressions)*100).toFixed(2):'0.00')+'%</small></div></article>';}).join("")||'<p class="admin-empty">Статистика по дням появится после первых показов.</p>';
    const adReportRows=(adReportsData.reports||[]).map(r=>'<article class="admin-data-row"><div><strong>'+escapeHTML(r.ad_title||"Рекламная кампания")+' · '+escapeHTML(r.reason)+'</strong><small>'+escapeHTML(r.first_name||r.username||r.reporter_id)+' · '+escapeHTML(r.created_at||"")+' · '+escapeHTML(r.status)+'</small><p>'+escapeHTML(r.details||"")+'</p></div><div class="admin-actions"><button type="button" data-ad-report-action="'+r.id+'" data-status="investigating">В работе</button><button type="button" data-ad-report-action="'+r.id+'" data-status="resolved">Решена</button><button type="button" data-ad-report-action="'+r.id+'" data-status="rejected">Отклонить</button></div></article>').join("")||'<p class="admin-empty">Жалоб на рекламу пока нет.</p>';
    const sponsorRows = failures.sponsors ? notice("sponsors") : (sponsors.campaigns||[]).map(x=>{
      const active=Number(x.active_subscribers)||0,clicks=Number(x.clicks)||0,views=Number(x.views)||0;
      const amount=x.pricing_model==="cpa"?active*(Number(x.price_per_subscriber)||0):Number(x.fixed_price)||0;
      return `<article class="admin-data-row"><div><strong>${escapeHTML(x.sponsor_name)} — ${escapeHTML(x.title)}</strong><small>${escapeHTML(x.channel_title)} · ${x.active?"активна":"выключена"}</small><small>${views} уникальных просмотров · ${clicks} уникальных переходов · ${active} активных подписчиков · всего привлечено ${Number(x.total_attributed)||0}</small><small>К оплате: ${amount.toFixed(2)} · ${x.payment_status==="paid"?"ОПЛАЧЕНО":"НЕ ОПЛАЧЕНО"}</small></div><div class="admin-actions"><button data-sponsor-paid="${x.id}" data-paid="${x.payment_status==="paid"?"unpaid":"paid"}">${x.payment_status==="paid"?"Снять отметку оплаты":"Отметить оплаченным"}</button><button data-sponsor-toggle="${x.id}" data-active="${x.active?0:1}">${x.active?"Приостановить":"Активировать"}</button><button data-sponsor-delete="${x.id}">Удалить</button></div></article>`;
    }).join("") || '<p class="admin-empty">Пока нет спонсоров. Создай первую кампанию.</p>';
    const promotionRows=(promotions.promotions||[]).map(x=>{
      const label=x.placement==="featured"?"Главная подборка":"Топ категории";
      return `<article class="admin-data-row"><div><strong>${escapeHTML(x.app_title)} — ${label}</strong><small>${escapeHTML(x.first_name||x.owner_id)} · ${x.duration_days} дней · ${Number(x.price_stars)>0?Number(x.price_stars)+" ⭐":"—"}</small><small>${escapeHTML(x.status)} · ${escapeHTML(x.payment_status)}</small></div><div class="admin-actions">${x.status==="pending"?`<button data-promotion-action="${x.id}" data-status="approved" ${Number(x.price_stars)>0&&x.payment_status!=="paid"?"disabled":""}>Одобрить</button><button data-promotion-action="${x.id}" data-status="rejected">Отклонить</button>`:""}${x.payment_status==="unpaid"&&!(Number(x.price_stars)>0)?`<button data-promotion-payment="${x.id}" data-payment="paid">Отметить старую оплату</button>`:""}</div></article>`;
    }).join("") || '<p class="admin-empty">Заявок на продвижение пока нет.</p>';
    const planRows=(developerPlans.plans||[]).map(x=>`<article class="admin-data-row"><div><strong>${escapeHTML(x.first_name||x.user_id)} — ${x.plan_key==="pro_year"?"Developer Pro / год":"Developer Pro / месяц"}</strong><small>$${Number(x.price_usd||0).toFixed(2)} · ${escapeHTML(x.status)} · ${escapeHTML(x.payment_status)}</small></div><div class="admin-actions">${x.status==="pending"?`<button data-plan-action="${x.id}" data-status="rejected">Отклонить</button>`:""}${x.payment_status==="unpaid"&&x.status==="pending"?`<button data-plan-payment="${x.id}" data-payment="paid">Подтвердить оплату</button>`:""}</div></article>`).join("") || '<p class="admin-empty">Заявок Developer Pro пока нет.</p>';
    const auditRows = (audit.events || []).map(event => '<article class="admin-audit-row"><strong>' + escapeHTML(event.action) + '</strong><span>' + escapeHTML(event.target||"—") + '</span><small>' + escapeHTML(event.created_at||"") + ' · ID ' + escapeHTML(event.actor_id||"") + '</small></article>').join("") || '<p class="admin-empty">Журнал пока пуст.</p>';
    const analytics = $("#adminAnalytics");
    if (analytics) {
      const visitRows = analyticsData.visits_by_day || [];
      const maxVisits = Math.max(1, ...visitRows.map(row => Number(row.visits) || 0));
      const visitChart = visitRows.length ? visitRows.map(row => {
        const value = Math.max(0, Number(row.visits) || 0);
        const width = Math.max(2, Math.round(value / maxVisits * 100));
        return '<div class="admin-chart-row"><span>' + escapeHTML(row.day) + '</span><div class="admin-chart-track"><i style="width:' + width + '%"></i></div><strong>' + value + '</strong></div>';
      }).join("") : '<p class="admin-empty">За выбранный период посещений пока нет.</p>';
      analytics.innerHTML = notice("analytics") +
        '<div class="admin-analytics-toolbar"><label for="adminAnalyticsPeriod">Период</label><select id="adminAnalyticsPeriod"><option value="7">7 дней</option><option value="30">30 дней</option><option value="90">90 дней</option><option value="365">12 месяцев</option></select></div>' +
        '<div class="admin-metric-grid"><p>Посещения за период: <strong>' + analyticsMetric(analyticsData.totals.visits_period) + '</strong></p><p>Уникальные за период: <strong>' + analyticsMetric(analyticsData.totals.visitors_period) + '</strong></p><p>Посещения за 7 дней: <strong>' + analyticsMetric(analyticsData.totals.visits_7d) + '</strong></p><p>Посещения за 30 дней: <strong>' + analyticsMetric(analyticsData.totals.visits_30d) + '</strong></p><p>Пользователи всего: <strong>' + analyticsMetric(analyticsData.totals.users) + '</strong></p><p>Курсы: <strong>' + analyticsMetric(analyticsData.totals.courses) + '</strong></p><p>Покупки за период: <strong>' + analyticsMetric(analyticsData.totals.purchases_period) + '</strong></p><p>Скачивания за период: <strong>' + analyticsMetric(analyticsData.totals.downloads_period) + '</strong></p><p>Выручка за период: <strong>' + analyticsMetric(analyticsData.totals.stars_revenue_period) + ' ⭐</strong></p></div>' +
        '<h3>Посещения по дням</h3><div class="admin-chart">' + visitChart + '</div>' +
        '<h3>Популярные приложения</h3>' + ((analyticsData.top_apps||[]).map(a=>'<article class="admin-data-row"><strong>'+escapeHTML(a.title)+'</strong><small>'+Number(a.downloads_period||0)+' скачиваний за выбранный период</small></article>').join("") || '<p class="admin-empty">Пока нет скачиваний приложений.</p>') +
        '<h3>Посещения по страницам</h3>' + ((analyticsData.top_pages||[]).map(p=>'<article class="admin-data-row"><strong>'+escapeHTML(p.page_key)+'</strong><small>'+Number(p.visits||0)+' посещений · '+Number(p.visitors||0)+' посетителей</small></article>').join("") || '<p class="admin-empty">За выбранный период страниц с посещениями нет.</p>') +
        '<h3>Последние действия администратора</h3>' + (failures.audit ? notice("audit") : auditRows);
      const periodSelect = $("#adminAnalyticsPeriod");
      if (periodSelect) {
        periodSelect.value = String(state.adminAnalyticsDays || 30);
        if (!periodSelect.dataset.bound) {
          periodSelect.dataset.bound = "1";
          periodSelect.addEventListener("change", () => {
            state.adminAnalyticsDays = Number(periodSelect.value);
            loadAdmin().catch(error => toast(error.message || "Не удалось обновить аналитику"));
          });
        }
      }
    }

    let extra = $("#adminExtras");
    if (!extra) {
      extra = document.createElement("section");
      extra.id = "adminExtras";
      extra.className = "admin-extras";
      $("#page-admin").append(extra);
    }
    const activeExtraTab = "";
    extra.innerHTML = `
      <div class="admin-section-heading"><span class="eyebrow">WORKSPACE</span><h2>Управление платформой</h2><p>Каждый раздел работает независимо. Если данных ещё нет, здесь будет показан ноль или пустое состояние.</p><p id="adminLoadStatus" class="admin-hint" aria-live="polite"></p></div>
      <div class="admin-tabs admin-extra-tabs">
        <button type="button" data-extra-tab="categories">Категории</button><button type="button" data-extra-tab="channels">Каналы и публикация</button><button type="button" data-extra-tab="ads">Реклама</button><button data-extra-tab="sponsors">Спонсоры</button><button data-extra-tab="monetization">Монетизация</button><button data-extra-tab="courses">Курсы</button><button data-extra-tab="creator-rewards">Creator Rewards</button><button data-extra-tab="users">Пользователи</button><button data-extra-tab="developers">Разработчики</button><button data-extra-tab="notifications">Уведомления</button><button data-extra-tab="audit">Журнал</button><button data-extra-tab="telegram">Telegram</button><button data-extra-tab="promotion">Автопродвижение</button><button data-extra-tab="growth">Рост</button><button data-extra-tab="analytics">Аналитика</button><button data-extra-tab="autopilot">Автопилот</button><button data-extra-tab="payments">Stars / платежи</button><button data-extra-tab="reviews">Отзывы</button><button data-extra-tab="manual-promotions">Ручное продвижение</button>
      </div>
      <section data-extra-panel="reviews" hidden><h3>Модерация отзывов</h3>${notice("reviews")}${(reviewsData.reviews||[]).map(r=>'<article class="admin-data-row"><div><strong>'+escapeHTML(r.app_title)+' · '+Number(r.rating)+'/5</strong><p>'+escapeHTML(r.review_text||"")+'</p><small>'+escapeHTML(r.first_name||r.user_id)+' · '+escapeHTML(r.created_at||"")+' · '+escapeHTML(r.status)+'</small></div><div class="admin-actions">'+(r.status==="pending"?'<button data-review-action="'+r.id+'" data-status="approved">Опубликовать</button><button data-review-action="'+r.id+'" data-status="rejected">Отклонить</button>':'')+'</div></article>').join("")||(failures.reviews?"":'<p class="admin-empty">Отзывов пока нет.</p>')}</section>
      <section data-extra-panel="manual-promotions" hidden><h3>Ручное продвижение</h3><p>Выбирай опубликованное приложение, задавай место, приоритет и срок. Ручное размещение имеет приоритет над обычной сортировкой каталога.</p>${notice("manualPromotions")}<form id="manualPromotionForm"><label>Приложение<select name="app_id" required><option value="">Выбрать приложение</option>${(data.apps||[]).filter(a=>a.status==="published").map(a=>'<option value="'+a.id+'">'+escapeHTML(a.title)+'</option>').join("")}</select></label><label>Размещение<select name="placement"><option value="home_featured">Главная — избранное</option><option value="top">Топ каталога</option><option value="editors_choice">Выбор редакции</option><option value="recommended">Рекомендуем</option><option value="search_boost">Приоритет в поиске</option></select></label><label>Приоритет (0–1000)<input name="priority" type="number" min="0" max="1000" value="100" required></label><label>Начало<input name="starts_at" type="datetime-local" required></label><label>Окончание<input name="ends_at" type="datetime-local" required></label><button class="primary-button full-button">Создать продвижение</button></form><h4>Активные и прошлые размещения</h4>${(manualPromotionsData.promotions||[]).map(p=>'<article class="admin-data-row"><div><strong>'+escapeHTML(p.app_title)+'</strong><small>'+escapeHTML(p.placement)+' · приоритет '+Number(p.priority)+' · '+escapeHTML(p.starts_at)+' — '+escapeHTML(p.ends_at)+'</small><small>'+ (Number(p.active)===1?"Активно":"Остановлено")+'</small></div><button data-manual-promotion-toggle="'+p.id+'" data-active="'+(Number(p.active)===1?"0":"1")+'">'+(Number(p.active)===1?"Остановить":"Включить")+'</button></article>').join("")||'<p class="admin-empty">Ручных размещений пока нет.</p>'}</section>
      <section data-extra-panel="categories"><h3>Категории</h3>${notice("categories")}<form id="categoryForm"><input name="slug" placeholder="slug" required><input name="title" placeholder="Название" required><input name="icon" placeholder="Иконка"><button>Добавить</button></form><div>${(categories.categories||[]).map(c=>`<article class="admin-data-row"><strong>${escapeHTML(c.title)} <small>(${escapeHTML(c.slug)})</small></strong><div class="admin-actions"><button data-category-edit="${c.id}" data-title="${escapeHTML(c.title)}" data-icon="${escapeHTML(c.icon||"")}">Изменить</button><button data-category-delete="${c.id}">Удалить</button></div></article>`).join("") || (failures.categories ? "" : '<p class="admin-empty">Категорий пока нет.</p>')}</div></section>
      <section data-extra-panel="channels" hidden><h3>Канал публикации APPNEST</h3><p>Здесь можно заменить @app_1m на любой публичный канал, которым управляет бот. Изменение не требует правки кода.</p><p><strong>Сейчас:</strong> ${promotionConfig.channel_title?escapeHTML(promotionConfig.channel_title)+(promotionConfig.channel_username?" · @"+escapeHTML(promotionConfig.channel_username):""):"канал ещё не подключён"}</p><form id="promotionChannelForm"><label>Новый канал APPNEST<input name="channel" value="${escapeHTML(promotionConfig.channel_username ? "@"+promotionConfig.channel_username : promotionConfig.channel_id || "")}" placeholder="@username, https://t.me/username или ID -100…" required></label><button type="submit" class="secondary-button">Проверить и сохранить канал</button></form><div id="promotionChannelResult" role="status" aria-live="polite"></div><p class="admin-hint">Бот должен быть администратором выбранного канала. После смены канала автопубликация выключается до повторного включения.</p><hr><h3>Обязательные каналы для скачивания</h3>${notice("overview")}<form id="channelForm"><input name="chat_id" placeholder="@channel или -100…" required><input name="title" placeholder="Название" required><input name="invite_url" placeholder="https://t.me/..." required><button>Добавить канал</button></form><label>Условие подписки<select id="subscriptionMode"><option value="all">На все каналы</option><option value="any">На любой канал</option></select></label><label class="setting-row"><input id="subscriptionsEnabled" type="checkbox"> Требовать подписку при скачивании</label><div>${(data.channels||[]).map(c=>`<article class="admin-data-row"><strong>${escapeHTML(c.title)} <small>· ${c.enabled?"включён":"выключен"}</small></strong><div class="admin-actions"><button data-channel-toggle="${c.id}" data-enabled="${c.enabled?0:1}">${c.enabled?"Отключить":"Включить"}</button><button data-channel-delete="${c.id}">Удалить</button></div></article>`).join("") || (failures.overview ? "" : '<p class="admin-empty">Каналы не добавлены.</p>')}</div></section>
      <section data-extra-panel="ads" hidden><h3>Рекламные кампании</h3><div class="admin-metric-grid"><p>Всего кампаний: <strong>${Number(data.ad_stats?.campaigns)||0}</strong></p><p>Активны сейчас: <strong>${Number(data.ad_stats?.active_campaigns)||0}</strong></p><p>Показы: <strong>${Number(data.ad_stats?.impressions)||0}</strong></p><p>Переходы: <strong>${Number(data.ad_stats?.clicks)||0}</strong></p><p>CTR: <strong>${(Number(data.ad_stats?.ctr||0)*100).toFixed(2)}%</strong></p><p>Завершены: <strong>${Number(data.ad_stats?.ended_campaigns)||0}</strong></p></div><p>Платные рекламные сети не подключены. Эти кампании размещаются внутри APPNEST; оплата рекламодателем через внешний сервис не имитируется.</p><form id="adForm"><input name="title" placeholder="Название кампании" required><select name="kind"><option value="banner">Баннер</option><option value="channel">Telegram-канал</option><option value="task">Задание</option></select><input name="creative_url" placeholder="URL изображения (необязательно)"><input name="target_url" placeholder="HTTPS ссылка" required><label>Начало<input name="starts_at" type="datetime-local" required></label><label>Окончание<input name="ends_at" type="datetime-local" required></label><button>Создать кампанию</button></form><p>Частота: не более 3 показов одного объявления пользователю в день.</p>${notice("overview")}<h3>Текущие кампании</h3><div class="admin-record-list">${campaignRows}</div><h3>Эффективность за последние 30 дней</h3><div class="admin-record-list">${adDailyRows}</div><h3>Жалобы на рекламу</h3>${notice("adReports")}<div class="admin-record-list">${adReportRows}</div></section>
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
        <p>Бот продолжает работать через long polling. Подпись событий проверяется через HMAC на основе уже настроенного BOT_TOKEN — отдельный секрет не нужен. После обновления кода нужно перезапустить Python-бота.</p>
        <p>Worker BOT_TOKEN: <strong>${sponsors.forwarder?.bot_token_configured?"настроен":"не настроен"}</strong>. Сам Python-бот должен быть перезапущен с новой версией main.py, чтобы считать подписки.</p>
        <h3>Кампании</h3>${sponsorRows}
      </section>
      <section data-extra-panel="monetization" hidden><h3>Платное продвижение приложений</h3><div class="admin-metric-grid"><p>Оплачено заявок: <strong>${Number(data.promotion_finance?.paid_orders)||0}</strong></p><p>Получено Stars: <strong>${Number(data.promotion_finance?.paid_stars)||0} ⭐</strong></p><p>Возвращено Stars: <strong>${Number(data.promotion_finance?.refunded_stars)||0} ⭐</strong></p><p>Чистый итог: <strong>${Number(data.promotion_finance?.net_stars)||0} ⭐</strong></p></div><p>Суммы учитывают только подтверждённые Telegram Stars платежи и зарегистрированные возвраты. Ожидающие счета не считаются доходом.</p><p>Заявки на платные места в каталоге.</p>${notice("promotions")}${promotionRows}<hr><h3>Developer Pro</h3><p>Расширенная аналитика скачиваний.</p>${notice("developerPlans")}${planRows}</section>
      <section data-extra-panel="users" hidden><h3>Пользователи и роли</h3><p>Роль разработчика определяется по опубликованным/созданным приложениям или курсам. Роль администратора меняется только с подтверждением и записывается в журнал.</p>${notice("users")}${(users.users||[]).map(u=>`<article class="admin-data-row"><div><strong>${escapeHTML(u.first_name||"Пользователь")} @${escapeHTML(u.username||"")}</strong><small>${escapeHTML(u.telegram_id)} · ${u.is_blocked?"заблокирован":"активен"} · ${u.is_admin?"Администратор":u.is_developer?"Разработчик":"Пользователь"}</small></div><div class="admin-actions">${u.can_manage_role?'<button type="button" data-user-role="'+escapeHTML(u.telegram_id)+'" data-role="'+(u.is_admin?"user":"admin")+'">'+(u.is_admin?"Снять роль админа":"Назначить админом")+'</button>':'<button type="button" disabled title="Основная роль или собственная учётная запись защищена">Защищённая роль</button>'}<button type="button" data-user-block="${escapeHTML(u.telegram_id)}" data-blocked="${u.is_blocked?0:1}">${u.is_blocked?"Разблокировать":"Заблокировать"}</button></div></article>`).join("") || (failures.users ? "" : '<p class="admin-empty">Пользователей пока нет.</p>')}</section>
      <section data-extra-panel="developers" hidden><h3>Разработчики</h3><p>Список пользователей, которые создали приложения или курсы. Здесь видны публикации и статус доступа; блокировка также действует на их аккаунт и API.</p>${notice("developers")}${(developers.developers||[]).map(d=>`<article class="admin-data-row"><div><strong>${escapeHTML(d.first_name||"Разработчик")} @${escapeHTML(d.username||"")}</strong><small>${escapeHTML(d.telegram_id)} · приложений: ${Number(d.apps_count)||0} (опубликовано: ${Number(d.published_apps)||0}) · курсов: ${Number(d.courses_count)||0} (опубликовано: ${Number(d.published_courses)||0}) · ${d.is_blocked?"заблокирован":"активен"}</small></div>${d.can_block?'<button type="button" data-user-block="'+escapeHTML(d.telegram_id)+'" data-blocked="'+(d.is_blocked?0:1)+'">'+(d.is_blocked?"Разблокировать":"Заблокировать")+'</button>':'<button type="button" disabled>Администратор защищён</button>'}</article>`).join("") || (failures.developers ? "" : '<p class="admin-empty">Разработчиков пока нет. Они появятся после создания первого приложения или курса.</p>')}</section>
      <section data-extra-panel="notifications" hidden><h3>Уведомления</h3>${notice("notifications")}<form id="notificationForm"><input name="title" placeholder="Заголовок" required><textarea name="message" placeholder="Сообщение" required></textarea><button>Опубликовать</button></form><h3>Опубликованные уведомления</h3>${(notifications.notifications||[]).map(n=>`<article class="admin-data-row"><strong>${escapeHTML(n.title)} <small>· ${n.active?"активно":"скрыто"}</small></strong><button data-notification-toggle="${n.id}" data-active="${n.active?0:1}">${n.active?"Скрыть":"Показать"}</button></article>`).join("") || (failures.notifications ? "" : '<p class="admin-empty">Уведомлений пока нет.</p>')}</section>
      <section data-extra-panel="audit" hidden><h3>Журнал действий</h3>${notice("audit")}${auditRows}</section>
      <section data-extra-panel="telegram" hidden><h3>Подключение Telegram</h3><p>Установить кнопку запуска APPNEST в меню бота.</p><button class="primary-button" id="telegramMenuButton" type="button">Установить кнопку «Открыть APPNEST»</button><hr><h3>Проверка канала</h3><p>Добавь бота администратором канала. Обязательная подписка останется выключенной до твоего решения.</p><form id="channelVerifyForm"><input name="chat_id" placeholder="@username или ссылка на канал" required><button class="secondary-button">Проверить и подключить канал</button></form><div id="channelVerifyResult"></div><hr><h3>Диагностика APPNEST</h3><button type="button" class="secondary-button" id="runDiagnostics">Проверить API, D1, R2 и Telegram</button><div id="diagnosticsResult"></div><hr><h3>Резервный доступ администратора</h3><p>Одноразовые коды для входа, если Telegram и обычный вход недоступны.</p><button type="button" class="secondary-button" id="generateRecoveryCodes">Создать 8 резервных кодов</button><button type="button" class="secondary-button" id="revokeRecoveryCodes">Отозвать все коды</button></section>
<section data-extra-panel="promotion" hidden>
  ${notice("promotionSettings")}${notice("promotionQueue")}
  <h3>Автопродвижение APPNEST</h3>
  <p>Worker автоматически подбирает новые опубликованные приложения и отправляет не более одного поста за 24 часа. Текст формируется только из данных карточки приложения; внешние AI-сервисы не используются.</p>
  <p><strong>Состояние:</strong> ${Number(promotionConfig.enabled)===1?"включено":"выключено"}</p>
  <p><strong>Канал:</strong> ${promotionConfig.channel_title?escapeHTML(promotionConfig.channel_title)+(promotionConfig.channel_username?" · @"+escapeHTML(promotionConfig.channel_username):""):"не подключён"}</p>
  <p><strong>Очередь:</strong> ${Object.entries(promotionSettings.queue_counts||{}).map(([key,value])=>escapeHTML(key)+": "+Number(value)).join(" · ")||"пусто"}</p>
  <p class="admin-hint">Канал публикации меняется во вкладке «Каналы и публикация».</p>
  <label class="setting-row"><input id="promotionEnabled" type="checkbox" ${Number(promotionConfig.enabled)===1?"checked":""}> Включить автоматическую публикацию</label>
  <p class="admin-hint">Включение разрешено только после проверки канала. Для остановки сними галочку. Если результат отправки в Telegram неизвестен, пост помечается «uncertain» и не отправляется повторно автоматически.</p>
  <div id="promotionResult"></div>
  <h4>Последние публикации</h4>
  <div>${(promotionQueue.jobs||[]).slice(0,12).map(job=>'<article class="admin-data-row"><div><strong>App #' + (Number(job.app_id)||"—") + ' · ' + escapeHTML(job.status) + '</strong><small>' + escapeHTML(job.last_error||job.sent_at||job.created_at||"") + '</small></div></article>').join("")||'<p class="admin-empty">Публикаций пока нет.</p>'}</div>
</section>
<section data-extra-panel="growth" hidden>
  ${notice("growth")}
  <h3>APPNEST Growth System</h3>
  <p>Реферальные приглашения и рекомендации строятся по реальным действиям пользователей. Партнёрские контакты не отправляются автоматически и требуют явного разрешения.</p>
  <div class="admin-metric-grid">
    <p>Приглашено пользователей: <strong>${Number(growthData.referrals?.total)||0}</strong></p>
    <p>Пригласивших: <strong>${Number(growthData.referrals?.inviters)||0}</strong></p>
  </div>
  <h4>Кампании внутри APPNEST</h4>
  <form id="growthCampaignForm">
    <label>Название<input name="title" maxlength="120" required></label>
    <label>Текст кампании<textarea name="message" maxlength="1000" required></textarea></label>
    <label>Текст кнопки<input name="cta_label" maxlength="40" value="Открыть"></label>
    <label>HTTPS-ссылка<input name="target_url" type="url" placeholder="https://..." required></label>
    <label>Категория (необязательно)<input name="target_category" maxlength="80"></label>
    <label>Начало<input name="starts_at" type="datetime-local" required></label>
    <label>Окончание<input name="ends_at" type="datetime-local" required></label>
    <button class="secondary-button">Создать черновик кампании</button>
  </form>
  <div>${(growthData.campaigns||[]).map(c=>'<article class="admin-data-row"><div><strong>'+escapeHTML(c.title)+'</strong><small>'+escapeHTML(c.status)+' · '+Number(c.impressions||0)+' показов · '+Number(c.clicks||0)+' переходов · CTR '+Number(c.ctr||0).toFixed(2)+'%</small><small>'+escapeHTML(c.starts_at||'')+' — '+escapeHTML(c.ends_at||'')+'</small></div><div class="admin-actions"><button data-growth-campaign-edit="'+c.id+'" data-title="'+escapeHTML(c.title)+'" data-message="'+escapeHTML(c.message||'')+'" data-cta="'+escapeHTML(c.cta_label||'')+'" data-target="'+escapeHTML(c.target_url||'')+'" data-category="'+escapeHTML(c.target_category||'')+'" data-starts="'+escapeHTML(c.starts_at||'')+'" data-ends="'+escapeHTML(c.ends_at||'')+'">Изменить</button>'+(c.status==="active"?'<button data-growth-campaign="'+c.id+'" data-status="paused">Пауза</button>':'<button data-growth-campaign="'+c.id+'" data-status="active">Активировать</button>')+(c.status!=="archived"?'<button data-growth-campaign="'+c.id+'" data-status="archived">Завершить</button>':'')+'<button data-growth-campaign-delete="'+c.id+'">Удалить</button></div></article>').join("")||'<p class="admin-empty">Кампаний пока нет.</p>'}</div>
  <hr><h4>Партнёрская база</h4>
  <p>Система хранит контакты и статусы. Она не пишет партнёрам, не публикует сообщения в чужих группах и не рассылает спам.</p>
  <form id="growthPartnerForm">
    <label>Имя / организация<input name="name" maxlength="120" required></label>
    <label>Контактная HTTPS-ссылка<input name="contact_url" type="url" placeholder="https://..."></label>
    <label>Заметки<textarea name="notes" maxlength="1000"></textarea></label>
    <label class="setting-row"><input name="permission_confirmed" type="checkbox"> У меня есть явное разрешение партнёра на контакт</label>
    <button class="secondary-button">Добавить партнёра</button>
  </form>
  <div>${(growthData.partners||[]).map(p=>'<article class="admin-data-row"><div><strong>'+escapeHTML(p.name)+'</strong><small>'+escapeHTML(p.status)+' · '+(Number(p.permission_confirmed)===1?'разрешение подтверждено':'разрешение не подтверждено')+'</small><small>'+escapeHTML(p.contact_url||p.notes||"")+'</small></div><div class="admin-actions">'+(Number(p.permission_confirmed)===1&&p.status!=="contacted"&&p.status!=="active"?'<button data-growth-partner="'+p.id+'" data-status="contacted" data-permission="1">Отметить контакт</button>':'')+'<button data-growth-partner="'+p.id+'" data-status="declined" data-permission="'+(Number(p.permission_confirmed)===1?'1':'0')+'">Отклонить</button></div></article>').join("")||'<p class="admin-empty">Партнёры пока не добавлены.</p>'}</div>
</section>
<section data-extra-panel="analytics" hidden>
  ${notice("analytics")}
  <h3>Аналитика APPNEST</h3>
  <p>Фактические показатели из D1. Суточные снимки создаются автоматически существующим Worker Cron.</p>
  <div class="admin-metric-grid">
    <p>Приложений: <strong>${analyticsMetric(analyticsData.totals.apps)}</strong></p>
    <p>Пользователей: <strong>${analyticsMetric(analyticsData.totals.users)}</strong></p>
    <p>Посещений: <strong>${analyticsMetric(analyticsData.totals.visits_total)}</strong></p>
    <p>Уникальных посетителей: <strong>${analyticsMetric(analyticsData.totals.visitors_total)}</strong></p>
    <p>Посещений за 7 дней: <strong>${analyticsMetric(analyticsData.totals.visits_7d)}</strong></p>
    <p>Скачиваний всего: <strong>${analyticsMetric(analyticsData.totals.downloads)}</strong></p>
    <p>За 7 дней: <strong>${analyticsMetric(analyticsData.totals.downloads_7d)}</strong></p>
    <p>За 30 дней: <strong>${analyticsMetric(analyticsData.totals.downloads_30d)}</strong></p>
    <p>Pro-пользователей: <strong>${analyticsMetric(analyticsData.active_pro)}</strong></p>
    <p>Выручка Stars: <strong>${analyticsMetric(analyticsData.totals.stars_revenue)} ⭐</strong></p>
    <p>Рефералов: <strong>${analyticsMetric(analyticsData.growth.referrals)}</strong></p>
  </div>
  <h4>Тренд по дням (последние снимки)</h4>
  ${(analyticsData.daily||[]).slice().reverse().map(d=>'<article class="admin-data-row"><strong>'+escapeHTML(d.day)+'</strong><small>'+Number(d.downloads||0)+' скачиваний · '+Number(d.new_users||0)+' новых пользователей · '+Number(d.active_users||0)+' активных · '+Number(d.referrals||0)+' приглашений · '+Number(d.campaign_clicks||0)+' переходов</small></article>').join("")||'<p class="admin-empty">Суточные данные появятся после первого запуска расписания.</p>'}
  <h4>Популярные приложения</h4>
  ${(analyticsData.top_apps||[]).map(a=>'<article class="admin-data-row"><strong>'+escapeHTML(a.title)+'</strong><small>'+Number(a.downloads_30d||0)+' скачиваний за 30 дней · всего '+Number(a.downloads||0)+'</small></article>').join("")||'<p class="admin-empty">Пока нет опубликованных приложений.</p>'}
  <button type="button" class="secondary-button" id="refreshAnalytics">Обновить аналитику</button>
</section>
<section data-extra-panel="autopilot" hidden>
  ${notice("autopilot")}${notice("recommendations")}
  <h3>Analytics & Autopilot</h3>
  <p>Автопилот анализирует фактические скачивания, кампании и каталог. Он может автоматически приостанавливать только просроченные кампании APPNEST. Цены, контент, публикации и партнёрские сообщения без подтверждения не меняются.</p>
  <label class="setting-row"><input type="checkbox" id="autopilotEnabled" ${Number(autopilotSettings.settings?.enabled)===1?"checked":""}> Включить безопасный автопилот</label>
  <p>Последний расчёт: <strong>${escapeHTML(autopilotSettings.settings?.last_run_day||"ещё не запускался")}</strong></p>
  <h4>Рекомендации системы</h4>
  ${(autopilotRecommendations.recommendations||[]).map(r=>'<article class="admin-data-row"><div><strong>'+escapeHTML(r.title)+'</strong><small>'+escapeHTML(r.priority)+' · '+escapeHTML(r.status)+' · '+escapeHTML(r.kind)+'</small><p>'+escapeHTML(r.description)+'</p></div><div class="admin-actions">'+(r.status==="pending"?'<button data-autopilot-recommendation="'+r.id+'" data-status="approved">Принять</button><button data-autopilot-recommendation="'+r.id+'" data-status="dismissed">Скрыть</button>':'')+'</div></article>').join("")||'<p class="admin-empty">Рекомендаций пока нет. Они появятся после суточного анализа.</p>'}
</section>
<section data-extra-panel="payments" hidden>
  ${notice("payments")}
  <h3>APPNEST Paid Apps — правила продаж</h3>
  <form id="monetizationSettingsForm">
    <label>Минимальная цена приложения (Stars)<input name="app_min_price_stars" type="number" min="1" max="100000" step="1" value="${Number(monetizationSettings.app_min_price_stars||50)}" required></label>
    <label>Комиссия APPNEST (%)<input name="app_commission_percent" type="number" min="0" max="50" step="1" value="${Number(monetizationSettings.app_commission_percent??15)}" required></label>
    <label class="setting-row"><input name="fixed_fee_enabled" type="checkbox" ${Number(monetizationSettings.fixed_fee_enabled)===1?"checked":""}> Включить фиксированную комиссию</label>
    <label>Фиксированная комиссия (Stars)<input name="fixed_fee_stars" type="number" min="0" max="100000" step="1" value="${Number(monetizationSettings.fixed_fee_stars||0)}" required></label>
    <label class="setting-row"><input name="paid_apps_enabled" type="checkbox" ${Number(monetizationSettings.paid_apps_enabled)===1?"checked":""}> Разрешить платные приложения</label>
    <label class="setting-row"><input name="free_apps_enabled" type="checkbox" ${Number(monetizationSettings.free_apps_enabled)===1?"checked":""}> Разрешить бесплатные публикации</label>
    <p>Процентная комиссия округляется до ближайшего целого Stars; при включении к ней добавляется фиксированная комиссия. Остаток учитывается как задолженность разработчику; автоматическая выплата не заявляется.</p>
    <button class="primary-button">Сохранить правила монетизации</button>
  </form>
  <hr>
  <h3>Telegram Stars — тарифы и продвижение</h3>
  <p>Здесь настраиваются цены APPNEST Pro и продвижения. Оплата подтверждается серверным событием Telegram.</p>
  ${(paymentsData.products||[]).map(p=>'<form class="pro-admin-product" data-pro-product-form="'+escapeHTML(p.product_key)+'"><strong>'+escapeHTML(p.title)+'</strong><label>Цена в Stars<input name="price_stars" type="number" min="1" max="10000" step="1" value="'+Number(p.price_stars)+'" required></label><label class="setting-row"><input name="active" type="checkbox" '+(Number(p.active)===1?'checked':'')+'> Тариф доступен</label><button class="secondary-button">Сохранить тариф</button></form>').join("")||'<p class="admin-empty">Тарифы не загружены.</p>'}
  <div class="admin-metric-grid"><p>Платежей: <strong>${Number(paymentsData.totals.orders)||0}</strong></p><p>Оплачено: <strong>${Number(paymentsData.totals.stars)||0} ⭐</strong></p><p>Покупателей: <strong>${Number(paymentsData.totals.buyers)||0}</strong></p><p>Продажи приложений: <strong>${Number(paymentsData.app_totals?.stars)||0} ⭐</strong></p><p>Комиссия APPNEST: <strong>${Number(paymentsData.app_totals?.platform_fee_stars)||0} ⭐</strong></p><p>Начислено разработчикам: <strong>${Number(paymentsData.app_totals?.developer_net_stars)||0} ⭐</strong></p></div>
  <h4>Последние платежи</h4>
  ${(paymentsData.payments||[]).map(p=>'<article class="admin-data-row"><div><strong>#'+Number(p.id)+' · '+escapeHTML(p.app_title||p.course_title||p.first_name||p.user_id)+' · '+Number(p.amount_stars)+' ⭐</strong><small>'+escapeHTML(p.product_key||(p.course_title?"Курс":"Покупка приложения"))+' · '+escapeHTML(p.status)+' · '+escapeHTML(p.paid_at||p.created_at||'')+'</small>'+((p.app_title||p.course_title)?'<small>Комиссия: '+Number(p.platform_fee_stars||0)+' ⭐ · Автору: '+Number(p.developer_net_stars||0)+' ⭐</small><small>Telegram charge: '+escapeHTML(p.telegram_charge_id||"—")+'</small>':'')+'</div>'+(p.status==="paid"?'<button data-stars-refund="'+escapeHTML(p.payment_ref||p.id)+'">Вернуть Stars</button>':'')+'</article>').join("")||'<p class="admin-empty">Платежей пока нет.</p>'}
</section>`;

    extra.insertAdjacentHTML("beforeend", "<section data-extra-panel=\"courses\" hidden>\n<h3>Курсы: бесплатные и платные</h3>\n<form id=\"courseForm\">\n<label>Название<input name=\"title\" maxlength=\"140\" required></label>\n<label>Краткое описание<input name=\"summary\" maxlength=\"300\" required></label>\n<label>Полное описание<textarea name=\"description\" maxlength=\"5000\" required></textarea></label>\n<label>Категория<input name=\"category\" maxlength=\"60\" value=\"general\"></label>\n<label>Уровень<select name=\"level\"><option value=\"beginner\">Начальный</option><option value=\"intermediate\">Средний</option><option value=\"advanced\">Продвинутый</option><option value=\"all\">Любой</option></select></label>\n<label>Язык<select name=\"language\"><option value=\"ru\">Русский</option><option value=\"tj\">Тоҷикӣ</option><option value=\"en\">English</option></select></label>\n<label>Цена в Telegram Stars (0 = бесплатно)<input name=\"price_stars\" type=\"number\" min=\"0\" max=\"10000\" step=\"1\" value=\"0\" required></label>\n<label>URL обложки (HTTPS)<input name=\"cover_url\" type=\"url\"></label>\n<label>URL материалов (HTTPS)<input name=\"content_url\" type=\"url\" required></label>\n<label>Статус<select name=\"status\"><option value=\"draft\">Черновик</option><option value=\"published\">Опубликован</option></select></label>\n<button class=\"primary-button full-button\">Создать курс</button></form>\n<h3>Каталог курсов</h3><div id=\"adminCoursesList\"></div><h3>Заявки на платные курсы</h3><div id=\"adminCourseEnrollments\"></div></section>\n<section data-extra-panel=\"creator-rewards\" hidden><h3>Creator Rewards — ручная модерация</h3>\n<p>Награда: 500 → 3 дня, 2 000 → 7, 5 000 → 14, 10 000 → 30, 25 000 → 60 дней.</p><div id=\"adminCreatorRewardsList\"></div></section>");
    const coursesPanel=extra.querySelector('[data-extra-panel="courses"]');
    coursesPanel?.insertAdjacentHTML("afterbegin",`<form id="courseMonetizationForm"><h3>Комиссия с продаж курсов</h3><label>Комиссия APPNEST (%)<input name="commission_percent" type="number" min="0" max="50" step="1" value="${Number(courseMonetizationData.settings?.commission_percent??15)}" required></label><button class="secondary-button">Сохранить комиссию курсов</button><small>Действует только на новые покупки. Старые начисления не пересчитываются.</small></form>`);
    const selectAdminExtraTab = key => {
      const selected = key && extra.querySelector('[data-extra-tab="' + key + '"]') ? key : "";
      extra.classList.toggle("has-open-panel", Boolean(selected));
      extra.querySelectorAll("[data-extra-tab]").forEach(button => {
        const active = button.dataset.extraTab === selected;
        button.classList.toggle("active", active);
        button.setAttribute("aria-selected", active ? "true" : "false");
      });
      extra.querySelectorAll("[data-extra-panel]").forEach(panel => {
        panel.hidden = !selected || panel.dataset.extraPanel !== selected;
        if (selected && panel.dataset.extraPanel === selected && !panel.querySelector("[data-extra-back]")) {
          const back = document.createElement("button");
          back.type = "button";
          back.className = "admin-workspace-back";
          back.dataset.extraBack = "1";
          back.textContent = "← Все разделы";
          panel.insertBefore(back, panel.firstChild);
        }
      });
    };
    selectAdminExtraTab(activeExtraTab);
    const addAdminRow=(host,title,meta,actions=[],href="")=>{
      const article=document.createElement("article");article.className="admin-data-row";
      const info=document.createElement("div"),strong=document.createElement("strong"),small=document.createElement("small");
      strong.textContent=title;small.textContent=meta;info.append(strong,small);
      if(href){const link=document.createElement("a");link.href=href;link.target="_blank";link.rel="noopener noreferrer";link.textContent="Открыть видео";info.append(link);}
      article.append(info);
      if(actions.length){const box=document.createElement("div");box.className="admin-actions";actions.forEach(action=>{const button=document.createElement("button");button.type="button";button.textContent=action.label;Object.assign(button.dataset,action.data);box.append(button);});article.append(box);}
      host.append(article);
    };
    const reportHost=$("#adminContentReportsList");
    if(reportHost&&failures.reports)reportHost.innerHTML=notice("reports");
    if(reportHost&&!failures.reports){(reportsData.reports||[]).forEach(x=>addAdminRow(reportHost,"#"+x.id+" · "+x.target_type+" "+x.target_id,x.reason+" · "+x.status+" · "+(x.first_name||x.reporter_id)+" · "+x.created_at,[{label:"В работу",data:{contentReport:String(x.id),status:"investigating"}},{label:"Решено",data:{contentReport:String(x.id),status:"resolved"}},{label:"Отклонить",data:{contentReport:String(x.id),status:"rejected"}}]));if(!reportHost.children.length)reportHost.textContent="Новых жалоб нет.";}
    const payoutHost=$("#adminCreatorPayoutsList");
    if(payoutHost&&failures.creatorPayouts)payoutHost.innerHTML=notice("creatorPayouts");
    if(payoutHost&&!failures.creatorPayouts){(creatorPayoutsData.payouts||[]).forEach(x=>addAdminRow("#"+x.id+" · "+(x.first_name||x.creator_id),Number(x.amount_stars)+" ⭐ · "+x.status+" · "+x.created_at,[{label:"Одобрить",data:{creatorPayout:String(x.id),status:"approved"}},{label:"Отметить выплаченным",data:{creatorPayout:String(x.id),status:"paid"}},{label:"Отклонить",data:{creatorPayout:String(x.id),status:"rejected"}}]));if(!payoutHost.children.length)payoutHost.textContent="Заявок на выплаты пока нет.";}
    const tonConfigHost=$("#adminTonPayoutConfig");
    if(tonConfigHost){
      const settings=tonConfigData.settings||{},runtime=tonConfigData.runtime||{},treasury=runtime.treasury||{};
      const readiness=treasury.configured&&treasury.deployed
        ? "Казна готова · "+escapeHTML(treasury.address||"")+" · "+escapeHTML(treasury.balance_ton||"0")+" TON · "+escapeHTML(runtime.network||"testnet")
        : "Казна не готова: "+escapeHTML(treasury.error||"кошелёк не настроен или не активирован в сети")+(treasury.derived_address?" · Адрес из mnemonic: "+escapeHTML(treasury.derived_address):"");
      tonConfigHost.innerHTML='<p><strong>'+readiness+'</strong></p><form id="adminTonPayoutConfigForm"><label>Сеть<select name="network"><option value="testnet" '+((settings.network||"testnet")==="testnet"?"selected":"")+'>Testnet (проверочная сеть)</option><option value="mainnet" '+(settings.network==="mainnet"?"selected":"")+'>Mainnet (реальные средства)</option></select></label><label>Курс: nanoTON за 1 Telegram Star<input name="rate_nano_per_star" inputmode="numeric" pattern="[0-9]+" value="'+escapeHTML(String(settings.rate_nano_per_star||"0"))+'" required></label><label>Минимальная выплата (Stars)<input name="min_payout_stars" type="number" min="1" max="100000000" value="'+Number(settings.min_payout_stars||100)+'" required></label><label>Защитный срок после оплаты (дней)<input name="hold_days" type="number" min="0" max="90" value="'+Number(settings.hold_days??7)+'" required></label><label><input name="enabled" type="checkbox" '+(settings.enabled===1?"checked":"")+'> Включить автоматические выплаты</label><button class="secondary-button" type="submit">Сохранить настройки TON</button><small>Курс задаётся администратором вручную и фиксируется в каждой выплате. Это не биржевая котировка. Mainnet нельзя включить без отдельного разрешения и завершённого тестирования testnet.</small></form>';
      const form=$("#adminTonPayoutConfigForm");
      if(form&&!form.dataset.bound){form.dataset.bound="1";form.addEventListener("submit",async event=>{event.preventDefault();const button=form.querySelector("button[type=submit]");button.disabled=true;const d=new FormData(form);try{await request("/admin/ton-payouts/config",{method:"PATCH",body:JSON.stringify({network:d.get("network"),rate_nano_per_star:String(d.get("rate_nano_per_star")||"0"),min_payout_stars:Number(d.get("min_payout_stars")),hold_days:Number(d.get("hold_days")),enabled:d.get("enabled")==="on"})});toast("Настройки TON сохранены");loadAdmin();}catch(error){toast(error.message||"Не удалось сохранить настройки TON");}finally{button.disabled=false;}});}
    }
    const tonPayoutHost=$("#adminTonPayoutsList");
    if(tonPayoutHost&&failures.tonPayouts)tonPayoutHost.innerHTML=notice("tonPayouts");
    if(tonPayoutHost&&!failures.tonPayouts){(tonPayoutsData.payouts||[]).forEach(x=>addAdminRow("#"+x.id+" · "+(x.first_name||x.creator_id),Number(x.amount_stars)+" ⭐ → "+(Number(x.amount_nano||0)/1e9).toFixed(4)+" TON · "+x.network+" · "+x.status+(x.tx_hash?" · "+x.tx_hash.slice(0,16)+"…":"")+(x.last_error?" · "+x.last_error:"")));if(!tonPayoutHost.children.length)tonPayoutHost.textContent="Очередь TON-выплат пока пуста.";}

    const securityHost=$("#adminSecurityReviewsList");
    if(securityHost&&failures.securityReviews)securityHost.innerHTML=notice("securityReviews");
    if(securityHost&&!failures.securityReviews){(securityReviewsData.reviews||[]).forEach(x=>addAdminRow(securityHost,x.app_title+" · "+x.status,x.scanner_name+" · SHA-256 "+String(x.apk_sha256||"").slice(0,16)+"… · "+x.created_at));if(!securityHost.children.length)securityHost.textContent="APK-файлы пока не отправлялись на проверку.";}
    const courseList=$("#adminCoursesList");
    if(courseList&&failures.courses) courseList.innerHTML=notice("courses");
    if(courseList&&!failures.courses){(coursesData.courses||[]).forEach(x=>addAdminRow(courseList,x.title,(Number(x.price_stars)>0?Number(x.price_stars)+" ⭐":Number(x.price_usd)>0?"$"+Number(x.price_usd).toFixed(2):"Бесплатно")+" · "+x.language+" · "+x.status+" · "+Number(x.enrolled_count||0)+" записей",[
      {label:x.status==="published"?"Снять с публикации":"Опубликовать",data:{courseStatus:String(x.id),status:x.status==="published"?"archived":"published"}},
      {label:"Изменить",data:{courseEdit:String(x.id),title:x.title,summary:x.summary||"",description:x.description||"",category:x.category||"general",level:x.level||"beginner",language:x.language||"ru",priceStars:String(x.price_stars||0),coverUrl:x.cover_url||"",contentUrl:x.content_url||""}},
      {label:"Уроки",data:{adminCourseLessons:String(x.id)}},
      {label:"Удалить",data:{courseDelete:String(x.id)}}
    ]));if(!courseList.children.length)courseList.textContent="Курсов пока нет.";}
    const enrollments=$("#adminCourseEnrollments");
    if(enrollments&&failures.courses) enrollments.innerHTML=notice("courses");
    if(enrollments&&!failures.courses){(coursesData.enrollments||[]).forEach(x=>addAdminRow(enrollments,x.title+" — "+(x.first_name||x.user_id),(Number(x.price_stars)>0?Number(x.price_stars)+" ⭐":"$"+Number(x.price_usd||0).toFixed(2))+" · "+x.status+" · "+x.payment_status,x.status==="pending"?(Number(x.price_stars)>0?[{label:"Отклонить",data:{courseEnrollment:String(x.id),action:"rejected"}}]:[{label:"Подтвердить старую оплату",data:{courseEnrollment:String(x.id),action:"paid"}},{label:"Отклонить",data:{courseEnrollment:String(x.id),action:"rejected"}}]):[]));if(!enrollments.children.length)enrollments.textContent="Заявок на оплату нет.";}
    const rewardsList=$("#adminCreatorRewardsList");
    if(rewardsList&&failures.creatorRewards) rewardsList.innerHTML=notice("creatorRewards");
    if(rewardsList&&!failures.creatorRewards){(creatorRewards.submissions||[]).forEach(x=>addAdminRow(rewardsList,x.app_title+" — "+(x.first_name||x.owner_id),x.platform+" · заявлено "+Number(x.claimed_views||0)+" просмотров · "+x.status+" · "+x.reward_placement,x.status==="pending"?[{label:"Подтвердить",data:{creatorReview:String(x.id),status:"approved"}},{label:"Отклонить",data:{creatorReview:String(x.id),status:"rejected"}}]:[],x.video_url));if(!rewardsList.children.length)rewardsList.textContent="Заявок Creator Rewards пока нет.";}
    applyTranslations(extra);
    const modeSelect = $("#subscriptionMode");
    if (modeSelect) modeSelect.value = data.subscription_mode || "all";
    const subscriptionsToggle = $("#subscriptionsEnabled");
    if (subscriptionsToggle) subscriptionsToggle.checked = subscriptionSetting.enabled === true;
    $("#adminAppsList")?.querySelectorAll(".admin-actions button").forEach(button => button.classList.add("secondary-button"));
    if (Object.keys(failures).length) {
      console.warn("APPNEST admin sections unavailable:", Object.keys(failures));
      const status = $("#adminLoadStatus");
      if(status) status.textContent = "Не удалось загрузить отдельных разделов: " + Object.keys(failures).join(", ");
    } else {
      const status = $("#adminLoadStatus");
      if(status) status.textContent = "Все доступные разделы загружены. Пустые значения показываются как реальные нули.";
    }
  }

  function adminAddAppForm() {
    if (!state.user) return toast("Войдите в APPNEST, чтобы публиковать приложения.");

    openModal(`
      <h2>Добавить приложение</h2>
      <form id="addAppForm">
        <label>Название<input name="title" required maxlength="100"></label>
        <label>Описание<textarea name="description" required maxlength="5000"></textarea></label>
        <label>Разработчик<input name="developer" maxlength="120"></label>
        <label>Категория<select name="category">${(state.categories?.length?state.categories:[{slug:"productivity",title:"Продуктивность"},{slug:"games",title:"Игры"},{slug:"tools",title:"Инструменты"},{slug:"other",title:"Другое"}]).map(c=>`<option value="${escapeHTML(c.slug)}">${escapeHTML(c.title)}</option>`).join("")}</select></label>
        <label>Версия<input name="version" placeholder="1.0.0" required></label>
        <label>Version code (только для Android)<input name="version_code" type="number" min="1"></label>
        <label>Минимальный Android<input name="min_android" placeholder="8.0"></label>
        <label>Описание обновления<textarea name="release_notes" maxlength="2000"></textarea></label>
        <fieldset class="platform-picker"><legend>Платформы</legend>
          <label><input type="checkbox" name="platforms" value="android" checked> Android</label>
          <label><input type="checkbox" name="platforms" value="ios"> iPhone / iOS</label>
          <label><input type="checkbox" name="platforms" value="web"> Web</label>
        </fieldset>
        <label>Ссылка App Store / TestFlight<input name="ios_url" type="url" placeholder="https://apps.apple.com/… или https://testflight.apple.com/…"></label>
        <label>Версия iOS<input name="ios_version" maxlength="40" placeholder="1.0.0"></label>
        <label>Ссылка Web<input name="web_url" type="url" placeholder="https://example.com"></label>
        <label>Версия Web<input name="web_version" maxlength="40"></label>
        <fieldset class="platform-picker"><legend>Стоимость приложения</legend>
          <label><input type="radio" name="distribution_mode" value="free" checked> Бесплатно</label>
          <label><input type="radio" name="distribution_mode" value="paid"> Платно за Telegram Stars</label>
          <label>Цена в Stars<input name="price_stars" type="number" min="50" max="100000" step="1" value="50"></label>
          <label><input type="checkbox" name="terms_accepted"> Я подтверждаю право продавать приложение и согласен с <a href="#" data-page="terms">условиями APPNEST</a> и правилами Telegram Stars.</label>
          <small>Комиссия и правила выплат должны быть отдельно опубликованы APPNEST. Автоматическая выплата разработчику пока не заявляется.</small>
        </fieldset>
        <label>APK-файл (нужен, если выбрана Android)<input name="apk" type="file" accept=".apk,application/vnd.android.package-archive"></label>
        <label>Иконка<input name="icon" type="file" accept="image/png,image/jpeg,image/webp"></label>
        <label>Баннер<input name="banner" type="file" accept="image/png,image/jpeg,image/webp"></label>
        <label>Скриншоты<input name="screenshots" type="file" accept="image/png,image/jpeg,image/webp" multiple></label>
        <progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden>Подготовка загрузки</p>
        <button type="button" class="secondary-button full-button" id="previewNewApp">Предпросмотр</button>
        <button type="button" class="secondary-button full-button" id="cancelAppUpload" hidden>Отменить загрузку</button>
        <button type="button" class="secondary-button full-button" id="saveAppDraft">Сохранить черновик</button>
        <button class="primary-button full-button" type="submit">Отправить на проверку</button>
      </form>
    `);
  }

  async function submitApp(form, options = {}) {
    const data=new FormData(form),apk=data.get("apk"),icon=data.get("icon"),banner=data.get("banner"),screens=[...(data.getAll("screenshots")||[])].filter(x=>x instanceof File&&x.size);
    const button=form.querySelector('button[type="submit"]');if(button)button.disabled=true;
    const status=$("#uploadStatus");if(status)status.hidden=false;
    try{
      const platforms=data.getAll("platforms");
      const iosUrl=String(data.get("ios_url")||"").trim(),webUrl=String(data.get("web_url")||"").trim();
      if(!platforms.length)throw new Error("Выберите хотя бы одну платформу");
      if(platforms.includes("ios")&&iosUrl&&!iosUrl.toLowerCase().startsWith("https://"))throw new Error("Ссылка iOS должна начинаться с HTTPS");
      if(platforms.includes("web")&&!webUrl.toLowerCase().startsWith("https://"))throw new Error("Для Web укажите HTTPS-ссылку");
      if(platforms.includes("android")&&(!(apk instanceof File)||!apk.size)&&options.submitForReview!==false)throw new Error("Для отправки Android-приложения на проверку нужен APK. Можно сохранить черновик и добавить файл позже.");
      if(!form.dataset.appId){
        if(platforms.includes("android")&&apk instanceof File&&apk.size){
          const result=await uploadFileMultipart(apk,"apk",{version:data.get("version"),version_code:Number(data.get("version_code")),min_android:data.get("min_android"),release_notes:data.get("release_notes"),metadata:{title:data.get("title"),description:data.get("description"),developer:data.get("developer"),category:data.get("category"),platforms,ios_url:iosUrl,ios_version:data.get("ios_version"),web_url:webUrl,web_version:data.get("web_version"),distribution_mode:data.get("distribution_mode")||"free",price_stars:Number(data.get("price_stars"))||0,terms_accepted:data.get("terms_accepted")==="on"}},setUploadProgress);
          form.dataset.appId=String(result.app_id);
        }else{
          const result=await request("/developer/apps/catalog",{method:"POST",body:JSON.stringify({title:data.get("title"),description:data.get("description"),developer:data.get("developer"),category:data.get("category"),version:data.get("version"),platforms,ios_url:iosUrl,ios_version:data.get("ios_version"),web_url:webUrl,web_version:data.get("web_version"),distribution_mode:data.get("distribution_mode")||"free",price_stars:Number(data.get("price_stars"))||0,terms_accepted:data.get("terms_accepted")==="on"})});
          form.dataset.appId=String(result.id);
        }
      }
      const appId=Number(form.dataset.appId);
      const media=[[icon,"icon"],[banner,"banner"],...screens.map(file=>[file,"screenshot"])];
      let next=Number(form.dataset.mediaIndex)||0;
      for(;next<media.length;next++){
        const [file,kind]=media[next];
        if(file instanceof File&&file.size)await uploadFileMultipart(file,kind,{app_id:appId},setUploadProgress);
        form.dataset.mediaIndex=String(next+1);
      }
      if(options.submitForReview!==false&&!form.dataset.submitted){
        await request("/developer/apps/"+appId+"/submit",{method:"POST",body:JSON.stringify({})});
        form.dataset.submitted="1";
      }
      closeModal();
      toast(options.submitForReview===false?"Черновик сохранён. Его можно отредактировать и отправить позже.":"Черновик отправлен на модерацию. Публикация появится после проверки.");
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

      "Обучение":"Омӯзиш","Курсы.":"Курсҳо.","Бесплатные и платные курсы":"Курсҳои ройгон ва пулакӣ","Моя статистика":"Омори ман","Creator Rewards":"Мукофоти эҷодкорон","Отправить видео на проверку":"Фиристодани видео барои санҷиш","Бесплатно":"Ройгон","Записаться бесплатно":"Номнависии ройгон","Открыть материалы":"Кушодани мавод","Заявка отправлена":"Дархост фиристода шуд","Ожидает подтверждения оплаты":"Интизори тасдиқи пардохт","Подать заявку":"Дархост фиристодан","Подробнее":"Муфассал",
      "Обучение":"Омӯзиш","Курсы.":"Курсҳо.","Бесплатные и платные курсы":"Курсҳои ройгон ва пулакӣ",
"Обучение для разработчиков и пользователей. Есть бесплатные и платные программы.":"Омӯзиш барои таҳиягарон ва истифодабарандагон. Курсҳои ройгон ва пулакӣ мавҷуданд.",
"Курсы: бесплатные и платные":"Курсҳо: ройгон ва пулакӣ","Моя статистика":"Омори ман","Загрузка статистики…":"Омор бор шуда истодааст…",
"Всего скачиваний:":"Ҳамаи боргириҳо:","За 7 дней:":"Дар 7 рӯз:","За 30 дней:":"Дар 30 рӯз:","Статистика появится после первых скачиваний.":"Омор пас аз боргириҳои аввал пайдо мешавад.",
"Creator Rewards":"Мукофоти эҷодкорон","Моё опубликованное приложение":"Барномаи нашршудаи ман","Платформа":"Платформа","Ссылка на видео":"Пайванди видео",
"Просмотры по статистике платформы":"Тамошоҳо аз рӯи омори платформа","Бесплатное размещение":"Ҷойгиркунии ройгон","Главная подборка":"Интихоби асосӣ","Топ категории":"Пешсафони категория",
"Создать курс":"Эҷоди курс","Каталог курсов":"Феҳристи курсҳо","Заявки на платные курсы":"Дархостҳо барои курсҳои пулакӣ",
"Подтвердить оплату":"Тасдиқи пардохт","Отклонить":"Рад кардан","Начальный":"Оғозӣ","Средний":"Миёна","Продвинутый":"Пешрафта","Любой":"Ҳама",
"Черновик":"Лоиҳа","Опубликован":"Нашршуда","Краткое описание":"Тавсифи кӯтоҳ","Полное описание":"Тавсифи пурра","Уровень":"Сатҳ","Язык":"Забон",
"Цена USD (0 = бесплатно)":"Нарх бо USD (0 = ройгон)","URL обложки (HTTPS)":"Пайванди муқова (HTTPS)","URL материалов (HTTPS)":"Пайванди мавод (HTTPS)",
"Статус":"Ҳолат","Ожидает подтверждения оплаты":"Интизори тасдиқи пардохт","Подать заявку":"Дархост фиристодан","Подробнее":"Муфассал",
"Название":"Ном","Описание":"Тавсиф","Разработчик":"Таҳиягар","Категория":"Категория","Версия":"Версия","Размер":"Андоза","Минимальный Android":"Android-и ҳадди ақал","Что нового":"Чӣ нав аст","APK-файл":"Файли APK","Иконка":"Нишона","Баннер":"Баннер","Скриншоты":"Суратҳои экран","Обновить APK":"Нав кардани APK","Загрузить обновление":"Бор кардани навсозӣ","Проверить снова":"Боз санҷидан","Начало":"Оғоз","Окончание":"Анҷом",
      "APPNEST MEMBERSHIP":"УЗВИЯТИ APPNEST","Больше возможностей. Больше свободы.":"Имкониятҳои бештар. Озодии бештар.",
      "Расширенная аналитика и инструменты разработчика.":"Омори муфассал ва абзорҳои таҳиягар.",
      "Попробовать":"Санҷидан","На день":"Барои як рӯз","Лучший выбор":"Интихоби беҳтарин",
      "Начать бесплатно":"Оғози ройгон","Выбрать на день":"Интихоби якрӯза","Получить Pro":"Гирифтани Pro",
      "Аналитика":"Омор","Автопилот":"Автопилот","Stars / платежи":"Stars / пардохтҳо",
      "Включить безопасный автопилот":"Фаъол кардани автопилоти бехатар","Обновить аналитику":"Нав кардани омор"
    },
    en: {
      "Главная":"Home","Каталог":"Catalog","Избранное":"Favorites","Профиль":"Profile",
      "Обучение":"Courses","Курсы.":"Courses.","Бесплатные и платные курсы":"Free and paid courses","Моя статистика":"My analytics","Creator Rewards":"Creator Rewards","Отправить видео на проверку":"Submit video for review","Бесплатно":"Free","Записаться бесплатно":"Enroll for free","Открыть материалы":"Open materials","Заявка отправлена":"Request submitted","Ожидает подтверждения оплаты":"Awaiting payment confirmation","Подать заявку":"Apply","Подробнее":"Details",
      "Обучение":"Courses","Курсы.":"Courses.","Бесплатные и платные курсы":"Free and paid courses",
"Обучение для разработчиков и пользователей. Есть бесплатные и платные программы.":"Learning for developers and users. Free and paid programs are available.",
"Курсы: бесплатные и платные":"Free and paid courses","Моя статистика":"My analytics","Загрузка статистики…":"Loading analytics…",
"Всего скачиваний:":"Total downloads:","За 7 дней:":"Last 7 days:","За 30 дней:":"Last 30 days:","Статистика появится после первых скачиваний.":"Analytics will appear after the first downloads.",
"Creator Rewards":"Creator Rewards","Моё опубликованное приложение":"My published app","Платформа":"Platform","Ссылка на видео":"Video link",
"Просмотры по статистике платформы":"Views according to platform analytics","Бесплатное размещение":"Free placement","Главная подборка":"Featured placement","Топ категории":"Category top",
"Создать курс":"Create course","Каталог курсов":"Course catalog","Заявки на платные курсы":"Paid course requests","Подтвердить оплату":"Confirm payment",
"Отклонить":"Reject","Начальный":"Beginner","Средний":"Intermediate","Продвинутый":"Advanced","Любой":"Any","Черновик":"Draft","Опубликован":"Published",
"Краткое описание":"Short description","Полное описание":"Full description","Уровень":"Level","Язык":"Language","Цена USD (0 = бесплатно)":"Price USD (0 = free)",
"URL обложки (HTTPS)":"Cover URL (HTTPS)","URL материалов (HTTPS)":"Materials URL (HTTPS)","Статус":"Status","Ожидает подтверждения оплаты":"Awaiting payment confirmation",
"Подать заявку":"Apply","Подробнее":"Details",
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
      "Приложение загружено и опубликовано":"App uploaded and published","Сообщение отправлено":"Message sent",
      "APPNEST MEMBERSHIP":"APPNEST MEMBERSHIP","Больше возможностей. Больше свободы.":"More possibilities. More freedom.",
      "Расширенная аналитика и инструменты разработчика.":"Advanced analytics and developer tools.",
      "Попробовать":"Try it","На день":"One day","Лучший выбор":"Best value",
      "Начать бесплатно":"Start free","Выбрать на день":"Choose 24 hours","Получить Pro":"Get Pro",
      "Аналитика":"Analytics","Автопилот":"Autopilot","Stars / платежи":"Stars / payments",
      "Включить безопасный автопилот":"Enable safe autopilot","Обновить аналитику":"Refresh analytics"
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
    if(event.target.closest("#adminExitButton")){navigate("profile");return;}
    if(event.target.closest("#logoutButton")){logoutAccount();return;}
    const proProduct=event.target.closest("[data-pro-product]");
    if(proProduct){startStarsCheckout(proProduct.dataset.proProduct,proProduct);return;}
    const trialButton=event.target.closest("#proTrialButton");
    if(trialButton){
      trialButton.disabled=true;
      request("/payments/trial",{method:"POST",body:JSON.stringify({})})
        .then(async()=>{try{tg?.HapticFeedback?.notificationOccurred?.("success");}catch{}toast("7 дней APPNEST Pro активированы");await loadProOffers();await loadDeveloperWorkspace();})
        .catch(error=>toast(error.message||"Не удалось активировать пробный период"))
        .finally(()=>{trialButton.disabled=false;});
      return;
    }
    if(event.target.closest("#developerAnalyticsButton")){
      const button=$("#developerAnalyticsButton"),host=$("#developerAnalyticsResults"),days=Number($("#developerAnalyticsPeriod")?.value||30);button.disabled=true;host.textContent="Загружаем проверенную статистику…";
      request("/developer/analytics?days="+days).then(d=>{
        const summary=d.summary||{};
        const apps=(d.apps||[]).map(a=>'<article class="admin-data-row"><strong>'+escapeHTML(a.title)+'</strong><small>Скачиваний за '+days+' дн.: '+Number(a.downloads_period||0)+' · уникальных пользователей: '+Number(a.unique_users_period||0)+' · за 7 дней: '+Number(a.downloads_7d||0)+' · за 30 дней: '+Number(a.downloads_30d||0)+' · избранное: '+Number(a.favorites||0)+'</small></article>').join("");
        const daily=(d.daily||[]).map(x=>'<article class="admin-data-row"><strong>'+escapeHTML(x.day)+'</strong><small>'+Number(x.downloads)+' скачиваний · '+Number(x.unique_users)+' уникальных пользователей</small></article>').join("");
        const categories=(d.categories||[]).map(x=>'<article class="admin-data-row"><strong>'+escapeHTML(x.category)+'</strong><small>'+Number(x.downloads)+' скачиваний · '+Number(x.unique_users)+' уникальных пользователей</small></article>').join("");
        const versions=(d.versions||[]).map(x=>'<article class="admin-data-row"><strong>'+escapeHTML(x.app_title)+' · '+escapeHTML(x.version)+' (code '+Number(x.version_code)+')</strong><small>'+escapeHTML(x.status)+' · '+Number(x.downloads||0)+' tagged downloads · '+Number(x.unique_users||0)+' unique users · '+escapeHTML(x.created_at||"")+'</small></article>').join("");
        host.innerHTML='<div class="admin-metric-grid"><p>Скачивания за '+days+' дней: <strong>'+Number(summary.downloads||0)+'</strong></p><p>Уникальные пользователи: <strong>'+Number(summary.unique_users||0)+'</strong></p><p>За 7 дней: <strong>'+Number(summary.downloads_7d||0)+'</strong></p><p>За 30 дней: <strong>'+Number(summary.downloads_30d||0)+'</strong></p></div><h4>По приложениям</h4>'+(apps||'<p>Пока нет скачиваний.</p>')+'<h4>По категориям</h4>'+(categories||'<p>Нет данных по категориям.</p>')+'<h4>Опубликованные версии</h4>'+(versions||'<p>История версий пока пуста.</p>')+'<h4>Динамика по дням</h4>'+(daily||'<p>Пока нет данных за выбранный период.</p>')+'<p class="security-warning">'+escapeHTML(d.version_note||"")+'</p>';
      })
        .catch(e=>{host.textContent=e.message||"Нужен активный APPNEST Pro";})
        .finally(()=>{button.disabled=false;});
      return;
    }

    const pageButton = event.target.closest("[data-page]");
    if (pageButton) {
      event.preventDefault();
      navigate(pageButton.dataset.page);
      return;
    }

    const userRole=event.target.closest("[data-user-role]");
    if(userRole){
      const role=userRole.dataset.role;
      const message=role==="admin"?"Выдать этому пользователю права администратора? Он сможет управлять платформой и пользователями.":"Снять роль администратора? Действие будет записано в журнал.";
      if(!confirm(message))return;
      userRole.disabled=true;
      request("/admin/users/"+encodeURIComponent(userRole.dataset.userRole)+"/role",{method:"PATCH",body:JSON.stringify({role})})
        .then(()=>{toast("Роль пользователя обновлена");loadAdmin();})
        .catch(error=>toast(error.message||"Не удалось изменить роль"))
        .finally(()=>{userRole.disabled=false;});
      return;
    }
    const contentReport=event.target.closest("[data-content-report]");
    if(contentReport){const note=prompt("Комментарий модератора (необязательно)","")||"";request("/admin/content-reports/"+contentReport.dataset.contentReport,{method:"PATCH",body:JSON.stringify({status:contentReport.dataset.status,note})}).then(()=>{toast("Статус жалобы обновлён");loadAdmin();}).catch(e=>toast(e.message));return;}
    if(event.target.closest("#developerPayoutRequestButton")){
      const button=$("#developerPayoutRequestButton");if(button)button.disabled=true;
      request("/developer/earnings/payout-request",{method:"POST",body:JSON.stringify({note:prompt("Комментарий к заявке (необязательно). Не указывай пароли или коды.","")||""})}).then(result=>{toast(result.automatic?"Заявка #"+result.id+" поставлена в очередь автоматической выплаты TON.":"Заявка #"+result.id+" на "+result.amount_stars+" ⭐ создана. Автовыплаты пока не включены.");loadDeveloperWorkspace();}).catch(e=>toast(e.message)).finally(()=>{if(button)button.disabled=false;});return;
    }
    const creatorPayout=event.target.closest("[data-creator-payout]");
    if(creatorPayout){const warning=creatorPayout.dataset.status==="paid"?"Подтверждаешь, что перевод Stars/денег уже выполнен вне APPNEST? Для фиксации понадобится ID транзакции или номер квитанции.":"Изменить статус заявки на выплату?";if(confirm(warning)){const payment_reference=creatorPayout.dataset.status==="paid"?(prompt("Введи ID транзакции или номер квитанции внешней выплаты (не пароль и не код входа):","")||""):"";if(creatorPayout.dataset.status==="paid"&&!/^[A-Za-z0-9._:/-]{6,120}$/.test(payment_reference)){toast("Нужен корректный ID транзакции/квитанции (не менее 6 символов)");return;}const note=prompt("Комментарий модератора (необязательно)","")||"";request("/admin/creator-payouts/"+creatorPayout.dataset.creatorPayout,{method:"PATCH",body:JSON.stringify({status:creatorPayout.dataset.status,note,payment_reference})}).then(()=>{toast("Заявка обновлена");loadAdmin();}).catch(e=>toast(e.message));}return;}
    const reviewAction=event.target.closest("[data-review-action]");
    if(reviewAction){request("/admin/reviews/"+reviewAction.dataset.reviewAction,{method:"PATCH",body:JSON.stringify({status:reviewAction.dataset.status})}).then(()=>{toast("Решение по отзыву сохранено");loadAdmin();}).catch(e=>toast(e.message));return;}
    const manualPromotionToggle=event.target.closest("[data-manual-promotion-toggle]");
    if(manualPromotionToggle){request("/admin/manual-promotions/"+manualPromotionToggle.dataset.manualPromotionToggle,{method:"PATCH",body:JSON.stringify({active:manualPromotionToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    if(event.target.closest("#retryAppReviews")){if(state.selectedApp)loadAppReviews(state.selectedApp.id);return;}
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
    const adReport=event.target.closest("[data-ad-report]");
    if(adReport){openModal('<h2>Жалоба на рекламу</h2><p>Укажи причину. Жалоба попадёт модераторам APPNEST.</p><form id="adReportForm" data-ad-id="'+Number(adReport.dataset.adReport)+'"><label>Причина<input name="reason" maxlength="80" minlength="3" required placeholder="Например: мошенническая ссылка"></label><label>Подробности<textarea name="details" maxlength="2000" placeholder="Опиши, что не так"></textarea></label><button class="primary-button full-button">Отправить жалобу</button></form>');return;}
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

    const openPurchaseTerms=event.target.closest("[data-open-purchase-terms]");
    if(openPurchaseTerms){closeModal();navigate("terms");return;}
    const confirmPurchase=event.target.closest("[data-confirm-app-purchase]");
    if(confirmPurchase){const accepted=$("#acceptAppPurchaseTerms")?.checked;if(!accepted){toast("Сначала подтвердите условия покупки.");return;}const id=confirmPurchase.dataset.confirmAppPurchase;closeModal();startAppPurchase(id);return;}
    const purchaseButton=event.target.closest("[data-purchase]");
    if(purchaseButton){purchaseApp(purchaseButton.dataset.purchase);return;}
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

    const redownload=event.target.closest("[data-purchase-redownload]");
    if(redownload){downloadApp(redownload.dataset.purchaseRedownload);return;}
    if(event.target.closest("#retryPurchaseHistory")){loadPurchaseHistory();return;}
    const saveDraftButton=event.target.closest("#saveAppDraft");
    if(saveDraftButton){const form=saveDraftButton.closest("form");if(form)submitApp(form,{submitForReview:false});return;}
    const cancelUploadButton=event.target.closest("#cancelAppUpload");
    if(cancelUploadButton){
      const id=activeUploadSessionId;activeUploadXhr?.abort();
      if(id)request("/developer/uploads/"+encodeURIComponent(id),{method:"DELETE",body:JSON.stringify({})}).catch(()=>{});
      if(activeUploadStorageKey){try{localStorage.removeItem(activeUploadStorageKey);}catch{}}
      activeUploadSessionId=null;activeUploadStorageKey=null;activeUploadXhr=null;cancelUploadButton.hidden=true;
      const status=$("#uploadStatus");if(status)status.textContent="Загрузка отменена. Незавершённая multipart-сессия закрыта.";
      toast("Загрузка отменена");return;
    }
    const devUpdate=event.target.closest("[data-dev-app-update]");
    if(devUpdate){openModal('<h2>Новое обновление APK</h2><form id="updateApkForm" data-app-id="'+devUpdate.dataset.devAppUpdate+'"><label>Версия<input name="version" required></label><label>Version code<input name="version_code" type="number" min="1" required></label><label>Минимальный Android<input name="min_android"></label><label>Что нового<textarea name="release_notes"></textarea></label><label>APK<input name="apk" type="file" accept=".apk,application/vnd.android.package-archive" required></label><progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden></p><button class="primary-button full-button" type="submit">Загрузить обновление</button></form>');return;}
    const devEdit=event.target.closest("[data-dev-app-edit]");
    if(devEdit){openModal('<h2>Редактировать черновик</h2><form id="developerAppEditForm" data-app-id="'+devEdit.dataset.devAppEdit+'"><label>Название<input name="title" maxlength="100" required value="'+escapeHTML(devEdit.dataset.title||"")+'"></label><label>Описание<textarea name="description" maxlength="5000" required>'+escapeHTML(devEdit.dataset.description||"")+'</textarea></label><label>Разработчик<input name="developer" maxlength="120" value="'+escapeHTML(devEdit.dataset.developer||"")+'"></label><label>Категория<input name="category" maxlength="80" required value="'+escapeHTML(devEdit.dataset.category||"")+'"></label><button class="primary-button full-button">Сохранить черновик</button></form>');return;}
    const devSubmit=event.target.closest("[data-dev-app-submit]");
    if(devSubmit){devSubmit.disabled=true;request("/developer/apps/"+devSubmit.dataset.devAppSubmit+"/submit",{method:"POST",body:JSON.stringify({})}).then(()=>{toast("Отправлено на модерацию");loadDeveloperWorkspace();}).catch(e=>toast(e.message)).finally(()=>{devSubmit.disabled=false;});return;}
    const devPrice=event.target.closest("[data-dev-app-price]");
    if(devPrice){openModal('<h2>Стоимость приложения</h2><form id="developerAppPriceForm" data-app-id="'+devPrice.dataset.devAppPrice+'"><label>Модель<select name="distribution_mode"><option value="free">Бесплатно</option><option value="paid">Платно · Stars</option></select></label><label>Цена Stars<input name="price_stars" type="number" min="50" max="100000" step="1" value="'+Number(devPrice.dataset.price||50)+'"></label><label><input type="checkbox" name="terms_accepted"> Подтверждаю условия продажи цифрового товара через Telegram Stars.</label><button class="primary-button full-button">Сохранить цену</button></form>');const form=$("#developerAppPriceForm");if(form)form.elements.distribution_mode.value=devPrice.dataset.mode||"free";return;}
    const preview=event.target.closest("#previewNewApp");
    if(preview){const form=preview.closest("form"),d=new FormData(form),title=String(d.get("title")||"Без названия"),price=d.get("distribution_mode")==="paid"?"⭐ "+Number(d.get("price_stars")||0):"Бесплатно";openModal('<h2>Предпросмотр приложения</h2><article class="app-card"><div class="app-card-info"><h3>'+escapeHTML(title)+'</h3><p>'+escapeHTML(d.get("description")||"")+'</p><small>'+escapeHTML(d.get("category")||"")+' · v'+escapeHTML(d.get("version")||"—")+' · '+price+'</small></div></article><p>Это предварительный вид карточки. После отправки приложение попадёт на модерацию.</p>');return;}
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
    const growthEdit=event.target.closest("[data-growth-campaign-edit]");
    if(growthEdit){
      const localValue=value=>(value||"").replace(" ","T").slice(0,16);
      openModal('<h2>Редактировать рекламную кампанию</h2><form id="growthCampaignEditForm" data-id="'+Number(growthEdit.dataset.growthCampaignEdit)+'"><label>Название<input name="title" maxlength="120" required value="'+escapeHTML(growthEdit.dataset.title||"")+'"></label><label>Текст<textarea name="message" maxlength="1000" required>'+escapeHTML(growthEdit.dataset.message||"")+'</textarea></label><label>Текст кнопки<input name="cta_label" maxlength="40" value="'+escapeHTML(growthEdit.dataset.cta||"")+'"></label><label>HTTPS-ссылка<input name="target_url" type="url" required value="'+escapeHTML(growthEdit.dataset.target||"")+'"></label><label>Категория<input name="target_category" maxlength="80" value="'+escapeHTML(growthEdit.dataset.category||"")+'"></label><label>Начало<input name="starts_at" type="datetime-local" required value="'+escapeHTML(localValue(growthEdit.dataset.starts))+'"></label><label>Окончание<input name="ends_at" type="datetime-local" required value="'+escapeHTML(localValue(growthEdit.dataset.ends))+'"></label><button class="primary-button full-button">Сохранить изменения</button></form>');
      return;
    }
    const growthCampaign=event.target.closest("[data-growth-campaign]");
    if(growthCampaign){request("/admin/growth/campaigns/"+growthCampaign.dataset.growthCampaign,{method:"PATCH",body:JSON.stringify({status:growthCampaign.dataset.status})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const growthDelete=event.target.closest("[data-growth-campaign-delete]");
    if(growthDelete){if(confirm("Удалить кампанию и её статистику?"))request("/admin/growth/campaigns/"+growthDelete.dataset.growthCampaignDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const growthPartner=event.target.closest("[data-growth-partner]");
    if(growthPartner){const status=growthPartner.dataset.status;if(status==="contacted"&&!confirm("Подтверждаешь, что у APPNEST есть разрешение на этот контакт?"))return;request("/admin/growth/partners/"+growthPartner.dataset.growthPartner,{method:"PATCH",body:JSON.stringify({status,permission_confirmed:growthPartner.dataset.permission==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const autopilotAction=event.target.closest("[data-autopilot-recommendation]");
    if(autopilotAction){request("/admin/autopilot/recommendations/"+autopilotAction.dataset.autopilotRecommendation,{method:"PATCH",body:JSON.stringify({status:autopilotAction.dataset.status})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const refundButton=event.target.closest("[data-stars-refund]");
    if(refundButton){if(!confirm("Вернуть этот платёж в Telegram Stars и пересчитать Pro-доступ?"))return;refundButton.disabled=true;request("/admin/payments/"+refundButton.dataset.starsRefund+"/refund",{method:"POST",body:JSON.stringify({})}).then(()=>{toast("Возврат подтверждён Telegram");loadAdmin();}).catch(e=>{toast(e.message);refundButton.disabled=false;});return;}
    if(event.target.closest("#refreshAnalytics")){loadAdmin().then(()=>document.querySelector('[data-extra-tab="analytics"]')?.click());return;}
    const extraTab=event.target.closest("[data-extra-tab]");
    if(extraTab){
      event.preventDefault();
      const root=$("#adminExtras");
      if(!root)return;
      const selected=root.querySelector('[data-extra-panel="'+CSS.escape(extraTab.dataset.extraTab)+'"]');
      if(!selected)return;
      root.querySelectorAll("[data-extra-panel]").forEach(panel=>{panel.hidden=panel!==selected;});
      root.querySelectorAll("[data-extra-tab]").forEach(button=>{const active=button===extraTab;button.classList.toggle("active",active);button.setAttribute("aria-selected",active?"true":"false");});
      selected.scrollIntoView?.({behavior:"smooth",block:"nearest"});
      return;
    }
    const adminCourseLessons=event.target.closest("[data-admin-course-lessons]");
    if(adminCourseLessons){openAdminCourseLessons(Number(adminCourseLessons.dataset.adminCourseLessons)).catch(error=>toast(error.message||"Не удалось загрузить уроки"));return;}
    const adminLessonEdit=event.target.closest("[data-admin-course-lesson-edit]");
    if(adminLessonEdit){
      const form=$("#adminCourseLessonForm");if(!form)return;
      form.dataset.lessonId=adminLessonEdit.dataset.adminCourseLessonEdit;
      form.elements.title.value=adminLessonEdit.dataset.title||"";
      form.elements.description.value=adminLessonEdit.dataset.description||"";
      form.elements.content_url.value=adminLessonEdit.dataset.contentUrl||"";
      form.elements.sort_order.value=adminLessonEdit.dataset.sortOrder||0;
      form.elements.duration_minutes.value=adminLessonEdit.dataset.duration||0;
      form.elements.is_preview.checked=adminLessonEdit.dataset.preview==="1";
      form.querySelector('button[type="submit"]').textContent="Сохранить изменения";
      form.scrollIntoView?.({behavior:"smooth",block:"center"});
      return;
    }
    const adminLessonDelete=event.target.closest("[data-admin-course-lesson-delete]");
    if(adminLessonDelete){
      if(!confirm("Удалить этот урок? Его прогресс обучения также будет удалён."))return;
      const courseId=Number(adminLessonDelete.dataset.courseId),lessonId=Number(adminLessonDelete.dataset.adminCourseLessonDelete);
      request("/admin/courses/"+courseId+"/lessons/"+lessonId,{method:"DELETE"})
        .then(()=>{toast("Урок удалён");return openAdminCourseLessons(courseId);})
        .catch(error=>toast(error.message||"Не удалось удалить урок"));
      return;
    }
    const courseLessons=event.target.closest("[data-course-lessons]");
    if(courseLessons){openCourseLessons(Number(courseLessons.dataset.courseLessons));return;}
    const courseDone=event.target.closest("[data-course-lesson-done]");
    if(courseDone){courseDone.disabled=true;request("/courses/"+courseDone.dataset.courseId+"/lessons/"+courseDone.dataset.courseLessonDone+"/progress",{method:"POST",body:JSON.stringify({})}).then(result=>{toast("Прогресс сохранён · "+result.percent+"%");openCourseLessons(Number(courseDone.dataset.courseId));}).catch(e=>{toast(e.message);courseDone.disabled=false;});return;}
    const courseInvite=event.target.closest("[data-course-invite]");
    if(courseInvite){courseInvite.disabled=true;request("/courses/"+courseInvite.dataset.courseInvite+"/invite",{method:"POST",body:JSON.stringify({})}).then(result=>{if(result.invite_url){if(tg?.openTelegramLink)tg.openTelegramLink(result.invite_url);else window.open(result.invite_url,"_blank","noopener");toast("Персональная ссылка создана и действует ограниченное время.");}else toast("Для этого курса отдельный Telegram-канал не требуется.");}).catch(e=>toast(e.message)).finally(()=>{courseInvite.disabled=false;});return;}
    const courseEditOwner=event.target.closest("[data-course-edit-owner]");
    if(courseEditOwner){openModal('<h2>Изменить курс</h2><form id="developerCourseEditForm" data-course-id="'+Number(courseEditOwner.dataset.courseEditOwner)+'"><label>Название<input name="title" maxlength="140" value="'+escapeHTML(courseEditOwner.dataset.title)+'" required></label><label>Краткое описание<input name="summary" maxlength="300" value="'+escapeHTML(courseEditOwner.dataset.summary)+'" required></label><label>Описание<textarea name="description" maxlength="5000" required>'+escapeHTML(courseEditOwner.dataset.description)+'</textarea></label><label>Категория<input name="category" maxlength="60" value="'+escapeHTML(courseEditOwner.dataset.category)+'"></label><label>Уровень<select name="level"><option value="beginner" '+(courseEditOwner.dataset.level==="beginner"?"selected":"")+'>Начальный</option><option value="intermediate" '+(courseEditOwner.dataset.level==="intermediate"?"selected":"")+'>Средний</option><option value="advanced" '+(courseEditOwner.dataset.level==="advanced"?"selected":"")+'>Продвинутый</option><option value="all" '+(courseEditOwner.dataset.level==="all"?"selected":"")+'>Любой</option></select></label><label>Язык<select name="language"><option value="ru" '+(courseEditOwner.dataset.language==="ru"?"selected":"")+'>Русский</option><option value="tj" '+(courseEditOwner.dataset.language==="tj"?"selected":"")+'>Тоҷикӣ</option><option value="en" '+(courseEditOwner.dataset.language==="en"?"selected":"")+'>English</option></select></label><label>Цена в Stars<input name="price_stars" type="number" min="0" max="10000" value="'+Number(courseEditOwner.dataset.priceStars||0)+'" required></label><label>Обложка HTTPS<input name="cover_url" type="url" value="'+escapeHTML(courseEditOwner.dataset.coverUrl||"")+'"></label><label>Telegram-канал<input name="telegram_channel_id" maxlength="120" value="'+escapeHTML(courseEditOwner.dataset.channelId||"")+'"></label><label class="setting-row"><input name="channel_access_enabled" type="checkbox" '+(Number(courseEditOwner.dataset.channelEnabled)===1?"checked":"")+'> Персональные приглашения в канал</label><button class="primary-button full-button">Сохранить</button></form>');return;}
    const lessonEdit=event.target.closest("[data-course-edit-lesson]");
    if(lessonEdit){openModal('<h2>Изменить урок</h2><form id="courseLessonEditForm" data-course-id="'+Number(lessonEdit.dataset.courseId)+'" data-lesson-id="'+Number(lessonEdit.dataset.courseEditLesson)+'"><label>Название<input name="title" maxlength="140" value="'+escapeHTML(lessonEdit.dataset.title)+'" required></label><label>Описание<textarea name="description" maxlength="2000">'+escapeHTML(lessonEdit.dataset.description||"")+'</textarea></label><label>Материал HTTPS<input name="content_url" type="url" value="'+escapeHTML(lessonEdit.dataset.contentUrl||"")+'"></label><label>Порядок<input name="sort_order" type="number" min="0" value="'+Number(lessonEdit.dataset.sortOrder||0)+'"></label><label>Длительность (минуты)<input name="duration_minutes" type="number" min="0" value="'+Number(lessonEdit.dataset.duration||0)+'"></label><label class="setting-row"><input name="is_preview" type="checkbox" '+(Number(lessonEdit.dataset.preview)===1?"checked":"")+'> Предпросмотр</label><button class="primary-button full-button">Сохранить урок</button></form>');return;}
    const lessonDelete=event.target.closest("[data-course-delete-lesson]");
    if(lessonDelete){if(confirm("Удалить этот урок и его прогресс?"))request("/developer/courses/"+lessonDelete.dataset.courseId+"/lessons/"+lessonDelete.dataset.courseDeleteLesson,{method:"DELETE"}).then(()=>{toast("Урок удалён");openCourseLessons(Number(lessonDelete.dataset.courseId));loadDeveloperWorkspace();}).catch(e=>toast(e.message));return;}
    const courseAddLesson=event.target.closest("[data-course-add-lesson]");
    if(courseAddLesson){openModal('<h2>Добавить урок</h2><form id="courseLessonForm" data-course-id="'+Number(courseAddLesson.dataset.courseAddLesson)+'"><label>Название<input name="title" maxlength="140" required></label><label>Описание<textarea name="description" maxlength="2000"></textarea></label><label>Ссылка на материал (HTTPS)<input name="content_url" type="url"></label><label>Порядок<input name="sort_order" type="number" min="0" value="0"></label><label>Длительность (минуты)<input name="duration_minutes" type="number" min="0" value="0"></label><label class="setting-row"><input name="is_preview" type="checkbox"> Доступен без покупки</label><button class="primary-button full-button">Сохранить урок</button></form>');return;}
    const courseSubmit=event.target.closest("[data-course-submit]");
    if(courseSubmit){courseSubmit.disabled=true;request("/developer/courses/"+courseSubmit.dataset.courseSubmit+"/submit",{method:"POST",body:JSON.stringify({})}).then(()=>{toast("Курс отправлен на модерацию");loadDeveloperWorkspace();}).catch(e=>toast(e.message)).finally(()=>{courseSubmit.disabled=false;});return;}
    const reportButton=event.target.closest("[data-report-target]");
    if(reportButton){openModal('<h2>Пожаловаться</h2><p>Жалоба поступит модераторам APPNEST. Не отправляй пароли и личные данные.</p><form id="contentReportForm"><input type="hidden" name="target_type" value="'+escapeHTML(reportButton.dataset.reportTarget)+'"><input type="hidden" name="target_id" value="'+Number(reportButton.dataset.reportId)+'"><label>Причина<select name="reason"><option value="malware">Подозрение на вирус или вредоносный код</option><option value="fraud">Мошенничество</option><option value="copyright">Нарушение авторских прав</option><option value="misleading">Обманчивое описание</option><option value="illegal">Запрещённый контент</option><option value="other">Другое</option></select></label><label>Подробности<textarea name="details" maxlength="2000" required></textarea></label><button class="primary-button full-button">Отправить жалобу</button></form>');return;}
    const courseEnroll=event.target.closest("[data-course-enroll]");
    if(courseEnroll){
      courseEnroll.disabled=true;
      request("/courses/"+courseEnroll.dataset.courseEnroll+"/enroll",{method:"POST",body:JSON.stringify({})})
        .then(async d=>{
          if(d.invoice_url){
            if(!tg||typeof tg.openInvoice!=="function"){toast("Открой APPNEST внутри Telegram, чтобы оплатить курс Stars.");courseEnroll.disabled=false;return;}
            tg.openInvoice(d.invoice_url,async status=>{
              if(status==="paid"){
                let confirmed=false;
                for(let attempt=0;attempt<10;attempt++){
                  try{const refreshed=await request("/courses?language="+encodeURIComponent(state.language));const course=(refreshed.courses||[]).find(x=>String(x.id)===String(courseEnroll.dataset.courseEnroll));if(course?.enrollment_status==="active"&&course?.payment_status==="paid"){confirmed=true;break;}}catch{}
                  await new Promise(resolve=>setTimeout(resolve,800));
                }
                await loadCourses();
                if(confirmed){try{tg?.HapticFeedback?.notificationOccurred?.("success");}catch{}openModal('<div class="course-purchase-success"><span class="success-mark">✓</span><h2>Оплата подтверждена!</h2><p>Курс теперь доступен в твоём профиле. Приятного обучения.</p><button type="button" class="primary-button full-button" data-course-lessons="'+courseEnroll.dataset.courseEnroll+'">Перейти к курсу</button></div>');}
                else toast("Платёж принят Telegram. Подтверждение доступа ещё обрабатывается — обнови список через несколько секунд.");
              }
              else if(status==="cancelled"){request("/payments/cancel",{method:"POST",body:JSON.stringify({kind:"course"})}).catch(()=>{});toast("Оплата отменена.");await loadCourses();}
              else if(status==="failed"){request("/payments/cancel",{method:"POST",body:JSON.stringify({kind:"course"})}).catch(()=>{});toast("Не удалось завершить оплату.");await loadCourses();}
              courseEnroll.disabled=false;
            });
          }else{toast(d.message||"Вы записаны на курс");await loadCourses();courseEnroll.disabled=false;}
        })
        .catch(e=>{toast(e.message);courseEnroll.disabled=false;});
      return;
    }
    const courseEdit=event.target.closest("[data-course-edit]");
    if(courseEdit){
      openModal('<h2>Изменить курс</h2><form id="courseEditForm"><input type="hidden" name="id" value="'+escapeHTML(courseEdit.dataset.courseEdit)+'"><label>Название<input name="title" maxlength="140" required value="'+escapeHTML(courseEdit.dataset.title||"")+'"></label><label>Краткое описание<input name="summary" maxlength="300" required value="'+escapeHTML(courseEdit.dataset.summary||"")+'"></label><label>Описание<textarea name="description" maxlength="5000" required>'+escapeHTML(courseEdit.dataset.description||"")+'</textarea></label><label>Категория<input name="category" maxlength="60" value="'+escapeHTML(courseEdit.dataset.category||"general")+'"></label><label>Уровень<select name="level"><option value="beginner">Начальный</option><option value="intermediate">Средний</option><option value="advanced">Продвинутый</option><option value="all">Любой</option></select></label><label>Язык<select name="language"><option value="ru">Русский</option><option value="tj">Тоҷикӣ</option><option value="en">English</option></select></label><label>Цена в Stars<input name="price_stars" type="number" min="0" max="10000" step="1" value="'+Number(courseEdit.dataset.priceStars||0)+'" required></label><label>Обложка HTTPS<input name="cover_url" type="url" value="'+escapeHTML(courseEdit.dataset.coverUrl||"")+'"></label><label>Материалы HTTPS<input name="content_url" type="url" value="'+escapeHTML(courseEdit.dataset.contentUrl||"")+'" required></label><button class="primary-button full-button">Сохранить курс</button></form>');
      const form=$("#courseEditForm");if(form){form.elements.level.value=courseEdit.dataset.level||"beginner";form.elements.language.value=courseEdit.dataset.language||"ru";}
      return;
    }
    const courseDelete=event.target.closest("[data-course-delete]");
    if(courseDelete){if(confirm("Удалить курс и связанные записи? Доступ к материалам будет закрыт."))request("/admin/courses/"+courseDelete.dataset.courseDelete,{method:"DELETE"}).then(()=>{toast("Курс удалён");loadAdmin();}).catch(e=>toast(e.message));return;}
    const courseStatus=event.target.closest("[data-course-status]");
    if(courseStatus){request("/admin/courses/"+courseStatus.dataset.courseStatus,{method:"PATCH",body:JSON.stringify({status:courseStatus.dataset.status})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const courseEnrollment=event.target.closest("[data-course-enrollment]");
    if(courseEnrollment){const body=courseEnrollment.dataset.action==="paid"?{payment_status:"paid"}:{status:"rejected"};if(confirm(body.payment_status?"Подтвердить вручную проверенную оплату?":"Отклонить заявку?"))request("/admin/course-enrollments/"+courseEnrollment.dataset.courseEnrollment,{method:"PATCH",body:JSON.stringify(body)}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const creatorReview=event.target.closest("[data-creator-review]");
    if(creatorReview){const status=creatorReview.dataset.status,body={status,admin_notes:prompt("Комментарий модератора (необязательно)","")||""};if(status==="approved"){const views=Number(prompt("Подтверждённые просмотры по статистике платформы","500"));if(!Number.isSafeInteger(views)||views<500){toast("Для награды нужно минимум 500 просмотров");return;}body.verified_views=views;}if(confirm(status==="approved"?"Подтвердить просмотры и выдать бесплатное продвижение?":"Отклонить заявку Creator Rewards?"))request("/admin/creator-rewards/"+creatorReview.dataset.creatorReview,{method:"PATCH",body:JSON.stringify(body)}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const sponsorPaid=event.target.closest("[data-sponsor-paid]");
    if(sponsorPaid){const paid=sponsorPaid.dataset.paid;if(confirm(paid==="paid"?"Отметить сумму как оплаченную?":"Снять отметку об оплате?"))request("/admin/sponsors/"+sponsorPaid.dataset.sponsorPaid,{method:"PATCH",body:JSON.stringify({payment_status:paid})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const sponsorDelete=event.target.closest("[data-sponsor-delete]");
    if(sponsorDelete){if(confirm("Удалить кампанию вместе со статистикой?"))request("/admin/sponsors/"+sponsorDelete.dataset.sponsorDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const sponsorToggle=event.target.closest("[data-sponsor-toggle]");
    if(sponsorToggle){request("/admin/sponsors/"+sponsorToggle.dataset.sponsorToggle,{method:"PATCH",body:JSON.stringify({active:sponsorToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const versionStatus=event.target.closest("[data-version-status]");
    if(versionStatus){versionStatus.disabled=true;request("/admin/apps/"+versionStatus.dataset.appId+"/versions/"+versionStatus.dataset.versionStatus,{method:"PATCH",body:JSON.stringify({status:versionStatus.dataset.status})}).then(()=>{toast(versionStatus.dataset.status==="published"?"Новая версия опубликована":"Новая версия отклонена");loadAdmin();}).catch(e=>toast(e.message)).finally(()=>{versionStatus.disabled=false;});return;}
    const statusButton=event.target.closest("[data-app-status]");
    if(statusButton){request("/admin/apps/"+statusButton.dataset.appStatus,{method:"PATCH",body:JSON.stringify({status:statusButton.dataset.status})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const editApp=event.target.closest("[data-app-edit]");
    if(editApp){openModal(`<h2>Редактировать приложение</h2><form id="editAppForm" data-app-id="${editApp.dataset.appEdit}">
      <label>Название<input name="title" value="${escapeHTML(editApp.dataset.title)}" required maxlength="100"></label>
      <label>Описание<textarea name="description" maxlength="5000">${escapeHTML(editApp.dataset.description)}</textarea></label>
      <label>Категория<select name="category">${(state.categories||[]).map(c=>`<option value="${escapeHTML(c.slug)}" ${c.slug===editApp.dataset.category?"selected":""}>${escapeHTML(c.title)}</option>`).join("")}</select></label>
      <label>Разработчик<input name="developer" value="${escapeHTML(editApp.dataset.developer)}" maxlength="120"></label>
      <fieldset class="platform-picker"><legend>Платформы</legend>
        <label><input type="checkbox" name="platforms" value="android" ${(JSON.parse(editApp.dataset.platforms||'["android"]')).includes("android")?"checked":""}> Android</label>
        <label><input type="checkbox" name="platforms" value="ios" ${(JSON.parse(editApp.dataset.platforms||'["android"]')).includes("ios")?"checked":""}> iPhone / iOS</label>
        <label><input type="checkbox" name="platforms" value="web" ${(JSON.parse(editApp.dataset.platforms||'["android"]')).includes("web")?"checked":""}> Web</label>
      </fieldset>
      <label>Ссылка App Store / TestFlight<input name="ios_url" type="url" value="${escapeHTML(editApp.dataset.iosUrl||"")}"></label>
      <label>Версия iOS<input name="ios_version" value="${escapeHTML(editApp.dataset.iosVersion||"")}"></label>
      <label>Ссылка Web<input name="web_url" type="url" value="${escapeHTML(editApp.dataset.webUrl||"")}"></label>
      <label>Версия Web<input name="web_version" value="${escapeHTML(editApp.dataset.webVersion||"")}"></label>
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
    const notificationRead=event.target.closest("[data-notification-read]");
    if(notificationRead){notificationRead.disabled=true;request("/notifications/"+notificationRead.dataset.notificationRead+"/read",{method:"POST",body:JSON.stringify({})}).then(loadProfileData).catch(e=>{notificationRead.disabled=false;toast(e.message);});return;}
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
    const adReportAction=event.target.closest("[data-ad-report-action]");
    if(adReportAction){const status=adReportAction.dataset.status;adReportAction.disabled=true;request("/admin/ad-reports/"+adReportAction.dataset.adReportAction,{method:"PATCH",body:JSON.stringify({status})}).then(()=>{toast("Статус жалобы обновлён");loadAdmin();}).catch(error=>{adReportAction.disabled=false;toast(error.message||"Не удалось обновить жалобу");});return;}
    const adFinish=event.target.closest("[data-ad-finish]");
    if(adFinish){if(!confirm("Завершить рекламную кампанию сейчас? Она перестанет показываться пользователям."))return;adFinish.disabled=true;request("/admin/ads/"+adFinish.dataset.adFinish,{method:"PATCH",body:JSON.stringify({finish:true})}).then(()=>{toast("Кампания завершена");loadAdmin();}).catch(error=>{adFinish.disabled=false;toast(error.message||"Не удалось завершить кампанию");});return;}
    const adDelete=event.target.closest("[data-ad-delete]");
    if(adDelete){if(confirm("Удалить рекламную кампанию?"))request("/admin/ads/"+adDelete.dataset.adDelete,{method:"DELETE"}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const notificationToggle=event.target.closest("[data-notification-toggle]");
    if(notificationToggle){request("/admin/notifications/"+notificationToggle.dataset.notificationToggle,{method:"PATCH",body:JSON.stringify({active:notificationToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const updateButton=event.target.closest("[data-app-update]");
    if(updateButton){openModal(`<h2>Обновить APK</h2><form id="updateApkForm" data-app-id="${updateButton.dataset.appUpdate}"><label>Версия<input name="version" required></label><label>Version code<input name="version_code" type="number" min="1" required></label><label>Минимальный Android<input name="min_android"></label><label>Что нового<textarea name="release_notes"></textarea></label><label>APK<input name="apk" type="file" accept=".apk,application/vnd.android.package-archive" required></label><progress id="uploadProgress" max="100" value="0" style="width:100%"></progress><p id="uploadStatus" hidden></p><button class="primary-button full-button" type="submit">Загрузить обновление</button></form>`);return;}
    const versionsButton=event.target.closest("[data-app-versions]");
    if(versionsButton){request("/admin/apps/"+versionsButton.dataset.appVersions+"/versions").then(d=>openModal("<h2>История версий</h2>"+(d.versions||[]).map(v=>'<article class="admin-data-row"><div><strong>v'+escapeHTML(v.version)+'</strong><small>'+escapeHTML(v.status||"published")+' · '+escapeHTML(v.created_at||"")+'</small><p>'+escapeHTML(v.release_notes||"")+'</p></div><div class="admin-actions">'+(v.status==="pending"?'<button data-version-status="'+v.id+'" data-app-id="'+versionsButton.dataset.appVersions+'" data-status="published">Одобрить</button><button data-version-status="'+v.id+'" data-app-id="'+versionsButton.dataset.appVersions+'" data-status="rejected">Отклонить</button>':'')+'</div></article>').join("")||"<p>История пока пуста.</p>")).catch(e=>toast(e.message));return;}
    const adToggle=event.target.closest("[data-ad-toggle]");
    if(adToggle){request("/admin/ads/"+adToggle.dataset.adToggle,{method:"PATCH",body:JSON.stringify({active:adToggle.dataset.active==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const channelToggle=event.target.closest("[data-channel-toggle]");
    if(channelToggle){request("/admin/channels/"+channelToggle.dataset.channelToggle,{method:"PATCH",body:JSON.stringify({enabled:channelToggle.dataset.enabled==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const userBlock=event.target.closest("[data-user-block]");
    if(userBlock){request("/admin/users/"+userBlock.dataset.userBlock,{method:"PATCH",body:JSON.stringify({blocked:userBlock.dataset.blocked==="1"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    const feedbackResolve=event.target.closest("[data-feedback-resolve]");
    if(feedbackResolve){request("/admin/feedback/"+feedbackResolve.dataset.feedbackResolve,{method:"PATCH",body:JSON.stringify({status:feedbackResolve.dataset.status||"resolved"})}).then(loadAdmin).catch(e=>toast(e.message));return;}
    if (event.target.closest("[data-admin-retry]")) { loadAdmin(); return; }
    const adminTab = event.target.closest("[data-admin-tab]");
    if (adminTab) {
      const panel = $("#adminPanel-" + adminTab.dataset.adminTab);
      if (!panel) return;
      $$("#page-admin [data-admin-tab]").forEach(button => {
        const active = button === adminTab;
        button.classList.toggle("active",active);
        button.setAttribute("aria-selected",active?"true":"false");
      });
      $$("#page-admin .admin-panel").forEach(item => {
        const active = item === panel;
        item.classList.toggle("active",active);
        item.hidden = !active;
      });
      panel.scrollIntoView?.({behavior:"smooth",block:"nearest"});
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
  $("#courseSearch")?.addEventListener("input",()=>loadCourses());
  $("#courseSort")?.addEventListener("change",()=>loadCourses());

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
  $("#cancelAppUpload")?.addEventListener("click",async()=>{
    const id=activeUploadSessionId;
    activeUploadXhr?.abort();
    if(id){try{await request("/developer/uploads/"+encodeURIComponent(id),{method:"DELETE",body:JSON.stringify({})});}catch{}}
    if(activeUploadStorageKey){try{localStorage.removeItem(activeUploadStorageKey);}catch{}}
    activeUploadSessionId=null;activeUploadStorageKey=null;activeUploadXhr=null;
    const button=$("#cancelAppUpload");if(button)button.hidden=true;
    const status=$("#uploadStatus");if(status)status.textContent="Загрузка отменена. Незавершённая multipart-сессия закрыта.";
    toast("Загрузка отменена");
  });
  $("#developerAddAppButton")?.addEventListener("click",adminAddAppForm);
  $("#saveAppDraft")?.addEventListener("click",()=>{const form=$("#addAppForm");if(form)submitApp(form,{submitForReview:false});});

  document.addEventListener("change",event=>{if(event.target.id==="subscriptionMode")request("/admin/subscription-mode",{method:"PUT",body:JSON.stringify({mode:event.target.value})}).catch(e=>toast(e.message));if(event.target.id==="subscriptionsEnabled"){const toggle=event.target;toggle.disabled=true;request("/admin/subscriptions-enabled",{method:"PUT",body:JSON.stringify({enabled:toggle.checked})}).then(()=>toast(toggle.checked?"Проверка подписки включена":"Проверка подписки выключена")).catch(e=>{toggle.checked=!toggle.checked;toast(e.message);}).finally(()=>{toggle.disabled=false;});}});

  document.addEventListener("change",event=>{
    if(event.target.id!=="autopilotEnabled")return;
    const toggle=event.target;toggle.disabled=true;
    request("/admin/autopilot/settings",{method:"PUT",body:JSON.stringify({enabled:toggle.checked})})
      .then(()=>toast(toggle.checked?"Безопасный автопилот включён":"Автопилот выключен"))
      .catch(error=>{toggle.checked=!toggle.checked;toast(error.message);})
      .finally(()=>{toggle.disabled=false;});
  });

  document.addEventListener("change", event => {
    if (event.target.id !== "promotionEnabled") return;
    const toggle = event.target;
    toggle.disabled = true;
    request("/admin/promotion/settings", { method: "PUT", body: JSON.stringify({ enabled: toggle.checked }) })
      .then(() => toast(toggle.checked ? "Автопубликация включена" : "Автопубликация остановлена"))
      .catch(error => { toggle.checked = !toggle.checked; toast(error.message || "Не удалось изменить настройку"); })
      .finally(() => { toggle.disabled = false; });
  });

  document.addEventListener("submit", event => {
    const form = event.target;
    if(form.id==="adReportForm"){
      event.preventDefault();const d=Object.fromEntries(new FormData(form)),button=form.querySelector("button");button.disabled=true;
      request("/ads/"+form.dataset.adId+"/report",{method:"POST",body:JSON.stringify(d)}).then(()=>{closeModal();toast("Жалоба отправлена модераторам");}).catch(error=>toast(error.message||"Не удалось отправить жалобу")).finally(()=>{button.disabled=false;});
      return;
    }
    if(form.id==="growthCampaignEditForm"){
      event.preventDefault();
      const d=Object.fromEntries(new FormData(form));
      d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);
      d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);
      const button=form.querySelector("button");button.disabled=true;
      request("/admin/growth/campaigns/"+form.dataset.id,{method:"PATCH",body:JSON.stringify(d)})
        .then(()=>{closeModal();toast("Кампания обновлена");loadAdmin();})
        .catch(error=>toast(error.message||"Не удалось обновить кампанию"))
        .finally(()=>{button.disabled=false;});
      return;
    }
    if(form.id==="growthCampaignForm"){
      event.preventDefault();const d=Object.fromEntries(new FormData(form));d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);
      const button=form.querySelector("button");button.disabled=true;
      request("/admin/growth/campaigns",{method:"POST",body:JSON.stringify(d)}).then(()=>{toast("Черновик кампании создан");form.reset();loadAdmin();}).catch(e=>toast(e.message)).finally(()=>{button.disabled=false;});
      return;
    }
    if(form.id==="growthPartnerForm"){
      event.preventDefault();const data=new FormData(form),d=Object.fromEntries(data);d.permission_confirmed=data.get("permission_confirmed")==="on";
      const button=form.querySelector("button");button.disabled=true;
      request("/admin/growth/partners",{method:"POST",body:JSON.stringify(d)}).then(()=>{toast("Партнёр добавлен");form.reset();loadAdmin();}).catch(e=>toast(e.message)).finally(()=>{button.disabled=false;});
      return;
    }
    if(form.dataset.proProductForm){
      event.preventDefault();const data=new FormData(form),button=form.querySelector("button");
      button.disabled=true;
      request("/admin/payments/products/"+form.dataset.proProductForm,{method:"PATCH",body:JSON.stringify({price_stars:Number(data.get("price_stars")),active:data.get("active")==="on"})})
        .then(()=>{toast("Цена в Stars обновлена");loadAdmin();})
        .catch(error=>toast(error.message||"Не удалось сохранить тариф"))
        .finally(()=>{button.disabled=false;});
      return;
    }
    if (form.id !== "promotionChannelForm") return;
    event.preventDefault();
    const button = form.querySelector("button");
    const result = $("#promotionChannelResult");
    button.disabled = true;
    request("/admin/promotion/channel/verify", {
      method: "POST",
      body: JSON.stringify({ channel: new FormData(form).get("channel") })
    }).then(data => {
      if (result) result.textContent = data.message || "Канал проверен. Публикация выключена.";
      toast("Канал APPNEST проверен");
      return loadAdmin().then(() => {
        document.querySelector('[data-extra-tab="channels"]')?.click();
        const status = $("#promotionChannelResult");
        if(status) status.textContent = data.message || "Канал сохранён. Автопубликация выключена до повторного включения.";
      });
    }).catch(error => {
      if (result) result.textContent = error.message || "Не удалось проверить канал";
      toast(error.message || "Ошибка проверки канала");
    }).finally(() => { button.disabled = false; });
  });

  $("#languageSelect")?.addEventListener("change", event => {
    setLanguage(event.target.value);
  });


  document.addEventListener("submit", event => {
    if (event.target.id === "addAppForm") {
      event.preventDefault();
      submitApp(event.target);
    }

    const form=event.target;
    if(form.id==="editAppForm"){event.preventDefault();const data=new FormData(form),appId=Number(form.dataset.appId),payload={title:data.get("title"),description:data.get("description"),category:data.get("category"),developer:data.get("developer"),platforms:data.getAll("platforms"),ios_url:data.get("ios_url"),ios_version:data.get("ios_version"),web_url:data.get("web_url"),web_version:data.get("web_version")},button=form.querySelector("button");button.disabled=true;const status=$("#uploadStatus");if(status)status.hidden=false;(async()=>{if(!form.dataset.metadataSaved){await request("/developer/apps/"+appId,{method:"PATCH",body:JSON.stringify(payload)});form.dataset.metadataSaved="1";}const media=[[data.get("icon"),"icon"],[data.get("banner"),"banner"],...[...(data.getAll("screenshots")||[])].map(file=>[file,"screenshot"])];let next=Number(form.dataset.mediaIndex)||0;for(;next<media.length;next++){const [file,kind]=media[next];if(file instanceof File&&file.size)await uploadFileMultipart(file,kind,{app_id:appId},setUploadProgress);form.dataset.mediaIndex=String(next+1);}closeModal();toast("Изменения сохранены");await loadAdmin();await loadApps();})().catch(e=>{if(status)status.textContent="Ошибка: "+e.message+" · Повторите сохранение — завершённые этапы будут пропущены";button.disabled=false;toast(e.message);});}
    if(form.id==="updateApkForm"){event.preventDefault();const d=new FormData(form),file=d.get("apk"),button=form.querySelector("button");button.disabled=true;const status=$("#uploadStatus");status.hidden=false;uploadFileMultipart(file,"apk",{app_id:Number(form.dataset.appId),version:d.get("version"),version_code:Number(d.get("version_code")),min_android:d.get("min_android"),release_notes:d.get("release_notes")},setUploadProgress).then(()=>{closeModal();toast("Обновление загружено");loadAdmin();loadApps();}).catch(e=>{status.textContent="Ошибка: "+e.message+" · Нажмите повторить";button.disabled=false;button.textContent="Повторить загрузку";toast(e.message);});}
    if(form.id==="categoryForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/categories",{method:"POST",body:JSON.stringify(d)}).then(loadAdmin).catch(e=>toast(e.message));}
    if(form.id==="channelForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));request("/admin/channels",{method:"POST",body:JSON.stringify(d)}).then(data=>{toast(data.message||"Канал добавлен");loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="channelVerifyForm"){event.preventDefault();const button=form.querySelector("button"),result=$("#channelVerifyResult");button.disabled=true;result.textContent="Проверяем права бота…";request("/admin/diagnostics/channel",{method:"POST",body:JSON.stringify({chat_id:new FormData(form).get("chat_id")})}).then(data=>{result.textContent="Канал подключён: "+data.channel.title+" · ID "+data.channel.id+". Обязательная подписка выключена.";toast("Бот подтверждён как администратор");loadAdmin();}).catch(e=>{result.textContent=e.message;toast(e.message);}).finally(()=>{button.disabled=false;});}
    if(form.id==="editAdForm"){event.preventDefault();const d=Object.fromEntries(new FormData(form));d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);d.priority=Number(d.priority)||0;request("/admin/ads/"+form.dataset.adId,{method:"PATCH",body:JSON.stringify(d)}).then(()=>{closeModal();loadAdmin();}).catch(e=>toast(e.message));}
    if(form.id==="developerPromotionForm"){
      event.preventDefault();const d=Object.fromEntries(new FormData(form));d.app_id=Number(d.app_id);d.duration_days=Number(d.duration_days);
      const button=form.querySelector("button");
      if(!tg||typeof tg.openInvoice!=="function"){toast("Оплата продвижения доступна при открытии APPNEST через Telegram.");return;}
      button.disabled=true;
      request("/developer/promotions",{method:"POST",body:JSON.stringify(d)})
        .then(result=>{
          tg.openInvoice(result.invoice_url,async paymentStatus=>{
            if(paymentStatus==="paid"){
              try{tg?.HapticFeedback?.notificationOccurred?.("success");}catch{}
              toast("Stars получены Telegram. Заявка отправлена администратору на модерацию.");
              await loadDeveloperWorkspace();
            }else if(paymentStatus==="cancelled"){
              request("/payments/cancel",{method:"POST",body:JSON.stringify({kind:"promotion"})}).catch(()=>{});
              toast("Оплата отменена — Stars не списаны.");
            }else if(paymentStatus==="failed"){
              request("/payments/cancel",{method:"POST",body:JSON.stringify({kind:"promotion"})}).catch(()=>{});
              toast("Telegram не завершил оплату. Попробуйте позже.");
            }
            button.disabled=false;
          });
        })
        .catch(e=>{toast(e.message||"Не удалось создать счёт Telegram Stars");button.disabled=false;});
    }
    if(form.id==="monetizationSettingsForm"){
      event.preventDefault();const data=new FormData(form),d={app_min_price_stars:Number(data.get("app_min_price_stars")),app_commission_percent:Number(data.get("app_commission_percent")),fixed_fee_enabled:data.get("fixed_fee_enabled")==="on",fixed_fee_stars:Number(data.get("fixed_fee_stars")||0),paid_apps_enabled:data.get("paid_apps_enabled")==="on",free_apps_enabled:data.get("free_apps_enabled")==="on"};
      const button=form.querySelector("button");button.disabled=true;
      request("/admin/monetization/settings",{method:"PUT",body:JSON.stringify(d)}).then(()=>{toast("Правила монетизации сохранены");loadAdmin();}).catch(e=>toast(e.message)).finally(()=>{button.disabled=false;});
      return;
    }
    if(form.id==="developerAppEditForm"){
      event.preventDefault();const d=Object.fromEntries(new FormData(form)),button=form.querySelector("button");button.disabled=true;
      request("/developer/apps/"+form.dataset.appId,{method:"PATCH",body:JSON.stringify(d)}).then(()=>{toast("Черновик сохранён");closeModal();loadDeveloperWorkspace();}).catch(e=>toast(e.message)).finally(()=>{button.disabled=false;});
      return;
    }
    if(form.id==="developerAppPriceForm"){
      event.preventDefault();const d=Object.fromEntries(new FormData(form));d.terms_accepted=d.terms_accepted==="on";d.price_stars=Number(d.price_stars);
      const button=form.querySelector("button");button.disabled=true;
      request("/developer/apps/"+form.dataset.appId+"/monetization",{method:"PUT",body:JSON.stringify(d)}).then(()=>{toast("Цена сохранена");closeModal();loadDeveloperWorkspace();}).catch(e=>toast(e.message)).finally(()=>{button.disabled=false;});
      return;
    }
    if(form.id==="appReviewForm"){
      event.preventDefault();
      const d=Object.fromEntries(new FormData(form));d.rating=Number(d.rating);
      const button=form.querySelector("button");button.disabled=true;
      request("/apps/"+encodeURIComponent(form.dataset.appId)+"/reviews",{method:"POST",body:JSON.stringify(d)})
        .then(()=>{toast("Отзыв отправлен на модерацию");loadAppReviews(form.dataset.appId);})
        .catch(error=>toast(error.message||"Не удалось отправить отзыв"))
        .finally(()=>{button.disabled=false;});
      return;
    }
    if(form.id==="manualPromotionForm"){
      event.preventDefault();const d=Object.fromEntries(new FormData(form));d.app_id=Number(d.app_id);d.priority=Number(d.priority);d.starts_at=new Date(d.starts_at).toISOString().replace("T"," ").slice(0,19);d.ends_at=new Date(d.ends_at).toISOString().replace("T"," ").slice(0,19);
      const button=form.querySelector("button");button.disabled=true;
      request("/admin/manual-promotions",{method:"POST",body:JSON.stringify(d)}).then(()=>{toast("Ручное продвижение создано");form.reset();loadAdmin();}).catch(e=>toast(e.message||"Не удалось создать размещение")).finally(()=>{button.disabled=false;});
      return;
    }
    if(form.id==="creatorRewardForm"){
      event.preventDefault();const d=Object.fromEntries(new FormData(form));d.app_id=Number(d.app_id);d.claimed_views=Number(d.claimed_views);
      const button=form.querySelector("button");button.disabled=true;
      request("/developer/creator-rewards",{method:"POST",body:JSON.stringify(d)}).then(result=>{toast(result.message||"Заявка отправлена");form.reset();loadDeveloperWorkspace();}).catch(e=>toast(e.message||"Не удалось отправить видео")).finally(()=>{button.disabled=false;});
    }
    if(form.id==="developerCourseForm"){
      event.preventDefault();const d=Object.fromEntries(new FormData(form));d.price_stars=Number(d.price_stars||0);d.channel_access_enabled=d.channel_access_enabled==="on";d.terms_accepted=d.terms_accepted==="on";
      const button=form.querySelector("button");button.disabled=true;
      request("/developer/courses",{method:"POST",body:JSON.stringify(d)}).then(()=>{form.reset();toast("Черновик курса создан. Добавь уроки и отправь его на модерацию.");loadDeveloperWorkspace();}).catch(e=>toast(e.message||"Не удалось создать курс")).finally(()=>{button.disabled=false;});
      return;
    }
    if(form.id==="developerCourseEditForm"){
      event.preventDefault();const d=Object.fromEntries(new FormData(form));d.price_stars=Number(d.price_stars||0);d.channel_access_enabled=d.channel_access_enabled==="on";const id=Number(form.dataset.courseId),button=form.querySelector("button");button.disabled=true;
      request("/developer/courses/"+id,{method:"PATCH",body:JSON.stringify(d)}).then(()=>{closeModal();toast("Курс сохранён и отправлен на повторную модерацию");loadDeveloperWorkspace();}).catch(e=>toast(e.message)).finally(()=>{button.disabled=false;});return;
    }
    if(form.id==="courseLessonEditForm"){
      event.preventDefault();const d=Object.fromEntries(new FormData(form));d.sort_order=Number(d.sort_order||0);d.duration_minutes=Number(d.duration_minutes||0);d.is_preview=d.is_preview==="on";const courseId=Number(form.dataset.courseId),lessonId=Number(form.dataset.lessonId),button=form.querySelector("button");button.disabled=true;
      request("/developer/courses/"+courseId+"/lessons/"+lessonId,{method:"PATCH",body:JSON.stringify(d)}).then(()=>{toast("Урок сохранён");openCourseLessons(courseId);loadDeveloperWorkspace();}).catch(e=>toast(e.message)).finally(()=>{button.disabled=false;});return;
    }
    if(form.id==="courseLessonForm"){
      event.preventDefault();const d=Object.fromEntries(new FormData(form));d.sort_order=Number(d.sort_order||0);d.duration_minutes=Number(d.duration_minutes||0);d.is_preview=d.is_preview==="on";const id=Number(form.dataset.courseId);
      const button=form.querySelector("button");button.disabled=true;
      request("/developer/courses/"+id+"/lessons",{method:"POST",body:JSON.stringify(d)}).then(()=>{closeModal();toast("Урок добавлен");loadDeveloperWorkspace();}).catch(e=>toast(e.message||"Не удалось добавить урок")).finally(()=>{button.disabled=false;});
      return;
    }
    if(form.id==="contentReportForm"){
      event.preventDefault();const d=Object.fromEntries(new FormData(form));d.target_id=Number(d.target_id);
      const button=form.querySelector("button");button.disabled=true;
      request("/reports",{method:"POST",body:JSON.stringify(d)}).then(()=>{closeModal();toast("Жалоба отправлена модераторам");}).catch(e=>toast(e.message||"Не удалось отправить жалобу")).finally(()=>{button.disabled=false;});
      return;
    }
    if(form.id==="courseMonetizationForm"){
      event.preventDefault();const percent=Number(new FormData(form).get("commission_percent"));const button=form.querySelector("button");button.disabled=true;
      request("/admin/course-monetization",{method:"PUT",body:JSON.stringify({commission_percent:percent})}).then(()=>toast("Комиссия курсов сохранена")).catch(e=>toast(e.message)).finally(()=>{button.disabled=false;});
      return;
    }
    if(form.id==="courseEditForm"){
      event.preventDefault();const d=Object.fromEntries(new FormData(form));const id=Number(d.id);delete d.id;d.price_stars=Number(d.price_stars);
      const button=form.querySelector("button");button.disabled=true;
      request("/admin/courses/"+id,{method:"PATCH",body:JSON.stringify(d)}).then(()=>{closeModal();toast("Курс обновлён");loadAdmin();}).catch(e=>toast(e.message||"Не удалось сохранить курс")).finally(()=>{button.disabled=false;});
      return;
    }
    if(form.id==="courseForm"){
      event.preventDefault();const d=Object.fromEntries(new FormData(form));d.price_stars=Number(d.price_stars||0);d.price_usd=0;
      const button=form.querySelector("button");button.disabled=true;
      request("/admin/courses",{method:"POST",body:JSON.stringify(d)}).then(()=>{toast("Курс создан");form.reset();loadAdmin();}).catch(e=>toast(e.message||"Не удалось создать курс")).finally(()=>{button.disabled=false;});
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
    const referralParam=new URLSearchParams(window.location.search).get("ref");
    if(referralParam){try{localStorage.setItem("appnest-pending-referral",referralParam.toUpperCase());}catch{}}
    await Promise.all([
      loadCategories(),
      loadApps(),
      loadProfileData(),
      loadAds()
    ]);
    trackPageVisit(state.page || "home");

    renderProfile();
    applyTranslations();
    if(new URLSearchParams(window.location.search).get("admin")==="1"&&state.isAdmin){navigate("admin");window.history.replaceState({}, "", window.location.pathname);}
  }

  start();
})()
