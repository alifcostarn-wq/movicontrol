import { medirCpu } from './_cpu.js';
import { groqChat } from './_groq.js';
import { AwsClient } from 'aws4fetch';

async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-ixc-url, x-ixc-token, x-ixc-user, x-ixc-endpoint, x-ixc-secret, x-ixc-method, x-target');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  // ============================================================
  // R2 LIST — fotos de uma OS para o MoviOne (Campo › Assinaturas e fotos)
  // Acionado pelo header x-target: r2-list · body { os_id }
  // Exige a sessão de quem pede (administrador ou operador do MoviOne) e
  // devolve links temporários (10 min): o endereço do R2 não é público, e a
  // foto da casa do cliente não pode ficar aberta para quem souber o número da
  // OS. (Antes ficava depois da exigência dos cabeçalhos do IXC e nunca rodava.)
  // ============================================================
  if ((req.headers['x-target'] || '').toLowerCase() === 'r2-list') {
    const SUPA_URL = process.env.SUPABASE_URL || 'https://mgtetsmcswdtvsgewcen.supabase.co';
    const SRV = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    const token = String(req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) return res.status(401).json({ error: 'Entre no MoviOne para ver as fotos.' });
    let perfil = null;
    try {
      const rv = await fetch(`${SUPA_URL}/auth/v1/user`, { headers: { apikey: SRV, Authorization: `Bearer ${token}` } });
      if (!rv.ok) return res.status(401).json({ error: 'Sessão expirada: entre de novo no MoviOne.' });
      const u = await rv.json();
      const rp = await fetch(`${SUPA_URL}/rest/v1/perfis?id=eq.${encodeURIComponent(u.id)}&select=perfil`, { headers: { apikey: SRV, Authorization: `Bearer ${SRV}` } });
      const pj = await rp.json();
      perfil = Array.isArray(pj) && pj[0] ? pj[0].perfil : null;
    } catch (e) { return res.status(401).json({ error: 'Não consegui conferir a sessão.' }); }
    if (!['admin', 'operador'].includes(perfil)) return res.status(403).json({ error: 'Sem acesso às fotos das visitas.' });
    const osId = Number((req.body || {}).os_id);
    if (!Number.isInteger(osId) || osId <= 0) return res.status(400).json({ error: 'os_id inválido.' });
    const R2_ACCOUNT  = process.env.R2_ACCOUNT_ID        || '';
    const R2_KEY      = process.env.R2_ACCESS_KEY_ID     || '';
    const R2_SECRET   = process.env.R2_SECRET_ACCESS_KEY || '';
    const R2_BUCKET   = process.env.R2_BUCKET_NAME       || 'movionfotos';
    const R2_ENDPOINT = (process.env.R2_ENDPOINT || `https://${R2_ACCOUNT}.r2.cloudflarestorage.com`).replace(/\/$/, '');
    if (!R2_KEY || !R2_SECRET) return res.status(500).json({ error: 'Armazenamento de fotos (R2) não configurado.' });
    const aws = new AwsClient({ accessKeyId: R2_KEY, secretAccessKey: R2_SECRET, service: 's3', region: 'auto' });
    try {
      const prefixo = `fotos/OS_${osId}/`;
      const r2 = await aws.fetch(`${R2_ENDPOINT}/${R2_BUCKET}?list-type=2&prefix=${encodeURIComponent(prefixo)}`);
      if (!r2.ok) return res.status(502).json({ error: `R2 ${r2.status} ao listar as fotos.` });
      const xml = await r2.text();
      const chaves = [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map(m => m[1]).filter(k => k.startsWith(prefixo)).slice(0, 40);
      const fotos = [];
      for (const k of chaves) {
        const url = new URL(`${R2_ENDPOINT}/${R2_BUCKET}/${k.split('/').map(encodeURIComponent).join('/')}`);
        url.searchParams.set('X-Amz-Expires', '600');
        const assinado = await aws.sign(new Request(url, { method: 'GET' }), { aws: { signQuery: true } });
        fotos.push({ key: k, nome: k.split('/').pop(), url: assinado.url });
      }
      return res.status(200).json({ ok: true, fotos });
    } catch (e) {
      return res.status(502).json({ error: 'Erro ao listar as fotos: ' + String(e.message || e).slice(0, 160) });
    }
  }

  // ============================================================
  // FROTA — fotos do comprovante de abastecimento (cupom, nota)
  // x-target: frota-anexo     · body { foto_base64, extensao } → { chave }
  // x-target: frota-anexo-url · body { chaves: [...] }          → { fotos: [{ chave, url }] }
  // Quem pode é o próprio banco que diz (rpc frota_acesso, com a sessão de quem
  // pede): enviar = escritório que edita a frota ou técnico ativo do moviTec;
  // ver = quem vê a frota no MoviOne. O R2 não é público: a foto só abre por
  // link assinado de 10 minutos.
  // ============================================================
  const alvoFrota = (req.headers['x-target'] || '').toLowerCase();
  if (alvoFrota === 'frota-anexo' || alvoFrota === 'frota-anexo-url') {
    const SUPA_URL = process.env.SUPABASE_URL || 'https://mgtetsmcswdtvsgewcen.supabase.co';
    const SRV = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    const token = String(req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) return res.status(401).json({ error: 'Entre de novo para enviar ou ver as fotos.' });
    let acesso = null;
    try {
      const ra = await fetch(`${SUPA_URL}/rest/v1/rpc/frota_acesso`, {
        method: 'POST',
        headers: { apikey: SRV, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (ra.status === 401) return res.status(401).json({ error: 'Sessão expirada: entre de novo.' });
      if (!ra.ok) return res.status(502).json({ error: 'Não consegui conferir seu acesso à frota.' });
      acesso = await ra.json();
    } catch (e) { return res.status(502).json({ error: 'Não consegui conferir seu acesso à frota.' }); }

    const R2_ACCOUNT  = process.env.R2_ACCOUNT_ID        || '';
    const R2_KEY      = process.env.R2_ACCESS_KEY_ID     || '';
    const R2_SECRET   = process.env.R2_SECRET_ACCESS_KEY || '';
    const R2_BUCKET   = process.env.R2_BUCKET_NAME       || 'movionfotos';
    const R2_ENDPOINT = (process.env.R2_ENDPOINT || `https://${R2_ACCOUNT}.r2.cloudflarestorage.com`).replace(/\/$/, '');
    if (!R2_KEY || !R2_SECRET) return res.status(500).json({ error: 'Armazenamento de fotos (R2) não configurado.' });
    const aws = new AwsClient({ accessKeyId: R2_KEY, secretAccessKey: R2_SECRET, service: 's3', region: 'auto' });
    const CHAVE_FROTA = /^frota\/[0-9]{4}\/[0-9]{2}\/[A-Za-z0-9_-]+\.(jpg|png|webp)$/;
    const urlDe = k => `${R2_ENDPOINT}/${R2_BUCKET}/${k.split('/').map(encodeURIComponent).join('/')}`;

    if (alvoFrota === 'frota-anexo') {
      if (!['editar', 'tecnico'].includes(acesso)) return res.status(403).json({ error: 'Seu usuário não pode enviar fotos da frota.' });
      const b = req.body || {};
      const base64 = String(b.foto_base64 || '').replace(/^data:image\/[a-z]+;base64,/i, '');
      if (!base64) return res.status(400).json({ error: 'Foto ausente.' });
      const buf = Buffer.from(base64, 'base64');
      if (buf.length < 100 || buf.length > 3 * 1024 * 1024) return res.status(413).json({ error: 'A foto precisa ter até 3 MB.' });
      // o tipo vem dos bytes, não do que o aparelho diz
      const ext = buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF ? 'jpg'
        : buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])) ? 'png'
        : buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP' ? 'webp' : null;
      if (!ext) return res.status(415).json({ error: 'Envie uma foto JPG, PNG ou WEBP.' });
      const agora = new Date();
      const chave = `frota/${agora.getUTCFullYear()}/${String(agora.getUTCMonth() + 1).padStart(2, '0')}/`
        + `${agora.getTime()}_${Math.random().toString(36).slice(2, 10)}.${ext}`;
      const tipo = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      try {
        const r2 = await aws.fetch(urlDe(chave), { method: 'PUT', headers: { 'Content-Type': tipo }, body: buf });
        if (!r2.ok) return res.status(502).json({ error: `R2 ${r2.status} ao guardar a foto.` });
      } catch (e) { return res.status(502).json({ error: 'Erro ao guardar a foto: ' + String(e.message || e).slice(0, 160) }); }
      return res.status(200).json({ ok: true, chave, tipo, tamanho: buf.length });
    }

    if (!['editar', 'ver'].includes(acesso)) return res.status(403).json({ error: 'Seu usuário não pode ver as fotos da frota.' });
    const chaves = [...new Set(Array.isArray((req.body || {}).chaves) ? req.body.chaves : [])].map(String).filter(k => CHAVE_FROTA.test(k)).slice(0, 20);
    try {
      const fotos = [];
      for (const k of chaves) {
        const url = new URL(urlDe(k));
        url.searchParams.set('X-Amz-Expires', '600');
        const assinado = await aws.sign(new Request(url, { method: 'GET' }), { aws: { signQuery: true } });
        fotos.push({ chave: k, url: assinado.url });
      }
      return res.status(200).json({ ok: true, fotos });
    } catch (e) {
      return res.status(502).json({ error: 'Erro ao preparar as fotos: ' + String(e.message || e).slice(0, 160) });
    }
  }

  // ============================================================
  // SUPABASE ADMIN - cria o tecnico INTEIRAMENTE no servidor.
  // Nenhum signUp roda no navegador => a sessao do admin nunca e afetada.
  // Acionado pelo header x-target: supabase-admin
  // Requer a variavel de ambiente SUPABASE_SERVICE_ROLE_KEY (Vercel).
  // ============================================================
  if ((req.headers['x-target'] || '').toLowerCase() === 'supabase-admin') {
    const SUPA_URL = process.env.SUPABASE_URL || 'https://mgtetsmcswdtvsgewcen.supabase.co';
    const SRV = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    if (!SRV) return res.status(500).json({ error: 'SUPABASE_SERVICE_ROLE_KEY nao configurada no servidor (Vercel > Settings > Environment Variables).' });
    const b = req.body || {};
    const srvH = { 'apikey': SRV, 'Authorization': `Bearer ${SRV}`, 'Content-Type': 'application/json' };

    // 1) Valida que o solicitante e admin/operador (protege o endpoint)
    const token = (b.access_token || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '')) || '';
    if (!token) return res.status(401).json({ error: 'Token do solicitante ausente.' });
    let callerId = null;
    try {
      const rv = await fetch(`${SUPA_URL}/auth/v1/user`, { headers: { 'apikey': SRV, 'Authorization': `Bearer ${token}` } });
      if (!rv.ok) return res.status(401).json({ error: 'Sessao do solicitante invalida.' });
      const vu = await rv.json();
      callerId = vu.id;
    } catch (e) { return res.status(401).json({ error: 'Falha ao validar solicitante.' }); }
    let callerPerfil = null;
    try {
      const rp = await fetch(`${SUPA_URL}/rest/v1/perfis?id=eq.${callerId}&select=perfil`, { headers: srvH });
      const pj = await rp.json();
      callerPerfil = Array.isArray(pj) && pj[0] ? pj[0].perfil : null;
    } catch (e) {}
    if (!['admin', 'operador'].includes(callerPerfil)) {
      return res.status(403).json({ error: 'Apenas administradores podem cadastrar tecnicos.' });
    }

    if (b.action === 'criar_tecnico') {
      const email = (b.email || '').trim().toLowerCase();
      const senha = b.senha || '';
      const nome  = (b.nome || '').trim();
      const telefone = b.telefone || null;
      const status = b.status || 'ativo';
      if (!email || !senha || !nome) return res.status(400).json({ error: 'Informe nome, e-mail e senha.' });
      if (senha.length < 6) return res.status(400).json({ error: 'A senha precisa ter ao menos 6 caracteres.' });

      // 2) Cria o login via Admin API (no servidor — nao mexe em sessao alguma)
      let userId = null;
      try {
        const ru = await fetch(`${SUPA_URL}/auth/v1/admin/users`, {
          method: 'POST', headers: srvH,
          body: JSON.stringify({ email, password: senha, email_confirm: true, user_metadata: { nome } })
        });
        const tu = await ru.text(); let du; try { du = JSON.parse(tu); } catch { du = {}; }
        if (!ru.ok) {
          const msg = du.msg || du.message || du.error_description || tu.slice(0, 200);
          if (/already|exist|registered|duplicate/i.test(msg)) {
            return res.status(409).json({ error: 'Este e-mail ja esta cadastrado. Use outro e-mail.' });
          }
          return res.status(ru.status).json({ error: 'Falha ao criar login: ' + msg });
        }
        userId = du.id || (du.user && du.user.id);
      } catch (e) { return res.status(502).json({ error: 'Erro ao criar login: ' + e.message }); }
      if (!userId) return res.status(502).json({ error: 'Login criado sem ID retornado.' });

      // 3) Perfil = tecnico (upsert; o gatilho ja cria perfil='user')
      try {
        await fetch(`${SUPA_URL}/rest/v1/perfis?on_conflict=id`, {
          method: 'POST', headers: { ...srvH, 'Prefer': 'resolution=merge-duplicates' },
          body: JSON.stringify({ id: userId, nome, perfil: 'tecnico', email })
        });
      } catch (e) {}

      // 4) Registro em campo_tecnicos
      try {
        const rt = await fetch(`${SUPA_URL}/rest/v1/campo_tecnicos`, {
          method: 'POST', headers: { ...srvH, 'Prefer': 'return=representation' },
          body: JSON.stringify({ nome, telefone, status, user_id: userId })
        });
        const tt = await rt.text(); let dt; try { dt = JSON.parse(tt); } catch { dt = {}; }
        if (!rt.ok) return res.status(rt.status).json({ error: 'Login criado, mas falhou em campo_tecnicos: ' + (dt.message || tt.slice(0, 200)) });
        return res.status(200).json({ ok: true, user_id: userId, tecnico: Array.isArray(dt) ? dt[0] : dt });
      } catch (e) { return res.status(502).json({ error: 'Erro ao registrar tecnico: ' + e.message }); }
    }

    return res.status(400).json({ error: 'Acao desconhecida.' });
  }

  // ============================================================
  // GROQ - análises de IA do MoviOne (Inteligência Financeira, Gerente
  // Financeiro, orçamento). Acionado pelo header x-target: groq
  // A chave fica SOMENTE no servidor (GROQ_API_KEY) e o modelo também é
  // escolhido aqui (api/_groq.js): o navegador não escolhe modelo.
  // Exige a sessão de um usuário do MoviOne — antes qualquer um com o
  // endereço usava a chave da Groq da empresa.
  // Body: { messages:[{role,content},...], temperature?, max_tokens? }
  // ============================================================
  if ((req.headers['x-target'] || '').toLowerCase() === 'groq') {
    const SUPA_URL = process.env.SUPABASE_URL || 'https://mgtetsmcswdtvsgewcen.supabase.co';
    const SRV = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    const token = (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) return res.status(401).json({ ok: false, error: 'Faça login no MoviOne para usar a IA.' });
    try {
      const rv = await fetch(`${SUPA_URL}/auth/v1/user`, { headers: { apikey: SRV, Authorization: `Bearer ${token}` } });
      if (!rv.ok) return res.status(401).json({ ok: false, error: 'Sessão expirada. Entre de novo no MoviOne.' });
      const uid = (await rv.json()).id;
      const rp = await fetch(`${SUPA_URL}/rest/v1/perfis?id=eq.${encodeURIComponent(uid)}&select=perfil`,
        { headers: { apikey: SRV, Authorization: `Bearer ${SRV}` } });
      const perfil = ((await rp.json().catch(() => [])) || [])[0]?.perfil;
      if (!perfil || perfil === 'tecnico') return res.status(403).json({ ok: false, error: 'Sem acesso à IA do MoviOne.' });
    } catch (e) {
      return res.status(401).json({ ok: false, error: 'Não consegui validar a sessão.' });
    }
    const b = req.body || {};
    if (!Array.isArray(b.messages) || !b.messages.length) {
      return res.status(400).json({ ok: false, error: 'Campo obrigatorio: messages (array).' });
    }
    try {
      const r = await groqChat({
        messages: b.messages.slice(0, 20),
        temperature: typeof b.temperature === 'number' ? b.temperature : 0.4,
        maxTokens: Math.min(parseInt(b.max_tokens) || 900, 2000),
        origem: 'movione',
      });
      return res.status(200).json({ ok: true, texto: r.texto, modelo: r.modelo, usage: r.usage });
    } catch (e) {
      return res.status(502).json({ ok: false, error: e.message });
    }
  }

  // ============================================================
  // EVOTRIX — REMOVIDO
  // ============================================================
  // Esta ponte mandava WhatsApp em nome da empresa SEM PEDIR LOGIN: quem
  // descobrisse a URL do proxy mandava mensagem para qualquer número. E o
  // canal está fora desde 03/09 — as credenciais do MoviApp e os links de
  // assinatura saíam daqui e não chegavam em ninguém, com o painel dizendo
  // que tinham sido enviados.
  //
  // Todo WhatsApp ao cliente passa pelo MoviTalk (/api/atendimento, ação
  // aviso.enviar): exige a sessão de quem está mandando, sai pelo número com
  // que o cliente já conversa e a mensagem entra na thread dele — a resposta
  // chega para o atendimento com o histórico ao lado.
  // ============================================================

  const ixcUrl    = req.headers['x-ixc-url'];
  const ixcToken  = req.headers['x-ixc-token'];
  const ixcUser   = req.headers['x-ixc-user'] || '';
  const ixcSecret = req.headers['x-ixc-secret'] || '';
  const endpoint  = req.headers['x-ixc-endpoint'];
  const ixcMethod = (req.headers['x-ixc-method'] || 'GET').toUpperCase();
  const params    = req.body?.params || {};
  const rp        = req.body?.rp || params.rp || '100';
  if (!ixcUrl || !ixcToken || !endpoint) {
    return res.status(400).json({ error: 'Missing required headers' });
  }
  const base = ixcUrl.replace(/\/$/, '').replace(/\/adm\.php$/, '');

  // ===== Autenticacao (mesma logica de descoberta, reutilizada por listagem e edicao) =====
  const authCandidates = [];
  if (ixcUser) authCandidates.push({ label: 'Basic user:token',   value: `Basic ${Buffer.from(`${ixcUser}:${ixcToken}`).toString('base64')}` });
  authCandidates.push({             label: 'Basic token:',        value: `Basic ${Buffer.from(`${ixcToken}:`).toString('base64')}` });
  if (ixcUser && ixcSecret) authCandidates.push({ label: 'Basic user:secret', value: `Basic ${Buffer.from(`${ixcUser}:${ixcSecret}`).toString('base64')}` });

  const urlCandidates = [
    `${base}/webservice/v1/${endpoint}`,
    `${base}/adm.php/webservice/v1/${endpoint}`,
  ];

  // ============================================================
  // IXC DOC (ADITIVO) - boleto em PDF e PIX copia-e-cola
  // Acionado pelo header x-target: ixc-doc
  //
  // Por que rota propria: a branch padrao de listagem monta um corpo
  // FIXO (qtype/query/oper/page/rp/sortname/sortorder) e descartaria
  // 'boletos', 'base64', 'tipo_boleto' e 'id_areceber'. Aqui o params
  // vai inteiro para o IXC.
  //
  // Somente leitura: ixcsoft 'listar'. Lista branca de endpoints para
  // nao virar um passthrough generico.
  // ============================================================
  if ((req.headers['x-target'] || '').toLowerCase() === 'ixc-doc') {
    const DOC_PERMITIDOS = ['get_boleto', 'get_pix'];
    if (!DOC_PERMITIDOS.includes(endpoint)) {
      return res.status(400).json({ error: 'Endpoint nao permitido nesta rota.', permitidos: DOC_PERMITIDOS });
    }
    const docBody = JSON.stringify(params);
    const docResults = [];
    for (const url of urlCandidates) {
      for (const { label, value } of authCandidates) {
        try {
          const response = await fetch(url, {
            method: 'POST',
            headers: {
              'Authorization': value,
              'Content-Type': 'application/json',
              'ixcsoft': 'listar',
            },
            body: docBody,
          });
          const text   = await response.text();
          const isHtml = text.trim().startsWith('<');
          docResults.push({ url, auth: label, status: response.status, isHtml, preview: text.slice(0, 200) });
          if (!isHtml && response.status >= 200 && response.status < 400) {
            try {
              const data = JSON.parse(text);
              return res.status(200).json({ ...data, _workingUrl: url, _auth: label });
            } catch {
              // algumas versoes devolvem o base64 cru, fora de JSON
              return res.status(200).json({ raw: text, _workingUrl: url, _auth: label });
            }
          }
        } catch (e) {
          docResults.push({ url, auth: label, error: e.message });
        }
      }
    }
    const got401d = docResults.find(r => r.status === 401 && !r.isHtml);
    const hintD = got401d
      ? `Endpoint correto (${got401d.url}) mas credenciais invalidas. Verifique o token.`
      : docResults.find(r => !r.isHtml)?.preview || 'Nenhum endpoint respondeu como API.';
    return res.status(401).json({ error: 'Consulta de boleto/PIX falhou.', hint: hintD, results: docResults });
  }

  // ============================================================
  // EDICAO (PUT) - ex: limpar MAC do login (ixcsoft: 'editar')
  // O endpoint ja vem com o id: ex "cliente_login/1234"
  // ============================================================
  if (ixcMethod === 'PUT') {
    const editBody = JSON.stringify(params); // payload completo do registro
    const results = [];
    for (const url of urlCandidates) {
      for (const { label, value } of authCandidates) {
        try {
          const response = await fetch(url, {
            method: 'PUT',
            headers: {
              'Authorization': value,
              'Content-Type': 'application/json',
              'ixcsoft': 'editar',
            },
            body: editBody,
          });
          const text   = await response.text();
          const isHtml = text.trim().startsWith('<');
          results.push({ url, auth: label, status: response.status, isHtml, preview: text.slice(0, 200) });
          if (!isHtml && response.status >= 200 && response.status < 400) {
            try {
              const data = JSON.parse(text);
              return res.status(200).json({ ...data, _workingUrl: url, _auth: label });
            } catch { /* not valid JSON */ }
          }
        } catch (e) {
          results.push({ url, auth: label, error: e.message });
        }
      }
    }
    const got401e = results.find(r => r.status === 401 && !r.isHtml);
    const hintE = got401e
      ? `Endpoint correto (${got401e.url}) mas credenciais invalidas. Verifique o token.`
      : results.find(r => !r.isHtml)?.preview || 'Nenhum endpoint respondeu como API.';
    return res.status(401).json({ error: 'Edicao IXC falhou.', hint: hintE, results });
  }

  // ============================================================
  // INCLUSAO (INSERT) - ex: enviar SMS (ixcsoft: 'incluir')
  // POST no endpoint da tabela com o corpo do registro
  // ============================================================
  if (ixcMethod === 'INSERT') {
    const insBody = JSON.stringify(params); // campos do novo registro
    const results = [];
    for (const url of urlCandidates) {
      for (const { label, value } of authCandidates) {
        try {
          const response = await fetch(url, {
            method: 'POST',
            headers: {
              'Authorization': value,
              'Content-Type': 'application/json',
              'ixcsoft': 'incluir',
            },
            body: insBody,
          });
          const text   = await response.text();
          const isHtml = text.trim().startsWith('<');
          results.push({ url, auth: label, status: response.status, isHtml, preview: text.slice(0, 200) });
          if (!isHtml && response.status >= 200 && response.status < 400) {
            try {
              const data = JSON.parse(text);
              return res.status(200).json({ ...data, _workingUrl: url, _auth: label });
            } catch { /* not valid JSON */ }
          }
        } catch (e) {
          results.push({ url, auth: label, error: e.message });
        }
      }
    }
    const got401i = results.find(r => r.status === 401 && !r.isHtml);
    const hintI = got401i
      ? `Endpoint correto (${got401i.url}) mas credenciais invalidas. Verifique o token.`
      : results.find(r => !r.isHtml)?.preview || 'Nenhum endpoint respondeu como API.';
    return res.status(401).json({ error: 'Inclusao IXC falhou.', hint: hintI, results });
  }

  // ============================================================
  // R2 UPLOAD - recebe foto do técnico e salva no Cloudflare R2
  // Acionado pelo header x-target: r2-upload
  // Espera body: { os_id, tecnico_id, foto_base64, extensao, access_token }
  // ============================================================
  if ((req.headers['x-target'] || '').toLowerCase() === 'r2-upload') {
    const R2_ACCOUNT  = process.env.R2_ACCOUNT_ID        || '';
    const R2_KEY      = process.env.R2_ACCESS_KEY_ID     || '';
    const R2_SECRET   = process.env.R2_SECRET_ACCESS_KEY || '';
    const R2_BUCKET   = process.env.R2_BUCKET_NAME       || 'movionfotos';
    const R2_ENDPOINT = process.env.R2_ENDPOINT          || `https://${R2_ACCOUNT}.r2.cloudflarestorage.com`;

    if (!R2_KEY || !R2_SECRET) return res.status(500).json({ error: 'Credenciais R2 não configuradas no Vercel.' });

    const b = req.body || {};
    const { os_id, tecnico_id, foto_base64, extensao = 'jpg', access_token } = b;
    if (!os_id || !foto_base64) return res.status(400).json({ error: 'os_id e foto_base64 são obrigatórios.' });

    // Decodifica base64
    const base64Data = foto_base64.replace(/^data:image\/\w+;base64,/, '');
    const buffer = Buffer.from(base64Data, 'base64');
    const ext = (extensao || 'jpg').toLowerCase().replace(/[^a-z]/g, '');
    const contentType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';

    // Nome do arquivo: fotos/OS_{id}/{timestamp}_{random}.{ext}
    const ts = Date.now();
    const rand = Math.random().toString(36).slice(2, 8);
    const key = `fotos/OS_${os_id}/${ts}_${rand}.${ext}`;

    // Assina a requisição com AWS Signature V4 (compatível com R2)
    const now = new Date();
    const dateStr  = now.toISOString().slice(0,10).replace(/-/g,'');   // YYYYMMDD
    const timeStr  = now.toISOString().replace(/[-:]/g,'').slice(0,15) + 'Z'; // YYYYMMDDTHHmmssZ
    const region   = 'auto';
    const service  = 's3';
    const host     = `${R2_ACCOUNT}.r2.cloudflarestorage.com`;
    const url      = `${R2_ENDPOINT}/${R2_BUCKET}/${key}`;

    // Função de hash/hmac via crypto (Node built-in)
    const crypto = await import('crypto');
    const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
    const hash = (data) => crypto.createHash('sha256').update(data).digest('hex');

    const payloadHash = hash(buffer);
    const canonicalHeaders = `content-type:${contentType}\nhost:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${timeStr}\n`;
    const signedHeaders    = 'content-type;host;x-amz-content-sha256;x-amz-date';
    const canonicalRequest = `PUT\n/${R2_BUCKET}/${key}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
    const credScope = `${dateStr}/${region}/${service}/aws4_request`;
    const stringToSign = `AWS4-HMAC-SHA256\n${timeStr}\n${credScope}\n${hash(canonicalRequest)}`;
    const sigKey = hmac(hmac(hmac(hmac(`AWS4${R2_SECRET}`, dateStr), region), service), 'aws4_request');
    const signature = hmac(sigKey, stringToSign).toString('hex');
    const authHeader = `AWS4-HMAC-SHA256 Credential=${R2_KEY}/${credScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    try {
      const r2Res = await fetch(url, {
        method: 'PUT',
        headers: {
          'Content-Type':          contentType,
          'x-amz-date':            timeStr,
          'x-amz-content-sha256':  payloadHash,
          'Authorization':         authHeader,
          'Content-Length':        String(buffer.length),
        },
        body: buffer,
      });

      if (!r2Res.ok) {
        const txt = await r2Res.text();
        return res.status(502).json({ error: 'Falha no upload R2', detail: txt.slice(0, 300) });
      }

      return res.status(200).json({ ok: true, key, url: `${R2_ENDPOINT}/${R2_BUCKET}/${key}` });
    } catch (e) {
      return res.status(500).json({ error: 'Erro ao enviar para R2: ' + e.message });
    }
  }

  // ============================================================
  // SPEEDTEST DOWNLOAD — gera payload aleatório e envia ao cliente
  // Acionado pelo header x-target: speedtest-down
  // Query param: ?bytes=N (default 5MB, max 20MB)
  // ============================================================
  if ((req.headers['x-target'] || '').toLowerCase() === 'speedtest-down') {
    const bytes = Math.min(20 * 1024 * 1024, Math.max(1024, parseInt(req.query?.bytes || req.body?.bytes || 5 * 1024 * 1024)));
    // Gera buffer aleatório (não compressível — evita distorção por compressão de rede)
    const buf = Buffer.alloc(bytes);
    for (let i = 0; i < bytes; i += 4) buf.writeUInt32BE(Math.random() * 0xFFFFFFFF | 0, i);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(bytes));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Speedtest-Bytes', String(bytes));
    return res.status(200).send(buf);
  }

  // ============================================================
  // SPEEDTEST UPLOAD — recebe payload e responde com tamanho + tempo
  // Acionado pelo header x-target: speedtest-up
  // ============================================================
  if ((req.headers['x-target'] || '').toLowerCase() === 'speedtest-up') {
    const received = req.body ? (Buffer.isBuffer(req.body) ? req.body.length : JSON.stringify(req.body).length) : 0;
    return res.status(200).json({ ok: true, bytes: received, ts: Date.now() });
  }

  const apiBody = JSON.stringify({
    qtype:     params.qtype     || '',
    query:     params.query     || '',
    oper:      params.oper      || '=',
    page:      params.page      || '1',
    rp:        String(rp),
    sortname:  params.sortname  || 'id',
    sortorder: params.sortorder || 'desc',
  });
  const results = [];
  for (const rawUrl of urlCandidates) {
    const url = rawUrl;
    for (const { label, value } of authCandidates) {
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Authorization': value,
            'Content-Type': 'application/json',
            'ixcsoft': 'listar',
          },
          body: apiBody,
        });
        const text   = await response.text();
        const isHtml = text.trim().startsWith('<');
        results.push({ url, auth: label, status: response.status, isHtml, preview: text.slice(0, 200) });
        if (!isHtml && response.status >= 200 && response.status < 400) {
          try {
            const data = JSON.parse(text);
            return res.status(200).json({ ...data, _workingUrl: url, _auth: label });
          } catch { /* not valid JSON */ }
        }
      } catch (e) {
        results.push({ url, auth: label, error: e.message });
      }
    }
  }
  const got401 = results.find(r => r.status === 401 && !r.isHtml);
  const hint = got401
    ? `Endpoint correto (${got401.url}) mas credenciais invalidas. Verifique o token.`
    : results.find(r => !r.isHtml)?.preview || 'Nenhum endpoint respondeu como API.';
  return res.status(401).json({ error: 'Autenticacao falhou.', hint, results });
}

// mede a CPU desta rota (api/_cpu.js) — para o plano da Vercel não estourar
export default medirCpu('ixc-proxy', handler);
