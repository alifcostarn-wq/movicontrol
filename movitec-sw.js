/* ═══════════ moviTec — ABRIR SEM SINAL ═══════════════════════════════════

   Guarda o "esqueleto" do moviTec (a página, os scripts e as fontes) para o
   app abrir mesmo sem internet, no subsolo ou na zona rural.

   Escopo só do moviTec (/campo.html): o /sw.js da raiz é o do MoviApp
   (notificações) e não é mexido.

   O que este arquivo NÃO faz: não guarda nem repete nada de /api, do
   Supabase, de mapas ou de envio de dados. Esses pedidos passam direto. Os
   dados das OS e o que o técnico faz sem sinal ficam guardados pela própria
   página (IndexedDB), não aqui.

   A página vem da rede primeiro, com até 4 s de espera; sem resposta, abre a
   guardada. Assim uma versão nova chega assim que houver sinal. */
const VERSAO = 'movitec-v2';
const PAGINA = '/campo.html';
const LOCAIS = ['/campo.html', '/inatividade.js', '/movitec-favicon.svg', '/movitec-icon.svg', '/movitec-icon-32.png', '/movitec-icon-180.png',
  '/movitec.webmanifest', '/movitec-icon-192.png', '/movitec-icon-512.png', '/movitec-icon-maskable-512.png'];
const FONTES_CSS = 'https://fonts.googleapis.com/css2?family=Archivo:wght@500;600;700;800&family=Inter+Tight:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;700&display=swap';
const EXTERNOS = [
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2',
  'https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js',
  'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css',
  'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js',
  FONTES_CSS,
];
// só estes caminhos do jsDelivr (as bibliotecas que o moviTec carrega)
const CDN_OK = ['/npm/@supabase/supabase-js@2', '/npm/@zxing/library@0.21.3/', '/npm/leaflet@1.9.4/dist/'];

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

// a página: rede primeiro (até 4 s), senão a guardada
async function pagina(e) {
  const c = await caches.open(VERSAO);
  const rede = fetch(e.request).then(r => { if (r && r.ok && r.type === 'basic') c.put(PAGINA, r.clone()); return r; });
  e.waitUntil(rede.catch(() => {}));
  try {
    const r = await comPrazo(rede, 4000);
    if (r && r.ok) return r;
    return (await c.match(PAGINA)) || r;
  } catch (err) {
    const guardada = await c.match(PAGINA);
    if (guardada) return guardada;
    throw err;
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
  // Supabase, mapas, IXC e qualquer outro: direto, sem guardar
});
