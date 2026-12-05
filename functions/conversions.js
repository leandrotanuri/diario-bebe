/*
 * Conversão de compra pelo servidor: GA4 (Measurement Protocol) + Meta (Conversions API).
 *
 * O pagamento acontece no Mercado Pago, fora do site, então o navegador não vê a
 * compra. Quando um pagamento é aprovado (functions/index.js ou server/billing.js),
 * a gente lê families/{fid}/meta/attribution (ids de cookie que o app guardou,
 * respeitando o banner de cookies) e manda:
 *   - GA4:  evento "purchase"  (só se a pessoa aceitou "Medição")
 *   - Meta: evento "Purchase"  (só se aceitou "Marketing")
 * E-mail/WhatsApp só vão como hash SHA-256 (já chegam assim do navegador).
 *
 * Env (GitHub Secrets → Actions e → functions/.env no deploy):
 *   GA4_MEASUREMENT_ID (G-XXXX), GA4_API_SECRET,
 *   META_PIXEL_ID, META_CAPI_TOKEN, META_TEST_EVENT_CODE (opcional, pra testar)
 * Sem as variáveis, não faz nada. Nunca lança erro (não pode travar a liberação).
 */
const crypto = require("crypto");

const META_API = "https://graph.facebook.com/v25.0";
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

function purchaseData(pay) {
  const value = Number(pay.transaction_amount) || 0;
  const plan = pay.plano || (value > 140 ? "parcelado" : "vista");
  return {
    id: String(pay.id),
    value,
    plan,
    method: pay.payment_type_id || "",
    time: Math.floor((Date.parse(pay.date_approved || pay.date_created) || Date.now()) / 1000),
  };
}

const itemId = (plan) => (plan === "mensal" ? "mamei-mensal" : "mamei-anual-" + plan);
const itemName = (plan) => (plan === "mensal" ? "Mamei mensal" : "Mamei 1 ano");

async function postJson(url, body) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const text = await r.text().catch(() => "");
  if (!r.ok) throw new Error(r.status + " " + text.slice(0, 300));
  return text;
}

async function sendGA4(env, fid, attr, p) {
  if (!env.GA4_MEASUREMENT_ID || !env.GA4_API_SECRET) return "ga4: sem config";
  if (!attr.consent || !attr.consent.a) return "ga4: sem consentimento";
  if (!attr.ga_cid) return "ga4: sem client_id";
  const params = {
    transaction_id: p.id, value: p.value, currency: "BRL", payment_type: p.method,
    items: [{ item_id: itemId(p.plan), item_name: itemName(p.plan), item_variant: p.plan, price: p.value, quantity: 1 }],
    engagement_time_msec: 1,
  };
  if (attr.ga_sid) params.session_id = attr.ga_sid;
  const url = "https://www.google-analytics.com/mp/collect?measurement_id=" + encodeURIComponent(env.GA4_MEASUREMENT_ID)
    + "&api_secret=" + encodeURIComponent(env.GA4_API_SECRET);
  await postJson(url, { client_id: attr.ga_cid, events: [{ name: "purchase", params }] });
  return "ga4: ok";
}

async function sendMeta(env, fid, attr, p) {
  if (!env.META_PIXEL_ID || !env.META_CAPI_TOKEN) return "meta: sem config";
  if (!attr.consent || !attr.consent.m) return "meta: sem consentimento";
  const user = { external_id: [sha("mamei:" + fid)], country: [sha("br")] };
  if (attr.ua) user.client_user_agent = attr.ua;
  if (attr.fbp) user.fbp = attr.fbp;
  if (attr.fbc) user.fbc = attr.fbc;
  if (/^[a-f0-9]{64}$/.test(attr.em || "")) user.em = [attr.em];
  if (/^[a-f0-9]{64}$/.test(attr.ph || "")) user.ph = [attr.ph];
  const body = {
    data: [{
      event_name: "Purchase",
      event_time: Math.max(p.time, Math.floor(Date.now() / 1000) - 6 * 86400), // Meta aceita até 7 dias
      event_id: "purchase-" + p.id,
      action_source: "website",
      event_source_url: "https://mamei.com.br/app/",
      user_data: user,
      custom_data: { currency: "BRL", value: p.value, order_id: p.id, content_name: itemName(p.plan), content_ids: [itemId(p.plan)], content_type: "product" },
    }],
  };
  if (env.META_TEST_EVENT_CODE) body.test_event_code = env.META_TEST_EVENT_CODE;
  await postJson(META_API + "/" + encodeURIComponent(env.META_PIXEL_ID) + "/events?access_token=" + encodeURIComponent(env.META_CAPI_TOKEN), body);
  return "meta: ok";
}

// db: Firestore do firebase-admin; pay: pagamento do Mercado Pago (já aprovado e aplicado)
async function sendPurchase(db, fid, pay, env = process.env) {
  try {
    const snap = await db.doc(`families/${fid}/meta/attribution`).get();
    const attr = snap.exists ? snap.data() || {} : {};
    const p = purchaseData(pay);
    const out = await Promise.all([
      sendGA4(env, fid, attr, p).catch((e) => "ga4: erro " + e.message),
      sendMeta(env, fid, attr, p).catch((e) => "meta: erro " + e.message),
    ]);
    console.log("conversão", fid, p.id, out.join(" | "));
    return out;
  } catch (e) {
    console.warn("conversão", fid, e.message);
    return ["erro " + e.message];
  }
}

module.exports = { sendPurchase, _purchaseData: purchaseData };
