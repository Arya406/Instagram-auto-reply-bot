// Local automated test script for Instagram auto-reply bot.
// Tests all conditions with DRY_RUN=true and zero npm dependencies.

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { EventEmitter } = require("events");

const TEST_DATA_FILE = path.join(__dirname, "test_replied.json.tmp");
const TEST_VERIFY_TOKEN = "test_verify_token_123";
const TEST_ADMIN_KEY = "test_admin_key_789";
const TEST_MY_ACCOUNT_ID = "99999999";

// Clean up any existing test file
if (fs.existsSync(TEST_DATA_FILE)) fs.unlinkSync(TEST_DATA_FILE);
if (fs.existsSync(TEST_DATA_FILE + ".tmp")) fs.unlinkSync(TEST_DATA_FILE + ".tmp");

// Configure test environment before loading server
process.env.PORT = "0";
process.env.DRY_RUN = "true";
process.env.DATA_FILE = TEST_DATA_FILE;
process.env.VERIFY_TOKEN = TEST_VERIFY_TOKEN;
process.env.ADMIN_KEY = TEST_ADMIN_KEY;
process.env.MY_ACCOUNT_ID = TEST_MY_ACCOUNT_ID;
process.env.ACCESS_TOKEN = "test_system_user_token_123";
process.env.IG_ACCOUNT_ID = TEST_MY_ACCOUNT_ID;
process.env.GRAPH_HOST = "graph.facebook.com";
process.env.GRAPH_VERSION = "v26.0";
process.env.MESSAGE_DELAY_MS = "10"; // Short delay for quick test execution

// Capture server log output
const capturedLogs = [];
const originalLog = console.log;
const originalWarn = console.warn;
const originalError = console.error;

console.log = (...args) => {
  const line = args.map((a) => (typeof a === "object" ? JSON.stringify(a) : String(a))).join(" ");
  capturedLogs.push(line);
  originalLog.apply(console, args);
};
console.warn = (...args) => {
  const line = args.map((a) => (typeof a === "object" ? JSON.stringify(a) : String(a))).join(" ");
  capturedLogs.push(line);
  originalWarn.apply(console, args);
};
console.error = (...args) => {
  const line = args.map((a) => (typeof a === "object" ? JSON.stringify(a) : String(a))).join(" ");
  capturedLogs.push(line);
  originalError.apply(console, args);
};

const { server, loadMessages, parseMessageBlock, validateMessages, buildMessagePayload, sendMessage } = require("./server.js");

function countLogMatches(substring) {
  return capturedLogs.filter((l) => l.includes(substring)).length;
}

// In-memory HTTP dispatcher: executes full server request lifecycle without TCP socket barriers
function sendMockRequest({ method, urlPath, headers = {}, body = null }) {
  return new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = urlPath;
    req.headers = { host: "localhost:3000", ...headers };

    const res = new EventEmitter();
    const chunks = [];
    res.statusCode = 200;
    res.headers = {};

    res.writeHead = (statusCode, headers = {}) => {
      res.statusCode = statusCode;
      res.headers = headers;
    };

    res.write = (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    };

    res.end = (chunk) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      resolve({
        statusCode: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
    };

    server.emit("request", req, res);

    if (body) {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
      req.emit("data", buf);
    }
    req.emit("end");
  });
}

async function sendWebhookMessage({
  senderId,
  entryId = "entry_page_123",
  isEcho = false,
  isDeleted = false,
  text = "Hello",
}) {
  const payload = JSON.stringify({
    object: "instagram",
    entry: [
      {
        id: entryId,
        time: Date.now(),
        messaging: [
          {
            sender: { id: senderId },
            recipient: { id: entryId },
            timestamp: Date.now(),
            message: {
              mid: "mid_" + Math.random().toString(36).slice(2),
              text,
              is_echo: isEcho,
              is_deleted: isDeleted,
            },
          },
        ],
      },
    ],
  });

  const res = await sendMockRequest({
    method: "POST",
    urlPath: "/webhook",
    headers: { "content-type": "application/json" },
    body: payload,
  });

  // Delay to allow the server's async loop (including sequential message delays) to complete
  await new Promise((r) => setTimeout(r, 60));
  return res;
}

async function runTests() {
  originalLog("\n=========================================");
  originalLog("🚀 Running Instagram Auto-Reply Test Suite");
  originalLog("=========================================\n");

  try {
    // ----------------------------------------------------
    // TEST 1: Webhook Verification (Meta handshake)
    // ----------------------------------------------------
    originalLog("1️⃣  Testing Webhook Verification (GET /webhook)...");
    {
      // Wrong verify token -> 403
      const badRes = await sendMockRequest({
        method: "GET",
        urlPath: "/webhook?hub.mode=subscribe&hub.challenge=test_challenge_123&hub.verify_token=wrong_token",
      });
      assert.strictEqual(badRes.statusCode, 403, "Wrong token must return 403 Forbidden");
      assert.strictEqual(badRes.body, "Verification failed");
      originalLog("   ✔ Wrong verify token rejected with 403 Forbidden");

      // Correct verify token -> 200 and returns challenge
      const goodRes = await sendMockRequest({
        method: "GET",
        urlPath: `/webhook?hub.mode=subscribe&hub.challenge=rihai_challenge_xyz&hub.verify_token=${TEST_VERIFY_TOKEN}`,
      });
      assert.strictEqual(goodRes.statusCode, 200, "Correct token must return 200 OK");
      assert.strictEqual(goodRes.body, "rihai_challenge_xyz", "Response must match hub.challenge");
      originalLog("   ✔ Correct verify token verified with 200 OK and challenge returned");
    }

    // ----------------------------------------------------
    // TEST 2: Same sender messaging 3 times -> exactly 1 reply sequence
    // ----------------------------------------------------
    originalLog("\n2️⃣  Testing Rapid Messages from Same Sender (3 messages)...");
    {
      const sender1 = "user_same_sender";
      await sendWebhookMessage({ senderId: sender1, text: "Hey! 1st message" });
      await sendWebhookMessage({ senderId: sender1, text: "Still there? 2nd message" });
      await sendWebhookMessage({ senderId: sender1, text: "Urgent query 3rd message" });

      const sentCount = countLogMatches(`Sent auto-reply to ${sender1} ✔`);
      const skipCount = countLogMatches(`Skip ${sender1}: already got the reply once.`);

      assert.strictEqual(sentCount, 1, `Expected exactly 1 reply sequence sent to ${sender1}, but got ${sentCount}`);
      assert.strictEqual(skipCount, 2, `Expected 2 skipped messages for ${sender1}, but got ${skipCount}`);
      originalLog(`   ✔ Sender ${sender1} sent 3 messages: exactly 1 reply sequence sent, 2 skipped.`);
    }

    // ----------------------------------------------------
    // TEST 3: Two different senders -> 1 reply each
    // ----------------------------------------------------
    originalLog("\n3️⃣  Testing Two Different Senders...");
    {
      const senderA = "user_donor_a";
      const senderB = "user_volunteer_b";

      await sendWebhookMessage({ senderId: senderA, text: "How can I donate?" });
      await sendWebhookMessage({ senderId: senderB, text: "How can I volunteer?" });

      const sentA = countLogMatches(`Sent auto-reply to ${senderA} ✔`);
      const sentB = countLogMatches(`Sent auto-reply to ${senderB} ✔`);

      assert.strictEqual(sentA, 1, `Expected 1 reply sequence to ${senderA}, got ${sentA}`);
      assert.strictEqual(sentB, 1, `Expected 1 reply sequence to ${senderB}, got ${sentB}`);
      originalLog(`   ✔ Two different senders each received exactly 1 auto-reply sequence.`);
    }

    // ----------------------------------------------------
    // TEST 4: Echo messages and our own account ID -> no reply
    // ----------------------------------------------------
    originalLog("\n4️⃣  Testing Echo Messages & Own Account Messages...");
    {
      const echoSender = "user_echo_test";
      await sendWebhookMessage({ senderId: echoSender, isEcho: true, text: "Outgoing echo message" });

      // Own account ID (configured via MY_ACCOUNT_ID)
      await sendWebhookMessage({ senderId: TEST_MY_ACCOUNT_ID, text: "Message sent from our own account ID" });

      // Own account ID matching entry ID
      const pageId = "page_account_self";
      await sendWebhookMessage({ senderId: pageId, entryId: pageId, text: "Message where sender is entry ID" });

      const sentEcho = countLogMatches(`Sent auto-reply to ${echoSender} ✔`);
      const sentMyAccount = countLogMatches(`Sent auto-reply to ${TEST_MY_ACCOUNT_ID} ✔`);
      const sentPageId = countLogMatches(`Sent auto-reply to ${pageId} ✔`);

      assert.strictEqual(sentEcho, 0, "Echo message must not receive a reply");
      assert.strictEqual(sentMyAccount, 0, "Own account ID must not receive a reply");
      assert.strictEqual(sentPageId, 0, "Entry account ID must not receive a reply");

      const echoSkip = countLogMatches(`Skip ${echoSender}: echo message.`);
      const ownSkip = countLogMatches(`Skip ${TEST_MY_ACCOUNT_ID}: message from our own account.`);
      const entrySkip = countLogMatches(`Skip ${pageId}: message from our own account.`);

      assert.strictEqual(echoSkip, 1, "Echo skip must be logged");
      assert.strictEqual(ownSkip, 1, "Own account skip must be logged");
      assert.strictEqual(entrySkip, 1, "Entry account skip must be logged");

      originalLog("   ✔ Echo message ignored with 0 replies sent");
      originalLog("   ✔ Account's own messages ignored with 0 replies sent");
    }

    // ----------------------------------------------------
    // TEST 5: Multi-Message Sequential Sending from messages.txt
    // ----------------------------------------------------
    const expectedMessages = loadMessages();
    const totalMsgs = expectedMessages.length;
    originalLog(`\n5️⃣  Testing Multi-Message Sequential Sending from messages.txt (${totalMsgs} messages)...`);
    {
      const senderMulti = "user_multi_test";
      await sendWebhookMessage({ senderId: senderMulti, text: "Testing multi message output" });

      for (let i = 0; i < totalMsgs; i++) {
        const label = totalMsgs > 1 ? `Sent message ${i + 1}/${totalMsgs} to ${senderMulti} ✔` : `Sent auto-reply to ${senderMulti} ✔`;
        const sent = countLogMatches(label);
        assert.strictEqual(sent, 1, `Expected "${label}" to be logged for ${senderMulti}`);
      }
      const fullReplySent = countLogMatches(`Sent auto-reply to ${senderMulti} ✔`);
      assert.strictEqual(fullReplySent, 1, `Expected completion of reply sequence for ${senderMulti}`);

      const dryRunLogs = capturedLogs.filter((l) => l.includes(`Would send to ${senderMulti}`) || l.includes(`Would send button card to ${senderMulti}`));
      assert.strictEqual(dryRunLogs.length, totalMsgs, `Expected ${totalMsgs} outgoing dry-run messages`);
      for (let i = 0; i < totalMsgs; i++) {
        const firstLine = expectedMessages[i].text.split("\n")[0];
        assert.ok(dryRunLogs[i].includes(firstLine), `Message ${i + 1} must match messages.txt`);
      }

      originalLog(`   ✔ All ${totalMsgs} messages delivered in order to ${senderMulti}.`);
    }

    // ----------------------------------------------------
    // TEST 6: Protected Admin Stats endpoint
    // ----------------------------------------------------
    originalLog("\n6️⃣  Testing Protected Admin Stats Endpoint (/stats)...");
    {
      // Missing key -> 401
      const noKeyRes = await sendMockRequest({ method: "GET", urlPath: "/stats" });
      assert.strictEqual(noKeyRes.statusCode, 401, "GET /stats without key must return 401");

      // Wrong key -> 401
      const badKeyRes = await sendMockRequest({ method: "GET", urlPath: "/stats?key=wrong_secret" });
      assert.strictEqual(badKeyRes.statusCode, 401, "GET /stats with wrong key must return 401");
      originalLog("   ✔ Unauthorized requests to /stats rejected with 401");

      // Correct key -> 200 with total_replied
      const goodStatsRes = await sendMockRequest({
        method: "GET",
        urlPath: `/stats?key=${TEST_ADMIN_KEY}`,
      });
      assert.strictEqual(goodStatsRes.statusCode, 200, "GET /stats with valid key must return 200");
      const stats = JSON.parse(goodStatsRes.body);
      // Senders who got replies: user_same_sender, user_donor_a, user_volunteer_b, user_multi_test = exactly 4
      assert.strictEqual(
        stats.total_replied,
        4,
        `Expected total_replied to be 4, got ${stats.total_replied}`
      );
      assert.strictEqual(stats.status, "running");
      originalLog(
        `   ✔ Authorized GET /stats?key=... returned count: ${stats.total_replied} (no sender IDs exposed)`
      );
    }

    // ----------------------------------------------------
    // TEST 7: Button Card Message ([BUTTON])
    // ----------------------------------------------------
    originalLog("\n7️⃣  Testing Button Card Message ([BUTTON])...");
    {
      const sampleButtonBlock = [
        "[BUTTON]",
        "title: Rihai Foundation – Join Us",
        "text: हमसे जुड़ने के लिए यह फ़ॉर्म भरें / To join with us, fill this form",
        "button: Fill Form",
        "url: https://forms.gle/HbFL48Q5HfrMEVpu5",
      ].join("\n");

      const parsed = parseMessageBlock(sampleButtonBlock);
      assert.strictEqual(parsed.type, "button");
      assert.strictEqual(parsed.title, "Rihai Foundation – Join Us");
      assert.strictEqual(parsed.text, "हमसे जुड़ने के लिए यह फ़ॉर्म भरें / To join with us, fill this form");
      assert.strictEqual(parsed.button, "Fill Form");
      assert.strictEqual(parsed.url, "https://forms.gle/HbFL48Q5HfrMEVpu5");
      assert.strictEqual(validateMessages([parsed]), null, "Valid button card must pass validation");

      // Check generic template payload structure
      const payload = buildMessagePayload("user_btn_1", parsed);
      assert.deepStrictEqual(payload, {
        recipient: { id: "user_btn_1" },
        message: {
          attachment: {
            type: "template",
            payload: {
              template_type: "generic",
              elements: [
                {
                  title: "Rihai Foundation – Join Us",
                  subtitle: "हमसे जुड़ने के लिए यह फ़ॉर्म भरें / To join with us, fill this form",
                  buttons: [
                    {
                      type: "web_url",
                      url: "https://forms.gle/HbFL48Q5HfrMEVpu5",
                      title: "Fill Form",
                    },
                  ],
                },
              ],
            },
          },
        },
      });
      originalLog("   ✔ [BUTTON] block parsed and formatted as Instagram generic template");

      // Check validation rules
      assert.ok(validateMessages([{ ...parsed, title: "A".repeat(81) }]), "Title > 80 chars must fail");
      assert.ok(validateMessages([{ ...parsed, text: "B".repeat(81) }]), "Subtitle > 80 chars must fail");
      assert.ok(validateMessages([{ ...parsed, button: "C".repeat(21) }]), "Button > 20 chars must fail");
      assert.ok(validateMessages([{ ...parsed, url: "http://example.com" }]), "Non-https URL must fail");
      originalLog("   ✔ Button card validation rejects >80 title/subtitle, >20 button, and non-https URL");

      // Check fallback to plain text when button template fails
      const sentPayloads = [];
      let callCount = 0;
      const mockPostFn = async (p) => {
        callCount++;
        sentPayloads.push(p);
        if (callCount === 1) throw new Error("Template not supported");
        return { message_id: "fallback_mid" };
      };
      await sendMessage("user_btn_1", parsed, mockPostFn);
      assert.strictEqual(sentPayloads.length, 2, "Expected template attempt followed by plain-text fallback");
      assert.strictEqual(sentPayloads[0].message.attachment.type, "template");
      assert.strictEqual(sentPayloads[1].message.text, `${parsed.text}\n${parsed.url}`);
      assert.ok(countLogMatches("falling back to plain text") >= 1, "Fallback warning must be logged");
      originalLog("   ✔ Button card failure falls back cleanly to plain text (text + newline + url)");
    }

    originalLog("\n=========================================");
    originalLog("🎉 ALL ASSERTIONS PASSED SUCCESSFULLY! 🎉");
    originalLog("=========================================\n");

    // Clean up test file
    if (fs.existsSync(TEST_DATA_FILE)) fs.unlinkSync(TEST_DATA_FILE);
    if (fs.existsSync(TEST_DATA_FILE + ".tmp")) fs.unlinkSync(TEST_DATA_FILE + ".tmp");
    process.exit(0);
  } catch (err) {
    originalError("\n❌ TEST FAILED:", err);
    if (fs.existsSync(TEST_DATA_FILE)) fs.unlinkSync(TEST_DATA_FILE);
    if (fs.existsSync(TEST_DATA_FILE + ".tmp")) fs.unlinkSync(TEST_DATA_FILE + ".tmp");
    process.exit(1);
  }
}

runTests();
