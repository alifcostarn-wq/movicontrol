// ════════════════════════════════════════════════════════════════
// MoviApp Push — endpoint para enviar notificações push
// URL: /api/push
//
// Ações:
//   subscribe   → salva subscription do dispositivo (cliente logado; o token
//                 é conferido no Supabase Auth, não só lido)
//   unsubscribe → remove subscription (cliente logado, conferido)
//   send        → envia push para os dispositivos de um ixc_id — SÓ servidor
//                 (Authorization: Bearer <service role>); antes não tinha trava
//   tec_*       → notificações do moviTec (api/_movitec_push.js)
// A mensagem é cifrada por api/_webpush.js (conferido com o RFC 8291); o
// cifrador antigo daqui tinha um erro que o celular não conseguia abrir.
// ════════════════════════════════════════════════════════════════

const crypto = require('crypto');

const SUPA_URL = process.env.SUPABASE_URL || 'https://mgtetsmcswdtvsgewcen.supabase.co';
const SRV      = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const VAPID_PUB  = process.env.VAPID_PUBLIC_KEY  || '';
const VAPID_PRIV = process.env.VAPID_PRIVATE_KEY || '';
const VAPID_MAIL = process.env.VAPID_EMAIL || 'mailto:contato@movion.com.br';

const srvH = { 'apikey': SRV, 'Authorization': `Bearer ${SRV}`, 'Content-Type': 'application/json' };

const wp = require('./_webpush.js');

// confere o login do cliente no Supabase Auth (o token não é só decodificado: é validado)
async function usuarioDoToken(jwt) {
  if (!jwt || jwt.split('.').length !== 3) return null;
  try {
    const r = await fetch(`${SUPA_URL}/auth/v1/user`, { headers: { apikey: SRV, Authorization: `Bearer ${jwt}` } });
    if (!r.ok) return null;
    const u = await r.json();
    return u && /^[0-9a-f-]{36}$/i.test(String(u.id || '')) ? u.id : null;
  } catch (e) { return null; }
}
// só o servidor (com a service role) pode mandar notificação a um cliente
function ehServidor(jwt) {
  const a = Buffer.from(String(jwt || '')), b = Buffer.from(String(SRV || ''));
  return b.length >= 20 && a.length === b.length && crypto.timingSafeEqual(a, b);
}
const chaveValida = (v, min, max) => typeof v === 'string' && v.length >= min && v.length <= max && /^[A-Za-z0-9_-]+={0,2}$/.test(v);

// ── Enviar push para uma subscription ──────────────────────────
async function sendPush(sub, notification) {
  return wp.enviar(sub, {
    title: notification.title || 'MoviON',
    body:  notification.body  || '',
    icon:  notification.icon  || '/icon-192.png',
    badge: '/icon-72.png',
    data:  notification.data  || {},
    actions: notification.actions || [],
  }, { pub: VAPID_PUB, priv: VAPID_PRIV, contato: VAPID_MAIL, ttl: 86400, urgencia: 'normal' });
}

// ── Handler principal ───────────────────────────────────────────
module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-target');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  if (!SRV)       return res.status(500).json({ error: 'SUPABASE_SERVICE_ROLE_KEY não configurada' });
  if (!VAPID_PUB) return res.status(500).json({ error: 'VAPID_PUBLIC_KEY não configurada' });

  const b      = req.body || {};
  const action = b.action || '';
  const jwt    = (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '');

  // ── subscribe ──────────────────────────────────────────────────
  if (action === 'subscribe') {
    if (!jwt) return res.status(401).json({ error: 'Token ausente' });
    const userId = await usuarioDoToken(jwt);
    if (!userId) return res.status(401).json({ error: 'Token inválido' });

    const { endpoint, p256dh, auth } = b;
    const user_agent = typeof b.user_agent === 'string' ? b.user_agent.slice(0, 200) : null;
    if (!endpoint || !p256dh || !auth) return res.status(400).json({ error: 'Dados de subscription incompletos' });
    if (!wp.endpointValido(endpoint) || String(endpoint).length > 1000 || !chaveValida(p256dh, 86, 90) || !chaveValida(auth, 21, 26)) {
      return res.status(400).json({ error: 'Subscription inválida' });
    }

    // Buscar ixc_id e cliente_id
    let ixcId = null, clienteId = null;
    try {
      const r = await fetch(`${SUPA_URL}/rest/v1/clientes_app?id=eq.${encodeURIComponent(userId)}&select=cliente_id`, { headers: srvH });
      const d = await r.json();
      clienteId = d?.[0]?.cliente_id;
    } catch(e) {}

    if (clienteId) {
      try {
        const r = await fetch(`${SUPA_URL}/rest/v1/clientes?id=eq.${encodeURIComponent(clienteId)}&select=ixc_id`, { headers: srvH });
        const d = await r.json();
        ixcId = d?.[0]?.ixc_id;
      } catch(e) {}
    }

    // O aparelho que já estava cadastrado atualiza a linha dele. Sem dizer por qual
    // chave juntar, o banco recusava a repetida e o cliente via um erro ao ativar de novo.
    const ri = await fetch(`${SUPA_URL}/rest/v1/push_subscriptions?on_conflict=user_id,endpoint`, {
      method: 'POST',
      headers: { ...srvH, 'Prefer': 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ user_id: userId, cliente_id: clienteId, ixc_id: ixcId, endpoint, p256dh, auth, user_agent, updated_at: new Date().toISOString() })
    });

    if (!ri.ok) return res.status(502).json({ error: 'Erro ao salvar subscription' });

    return res.status(200).json({ ok: true, message: 'Notificações ativadas!' });
  }

  // ── unsubscribe ────────────────────────────────────────────────
  if (action === 'unsubscribe') {
    if (!jwt) return res.status(401).json({ error: 'Token ausente' });
    const userId = await usuarioDoToken(jwt);
    if (!userId) return res.status(401).json({ error: 'Token inválido' });

    const { endpoint } = b;
    if (!endpoint || typeof endpoint !== 'string') return res.status(400).json({ error: 'endpoint ausente' });

    await fetch(`${SUPA_URL}/rest/v1/push_subscriptions?user_id=eq.${encodeURIComponent(userId)}&endpoint=eq.${encodeURIComponent(endpoint)}`, { method: 'DELETE', headers: srvH });
    return res.status(200).json({ ok: true });
  }

  // ── vapid_public_key ───────────────────────────────────────────
  if (action === 'vapid_public_key') {
    return res.status(200).json({ ok: true, key: VAPID_PUB });
  }

  // ── send (só servidor → envia push para um ixc_id) ───────────
  if (action === 'send') {
    if (!ehServidor(jwt)) return res.status(401).json({ error: 'Só o servidor pode enviar' });
    if (!VAPID_PRIV) return res.status(500).json({ error: 'VAPID_PRIVATE_KEY não configurada' });

    const { ixc_id, title, body: notifBody, icon, data } = b;
    if (!ixc_id || !title) return res.status(400).json({ error: 'ixc_id e title obrigatórios' });
    if (!/^\d{1,12}$/.test(String(ixc_id))) return res.status(400).json({ error: 'ixc_id inválido' });

    // Buscar todas as subscriptions deste cliente
    const r = await fetch(`${SUPA_URL}/rest/v1/push_subscriptions?ixc_id=eq.${encodeURIComponent(String(ixc_id))}&select=endpoint,p256dh,auth`, { headers: srvH });
    const subs = await r.json();

    if (!subs?.length) return res.status(200).json({ ok: true, sent: 0, message: 'Nenhum dispositivo registrado' });

    const results = await Promise.allSettled(
      subs.map(sub => sendPush(sub, { title, body: notifBody, icon, data }))
    );

    const sent   = results.filter(r => r.status === 'fulfilled' && r.value >= 200 && r.value < 300).length;
    // aparelho que não existe mais (404/410): sai da lista
    const mortos = subs.filter((s, i) => results[i].status === 'fulfilled' && (results[i].value === 404 || results[i].value === 410));
    for (const m of mortos) await fetch(`${SUPA_URL}/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(m.endpoint)}`, { method: 'DELETE', headers: srvH }).catch(() => {});
    const failed = results.length - sent;

    return res.status(200).json({ ok: true, sent, failed, total: results.length });
  }

  // ── moviTec (técnicos): chave pública e envio da fila (só o banco, com o token dele) ──
  if (action === 'tec_config' || action === 'tec_enviar') {
    return require('./_movitec_push.js')(req, res, { action, SUPA_URL, srvH, VAPID_PUB, VAPID_PRIV, VAPID_MAIL });
  }

  return res.status(400).json({ error: 'Ação desconhecida' });
};
