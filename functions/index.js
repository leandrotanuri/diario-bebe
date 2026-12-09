/*
 * Aviso instantâneo do Mercado Pago (webhook) — Cloud Function do Firebase.
 *
 * O link de pagamento (criado pelo server/billing.js) manda o Mercado Pago avisar
 * esta URL assim que um pagamento muda de status. A função busca o pagamento na
 * API do MP com o nosso token (então um aviso falso não libera nada) e, se estiver
 * aprovado, marca a família como paga por 1 ano. O app escuta o documento e
 * libera na hora, mesmo que a pessoa feche a tela do Pix sem voltar.
 *
 * O robô do GitHub Actions (billing.js) continua conferindo a cada 15 min, como
 * rede de segurança caso algum aviso se perca.
 *
 * URL: https://southamerica-east1-diario-bebe-b561d.cloudfunctions.net/mpWebhook
 *
 * mpPagar: checkout transparente (Payment Brick dentro do app). O app manda o
 * cartão já tokenizado pelo Brick (ou o pedido de Pix); aqui o preço é fixado
 * pelo plano (o app não escolhe valor) e o pagamento é criado no MP. Se o cartão
 * aprova na hora, a família já é liberada aqui mesmo; o Pix libera pelo webhook.
 * Deploy: .github/workflows/deploy-functions.yml (token vem do segredo MP_ACCESS_TOKEN).
 */
const functions = require("firebase-functions/v1");
const admin = require("firebase-admin");
const { sendPurchase } = require("./conversions");
const subs = require("./subs");

admin.initializeApp();
const db = admin.firestore();
const YEAR = 365 * 86400000;
const MIN_AMOUNT = 129; // menor preço do plano (à vista)

async function getPayment(id) {
  const r = await fetch("https://api.mercadopago.com/v1/payments/" + encodeURIComponent(id), {
    headers: { Authorization: "Bearer " + process.env.MP_ACCESS_TOKEN },
  });
  if (!r.ok) throw new Error("Mercado Pago " + r.status + " ao buscar pagamento " + id);
  return r.json();
}

// Marca a família como paga. Devolve o motivo quando não faz nada.
async function applyPayment(pay) {
  if (pay.status !== "approved") return "status " + pay.status;
  const fid = String(pay.external_reference || "");
  if (!/^[\w-]{6,64}$/.test(fid)) return "sem família";
  if (!(Number(pay.transaction_amount) >= MIN_AMOUNT)) return "valor " + pay.transaction_amount;
  const ref = db.doc(`families/${fid}/billing/status`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return "família sem cadastro de teste";
    const b = snap.data() || {};
    if (b.paymentId === pay.id) return "já contado";
    if (b.plan === "vitalicio" || b.plan === "fundador") return "plano " + b.plan;
    const approved = Date.parse(pay.date_approved || pay.date_created) || Date.now();
    const base = b.plan === "pago" && b.paidUntil > approved ? b.paidUntil : approved;
    tx.set(ref, {
      plan: "pago", paidUntil: base + YEAR, paymentId: pay.id,
      paidAmount: pay.transaction_amount, paidMethod: pay.payment_type_id || "", paidAt: approved,
      checkout: admin.firestore.FieldValue.delete(), // links novos pra renovação daqui a 1 ano
    }, { merge: true });
    return "liberado";
  });
}

exports.mpWebhook = functions
  .region("southamerica-east1")
  .runWith({ memory: "128MB", timeoutSeconds: 20, maxInstances: 5 })
  .https.onRequest(async (req, res) => {
    // Formato novo (webhooks): body { type: "payment", data: { id } }.
    // Formato antigo (IPN): ?topic=payment&id=123.
    const body = req.body || {};
    const type = body.type || req.query.type || req.query.topic;
    const id = (body.data && body.data.id) || req.query["data.id"] || req.query.id;
    if (id && /^(subscription_preapproval|preapproval|subscription_authorized_payment|authorized_payment)$/.test(String(type))) {
      // assinatura mensal: status mudou ou saiu uma cobrança recorrente
      try {
        const mp = subs.makeMp(process.env.MP_ACCESS_TOKEN);
        const preId = /authorized_payment/.test(type) ? await subs.preIdFromCharge(mp, id) : id;
        const result = preId ? await subs.syncSub(db, mp, preId) : "sem assinatura";
        console.log("assinatura", type, id, result);
        res.status(200).send(result);
      } catch (e) {
        console.error("assinatura", type, id, e.message);
        res.status(500).send("erro");
      }
      return;
    }
    if (type !== "payment" || !id) { res.status(200).send("ignorado"); return; }
    try {
      const pay = await getPayment(id);
      const result = await applyPayment(pay);
      console.log("pagamento", id, result);
      // GA4 + Meta (só quando acabou de liberar: o robô não manda de novo)
      if (result === "liberado") await sendPurchase(db, String(pay.external_reference), pay);
      res.status(200).send(result);
    } catch (e) {
      console.error("pagamento", id, e.message);
      res.status(500).send("erro"); // o MP tenta de novo mais tarde
    }
  });

// ---------- checkout transparente ----------
const crypto = require("crypto");
const PLANS = {
  vista: { title: "Mamei · 1 ano", price: 129.0, maxInstallments: 1, pix: true },
  parcelado: { title: "Mamei · 1 ano (12x)", price: 154.8, maxInstallments: 12, pix: false },
};
const WEBHOOK = "https://southamerica-east1-diario-bebe-b561d.cloudfunctions.net/mpWebhook?source_news=webhooks";
const ORIGINS = ["https://mamei.com.br", "https://www.mamei.com.br", "https://leandrotanuri.github.io", "http://localhost:8080", "http://127.0.0.1:8080"];
const clip = (v, n) => String(v == null ? "" : v).slice(0, n);

// Monta o corpo do POST /v1/payments. Devolve { erro } se o pedido não bate com o plano.
function buildPayment(fid, plano, f) {
  const P = PLANS[plano];
  if (!P) return { erro: "plano inválido" };
  if (!/^[\w-]{6,64}$/.test(fid)) return { erro: "família inválida" };
  f = f || {};
  const pm = clip(f.payment_method_id, 40);
  if (!pm) return { erro: "forma de pagamento faltando" };
  const pix = pm === "pix";
  if (pix && !P.pix) return { erro: "Pix só no plano à vista" };
  const fp = f.payer || {};
  const email = clip(fp.email, 120).trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { erro: "e-mail inválido" };
  const payer = { email };
  const idn = fp.identification || {};
  if (idn.number) payer.identification = { type: clip(idn.type || "CPF", 10), number: String(idn.number).replace(/\D/g, "").slice(0, 20) };
  if (fp.first_name) payer.first_name = clip(fp.first_name, 60);
  if (fp.last_name) payer.last_name = clip(fp.last_name, 60);
  const body = {
    transaction_amount: P.price,
    description: P.title,
    payment_method_id: pm,
    payer,
    external_reference: fid,
    metadata: { fid, plano, origem: "app" },
    notification_url: WEBHOOK,
    statement_descriptor: "MAMEI",
    additional_info: { items: [{ id: "mamei-anual-" + plano, title: P.title, quantity: 1, unit_price: P.price }] },
  };
  if (!pix) {
    const inst = Math.trunc(Number(f.installments) || 1);
    if (inst < 1 || inst > P.maxInstallments) return { erro: "parcelas inválidas" };
    if (!f.token) return { erro: "cartão não tokenizado" };
    body.token = clip(f.token, 200);
    body.installments = inst;
    if (f.issuer_id) body.issuer_id = clip(f.issuer_id, 20);
  }
  return { body };
}

function cors(req, res) {
  const o = req.get("origin") || "";
  if (ORIGINS.includes(o)) res.set("Access-Control-Allow-Origin", o);
  res.set("Vary", "Origin");
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.set("Access-Control-Max-Age", "3600");
}

exports.mpPagar = functions
  .region("southamerica-east1")
  .runWith({ memory: "256MB", timeoutSeconds: 30, maxInstances: 10 })
  .https.onRequest(async (req, res) => {
    if (!(await guard(req, res))) return; // só quem está logado no app (login anônimo do Firebase)

    const b = req.body || {};
    const fid = String(b.fid || "");
    const plano = String(b.plano || "");
    const built = buildPayment(fid, plano, b.form);
    if (built.erro) { res.status(400).json({ erro: built.erro }); return; }

    const snap = await db.doc(`families/${fid}/billing/status`).get();
    if (!snap.exists) { res.status(404).json({ erro: "família sem cadastro" }); return; }
    const st = snap.data() || {};
    if (st.plan === "vitalicio" || st.plan === "fundador") { res.status(409).json({ erro: "família já tem acesso" }); return; }
    if (st.plan === "pago" && st.paidUntil > Date.now() + 60 * 86400000) { res.status(409).json({ erro: "assinatura já ativa" }); return; }
    if (st.subStatus === "authorized") { res.status(409).json({ erro: "assinatura mensal ativa: cancele antes de trocar" }); return; }

    // a mesma chave numa nova tentativa (ex.: a rede caiu) não cobra duas vezes
    const key = /^[\w-]{16,64}$/.test(String(b.key || "")) ? String(b.key) : crypto.randomUUID();
    let pay;
    try {
      const r = await fetch("https://api.mercadopago.com/v1/payments", {
        method: "POST",
        headers: { Authorization: "Bearer " + process.env.MP_ACCESS_TOKEN, "Content-Type": "application/json", "X-Idempotency-Key": key },
        body: JSON.stringify(built.body),
      });
      pay = await r.json().catch(() => ({}));
      if (!r.ok) {
        console.warn("mpPagar", fid, r.status, JSON.stringify(pay).slice(0, 300));
        res.status(402).json({ erro: "recusado", detalhe: clip(pay.message, 200) });
        return;
      }
    } catch (e) {
      console.error("mpPagar", fid, e.message);
      res.status(502).json({ erro: "Mercado Pago fora do ar" });
      return;
    }

    let result = "";
    try {
      result = await applyPayment(pay);
      if (result === "liberado") await sendPurchase(db, fid, pay);
    } catch (e) { console.error("mpPagar liberar", fid, e.message); } // o webhook/robô liberam depois
    console.log("mpPagar", fid, plano, pay.id, pay.status, pay.status_detail, result);
    res.status(200).json({ id: pay.id, status: pay.status, status_detail: pay.status_detail || "", liberado: result === "liberado" });
  });

// login anônimo do Firebase + CORS; devolve false (e já respondeu) se não pode seguir
async function guard(req, res) {
  cors(req, res);
  if (req.method === "OPTIONS") { res.status(204).send(""); return false; }
  if (req.method !== "POST") { res.status(405).json({ erro: "método" }); return false; }
  const auth = String(req.get("authorization") || "").replace(/^Bearer\s+/i, "");
  try { await admin.auth().verifyIdToken(auth); } catch (e) { res.status(401).json({ erro: "sem login" }); return false; }
  return true;
}
const http = () => functions.region("southamerica-east1").runWith({ memory: "256MB", timeoutSeconds: 30, maxInstances: 10 }).https;

// Assinatura mensal: cria no MP com o cartão do Card Payment Brick.
exports.mpAssinar = http().onRequest(async (req, res) => {
  if (!(await guard(req, res))) return;
  const b = req.body || {};
  const fid = String(b.fid || "");
  if (!/^[\w-]{6,64}$/.test(fid)) { res.status(400).json({ erro: "família inválida" }); return; }
  const ref = db.doc(`families/${fid}/billing/status`);
  const snap = await ref.get();
  if (!snap.exists) { res.status(404).json({ erro: "família sem cadastro" }); return; }
  const st = snap.data() || {};
  if (st.plan === "vitalicio" || st.plan === "fundador") { res.status(409).json({ erro: "família já tem acesso" }); return; }
  if (st.subStatus === "authorized") { res.status(409).json({ erro: "assinatura já ativa" }); return; }
  if (st.plan === "pago" && st.paidUntil > Date.now() + 60 * 86400000) { res.status(409).json({ erro: "plano anual ativo" }); return; }
  const trialStart = st.trialStart && st.trialStart.toMillis ? st.trialStart.toMillis() : 0;
  const built = subs.buildSub(fid, b.form, trialStart);
  if (built.erro) { res.status(400).json({ erro: built.erro }); return; }
  const mp = subs.makeMp(process.env.MP_ACCESS_TOKEN);
  let pre;
  try {
    pre = await mp("/preapproval", { method: "POST", body: JSON.stringify(built.body) });
  } catch (e) {
    console.warn("mpAssinar", fid, e.message);
    res.status(e.status && e.status < 500 ? 402 : 502).json({ erro: "recusado", detalhe: String((e.body && e.body.message) || "").slice(0, 200) });
    return;
  }
  let result = "";
  try { result = await subs.syncSub(db, mp, pre.id); } catch (e) { console.error("mpAssinar sync", fid, e.message); }
  console.log("mpAssinar", fid, pre.id, pre.status, result);
  const after = (await ref.get()).data() || {};
  res.status(200).json({ id: pre.id, status: pre.status, next: after.subNext || 0 });
});

// Cancelar a assinatura mensal pelo app. Continua liberado até o fim do mês pago.
exports.mpCancelar = http().onRequest(async (req, res) => {
  if (!(await guard(req, res))) return;
  const fid = String((req.body || {}).fid || "");
  if (!/^[\w-]{6,64}$/.test(fid)) { res.status(400).json({ erro: "família inválida" }); return; }
  const snap = await db.doc(`families/${fid}/billing/status`).get();
  const st = (snap.exists && snap.data()) || {};
  if (!st.subId) { res.status(404).json({ erro: "sem assinatura" }); return; }
  const mp = subs.makeMp(process.env.MP_ACCESS_TOKEN);
  try {
    await mp("/preapproval/" + encodeURIComponent(st.subId), { method: "PUT", body: JSON.stringify({ status: "cancelled" }) });
    const result = await subs.syncSub(db, mp, st.subId);
    console.log("mpCancelar", fid, st.subId, result);
    const after = (await db.doc(`families/${fid}/billing/status`).get()).data() || {};
    res.status(200).json({ ok: true, paidUntil: after.paidUntil || 0 });
  } catch (e) {
    console.error("mpCancelar", fid, e.message);
    res.status(502).json({ erro: "não deu pra cancelar agora" });
  }
});

// Lembretes push (app fechado): a cada 15 min pelo Cloud Scheduler. O cron do
// GitHub Actions só rodava 2-3x por dia, então o aviso chegava com horas de atraso.
// Precisa do segredo VAPID_PRIVATE (vai no .env pelo deploy-functions.yml).
const webpush = require("web-push");
const { runReminders, VAPID_PUBLIC, VAPID_SUBJECT } = require("./reminders");
exports.lembretes = functions
  .region("southamerica-east1")
  .runWith({ memory: "256MB", timeoutSeconds: 120, maxInstances: 1 })
  .pubsub.schedule("every 15 minutes")
  .timeZone("America/Sao_Paulo")
  .onRun(async () => {
    if (!process.env.VAPID_PRIVATE) { console.error("Faltou VAPID_PRIVATE no deploy."); return null; }
    webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC, process.env.VAPID_PRIVATE);
    await runReminders(db, webpush);
    return null;
  });

exports._buildPayment = buildPayment; // usado só nos testes
exports._applyPayment = applyPayment; // usado só nos testes
