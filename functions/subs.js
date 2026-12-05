/*
 * Assinatura mensal (Assinaturas do Mercado Pago, "preapproval" sem plano).
 *
 * R$ 12,90/mês no cartão, cancela quando quiser. A 1ª cobrança é no fim dos 7 dias
 * grátis do app (start_date). Cada cobrança aprovada libera mais 1 mês (+3 dias de
 * folga pras novas tentativas do MP). Cancelou: usa até o fim do mês já pago.
 *
 * families/{fid}/billing/status ganha:
 *   plan: "mensal", subId, subStatus (authorized|paused|cancelled|pending),
 *   subNext (ms da próxima cobrança), subCharges (cobranças feitas), paidUntil.
 *
 * Usado pela Cloud Function (functions/index.js) e pelo robô (server/billing.js).
 */
const { sendPurchase } = require("./conversions");

const MONTHLY = 12.9;
const DAY = 86400000;
const GRACE = 3 * DAY;
const TRIAL_DAYS = 7;

function addMonth(ms) { const d = new Date(ms); d.setMonth(d.getMonth() + 1); return d.getTime(); }
const ts = (s) => { const t = Date.parse(s || ""); return Number.isFinite(t) ? t : 0; };

// mp(path, opts) → JSON (lança erro se não for 2xx)
function makeMp(token) {
  return async function mp(path, opts = {}) {
    const r = await fetch("https://api.mercadopago.com" + path, {
      ...opts,
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", ...(opts.headers || {}) },
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(`Mercado Pago ${r.status} em ${path}: ${JSON.stringify(body).slice(0, 300)}`); e.status = r.status; e.body = body; throw e; }
    return body;
  };
}

// Calcula o que gravar na família a partir da assinatura do MP.
function subPatch(pre, prev) {
  prev = prev || {};
  const sum = pre.summarized || {};
  const charges = Number(sum.charged_quantity) || 0;
  const lastCharge = ts(sum.last_charged_date);
  const start = ts(pre.auto_recurring && pre.auto_recurring.start_date) || ts(pre.date_created);
  let until;
  if (charges > 0 && lastCharge) until = addMonth(lastCharge) + GRACE;
  else if (pre.status === "authorized") until = start + GRACE; // ainda no teste: vale até a 1ª cobrança
  else until = 0; // cancelou antes da 1ª cobrança: volta pro teste/paywall normal
  // nunca encurta um período já pago (ex.: anual antigo)
  const keep = prev.plan === "pago" && prev.paidUntil > until ? prev.paidUntil : 0;
  return {
    plan: keep ? "pago" : "mensal",
    paidUntil: Math.max(until, keep),
    subId: String(pre.id),
    subStatus: pre.status || "",
    subNext: pre.status === "authorized" ? ts(pre.next_payment_date) || start : 0,
    subCharges: charges,
    subLastAmount: Number(sum.last_charged_amount) || 0,
  };
}

// Lê a assinatura no MP e atualiza a família. Manda purchase a cada cobrança nova.
async function syncSub(db, mp, preId) {
  const pre = await mp("/preapproval/" + encodeURIComponent(preId));
  const fid = String(pre.external_reference || "");
  if (!/^[\w-]{6,64}$/.test(fid)) return "sem família";
  const ref = db.doc(`families/${fid}/billing/status`);
  const snap = await ref.get();
  if (!snap.exists) return "família sem cadastro";
  const prev = snap.data() || {};
  if (prev.plan === "vitalicio" || prev.plan === "fundador") return "plano " + prev.plan;
  if (prev.subId && String(prev.subId) !== String(pre.id) && prev.subStatus === "authorized" && pre.status !== "authorized") return "assinatura antiga";
  const patch = subPatch(pre, prev);
  await ref.set(patch, { merge: true });
  const before = String(prev.subId) === String(pre.id) ? Number(prev.subCharges) || 0 : 0;
  if (patch.subCharges > before) {
    const sum = pre.summarized || {};
    await sendPurchase(db, fid, {
      id: pre.id + "-" + patch.subCharges, transaction_amount: Number(sum.last_charged_amount) || MONTHLY,
      date_approved: sum.last_charged_date, payment_type_id: "credit_card", plano: "mensal",
    });
  }
  return `${patch.subStatus} cobranças=${patch.subCharges} até=${new Date(patch.paidUntil).toISOString().slice(0, 10)}`;
}

// id de cobrança recorrente (webhook subscription_authorized_payment) → id da assinatura
async function preIdFromCharge(mp, chargeId) {
  const a = await mp("/authorized_payments/" + encodeURIComponent(chargeId));
  return a.preapproval_id || (a.preapproval && a.preapproval.id) || "";
}

// Cria a assinatura com o cartão tokenizado pelo Card Payment Brick.
function buildSub(fid, form, trialStartMs, now = Date.now()) {
  form = form || {};
  if (!/^[\w-]{6,64}$/.test(fid)) return { erro: "família inválida" };
  const email = String((form.payer && form.payer.email) || "").trim().slice(0, 120);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { erro: "e-mail inválido" };
  if (!form.token) return { erro: "cartão não tokenizado" };
  const ar = { frequency: 1, frequency_type: "months", transaction_amount: MONTHLY, currency_id: "BRL" };
  const trialEnd = trialStartMs ? trialStartMs + TRIAL_DAYS * DAY : 0;
  if (trialEnd > now + 3600000) ar.start_date = new Date(trialEnd).toISOString();
  return { body: {
    reason: "Mamei · assinatura mensal",
    external_reference: fid,
    payer_email: email,
    card_token_id: String(form.token).slice(0, 200),
    auto_recurring: ar,
    back_url: "https://mamei.com.br/app/",
    status: "authorized",
  } };
}

module.exports = { makeMp, syncSub, subPatch, preIdFromCharge, buildSub, MONTHLY };
