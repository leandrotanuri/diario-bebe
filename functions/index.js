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
 * Deploy: .github/workflows/deploy-functions.yml (token vem do segredo MP_ACCESS_TOKEN).
 */
const functions = require("firebase-functions/v1");
const admin = require("firebase-admin");
const { sendPurchase } = require("./conversions");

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

exports._applyPayment = applyPayment; // usado só nos testes
