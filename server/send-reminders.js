/*
 * Enviador de lembretes push — versão GitHub Actions (reserva).
 * O envio principal é a Cloud Function "lembretes" (functions/index.js), que roda
 * a cada 15 min pelo Cloud Scheduler. O cron do GitHub só roda 2-3x por dia,
 * então aqui é só uma rede de segurança. A lógica fica em functions/reminders.js.
 *
 * Segredos (env): FIREBASE_SERVICE_ACCOUNT (JSON), VAPID_PRIVATE, VAPID_SUBJECT.
 */
const admin = require("firebase-admin");
const webpush = require("web-push");
const { runReminders, VAPID_PUBLIC, VAPID_SUBJECT } = require("../functions/reminders");

const VAPID_PRIVATE = process.env.VAPID_PRIVATE;
const SUBJECT = process.env.VAPID_SUBJECT || VAPID_SUBJECT;

if (!VAPID_PRIVATE) { console.error("Faltou o segredo VAPID_PRIVATE."); process.exit(1); }
if (!process.env.FIREBASE_SERVICE_ACCOUNT) { console.error("Faltou o segredo FIREBASE_SERVICE_ACCOUNT."); process.exit(1); }

webpush.setVapidDetails(SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE);
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });

runReminders(admin.firestore(), webpush).catch((e) => { console.error(e); process.exit(1); });
