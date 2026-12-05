// POST /api/webhook  — receives DoubleTick events and keeps one row per chat.
//
// Events used:
//   MESSAGE_RECEIVED        customer wrote            -> chat becomes "waiting"
//   MESSAGE_STATUS_UPDATE   status SENT               -> we replied
//   CHAT_ASSIGNED_TO_AGENT / CHAT_UNASSIGNED          -> agent name
//   CLOSE_CONVERSATION      chat marked done          -> closed
//
// Env (Cloudflare Pages -> Settings -> Variables and secrets):
//   WEBHOOK_KEY  (secret)  required. Must match ?k=... in the webhook URL.
//   PHONE_SALT   (secret)  optional. Salt for phone hashing (defaults to WEBHOOK_KEY).
//   DEBUG        "1" to log masked raw payloads into the `debug` table.
// Binding: DB (D1)

const KNOWN = [
  'MESSAGE_RECEIVED',
  'MESSAGE_STATUS_UPDATE',
  'CHAT_ASSIGNED_TO_AGENT',
  'CHAT_UNASSIGNED',
  'CLOSE_CONVERSATION',
];

const enc = new TextEncoder();
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const iso = (x) => {
  const d = x ? new Date(x) : new Date();
  return isNaN(d) ? new Date().toISOString() : d.toISOString();
};
const istDay = (isoStr) => new Date(Date.parse(isoStr) + 19800000).toISOString().slice(0, 10);
const mask = (s) => s.replace(/\+?\d{9,}/g, '[num]');

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function phoneHash(env, raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return null;
  const salt = env.PHONE_SALT || env.WEBHOOK_KEY || '';
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(salt + digits)));
}

// Returns true only the first time an id is seen (webhooks can be retried).
async function firstTime(env, id) {
  const r = await env.DB.prepare('INSERT OR IGNORE INTO seen (id, at) VALUES (?, ?)')
    .bind(id, Date.now())
    .run();
  if (Math.random() < 0.01) {
    await env.DB.prepare('DELETE FROM seen WHERE at < ?').bind(Date.now() - 3 * 86400000).run();
  }
  return r.meta.changes > 0;
}

function detectEvent(body, p) {
  for (const k of [body.eventType, body.event, body.webhookType, body.type, p.eventType, p.event]) {
    if (KNOWN.includes(k)) return k;
  }
  // Fallback: infer from the shape of the payload
  if (p.closeConversation) return 'CLOSE_CONVERSATION';
  if (p.status && p.messageId) return 'MESSAGE_STATUS_UPDATE';
  if (p.receivedAt && p.message) return 'MESSAGE_RECEIVED';
  if (p.chatId && p.message && /assigned/i.test(p.message.text || '')) return 'CHAT_ASSIGNED_TO_AGENT';
  if (p.chatId && !p.message) return 'CHAT_UNASSIGNED';
  return null;
}

// "Akash assigned conversation to self"  -> Akash
// "Akash assigned conversation to Snehal" -> Snehal
function parseAgent(text) {
  const m = /^(.+?) assigned (?:the )?conversation(?: to (.+))?$/i.exec(String(text || '').trim());
  if (!m) return null;
  const to = (m[2] || '').trim();
  if (!to || /^(self|himself|herself|themself|themselves)$/i.test(to)) return m[1].trim();
  return to;
}

async function customerIdFor(env, p, phone) {
  const direct = p.dtCustomerId || p.customerId;
  if (direct) return direct;
  const h = await phoneHash(env, phone);
  if (!h) return null;
  const row = await env.DB.prepare('SELECT customer_id FROM phones WHERE hash = ?').bind(h).first();
  return row ? row.customer_id : null;
}

async function handle(env, body) {
  const p = (body && typeof body.payload === 'object' && body.payload) || body || {};
  const ev = detectEvent(body || {}, p);
  const nowIso = new Date().toISOString();

  if (env.DEBUG === '1') {
    await env.DB.prepare('INSERT INTO debug (at, event, body) VALUES (?, ?, ?)')
      .bind(nowIso, ev || 'UNKNOWN', mask(JSON.stringify(body)).slice(0, 4000))
      .run();
  }

  if (ev === 'MESSAGE_RECEIVED') {
    const id = p.dtCustomerId || p.customerId;
    if (!id) return;
    const at = iso(p.receivedAt);
    if (!(await firstTime(env, 'in:' + (p.dtMessageId || p.messageId || id + at)))) return;
    const ph = await phoneHash(env, p.from);
    const stmts = [
      env.DB.prepare(
        `INSERT INTO chats (customer_id, name, last_customer_at, closed, first_seen_at, updated_at)
         VALUES (?1, ?2, ?3, 0, ?4, ?4)
         ON CONFLICT(customer_id) DO UPDATE SET
           name = COALESCE(?2, chats.name),
           last_customer_at = CASE WHEN chats.last_customer_at IS NULL OR ?3 > chats.last_customer_at
                                   THEN ?3 ELSE chats.last_customer_at END,
           closed = CASE WHEN chats.closed = 1 AND chats.closed_at IS NOT NULL AND ?3 <= chats.closed_at
                         THEN 1 ELSE 0 END,
           updated_at = ?4`
      ).bind(id, (p.contact && p.contact.name) || null, at, nowIso),
      env.DB.prepare(
        `INSERT INTO daily (day, inbound, outbound) VALUES (?1, 1, 0)
         ON CONFLICT(day) DO UPDATE SET inbound = inbound + 1`
      ).bind(istDay(at)),
    ];
    if (ph) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO phones (hash, customer_id) VALUES (?1, ?2)
           ON CONFLICT(hash) DO UPDATE SET customer_id = ?2`
        ).bind(ph, id)
      );
    }
    await env.DB.batch(stmts);
    return;
  }

  if (ev === 'MESSAGE_STATUS_UPDATE') {
    // Only SENT counts as "we replied". DELIVERED / READ / FAILED are ignored.
    if (String(p.status || '').toUpperCase() !== 'SENT') return;
    if (!(await firstTime(env, 'out:' + (p.messageId || p.dtMessageId || Math.random())))) return;
    const at = iso(p.statusTimestamp || p.sentAt);
    const stmts = [
      env.DB.prepare(
        `INSERT INTO daily (day, inbound, outbound) VALUES (?1, 0, 1)
         ON CONFLICT(day) DO UPDATE SET outbound = outbound + 1`
      ).bind(istDay(at)),
    ];
    const id = await customerIdFor(env, p, p.to);
    if (id) {
      stmts.push(
        env.DB.prepare(
          `UPDATE chats SET
             last_agent_at = CASE WHEN last_agent_at IS NULL OR ?2 > last_agent_at THEN ?2 ELSE last_agent_at END,
             updated_at = ?2
           WHERE customer_id = ?1`
        ).bind(id, at)
      );
    }
    await env.DB.batch(stmts);
    return;
  }

  if (ev === 'CLOSE_CONVERSATION') {
    const id = await customerIdFor(env, p, p.customerPhone || p.from);
    if (!id) return;
    await env.DB.prepare(
      `INSERT INTO chats (customer_id, name, closed, closed_at, first_seen_at, updated_at)
       VALUES (?1, ?2, 1, ?3, ?3, ?3)
       ON CONFLICT(customer_id) DO UPDATE SET
         closed = 1, closed_at = ?3, name = COALESCE(?2, chats.name), updated_at = ?3`
    ).bind(id, p.customerName || null, nowIso).run();
    return;
  }

  if (ev === 'CHAT_ASSIGNED_TO_AGENT' || ev === 'CHAT_UNASSIGNED') {
    const id = p.dtCustomerId || p.customerId;
    if (!id) return;
    const agent = ev === 'CHAT_UNASSIGNED' ? null : parseAgent(p.message && p.message.text);
    await env.DB.prepare(
      `INSERT INTO chats (customer_id, agent, closed, first_seen_at, updated_at)
       VALUES (?1, ?2, 0, ?3, ?3)
       ON CONFLICT(customer_id) DO UPDATE SET agent = ?2, updated_at = ?3`
    ).bind(id, agent, nowIso).run();
  }
}

export async function onRequestPost({ request, env }) {
  const key = new URL(request.url).searchParams.get('k') || '';
  if (!env.WEBHOOK_KEY || !safeEqual(key, env.WEBHOOK_KEY)) {
    return new Response('forbidden', { status: 403 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return new Response('bad json', { status: 400 });
  }

  // Always answer 200 once the key is valid: repeated failures can make DoubleTick switch the webhook off.
  for (const item of Array.isArray(body) ? body : [body]) {
    try {
      await handle(env, item);
    } catch (e) {
      console.error('webhook handler failed', e && e.message);
    }
  }
  return new Response('ok');
}
