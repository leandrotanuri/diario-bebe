/*
 * Assinaturas do Mamei (Mercado Pago) — roda no GitHub Actions a cada ~15 min.
 *
 * 1. Pra cada família com teste grátis (families/{fid}/billing/status) que ainda
 *    não tem link de pagamento, cria 2 links do Checkout Pro:
 *      - vista:     R$ 129,00 (Pix ou cartão em 1x)
 *      - parcelado: R$ 154,80 no cartão, até 12x (12x de R$ 12,90)
 *    O external_reference de cada link é o id da família.
 * 2. Busca os pagamentos aprovados dos últimos dias e marca a família como paga
 *    por 1 ano (plan: "pago", paidUntil).
 *
 * 3. Assinaturas mensais (functions/subs.js): confere cada uma no MP, caso
 *    algum aviso do webhook tenha se perdido.
 *
 * 0. Famílias que já usavam o app antes da assinatura viram "fundador" (grátis).
 *
 * Segredos (env): FIREBASE_SERVICE_ACCOUNT (JSON), MP_ACCESS_TOKEN.
 * Medição da compra (opcional): GA4_MEASUREMENT_ID, GA4_API_SECRET, META_PIXEL_ID,
 * META_CAPI_TOKEN (ver functions/conversions.js).
 * Sem MP_ACCESS_TOKEN o script só avisa e sai (não quebra os lembretes).
 */
const admin = require("firebase-admin");
const { sendPurchase } = require("../functions/conversions");
const subs = require("../functions/subs");

const TOKEN = process.env.MP_ACCESS_TOKEN;
const SITE = process.env.APP_URL || "https://mamei.com.br/app/";
const DRY = process.env.DRY_RUN === "1";

const PLANS = {
  vista: { title: "Mamei · 1 ano", price: 129.0, installments: 1, excludeTypes: ["ticket"] },
  parcelado: { title: "Mamei · 1 ano (12x)", price: 154.8, installments: 12, excludeTypes: ["ticket", "bank_transfer"] },
};
const YEAR = 365 * 86400000;
// aviso instantâneo (functions/index.js). O robô aqui continua conferindo a cada 15 min.
const WEBHOOK = process.env.MP_WEBHOOK_URL || "https://southamerica-east1-diario-bebe-b561d.cloudfunctions.net/mpWebhook?source_news=webhooks";

async function mp(path, opts = {}) {
  const r = await fetch("https://api.mercadopago.com" + path, {
    ...opts,
    headers: { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json", ...(opts.headers || {}) },
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Mercado Pago ${r.status} em ${path}: ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

function backUrl(fid) { return SITE + "?pago=1&f=" + encodeURIComponent(fid); }

async function createPreference(fid, key) {
  const p = PLANS[key];
  const body = {
    items: [{ id: "mamei-anual-" + key, title: p.title, quantity: 1, unit_price: p.price, currency_id: "BRL" }],
    external_reference: fid,
    metadata: { fid, plano: key },
    payment_methods: {
      installments: p.installments,
      default_installments: p.installments,
      excluded_payment_types: p.excludeTypes.map((id) => ({ id })),
    },
    back_urls: { success: backUrl(fid), pending: backUrl(fid), failure: backUrl(fid) },
    auto_return: "approved",
    notification_url: WEBHOOK,
    statement_descriptor: "MAMEI",
  };
  if (DRY) return { init_point: "https://example.invalid/" + key + "/" + fid };
  return mp("/checkout/preferences", { method: "POST", body: JSON.stringify(body) });
}

async function main() {
  if (!TOKEN) { console.log("MP_ACCESS_TOKEN não configurado: pulando assinaturas."); return; }
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) { console.error("Faltou o segredo FIREBASE_SERVICE_ACCOUNT."); process.exit(1); }
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
  const db = admin.firestore();

  const snap = await db.collectionGroup("billing").get();
  const byFid = new Map();
  snap.forEach((d) => { if (d.id === "status") byFid.set(d.ref.parent.parent.id, d); });
  console.log(`famílias com assinatura/teste: ${byFid.size}`);

  // 0. quem já usava o Mamei antes da assinatura fica grátis pra sempre ("fundador"):
  //    o app cria o trialStart na primeira vez que abre a versão nova, então
  //    qualquer registro anterior a ele (com 1h de folga) é de família antiga.
  let founders = 0;
  for (const [fid, d] of byFid) {
    const b = d.data() || {};
    if (b.plan || b.founderChecked || !b.trialStart) continue;
    const start = b.trialStart.toMillis();
    const old = await db.collection(`families/${fid}/events`).where("ts", "<", start - 3600000).limit(1).get();
    const patch = { founderChecked: true };
    if (!old.empty) { patch.plan = "fundador"; founders++; }
    await d.ref.set(patch, { merge: true });
    if (patch.plan) byFid.set(fid, await d.ref.get());
  }
  console.log(`famílias fundadoras marcadas: ${founders}`);

  // 1. links de pagamento
  let created = 0;
  for (const [fid, d] of byFid) {
    const b = d.data() || {};
    if (b.plan === "vitalicio" || b.plan === "fundador" || (b.checkout && b.checkout.vista && b.checkout.parcelado)) continue;
    try {
      const vista = await createPreference(fid, "vista");
      const parcelado = await createPreference(fid, "parcelado");
      await d.ref.set({ checkout: { vista: vista.init_point, parcelado: parcelado.init_point, at: Date.now() } }, { merge: true });
      created++;
    } catch (e) { console.warn("link", fid, e.message); }
  }
  console.log(`links criados: ${created}`);

  // 2. pagamentos aprovados (últimos 5 dias)
  const q = new URLSearchParams({
    sort: "date_created", criteria: "desc", range: "date_created",
    begin_date: "NOW-5DAYS", end_date: "NOW", status: "approved", limit: "100",
  });
  let paid = 0;
  for (let offset = 0; offset < 1000; offset += 100) {
    q.set("offset", String(offset));
    const res = DRY ? { results: [] } : await mp("/v1/payments/search?" + q.toString());
    const list = res.results || [];
    for (const pay of list) {
      const fid = pay.external_reference;
      const d = fid && byFid.get(fid);
      if (!d) continue;
      if (!(Number(pay.transaction_amount) >= 129)) continue; // cobrança mensal (R$ 12,90) é tratada no passo 3
      const b = d.data() || {};
      if (b.paymentId === pay.id || b.plan === "vitalicio" || b.plan === "fundador") continue;
      const approved = Date.parse(pay.date_approved || pay.date_created) || Date.now();
      const base = b.plan === "pago" && b.paidUntil > approved ? b.paidUntil : approved;
      await d.ref.set({
        plan: "pago", paidUntil: base + YEAR, paymentId: pay.id,
        paidAmount: pay.transaction_amount, paidMethod: pay.payment_type_id || "", paidAt: approved,
        checkout: admin.firestore.FieldValue.delete(), // gera links novos pra renovação daqui a 1 ano
      }, { merge: true });
      paid++;
      if (!DRY) await sendPurchase(db, fid, pay); // GA4 + Meta, caso o aviso instantâneo tenha se perdido
    }
    if (list.length < 100) break;
  }
  console.log(`pagamentos confirmados agora: ${paid}`);

  // 3. assinaturas mensais
  const mpSub = subs.makeMp(TOKEN); // não chamar de "mp": sombreia a função mp() lá em cima e quebra o passo 2
  let synced = 0;
  for (const [fid, d] of byFid) {
    const b = d.data() || {};
    if (!b.subId || DRY) continue;
    // canceladas e já vencidas não mudam mais
    if (b.subStatus === "cancelled" && !(b.paidUntil > Date.now())) continue;
    try { console.log("assinatura", fid, await subs.syncSub(db, mpSub, b.subId)); synced++; }
    catch (e) { console.warn("assinatura", fid, e.message); }
  }
  console.log(`assinaturas conferidas: ${synced}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
