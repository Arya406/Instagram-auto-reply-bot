# Instagram Auto-Reply — Rihai Foundation

Anyone who DMs your Instagram gets **one** automatic message — only the first time, never again.
Uses Meta's **Instagram API with Unified Login** with a permanent Business System User token and Graph API v26.0 (no Facebook Page required).

Files:
- `server.js` — the bot (no extra packages needed, Node.js 18+)
- `.env.example` — settings template; copy to `.env` and fill in
- `replied.json` — created automatically; list of people who already got the reply
- `render.yaml` — Blueprint for deploying to Render with a persistent disk
- `test.js` — built-in automated test suite (run with `npm test`)

---

## Part 1 — Instagram App (on your phone)

1. Make sure the account is **Professional** (Settings → Account type and tools → Switch to professional account).
2. Settings → **Messages and story replies** → **Message controls** → **Connected tools** → turn ON **"Allow access to messages"**.

---

## Part 2 — Meta App & System User Token

1. Go to **[developers.facebook.com](https://developers.facebook.com)** → log in → **My Apps** → your App.
2. In the left menu open **App settings → Basic**:
   - Copy the **App secret** → this is your `APP_SECRET`.
3. In **Meta Business Suite** (or System Users in Business Settings):
   - Under **System Users**, create or select your System User.
   - Assign your Instagram asset to the System User.
   - Click **Generate Token** and select permissions:
     `instagram_basic`, `instagram_manage_messages`.
   - Copy the generated token → this is your `ACCESS_TOKEN` (it never expires).
4. Note your Instagram Professional Account ID (e.g. `17841443144089249`) → this is your `IG_ACCOUNT_ID`.
   *(At startup, the server automatically verifies the account and subscribes it to messaging webhooks via `POST /{IG_ACCOUNT_ID}/subscribed_apps?subscribed_fields=messages`).*

---

## Part 3 — Put the Bot Online

### Option A: Render (Recommended)
1. Upload this repository to GitHub (do NOT commit `.env`).
2. Go to **[render.com](https://render.com)** → **New → Blueprint** (or Web Service) and connect your repo.
   - Render reads `render.yaml` automatically.
3. In the **Environment** tab on Render, fill in:
   - `VERIFY_TOKEN`: any secret word you choose (e.g. `rihai_secret_123`)
   - `APP_SECRET`: from App settings → Basic
   - `ACCESS_TOKEN`: your permanent System User token
   - `IG_ACCOUNT_ID`: your Instagram Account ID (e.g. `17841443144089249`)
   - `ADMIN_KEY`: a secret key for viewing stats
4. Note on Persistent Disk:
   Render's free tier has an ephemeral disk that wipes files when sleeping or restarting. The included `render.yaml` configures a persistent disk at `/var/data` with `DATA_FILE=/var/data/replied.json` so your reply history is permanently saved.
5. Your public URL will look like: `https://rihai-autoreply.onrender.com`.

### Option B: Hostinger VPS (or any Linux VPS)
```bash
# On the server (requires Node.js 18+)
git clone <your-repo-url> && cd insta-autoreply
cp .env.example .env && nano .env   # fill in your settings
npm install -g pm2
pm2 start ecosystem.config.js
pm2 save && pm2 startup
```
Put it behind HTTPS using Nginx (see `nginx.conf.example`) with Certbot.

---

## Part 4 — Connect Meta Webhooks to your Bot

1. In the Meta developer dashboard, navigate to **Webhooks** in the left menu (or add the Webhooks product).
2. Select **Instagram** from the dropdown → click **Subscribe to this object** (or Configure webhooks).
3. **Callback URL**: `https://YOUR-URL/webhook`
4. **Verify token**: the exact same secret word you set for `VERIFY_TOKEN`.
5. Click **Verify and save**. (Your server logs will display `Webhook verified by Meta ✔`.)
6. Under Instagram webhook fields, subscribe to the **messages** field.
7. Switch the app from **Development** to **Live** at the top of the Meta dashboard.

---

## Part 5 — Verification & Testing

### Built-in Automated Tests
Run anytime without needing real tokens:
```bash
npm test
```
Tests webhook handshakes, rapid multiple DMs deduplication, echo/self message filtering, and stats tracking in dry-run mode.

### Live Test
From a **different** Instagram account, send a DM to Rihai Foundation:
- 1st message → auto-reply is sent immediately ✔
- Subsequent messages → skipped; no further replies sent ✔
Server logs will display:
`[TIMESTAMP] Sent auto-reply to <ID> ✔`
`[TIMESTAMP] Skip <ID>: already got the reply once.`

### Admin Stats
Visit `https://YOUR-URL/stats?key=YOUR_ADMIN_KEY` to view the total number of people who received the reply without exposing their IDs.

---

## Customizing Reply Messages
Edit `messages.txt` to change your auto-reply messages.
- Separate multiple sequential messages with a line containing only `---`.
- Each message is delivered in order with a ~1 second gap between them.
- Each message must not exceed Instagram's 1000-byte limit (verified automatically at startup).
- If `messages.txt` is missing, the bot falls back to `REPLY_TEXT` in `.env`.

---

## Reset (allow everyone to get the message again)
Stop the bot, delete `replied.json`, and start the bot again.

## Troubleshooting
| Problem | Fix |
|---|---|
| "Verification failed" when saving webhook | `VERIFY_TOKEN` on server does not match the token typed in Meta dashboard |
| Webhook verified but no DMs arrive | Ensure app is **Live**, "messages" field is subscribed, and "Allow access to messages" is enabled in Instagram |
| `Meta API error 190` in log | Access token revoked or invalid → generate a new System User token |
| "Rejected a request with a bad signature" | `APP_SECRET` does not match the App secret in Meta dashboard → App settings → Basic |
| Duplicate replies | Turn off Meta Business Suite "Instant reply" automation so Meta does not send its own reply |
