// Instagram DM auto-reply — sends ONE message per person, ever.
// Supports multi-message replies from messages.txt (separated by ---).
// Works with Instagram API with Unified Login (Business System User Token).
// No npm packages needed. Requires Node.js 18 or newer.

const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

function timestamp() {
  return new Date().toISOString();
}

// ---------- Settings (from environment variables) ----------
loadDotEnv();
const PORT = process.env.PORT || 3000;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN;                          // Secret word you choose; same goes in Meta dashboard
const APP_SECRET = process.env.APP_SECRET;                              // Meta app → App settings → Basic → "App secret"
const ACCESS_TOKEN = process.env.ACCESS_TOKEN || process.env.PAGE_ACCESS_TOKEN || process.env.IG_ACCESS_TOKEN; // System user token
const IG_ACCOUNT_ID = process.env.IG_ACCOUNT_ID;                        // Instagram Professional Account ID (e.g. 17841443144089249)
const ADMIN_KEY = process.env.ADMIN_KEY;                                // Secret key for GET /stats?key=...
const GRAPH_HOST = process.env.GRAPH_HOST || "graph.facebook.com";
const GRAPH_VERSION = process.env.GRAPH_VERSION || "v26.0";
const DRY_RUN = process.env.DRY_RUN === "true";                         // true = log instead of really sending (for testing)
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, "replied.json");
const MESSAGES_FILE = process.env.MESSAGES_FILE || path.join(__dirname, "messages.txt");
const MESSAGE_DELAY_MS = process.env.MESSAGE_DELAY_MS !== undefined ? Number(process.env.MESSAGE_DELAY_MS) : 1000;

for (const [name, val] of Object.entries({ VERIFY_TOKEN, APP_SECRET, ACCESS_TOKEN, IG_ACCOUNT_ID })) {
  if (!val && !DRY_RUN) {
    console.error(`[${timestamp()}] Missing setting: ${name}. Add it to your .env file or hosting environment variables.`);
    process.exit(1);
  }
}

// ---------- Reply Messages (messages.txt or fallback REPLY_TEXT) ----------
function parseMessageBlock(rawBlock) {
  const lines = rawBlock.split(/\r?\n/);
  if (lines[0].trim() === "[BUTTON]") {
    const card = { type: "button", title: "", text: "", button: "", url: "" };
    for (const line of lines.slice(1)) {
      const idx = line.indexOf(":");
      if (idx === -1) continue;
      const key = line.slice(0, idx).trim().toLowerCase();
      const val = line.slice(idx + 1).trim();
      if (key in card && key !== "type") {
        card[key] = val;
      }
    }
    return card;
  }
  return { type: "text", text: rawBlock };
}

function loadMessages(filePath = MESSAGES_FILE) {
  if (fs.existsSync(filePath)) {
    try {
      const content = fs.readFileSync(filePath, "utf8");
      const sections = [];
      let current = [];
      for (const line of content.split(/\r?\n/)) {
        if (line.trim() === "---") {
          if (current.length > 0) {
            sections.push(current.join("\n").trim());
            current = [];
          }
        } else {
          current.push(line);
        }
      }
      if (current.length > 0) {
        sections.push(current.join("\n").trim());
      }
      const filtered = sections.filter(Boolean);
      if (filtered.length > 0) return filtered.map(parseMessageBlock);
    } catch (e) {
      console.warn(`[${timestamp()}] Could not read ${filePath}, falling back to REPLY_TEXT:`, e.message);
    }
  }

  const fallback =
    process.env.REPLY_TEXT ||
    "Namaste 🙏 Thank you for reaching out to Rihai Foundation! We've received your message and our team will get back to you soon.";
  return [{ type: "text", text: fallback.trim() }];
}

function validateMessages(msgs) {
  for (let i = 0; i < msgs.length; i++) {
    const msg = msgs[i];
    if (msg.type === "button") {
      if (!msg.title) return `Message #${i + 1} [BUTTON] is missing "title".`;
      if (!msg.text) return `Message #${i + 1} [BUTTON] is missing "text".`;
      if (!msg.button) return `Message #${i + 1} [BUTTON] is missing "button".`;
      if (!msg.url) return `Message #${i + 1} [BUTTON] is missing "url".`;
      if (msg.title.length > 80) {
        return `Message #${i + 1} [BUTTON] title is too long (${msg.title.length} chars, max 80).`;
      }
      if (msg.text.length > 80) {
        return `Message #${i + 1} [BUTTON] text/subtitle is too long (${msg.text.length} chars, max 80).`;
      }
      if (msg.button.length > 20) {
        return `Message #${i + 1} [BUTTON] button title is too long (${msg.button.length} chars, max 20).`;
      }
      if (!msg.url.startsWith("https://")) {
        return `Message #${i + 1} [BUTTON] url must start with "https://" (got "${msg.url}").`;
      }
    } else {
      const byteLen = Buffer.byteLength(msg.text, "utf8");
      if (byteLen > 1000) {
        return `Message #${i + 1} exceeds Instagram's 1000-byte limit (${byteLen} bytes in UTF-8, max is 1000).`;
      }
    }
  }
  return null;
}

const replyMessages = loadMessages();
const validationError = validateMessages(replyMessages);
if (validationError) {
  console.error(`[${timestamp()}] ERROR: ${validationError} Refusing to start.`);
  process.exit(1);
}
console.log(`[${timestamp()}] Loaded ${replyMessages.length} reply message(s) (validated).`);

// ---------- Memory of who already got the reply ----------
let replied = new Set();
try {
  replied = new Set(JSON.parse(fs.readFileSync(DATA_FILE, "utf8")));
  console.log(`[${timestamp()}] Loaded ${replied.size} people who already got the reply.`);
} catch {
  console.log(`[${timestamp()}] No reply history yet — starting fresh.`);
}
function saveReplied() {
  const tmp = DATA_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify([...replied]));
  fs.renameSync(tmp, DATA_FILE);
}

let myAccountId = IG_ACCOUNT_ID ? String(IG_ACCOUNT_ID) : (process.env.MY_ACCOUNT_ID || null);

// ---------- Web server ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  // Health check
  if (req.method === "GET" && url.pathname === "/") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end(`Instagram auto-reply is running. Replied to ${replied.size} people so far.`);
  }

  // Protected admin stats endpoint
  if (req.method === "GET" && url.pathname === "/stats") {
    const key = url.searchParams.get("key");
    if (!ADMIN_KEY || key !== ADMIN_KEY) {
      res.writeHead(401, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "Unauthorized. Provide valid ?key=ADMIN_KEY" }));
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ total_replied: replied.size, status: "running" }));
  }

  // Step 1: Meta checks the webhook URL once when you save it in the dashboard
  if (req.method === "GET" && url.pathname === "/webhook") {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");
    if (mode === "subscribe" && token === VERIFY_TOKEN) {
      console.log(`[${timestamp()}] Webhook verified by Meta ✔`);
      res.writeHead(200, { "Content-Type": "text/plain" });
      return res.end(challenge);
    }
    res.writeHead(403, { "Content-Type": "text/plain" });
    return res.end("Verification failed");
  }

  // Step 2: Meta sends new DMs here
  if (req.method === "POST" && url.pathname === "/webhook") {
    const body = await readBody(req);
    if (!DRY_RUN && !validSignature(body, req.headers["x-hub-signature-256"])) {
      console.warn(`[${timestamp()}] Rejected a request with a bad signature.`);
      res.writeHead(401);
      return res.end();
    }
    res.writeHead(200); // answer Meta quickly, then do the work
    res.end("EVENT_RECEIVED");

    let payload;
    try { payload = JSON.parse(body.toString("utf8")); } catch { return; }
    if (payload.object !== "instagram" && payload.object !== "page") return;
    for (const entry of payload.entry || []) {
      for (const event of entry.messaging || []) {
        await handleEvent(event, entry.id).catch((e) =>
          console.error(`[${timestamp()}] Error handling event:`, e.message)
        );
      }
    }
    return;
  }

  res.writeHead(404);
  res.end();
});

async function handleEvent(event, entryId) {
  const msg = event.message;
  if (!msg) return;                       // ignore reads, reactions, postbacks, etc.

  const senderId = event.sender && event.sender.id ? String(event.sender.id) : null;
  if (!senderId) return;

  if (msg.is_echo) {
    console.log(`[${timestamp()}] Skip ${senderId}: echo message.`);
    return;
  }
  if (msg.is_deleted) {
    console.log(`[${timestamp()}] Skip ${senderId}: deleted message.`);
    return;
  }
  if (senderId === String(entryId) || (myAccountId && senderId === String(myAccountId))) {
    console.log(`[${timestamp()}] Skip ${senderId}: message from our own account.`);
    return;
  }

  if (replied.has(senderId)) {
    console.log(`[${timestamp()}] Skip ${senderId}: already got the reply once.`);
    return;
  }

  // Mark first, so rapid multiple DMs from one person still produce only 1 reply sequence
  replied.add(senderId);
  saveReplied();

  try {
    for (let i = 0; i < replyMessages.length; i++) {
      if (i > 0 && MESSAGE_DELAY_MS > 0) {
        await new Promise((r) => setTimeout(r, MESSAGE_DELAY_MS));
      }
      try {
        await sendMessage(senderId, replyMessages[i]);
        if (replyMessages.length > 1) {
          console.log(`[${timestamp()}] Sent message ${i + 1}/${replyMessages.length} to ${senderId} ✔`);
        }
      } catch (err) {
        if (i === 0) {
          // If first message fails, throw to trigger rollback
          throw err;
        } else {
          // If a later message fails, just log it
          console.error(
            `[${timestamp()}] Failed to send subsequent message (${i + 1}/${replyMessages.length}) to ${senderId}:`,
            err.message
          );
        }
      }
    }
    console.log(`[${timestamp()}] Sent auto-reply to ${senderId} ✔`);
  } catch (e) {
    // If the FIRST message fails, roll back so next DM tries again
    replied.delete(senderId);
    saveReplied();
    throw e;
  }
}

function buildMessagePayload(recipientId, msg) {
  if (msg && typeof msg === "object" && msg.type === "button") {
    return {
      recipient: { id: recipientId },
      message: {
        attachment: {
          type: "template",
          payload: {
            template_type: "generic",
            elements: [
              {
                title: msg.title,
                subtitle: msg.text,
                buttons: [
                  {
                    type: "web_url",
                    url: msg.url,
                    title: msg.button,
                  },
                ],
              },
            ],
          },
        },
      },
    };
  }
  const text = typeof msg === "string" ? msg : msg.text;
  return { recipient: { id: recipientId }, message: { text } };
}

async function postMessagePayload(payload) {
  const r = await fetch(`https://${GRAPH_HOST}/${GRAPH_VERSION}/${IG_ACCOUNT_ID}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${ACCESS_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Meta API error ${r.status}: ${JSON.stringify(data)}`);
  return data;
}

async function sendMessage(recipientId, msg, postFn = postMessagePayload) {
  const isButton = msg && typeof msg === "object" && msg.type === "button";
  if (DRY_RUN && postFn === postMessagePayload) {
    if (isButton) {
      console.log(
        `[${timestamp()}] [DRY RUN] Would send button card to ${recipientId}: "${msg.title}" | "${msg.text}" | [${msg.button} -> ${msg.url}]`
      );
    } else {
      const text = typeof msg === "string" ? msg : msg.text;
      console.log(`[${timestamp()}] [DRY RUN] Would send to ${recipientId}: ${text}`);
    }
    return;
  }

  if (isButton) {
    try {
      return await postFn(buildMessagePayload(recipientId, msg));
    } catch (err) {
      console.warn(
        `[${timestamp()}] Button card failed for ${recipientId} (${err.message}); falling back to plain text.`
      );
      return await postFn(buildMessagePayload(recipientId, `${msg.text}\n${msg.url}`));
    }
  }

  return await postFn(buildMessagePayload(recipientId, msg));
}

async function initInstagramAccount() {
  if (DRY_RUN || !ACCESS_TOKEN || !IG_ACCOUNT_ID) return;
  try {
    const r = await fetch(
      `https://${GRAPH_HOST}/${GRAPH_VERSION}/${IG_ACCOUNT_ID}?fields=id,username&access_token=${encodeURIComponent(ACCESS_TOKEN)}`
    );
    const d = await r.json();
    if (d.username) {
      myAccountId = String(d.id || IG_ACCOUNT_ID);
      console.log(`[${timestamp()}] Connected to Instagram @${d.username} (id ${myAccountId}) ✔`);
    } else {
      console.warn(`[${timestamp()}] Could not read Instagram account info — check ACCESS_TOKEN and IG_ACCOUNT_ID:`, JSON.stringify(d));
    }
  } catch (e) {
    console.warn(`[${timestamp()}] Could not reach Meta Graph API:`, e.message);
  }
  await subscribeWebhooks();
}

async function subscribeWebhooks() {
  if (DRY_RUN || !ACCESS_TOKEN || !IG_ACCOUNT_ID) return;
  try {
    const r = await fetch(
      `https://${GRAPH_HOST}/${GRAPH_VERSION}/${IG_ACCOUNT_ID}/subscribed_apps?subscribed_fields=messages&access_token=${encodeURIComponent(ACCESS_TOKEN)}`,
      { method: "POST" }
    );
    const data = await r.json().catch(() => ({}));
    if (r.ok && (data.success || data.result === "success")) {
      console.log(`[${timestamp()}] Subscribed Instagram account to messaging webhooks ✔`);
    } else {
      console.warn(`[${timestamp()}] Webhook subscription response:`, JSON.stringify(data));
    }
  } catch (e) {
    console.warn(`[${timestamp()}] Could not subscribe to webhooks:`, e.message);
  }
}

// ---------- Helpers ----------
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function validSignature(rawBody, header) {
  if (!header || !header.startsWith("sha256=")) return false;
  if (!APP_SECRET) return false;
  const expected = crypto.createHmac("sha256", APP_SECRET).update(rawBody).digest("hex");
  const given = header.slice(7);
  return given.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

function loadDotEnv() {
  const file = path.join(__dirname, ".env");
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const m = trimmed.match(/^([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, "").trim();
  }
}

if (require.main === module) {
  server.listen(PORT, async () => {
    console.log(`[${timestamp()}] Server listening on port ${PORT}${DRY_RUN ? " (DRY RUN — nothing is really sent)" : ""}`);
    await initInstagramAccount();
  });
}

module.exports = { server, loadMessages, parseMessageBlock, validateMessages, buildMessagePayload, sendMessage };
