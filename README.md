# Diário do Bebê — PWA

App instalável pra registrar **mamadas, trocas (xixi/coco) e sono** do bebê com um toque.
Sincroniza em tempo real entre celulares via **Firebase Firestore**, funciona **offline**
(Service Worker + cache do Firestore) e é **instalável** na tela inicial (PWA).

Feito pra ser **seu** — hospedado no seu GitHub Pages, sem depender de conta Claude.

---

## Arquivos

| Arquivo | O quê |
|---|---|
| `index.html` | O app inteiro (UI + lógica). |
| `firebase-config.js` | **Você preenche** com as chaves do seu projeto Firebase. |
| `manifest.webmanifest` | Config do PWA (nome, ícones, cor). |
| `sw.js` | Service Worker (offline + instalável). |
| `icons/` | Ícones do app (já gerados). |

---

## Passo 1 — Criar o projeto no Firebase (~5 min)

1. Acesse **https://console.firebase.google.com** e clique **Adicionar projeto**.
   Nome: `diario-bebe` (ou o que quiser). Pode **desativar o Google Analytics** (não precisa).
2. No menu esquerdo → **Criar** → **Firestore Database** → **Criar banco de dados**.
   - Escolha o modo **Produção** (as regras a gente cola no Passo 3).
   - Local: `southamerica-east1` (São Paulo).
3. Menu esquerdo → **Criar** → **Authentication** → **Vamos começar** →
   aba **Sign-in method** → habilite **Anônimo** → Salvar.
4. Registrar o app web: clique na engrenagem ⚙️ (**Configurações do projeto**) →
   role até **Seus apps** → clique no ícone **`</>` (Web)** → apelido `bebe` →
   **Registrar app**. Vai aparecer um bloco `const firebaseConfig = { ... }`.

## Passo 2 — Colar as chaves

Copie os valores do `firebaseConfig` que apareceu e cole em **`firebase-config.js`**.
> Essas chaves são **públicas** (ficam no navegador de qualquer visitante). Pode subir
> pro GitHub sem medo — a segurança fica nas **regras** do Passo 3.

**Me manda esse bloco aqui no chat que eu já preencho o arquivo pra você.**

## Passo 3 — Regras de segurança do Firestore

No Console → **Firestore Database** → aba **Regras** → apague tudo, cole isto → **Publicar**:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    // Diários: só quem está logado (login anônimo do app) e só DENTRO de uma
    // família (o id secreto do link). Ninguém consegue listar as famílias.
    match /families/{fid}/{sub}/{rest=**} {
      allow read, write: if request.auth != null && sub != "billing";
    }

    // Assinatura: o app só pode LER e criar o início do teste grátis (uma vez,
    // com a hora do servidor). Quem marca "pago" é o robô (server/billing.js).
    match /families/{fid}/billing/{doc} {
      allow read: if request.auth != null;
      allow create: if request.auth != null && doc == "status"
        && request.resource.data.keys().hasOnly(["trialStart"])
        && request.resource.data.trialStart == request.time;
    }

    // Quiz do site (comecar/): visitante só pode CRIAR um lead.
    // Ninguém lê, edita ou apaga pelo site. Você vê os leads no Console (Firestore > leads).
    match /leads/{id} {
      allow create: if request.auth != null
        && request.resource.data.email is string
        && request.resource.data.email.size() < 120
        && request.resource.data.consentimento == true
        && request.resource.data.keys().size() < 25;
      allow read, update, delete: if false;
    }
  }
}
```

O servidor dos lembretes e o robô de assinaturas usam a conta de serviço do Firebase, que não passa por essas regras.

### Assinatura (Mercado Pago)

- 7 dias grátis contados a partir da primeira vez que a família abre o app (`families/{fid}/billing/status.trialStart`).
- Depois aparece a tela "Seus 7 dias grátis acabaram" com 2 links: 12x de R$ 12,90 no cartão ou R$ 129 à vista (Pix/cartão).
- Lembretes push: a Cloud Function `lembretes` (functions/index.js) roda a cada 15 min pelo Cloud Scheduler; a lógica fica em `functions/reminders.js` e o `server/send-reminders.js` (GitHub Actions) é só reserva, porque o cron do GitHub atrasa horas.
- `server/billing.js` roda junto com os lembretes (GitHub Actions, a cada ~15 min): cria os links e confirma os pagamentos aprovados (1 ano de acesso).
- Segredo necessário no GitHub: `MP_ACCESS_TOKEN` (Access Token de produção do Mercado Pago).
- Liberação na hora: `functions/index.js` (Cloud Function `mpWebhook`, plano Blaze) recebe o aviso do Mercado Pago e libera a família no mesmo segundo, mesmo se a pessoa fechar a tela do Pix. Publicada pelo workflow "Publicar aviso do Mercado Pago" (precisa dos papéis **Editor** e **Administrador do Cloud Functions** na conta de serviço `firebase-adminsdk` do Google Cloud).
- Famílias que já usavam o app antes da assinatura viram `plan: fundador` (grátis) automaticamente.
- Diário grátis pra sempre: no Console do Firestore, em `families/{seu-id}/billing/status`, adicione o campo `plan` = `vitalicio`.

Pra exportar: Console → Firestore → `leads`. (Se quiser planilha automática, dá pra ligar depois.)

Como funciona a privacidade: cada casal tem uma **família** com um `id` aleatório
que fica no link (`...#f=fam-xxxxxxxx`). Só quem tem o link entra naquela família.
Ninguém adivinha o id de outra família. (Dá pra deixar mais forte depois — ver "Próximos passos".)

## Passo 4 — Publicar no GitHub Pages

1. Crie um repositório em **github.com/leandrotanuri** (ex: `diario-bebe`), **público**.
2. Suba os arquivos desta pasta (via GitHub Desktop, ou:)

   ```bash
   cd "C:/Users/Leandro Tanuri/Downloads/baby-tracker"
   git init
   git add .
   git commit -m "feat: PWA diário do bebê"
   git branch -M main
   git remote add origin https://github.com/leandrotanuri/diario-bebe.git
   git push -u origin main
   ```

3. No repositório → **Settings** → **Pages** → em **Branch** escolha `main` / `/ (root)` → **Save**.
4. Em ~1 min o app fica em: **https://leandrotanuri.github.io/diario-bebe/**

## Passo 5 — Autorizar o domínio no Firebase Auth

No Console → **Authentication** → **Settings** → **Authorized domains** →
**Add domain** → `leandrotanuri.github.io`. (O `localhost` já vem liberado pra testar.)

---

## Como usar

- Abra o app → toque em **Mamou / Xixi / Coco / Sono**. O horário registra sozinho.
- **Mamou** e **Sono** são cronômetros: 1º toque inicia, 2º toque para e grava a **duração**.
- Toque em qualquer registro pra **corrigir horário, detalhar ou apagar**.
- **✎ Anotar** pro que é eventual (remédio, banho, febre…).
- **Data de nascimento** (toque na idade no topo): libera a **janela de sono** por idade.
- Card **Próximos**: mostra a **próxima soneca** (janela de sono, estilo Napper) e a
  **próxima mamada** (intervalo médio, ignorando a madrugada), ao vivo.
- Aba **Resumo** = contagens por período + **gráfico dos últimos 7 dias** (sono e mamadas/dia).
- Botão **🔊** = **ruído branco** (branco / rosa / marrom) com timer pra desligar sozinho.
- Botão **👥** = copia/compartilha o link da família pra mãe/pai abrir no celular dele.
- Botão **📲 Instalar** = adiciona à tela inicial (Android/Chrome; no iPhone use
  Safari → Compartilhar → "Adicionar à Tela de Início").

> ⚠️ A janela de sono é uma **referência** baseada na idade — cada bebê é único.
> Não substitui orientação do pediatra.

## Testar local (opcional, antes de subir)

PWA/Service Worker só rodam em `http`/`https`, não em `file://`. Rode um servidor:

```bash
cd "C:/Users/Leandro Tanuri/Downloads/baby-tracker"
python -m http.server 8000
```
Abra `http://localhost:8000`. Sem o Firebase configurado, ele roda em **modo offline**
(salva só no aparelho) — útil pra ver o visual antes de plugar o Firebase.

---

## Próximos passos (quando virar produto)

- **Segurança mais forte**: guardar a lista de membros por família e checar
  `request.auth.uid` nas regras (em vez de só "tem link").
- **Login real** (e-mail/Google) pra recuperar a conta em outro aparelho.
- **Múltiplos bebês** por conta.
- **Exportar PDF/planilha** pro pediatra.
- **Notificações** (lembrete da próxima mamada).
- Domínio próprio + tela de onboarding + assinatura.


---

## Mamei (app atual)

Desde out/2026 o `index.html` é o redesenho **Mamei** (5 abas: Hoje, Diário, Crescer, Calma, Família).
Os dados continuam no mesmo formato (`feed/sleep/pee/poop/note/measure`), só com campos novos
(lados E/D, ml, tipo de leite, extração, cor do cocô, perímetro cefálico…), então o servidor de lembretes
(`server/send-reminders.js`) segue funcionando sem mudanças. `/beta/` só redireciona para a raiz.

## Medição (GTM + GA4 + Meta)

Banner de cookies e dataLayer em `analytics.js`; compra medida no servidor (`functions/conversions.js`). Plano de eventos e passo a passo em [`docs/medicao.md`](docs/medicao.md); container pra importar no GTM em `docs/gtm-mamei.json`.
