// GET /api/stats — numbers for the dashboard.
// "Pending" = chat is open, the customer wrote last, and no message has been sent since.

const PENDING =
  "closed = 0 AND last_customer_at IS NOT NULL AND (last_agent_at IS NULL OR last_agent_at < last_customer_at)";

export async function onRequestGet({ env }) {
  const IST = 19800000; // +05:30
  const now = Date.now();
  const today = new Date(now + IST).toISOString().slice(0, 10);
  const startToday = new Date(Date.parse(today + 'T00:00:00Z') - IST).toISOString();
  const firstDay = new Date(Date.parse(today + 'T00:00:00Z') - 13 * 86400000).toISOString().slice(0, 10);

  const [totals, pending, agents, daily] = await env.DB.batch([
    env.DB.prepare(
      `SELECT
         SUM(CASE WHEN ${PENDING} THEN 1 ELSE 0 END)                                           AS pending,
         SUM(CASE WHEN closed = 0 AND NOT (${PENDING}) THEN 1 ELSE 0 END)                      AS open_answered,
         SUM(CASE WHEN closed = 1 AND closed_at >= ?1 THEN 1 ELSE 0 END)                       AS closed_today,
         SUM(CASE WHEN closed = 1 AND closed_at >= ?1
                   AND last_customer_at IS NOT NULL
                   AND (last_agent_at IS NULL OR last_agent_at < last_customer_at)
                  THEN 1 ELSE 0 END)                                                           AS closed_unreplied_today,
         SUM(CASE WHEN last_customer_at >= ?1 THEN 1 ELSE 0 END)                               AS active_today
       FROM chats`
    ).bind(startToday),
    env.DB.prepare(
      `SELECT customer_id, name, agent, last_customer_at
         FROM chats WHERE ${PENDING}
        ORDER BY last_customer_at ASC LIMIT 200`
    ),
    env.DB.prepare(
      `SELECT COALESCE(agent, 'Unassigned') AS agent,
              COUNT(*) AS open,
              SUM(CASE WHEN ${PENDING} THEN 1 ELSE 0 END) AS pending
         FROM chats WHERE closed = 0
        GROUP BY 1 ORDER BY pending DESC, open DESC`
    ),
    env.DB.prepare('SELECT day, inbound, outbound FROM daily WHERE day >= ? ORDER BY day').bind(firstDay),
  ]);

  // Fill days with no events so the chart always shows 14 bars
  const byDay = new Map((daily.results || []).map((r) => [r.day, r]));
  const days = [];
  for (let i = 0; i < 14; i++) {
    const d = new Date(Date.parse(firstDay + 'T00:00:00Z') + i * 86400000).toISOString().slice(0, 10);
    const r = byDay.get(d);
    days.push({ day: d, inbound: r ? r.inbound : 0, outbound: r ? r.outbound : 0 });
  }

  const t = (totals.results && totals.results[0]) || {};
  const body = {
    generatedAt: new Date(now).toISOString(),
    totals: {
      pending: t.pending || 0,
      open_answered: t.open_answered || 0,
      closed_today: t.closed_today || 0,
      closed_unreplied_today: t.closed_unreplied_today || 0,
      active_today: t.active_today || 0,
    },
    pending: pending.results || [],
    agents: (agents.results || []).map((a) => ({ agent: a.agent, open: a.open, pending: a.pending || 0 })),
    days,
  };

  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}
