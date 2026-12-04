/* =====================================================================
   Medição do Mamei: GTM + Consent Mode v2 + banner de cookies (LGPD).
   Usado no site (/, /comecar/, /privacidade/) e no app (/app/).

   - Ninguém é rastreado antes de aceitar: o Consent Mode começa tudo
     "denied" e o GTM só dispara Pixel/GA4 com o consentimento certo.
   - Eventos vão pro dataLayer com  mamei.track("nome", {params}).
     GA4 e Meta Pixel são configurados DENTRO do GTM (container em
     docs/gtm-mamei.json).
   - Compra NÃO é medida aqui: o pagamento é no Mercado Pago, então quem
     manda "purchase"/"Purchase" é o servidor (functions/conversions.js).

   Pra ligar: troque GTM_ID abaixo pelo ID do seu container.
   ===================================================================== */
(function () {
  var GTM_ID = "GTM-52DSCT7P";
  var KEY = "mamei.consent", VER = 1, MAX_AGE = 365 * 864e5;

  var w = window, d = document;
  w.dataLayer = w.dataLayer || [];
  function gtag() { w.dataLayer.push(arguments); }

  function ls(k, v) {
    try {
      if (v === undefined) return JSON.parse(localStorage.getItem(k) || "null");
      if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v));
    } catch (e) { return null; }
  }
  function readConsent() {
    var c = ls(KEY);
    if (!c || c.v !== VER || !(Date.now() - c.ts < MAX_AGE)) return null;
    return c;
  }
  function modes(c) {
    var a = c && c.a ? "granted" : "denied", m = c && c.m ? "granted" : "denied";
    return { analytics_storage: a, ad_storage: m, ad_user_data: m, ad_personalization: m };
  }

  // 1. Consent Mode v2: padrão negado, antes do GTM carregar
  var consent = readConsent();
  gtag("consent", "default", Object.assign(modes(null), { functionality_storage: "granted", security_storage: "granted", wait_for_update: 500 }));
  gtag("set", "ads_data_redaction", true);
  if (consent) gtag("consent", "update", modes(consent));

  // 2. Origem (utm, fbclid, gclid): primeiro toque, 30 dias, só no próprio navegador.
  //    O quiz junta isso no lead, mesmo quando a pessoa entra pela home e só depois clica.
  try {
    var q = new URLSearchParams(location.search), o = {};
    ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "ref", "fbclid", "gclid"].forEach(function (k) { var v = q.get(k); if (v) o[k] = v.slice(0, 150); });
    var old = ls("mamei.origem");
    if (Object.keys(o).length && (!old || Date.now() - old.ts > 30 * 864e5)) { o.ts = Date.now(); o.landing = location.pathname; ls("mamei.origem", o); }
  } catch (e) {}

  // 3. GTM
  if (/^GTM-[A-Z0-9]{4,}$/.test(GTM_ID) && GTM_ID !== "GTM-XXXXXXX") {
    w.dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
    var s = d.createElement("script"); s.async = true; s.src = "https://www.googletagmanager.com/gtm.js?id=" + GTM_ID;
    (d.head || d.documentElement).appendChild(s);
  }

  // 4. API pro resto do código
  function sha256(str) {
    try {
      if (!str || !w.crypto || !crypto.subtle) return Promise.resolve("");
      return crypto.subtle.digest("SHA-256", new TextEncoder().encode(str)).then(function (b) {
        return Array.from(new Uint8Array(b)).map(function (x) { return x.toString(16).padStart(2, "0"); }).join("");
      }).catch(function () { return ""; });
    } catch (e) { return Promise.resolve(""); }
  }
  function cookie(name) { var m = d.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)")); return m ? decodeURIComponent(m[1]) : ""; }
  // ids do GA4 (_ga e _ga_XXXX) e da Meta (_fbp/_fbc), pro servidor ligar a compra à visita
  function ids() {
    var c = readConsent() || {}, out = {};
    if (c.a) {
      var ga = cookie("_ga").split("."); if (ga.length >= 4) out.ga_cid = ga.slice(-2).join(".");
      var m = d.cookie.match(/(?:^|; )_ga_[A-Z0-9]+=([^;]*)/);
      if (m) { var v = decodeURIComponent(m[1]), s2 = v.match(/^GS2\.\d\.s(\d+)/), s1 = v.match(/^GS1\.\d\.(\d+)/); out.ga_sid = (s2 || s1 || [])[1] || ""; }
    }
    if (c.m) {
      out.fbp = cookie("_fbp");
      out.fbc = cookie("_fbc");
      var o2 = ls("mamei.origem");
      if (!out.fbc && o2 && o2.fbclid) out.fbc = "fb.1." + o2.ts + "." + o2.fbclid;
    }
    Object.keys(out).forEach(function (k) { if (!out[k]) delete out[k]; });
    return out;
  }
  var mamei = w.mamei = w.mamei || {};
  mamei.track = function (event, params) { var o = { event: event }; if (params) for (var k in params) o[k] = params[k]; w.dataLayer.push(o); };
  mamei.consent = function () { return readConsent(); };
  mamei.sha256 = sha256;
  mamei.ids = ids;
  mamei.origem = function () { return ls("mamei.origem") || {}; };

  // 5. Banner
  function save(a, m) {
    var c = { v: VER, a: !!a, m: !!m, ts: Date.now() };
    ls(KEY, c);
    gtag("consent", "update", modes(c));
    mamei.track("consent_update", { consent_analytics: c.a, consent_marketing: c.m });
    if (!c.m) ls("mamei.ud", null); // sem marketing, apaga os hashes de contato guardados
    close();
  }
  var box;
  function close() { if (box) { box.remove(); box = null; } }
  function open(custom) {
    close();
    var c = readConsent() || { a: true, m: true };
    box = d.createElement("div");
    box.id = "mc-cookies";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", "Cookies");
    box.innerHTML = '<style>'
      + '#mc-cookies{position:fixed;left:12px;right:12px;bottom:max(12px,env(safe-area-inset-bottom));z-index:2147483000;max-width:440px;margin:0 auto;background:#211C33;color:#F2EDF7;border:1px solid rgba(255,255,255,.12);border-radius:20px;padding:16px 16px 14px;box-shadow:0 20px 50px -10px rgba(0,0,0,.6);font:600 14px/1.45 Nunito,system-ui,-apple-system,"Segoe UI",sans-serif}'
      + '#mc-cookies p{margin:0 0 12px;color:#D9D2E6}#mc-cookies a{color:#F7CDA9}'
      + '#mc-cookies .mc-b{display:flex;gap:8px;flex-wrap:wrap}'
      + '#mc-cookies button{flex:1 1 auto;border:0;border-radius:999px;padding:11px 14px;font:800 14px Nunito,system-ui,sans-serif;cursor:pointer;background:rgba(255,255,255,.1);color:#F2EDF7}'
      + '#mc-cookies button.mc-ok{background:linear-gradient(135deg,#F7CDA9,#E89F7C);color:#2B2633}'
      + '#mc-cookies button.mc-link{flex:0 0 auto;background:none;padding:11px 4px;text-decoration:underline;color:#B4ABC6}'
      + '#mc-cookies label{display:flex;gap:10px;align-items:flex-start;margin:0 0 10px;cursor:pointer}#mc-cookies input{margin-top:3px;width:18px;height:18px;accent-color:#E89F7C}'
      + '#mc-cookies small{display:block;color:#B4ABC6;font-weight:600}'
      + '</style>'
      + (custom
        ? '<p><b>Preferências de cookies</b></p>'
          + '<label><input type="checkbox" checked disabled><span>Essenciais<small>Fazem o site e o app funcionarem. Sempre ligados.</small></span></label>'
          + '<label><input type="checkbox" id="mc-a"' + (c.a ? " checked" : "") + '><span>Medição<small>Google Analytics: quantas pessoas visitam e o que usam.</small></span></label>'
          + '<label><input type="checkbox" id="mc-m"' + (c.m ? " checked" : "") + '><span>Marketing<small>Meta (Facebook/Instagram) e Google: medir e melhorar nossos anúncios.</small></span></label>'
          + '<div class="mc-b"><button class="mc-ok" data-mc="save">Salvar</button></div>'
        : '<p>Usamos cookies pra entender como o Mamei é usado e medir nossos anúncios. Você escolhe. <a href="/privacidade/#cookies">Saiba mais</a></p>'
          + '<div class="mc-b"><button class="mc-ok" data-mc="all">Aceitar</button><button data-mc="none">Só essenciais</button><button class="mc-link" data-mc="custom">Personalizar</button></div>');
    box.addEventListener("click", function (ev) {
      var b = ev.target.closest("[data-mc]"); if (!b) return;
      var k = b.getAttribute("data-mc");
      if (k === "all") save(true, true);
      else if (k === "none") save(false, false);
      else if (k === "custom") open(true);
      else if (k === "save") save(d.getElementById("mc-a").checked, d.getElementById("mc-m").checked);
    });
    d.body.appendChild(box);
  }
  mamei.cookies = function () { open(true); };
  // qualquer link/botão com data-cookie-prefs reabre as preferências
  d.addEventListener("click", function (ev) {
    var t = ev.target.closest && ev.target.closest("[data-cookie-prefs]");
    if (t) { ev.preventDefault(); open(true); }
  });
  function boot() { if (!readConsent()) open(false); }
  if (d.readyState === "loading") d.addEventListener("DOMContentLoaded", boot); else boot();
})();
