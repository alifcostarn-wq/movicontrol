// ════════════════════════════════════════════════════════════════
// Web Push (RFC 8291 + RFC 8292): cifra a mensagem para o aparelho e
// assina o pedido com a chave VAPID do servidor.
//
// Usado pelas notificações do moviTec (api/push.js, ações tec_*). Feito com
// o crypto do Node (hkdfSync), testado contra o exemplo do RFC 8291.
// ════════════════════════════════════════════════════════════════
const crypto = require('crypto');

const b64u = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const deB64u = s => Buffer.from(String(s || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');

// chave privada P-256 (32 bytes) + pública (65 bytes) → objeto de chave do Node
function chavePrivada(priv, pub) {
  return crypto.createPrivateKey({
    key: Buffer.concat([
      Buffer.from('308187020100301306072a8648ce3d020106082a8648ce3d030107046d306b0201010420', 'hex'),
      priv, Buffer.from('a144034200', 'hex'), pub,
    ]),
    format: 'der', type: 'pkcs8',
  });
}
function chavePublica(pub) {
  return crypto.createPublicKey({
    key: Buffer.concat([Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex'), pub]),
    format: 'der', type: 'spki',
  });
}

// RFC 8291: cifra o texto para a inscrição { p256dh, auth } (aes128gcm, um registro só).
// `teste` só existe para conferir com o exemplo do RFC (sal e chave do servidor fixos).
function cifrar(texto, inscricao, teste) {
  const uaPub = deB64u(inscricao.p256dh), segredo = deB64u(inscricao.auth);
  if (uaPub.length !== 65 || uaPub[0] !== 4 || segredo.length !== 16) throw new Error('inscrição inválida');
  let asPriv, asPub;
  if (teste && teste.asPriv) { asPriv = chavePrivada(deB64u(teste.asPriv), deB64u(teste.asPub)); asPub = deB64u(teste.asPub); }
  else {
    const par = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    asPriv = par.privateKey;
    asPub = par.publicKey.export({ type: 'spki', format: 'der' }).subarray(-65);
  }
  const sal = teste && teste.sal ? deB64u(teste.sal) : crypto.randomBytes(16);
  const ecdh = crypto.diffieHellman({ privateKey: asPriv, publicKey: chavePublica(uaPub) });
  // IKM = HKDF(auth, ecdh, "WebPush: info" 00 ua_public as_public, 32)
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdh, segredo, Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, sal, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, sal, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const cifrado = Buffer.concat([c.update(Buffer.concat([Buffer.from(texto, 'utf8'), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096, 0);
  return Buffer.concat([sal, rs, Buffer.from([asPub.length]), asPub, cifrado]);
}

// RFC 8292: o cabeçalho Authorization com o JWT (ES256) assinado pela chave VAPID
function vapid(endpoint, pubB64, privB64, contato) {
  const pub = deB64u(pubB64), priv = deB64u(privB64);
  if (pub.length !== 65 || priv.length !== 32) throw new Error('chave VAPID inválida');
  const u = new URL(endpoint);
  const cab = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const corpo = b64u(JSON.stringify({ aud: `${u.protocol}//${u.host}`, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contato }));
  const assinatura = crypto.sign('sha256', Buffer.from(`${cab}.${corpo}`), { key: chavePrivada(priv, pub), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${cab}.${corpo}.${b64u(assinatura)}, k=${b64u(pub)}`;
}

// só os serviços de push dos navegadores (nunca um endereço qualquer)
const HOSTS_PUSH = /^(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/i;
function endpointValido(endpoint) {
  try { const u = new URL(endpoint); return u.protocol === 'https:' && HOSTS_PUSH.test(u.hostname) && !u.port; } catch { return false; }
}

// envia; devolve o status HTTP do serviço de push (201 = entregue ao serviço; 404/410 = inscrição morta)
async function enviar(inscricao, dados, { pub, priv, contato, ttl = 6 * 3600, urgencia = 'high', topico = null, prazoMs = 8000, endpointLivre = false } = {}) {
  if (!endpointLivre && !endpointValido(inscricao.endpoint)) return 0;
  const corpo = cifrar(JSON.stringify(dados), inscricao);
  const cab = { Authorization: vapid(inscricao.endpoint, pub, priv, contato), 'Content-Type': 'application/octet-stream',
    'Content-Encoding': 'aes128gcm', TTL: String(ttl), Urgency: urgencia };
  if (topico) cab.Topic = topico;                      // no aparelho desligado, a mensagem nova substitui a velha
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), prazoMs);
  try { const r = await fetch(inscricao.endpoint, { method: 'POST', headers: cab, body: corpo, signal: ctl.signal }); return r.status; }
  catch { return -1; }
  finally { clearTimeout(t); }
}

module.exports = { cifrar, vapid, enviar, endpointValido, b64u, deB64u };
