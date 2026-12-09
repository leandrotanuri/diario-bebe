/*
 * Copia os contatos do quiz (Firestore: leads) pra planilha privada da Lele.
 * Roda no GitHub Actions junto com o painel (de hora em hora).
 * A planilha é compartilhada só com a conta de serviço do Firebase;
 * nenhum dado pessoal aparece no log (o repositório é público).
 *
 * Sem dependências: Node 20 (crypto + fetch).
 * Segredos (env): FIREBASE_SERVICE_ACCOUNT. Opcional: LEADS_PLANILHA_ID.
 */
const crypto = require("crypto");

const PLANILHA = process.env.LEADS_PLANILHA_ID || "1FAbvK7JqxQ_c5VFqO7cWqbiVnMQZAhM7JUXZih0yFrI";
function falha(msg) { console.log("::error::" + msg); process.exit(1); }
if (!process.env.FIREBASE_SERVICE_ACCOUNT) falha("Faltou o segredo FIREBASE_SERVICE_ACCOUNT.");
const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);

const b64url = (b) => Buffer.from(b).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
async function token(scope) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({ iss: sa.client_email, scope, aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const sig = b64url(crypto.createSign("RSA-SHA256").update(head + "." + body).sign(sa.private_key));
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: head + "." + body + "." + sig }),
  });
  const j = await r.json();
  if (!j.access_token) falha("Não consegui entrar no Google com a conta de serviço.");
  return j.access_token;
}

// valor do Firestore REST -> JS
function val(v) {
  if (!v) return "";
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("nullValue" in v) return "";
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(val);
  if ("mapValue" in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, val(x)]));
  return "";
}

const dataHora = (iso) => iso ? new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }) : "";
const simNao = (b) => (b ? "sim" : "não");

async function main() {
  const tk = await token("https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/spreadsheets");

  // 1) lê todos os leads
  const leads = [];
  let pageToken = "";
  do {
    const url = `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/leads?pageSize=300` + (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : "");
    const r = await fetch(url, { headers: { authorization: "Bearer " + tk } });
    const j = await r.json();
    if (!r.ok) falha("Erro lendo os contatos no Firestore: " + ((j.error && j.error.message) || r.status));
    for (const d of j.documents || []) {
      const f = Object.fromEntries(Object.entries(d.fields || {}).map(([k, x]) => [k, val(x)]));
      f._criado = f.criadoEm || d.createTime;
      leads.push(f);
    }
    pageToken = j.nextPageToken || "";
  } while (pageToken);
  leads.sort((a, b) => String(b._criado).localeCompare(String(a._criado)));

  // 2) monta as linhas (mais novo em cima)
  const agora = dataHora(new Date().toISOString());
  const cab = ["Atualizado em", "Data", "Nome", "E-mail", "WhatsApp", "Chamar no WhatsApp", "Papel", "Bebê", "Já nasceu?", "Data do bebê",
    "Objetivo", "Desafios", "Aceita marketing?", "Origem"];
  const linhas = leads.map((l, i) => {
    const wa = String(l.whatsapp || "").replace(/\D/g, "");
    const waLink = wa ? "https://wa.me/" + (wa.length <= 11 ? "55" + wa : wa) : "";
    const o = l.origem && typeof l.origem === "object" ? l.origem : {};
    const origem = [o.utm_source, o.utm_medium, o.utm_campaign, o.ref].filter(Boolean).join(" / ") || "direto";
    return [i === 0 ? agora : "", dataHora(l._criado), l.nome || "", l.email || "", wa, waLink, l.papel || "", l.bebeNome || "",
      simNao(l.nasceu), l.dataBebe || "", l.objetivo || "", [].concat(l.desafios || []).join(", "), simNao(l.marketing), origem];
  });
  if (!linhas.length) linhas.push([agora, "(ainda sem contatos)"]);

  // 3) escreve na planilha (limpa e regrava tudo)
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${PLANILHA}/values`;
  const H = { authorization: "Bearer " + tk, "content-type": "application/json" };
  const c = await fetch(`${base}/A1:Z100000:clear`, { method: "POST", headers: H });
  if (!c.ok) {
    const j = await c.json().catch(() => ({}));
    const msg = (j.error && j.error.message) || String(c.status);
    if (/has not been used|is disabled|SERVICE_DISABLED/i.test(msg)) {
      falha(`Falta ligar a "Google Sheets API": https://console.cloud.google.com/apis/library/sheets.googleapis.com?project=${sa.project_id} → Ativar. Depois rode de novo.`);
    }
    if (c.status === 403 || c.status === 404) falha(`A planilha não está compartilhada com ${sa.client_email} como Editor.`);
    falha("Erro na planilha: " + msg);
  }
  const u = await fetch(`${base}/A1?valueInputOption=RAW`, {
    method: "PUT", headers: H, body: JSON.stringify({ values: [cab, ...linhas] }),
  });
  if (!u.ok) falha("Erro gravando na planilha: " + u.status);
  console.log("Planilha de contatos atualizada."); // sem números nem dados pessoais no log
}

main().catch((e) => falha("Falhou ao atualizar a planilha de contatos: " + String(e && e.message).slice(0, 200)));
