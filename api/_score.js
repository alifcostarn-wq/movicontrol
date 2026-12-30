// ============================================================================
// SCORE DO CLIENTE (0 a 100) E CHANCE DE ATRASAR (só as contas)
// ----------------------------------------------------------------------------
// As fórmulas são as da Inteligência Financeira (index.html: ifPerfilBase,
// ifScore e ifProbabilidades), para o número ser o mesmo nas duas telas. Quem
// mudar de um lado muda do outro.
//
// A chance de atrasar não é palpite: conferirComPassado refaz o score de cada
// cliente como era no fim de cada mês e olha o que aconteceu com a fatura
// seguinte. A curva que sai daí diz, para cada score, quantos chegaram a 3, 7 e
// 15 dias de atraso.
//
// Aqui nada é lido nem gravado. Fatura: { venc, pgto, valor, st, recebido }.
// ============================================================================

const ms = d => { const [a, m, x] = String(d).slice(0, 10).split('-').map(Number); return Date.UTC(a, m - 1, x); };
export const diasEntre = (a, b) => (a && b ? Math.round((ms(b) - ms(a)) / 864e5) : null);
export function somaMeses(ym, n) {
  let [a, m] = ym.split('-').map(Number); m += n;
  while (m > 12) { m -= 12; a++; } while (m < 1) { m += 12; a--; }
  return a + '-' + String(m).padStart(2, '0');
}
const mediana = l => { if (!l.length) return 0; const s = [...l].sort((a, b) => a - b), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
const pct = x => Math.round(x * 100);

/* Linha de cobranca_base() → fatura: [id, cliente, contrato, vencimento, pago em, valor, em aberto, recebido, situação], em centavos. */
export function faturaDaBase([id, cliente, contrato, venc, pago, valor, aberto, recebido, st], hoje) {
  const f = { id: String(id), cliente: String(cliente || ''), contrato: String(contrato || ''), venc, pgto: pago || null, valor: valor / 100, recebido: recebido / 100, st };
  if (st === 'R' || (st === 'P' && f.pgto && !(aberto > 0))) { f.tipo = 'paga'; f.atrasoDias = f.pgto && venc ? Math.max(0, diasEntre(venc, f.pgto)) : 0; }
  else if (st === 'A' || st === 'P') { const dv = diasEntre(venc, hoje); f.tipo = dv > 0 ? 'vencida' : 'aberta'; f.diasVencida = Math.max(0, dv); f.valorFace = f.valor; f.valor = aberto / 100; }
  else f.tipo = 'ignorada';
  return f;
}

// a mesma linha, a partir do registro do IXC (só para conferir uma base com a outra)
export function linhaDoIxc(r) {
  const n = v => { const x = parseFloat(String(v ?? '').replace(',', '.')); return Number.isNaN(x) ? 0 : x; }, data = v => { const d = String(v || '').slice(0, 10); return d && d !== '0000-00-00' ? d : null; };
  const st = String(r.status || '').toUpperCase(), face = n(r.valor), ab = n(r.valor_aberto), aberto = st === 'A' || st === 'P' ? (ab > 0 && ab <= face ? ab : face) : 0, ctr = String(r.id_contrato || '').trim();
  return [r.id, r.id_cliente, ctr && ctr !== '0' ? ctr : '', data(r.data_vencimento), data(r.pagamento_data), Math.round(face * 100), Math.round((st === 'P' ? ab : aberto) * 100), 0, st];
}

/* O comportamento do cliente. `corte` (AAAA-MM): como era no fim daquele mês. */
export function perfilDoCliente(fats, { hoje, corte = null }) {
  const fim = corte ? corte + '-31' : hoje, mes = corte || hoje.slice(0, 7);
  const rel = fats.filter(f => f.tipo !== 'ignorada' && f.venc && f.venc <= fim).map(f => {
    if (!corte || f.tipo !== 'paga' || !f.pgto || f.pgto <= fim) return f;
    const dv = Math.max(0, diasEntre(f.venc, fim));           // naquela época ainda não tinha pago
    return { ...f, tipo: dv > 0 ? 'vencida' : 'aberta', diasVencida: dv, atrasoDias: undefined };
  });
  const pagas = rel.filter(f => f.tipo === 'paga'), vencidas = rel.filter(f => f.tipo === 'vencida'), atrasadas = pagas.filter(f => f.atrasoDias >= 1), p = {};
  p.nPagas = pagas.length; p.nAtrasos = atrasadas.length; p.nVencidas = vencidas.length;
  p.freqAtraso = pagas.length ? atrasadas.length / pagas.length : 0;
  p.mediaAtraso = atrasadas.length ? Math.round(atrasadas.reduce((s, f) => s + f.atrasoDias, 0) / atrasadas.length) : 0;
  p.medianaAtraso = mediana(atrasadas.map(f => f.atrasoDias));
  p.maiorAtraso = atrasadas.length ? Math.max(...atrasadas.map(f => f.atrasoDias)) : 0;
  p.valorMedio = pagas.length ? pagas.reduce((s, f) => s + f.valor, 0) / pagas.length : (rel.length ? rel.reduce((s, f) => s + f.valor, 0) / rel.length : 0);
  p.valorVencido = vencidas.reduce((s, f) => s + f.valor, 0);
  p.maxDiasVencida = vencidas.length ? Math.max(...vencidas.map(f => f.diasVencida)) : 0;
  const m6 = somaMeses(mes, -6) + '-01', m12 = somaMeses(mes, -12) + '-01';
  const freq = l => (l.length ? l.filter(f => f.atrasoDias >= 1).length / l.length : null);
  const fr = freq(pagas.filter(f => f.venc >= m6)), fa = freq(pagas.filter(f => f.venc >= m12 && f.venc < m6));
  p.tendencia = fr != null && fa != null ? (fr < fa - 0.08 ? 'melhora' : fr > fa + 0.08 ? 'piora' : 'estavel') : 'estavel';
  p.seqEmDia = 0;
  for (const f of [...pagas].sort((a, b) => (a.venc < b.venc ? 1 : -1))) { if (f.atrasoDias < 1) p.seqEmDia++; else break; }
  const primeira = rel.length ? rel.reduce((m, f) => (f.venc < m ? f.venc : m), rel[0].venc) : null;
  p.mesesHistorico = primeira ? Math.max(1, Math.round((diasEntre(primeira, fim) || 30) / 30)) : 0;
  return p;
}

export function scoreDe(p) {
  const fatores = []; let s = 100;
  const pen = (v, texto) => { if (v !== 0) { if (texto) fatores.push([Math.round(v), texto]); s += v; } };
  pen(-Math.min(35, p.freqAtraso * 35), `Atrasou ${pct(p.freqAtraso)}% das faturas que pagou`);
  pen(-Math.min(20, (Math.min(p.mediaAtraso, 30) / 30) * 20), p.mediaAtraso ? `Atraso médio de ${p.mediaAtraso} dia${p.mediaAtraso === 1 ? '' : 's'}` : '');
  pen(-Math.min(28, p.nVencidas * 10), p.nVencidas ? `${p.nVencidas} fatura${p.nVencidas === 1 ? ' vencida' : 's vencidas'} em aberto agora` : '');
  pen(-Math.min(10, (Math.min(p.maiorAtraso, 60) / 60) * 10), p.maiorAtraso >= 10 ? `Maior atraso: ${p.maiorAtraso} dias` : '');
  if (p.tendencia === 'piora') pen(-8, 'Piorou nos últimos 6 meses');
  if (p.tendencia === 'melhora') pen(+6, 'Melhorou nos últimos 6 meses');
  if (p.seqEmDia >= 12) pen(+5, `${p.seqEmDia} pagamentos seguidos em dia`);
  if (p.mesesHistorico >= 18 && p.freqAtraso < 0.1) pen(+3, `Cliente há ${p.mesesHistorico} meses com bom histórico`);
  if (p.nPagas === 0 && p.nVencidas === 0) { s = 70; fatores.push([-30, 'Cliente novo, sem histórico de pagamentos']); }
  return { score: Math.max(0, Math.min(100, Math.round(s))), fatores };
}

// a conta da tela para "tende a atrasar" (regra do lembrete antigo e da aba Inteligência)
export function probAtraso(p) {
  let pa = (p.nAtrasos + 1) / (p.nPagas + 2);
  if (p.tendencia === 'piora') pa = Math.min(0.99, pa * 1.25);
  if (p.tendencia === 'melhora') pa *= 0.8;
  if (p.nVencidas > 0) pa = Math.min(0.99, pa + 0.2);
  if (p.seqEmDia >= 6) pa *= 0.7;
  return Math.round(Math.min(99, pa * 100));
}

/* ---------- os quatro modos ---------- */
/* Os cortes saíram do histórico (2.864 faturas de dez/2025 a nov/2026): passaram de
   3 dias de atraso 5% dos que tinham 85 ou mais, 37% entre 70 e 84, 72% entre 50 e
   69 e 81% abaixo de 50. O que separa os dois últimos vem depois: 12% passaram de
   15 dias, contra 46%. */
export const FAIXAS = [
  { faixa: 1, min: 85, max: 100, nome: 'Paga em dia' },
  { faixa: 2, min: 70, max: 84, nome: 'Às vezes esquece' },
  { faixa: 3, min: 50, max: 69, nome: 'Costuma atrasar' },
  { faixa: 4, min: 0, max: 49, nome: 'Risco alto' },
];
export const faixaDoScore = s => (s == null ? 2 : s >= 85 ? 1 : s >= 70 ? 2 : s >= 50 ? 3 : 4);

/* ---------- a chance, conferida com o passado ---------- */
export const LIMITES = [3, 7, 15];
/* Curva que só desce quando o score sobe (regressão isotônica): junta os
   vizinhos fora de ordem até a chance ficar coerente. Sai de 5 em 5 pontos. */
function curva(pares) {
  if (pares.length < 30) return null;
  const porScore = new Map();
  for (const [s, y] of pares) { const c = porScore.get(s) || [0, 0]; c[0] += y; c[1]++; porScore.set(s, c); }
  const blocos = [];
  for (const s of [...porScore.keys()].sort((a, b) => a - b)) {
    blocos.push({ de: s, ate: s, y: porScore.get(s)[0], n: porScore.get(s)[1] });
    while (blocos.length > 1) {
      const b = blocos.at(-1), a = blocos.at(-2);
      if (a.y / a.n >= b.y / b.n && a.n >= 12) break;
      blocos.splice(-2, 2, { de: a.de, ate: b.ate, y: a.y + b.y, n: a.n + b.n });
    }
  }
  const meio = blocos.map(b => [(b.de + b.ate) / 2, (b.y + 0.5) / (b.n + 1)]), em = s => {
    if (s <= meio[0][0]) return meio[0][1]; if (s >= meio.at(-1)[0]) return meio.at(-1)[1];
    const i = meio.findIndex(m => m[0] >= s), [x0, y0] = meio[i - 1], [x1, y1] = meio[i];
    return y0 + (y1 - y0) * (s - x0) / ((x1 - x0) || 1);
  };
  return Array.from({ length: 21 }, (_, i) => Math.round(em(i * 5) * 100));
}
export function chanceNaCurva(c, score) {
  if (!Array.isArray(c) || c.length !== 21) return null;
  const s = Math.max(0, Math.min(100, Number(score) || 0)), i = Math.min(19, Math.floor(s / 5));
  return Math.round(c[i] + (c[i + 1] - c[i]) * (s - i * 5) / 5);
}
/* porCliente: Map cliente → faturas. Para cada mês fechado, o score que o
   cliente tinha e o atraso da primeira fatura do mês seguinte. */
export function conferirComPassado(porCliente, { hoje, meses = 8 }) {
  const pares = LIMITES.map(() => []), faixas = FAIXAS.map(f => ({ faixa: f.faixa, nome: f.nome, n: 0, atrasos: [], passou: LIMITES.map(() => [0, 0]) }));
  for (let k = meses; k >= 1; k--) {
    const corte = somaMeses(hoje.slice(0, 7), -k), prox = somaMeses(corte, 1);
    for (const fats of porCliente.values()) {
      const alvo = fats.filter(f => f.tipo !== 'ignorada' && f.venc && f.venc.slice(0, 7) === prox).sort((a, b) => (a.venc < b.venc ? -1 : 1))[0];
      if (!alvo) continue;
      const p = perfilDoCliente(fats, { hoje, corte }); if (p.nPagas + p.nVencidas < 2) continue;
      const { score } = scoreDe(p), fx = faixas[faixaDoScore(score) - 1], paga = alvo.tipo === 'paga', atraso = paga ? alvo.atrasoDias : diasEntre(alvo.venc, hoje);
      if (!paga && atraso < LIMITES[0]) continue;              // ainda não dá para saber
      fx.n++; if (paga && atraso > 0) fx.atrasos.push(atraso);
      LIMITES.forEach((lim, i) => {
        if (!paga && atraso < lim) return;
        const y = atraso >= lim ? 1 : 0; pares[i].push([score, y]); fx.passou[i][0] += y; fx.passou[i][1]++;
      });
    }
  }
  return {
    faturas: pares[0].length, meses,
    curvas: Object.fromEntries(LIMITES.map((lim, i) => ['d' + lim, curva(pares[i])])),
    faixas: faixas.map(f => ({ faixa: f.faixa, nome: f.nome, n: f.n, mediana: mediana(f.atrasos), ...Object.fromEntries(LIMITES.map((lim, i) => ['d' + lim, f.passou[i][1] ? Math.round(100 * f.passou[i][0] / f.passou[i][1]) : null])) })),
  };
}
