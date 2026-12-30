/* ═══════════ moviTec — ABRIR SEM SINAL ═══════════════════════════════════

   Guarda o "esqueleto" do moviTec (a página, os scripts e as fontes) para o
   app abrir mesmo sem internet, no subsolo ou na zona rural.

   Escopo só do moviTec (/campo.html): o /sw.js da raiz é o do MoviApp
   (notificações) e não é mexido.

   O que este arquivo NÃO faz: não guarda nem repete nada de /api, do
   Supabase, de mapas ou de envio de dados. Esses pedidos passam direto. Os
   dados das OS e o que o técnico faz sem sinal ficam guardados pela própria
   página (IndexedDB), não aqui.

   A página abre na hora com a guardada e a nova é buscada por trás; se mudou,
   a página recebe "versão nova" e o técnico atualiza quando quiser (nunca no
   meio de um atendimento). Só na primeira vez (nada guardado) ela vem da rede.

   Mapa: os pedaços que o técnico VIU com sinal ficam guardados (até 600) e
   aparecem quando falta sinal. Nada é baixado antes (as regras do
   OpenStreetMap proíbem baixar áreas inteiras); com sinal, o pedido é o normal.

   Notificações: o servidor só manda o que o técnico precisa saber (e só o
   número da OS); aqui SEMPRE aparece uma notificação para cada envio. */
const VERSAO = 'movitec-v6';
const PAGINA = '/campo.html';
const LOCAIS = ['/campo.html', '/inatividade.js', '/ponto-nucleo.js', '/leitor-codigo.js', '/movitec-favicon.svg', '/movitec-icon.svg', '/movitec-icon-32.png', '/movitec-icon-180.png',
  '/movitec.webmanifest', '/movitec-icon-192.png', '/movitec-icon-512.png', '/movitec-icon-maskable-512.png', '/movitec-badge-96.png'];
const FONTES_CSS = 'https://fonts.googleapis.com/css2?family=Archivo:wght@500;600;700;800&family=Inter+Tight:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;700&display=swap';
const EXTERNOS = [
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2',
  'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css',
  'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js',
  FONTES_CSS,
];
// só estes caminhos do jsDelivr (as bibliotecas que o moviTec carrega)
const CDN_OK = ['/npm/@supabase/supabase-js@2', '/npm/leaflet@1.9.4/dist/'];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSAO);
    // um arquivo que falhar não impede os outros (pode estar instalando com sinal fraco)
    await Promise.all([...LOCAIS, ...EXTERNOS].map(async u => {
      try {
        const r = await fetch(u, { cache: 'no-cache', mode: u.startsWith('/') ? 'same-origin' : 'cors', credentials: 'omit' });
        if (r && r.ok) await c.put(u, r);
      } catch (err) {}
    }));
    // sem a página guardada, esta versão não assume: a anterior continua (e o app continua abrindo sem sinal)
    if (!(await c.match(PAGINA))) throw new Error('página não guardada');
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('movitec-') && k !== VERSAO) await caches.delete(k);
    await self.clients.claim();
  })());
});

const comPrazo = (p, ms) => Promise.race([p, new Promise((_, nao) => setTimeout(() => nao(new Error('sem resposta')), ms))]);

// a página: abre na hora com a guardada; a nova vem por trás e, se mudou, a página é avisada
async function pagina(e) {
  const c = await caches.open(VERSAO);
  const guardada = await c.match(PAGINA);
  const rede = fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' });
  if (guardada) {
    const velhaP = guardada.clone().text();            // copia antes: a guardada vai para a tela e não pode ser lida de novo
    e.waitUntil((async () => {
      try {
        const r = await rede;
        if (!r || !r.ok || r.type !== 'basic') return;
        const [nova, velha] = await Promise.all([r.clone().text(), velhaP]);
        await c.put(PAGINA, r);
        if (nova !== velha) await avisarVersao();
      } catch (err) {}
    })());
    return guardada;
  }
  // primeira vez (nada guardado): da rede, com até 8 s
  try {
    const r = await comPrazo(rede, 8000);
    if (r && r.ok && r.type === 'basic') e.waitUntil(c.put(PAGINA, r.clone()));
    return r;
  } catch (err) {
    const g = await c.match(PAGINA);
    if (g) return g;
    throw err;
  }
}
// a página pode ainda estar abrindo: tenta por alguns segundos
async function avisarVersao() {
  for (let i = 0; i < 15; i++) {
    const cs = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter(x => new URL(x.url).pathname === PAGINA);
    if (cs.length) { cs.forEach(x => x.postMessage({ tipo: 'movitec-versao' })); return; }
    await new Promise(ok => setTimeout(ok, 1000));
  }
}
// "Recarregar o app" em Mais: busca a página nova agora e só então a tela recarrega
self.addEventListener('message', e => {
  if (!e.data || e.data.tipo !== 'movitec-atualizar') return;
  e.waitUntil((async () => {
    try {
      const r = await comPrazo(fetch(PAGINA, { cache: 'reload', credentials: 'same-origin' }), 10000);
      if (r && r.ok) await (await caches.open(VERSAO)).put(PAGINA, r);
    } catch (err) {}
    if (e.source) e.source.postMessage({ tipo: 'movitec-atualizado' });
  })());
});

// mapa: o pedido normal (o navegador respeita o cache do OpenStreetMap); guarda o que foi visto e usa só sem sinal
const MAPA = 'mapa-movitec', MAPA_MAX = 600;
let _mapaNovos = 0;
async function tile(e) {
  const rede = fetch(e.request);
  rede.catch(() => {});
  try {
    const r = await comPrazo(rede, 8000);                // sinal fraco: depois de 8 s, mostra o guardado (se tiver)
    if (r && r.ok && r.type === 'cors') {
      const copia = r.clone();                         // copia já: a resposta vai para a tela e não pode ser lida de novo
      e.waitUntil((async () => {
        try {
          const c = await caches.open(MAPA);
          await c.put(e.request.url, copia);
          if (++_mapaNovos % 40 === 0) { const ks = await c.keys(); for (const k of ks.slice(0, Math.max(0, ks.length - MAPA_MAX))) await c.delete(k); }
        } catch (err) {}
      })());
    }
    return r;
  } catch (err) {
    const g = await caches.match(e.request.url, { cacheName: MAPA });
    if (g) return g;
    return rede;                                       // nada guardado: espera a rede (ou falha como antes)
  }
}

// scripts, estilos e ícones: responde com o guardado e atualiza por trás
async function guardadoEAtualiza(e) {
  const c = await caches.open(VERSAO);
  const guardada = await c.match(e.request, { ignoreVary: true });
  const rede = fetch(e.request).then(r => { if (r && (r.ok || r.type === 'opaque')) c.put(e.request, r.clone()); return r; }).catch(() => null);
  if (guardada) { e.waitUntil(rede); return guardada; }
  return (await rede) || Response.error();
}

// arquivos de fonte não mudam: guardado primeiro
async function guardadoPrimeiro(e) {
  const c = await caches.open(VERSAO);
  const guardada = await c.match(e.request, { ignoreVary: true });
  if (guardada) return guardada;
  const r = await fetch(e.request);
  if (r && (r.ok || r.type === 'opaque')) c.put(e.request, r.clone());
  return r;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;                                  // envio de dados passa direto
  let u; try { u = new URL(req.url); } catch (err) { return; }
  if (u.origin === self.location.origin) {
    if (req.mode === 'navigate' && u.pathname === PAGINA) { e.respondWith(pagina(e)); return; }
    if (LOCAIS.includes(u.pathname) && u.pathname !== PAGINA) { e.respondWith(guardadoEAtualiza(e)); return; }
    return;                                                          // /api e o resto: direto
  }
  if (u.hostname === 'cdn.jsdelivr.net' && CDN_OK.some(p => u.pathname.startsWith(p))) { e.respondWith(guardadoEAtualiza(e)); return; }
  if (u.hostname === 'fonts.googleapis.com') { e.respondWith(guardadoEAtualiza(e)); return; }
  if (u.hostname === 'fonts.gstatic.com') { e.respondWith(guardadoPrimeiro(e)); return; }
  if (/(^|\.)tile\.openstreetmap\.org$/.test(u.hostname)) { e.respondWith(tile(e)); return; }
  // Supabase, satélite, IXC e qualquer outro: direto, sem guardar
});

// notificação do servidor (OS nova, retirada, mudada…): sempre mostra; o app aberto atualiza a lista
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = {}; }
  const titulo = String(d.titulo || 'moviTec').slice(0, 80);
  const opcoes = {
    body: String(d.texto || 'Há novidades nas suas OS. Toque para abrir.').slice(0, 300),
    icon: '/movitec-icon-192.png', badge: '/movitec-badge-96.png',
    tag: String(d.tag || 'movitec').slice(0, 64), renotify: true, vibrate: [180, 80, 180],
    data: { url: PAGINA, conversa: Number(d.conversa) || null },           // mensagem da central: abre a conversa da OS
  };
  e.waitUntil((async () => {
    await self.registration.showNotification(titulo, opcoes);
    const cs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    cs.filter(x => new URL(x.url).pathname === PAGINA).forEach(x => x.postMessage({ tipo: 'movitec-push' }));
  })());
});
// tocou na notificação: abre o moviTec (ou traz para a frente o que já está aberto)
self.addEventListener('notificationclick', e => {
  const conversa = (e.notification.data && Number(e.notification.data.conversa)) || null;
  e.notification.close();
  e.waitUntil((async () => {
    const cs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const aberto = cs.find(x => new URL(x.url).pathname === PAGINA);
    if (aberto) { try { await aberto.focus(); } catch (err) {} aberto.postMessage({ tipo: 'movitec-push', conversa }); return; }
    await self.clients.openWindow(PAGINA + (conversa ? '?conversa=' + conversa : ''));
  })());
});
