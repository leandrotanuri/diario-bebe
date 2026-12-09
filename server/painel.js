/*
 * Painel de acessos do Mamei (mamei.com.br/painel/).
 * Roda no GitHub Actions (workflow "Painel de acessos"), puxa os números do
 * GA4 pela Data API, criptografa com a senha do painel e grava painel.json.
 * O workflow publica esse arquivo no branch painel-dados, que a página lê.
 *
 * Sem dependências: usa só o Node 20 (crypto + fetch).
 * Segredos (env): FIREBASE_SERVICE_ACCOUNT (JSON), PAINEL_SENHA.
 * Opcional: GA4_PROPERTY_ID (padrão: propriedade Mamei).
 */
const crypto = require("crypto");
const fs = require("fs");

const PROPERTY = process.env.GA4_PROPERTY_ID || "567389729";
const SENHA = process.env.PAINEL_SENHA;
const OUT = process.argv[2] || "painel.json";

function falha(msg) { console.log("::error::" + msg); process.exit(1); }
if (!process.env.FIREBASE_SERVICE_ACCOUNT) falha("Faltou o segredo FIREBASE_SERVICE_ACCOUNT.");
if (!SENHA) falha("Falta criar o segredo PAINEL_SENHA (Settings → Secrets and variables → Actions → New repository secret). É a senha que você vai digitar pra abrir o painel.");

const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);

/* ---------- token do Google (JWT assinado com a chave da conta de serviço) ---------- */
const b64url = (b) => Buffer.from(b).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
async function token() {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({
    iss: sa.client_email, scope: "https://www.googleapis.com/auth/analytics.readonly",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  }));
  const sig = b64url(crypto.createSign("RSA-SHA256").update(head + "." + body).sign(sa.private_key));
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: head + "." + body + "." + sig }),
  });
  const j = await r.json();
  if (!j.access_token) falha("Não consegui entrar no Google com a conta de serviço: " + JSON.stringify(j).slice(0, 200));
  return j.access_token;
}

async function api(tk, metodo, corpo) {
  const r = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${PROPERTY}:${metodo}`, {
    method: "POST", headers: { authorization: "Bearer " + tk, "content-type": "application/json" },
    body: JSON.stringify(corpo),
  });
  const j = await r.json();
  if (r.ok) return j;
  const msg = (j.error && j.error.message) || JSON.stringify(j).slice(0, 300);
  if (/has not been used|is disabled|SERVICE_DISABLED/i.test(msg)) {
    falha(`Falta ligar a "Google Analytics Data API" no projeto: https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com?project=${sa.project_id} → Ativar. Depois rode de novo.`);
  }
  if (r.status === 403) {
    falha(`O GA4 não deixou ler. Adicione ${sa.client_email} como "Leitor" no GA4: Administrador → Acesso à propriedade → + → Adicionar usuários (desmarque "Notificar"). Depois rode de novo.`);
  }
  falha("Erro do GA4: " + msg);
}

/* ---------- consultas ---------- */
const FUNIL = ["page_view", "quiz_start", "generate_lead", "start_trial", "begin_checkout", "purchase"];
const R7 = { startDate: "6daysAgo", endDate: "today", name: "d7" };
const R30 = { startDate: "29daysAgo", endDate: "today", name: "d30" };
const num = (v) => Number(v || 0);

function porFaixa(rep, dimIdx) {
  // linhas com a dimensão dateRange no fim (quando há mais de um período)
  const out = { d7: {}, d30: {} };
  for (const row of rep.rows || []) {
    const dims = row.dimensionValues.map((d) => d.value);
    const faixa = dims[dims.length - 1];
    if (!out[faixa]) continue;
    out[faixa][dims[dimIdx]] = row.metricValues.map((m) => num(m.value));
  }
  return out;
}

const CANAL = {
  "Direct": "Direto (digitou o site / link salvo)", "Organic Social": "Redes sociais", "Paid Social": "Anúncios em redes sociais",
  "Organic Search": "Google (busca)", "Paid Search": "Anúncios no Google", "Referral": "Outros sites", "Email": "E-mail",
  "Organic Video": "Vídeos", "Paid Video": "Anúncios em vídeo", "Display": "Anúncios em sites", "SMS": "SMS",
  "Mobile Push Notifications": "Notificações", "Unassigned": "Não identificado", "Cross-network": "Anúncios (vários)",
  "Organic Shopping": "Shopping", "Paid Shopping": "Anúncios Shopping", "Affiliates": "Parceiros", "Audio": "Áudio",
};

function area(path) {
  if (/^\/app(\/|$)/.test(path) || /^\/beta(\/|$)/.test(path)) return "app";
  if (/^\/(site\/)?comecar(\/|$)/.test(path)) return "quiz";
  return "site";
}

async function main() {
  const tk = await token();
  const res = await api(tk, "batchRunReports", {
    requests: [
      { // 0: totais
        dateRanges: [
          { startDate: "today", endDate: "today", name: "hoje" },
          { startDate: "yesterday", endDate: "yesterday", name: "ontem" },
          R7, R30,
        ],
        metrics: [{ name: "activeUsers" }, { name: "sessions" }, { name: "newUsers" }],
      },
      { // 1: por dia
        dateRanges: [{ startDate: "29daysAgo", endDate: "today" }],
        dimensions: [{ name: "date" }],
        metrics: [{ name: "activeUsers" }, { name: "sessions" }],
        orderBys: [{ dimension: { dimensionName: "date" } }],
      },
      { // 2: origem
        dateRanges: [R7, R30],
        dimensions: [{ name: "sessionDefaultChannelGroup" }],
        metrics: [{ name: "sessions" }],
      },
      { // 3: funil
        dateRanges: [R7, R30],
        dimensions: [{ name: "eventName" }],
        metrics: [{ name: "activeUsers" }, { name: "eventCount" }],
        dimensionFilter: { filter: { fieldName: "eventName", inListFilter: { values: FUNIL } } },
      },
      { // 4: site x quiz x app
        dateRanges: [R7, R30],
        dimensions: [{ name: "pagePath" }],
        metrics: [{ name: "activeUsers" }],
        limit: 200,
      },
    ],
  });
  const [tot, dia, orig, fun, pag] = res.reports;

  const totais = {};
  for (const row of tot.rows || []) {
    const [u, s, n] = row.metricValues.map((m) => num(m.value));
    totais[row.dimensionValues[0].value] = { pessoas: u, visitas: s, novas: n };
  }

  // completa os 30 dias (dia sem visita = 0)
  const mapa = {};
  for (const row of dia.rows || []) mapa[row.dimensionValues[0].value] = row.metricValues.map((m) => num(m.value));
  const porDia = [];
  const hoje = new Date();
  for (let i = 29; i >= 0; i--) {
    const d = new Date(hoje.getTime() - i * 86400000);
    const k = d.toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }).replace(/-/g, "");
    const v = mapa[k] || [0, 0];
    porDia.push({ data: `${k.slice(0, 4)}-${k.slice(4, 6)}-${k.slice(6)}`, pessoas: v[0], visitas: v[1] });
  }

  const origem = {};
  for (const [faixa, linhas] of Object.entries(porFaixa(orig, 0))) {
    origem[faixa] = Object.entries(linhas)
      .map(([k, v]) => ({ nome: CANAL[k] || k, visitas: v[0] }))
      .sort((a, b) => b.visitas - a.visitas);
  }

  const funil = {};
  for (const [faixa, linhas] of Object.entries(porFaixa(fun, 0))) {
    funil[faixa] = FUNIL.map((ev) => ({ evento: ev, pessoas: (linhas[ev] || [0])[0], vezes: (linhas[ev] || [0, 0])[1] }));
  }

  const areas = {};
  for (const [faixa, linhas] of Object.entries(porFaixa(pag, 0))) {
    const a = { site: 0, quiz: 0, app: 0 };
    for (const [path, v] of Object.entries(linhas)) a[area(path)] += v[0];
    areas[faixa] = a;
  }

  let agora = 0;
  try {
    const rt = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${PROPERTY}:runRealtimeReport`, {
      method: "POST", headers: { authorization: "Bearer " + tk, "content-type": "application/json" },
      body: JSON.stringify({ metrics: [{ name: "activeUsers" }] }),
    }).then((r) => r.json());
    agora = num(rt.rows && rt.rows[0] && rt.rows[0].metricValues[0].value);
  } catch (_) { /* tempo real é bônus */ }

  const dados = { geradoEm: new Date().toISOString(), agora, totais, porDia, origem, funil, areas };

  // criptografa (o repositório é público): PBKDF2 + AES-GCM, igual ao que a página faz no navegador
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const chave = crypto.pbkdf2Sync(SENHA, salt, 200000, 32, "sha256");
  const c = crypto.createCipheriv("aes-256-gcm", chave, iv);
  const ct = Buffer.concat([c.update(JSON.stringify(dados), "utf8"), c.final(), c.getAuthTag()]);
  fs.writeFileSync(OUT, JSON.stringify({ v: 1, salt: salt.toString("base64"), iv: iv.toString("base64"), dados: ct.toString("base64") }));

  // sem números no log: o repositório é público
  console.log("Painel atualizado.");
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, "### Painel atualizado\nAbrir: https://mamei.com.br/painel/\n");
  }
}

main().catch((e) => falha(e.stack || String(e)));
