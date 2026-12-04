# Medição do Mamei (GTM + GA4 + Meta)

## Funil e eventos

| Etapa | Evento no dataLayer | GA4 | Meta | Onde dispara |
|---|---|---|---|---|
| Visita | (page_view automático) | page_view | PageView | todas as páginas |
| Clique no CTA do site | `cta_click` (`cta_location`, `cta_text`, `cta_destination`) | cta_click | – | `index.html` |
| Começou o quiz | `quiz_start` | quiz_start | QuizStart (custom) | `comecar/` |
| Etapa do quiz | `quiz_step` (`step_id`, `step_number`) | quiz_step | – | `comecar/` |
| **Lead** | `generate_lead` (`papel`, `objetivo`, `marketing_optin`, `user_data.em/ph` em hash) | generate_lead | Lead (+ correspondência avançada) | `comecar/`, tela "Montando o diário" |
| Abriu o app pelo quiz | `open_app` | open_app | – | `comecar/` |
| **Início do teste** | `start_trial` | start_trial | StartTrial | `app/`, 1ª vez que o diário é criado |
| Viu o paywall | `paywall_view` (`reason`) | paywall_view | ViewContent | `app/` |
| Clicou em assinar | `begin_checkout` (`plan`, `value`, `currency`) | begin_checkout | InitiateCheckout | `app/` |
| Voltou do Mercado Pago | `checkout_return` (`status`) | checkout_return | – | `app/` |
| **Compra** | – (servidor) | purchase (Measurement Protocol) | Purchase (Conversions API) | `functions/conversions.js` |

A compra é medida **só no servidor**, quando o Mercado Pago confirma (webhook ou robô de 15 min). Não tem Purchase no navegador, então não tem duplicidade. `event_id` da Meta = `purchase-<id do pagamento>`, `transaction_id` do GA4 = id do pagamento.

Pra ligar a compra à visita, o app guarda em `families/{fid}/meta/attribution`: `_ga` (client_id), sessão do GA4, `_fbp`, `_fbc`, user agent e o hash do e-mail/WhatsApp do quiz. Cada campo só é salvo se a pessoa aceitou a categoria certa no banner.

## Consentimento (LGPD)

- `/analytics.js` liga o Consent Mode v2 com tudo negado, mostra o banner (Aceitar / Só essenciais / Personalizar) e só depois carrega o que foi aceito.
- Medição = `analytics_storage`. Marketing = `ad_storage`, `ad_user_data`, `ad_personalization`.
- Tags da Meta no GTM exigem `ad_storage`. O GA4 roda no modo avançado (sem consentimento manda só sinais sem cookie).
- Preferências: rodapé do site ("Cookies"), política de privacidade e aba Família do app.

## Passo a passo pra ligar

1. **GTM**: Admin → Importar container → arquivo `docs/gtm-mamei.json` → workspace atual → **Mesclar** (renomear conflitos).
   Depois troque as variáveis `Const - GA4 ID` e `Const - Meta Pixel ID`, teste no Preview e publique.
2. **Site**: troque `GTM_ID` no topo de `analytics.js`.
3. **GitHub → Settings → Secrets and variables → Actions → New repository secret**:
   - `GA4_MEASUREMENT_ID` (G-XXXX) e `GA4_API_SECRET` (GA4 → Admin → Fluxos de dados → seu fluxo web → Chaves secretas da API Measurement Protocol → Criar)
   - `META_PIXEL_ID` e `META_CAPI_TOKEN` (Gerenciador de Eventos → seu pixel → Configurações → API de Conversões → Gerar token de acesso)
   - opcional `META_TEST_EVENT_CODE` (aba "Testar eventos"), só enquanto estiver testando
4. **Actions → "Publicar aviso do Mercado Pago" → Run workflow**, pra função receber as chaves novas.
5. **GA4**: marcar como evento principal `generate_lead`, `start_trial` e `purchase`; criar dimensões personalizadas (escopo evento) pra `cta_location`, `step_id`, `plan`, `papel`, `objetivo`, `from`.
6. **Meta**: no Gerenciador de Eventos, conferir Lead, StartTrial, InitiateCheckout e Purchase (servidor).
