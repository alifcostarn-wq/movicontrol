// ============================================================================
// MEDIDOR DE CPU POR ROTA — para achar quem gasta
// ----------------------------------------------------------------------------
// Em 12/2026 o plano gratuito da Vercel (4 h de CPU ativa por mês) estourou e
// o sistema inteiro ficou fora do ar. Este medidor diz QUEM consome: soma, por
// dia, rota e ação, quantas chamadas houve e quanto de CPU cada uma usou
// (process.cpuUsage), e quanto custou carregar o código quando a instância
// nasce (acao "carga": Node + todos os imports da rota).
//
// Junta na memória e grava no banco (rpc api_cpu_somar) na primeira chamada da
// instância e depois no máximo a cada 20 s, sempre depois de a resposta já ter
// saído. Medir nunca derruba nem atrasa a rota.
//
// Atenção ao ler os números: com chamadas simultâneas na mesma instância
// (Fluid), a CPU de uma pode entrar na conta da outra, e o trabalho que segue
// em segundo plano depois da resposta (waitUntil) fica de fora. Serve para
// comparar rotas; quem pausa a conta é o medidor da própria Vercel.
// Desligar: variável de ambiente MEDIR_CPU=0.
// ============================================================================

const ENVIAR_CADA_MS = 20000;
const fila = new Map();
let cargaMedida = false;
let primeiroEnvio = true;
let ultimoEnvio = Date.now();

const ligado = () => process.env.MEDIR_CPU !== '0';

function somar(rota, acao, cpuUs, wallMs) {
  const k = rota + '\u0000' + acao;
  const x = fila.get(k) || { rota, acao, n: 0, cpu: 0, wall: 0 };
  x.n += 1;
  x.cpu += cpuUs / 1000;
  x.wall += wallMs;
  fila.set(k, x);
}

// Ação da chamada, sem ler dado de ninguém: o nome da ação (acao), o tipo de
// evento do webhook da Evolution (event) ou ?acao= na URL.
export function acaoDaChamada(req) {
  try {
    const b = req && req.body && typeof req.body === 'object' ? req.body : {};
    if (typeof b.acao === 'string' && b.acao) return b.acao.slice(0, 60);
    if (typeof b.event === 'string' && b.event) return 'webhook:' + b.event.slice(0, 40);
    const q = req && req.query;
    if (q && typeof q.acao === 'string' && q.acao) return q.acao.slice(0, 60);
    if (req && typeof req.url === 'string') {
      const m = req.url.match(/[?&]acao=([^&]{1,60})/);
      if (m) return decodeURIComponent(m[1]).slice(0, 60);
    }
  } catch { /* sem ação conhecida */ }
  return '-';
}

async function enviar() {
  if (!fila.size) return;
  const url = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const chave = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  const itens = [...fila.values()].map(x => ({
    rota: x.rota, acao: x.acao, n: x.n, cpu: Math.round(x.cpu * 10) / 10, wall: Math.round(x.wall),
  }));
  fila.clear();
  ultimoEnvio = Date.now();
  if (!url || !chave) return;
  try {
    await fetch(`${url}/rest/v1/rpc/api_cpu_somar`, {
      method: 'POST',
      headers: { apikey: chave, Authorization: `Bearer ${chave}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_itens: itens }),
      signal: AbortSignal.timeout(5000),          // nem segura a função se o banco não responder
    });
  } catch { /* medir nunca derruba nada */ }
}

// Mede as etapas de dentro de uma chamada (ex.: cada parte da varredura do
// MoviTalk): cada etapa(nome) grava a CPU gasta desde a etapa anterior. Fica na
// rota "parte", separada: essa CPU JÁ está somada na chamada que a rodou —
// somar "parte" com as outras rotas contaria duas vezes.
export function medirEtapas(prefixo) {
  if (!ligado()) return () => {};
  let c0 = process.cpuUsage(), t0 = Date.now();
  return function etapa(nome) {
    try {
      const d = process.cpuUsage(c0);
      somar('parte', `${prefixo}:${nome}`.slice(0, 60), d.user + d.system, Date.now() - t0);
      c0 = process.cpuUsage(); t0 = Date.now();
    } catch { /* medir nunca derruba nada */ }
  };
}

// Embrulha o handler da rota: export default medirCpu('nome-da-rota', handler)
export function medirCpu(rota, handler) {
  return async function medido(req, res) {
    if (!ligado()) return handler(req, res);
    const c0 = process.cpuUsage();
    const t0 = Date.now();
    if (!cargaMedida) {
      cargaMedida = true;
      const c = process.cpuUsage();          // CPU do processo até aqui: Node + carregar o código
      somar(rota, 'carga', c.user + c.system, 0);
    }
    const acao = acaoDaChamada(req);
    try {
      return await handler(req, res);
    } finally {
      try {
        const d = process.cpuUsage(c0);
        somar(rota, acao, d.user + d.system, Date.now() - t0);
        if (primeiroEnvio || Date.now() - ultimoEnvio >= ENVIAR_CADA_MS || fila.size >= 40) {
          primeiroEnvio = false;
          await enviar();
        }
      } catch { /* medir nunca derruba nada */ }
    }
  };
}
