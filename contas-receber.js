/* Contas a Receber do MoviOne: o IXC manda, aqui só se consulta. Os dados vêm de
   ixc_receber_ler (infra/ixc-receber.sql), que o servidor atualiza a cada 15 minutos
   (api/_ixc_receber.js). A última aba guarda a tela antiga, dos títulos lançados à mão.

   Ícones: Lucide, Copyright (c) 2026 Lucide Icons and Contributors (licença ISC), e parte
   deles do Feather, Copyright (c) 2013-present Cole Bemis (licença MIT). O texto das
   licenças está em contas-pagar.js. */
(function () {
  'use strict';
  const D = window.ContasPagarDados, C = window.ReceberCalculos;
  const TELA = 'contas';
  const ICONES = {
    LayoutDashboard: '<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>',
    ReceiptText: '<path d="M13 16H8"/><path d="M14 8H8"/><path d="M16 12H8"/><path d="M4 3a1 1 0 0 1 1-1 1.3 1.3 0 0 1 .7.2l.933.6a1.3 1.3 0 0 0 1.4 0l.934-.6a1.3 1.3 0 0 1 1.4 0l.933.6a1.3 1.3 0 0 0 1.4 0l.933-.6a1.3 1.3 0 0 1 1.4 0l.934.6a1.3 1.3 0 0 0 1.4 0l.933-.6A1.3 1.3 0 0 1 19 2a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1 1.3 1.3 0 0 1-.7-.2l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.934.6a1.3 1.3 0 0 1-1.4 0l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-1.4 0l-.934-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-.7.2 1 1 0 0 1-1-1z"/>',
    CalendarClock: '<path d="M16 14v2.2l1.6 1"/><path d="M16 2v4"/><path d="M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5"/><path d="M3 10h5"/><path d="M8 2v4"/><circle cx="16" cy="16" r="6"/>',
    Wallet: '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
    CircleAlert: '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
    CircleCheck: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    ChevronLeft: '<path d="m15 18-6-6 6-6"/>',
    ChevronRight: '<path d="m9 18 6-6-6-6"/>',
    CalendarDays: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/><path d="M8 18h.01"/><path d="M12 18h.01"/><path d="M16 18h.01"/>',
    Search: '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>',
    X: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    Banknote: '<rect width="20" height="12" x="2" y="6" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M6 12h.01M18 12h.01"/>',
    Landmark: '<path d="M10 18v-7"/><path d="M11.12 2.198a2 2 0 0 1 1.76.006l7.866 3.847c.476.233.31.949-.22.949H3.474c-.53 0-.695-.716-.22-.949z"/><path d="M14 18v-7"/><path d="M18 18v-7"/><path d="M3 22h18"/><path d="M6 18v-7"/>',
    FileSpreadsheet: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M8 13h2"/><path d="M14 13h2"/><path d="M8 17h2"/><path d="M14 17h2"/>',
    ChevronsUpDown: '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
    ChevronDown: '<path d="m6 9 6 6 6-6"/>',
    Users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><path d="M16 3.128a4 4 0 0 1 0 7.744"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><circle cx="9" cy="7" r="4"/>',
    CalendarCheck: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="m9 16 2 2 4-4"/>',
    Check: '<path d="M20 6 9 17l-5-5"/>',
    Info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    TriangleAlert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    Undo2: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/>',
    ArrowDown: '<circle cx="12" cy="12" r="10"/><path d="M12 8v8"/><path d="m8 12 4 4 4-4"/>',
    QrCode: '<rect width="5" height="5" x="3" y="3" rx="1"/><rect width="5" height="5" x="16" y="3" rx="1"/><rect width="5" height="5" x="3" y="16" rx="1"/><path d="M21 16h-3a2 2 0 0 0-2 2v3"/><path d="M21 21v.01"/><path d="M12 7v3a2 2 0 0 1-2 2H7"/><path d="M3 12h.01"/><path d="M12 3h.01"/><path d="M12 16v.01"/><path d="M16 12h1"/><path d="M21 12v.01"/><path d="M12 21v-1"/>',
    Barcode: '<path d="M3 5v14"/><path d="M8 5v14"/><path d="M12 5v14"/><path d="M17 5v14"/><path d="M21 5v14"/>',
    RefreshCw: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    Pencil: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
    ChartSpline: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M7 16c.5-2 1.5-7 4-7 2 0 2 3 4 3 2.5 0 4.5-5 5-7"/>',
    Gauge: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
    Target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
    TrendingUp: '<path d="M16 7h6v6"/><path d="m22 7-8.5 8.5-5-5L2 17"/>',
    ShieldCheck: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
    TrendingDown: '<path d="M16 17h6v-6"/><path d="m22 17-8.5-8.5-5 5L2 7"/>',
    CreditCard: '<rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" x2="22" y1="10" y2="10"/>',
    CalendarRange: '<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4"/><path d="M3 10h18"/><path d="M8 2v4"/><path d="M17 14h-6"/><path d="M13 18H7"/><path d="M7 14h.01"/><path d="M17 18h.01"/>',
    MapPin: '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
    Briefcase: '<path d="M12 12h.01"/><path d="M16 6V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/><path d="M22 13a18.15 18.15 0 0 1-20 0"/><rect width="20" height="14" x="2" y="6" rx="2"/>',
    ChartPie: '<path d="M21 12c.552 0 1.005-.449.95-.998a10 10 0 0 0-8.953-8.951c-.55-.055-.998.398-.998.95v8a1 1 0 0 0 1 1z"/><path d="M21.21 15.89A10 10 0 1 1 8 2.83"/>',
    Clock3: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6h4"/>',
    Percent: '<line x1="19" x2="5" y1="5" y2="19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/>',
    Layers: '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/>',
    ChartColumn: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
    FolderOpen: '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
    ListChecks: '<path d="M13 5h8"/><path d="M13 12h8"/><path d="M13 19h8"/><path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/>',
    Settings2: '<path d="M14 17H5"/><path d="M19 7h-9"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
    Download: '<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>',
    Printer: '<path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 9V3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v6"/><rect x="6" y="14" width="12" height="8" rx="1"/>',
    SlidersHorizontal: '<path d="M10 5H3"/><path d="M12 19H3"/><path d="M14 3v4"/><path d="M16 17v4"/><path d="M21 12h-9"/><path d="M21 19h-5"/><path d="M21 5h-7"/><path d="M8 10v4"/><path d="M8 12H3"/>',
    FileText: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
    Calculator: '<rect width="16" height="20" x="4" y="2" rx="2"/><line x1="8" x2="16" y1="6" y2="6"/><line x1="16" x2="16" y1="14" y2="18"/><path d="M16 10h.01"/><path d="M12 10h.01"/><path d="M8 10h.01"/><path d="M12 14h.01"/><path d="M8 14h.01"/><path d="M12 18h.01"/><path d="M8 18h.01"/>',
  };
  const ABAS = [['Dashboard', 'LayoutDashboard'], ['Títulos', 'ReceiptText'], ['Recebimentos', 'CalendarCheck'], ['Calendário', 'CalendarRange'], ['Em atraso', 'CircleAlert'], ['Projeção', 'ChartSpline'], ['Indicadores', 'Gauge'], ['BI', 'ChartPie'], ['Relatórios', 'FileText'], ['Checagens', 'ShieldCheck'], ['Lançados à mão', 'Pencil']];
  const [PAINEL, TITULOS, DIAS, CAL, ATRASO, PROJ, KPI, BI, REL, CHECA, MANUAL] = ABAS.keys();
  // a última faixa (dívida com mais de 1 ano) não entra no total "Em atraso"
  const UM_ANO = 365, FAIXAS = [['1 a 15 dias', 1, 15], ['16 a 30 dias', 16, 30], ['31 a 60 dias', 31, 60], ['Mais de 60 dias', 61, UM_ANO], ['Mais de 1 ano', UM_ANO + 1, 1e6]], ANTIGA = FAIXAS.length - 1;
  const TOM = { Recebido: 'verde', 'Em atraso': 'verm', 'Vence hoje': 'lar', 'Em parte': 'azul', 'A vencer': 'cinza', Cancelado: 'cinza' };
  const NET = { A: 'Ativa', B: 'Bloqueada', D: 'Desligada' }, TOM_NET = { Ativa: 'verde', Bloqueada: 'lar', Desligada: 'cinza' };
  // cada banco com o nome curto, como o dinheiro chega por ele e a cor; banco novo cai no último
  const BANCOS = [[/modo/i, 'modo', 'ModoBank', 'Pix', 'QrCode', 'roxo'], [/lytex/i, 'lytex', 'Lytex', 'Boleto', 'Barcode', 'verde'], [/ita[uú]/i, 'itau', 'Itaú', 'Pix ou transferência', 'Landmark', 'azul'],
    [/caixa di|dinheiro/i, 'caixa', 'Dinheiro', 'Caixa da loja', 'Banknote', 'lar'], [/./, 'outro', '', 'Outra conta', 'Landmark', 'cinza']];
  const FORMAS = { P: ['Pix', 'QrCode', 'roxo', 'var(--cr-modo)'], B: ['Boleto', 'Barcode', 'verde', 'var(--cr-lytex)'], D: ['Dinheiro', 'Banknote', 'lar', 'var(--cr-caixa)'], CD: ['Cartão', 'CreditCard', 'azul', 'var(--cr-itau)'] };
  const formaDe = b => FORMAS[b.tipo] || [b.tipo ? `Outra (${b.tipo})` : 'Não informada', 'Wallet', 'cinza', 'var(--cr-outro)'], BAIXA = { M: 'Baixa à mão', R: 'Baixa automática' };
  // plano de contas de cada recebimento: o nome vem do plano do MoviOne, como no Livro Diário
  const PLANOS = [['3.1.1', 'Mensalidade de Internet', '#6059ed'], ['3.1.4', 'Mensalidade Meses Anterior', '#ef7098'], ['3.1.2', 'Taxa Comodato', '#1eb8a4'], ['3.1.3', 'Vendas', '#ffb455']];
  function nomePlano(c) {
    try { for (const g of (typeof PLANO_DATA !== 'undefined' && PLANO_DATA) || []) for (const i of g.itens || []) if (String(i.c || '').trim() === c && String(i.n || '').trim()) return String(i.n).trim(); } catch (e) { /* plano ainda não carregou */ }
    return (PLANOS.find(x => x[0] === c) || [c, c])[1];
  }
  const VIRADA = '2026-12-29';                                              // o dia em que o IXC passou a mandar (vale o do banco, em F.diario_desde)
  const LER_CADA_MS = 5 * 60e3;                                             // com a tela aberta, confere se o IXC trouxe algo

  let F = null, jan = null, HOJE = '', falha = '', pedindo = null;
  const E = { aba: 0, mes: '', busca: '', sit: 'Todas', banco: '', venc: ['', ''], pago: ['', ''], linhas: 40, tudo: false, ord: 'venc', desce: true, faixa: -1, buscaA: '', ordemA: 'valor', linhasA: 25, lendo: false, dias: 30, pDia: '', fora: new Set(),
    porOnde: 'banco', cal: 'rec', rv: 'dias', per: ['', ''], forma: '', plano: '', baixa: '', extra: '', ordR: 'dia', linhasR: 50,
    biLente: 'rec', biDim: 'forma', biBase: 'ant', biMeses: 12,
    rel: 0, relModo: 0, relDatas: null, relAnoAntes: false, relBusca: '', relCol: -1, relDesce: false, relPag: 0, relTam: 15, relGraf: '', relFora: {}, relCortes: {} };

  // ---------- peças ----------
  const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const ic = (n, t = 18) => `<svg aria-hidden="true" width="${t}" height="${t}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${ICONES[n] || ICONES.ReceiptText}</svg>`;
  const reais = c => (c < 0 ? '−' : '') + 'R$ ' + (Math.abs(c) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const din = c => `<span class="val-monetario cpg-rs">${reais(c)}</span>`;
  const br = d => (d ? d.slice(8) + '/' + d.slice(5, 7) + '/' + d.slice(0, 4) : '—'), curta = d => br(d).slice(0, 5);
  const qt = (n, a, b) => `${n.toLocaleString('pt-BR')} ${n === 1 ? a : b}`;
  const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'], SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  const raiz = () => document.getElementById('crc');
  const rotulo = m => MESES[+m.slice(5) - 1] + ' ' + m.slice(0, 4), nomeMes = m => MESES[+m.slice(5) - 1].toLowerCase();
  const mesMais = (m, n) => { const x = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5) - 1 + n, 1)); return x.toISOString().slice(0, 7); };
  const diaMais = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const dias = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5), diaSem = d => SEMANA[new Date(d + 'T12:00:00Z').getUTCDay()];
  const soma = (l, f) => l.reduce((a, x) => a + f(x), 0), pct = (a, b) => (b ? Math.round(a / b * 100) : 0) + '%';
  const bt = (acao, v, miolo, cls = '', extra = '') => `<button type="button" class="cpg-b ${cls}" data-cr="${acao}" data-v="${esc(v)}" ${extra}>${miolo}</button>`;
  const bi = (acao, v, icone, dica, cls = '') => bt(acao, v, ic(icone), 'cpg-bi ' + cls, `aria-label="${esc(dica)}" title="${esc(dica)}"`);
  const elo = (acao, v, t) => bt(acao, v, t, 'cpg-elo');
  const sel = (nome, l, v, rot) => `<select class="cpg-campo" data-crm="${nome}" data-f="${nome}" aria-label="${esc(rot)}">${l.map(o => { const [a, t] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(a)}"${String(a) === String(v) ? ' selected' : ''}>${esc(t)}</option>`; }).join('')}</select>`;
  const procura = (nome, v, dica) => `<label class="cpg-busca">${ic('Search', 17)}<input type="search" data-cri="${nome}" data-f="${nome}" value="${esc(v)}" placeholder="${esc(dica)}" aria-label="${esc(dica)}"></label>`;
  const caixa = (t, corpo, lado = '') => `<article class="cpg-cx"><div class="cpg-cx-t"><h2>${t}</h2>${lado ? `<div class="cpg-lado">${lado}</div>` : ''}</div>${corpo}</article>`;
  const selo = (t, tom = 'cinza') => `<span class="cpg-selo cpg-${tom}">${esc(t)}</span>`;
  const bola = (icone, tom, t = 18) => `<span class="cpg-bola cpg-${tom}">${ic(icone, t)}</span>`;
  const vazio = t => `<div class="cpg-vazio">${ic('CircleCheck', 24)}<span>${t}</span></div>`;
  const banco = id => F.porBanco.get(id) || F.porBanco.get(0), bolaBanco = (id, t) => bola(banco(id).icone, banco(id).tom, t);
  const semAcento = t => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  const avisa = (t, ruim) => (typeof showToast === 'function' ? showToast(t, ruim) : 0);
  const cinzaSe = (l, t) => (l ? t : `<span class="cr-zero">—</span>`);

  // ---------- do banco para a tela ----------
  const LIGA = new Set('de da do das dos e'.split(' '));
  // o cadastro do IXC vem todo em maiúsculas: "MARIA DA SILVA" → "Maria da Silva" (só na tela)
  function nomeBom(t) {
    if (!t || t !== t.toUpperCase()) return t || '';
    return t.toLowerCase().split(/(\s+|[/(.-])/).map((p, i) => (i && LIGA.has(p) ? p : /^(ltda|me|epp|eireli|cnpj|sa|s\/a|rn|br|ii|iii|iv)$/.test(p) ? p.toUpperCase() : p.charAt(0).toUpperCase() + p.slice(1))).join('');
  }
  const TIPOS = { 1: 'Mensalidade', 2: 'Taxa', 3: 'Venda' };
  function encaixa(v) {
    const bancos = v.bancos.map(([id, nome]) => { const [, cor, curto, como, icone, tom] = BANCOS.find(([r]) => r.test(nome)); return { id, nome: curto || nome, inteiro: nome, cor, como, icone, tom, ordem: BANCOS.findIndex(b => b[1] === cor) }; }).sort((a, b) => a.ordem - b.ordem || a.id - b.id);
    const porBanco = new Map(bancos.map(b => [b.id, b])); if (!porBanco.has(0)) porBanco.set(0, { id: 0, nome: 'Sem conta', inteiro: 'Sem conta no IXC', cor: 'outro', como: 'Outra conta', icone: 'Landmark', tom: 'cinza', ordem: 9 });
    const clientes = new Map(Object.entries(v.clientes).map(([id, [nome, bairro, net]]) => [id, { id, nome: nomeBom(nome), bairro: nomeBom(bairro) || 'Sem bairro', internet: NET[net] || NET.D }]));
    const titulos = v.titulos.map(([n, c, venc, emissao, valor, falta, sit, tipo, prop, contrato, forma]) => ({ n: String(n), cli: clientes.get(String(c)) || { id: String(c), nome: 'Cliente ' + c, bairro: 'Sem bairro', internet: NET.D }, venc, emissao, valor, falta, sit, contrato: contrato || '',
      que: tipo === '1' ? `${prop ? 'Proporcional' : TIPOS[1]} ${venc.slice(5, 7)}/${venc.slice(0, 4)}` : tipo === '2' ? 'Instalação ou mudança' : TIPOS[3], tipo, prop: !!prop, forma: forma || '', baixas: [] })), porN = new Map(titulos.map(t => [t.n, t]));
    for (const [n, dia, b, valor, acr, desc, forma] of v.baixas) { const t = porN.get(String(n)); if (t) t.baixas.push({ dia, banco: b, valor, acr, desc, tipo: forma || '', plano: C.planoDe(t, dia), t }); }
    return { ...v, previsao: (v.previsao || []).map(([dia, qtd, valor]) => ({ dia, qtd, valor })), bancos: bancos.concat(v.baixas.some(b => b[2] === 0) ? [porBanco.get(0)] : []), porBanco, titulos, porN, temForma: v.baixas.some(b => b[6]) };
  }
  /* Lê do banco do MoviOne (não é o IXC): inteiro na primeira vez; depois manda a versão que
     tem e, se nada mudou, volta só a hora da leitura. */
  function carregar() {
    if (pedindo) return pedindo;
    pedindo = (async () => {
      try {
        const { data, error } = await sbClient.rpc('ixc_receber_ler', { p_versao: F ? F.versao : null });
        if (error) throw error;
        F = data.igual && F ? { ...F, ...data } : encaixa(data); HOJE = F.hoje; falha = ''; return true;
      } catch (e) { falha = String((e && e.message) || e).slice(0, 160); return false; } finally { pedindo = null; }
    })();
    return pedindo;
  }
  const horaDe = iso => { const d = new Date(iso); if (!iso || isNaN(d)) return ''; const h = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Fortaleza', hour: '2-digit', minute: '2-digit' }).format(d), dia = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Fortaleza' }).format(d); return dia === HOJE ? h : `${h} de ${curta(dia)}`; };
  const atrasada = () => !F.lido_em || Date.now() - Date.parse(F.lido_em) > 3 * 3600e3;      // a leitura parou?

  // ---------- contas ----------
  const recebido = t => soma(t.baixas, b => b.valor), aberto = t => (t.sit === 'A' || t.sit === 'P' ? t.falta : 0);
  const situacao = t => (t.sit === 'C' ? 'Cancelado' : t.sit === 'R' ? 'Recebido' : t.venc < HOJE ? 'Em atraso' : t.venc === HOJE ? 'Vence hoje' : t.sit === 'P' ? 'Em parte' : 'A vencer');
  const validos = () => F.titulos.filter(t => t.sit !== 'C');
  const baixasDe = f => F.titulos.flatMap(t => t.baixas.filter(f).map(b => ({ ...b, t })));
  const doMes = (m = E.mes) => baixasDe(b => b.dia.startsWith(m));
  const deve = () => validos().filter(t => aberto(t) > 0 && t.venc < HOJE), antiga = t => dias(t.venc, HOJE) > UM_ANO;
  const atrasados = () => deve().filter(t => !antiga(t)), antigas = () => deve().filter(antiga);

  // a previsão pelos contratos: os ativos que ainda não têm boleto naquele mês (some conforme o IXC gera)
  const previsto = (m = E.mes) => { const l = F.previsao.filter(x => x.dia.startsWith(m)); return { l, valor: soma(l, x => x.valor), qtd: soma(l, x => x.qtd) }; };

  // listas que se abrem ao tocar num número
  let guardados = [];
  const guarda = (nome, itens, nota = '', inteiro = false) => guardados.push({ nome, itens, nota, inteiro }) - 1;
  const abre = (nome, itens, miolo, cls = '', extra = '', nota = '', inteiro = false) => (itens.length ? bt('lista', guarda(nome, itens, nota, inteiro), miolo, cls, extra) : `<span class="cpg-b cpg-parado ${cls}" ${extra}>${miolo}</span>`);

  // ---------- moldura ----------
  function topo() {
    const h = F ? horaDe(F.lido_em) : '', ruim = F && (F.erro || F.erro_diario || falha || atrasada() || F.pendencias.length);
    return `<div class="cpg-topo"><div class="cpg-mes" ${E.aba === MANUAL || E.aba === PROJ ? 'hidden' : ''}>${bi('mes', -1, 'ChevronLeft', 'Mês anterior')}${bt('mesHoje', '', ic('CalendarDays', 17) + `<span>${rotulo(E.mes)}</span>`, 'cpg-mes-nome', 'title="Voltar para o mês atual"')}${bi('mes', 1, 'ChevronRight', 'Próximo mês')}</div>
      <div class="cpg-ferr">${F ? bt('ixc', '', `<i class="cr-luz${ruim ? ' cr-atencao' : ''}" aria-hidden="true"></i><span>${h ? 'Lido do IXC às ' + h : 'Ainda não leu o IXC'}</span>`, 'cpg-claro cr-ixc', 'title="Ver a leitura do IXC"') : ''}${podeLer() ? bt('ler', '', ic('RefreshCw', 17) + `<span>${E.lendo ? 'Lendo…' : 'Atualizar'}</span>`, 'cpg-claro cr-ler' + (E.lendo ? ' lendo' : ''), `aria-label="Ler o IXC agora"${E.lendo ? ' disabled' : ''}`) : ''}</div></div>
      <nav class="cpg-abas" aria-label="Partes do Contas a Receber">${ABAS.map(([t, i], k) => bt('aba', k, ic(i) + t, k === E.aba ? 'on' : '', k === E.aba ? 'aria-current="page"' : '')).join('')}</nav>`;
  }
  const podeLer = () => ['admin', 'operador'].includes((window._usuario || {}).perfil);
  function desenhar() {
    const el = raiz(); if (!el) return;
    if (!E.mes) E.mes = hoje().slice(0, 7);
    if (!jan || !jan.open) guardados = [];
    const velha = document.getElementById('crc-antiga'); if (velha) velha.hidden = E.aba !== MANUAL;
    if (E.aba === MANUAL) { el.innerHTML = topo() + `<section class="cpg-corpo">${manual()}</section>`; return centra(el); }
    if (!F) { el.innerHTML = topo() + `<section class="cpg-corpo"><article class="cpg-cx">${falha ? `<div class="cpg-vazio">${ic('CircleAlert', 24)}<span>Não deu para abrir: ${esc(falha)}</span>${bt('denovo', '', 'Tentar de novo', 'cpg-claro')}</div>` : `<div class="cpg-vazio cr-abrindo">${ic('RefreshCw', 24)}<span>Abrindo os recebimentos…</span></div>`}</article></section>`; return centra(el); }
    const ativo = el.contains(document.activeElement) ? document.activeElement : null, foco = ativo ? ativo.dataset.f : '', cur = ativo && ativo.type === 'search' ? ativo.selectionStart : null;
    el.innerHTML = topo() + `<section class="cpg-corpo">${[painel, titulos, porDia, calendario, emAtraso, projecao, indicadores, biTela, relatorios, checagens][E.aba]()}</section>`;
    centra(el);
    const volta = foco ? el.querySelector(`[data-f="${CSS.escape(foco)}"]`) : null;
    if (volta) { volta.focus({ preventScroll: true }); if (cur != null) volta.setSelectionRange(cur, cur); }
  }
  const centra = el => { const at = el.querySelector('.cpg-abas .on'); if (at) at.parentElement.scrollLeft = at.offsetLeft - 24; };
  // a tela antiga continua inteira, para o que é lançado à mão
  function manual() {
    const desde = F ? F.diario_desde : VIRADA, antes = hoje() < desde, dia = br(desde), vespera = br(diaMais(desde, -1));
    return `<div class="cpg-aviso">${ic('Info', 20)}<span>${antes ? `<b>Até ${vespera}, continue lançando aqui, como hoje.</b> A partir de ${dia}, os recebimentos dos clientes vêm do IXC sozinhos.` : `<b>Use só para o que não passa pelo IXC.</b> Desde ${dia}, os recebimentos dos clientes entram sozinhos: lançar aqui contaria duas vezes.`}</span></div>`;
  }
  function ir(aba, muda = {}) { if (aba === CHECA && !chk.lendo) chk = { dados: null, erro: '', lendo: false, em: '' }; Object.assign(E, { aba, busca: '', sit: 'Todas', banco: '', venc: ['', ''], pago: ['', ''], linhas: 40, tudo: false, faixa: -1, buscaA: '', per: ['', ''], forma: '', plano: '', baixa: '', extra: '', linhasR: 50 }, muda); fechar(); if (aba === MANUAL && typeof renderContas === 'function') try { renderContas(); } catch (e) { console.warn('contas', e); } desenhar(); window.scrollTo(0, 0); }

  // ---------- dashboard ----------
  const ONDA = Array.from({ length: 16 }, (_, k) => `<path d="M1 ${58 + k * 1.5} C45 ${65 - k * 2} 60 ${3 + k * 4} 96 ${21 + k * 2} S141 ${5 + k * 5} 154 ${2 + k * 2}" stroke="currentColor" stroke-opacity="${(.42 - k * .021).toFixed(3)}" stroke-width="1.25"/>`).join('');
  const cartao = (acao, v, icone, tom, nome, valor, sub, fundo = '') => bt(acao, v, `<span class="cpg-cart-t">${bola(icone, tom, 20)}${nome}</span><strong>${din(valor)}</strong><small>${sub}</small>${fundo || `<svg class="cpg-onda" viewBox="0 0 135 66" fill="none" aria-hidden="true">${ONDA}</svg>`}`, 'cpg-cart cpg-' + tom);
  function painel() {
    const bx = doMes(), rec = soma(bx, b => b.valor), prev = validos().filter(t => t.venc.startsWith(E.mes)), vPrev = soma(prev, t => t.valor), vEnt = soma(prev, t => Math.min(t.valor, recebido(t)));
    const av = prev.filter(t => aberto(t) > 0 && t.venc >= HOJE), at = atrasados(), cli = new Set(at.map(t => t.cli.id)).size, cart = C.carteira(F.titulos, HOJE);
    const pv = previsto(), ate = diaMais(HOJE, 7), prox = validos().filter(t => aberto(t) > 0 && t.venc >= HOJE && t.venc <= ate), atual = E.mes === HOJE.slice(0, 7);
    if (atual) perfis();                                                    // a previsão entra no gráfico e na leitura quando chegar
    return `<div class="cpg-g4 cr-g5">${cartao('aba', DIAS, 'CircleCheck', 'verde', 'Recebido', rec, qt(bx.length, 'recebimento', 'recebimentos'), miniMeses())}${cartao('sit', 'A vencer', 'CalendarClock', 'roxo', 'A vencer', soma(av, aberto), av.length ? qt(av.length, 'título', 'títulos') + ' neste mês' : 'nenhum neste mês')}${cartao('aba', ATRASO, 'CircleAlert', 'verm', 'Em atraso', soma(at, aberto), `${qt(at.length, 'título', 'títulos')} · ${qt(cli, 'cliente', 'clientes')}`)}${cartao('sit', 'Todas', 'Wallet', 'azul', 'Previsto no mês', vPrev + pv.valor, pv.qtd ? qt(pv.qtd, 'contrato ainda sem boleto', 'contratos ainda sem boleto') : vPrev ? pct(vEnt, vPrev) + ' já recebido' : 'nenhum título')}${cartao('carteira', '', 'Briefcase', 'lar', 'Carteira', cart.atraso + cart.aVencer, cart.antiga ? `${reais(cart.antiga)} há mais de 1 ano, à parte` : 'tudo o que está em aberto')}</div>
      ${pendente()}
      ${atual && prox.length ? `<div class="cpg-prox"><div><b>${din(soma(prox, aberto))} vencem nos próximos 7 dias</b><small>${curta(HOJE)} a ${curta(ate)} · ${qt(prox.length, 'título', 'títulos')}</small></div>${bt('prox', '', ic('ReceiptText') + 'Ver títulos', 'cpg-branco')}</div>` : ''}
      <div class="cpg-g2 cpg-gproj">${caixa('Recebido somado no mês', linhaAcum(bx), comparado(rec))}${caixa('Leitura de ' + nomeMes(E.mes), frases(bx, rec))}</div>
      <div class="cpg-g2 cr-g">${caixa('Recebido por dia', colunas(bx))}${caixa('Por onde entrou', porOnde(bx, rec), segOnde())}</div>
      <div class="cpg-g2">${caixa('Há quanto tempo está em atraso', faixas(deve()), elo('aba', ATRASO, 'Ver clientes'))}${caixa('Últimos recebimentos', ultimos(), elo('rv', 'lista', 'Ver todos'))}</div>`;
  }
  // o recebido dos últimos 6 meses, no cartão (o mês atual vai até hoje)
  function miniMeses() {
    const l = C.meses(F.titulos, E.mes, 6, F.desde); if (l.length < 2) return '';
    const m = Math.max(1, ...l.map(x => x.valor)), atual = HOJE.slice(0, 7);
    return `<span class="cr-mini" aria-hidden="true">${l.map(x => `<i class="${x.mes === E.mes ? 'on' : ''}${x.mes === atual ? ' cr-parcial' : ''}" style="height:${Math.max(4, x.valor / m * 100).toFixed(1)}%" title="${rotulo(x.mes)}${x.mes === atual ? ' até hoje' : ''}: ${reais(x.valor)}"></i>`).join('')}</span>`;
  }
  /* O mês somado dia a dia contra o mês anterior, nos mesmos dias. No mês atual, a linha
     pontilhada é a previsão até o fim do mês; a meta, quando há, é a linha laranja. */
  function linhaAcum(bx) {
    const atual = E.mes === HOJE.slice(0, 7), ant = mesMais(E.mes, -1), fim = +C.fimDoMes(E.mes).slice(8), ate = atual ? +HOJE.slice(8) : fim;
    if (E.mes > HOJE.slice(0, 7) || (!bx.length && !atual)) return vazio('Nenhum recebimento neste mês.');
    const a = C.acumulado(F.titulos, E.mes, ate), temAnt = ant >= F.desde.slice(0, 7), b = temAnt ? C.acumulado(F.titulos, ant) : [], noAnt = d => (b.length ? b[Math.min(d, b.length) - 1].somado : 0);
    let vem = null;
    if (atual && ate < fim && P && P.dia === HOJE) { let s = a.length ? a[a.length - 1].somado : 0; vem = [[ate, s], ...prevista(fim - ate).p.dias.map((x, i) => [ate + 1 + i, (s += x.valor)])]; }
    const mt = metaDe(E.mes), topo = passo(Math.max(1, ...a.map(x => x.somado), temAnt ? noAnt(fim) : 0, vem ? vem[vem.length - 1][1] : 0, mt ? mt.valor : 0)) * 4;
    const X = d => (d - 1) / (fim - 1) * 100, Y = v => 100 - v / topo * 100, risco = l => l.map(([d, v], i) => (i ? 'L' : 'M') + X(d).toFixed(2) + ' ' + Y(v).toFixed(2)).join(' ');
    const nA = MESES[+E.mes.slice(5) - 1], nB = MESES[+ant.slice(5) - 1], marcas = new Set([1, 5, 10, 15, 20, 25, fim]);
    const pontos = Array.from({ length: fim }, (_, i) => {
      const d = i + 1, dia = `${E.mes}-${String(d).padStart(2, '0')}`, x = a[i], p = vem && d > ate ? vem.find(z => z[0] === d) : null, v = x ? x.somado : p ? p[1] : null;
      const linhas = [x ? `${nA}: ${din(x.somado)}${x.valor ? ` (${reais(x.valor)} no dia)` : ''}` : p ? `Pela previsão: ${din(p[1])}` : '', temAnt ? `${nB}: ${din(noAnt(d))}` : ''].filter(Boolean);
      if (!linhas.length) return marcas.has(d) ? `<span class="cpg-tique" style="left:${X(d)}%">${d}</span>` : '';
      const hoje = atual && d === ate;
      return abre(`Recebido em ${br(dia)}`, x ? bx.filter(y => y.dia === dia) : [], `${v != null ? `<i style="top:${Y(v)}%;${hoje ? '' : 'opacity:0'}"></i>` : ''}<span class="cpg-dica ${i < fim * .31 ? 'ini' : i > fim * .7 ? 'fim' : ''}"><b>Dia ${d} (${diaSem(dia)})</b>${linhas.join('<br>')}</span>`, `cpg-ponto${hoje ? ' on' : ''}`, `style="left:${X(d)}%;width:${100 / fim}%" aria-label="Dia ${d}: ${esc(linhas.join('; ').replace(/<[^>]+>/g, ''))}"`)
        + (marcas.has(d) ? `<span class="cpg-tique" style="left:${X(d)}%">${d}</span>` : '');
    }).join('');
    return `<div class="cpg-chave cpg-linhas"><span>${nA}${atual ? ' (até hoje)' : ''}</span>${temAnt ? `<span>${nB}</span>` : ''}${vem ? '<span class="cr-leg-vem">Pela previsão</span>' : ''}${mt ? '<span class="cpg-res">Meta</span>' : ''}</div>
      <div class="cpg-linha cpg-alta cr-linha-acum">${[0, 1, 2, 3, 4].map(i => `<u style="top:${Y(topo * i / 4)}%"><span class="val-monetario">${eixo(topo * i / 4)}</span></u>`).join('')}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${mt ? `<path d="M0 ${Y(mt.valor).toFixed(2)} L100 ${Y(mt.valor).toFixed(2)}" fill="none" stroke="#d57b18" stroke-dasharray="5 4" stroke-width="1.6" vector-effect="non-scaling-stroke"/>` : ''}${temAnt ? `<path d="${risco(Array.from({ length: fim }, (_, k) => [k + 1, noAnt(k + 1)]))}" fill="none" stroke="#20b5a3" stroke-dasharray="6 4" stroke-width="2.2" vector-effect="non-scaling-stroke"/>` : ''}${vem ? `<path d="${risco(vem)}" fill="none" stroke="#6a5ff0" stroke-dasharray="1 5" stroke-linecap="round" stroke-width="3" vector-effect="non-scaling-stroke"/>` : ''}${a.length ? `<path d="${risco(a.map(x => [x.dia, x.somado]))}" fill="none" stroke="#6a5ff0" stroke-width="2.8" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>` : ''}</svg>${pontos}</div>`;
  }
  /* Frases de leitura do mês, por regra e com os números do momento (nenhum texto fixo
     sobre cliente): cada uma leva para onde está o detalhe. Vão até 4, na ordem de peso. */
  function frases(bx, rec) {
    const atual = E.mes === HOJE.slice(0, 7), ant = mesMais(E.mes, -1), temAnt = ant >= F.desde.slice(0, 7), l = [];
    const frase = (icone, tom, texto, acao, v = '') => bt(acao, v, `${bola(icone, tom)}<span>${texto.replace(/R\$ /g, 'R$\u00a0')}</span>${ic('ChevronRight', 16)}`, 'cr-frase');
    const regras = [
      () => { // ritmo contra o mês anterior, nos mesmos dias
        const lim = atual ? HOJE.slice(8) : '31', antes = temAnt ? soma(doMes(ant).filter(b => b.dia.slice(8) <= lim), b => b.valor) : 0; if (!rec && !antes) return '';
        const d = antes ? rec / antes - 1 : null, sobe = d == null || d >= 0;
        return frase(sobe ? 'TrendingUp' : 'TrendingDown', sobe ? 'verde' : 'verm', `${atual ? 'Até hoje entraram' : `Em ${nomeMes(E.mes)} entraram`} <b>${reais(rec)}</b>${d == null ? '' : `, <b>${pc(Math.abs(d))} ${sobe ? 'a mais' : 'a menos'}</b> que ${atual ? 'nos mesmos dias de ' : 'em '}${nomeMes(ant)}`}.`, 'aba', DIAS);
      },
      () => { // meta
        const mt = metaDe(E.mes); if (!mt) return '';
        const p = rec / mt.valor, fim = C.fimDoMes(E.mes), resto = C.num(fim) - C.num(HOJE) + 1;
        if (p >= 1) return frase('Target', 'verde', `Meta de ${nomeMes(E.mes)} batida: <b>${pc(p)}</b>${rec > mt.valor ? `, com ${reais(rec - mt.valor)} a mais` : ''}.`, 'aba', KPI);
        return frase('Target', 'roxo', atual ? `Faltam <b>${reais(mt.valor - rec)}</b> para a meta de ${nomeMes(E.mes)}: <b>${reais((mt.valor - rec) / resto)}</b> por dia até ${curta(fim)}.` : `${MESES[+E.mes.slice(5) - 1]} fechou com <b>${pc(p)}</b> da meta (${reais(rec)} de ${reais(mt.valor)}).`, 'aba', KPI);
      },
      () => { // o que a previsão diz dos próximos 7 dias
        if (!atual || !P || P.dia !== HOJE) return ''; const c = prevista(7); if (c.p.total < 100) return '';
        return frase('ChartSpline', 'roxo', `Pela previsão, entram <b>${reais(c.p.total)}</b> nos próximos 7 dias, contando quem está atrasado.${c.venc ? ` Vencem ${reais(c.venc)} nesse período.` : ''}`, 'proj7');
      },
      () => { // quem pesa no atraso
        if (!atual) return ''; const k = C.concentracao(F.titulos, HOJE, 3); if (k.clientes < 4 || k.parte < .25) return '';
        return frase('Users', 'verm', `Os 3 maiores devedores somam <b>${pc(k.parte)}</b> do atraso: ${reais(k.maiores)}.`, 'aba', ATRASO);
      },
      () => { // o bairro com mais atraso
        if (!atual) return ''; const k = C.concentracao(F.titulos, HOJE, 3), b = k.bairro;
        if (!b || k.bairros < 3 || b.parte < .25 || b.clientes < 2 || b.nome === 'Sem bairro') return '';
        return frase('MapPin', 'lar', `${esc(b.nome)} concentra <b>${pc(b.parte)}</b> do atraso: ${reais(b.valor)} de ${qt(b.clientes, 'cliente', 'clientes')}.`, 'bairro', b.nome);
      },
      () => { // por onde o dinheiro chegou
        if (!F.temForma || !rec) return ''; const g = agrupa(bx, b => formaDe(b)[0]).filter(x => x.v / rec >= .01).slice(0, 3); if (!g.length) return '';
        const f = formaDe(g[0].l[0]);
        return frase(f[1], f[2], `${g.map((x, i) => (i ? `${x.nome.toLowerCase()}, ${pc(x.v / rec)}` : `<b>${esc(x.nome)}</b> trouxe <b>${pc(x.v / rec)}</b> do recebido`)).join('; ')}.`, 'porOnde', 'forma');
      },
      () => { // mensalidades de meses que já passaram
        const v = soma(bx.filter(b => b.plano === '3.1.4'), b => b.valor); if (!rec || v / rec < .05) return '';
        return frase('CalendarClock', 'azul', `<b>${reais(v)}</b> (${pc(v / rec)}) vieram de mensalidades vencidas em meses anteriores.`, 'porOnde', 'plano');
      },
      () => { // pago até o vencimento, contra o mês anterior
        const k = C.indicadores(F.titulos, E.mes, HOJE); if (!k.venceu) return ''; const k0 = temAnt ? C.indicadores(F.titulos, ant, HOJE) : null;
        return frase('CircleCheck', 'verde', `<b>${pct(k.emDia, k.venceu)}</b> do que venceu${atual ? ' até ontem' : ''} foi pago até o vencimento${k0 && k0.venceu ? ` (em ${nomeMes(ant)}, ${pct(k0.emDia, k0.venceu)})` : ''}.`, 'aba', KPI);
      },
    ];
    for (const r of regras) { if (l.length >= 4) break; const x = r(); if (x) l.push(x); }
    return l.length ? `<div class="cr-frases">${l.join('')}</div>` : vazio('Nada a destacar neste mês.');
  }
  // soma por uma chave: [{ nome, l, v }], do maior para o menor
  function agrupa(l, chave) {
    const g = new Map(); for (const x of l) { const k = chave(x), y = g.get(k) || { nome: k, l: [], v: 0 }; y.l.push(x); y.v += x.valor; g.set(k, y); }
    return [...g.values()].sort((a, b) => b.v - a.v);
  }
  const ONDE = [['banco', 'Banco'], ['forma', 'Forma'], ['plano', 'Plano']];
  const segOnde = () => `<div class="cpg-seg cr-seg-p">${ONDE.filter(([k]) => k !== 'forma' || F.temForma).map(([k, t]) => bt('porOnde', k, t, E.porOnde === k ? 'on' : '', `aria-pressed="${E.porOnde === k}"`)).join('')}</div>`;
  function porOnde(bx, rec) {
    if (!bx.length) return vazio('Nenhum recebimento neste mês.');
    if (E.porOnde === 'forma' && F.temForma) return porForma(bx, rec);
    if (E.porOnde === 'plano') return porPlano(bx, rec);
    return porBanco(bx, rec);
  }
  const barrasDe = (g, rec) => `<div class="cpg-barras cr-bancos">${g.map(x => abre(`${x.nome} em ${rotulo(E.mes)}`, x.l, `<span>${esc(x.nome)}<small>${x.sub} · ${x.l.length}</small></span><b>${din(x.v)}</b><small>${pct(x.v, rec)}</small><em><i style="width:${100 * x.v / g[0].v}%;background:${x.cor}"></i></em>`, 'cpg-barra')).join('')}</div>`;
  const bancosDe = l => [...new Set(l.map(b => banco(b.banco).nome))].join(', ');
  function porForma(bx, rec) {
    const g = agrupa(bx, b => formaDe(b)[0]).map(x => ({ ...x, sub: esc(bancosDe(x.l)), cor: formaDe(x.l[0])[3] }));
    const auto = soma(bx.filter(b => b.t.forma === 'R'), b => b.valor), mao = soma(bx.filter(b => b.t.forma === 'M'), b => b.valor);
    return barrasDe(g, rec) + (auto + mao ? `<p class="cpg-nota cr-tarifa">Baixa automática, pelo retorno do banco: <b>${din(auto)}</b> (${pct(auto, rec)}). Baixa à mão: <b>${din(mao)}</b> (${pct(mao, rec)}).</p>` : '');
  }
  function porPlano(bx, rec) {
    const g = agrupa(bx, b => b.plano).map(x => ({ ...x, nome: nomePlano(x.nome), sub: x.nome, cor: (PLANOS.find(p => p[0] === x.nome) || [0, 0, 'var(--cr-outro)'])[2] }));
    return barrasDe(g, rec) + `<p class="cpg-nota cr-tarifa">Como no Livro Diário: a mensalidade paga num mês depois do mês em que venceu vai para meses anteriores.</p>`;
  }
  // o que o IXC tem e não entrou no Livro Diário, e por quê
  function pendente() {
    const so = F.pendencias.filter(x => x.motivo === 'transf_so_aqui'), p = F.pendencias.filter(x => x.motivo !== 'transf_so_aqui'); if (F.erro_diario) return `<div class="cpg-aviso cpg-falta">${ic('TriangleAlert', 20)}<span><b>Os recebimentos foram lidos, mas não chegaram ao Livro Diário.</b> O MoviOne tenta de novo na próxima leitura. ${esc(F.erro_diario)}</span></div>`;
    const n = c => p.filter(x => x.motivo === c), f = n('caixa_fechado'), s = n('sem_banco'), r = n('recusado'), cent = v => Math.round((+v || 0) * 100), rota = x => `<b>${curta(x.dia)}, ${esc(x.de || 'outra conta')} → ${esc(x.para || 'outra conta')}:</b> transferência de ${reais(cent(x.valor))}`;
    // digitada no MoviOne e que o IXC não tem: esquecida lá, ou com outro valor (aí conta duas vezes)
    const soAqui = so.length ? `<div class="cpg-aviso cpg-falta">${ic('TriangleAlert', 20)}<span><b>${qt(so.length, 'transferência digitada aqui não está', 'transferências digitadas aqui não estão')} no IXC</b><ul class="cr-lista">${so.slice(0, 6).map(x => `<li>${rota(x)}.</li>`).join('')}${so.length > 6 ? `<li>E mais ${so.length - 6}.</li>` : ''}</ul>Lance no IXC também. Se ela já está lá com outro valor, apague a daqui no Livro Diário: a do IXC aparece sozinha.</span></div>` : '';
    if (!p.length) return soAqui;
    const linhas = [...f.map(x => `<b>${curta(x.dia)}, ${esc(x.conta)}:</b> o caixa desse dia já foi fechado. No IXC são ${reais(cent(x.valor))} e no Livro Diário ${reais(cent(x.lancado))}. Se o administrador reabrir o dia, entra sozinho.`),
      ...[...new Set(s.map(x => x.conta))].map(c => `<b>${esc(c)}:</b> essa conta do IXC não tem banco no MoviOne. ${reais(soma(s.filter(x => x.conta === c), x => cent(x.valor)))} estão de fora.`), ...r.map(x => `<b>${curta(x.dia)}:</b> ${reais(cent(x.valor))} não entraram. ${esc(x.erro || '')}`),
      ...n('transf_caixa_fechado').map(x => `${rota(x)}. O caixa está fechado até ${curta(x.fechado_ate || x.dia)}. Se o administrador reabrir o dia, entra sozinha.`), ...n('transf_sem_banco').map(x => `${rota(x)}. A conta do IXC “${esc(x.conta)}” não tem banco no MoviOne.`), ...n('transf_recusada').map(x => `${rota(x)} não entrou. ${esc(x.erro || '')}`)];
    return soAqui + `<div class="cpg-aviso cpg-falta">${ic('TriangleAlert', 20)}<span><b>${qt(p.length, 'linha do IXC ficou', 'linhas do IXC ficaram')} fora do Livro Diário</b><ul class="cr-lista">${linhas.slice(0, 6).map(x => `<li>${x}</li>`).join('')}${linhas.length > 6 ? `<li>E mais ${linhas.length - 6}.</li>` : ''}</ul></span></div>`;
  }
  function comparado(rec) {
    const atual = E.mes === HOJE.slice(0, 7), antes = mesMais(E.mes, -1), lim = atual ? HOJE.slice(8) : '31', v = soma(doMes(antes).filter(b => b.dia.slice(8) <= lim), b => b.valor); if (!v || !rec) return '';
    const d = rec - v; return `<span class="cpg-selo cpg-${d >= 0 ? 'verde' : 'verm'}" title="${rotulo(antes)}${atual ? ' até o dia ' + +lim : ''}: ${reais(v)}">${reais(Math.abs(d))} ${d >= 0 ? 'a mais' : 'a menos'} que ${nomeMes(antes)}</span>`;
  }
  function colunas(bx) {
    if (!bx.length) return vazio('Nenhum recebimento neste mês.');
    const ult = new Date(Date.UTC(+E.mes.slice(0, 4), +E.mes.slice(5), 0)).getUTCDate(), q = Array.from({ length: ult }, (_, i) => { const d = `${E.mes}-${String(i + 1).padStart(2, '0')}`; return { d, itens: bx.filter(b => b.dia === d) }; });
    for (const g of q) g.v = soma(g.itens, b => b.valor);
    const usados = F.bancos.filter(b => bx.some(x => x.banco === b.id));
    const m = Math.max(...q.map(g => g.v)), u = 10 ** Math.floor(Math.log10(m / 4)), topoV = Math.ceil(m / 4 / u) * u * 4, eixo = c => (c >= 1e5 ? (c / 1e5).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' mil' : (c / 100).toLocaleString('pt-BR'));
    return `<div class="cpg-chave cr-chave">${usados.map(b => `<span class="cr-${b.cor}">${esc(b.nome)}</span>`).join('')}</div><div class="cpg-colrola"><div class="cpg-cols cr-cols">${[0, 1, 2, 3, 4].map(i => `<u style="bottom:${i * 25}%"><span class="val-monetario">${eixo(topoV * i / 4)}</span></u>`).join('')}${q.map(g => {
      const partes = usados.map(b => [b, soma(g.itens.filter(x => x.banco === b.id), x => x.valor)]).filter(p => p[1]), n = +g.d.slice(8);
      return abre(`Recebido em ${br(g.d)}`, g.itens, `<span class="cr-torre" style="height:${g.v / topoV * 100}%">${partes.map(([b, v]) => `<i class="cr-${b.cor}" style="flex:${v}"></i>`).join('')}</span><span class="cpg-eixox">${n === 1 || n % 5 === 0 ? n : ''}</span>${g.v ? `<span class="cpg-dica"><b>${curta(g.d)} (${diaSem(g.d)}) · ${din(g.v)}</b>${partes.map(([b, v]) => `${esc(b.nome)} · ${din(v)}`).join('<br>')}</span>` : ''}`, 'cpg-col', `aria-label="${br(g.d)}: ${reais(g.v)}"`);
    }).join('')}</div></div>`;
  }
  const formasDe = l => { const n = agrupa(l, b => formaDe(b)[0]).map((x, i) => (i ? x.nome.toLowerCase() : x.nome)); return n.length > 1 ? n.slice(0, -1).join(', ') + ' e ' + n[n.length - 1] : n[0] || ''; };
  const tarifaDe = quando => soma(F.tarifas.filter(x => x[0].startsWith(quando)), x => x[2]);      // de um mês ou de um dia
  function porBanco(bx, rec) {
    if (!bx.length) return vazio('Nenhum recebimento neste mês.');
    const g = F.bancos.map(b => { const l = bx.filter(x => x.banco === b.id); return { b, l, v: soma(l, x => x.valor) }; }).filter(x => x.l.length).sort((a, b) => b.v - a.v), tar = tarifaDe(E.mes);
    return `<div class="cpg-barras cr-bancos">${g.map(x => abre(`${x.b.nome} em ${rotulo(E.mes)}`, x.l, `<span>${esc(x.b.nome)}<small>${(f => (F.temForma && f !== x.b.nome ? esc(f) : x.b.como))(formasDe(x.l))} · ${x.l.length}</small></span><b>${din(x.v)}</b><small>${pct(x.v, rec)}</small><em><i class="cr-${x.b.cor}" style="width:${100 * x.v / g[0].v}%"></i></em>`, 'cpg-barra')).join('')}</div>
      ${tar ? `<p class="cpg-nota cr-tarifa">Tarifa dos boletos no mês: <b>${din(tar)}</b>. O IXC lança sozinho e ela vem junto.</p>` : ''}`;
  }
  function faixas(at) {
    if (!at.length) return vazio('Ninguém em atraso.');
    const velhas = at.filter(antiga);
    const g = FAIXAS.map(([nome, a, b], i) => { const l = at.filter(t => { const d = dias(t.venc, HOJE); return d >= a && d <= b; }); return { nome, i, l, v: soma(l, aberto) }; }).filter(x => x.i !== ANTIGA), m = Math.max(...g.map(x => x.v));
    return `<div class="cpg-faixas cr-faixas">${g.map(x => bt('faixa', x.i, `<span>${x.nome}<small>${qt(x.l.length, 'título', 'títulos')}</small></span><b>${din(x.v)}</b><em><i style="width:${m ? 100 * x.v / m : 0}%"></i></em>`, 'cpg-barra')).join('')}</div>${velhas.length ? `<p class="cpg-nota cr-tarifa">Dívidas com mais de 1 ano: ${elo('faixa', ANTIGA, din(soma(velhas, aberto)))} em ${qt(velhas.length, 'título', 'títulos')}. Não entram no total em atraso.</p>` : ''}`;
  }
  function ultimos() {
    const l = F.baixas.slice(-60).reverse().map(b => { const t = F.porN.get(String(b[0])); return t && t.baixas.find(x => x.dia === b[1] && x.valor === b[3]); }).filter(Boolean).slice(0, 5); if (!l.length) return vazio('Nenhum recebimento ainda.');
    return `<div class="cr-ultimos">${l.map(b => bt('titulo', b.t.n, `${bolaBanco(b.banco)}<span><b>${esc(b.t.cli.nome)}</b><small>${esc(banco(b.banco).nome)} · venc. ${curta(b.t.venc)}</small></span><span class="cr-dir"><b>${din(b.valor)}</b><small>${b.dia === HOJE ? 'hoje' : curta(b.dia)}</small></span>`, 'cpg-item')).join('')}</div>`;
  }

  // ---------- títulos ----------
  const ORDENS = { cli: t => t.cli.nome, venc: t => t.venc, pago: t => pagoEm(t), valor: t => t.valor, receb: t => recebido(t), aberto: t => aberto(t) };
  const temData = () => E.venc[0] || E.venc[1] || E.pago[0] || E.pago[1];
  function filtrados() {
    const q = semAcento(E.busca.trim()), dentro = (d, [a, b]) => d && (!a || d >= a) && (!b || d <= b);
    return F.titulos.filter(t => (E.tudo || temData() || t.venc.startsWith(E.mes))
      && (E.sit === 'Todas' ? t.sit !== 'C' : E.sit === 'Em aberto' ? aberto(t) > 0 : situacao(t) === E.sit || (E.sit === 'Em parte' && t.sit === 'P'))
      && (!E.banco || t.baixas.some(b => String(b.banco) === E.banco))
      && (!(E.venc[0] || E.venc[1]) || dentro(t.venc, E.venc)) && (!(E.pago[0] || E.pago[1]) || t.baixas.some(b => dentro(b.dia, E.pago)))
      && (!q || semAcento(t.cli.nome).includes(q) || t.n.includes(q) || String(t.contrato).includes(q)))
      .sort((a, b) => { const x = ORDENS[E.ord](a), y = ORDENS[E.ord](b), r = typeof x === 'number' ? x - y : String(x).localeCompare(String(y)); return (E.desce ? -r : r) || a.cli.nome.localeCompare(b.cli.nome); });
  }
  const entre = (k, nome, [a, b]) => `<div class="cpg-entre ${a || b ? 'on' : ''}"><b>${nome}</b>${[0, 1].map(i => `${i ? '<b>até</b>' : ''}<label class="cpg-dt ${E[k][i] ? 'tem' : ''}"><span>${E[k][i] ? br(E[k][i]) : i ? 'fim' : 'início'}</span><input type="date" data-cpd data-crd="${k}${i}" value="${E[k][i]}" aria-label="${nome} ${i ? 'até' : 'de'}"></label>`).join('')}${bi('limpaData', k, 'X', 'Tirar as datas de ' + nome.toLowerCase())}</div>`;
  function titulos() {
    const l = filtrados(), filtrando = E.busca || E.sit !== 'Todas' || E.banco || temData() || E.tudo, v = l.slice(0, E.linhas), pv = filtrando && E.sit !== 'A vencer' && E.sit !== 'Em aberto' ? { qtd: 0 } : previsto();
    const prev = pv.qtd && !E.busca && !E.tudo && !temData() ? `<div class="cpg-aviso cr-prev">${ic('CalendarClock', 20)}<span><b>Mais ${reais(pv.valor)} previstos em ${nomeMes(E.mes)}.</b> São ${qt(pv.qtd, 'contrato ativo', 'contratos ativos')} que ainda não ${pv.qtd === 1 ? 'tem' : 'têm'} boleto. Quando o IXC gerar, o boleto entra no lugar da previsão.</span>${bt('previsao', E.mes, 'Ver contratos', 'cpg-claro')}</div>` : '';
    return `${prev}<article class="cpg-cx" id="crc-lista"><div class="cpg-cx-t"><h2>Títulos</h2><div class="cpg-lado">${bt('planilha', '', ic('FileSpreadsheet', 17) + 'Excel', 'cpg-claro')}</div></div>
      <div class="cpg-filtros">${procura('busca', E.busca, 'Cliente, nº do título ou contrato')}${sel('sit', ['Todas', 'Em aberto', 'A vencer', 'Vence hoje', 'Em atraso', 'Em parte', 'Recebido', 'Cancelado'], E.sit, 'Situação')}${sel('banco', [['', 'Todos os bancos'], ...F.bancos.map(b => [b.id, b.nome])], E.banco, 'Banco')}${sel('tudo', [['', 'Só o mês'], ['1', 'Todos os meses']], E.tudo ? '1' : '', 'Quais meses')}</div>
      <div class="cpg-filtros">${entre('venc', 'Vencimento', E.venc)}${entre('pago', 'Pagamento', E.pago)}${filtrando ? elo('limpar', '', 'Limpar') : ''}</div>
      <div class="cpg-resumo">${qt(l.length, 'título', 'títulos')} · Em aberto <b>${din(soma(l, aberto))}</b>${(v => (v ? ` (${reais(v)} há mais de 1 ano)` : ''))(soma(l.filter(t => aberto(t) > 0 && antiga(t)), aberto))} · Recebido <b>${din(soma(l, recebido))}</b></div>${v.length ? tabela(v) : vazio('Nenhum título com esses filtros.')}
      ${l.length > v.length ? `<div class="cpg-centro cr-mais">${bt('mais', '', `Mostrar mais ${Math.min(40, l.length - v.length)} de ${l.length - v.length}`, 'cpg-claro')}</div>` : ''}</article>`;
  }
  const pagoEm = t => (t.baixas.length ? t.baixas[t.baixas.length - 1].dia : '');
  const obs = t => { const a = soma(t.baixas, b => b.acr), d = soma(t.baixas, b => b.desc); return a ? `com ${reais(a)} de juros` : d ? `com ${reais(d)} de desconto` : ''; };
  const th = (k, nome, cls = '') => `<th class="${cls}" aria-sort="${E.ord === k ? (E.desce ? 'descending' : 'ascending') : 'none'}">${bt('ordem', k, nome + ic(E.ord === k ? 'ChevronDown' : 'ChevronsUpDown', 14), 'cpg-ord' + (E.ord === k ? ' cr-ord' + (E.desce ? '' : ' cr-sobe') : ''), `title="Ordenar por ${nome.toLowerCase()}"`)}</th>`;
  function tabela(l) {
    return `<div class="cpg-rola"><table class="cpg-tab cpg-contas cr-tits"><thead><tr>${th('cli', 'Cliente', 'c-quem')}<th class="c-cat">Banco</th>${th('venc', 'Vencimento', 'c-venc')}${th('pago', 'Pagamento', 'c-paga')}${th('valor', 'Valor', 'n c-valor')}${th('receb', 'Recebido', 'n c-pago')}${th('aberto', 'Em aberto', 'n c-aberto')}<th class="c-sit">Situação</th></tr></thead><tbody>${l.map(t => {
      const a = aberto(t), st = situacao(t), b = t.baixas[t.baixas.length - 1], o = obs(t);
      return `<tr data-cr="titulo" data-v="${t.n}" tabindex="0" class="${a ? 'cpg-deve' : ''}"><td class="c-quem"><div class="cpg-dono">${b ? bolaBanco(b.banco) : bola('ReceiptText', st === 'Em atraso' ? 'verm' : 'cinza')}<div><b>${esc(t.cli.nome)}</b><small>${esc(t.que)} · nº ${t.n}</small></div></div></td><td class="c-cat">${b ? esc(banco(b.banco).nome) : '—'}</td><td class="c-venc">${br(t.venc)}${b ? `<small class="cpg-cel">Pago ${curta(b.dia)}</small>` : ''}</td><td class="c-paga">${b ? br(pagoEm(t)) : '—'}</td><td class="n c-valor">${din(t.valor)}</td><td class="n c-pago">${b ? din(recebido(t)) : '—'}${o ? `<small>${o}</small>` : ''}</td><td class="n c-aberto"><b>${a ? din(a) : '—'}</b></td><td class="c-sit">${selo(st, TOM[st])}${st === 'Em atraso' ? `<small>${qt(dias(t.venc, HOJE), 'dia', 'dias')}</small>` : ''}</td></tr>`;
    }).join('')}</tbody></table></div>`;
  }

  // ---------- recebimentos: dia × banco ----------
  const segR = () => `<div class="cpg-topo cr-linha"><div class="cpg-seg">${[['dias', 'Por dia e banco'], ['lista', 'Extrato']].map(([k, t]) => bt('rv', k, t, E.rv === k ? 'on' : '', `aria-pressed="${E.rv === k}"`)).join('')}</div></div>`;
  function porDia() {
    if (E.rv === 'lista') return segR() + extrato();
    return segR() + quadroDias();
  }
  function quadroDias() {
    const bx = doMes(), ds = [...new Set(bx.map(b => b.dia))].sort().reverse(), tar = tarifaDe(E.mes), bs = F.bancos.filter(b => bx.some(x => x.banco === b.id));
    const cel = (l, nome) => (l.length ? abre(nome, l, din(soma(l, b => b.valor)), 'cpg-elo') : '<span class="cr-zero">—</span>');
    return `${pendente() || recado()}
      <article class="cpg-cx"><div class="cpg-cx-t"><h2>Por dia e banco</h2><div class="cpg-lado">${bt('planilha', '', ic('FileSpreadsheet', 17) + 'Excel', 'cpg-claro')}</div></div>${ds.length ? `<div class="cpg-rola"><table class="cpg-tab cr-dias"><thead><tr><th>Dia</th>${bs.map(b => `<th class="n"><span class="cr-cab"><i class="cr-${b.cor}"></i>${esc(b.nome)}</span></th>`).join('')}<th class="n">Tarifas</th><th class="n">Total</th></tr></thead><tbody>${ds.map(d => {
        const l = bx.filter(b => b.dia === d), t = tarifaDe(d);
        return `<tr><td class="c-dia"><b>${curta(d)}</b> <small>${d === HOJE ? 'hoje' : diaSem(d)} · ${l.length}</small></td>${bs.map(b => { const x = l.filter(y => y.banco === b.id); return `<td class="n c-b${x.length ? '' : ' c-nada'}" data-n="${esc(b.nome)}">${cel(x, `${b.nome} em ${br(d)}`)}</td>`; }).join('')}<td class="n c-b c-tar${t ? '' : ' c-nada'}" data-n="Tarifas">${t ? din(-t) : '<span class="cr-zero">—</span>'}</td><td class="n c-tot"><b>${abre(`Recebido em ${br(d)}`, l, din(soma(l, b => b.valor)), 'cpg-elo')}</b></td></tr>`;
      }).join('')}</tbody><tfoot><tr><td class="c-dia">${rotulo(E.mes)}</td>${bs.map(b => `<td class="n c-b" data-n="${esc(b.nome)}">${din(soma(bx.filter(x => x.banco === b.id), x => x.valor))}</td>`).join('')}<td class="n c-b c-tar" data-n="Tarifas">${tar ? din(-tar) : cinzaSe(0)}</td><td class="n c-tot">${din(soma(bx, b => b.valor))}</td></tr></tfoot></table></div>` : vazio('Nenhum recebimento neste mês.')}</article>`;
  }

  function recado() {
    const antes = HOJE < F.diario_desde;
    return `<div class="cpg-aviso ${antes ? '' : 'cr-ok'}">${ic(antes ? 'Info' : 'CircleCheck', 20)}<span>${antes ? `<b>A partir de ${br(F.diario_desde)}, a equipe deixa de digitar os recebimentos.</b> Eles vão sozinhos daqui para o Livro Diário, o Fluxo de Caixa e o saldo dos bancos. Até ${br(diaMais(F.diario_desde, -1))}, continue digitando como hoje.`
      : `<b>Desde ${br(F.diario_desde)}, a equipe não digita mais os recebimentos.</b> Eles vêm do IXC e já estão no Livro Diário, no Fluxo de Caixa e no saldo dos bancos. A transferência entre bancos feita no IXC também aparece sozinha.`}</span></div>`;
  }

  // ---------- extrato: os recebimentos em lista, com período livre ----------
  const temPer = () => !!(E.per[0] || E.per[1]);
  const ATALHOS = [['mes', 'Este mês'], ['7', '7 dias'], ['30', '30 dias'], ['ano', 'No ano']];
  const atalho = k => { const h = HOJE; return k === '7' ? [diaMais(h, -6), h] : k === '30' ? [diaMais(h, -29), h] : k === 'ano' ? [h.slice(0, 4) + '-01-01', h] : [h.slice(0, 8) + '01', h]; };
  function recebimentos() {
    const [de, ate] = E.per, q = semAcento(E.busca.trim()), noPer = temPer() ? d => (!de || d >= de) && (!ate || d <= ate) : d => d.startsWith(E.mes);
    return F.titulos.flatMap(t => t.baixas).filter(b => noPer(b.dia) && (!E.banco || String(b.banco) === E.banco) && (!E.forma || (FORMAS[E.forma] ? b.tipo === E.forma : !FORMAS[b.tipo]))
        && (!E.plano || b.plano === E.plano) && (!E.baixa || b.t.forma === E.baixa) && (E.extra !== 'juros' || b.acr > 0) && (E.extra !== 'desconto' || b.desc > 0)
        && (!q || semAcento(b.t.cli.nome).includes(q) || b.t.n.includes(q) || String(b.t.contrato).includes(q)))
      .sort((a, b) => (E.ordR === 'valor' ? b.valor - a.valor : b.dia.localeCompare(a.dia)) || b.valor - a.valor || a.t.cli.nome.localeCompare(b.t.cli.nome));
  }
  function extrato() {
    const l = recebimentos(), v = l.slice(0, E.linhasR), total = soma(l, b => b.valor), juros = soma(l, b => b.acr), desc = soma(l, b => b.desc), [de] = E.per;
    const filtrando = E.busca || E.banco || E.forma || E.plano || E.baixa || E.extra || temPer(), outras = F.temForma && F.titulos.some(t => t.baixas.some(b => b.tipo && !FORMAS[b.tipo]));
    const formas = [['', 'Todas as formas'], ...Object.entries(FORMAS).map(([k, f]) => [k, f[0]]), ...(outras ? [['?', 'Outra']] : [])];
    return `<article class="cpg-cx" id="crc-lista"><div class="cpg-cx-t"><h2>Extrato de recebimentos</h2><div class="cpg-lado">${bt('planilha', '', ic('FileSpreadsheet', 17) + 'Excel', 'cpg-claro')}</div></div>
      <div class="cpg-filtros">${procura('busca', E.busca, 'Cliente, nº do título ou contrato')}${sel('banco', [['', 'Todos os bancos'], ...F.bancos.map(b => [b.id, b.nome])], E.banco, 'Banco')}${F.temForma ? sel('forma', formas, E.forma, 'Forma de pagamento') : ''}${sel('plano', [['', 'Todos os planos'], ...PLANOS.map(([c]) => [c, nomePlano(c)])], E.plano, 'Plano de contas')}${F.temForma ? sel('baixa', [['', 'À mão e automática'], ['M', 'Só baixa à mão'], ['R', 'Só baixa automática']], E.baixa, 'Como foi a baixa') : ''}${sel('extra', [['', 'Com e sem juros'], ['juros', 'Só com juros ou multa'], ['desconto', 'Só com desconto']], E.extra, 'Juros e desconto')}${sel('ordR', [['dia', 'Mais recentes'], ['valor', 'Maiores valores']], E.ordR, 'Ordem')}</div>
      <div class="cpg-filtros">${entre('per', 'Período', E.per)}<div class="cpg-seg cr-atalhos">${ATALHOS.map(([k, t]) => { const on = temPer() && atalho(k).join() === E.per.join(); return bt('per', k, t, on ? 'on' : '', `aria-pressed="${on}"`); }).join('')}</div>${filtrando ? elo('limparR', '', 'Limpar') : ''}</div>
      <div class="cpg-resumo">${temPer() ? '' : `${rotulo(E.mes)} · `}${qt(l.length, 'recebimento', 'recebimentos')} · Total <b>${din(total)}</b>${l.length ? ` · Média <b>${din(total / l.length)}</b> · Mediana <b>${din(C.mediana(l.map(b => b.valor)))}</b>` : ''}${juros ? ` · Juros e multa <b>${din(juros)}</b>` : ''}${desc ? ` · Descontos <b>${din(desc)}</b>` : ''}</div>
      ${de && de < F.desde ? `<p class="cpg-nota cr-antigas">A tela guarda os recebimentos desde ${br(F.desde)}. O que veio antes disso não aparece aqui.</p>` : ''}
      ${v.length ? tabelaR(v) : vazio('Nenhum recebimento com esses filtros.')}
      ${l.length > v.length ? `<div class="cpg-centro cr-mais">${bt('maisR', '', `Mostrar mais ${Math.min(50, l.length - v.length)} de ${l.length - v.length}`, 'cpg-claro')}</div>` : ''}</article>`;
  }
  function tabelaR(l) {
    return `<div class="cpg-rola"><table class="cpg-tab cr-ext"><thead><tr><th class="c-dia">Dia</th><th class="c-quem">Cliente</th><th class="c-cat">Banco</th><th class="c-forma">Forma</th><th class="c-plano">Plano de contas</th><th class="n c-valor">Recebido</th></tr></thead><tbody>${l.map(b => {
      const t = b.t, f = formaDe(b), o = b.acr ? `com ${reais(b.acr)} de juros` : b.desc ? `com ${reais(b.desc)} de desconto` : '';
      return `<tr data-cr="titulo" data-v="${t.n}" tabindex="0"><td class="c-dia"><span class="cr-so-pc">${br(b.dia)}</span><span class="cr-so-cel">${curta(b.dia)}</span><small>${b.dia === HOJE ? 'hoje' : diaSem(b.dia)}</small></td><td class="c-quem"><div class="cpg-dono">${bolaBanco(b.banco)}<div><b>${esc(t.cli.nome)}</b><small>${esc(t.que)} · nº ${t.n}<span class="cr-so-cel"> · ${esc(banco(b.banco).nome)}${F.temForma && f[0] !== banco(b.banco).nome ? ' · ' + esc(f[0]) : ''}</span></small></div></div></td><td class="c-cat">${esc(banco(b.banco).nome)}</td><td class="c-forma">${F.temForma ? esc(f[0]) : '—'}${BAIXA[t.forma] ? `<small>${BAIXA[t.forma]}</small>` : ''}</td><td class="c-plano">${esc(nomePlano(b.plano))}<small>venc. ${br(t.venc)}</small></td><td class="n c-valor"><b>${din(b.valor)}</b>${o ? `<small>${o}</small>` : ''}</td></tr>`;
    }).join('')}</tbody></table></div>`;
  }

  // ---------- calendário: o mês em grade, pelo recebido ou pelos vencimentos em aberto ----------
  const curtoR = c => (c >= 1e5 ? (c / 1e5).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' mil' : Math.round(c / 100).toLocaleString('pt-BR'));
  function diasDoMes(m, rec) {
    const fim = +C.fimDoMes(m).slice(8), bx = rec ? doMes(m) : [], ab = rec ? [] : validos().filter(t => aberto(t) > 0 && t.venc.startsWith(m)), pv = rec ? [] : F.previsao.filter(x => x.dia.startsWith(m) && x.valor > 0);
    return Array.from({ length: fim }, (_, i) => {
      const d = `${m}-${String(i + 1).padStart(2, '0')}`, x = { d, n: i + 1 };
      if (rec) { x.itens = bx.filter(b => b.dia === d); x.vt = soma(x.itens, b => b.valor); x.prev = []; x.vp = 0; }
      else { x.itens = ab.filter(t => t.venc === d); x.vt = soma(x.itens, aberto); x.prev = pv.filter(p => p.dia === d); x.vp = soma(x.prev, p => p.valor); }
      x.v = x.vt + x.vp; x.qp = soma(x.prev, p => p.qtd); return x;
    });
  }
  function calendario() {
    const m = E.mes, rec = E.cal !== 'venc', ds = diasDoMes(m, rec), vago = new Date(m + '-01T12:00:00Z').getUTCDay(), max = Math.max(1, ...ds.map(x => x.v));
    const nivel = v => (v ? 1 + Math.min(3, Math.floor(v / max * 4 - 1e-9)) : 0), conta = x => (rec ? qt(x.itens.length, 'recebimento', 'recebimentos') : [x.itens.length ? qt(x.itens.length, 'título', 'títulos') : '', x.qp ? qt(x.qp, 'contrato', 'contratos') : ''].filter(Boolean).join(' + '));
    const nomeDia = x => (rec ? `Recebido em ${br(x.d)}` : `Em aberto, ${x.d < HOJE ? 'venceu' : 'vence'} em ${br(x.d)}`);
    const cel = x => {
      const cls = `cr-n${nivel(x.v)}${rec ? '' : x.d < HOJE ? ' cr-vencido' : ' cr-venc'}${x.d === HOJE ? ' hoje' : ''}`, rot = `aria-label="${br(x.d)}: ${x.v ? reais(x.v) + ', ' + conta(x) : 'nada'}"`;
      const miolo = `<span class="cr-d">${x.n}</span>${x.v ? `<b class="cr-v"><span class="cr-so-pc">${reais(x.v)}</span><span class="cr-so-cel">${curtoR(x.v)}</span></b><small>${conta(x)}</small>` : ''}`;
      return !rec && !x.itens.length && x.prev.length ? bt('previsao', m, miolo, cls, rot) : abre(nomeDia(x), x.itens, miolo, cls, rot);
    };
    const tot = soma(ds, x => x.v), com = ds.filter(x => x.v), maior = ds.reduce((a, x) => (x.v > a.v ? x : a), { v: 0 });
    const numeros = rec ? [['Recebido no mês', din(tot)], ['Dias com entrada', com.length], ['Média por dia com entrada', com.length ? din(tot / com.length) : '—'], [`Maior dia${maior.v ? ': ' + curta(maior.d) : ''}`, maior.v ? din(maior.v) : '—']]
      : [['Em aberto no mês', din(tot)], ['Já venceu', din(soma(ds.filter(x => x.d < HOJE), x => x.vt))], ['A vencer', din(soma(ds.filter(x => x.d >= HOJE), x => x.vt))], ['Contratos sem boleto', din(soma(ds, x => x.vp))]];
    // as semanas são as linhas do calendário
    const sem = []; for (const x of ds) { const k = Math.floor((x.n - 1 + vago) / 7); (sem[k] ||= { k, l: [] }).l.push(x); }
    const semanas = sem.map(w => ({ nome: `Semana ${w.k + 1}`, sub: `${curta(w.l[0].d)} a ${curta(w.l[w.l.length - 1].d)}`, v: soma(w.l, x => x.v), itens: w.l.flatMap(x => x.itens) })), mS = Math.max(1, ...semanas.map(w => w.v));
    const maiores = com.slice().sort((a, b) => b.v - a.v).slice(0, 5);
    return `<div class="cpg-topo cr-linha"><div class="cpg-seg">${[['rec', 'Recebido'], ['venc', 'Vencimentos em aberto']].map(([k, t]) => bt('cal', k, t, (rec ? 'rec' : 'venc') === k ? 'on' : '', `aria-pressed="${(rec ? 'rec' : 'venc') === k}"`)).join('')}</div></div>
      <article class="cpg-cx"><div class="cpg-numeros">${numeros.map(([n, v]) => dado(n, v)).join('')}</div></article>
      <article class="cpg-cx"><div class="cpg-cx-t"><h2>${rotulo(m)}</h2><div class="cpg-lado">${bt('planilha', '', ic('FileSpreadsheet', 17) + 'Excel', 'cpg-claro')}</div></div>
        <div class="cpg-cal cr-cal${rec ? '' : ' cr-cal-v'}">${['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map(d => `<b>${d}</b>`).join('')}${'<span></span>'.repeat(vago)}${ds.map(cel).join('')}</div>
        <div class="cr-cal-leg"><span>Menos</span>${[1, 2, 3, 4].map(n => `<i class="cr-n${n}${rec ? '' : ' cr-venc'}"></i>`).join('')}<span>Mais</span>${rec ? '' : `<span class="cr-cal-tom"><i class="cr-n3 cr-vencido"></i>Já venceu</span><span class="cr-cal-tom"><i class="cr-n3 cr-venc"></i>A vencer</span>`}</div>
        ${rec ? '' : `<p class="cpg-nota cr-cal-n">Os contratos que ainda não têm boleto entram com o valor do último boleto de cada um. Toque num dia para ver quem vence.</p>`}</article>
      <div class="cpg-g2">${caixa('Por semana do mês', tot ? `<div class="cpg-barras cr-bancos">${semanas.map(w => abre(`${w.nome}, ${w.sub}`, w.itens, `<span>${w.nome}<small>${w.sub}</small></span><b>${din(w.v)}</b><small>${pct(w.v, tot)}</small><em><i style="width:${100 * w.v / mS}%;background:${rec ? '#16a37f' : 'var(--cr-modo)'}"></i></em>`, 'cpg-barra')).join('')}</div>` : vazio(rec ? 'Nenhum recebimento neste mês.' : 'Nada em aberto neste mês.'))}
        ${caixa(rec ? 'Dias de maior entrada' : 'Dias com mais vencimento', maiores.length ? `<div class="cr-ultimos">${maiores.map(x => { const miolo = `${bola(rec ? 'CircleCheck' : x.d < HOJE ? 'CircleAlert' : 'CalendarClock', rec ? 'verde' : x.d < HOJE ? 'verm' : 'roxo')}<span><b>${br(x.d)} · ${diaSem(x.d)}</b><small>${conta(x)}</small></span><span class="cr-dir"><b>${din(x.v)}</b><small>${pct(x.v, tot)} do mês</small></span>`; return !rec && !x.itens.length ? bt('previsao', m, miolo, 'cpg-item') : abre(nomeDia(x), x.itens, miolo, 'cpg-item'); }).join('')}</div>` : vazio(rec ? 'Nenhum recebimento neste mês.' : 'Nada em aberto neste mês.'))}</div>`;
  }

  // ---------- em atraso: por cliente ----------
  function devedores() {
    const g = new Map(); for (const t of E.faixa === ANTIGA ? antigas() : atrasados()) { const x = g.get(t.cli.id) || { cli: t.cli, l: [] }; x.l.push(t); g.set(t.cli.id, x); }
    return [...g.values()].map(x => ({ ...x, v: soma(x.l, aberto), desde: x.l.map(t => t.venc).sort()[0] })).map(x => ({ ...x, d: dias(x.desde, HOJE) }));
  }
  function quemDeve() {
    const q = semAcento(E.buscaA.trim()), f = FAIXAS[E.faixa];
    return devedores().filter(x => (!f || (x.d >= f[1] && x.d <= f[2])) && (!q || semAcento(x.cli.nome).includes(q) || semAcento(x.cli.bairro).includes(q))).sort((a, b) => (E.ordemA === 'valor' ? b.v - a.v || b.d - a.d : b.d - a.d || b.v - a.v));
  }
  function emAtraso() {
    const l = quemDeve(), v = l.slice(0, E.linhasA);
    const total = soma(l, x => x.v), bloq = l.filter(x => x.cli.internet === 'Bloqueada').length, nota = E.faixa === ANTIGA ? '' : (v => (v.length ? `<p class="cpg-nota cr-antigas">Fora desta lista: ${elo('faixa', ANTIGA, din(soma(v, aberto)))} em dívidas com mais de 1 ano (${qt(v.length, 'título', 'títulos')}).</p>` : ''))(antigas());
    return `<div class="cpg-topo cr-linha"><div class="cpg-seg">${bt('faixa', -1, 'Todos', E.faixa < 0 ? 'on' : '', `aria-pressed="${E.faixa < 0}"`)}${FAIXAS.map(([n], i) => bt('faixa', i, n.replace(' dias', i < 3 ? '' : ' dias'), E.faixa === i ? 'on' : '', `aria-pressed="${E.faixa === i}"`)).join('')}</div></div>
      <article class="cpg-cx"><div class="cpg-numeros"><div><small>Em atraso</small><b>${din(total)}</b></div><div><small>Clientes</small><b>${l.length}</b></div><div><small>Com internet bloqueada</small><b>${bloq}</b></div><div><small>Atraso mais antigo</small><b>${l.length ? qt(Math.max(...l.map(x => x.d)), 'dia', 'dias') : '—'}</b></div></div>${nota}</article>
      <article class="cpg-cx"><div class="cpg-cx-t"><h2>Clientes em atraso</h2><div class="cpg-lado">${bt('planilha', '', ic('FileSpreadsheet', 17) + 'Excel', 'cpg-claro')}</div></div><div class="cpg-filtros">${procura('buscaA', E.buscaA, 'Cliente ou bairro')}${sel('ordemA', [['valor', 'Maior valor primeiro'], ['tempo', 'Mais antigo primeiro']], E.ordemA, 'Ordem')}</div>
      ${v.length ? `<div class="cpg-rola"><table class="cpg-tab cr-deve"><thead><tr><th>Cliente</th><th>Vencido desde</th><th class="n">Dias</th><th class="n">Títulos</th><th>Internet</th><th class="n">Em atraso</th></tr></thead><tbody>${v.map(x => `<tr data-cr="lista" data-v="${guarda(x.cli.nome, x.l)}" tabindex="0"><td class="c-quem"><div class="cpg-dono">${bola('Users', x.d > 30 ? 'verm' : 'lar')}<div><b>${esc(x.cli.nome)}</b><small>${esc(x.cli.bairro)}</small></div></div></td><td class="c-desde">${br(x.desde)}<small class="cr-so-cel">${qt(x.d, 'dia', 'dias')} · ${qt(x.l.length, 'título', 'títulos')}</small></td><td class="n c-dias">${x.d}</td><td class="n c-qt">${x.l.length}</td><td class="c-net">${selo(x.cli.internet, TOM_NET[x.cli.internet])}</td><td class="n c-deve"><b>${din(x.v)}</b></td></tr>`).join('')}</tbody></table></div>${l.length > v.length ? `<div class="cpg-centro cr-mais">${bt('maisA', '', `Mostrar mais ${Math.min(25, l.length - v.length)} de ${l.length - v.length}`, 'cpg-claro')}</div>` : ''}` : vazio('Ninguém em atraso com esses filtros.')}</article>`;
  }

  // ---------- projeção: quanto deve entrar a cada dia ----------
  /* A conta fica em contas-receber-calculos.js. Cada cliente segue a curva do grupo dele na
     Cobrança inteligente (ixc_receber_perfis); os contratos ainda sem boleto seguem a curva geral. */
  const GRUPO_TOM = ['cinza', 'verde', 'azul', 'lar', 'verm'];
  let P = null, pedindoP = null;
  function perfis() {
    if (P && P.dia === HOJE) return P; if (pedindoP) return null;
    pedindoP = (async () => {
      try { const { data, error } = await sbClient.rpc('ixc_receber_perfis'); if (error) throw error; P = { ...(data || {}), dia: HOJE, ok: true }; }
      catch (e) { P = { perfis: {}, dia: HOJE, ok: false, erro: String((e && e.message) || e).slice(0, 140) }; }
      pedindoP = null; memo.clear(); if (naTela() && (E.aba === PROJ || E.aba === KPI || E.aba === PAINEL)) desenhar();
    })();
    return null;
  }
  const grupoDe = t => { const p = P && P.perfis && P.perfis[t.cli.id]; return p && p[0] >= 1 && p[0] <= 4 ? p[0] : 0; };
  // o que vem de amanhã em diante: curva com os dias que já acabaram, títulos como estão agora
  const memo = new Map();
  function prevista(H) {
    const chave = ['p', F.versao, H, P ? P.dia + P.ok : '', [...E.fora].sort().join(',')].join('|'); if (memo.has(chave)) return memo.get(chave);
    const hj = C.num(HOJE), A = hj + 1, curva = curvaHoje(), us = C.abertos(F.titulos, A, grupoDe).filter(u => !E.fora.has(u.t.n));
    for (const x of F.previsao) if (x.dia > HOJE && x.valor > 0) us.push({ prev: x, v: C.num(x.dia), valor: x.valor, g: C.GERAL });
    const p = C.prever(curva, us, A, H, C.semana(F.titulos, hj)), r = { A, H, curva, us, p, venc: soma(p.dias, d => d.vence) };
    if (memo.size > 12) memo.clear(); memo.set(chave, r); return r;
  }
  function curvaHoje() {
    const chave = ['c', F.versao, P ? P.dia + P.ok : ''].join('|'); if (!memo.has(chave)) memo.set(chave, C.curvas(F.titulos, C.num(HOJE), grupoDe, inicio()));
    return memo.get(chave);
  }
  function testes(H) {
    const chave = ['t', F.versao, H, P ? P.dia + P.ok : ''].join('|'); if (memo.has(chave)) return memo.get(chave);
    const l = C.testar(F.titulos, { hoje: HOJE, dias: H, grupo: grupoDe, desde: inicio() }), r = { l, cen: C.cenarios(l) }; memo.set(chave, r); return r;
  }
  const PRAZOS = [7, 15, 30, 60];
  const passo = m => { const u = 10 ** Math.floor(Math.log10(Math.max(m, 400) / 4)); return Math.ceil(m / 4 / u) * u; };
  const eixo = c => (c >= 1e5 ? (c / 1e5).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' mil' : (c / 100).toLocaleString('pt-BR'));
  const pc = (x, casas = 0) => (x * 100).toLocaleString('pt-BR', { maximumFractionDigits: casas }) + '%';
  const medida = (icone, tom, nome, valor, sub, acao = '', v = '') => { const miolo = `<span class="cpg-cart-t">${bola(icone, tom)}${nome}</span><strong>${valor}</strong><small>${sub}</small>`; return acao ? bt(acao, v, miolo, 'cpg-med') : `<div class="cpg-med">${miolo}</div>`; };
  function projecao() {
    if (!perfis()) return `<article class="cpg-cx"><div class="cpg-vazio cr-abrindo">${ic('RefreshCw', 24)}<span>Montando a previsão…</span></div></article>`;
    const c = prevista(E.dias), t = testes(E.dias), cen = t.cen, d = c.p.dias, de = d[0].data, ate = d[d.length - 1].data;
    if (!d.some(x => x.data === E.pDia)) E.pDia = (d.find(x => x.valor === Math.max(...d.map(y => y.valor))) || d[0]).data;
    const erro = cen.erro == null ? '' : ` Nos testes dos últimos ${qt(cen.n, 'mês', 'meses')}, a conta errou em média ${pc(cen.erro)}.`;
    const semGrupos = !P.ok ? ` Os grupos da Cobrança inteligente não vieram (${esc(P.erro)}); a conta usou a curva geral.` : '';
    return `<div class="cpg-topo cr-linha"><div class="cpg-seg">${PRAZOS.map(n => bt('dias', n, `${n} dias`, E.dias === n ? 'on' : '', `aria-pressed="${E.dias === n}"`)).join('')}</div>
      ${E.fora.size ? `<div class="cpg-cond cr-fora"><span>${ic('Info', 16)}${qt(E.fora.size, 'título fora da conta', 'títulos fora da conta')}</span>${elo('volta', '', 'Voltar todos')}</div>` : ''}</div>
      <div class="cpg-cond"><span>${ic('CalendarDays', 16)}${br(de)} a ${br(ate)} · Títulos em aberto e contratos ainda sem boleto · Dívidas com mais de 1 ano ficam fora</span></div>
      <div class="cpg-g4">${medida('ChartSpline', 'roxo', 'Deve entrar', din(c.p.total), 'O mais provável, pelo jeito de pagar de cada cliente')}${medida('ShieldCheck', 'lar', 'Cauteloso', din(c.p.total * cen.baixo), cen.n >= 3 ? 'Com o pior acerto dos testes' : '10% abaixo do provável')}${medida('TrendingUp', 'verde', 'Otimista', din(c.p.total * cen.alto), cen.n >= 3 ? 'Com o melhor acerto dos testes' : '10% acima do provável')}${medida('CalendarClock', 'azul', 'Pelo vencimento', din(c.venc), 'Tudo no dia em que vence, como a Tesouraria conta hoje')}</div>
      <div class="cpg-aviso">${ic('Calculator', 22)}<span><b>Como a conta é feita.</b> Cada cliente segue o jeito de pagar do grupo dele na Cobrança inteligente, medido nos títulos dos últimos 12 meses. Quem já está atrasado segue o que costuma acontecer com quem está atrasado há o mesmo tempo.${erro}${semGrupos}</span></div>
      <div class="cpg-g2 cpg-gproj">${caixa('Entradas somadas', linhaProj(c, cen) + `<p class="cpg-nota">Toque em um ponto para ver quem deve pagar no dia.</p>`)}<article class="cpg-cx cpg-dia" id="crc-dia" aria-live="polite">${diaProj(c, d.findIndex(x => x.data === E.pDia))}</article></div>
      <div class="cpg-g2">${caixa('Por grupo de cliente', porGrupo(c))}${caixa('Teste com os meses que passaram', testeProj(t.l, E.dias))}</div>
      ${caixa('Dia a dia', diasProj(c, cen), bt('planilha', '', ic('FileSpreadsheet', 17) + 'Excel', 'cpg-claro'))}`;
  }
  function linhaProj(c, cen) {
    const d = c.p.dias, n = d.length, v = d.map(x => x.somado), lo = v.map(x => x * cen.baixo), hi = v.map(x => x * cen.alto); let a = 0; const ve = d.map(x => (a += x.vence));
    const topo = passo(Math.max(...hi, ...ve, 1)) * 4, X = i => (n > 1 ? 100 * i / (n - 1) : 50), Y = x => 100 - x / topo * 100, risco = l => l.map((x, i) => (i ? 'L' : 'M') + X(i).toFixed(2) + ' ' + Y(x).toFixed(2)).join(' ');
    const faixa = risco(hi) + ' ' + lo.map((x, i) => [i, x]).reverse().map(([i, x]) => 'L' + X(i).toFixed(2) + ' ' + Y(x).toFixed(2)).join(' ') + 'Z';
    const nm = Math.min(n, n < 9 ? 8 : 6) - 1, marcas = new Set(Array.from({ length: nm + 1 }, (_, i) => Math.round((n - 1) * i / nm)));
    return `<div class="cpg-chave cpg-linhas"><span>Deve entrar</span><span>Pelo vencimento</span><span class="cr-leg-faixa">Entre o cauteloso e o otimista</span></div><div class="cpg-linha cpg-alta cr-linha-proj">${[0, 1, 2, 3, 4].map(i => `<u style="top:${Y(topo * i / 4)}%"><span class="val-monetario">${eixo(topo * i / 4)}</span></u>`).join('')}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d="${faixa}" fill="#665bf6" fill-opacity=".13"/><path d="${risco(ve)}" fill="none" stroke="#20b5a3" stroke-dasharray="6 4" stroke-width="2.2" vector-effect="non-scaling-stroke"/><path d="${risco(v)}" fill="none" stroke="#6a5ff0" stroke-width="2.8" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>
      ${d.map((x, i) => bt('pDia', x.data, `<i style="top:${Y(v[i])}%;${n > 15 && x.data !== E.pDia ? 'opacity:0' : ''}"></i><span class="cpg-dica ${i < n * .31 ? 'ini' : i > n * .7 ? 'fim' : ''}"><b>${curta(x.data)} (${diaSem(x.data)})</b>Deve entrar ${din(x.valor)}<br>Somado ${din(x.somado)}${x.vence ? `<br>Vencem ${din(x.vence)}` : ''}</span>`, `cpg-ponto ${x.data === E.pDia ? 'on' : ''}`, `style="left:${X(i)}%;width:${100 / n}%" aria-label="${br(x.data)}: ${reais(x.valor)}"`) + (marcas.has(i) ? `<span class="cpg-tique" style="left:${X(i)}%">${curta(x.data)}</span>` : '')).join('')}</div>`;
  }
  function diaProj(c, j) {
    const x = c.p.dias[j], l = C.doDia(c.curva, c.us, c.A, j, x.fator), tits = l.filter(y => y.u.t), prev = l.filter(y => y.u.prev), vPrev = soma(prev, y => y.valor);
    const ate = Math.min(60, tits.length);
    return `<div class="cpg-dia-t"><h3>${br(x.data)} · ${diaSem(x.data)}</h3><b>${din(x.valor)}</b></div><p class="cpg-nota">${x.vence ? `Vencem ${din(x.vence)} neste dia. ` : ''}Somado até aqui: <b>${din(x.somado)}</b></p>
      <div class="cpg-dia-l">${tits.slice(0, ate).map(y => { const t = y.u.t; return `<div class="cpg-item cr-quem">${bt('titulo', t.n, `${bola('Users', GRUPO_TOM[y.u.g])}<span><b>${esc(t.cli.nome)}</b><small>${esc(t.que)} · ${t.venc < HOJE ? 'venceu ' + curta(t.venc) : 'vence ' + curta(t.venc)} · ${esc(C.GRUPOS[y.u.g])}</small></span><span class="cr-dir"><b>${din(y.valor)}</b><small>${pc(y.u.chance)} no período</small></span>`, 'cr-quem-b')}${bi('tira', t.n, 'X', 'Tirar este título da conta', 'cr-tira')}</div>`; }).join('')}
        ${prev.length ? `<div class="cpg-item cr-quem">${bola('CalendarClock', 'cinza')}<span><b>Contratos ainda sem boleto</b><small>${qt(soma(prev, y => y.u.prev.qtd), 'contrato', 'contratos')} · o valor do último boleto de cada um</small></span><span class="cr-dir"><b>${din(vPrev)}</b></span></div>` : ''}
        ${tits.length > ate ? `<p class="cpg-nota">E mais ${tits.length - ate} com valores menores.</p>` : ''}${l.length ? '' : vazio('Nada previsto para este dia.')}</div>`;
  }
  function porGrupo(c) {
    const gs = [1, 2, 3, 4, 0].map(g => { const l = c.us.filter(u => u.t && u.g === g); return { nome: C.GRUPOS[g], tom: GRUPO_TOM[g], l, aberto: soma(l, u => u.valor), espera: soma(l, u => u.espera) }; }), pv = c.us.filter(u => u.prev);
    if (pv.length) gs.push({ nome: 'Contratos sem boleto', tom: 'cinza', l: pv, aberto: soma(pv, u => u.valor), espera: soma(pv, u => u.espera), prev: true });
    const vis = gs.filter(g => g.l.length), m = Math.max(1, ...vis.map(g => g.aberto));
    return vis.length ? `<div class="cpg-rola"><table class="cpg-tab cr-grupos"><thead><tr><th>Grupo</th><th class="n c-qt">Títulos</th><th class="n c-ab">Em aberto</th><th class="n">Deve entrar</th><th class="n c-parte">Parte</th></tr></thead><tbody>${vis.map(g => `<tr><td><span class="cr-cab"><i class="cr-g-${g.tom}"></i>${esc(g.nome)}</span>${g.prev ? '' : `<small class="cr-barra"><i style="width:${100 * g.aberto / m}%"></i></small>`}</td><td class="n c-qt">${g.prev ? soma(g.l, u => u.prev.qtd) : g.l.length}</td><td class="n c-ab">${din(g.aberto)}</td><td class="n"><b>${din(g.espera)}</b><small class="cr-so-cel">${g.aberto ? pc(g.espera / g.aberto) : '—'} de ${din(g.aberto)}</small></td><td class="n c-parte">${g.aberto ? pc(g.espera / g.aberto) : '—'}</td></tr>`).join('')}</tbody></table></div>
      <p class="cpg-nota">Em aberto: o que já existe, inclusive o que vence depois do período. Parte: quanto disso deve entrar até ${curta(c.p.dias[c.p.dias.length - 1].data)}.</p>` : vazio('Nada em aberto.');
  }
  function testeProj(l, H) {
    if (!l.length) return vazio('Ainda não há meses suficientes para testar.');
    return `<div class="cpg-rola"><table class="cpg-tab cr-testes"><thead><tr><th>Começando em</th><th class="n c-prev">Previsto</th><th class="n">Entrou</th><th class="n">Diferença</th></tr></thead><tbody>${l.map(x => { const d = x.previsto ? x.entrou / x.previsto - 1 : 0; return `<tr><td><span class="cr-so-pc">${br(x.de)}</span><span class="cr-so-cel">${curta(x.de)}</span><small>${H} dias, até ${curta(x.ate)}</small></td><td class="n c-prev">${din(x.previsto)}</td><td class="n">${din(x.entrou)}<small class="cr-so-cel">previsto ${din(x.previsto)}</small>${x.novos ? `<small>+ ${din(x.novos)} fora da conta</small>` : ''}</td><td class="n"><span class="cpg-selo cpg-${Math.abs(d) <= .05 ? 'verde' : Math.abs(d) <= .12 ? 'lar' : 'verm'}">${d >= 0 ? '+' : '−'}${pc(Math.abs(d), 1)}</span></td></tr>`; }).join('')}</tbody></table></div>
      <p class="cpg-nota">Cada linha refaz a conta no 1º dia do mês, só com o que se sabia naquele dia, e compara com o que entrou desses títulos. Fora da conta: o que entrou de cobrança nova (venda, taxa, proporcional) e de dívida com mais de 1 ano. O grupo de cada cliente é o de hoje.</p>`;
  }
  function diasProj(c, cen) {
    return `<div class="cpg-rola cpg-alto"><table class="cpg-tab cpg-rel cr-pdias"><thead><tr><th>Dia</th><th class="n">Vencem</th><th class="n">Deve entrar</th><th class="n c-cen">Cauteloso</th><th class="n c-cen">Otimista</th><th class="n">Somado</th></tr></thead><tbody>${c.p.dias.map(x => `<tr class="${x.data === E.pDia ? 'cr-on' : ''}"><td>${bt('pDia', x.data, `<b>${curta(x.data)}</b> <small>${diaSem(x.data)}</small>`, 'cpg-elo')}</td><td class="n">${x.vence ? din(x.vence) : cinzaSe(0)}</td><td class="n"><b>${din(x.valor)}</b></td><td class="n c-cen">${din(x.valor * cen.baixo)}</td><td class="n c-cen">${din(x.valor * cen.alto)}</td><td class="n">${din(x.somado)}</td></tr>`).join('')}</tbody>
      <tfoot><tr><td>${E.dias} dias</td><td class="n">${din(c.venc)}</td><td class="n">${din(c.p.total)}</td><td class="n c-cen">${din(c.p.total * cen.baixo)}</td><td class="n c-cen">${din(c.p.total * cen.alto)}</td><td></td></tr></tfoot></table></div>`;
  }

  // ---------- indicadores do mês ----------
  const metaChave = m => 'receber:' + m;
  // a meta: a que foi posta aqui; sem ela, o orçado de receita do Planejamento (cenário Base, contas 3.1)
  function metaDe(m) {
    const metas = (typeof gd === 'function' && gd('sf_metas')) || {}, aqui = +metas[metaChave(m)] || 0;
    if (aqui > 0) return { valor: Math.round(aqui * 100), aqui: true };
    const ano = m.slice(0, 4), i = +m.slice(5) - 1, k = id => +metas[`p:base:${ano}:${id}:${i}`] || 0, v = ['rec_3_1_1', 'rec_3_1_2', 'rec_3_1_3', 'rec_3_1_4'].reduce((a, id) => a + k(id), 0) || k('rec');
    return v > 0 ? { valor: Math.round(v * 100), aqui: false } : null;
  }
  const dd = x => x.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
  function indicadores() {
    if (!perfis()) return `<article class="cpg-cx"><div class="cpg-vazio cr-abrindo">${ic('RefreshCw', 24)}<span>Montando os indicadores…</span></div></article>`;
    const k = C.indicadores(F.titulos, E.mes, HOJE), atual = E.mes === HOJE.slice(0, 7), dif = k.recebido - k.antes;
    const prazo = k.prazo == null ? '—' : Math.abs(k.prazo) < .05 ? 'No dia' : `${dd(Math.abs(k.prazo))} ${Math.abs(k.prazo) < 1.05 ? 'dia' : 'dias'} ${k.prazo > 0 ? 'depois' : 'antes'}`;
    const q = [['Recebido no mês', din(k.recebido), k.antes ? `${reais(Math.abs(dif))} ${dif >= 0 ? 'a mais' : 'a menos'} que ${nomeMes(k.ant)}${atual ? ' nos mesmos dias' : ''}` : qt(k.n, 'recebimento', 'recebimentos'), 'aba', DIAS],
      ['Pago até o vencimento', k.venceu ? pct(k.emDia, k.venceu) : '—', k.venceu ? `${reais(k.emDia)} de ${reais(k.venceu)} que venceram${atual ? ' até ontem' : ''} · ${k.nEmDia} de ${qt(k.nVenceu, 'título', 'títulos')}` : 'Nenhum título venceu ainda neste mês', 'sit', 'Todas'],
      ['Prazo médio de recebimento', prazo, k.prazo == null ? 'Nenhum recebimento neste mês' : 'Do vencimento ao pagamento, pesando o valor de cada recebimento do mês', 'aba', DIAS],
      ['Juros e multa recebidos', din(k.juros), `Descontos dados: ${reais(k.desconto)}`, 'aba', DIAS],
      ['Valor médio por recebimento', k.n ? din(k.recebido / k.n) : '—', k.dias ? `${qt(k.dias, 'dia', 'dias')} com entrada · média de ${reais(k.recebido / k.dias)} por dia` : 'Nenhum recebimento neste mês', 'aba', DIAS],
      [`Ainda em aberto de ${nomeMes(k.ant)}`, k.antValor ? pct(k.antAberto, k.antValor) : '—', k.antValor ? `${reais(k.antAberto)} de ${reais(k.antValor)} que venceram em ${nomeMes(k.ant)} · ${qt(k.antNAberto, 'título', 'títulos')}` : 'Nenhum título venceu nesse mês', 'faixa', -1]];
    return `<div class="cpg-g3">${q.map(([t, v, s, a, x]) => bt(a, x, `<h3>${t}</h3><strong>${v}</strong><small>${s}</small>`, 'cpg-kpi')).join('')}</div>
      <div class="cpg-g2">${caixa('Meta de ' + nomeMes(E.mes), meta(k, atual), podeLer() ? bt('meta', E.mes, ic('Pencil', 16) + 'Mudar', 'cpg-claro') : '')}${caixa('Carteira hoje', carteiraHoje(), elo('aba', ATRASO, 'Ver em atraso'))}</div>`;
  }
  function meta(k, atual) {
    const mt = metaDe(E.mes), fim = C.fimDoMes(E.mes), resto = atual ? C.num(fim) - C.num(HOJE) : 0;
    // quanto ainda deve entrar até o fim do mês, pela previsão
    const vem = atual && resto > 0 ? prevista(resto).p.total : 0, fecha = k.recebido + vem;
    if (!mt) return `<div class="cpg-vazio">${ic('Target', 24)}<span>Sem meta para ${nomeMes(E.mes)}. ${podeLer() ? 'Toque em Mudar para pôr uma, ou preencha o orçado de receita no Planejamento.' : 'Ela vem do orçado de receita do Planejamento.'}</span></div>${atual && vem ? `<p class="cpg-nota cr-meta-n">Pela previsão, o mês fecha em <b>${din(fecha)}</b>.</p>` : ''}`;
    const falta = Math.max(0, mt.valor - k.recebido), p = k.recebido / mt.valor, diasFalta = atual ? resto + 1 : 0;
    return `<div class="cr-meta"><div class="cr-meta-t"><strong>${pc(Math.min(p, 9.99))}</strong><span>${din(k.recebido)} de ${din(mt.valor)}</span></div><div class="cpg-medidor cr-medidor"><i style="width:${Math.min(100, p * 100)}%"></i>${atual && vem ? `<i class="cr-vem" style="width:${Math.max(0, Math.min(100, fecha / mt.valor * 100) - Math.min(100, p * 100))}%"></i>` : ''}</div>
      <ul class="cr-lista">${falta ? `<li>${atual ? `Faltam <b>${din(falta)}</b>: <b>${din(falta / Math.max(1, diasFalta))}</b> por dia até ${curta(fim)}.` : `Faltaram <b>${din(falta)}</b>.`}</li>` : `<li><b>Meta batida</b>${k.recebido > mt.valor ? `, com ${din(k.recebido - mt.valor)} a mais` : ''}.</li>`}
      ${atual && vem ? `<li>Pela previsão, o mês fecha em <b>${din(fecha)}</b> (${pc(fecha / mt.valor)} da meta).</li>` : ''}
      <li>${mt.aqui ? 'Meta posta aqui no Contas a Receber.' : 'Meta do Planejamento: orçado de receita (contas 3.1), cenário Base.'}</li></ul></div>`;
  }
  function carteiraHoje() {
    const x = C.carteira(F.titulos, HOJE);
    return `<div class="cpg-numeros cr-carteira"><div><small>Em atraso</small><b>${din(x.atraso)}</b></div><div><small>Parte da carteira</small><b>${pc(x.parte)}</b></div><div><small>Atraso médio</small><b>${qt(Math.round(x.ponderado), 'dia', 'dias')}</b></div><div><small>10 maiores devedores</small><b>${pc(x.parteDez)}</b></div></div>
      <p class="cpg-nota">Parte da carteira: do que está em aberto, quanto já venceu. Atraso médio pesando o valor. ${x.antiga ? `Dívidas com mais de 1 ano (${din(x.antiga)}) ficam fora, como no Em atraso.` : ''}</p>`;
  }
  function verMeta(m) {
    const mt = metaDe(m);
    const v = mt ? (mt.valor / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '';
    janela('Meta de ' + rotulo(m).toLowerCase(), `<label class="cpg-l"><span>Quanto deve entrar no mês (R$)</span><input class="cpg-campo" id="cr-meta-v" inputmode="decimal" autocomplete="off" value="${esc(v)}" placeholder="0,00"></label>
      <p class="cpg-nota cr-cima">${mt && mt.aqui ? 'Esta meta foi posta aqui.' : 'Sem meta posta aqui, vale o orçado de receita do Planejamento (contas 3.1, cenário Base).'} Ela vale só para ${nomeMes(m)} e fica gravada para todos.</p>
      <div class="cr-botoes">${bt('salvaMeta', m, 'Salvar', 'cpg-forte')}${mt && mt.aqui && (window._usuario || {}).perfil === 'admin' ? bt('metaPlan', m, 'Usar a do Planejamento', 'cpg-claro') : ''}</div>`);
  }
  function salvaMeta(m, apaga) {
    const metas = gd('sf_metas'), k = metaChave(m), c = document.getElementById('cr-meta-v'), v = apaga ? 0 : parseFloat(String(c ? c.value : '').replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.'));
    if (!apaga && !(v > 0)) return avisa('Digite um valor maior que zero.', true);
    if (v > 0) metas[k] = Math.round(v * 100) / 100; else delete metas[k];
    sd('sf_metas', metas); fechar(); desenhar();
  }

  // ---------- BI ----------
  const LENTES = [['rec', 'Recebido'], ['safra', 'Safra dos vencimentos']];
  const DIMS = [['forma', 'Forma de pagamento'], ['banco', 'Banco'], ['plano', 'Plano de contas'], ['bairro', 'Bairro'], ['faixa', 'Faixa de valor'], ['internet', 'Internet'], ['baixa', 'Baixa']];
  const SERIE = [1, 2, 3, 4, 5].map(i => `var(--cr-s${i})`), OUTROS = 'var(--cr-sx)';
  let biMemo = { v: null };
  // todos os recebimentos, uma vez por leitura do IXC
  const recBi = () => { if (biMemo.v !== F.versao) biMemo = { v: F.versao, rec: F.titulos.flatMap(t => t.baixas) }; return biMemo.rec; };
  const dims = () => DIMS.filter(([k]) => F.temForma || (k !== 'forma' && k !== 'baixa'));
  const dimAtual = () => (dims().some(([k]) => k === E.biDim) ? E.biDim : dims()[0][0]);
  const nomeDim = k => DIMS.find(x => x[0] === k)[1];
  // cada dimensão: o grupo de um recebimento e a cor de cada grupo (a cor segue o grupo, não a posição)
  function dimDe(k) {
    const fixa = (nomes, cores) => n => cores[nomes.indexOf(n)] || OUTROS;
    if (k === 'banco') return { chave: b => banco(b.banco).nome, cor: n => { const x = F.bancos.find(y => y.nome === n); return x && x.cor !== 'outro' ? `var(--cr-${x.cor})` : OUTROS; } };
    if (k === 'forma') return { chave: b => formaDe(b)[0], cor: n => (Object.values(FORMAS).find(f => f[0] === n) || [])[3] || OUTROS };
    if (k === 'plano') return { chave: b => nomePlano(b.plano), cor: n => (PLANOS.find(p => nomePlano(p[0]) === n) || [])[2] || OUTROS };
    if (k === 'faixa') { const nomes = C.FAIXAS_VALOR.map(f => f[0]); return { chave: b => nomes[C.faixaValor(b.t.valor)], cor: fixa(nomes, SERIE), ordem: n => nomes.indexOf(n), nota: 'Pelo valor do título, sem juros.' }; }
    if (k === 'internet') { const nomes = ['Ativa', 'Bloqueada', 'Desligada']; return { chave: b => b.t.cli.internet, cor: fixa(nomes, [SERIE[2], SERIE[1]]), ordem: n => nomes.indexOf(n), nota: 'Internet de hoje de cada cliente, não a do dia do pagamento.' }; }
    if (k === 'baixa') return { chave: b => BAIXA[b.t.forma] || 'Não informada', cor: fixa([BAIXA.R, BAIXA.M], SERIE), nota: 'Baixa automática: pelo retorno do banco. À mão: feita pela equipe no IXC.' };
    // bairro: os 5 que mais receberam no período todo ficam com cor; os outros se juntam
    const top = agrupa(recBi(), b => b.t.cli.bairro).map(x => x.nome).filter(n => n !== 'Sem bairro').slice(0, 5);
    return { chave: b => b.t.cli.bairro, cor: fixa(top, SERIE), junta: top, resto: 'Outros bairros' };
  }
  // o primeiro dia que o espelho do IXC tem inteiro: o mês do primeiro recebimento, nunca antes do início da tela
  function inicio() {
    if (inicio.v !== F.versao) { let m = ''; for (const t of F.titulos) for (const b of t.baixas) if (!m || b.dia < m) m = b.dia; const d = m ? m.slice(0, 7) + '-01' : F.desde; inicio.v = F.versao; inicio.d = d > F.desde ? d : F.desde; }
    return inicio.d;
  }
  const fimBi = () => (E.mes > HOJE.slice(0, 7) ? HOJE.slice(0, 7) : E.mes);
  const mesesBi = n => { const fim = fimBi(), ini = inicio().slice(0, 7); return Array.from({ length: n }, (_, i) => mesMais(fim, i + 1 - n)).filter(m => m >= ini); };
  const curto = m => MESES[+m.slice(5) - 1].slice(0, 3) + '/' + m.slice(2, 4);
  // a dimensão em séries: no bairro, os que não têm cor viram uma série só
  function series(mz, d) {
    const l = [], resto = { nome: d.resto || 'Outros', cor: OUTROS, cel: mz.ms.map(() => ({ valor: 0, l: [] })), total: 0, n: 0 };
    for (const g of mz.grupos) {
      if (d.junta && !d.junta.includes(g.nome)) { g.cel.forEach((c, i) => { resto.cel[i].valor += c.valor; resto.cel[i].l.push(...c.l); }); resto.total += g.total; resto.n += g.n; continue; }
      l.push({ ...g, cor: d.cor(g.nome) });
    }
    if (d.ordem) l.sort((a, b) => d.ordem(a.nome) - d.ordem(b.nome));
    if (resto.total) l.push(resto);
    return l;
  }
  const corDe = (d, n) => (d.junta && !d.junta.includes(n) ? OUTROS : d.cor(n));
  function biTela() {
    const cab = `<div class="cpg-topo cr-linha"><div class="cpg-seg">${LENTES.map(([k, t]) => bt('biLente', k, t, E.biLente === k ? 'on' : '', `aria-pressed="${E.biLente === k}"`)).join('')}</div>
      <div class="cpg-lado cr-bi-lado">${E.biLente === 'rec' ? sel('biDim', dims(), dimAtual(), 'Abrir por') : ''}${sel('biMeses', [[6, '6 meses'], [12, '12 meses']], E.biMeses, 'Quantos meses')}</div></div>`;
    return cab + (E.biLente === 'safra' ? biSafra() : biRec());
  }
  function biRec() {
    const ms = mesesBi(+E.biMeses); if (!ms.length) return `<article class="cpg-cx">${vazio(`O IXC só tem recebimentos desde ${br(inicio())}.`)}</article>`;
    const dk = dimAtual(), d = dimDe(dk), nd = nomeDim(dk), fim = ms[ms.length - 1], atual = fim === HOJE.slice(0, 7), rec = recBi();
    const mz = C.matriz(rec, d.chave, ms), s = series(mz, d), base = E.biBase === 'ano' ? mesMais(fim, -12) : mesMais(fim, -1), temBase = base >= inicio().slice(0, 7), lim = atual ? HOJE.slice(8) : '31';
    const A = rec.filter(b => b.dia.startsWith(fim)), B = temBase ? rec.filter(b => b.dia.startsWith(base) && b.dia.slice(8) <= lim) : [], v = C.variacao(A, B, d.chave);
    const cA = new Set(A.map(b => b.t.cli.id)).size, cB = new Set(B.map(b => b.t.cli.id)).size, nB = E.biBase === 'ano' ? rotulo(base).toLowerCase() : nomeMes(base), quando = atual ? ' nos mesmos dias' : '';
    const dif = (x, y, f) => (x >= y ? `${f(x - y)} a mais` : `${f(y - x)} a menos`);
    const med = mz.total / ms.length;
    return `<div class="cpg-cond"><span>${ic('CalendarDays', 16)}Pelo dia do recebimento · ${rotulo(fim)}${atual ? ' até hoje' : ''}${temBase ? ` contra ${nB}${quando}` : ''}</span>${d.nota ? `<span class="cr-cond-n">${esc(d.nota)}</span>` : ''}</div>
      <div class="cpg-g4">${medida('Wallet', 'roxo', 'Recebido em ' + nomeMes(fim), din(v.a), temBase && v.b ? `${dif(v.a, v.b, reais)} que ${nB}${quando} (${v.a >= v.b ? '+' : '−'}${pc(Math.abs(v.d / v.b), 1)})` : qt(v.na, 'recebimento', 'recebimentos'), 'aba', DIAS)}
        ${medida('ReceiptText', 'azul', 'Recebimentos', v.na.toLocaleString('pt-BR'), `Média de ${reais(v.ma)}${temBase && v.nb ? ` · antes ${reais(v.mb)}` : ''}`, 'rv', 'lista')}
        ${medida('Users', 'verde', 'Clientes que pagaram', cA.toLocaleString('pt-BR'), temBase && cB ? `${dif(cA, cB, n => n.toLocaleString('pt-BR'))} que ${nB}${quando}` : 'Clientes diferentes no mês')}
        ${medida('CalendarRange', 'lar', `Últimos ${qt(ms.length, 'mês', 'meses')}`, din(mz.total), `Média de ${reais(med)} por mês${ms.includes(HOJE.slice(0, 7)) ? ', com o mês atual até hoje' : ''}`)}</div>
      <div class="cpg-g2 cpg-gproj">${caixa('Evolução por ' + nd.toLowerCase(), evolucaoBi(mz, s))}${caixa(`${MESES[+fim.slice(5) - 1]} por ${nd.toLowerCase()}`, roscaBi(s, ms.length - 1, d, fim))}</div>
      ${caixa('O que explica a variação', impactoBi(v, d, nd, fim, base, temBase, atual), sel('biBase', [['ant', 'Contra o mês anterior'], ['ano', 'Contra o mesmo mês do ano passado']], E.biBase, 'Comparar com') + (temBase && (v.a || v.b) ? bt('planilha', 'var', ic('FileSpreadsheet', 17) + 'Excel', 'cpg-claro') : ''))}
      ${caixa(`${nd} × mês`, matrizBi(mz, d, nd), bt('planilha', 'matriz', ic('FileSpreadsheet', 17) + 'Excel', 'cpg-claro'))}
      ${caixa('Em quais dias o dinheiro entrou', calorBi(ms))}`;
  }
  // colunas por mês, empilhadas pela dimensão; tocar num mês leva a variação e a composição para ele
  function evolucaoBi(mz, s) {
    if (!mz.total) return vazio('Nenhum recebimento nesses meses.');
    const topoV = passo(Math.max(...mz.tot)) * 4, atual = HOJE.slice(0, 7), n = mz.ms.length;
    return `<div class="cpg-chave cr-chave-s">${s.map(g => `<span style="--c:${g.cor}">${esc(g.nome)}</span>`).join('')}</div><div class="cpg-colrola"><div class="cpg-cols cr-cols cr-evol">${[0, 1, 2, 3, 4].map(i => `<u style="bottom:${i * 25}%"><span class="val-monetario">${eixo(topoV * i / 4)}</span></u>`).join('')}${mz.ms.map((m, i) => {
      const partes = s.map(g => [g, g.cel[i].valor]).filter(p => p[1] > 0), v = mz.tot[i];
      return bt('biMes', m, `<span class="cr-torre" style="height:${v / topoV * 100}%">${partes.map(([g, x]) => `<i style="flex:${x};background:${g.cor}"></i>`).join('')}</span><span class="cpg-eixox">${n > 6 ? MESES[+m.slice(5) - 1].slice(0, 3) : curto(m)}</span>${v ? `<span class="cpg-dica ${i < 2 ? 'ini' : i > n - 3 ? 'fim' : ''}"><b>${rotulo(m)}${m === atual ? ' (até hoje)' : ''} · ${din(v)}</b>${partes.map(([g, x]) => `${esc(g.nome)} · ${din(x)} (${pct(x, v)})`).join('<br>')}</span>` : ''}`,
        'cpg-col' + (m === E.mes ? ' on' : '') + (m === atual ? ' cr-parcial' : ''), `aria-label="${rotulo(m)}: ${reais(v)}" aria-pressed="${m === E.mes}"`);
    }).join('')}</div></div><p class="cpg-nota">Toque em um mês para ver a composição, a variação e os dias dele.${mz.ms.includes(atual) ? ' O mês atual vai até hoje.' : ''}</p>`;
  }
  function roscaBi(s, i, d, m) {
    const gs = s.map(g => ({ nome: g.nome, cor: g.cor, v: g.cel[i].valor, l: g.cel[i].l })).filter(g => g.v > 0), total = soma(gs, g => g.v);
    if (!total) return vazio('Nenhum recebimento neste mês.');
    if (!d.ordem) gs.sort((a, b) => (a.cor === OUTROS) - (b.cor === OUTROS) || b.v - a.v);
    let ini = 0; const arcos = gs.map(g => { const p = g.v / total * 100, a = `<circle cx="60" cy="60" r="50" fill="none" stroke="${g.cor}" stroke-width="17" pathLength="100" stroke-dasharray="${Math.max(.05, p - (gs.length > 1 ? .7 : 0))} 100" stroke-dashoffset="${-ini}"/>`; ini += p; return a; }).join('');
    return `<div class="cpg-rosca"><div class="cpg-anel"><svg viewBox="0 0 120 120" aria-hidden="true"><g transform="rotate(-90 60 60)">${arcos}</g></svg><div><small>Recebido</small><b>${din(total)}</b></div></div><div class="cpg-leg">${gs.map(g =>
      abre(`${g.nome} em ${rotulo(m).toLowerCase()}`, g.l, `<i style="background:${g.cor}"></i><span>${esc(g.nome)}<small>${din(g.v)} · ${qt(g.l.length, 'recebimento', 'recebimentos')}</small></span><b>${pct(g.v, total)}</b>`, 'cpg-leg-l')).join('')}</div></div>`;
  }
  // de onde veio a diferença entre os dois meses, grupo a grupo
  function impactoBi(v, d, nd, fim, base, temBase, atual) {
    if (!temBase) return vazio(E.biBase === 'ano' ? `O IXC só tem recebimentos desde ${br(inicio())}: ainda não há o mesmo mês do ano passado.` : 'Ainda não há o mês anterior para comparar.');
    if (!v.a && !v.b) return vazio('Nenhum recebimento nos dois meses.');
    const nA = curto(fim), nB = curto(base), max = Math.max(1, ...v.l.map(x => Math.abs(x.d))), sobe = v.l.filter(x => x.d > 0), cai = v.l.filter(x => x.d < 0), mais = sobe[0] && sobe.reduce((a, x) => (x.d > a.d ? x : a)), menos = cai[0] && cai.reduce((a, x) => (x.d < a.d ? x : a));
    const lim = 12, vis = v.l.slice(0, lim), fora = v.l.slice(lim), linha = (x, cor) => `<tr><td class="c-nome"><span class="cr-cab"><i style="background:${cor}"></i>${esc(x.nome)}</span><small class="cr-so-cel">${nB} ${reais(x.b)} · ${nA} ${reais(x.a)}</small></td><td class="n c-b">${abre(`${x.nome} em ${rotulo(base).toLowerCase()}`, x.lb, din(x.b), x.lb.length ? 'cpg-elo' : '')}</td><td class="n c-a">${abre(`${x.nome} em ${rotulo(fim).toLowerCase()}`, x.la, din(x.a), x.la.length ? 'cpg-elo' : '')}</td>
      <td class="c-imp"><span class="cr-imp" aria-hidden="true"><i class="${x.d < 0 ? 'cr-neg' : 'cr-pos'}" style="width:${(Math.abs(x.d) * 50 / max).toFixed(1)}%"></i></span></td><td class="n c-d"><span class="cr-dif ${x.d > 0 ? 'cr-sobe' : x.d < 0 ? 'cr-cai' : ''}">${x.d > 0 ? '+' : x.d < 0 ? '−' : ''}${reais(Math.abs(x.d))}</span></td><td class="n c-var">${x.b ? (x.d >= 0 ? '+' : '−') + pc(Math.abs(x.d / x.b), 1) : x.a ? 'Novo' : '—'}</td></tr>`;
    const resto = fora.length ? { nome: `${d.resto || 'Outros'} (${fora.length})`, a: soma(fora, x => x.a), b: soma(fora, x => x.b), la: fora.flatMap(x => x.la), lb: fora.flatMap(x => x.lb) } : null; if (resto) resto.d = resto.a - resto.b;
    const txt = `${atual ? 'Até hoje entraram' : 'Entraram'} <b>${reais(Math.abs(v.d))} ${v.d >= 0 ? 'a mais' : 'a menos'}</b> que em ${E.biBase === 'ano' ? rotulo(base).toLowerCase() : nomeMes(base)}${atual ? ' nos mesmos dias' : ''}${v.b ? ` (${v.d >= 0 ? '+' : '−'}${pc(Math.abs(v.d / v.b), 1)})` : ''}.`
      + (mais ? ` A maior alta veio de <b>${esc(mais.nome)}</b> (+${reais(mais.d)})` : '') + (menos ? `${mais ? '; a maior queda, de' : ' A maior queda veio de'} <b>${esc(menos.nome)}</b> (−${reais(-menos.d)})` : '') + (mais || menos ? '.' : '')
      + (v.nb ? ` Foram ${qt(v.na, 'recebimento', 'recebimentos')} (${v.na === v.nb ? 'o mesmo número' : `${Math.abs(v.na - v.nb)} ${v.na > v.nb ? 'a mais' : 'a menos'}`}), com valor médio de ${reais(v.ma)} (antes, ${reais(v.mb)}).` : '');
    return `<p class="cr-imp-t">${txt.replace(/R\$ /g, 'R$\u00a0')}</p><div class="cpg-rola"><table class="cpg-tab cr-var"><thead><tr><th>${nd}</th><th class="n c-b">${nB}</th><th class="n c-a">${nA}</th><th class="c-imp">Impacto</th><th class="n c-d">Diferença</th><th class="n c-var">Variação</th></tr></thead><tbody>${vis.map(x => linha(x, corDe(d, x.nome))).join('')}${resto ? linha(resto, OUTROS) : ''}</tbody>
      <tfoot><tr><td class="c-nome">Total<small class="cr-so-cel">${nB} ${reais(v.b)} · ${nA} ${reais(v.a)}</small></td><td class="n c-b">${din(v.b)}</td><td class="n c-a">${din(v.a)}</td><td class="c-imp"></td><td class="n c-d">${v.d >= 0 ? '+' : '−'}${reais(Math.abs(v.d))}</td><td class="n c-var">${v.b ? (v.d >= 0 ? '+' : '−') + pc(Math.abs(v.d / v.b), 1) : '—'}</td></tr></tfoot></table></div>
      <p class="cpg-nota">Impacto: quanto cada grupo puxou para cima ou para baixo. ${atual ? `Os dois meses contados do dia 1 ao dia ${+HOJE.slice(8)}.` : 'Meses inteiros.'}</p>`;
  }
  // a tabela inteira: cada grupo em cada mês, com o tom pelo tamanho (o número continua escrito)
  function matrizBi(mz, d, nd) {
    if (!mz.total) return vazio('Nenhum recebimento nesses meses.');
    const gs = d.ordem ? [...mz.grupos].sort((a, b) => d.ordem(a.nome) - d.ordem(b.nome)) : mz.grupos, max = Math.max(1, ...gs.flatMap(g => g.cel.map(c => c.valor))), atual = HOJE.slice(0, 7);
    const vis = gs.slice(0, 40);
    return `<div class="cpg-rola cr-mz-rola"><table class="cpg-tab cr-mz"><thead><tr><th>${nd}</th><th class="n">Total</th><th class="n">Parte</th>${mz.ms.map(m => `<th class="n${m === E.mes ? ' cr-on' : ''}">${curto(m)}${m === atual ? '*' : ''}</th>`).join('')}</tr></thead><tbody>${vis.map(g => `<tr><td><span class="cr-cab"><i style="background:${corDe(d, g.nome)}"></i>${esc(g.nome)}</span></td><td class="n c-tot"><b>${din(g.total)}</b></td><td class="n c-parte">${pct(g.total, mz.total)}</td>${g.cel.map((c, i) => `<td class="n">${c.valor ? abre(`${g.nome} em ${rotulo(mz.ms[i]).toLowerCase()}`, c.l, reais(c.valor).replace('R$ ', ''), 'cr-mz-v', `style="--p:${(5 + 45 * c.valor / max).toFixed(1)}%"`) : '<span class="cr-zero">—</span>'}</td>`).join('')}</tr>`).join('')}</tbody>
      <tfoot><tr><td>Total</td><td class="n c-tot">${din(mz.total)}</td><td class="n c-parte">100%</td>${mz.tot.map(v => `<td class="n">${reais(v).replace('R$ ', '')}</td>`).join('')}</tr></tfoot></table></div>
      <p class="cpg-nota">Valores em reais. Toque em um valor para ver os recebimentos.${gs.length > 40 ? ` Aparecem os 40 maiores de ${gs.length}; a planilha traz todos.` : ''}${mz.ms.includes(atual) ? ' * O mês atual vai até hoje.' : ''}</p>`;
  }
  // os dias de cada mês, com o tom pelo lugar de cada dia entre os dias com entrada
  function calorBi(ms) {
    const cl = C.calor(recBi(), ms, HOJE); if (!cl.dias) return vazio('Nenhum recebimento nesses meses.');
    let maiorDia = ''; for (const x of cl.l) for (const c of x.dias) if (c && c.valor === cl.maior && !maiorDia) maiorDia = c.dia;
    const ds = Array.from({ length: 31 }, (_, i) => i + 1);
    return `<div class="cpg-rola"><div class="cr-calor"><b></b>${ds.map(i => `<small>${i}</small>`).join('')}<small class="cr-calor-t">Total</small>${cl.l.map(x => `<b>${curto(x.mes)}</b>${x.dias.map((c, i) => (!c ? '<i class="cr-q-"></i>' : !c.valor ? `<i class="cr-q0" title="${br(c.dia)}: nenhum recebimento"></i>`
      : abre(`Recebido em ${br(c.dia)}`, c.l, '', 'cr-q' + c.tom, `title="${br(c.dia)} (${diaSem(c.dia)}): ${reais(c.valor)}" aria-label="${br(c.dia)}: ${reais(c.valor)}"`))).join('')}<span class="cr-calor-t val-monetario">${eixo(x.total)}</span>`).join('')}</div></div>
      <div class="cr-cal-leg cr-calor-leg"><span class="cr-cal-tom"><i class="cr-q0"></i>Sem entrada</span><span class="cr-cal-tom">Menos ${[1, 2, 3, 4, 5].map(k => `<i class="cr-q${k}"></i>`).join('')} Mais</span><span>Maior dia: ${din(cl.maior)} em ${br(maiorDia)}</span></div>
      <p class="cpg-nota cr-cal-n">Cada tom junta 20% dos dias com entrada nesses meses: o mais escuro são os dias que mais receberam. Toque em um dia para ver os recebimentos.</p>`;
  }

  // ---------- safra dos vencimentos ----------
  const ETAPA = [['antes', 'Antes do vencimento', 'var(--cr-f1)'], ['noDia', 'No dia do vencimento', 'var(--cr-f2)'], ['depois', 'Depois do vencimento', 'var(--cr-f3)'], ['atraso', 'Em atraso', 'var(--cr-f4)'], ['aVencer', 'Ainda vai vencer', 'var(--cr-f5)']];
  const mesesSafra = n => mesesBi(n);
  function safras() {
    const ms = mesesSafra(+E.biMeses), chave = ['s', F.versao, HOJE, ms.join()].join('|');
    if (!memo.has(chave)) memo.set(chave, ms.map(m => C.safra(F.titulos, m, HOJE)));
    return memo.get(chave);
  }
  function biSafra() {
    const sf = safras(); if (!sf.length) return `<article class="cpg-cx">${vazio(`O IXC só tem títulos inteiros desde ${br(inicio())}.`)}</article>`;
    const x = sf.find(s => s.mes === fimBi()) || sf[sf.length - 1], atual = x.mes === HOJE.slice(0, 7), nm = nomeMes(x.mes);
    const prazo = x.prazo == null ? '' : Math.abs(x.prazo) < .05 ? 'Pago, em média, no dia do vencimento' : `Pago, em média, ${dd(Math.abs(x.prazo))} ${Math.abs(x.prazo) < 1.05 ? 'dia' : 'dias'} ${x.prazo > 0 ? 'depois' : 'antes'} do vencimento`;
    return `<div class="cpg-cond"><span>${ic('CalendarDays', 16)}Títulos pelo mês em que vencem · valor do título, sem juros e multa · cancelados ficam de fora</span></div>
      <div class="cpg-g4">${medida('CalendarClock', 'roxo', `${atual ? 'Vencem' : 'Venceram'} em ${nm}`, din(x.valor), `${qt(x.n, 'título', 'títulos')} · ${qt(x.quitados, 'quitado', 'quitados')}`, 'biVence', x.mes)}
        ${medida('CircleCheck', 'verde', 'Pago até o vencimento', x.valor ? pc(x.emDia / x.valor) : '—', `${reais(x.emDia)}, dos quais ${reais(x.antes)} antes do dia`)}
        ${medida('Clock3', 'azul', 'Pago depois', x.valor ? pc(x.depois / x.valor) : '—', prazo || reais(x.depois))}
        ${medida('CircleAlert', 'verm', 'Falta receber', din(x.aberto), x.aberto ? `${reais(x.atraso)} em atraso${x.aVencer ? ` · ${reais(x.aVencer)} ainda vai vencer` : ''}` : 'Nada em aberto')}</div>
      <div class="cpg-g2 cpg-gproj">${caixa('Como cada mês foi pago', pilhasSafra(sf))}${caixa(`${MESES[+x.mes.slice(5) - 1]}: do vencimento ao pagamento`, ponte(x))}</div>
      ${caixa('Mês a mês', tabelaSafra(sf), bt('planilha', 'safra', ic('FileSpreadsheet', 17) + 'Excel', 'cpg-claro'))}`;
  }
  const partes = s => ETAPA.map(([k, n, cor]) => [k, n, cor, k === 'depois' ? s.depois : s[k]]);
  function pilhasSafra(sf) {
    const usa = ETAPA.filter(([k]) => sf.some(s => (k === 'depois' ? s.depois : s[k]) > 0));
    return `<div class="cpg-chave cr-chave-s">${usa.map(([, n, cor]) => `<span style="--c:${cor}">${n}</span>`).join('')}</div><div class="cpg-pilhas cr-pilhas">${sf.map(s => {
      const p = partes(s).filter(z => z[3] > 0), dica = p.map(([, n, , v]) => `${n}: ${reais(v)} (${pct(v, s.valor)})`).join('; ');
      return bt('biMes', s.mes, `<span>${rotulo(s.mes)}<small>${reais(s.valor)} · ${qt(s.n, 'título', 'títulos')}</small></span><b>${s.valor ? pc(s.emDia / s.valor) : '—'}<small>até o venc.</small></b><em>${p.map(([, , cor, v]) => `<i style="width:${(100 * v / s.valor).toFixed(2)}%;background:${cor}"></i>`).join('')}</em>`,
        'cpg-pilha cr-pilha' + (s.mes === E.mes ? ' on' : ''), `aria-pressed="${s.mes === E.mes}" aria-label="${esc(rotulo(s.mes) + ': ' + (dica || 'sem títulos'))}" title="${esc(dica)}"`);
    }).join('')}</div><p class="cpg-nota">Cada barra é o valor dos títulos que vencem no mês. Toque em um mês para ver o detalhe.</p>`;
  }
  // a ponte do mês: do valor dos títulos ao que falta, cada parte com a lista atrás
  function ponte(s) {
    if (!s.n) return vazio('Nenhum título vence neste mês.');
    const recs = k => s.l[k].map(z => ({ ...z.b, valor: z.parte, t: z.t })), tits = k => s.l[k].map(z => z.t), NOTA = 'O valor é a parte do título paga em cada recebimento, sem juros e multa.';
    const linhas = [['antes', 'Pago antes do vencimento', 'var(--cr-f1)', recs('antes')], ['noDia', 'Pago no dia do vencimento', 'var(--cr-f2)', recs('noDia')], ['ate5', 'Pago de 1 a 5 dias depois', 'var(--cr-f3)', recs('ate5')], ['ate30', 'Pago de 6 a 30 dias depois', 'var(--cr-f3)', recs('ate30')],
      ['mais30', 'Pago mais de 30 dias depois', 'var(--cr-f3)', recs('mais30')], ['atraso', 'Em atraso', 'var(--cr-f4)', tits('atraso')], ['aVencer', 'Ainda vai vencer', 'var(--cr-f5)', tits('aVencer')]].filter(([k]) => s[k] > 0);
    return `<div class="cr-ponte"><div class="cr-ponte-t"><span>Valor dos títulos<small>${qt(s.n, 'título', 'títulos')} que ${s.mes === HOJE.slice(0, 7) ? 'vencem' : 'venceram'} em ${nomeMes(s.mes)}</small></span><b>${din(s.valor)}</b></div>
      ${linhas.map(([k, n, cor, l]) => abre(`${n} · ${rotulo(s.mes).toLowerCase()}`, l, `<i style="background:${cor}"></i><span>${n}<small>${qt(l.length, k === 'atraso' || k === 'aVencer' ? 'título' : 'recebimento', k === 'atraso' || k === 'aVencer' ? 'títulos' : 'recebimentos')}</small></span><b>${din(s[k])}</b><small class="cr-ponte-p">${pct(s[k], s.valor)}</small>`, 'cr-ponte-l', '', k === 'atraso' || k === 'aVencer' ? '' : NOTA)).join('')}
      ${s.resto >= 100 ? `<p class="cpg-nota">${din(s.resto)} foram dados como recebidos no IXC sem o valor da baixa.</p>` : ''}</div>`;
  }
  function tabelaSafra(sf) {
    const cel = v => (v ? din(v) : cinzaSe(0));
    return `<div class="cpg-rola"><table class="cpg-tab cpg-rel cr-safra"><thead><tr><th>Vencimento</th><th class="n c-qt">Títulos</th><th class="n c-val">Valor</th><th class="n c-x">Antes</th><th class="n c-x">No dia</th><th class="n c-x">1 a 5 dias</th><th class="n c-x">6 a 30 dias</th><th class="n c-x">Mais de 30</th><th class="n">Em aberto</th><th class="n">Até o venc.</th></tr></thead><tbody>${sf.map(s => `<tr class="${s.mes === E.mes ? 'cr-on' : ''}"><td>${bt('biMes', s.mes, `<b>${rotulo(s.mes)}</b>`, 'cpg-elo')}</td><td class="n c-qt">${s.n}</td><td class="n c-val">${din(s.valor)}</td><td class="n c-x">${cel(s.antes)}</td><td class="n c-x">${cel(s.noDia)}</td><td class="n c-x">${cel(s.ate5)}</td><td class="n c-x">${cel(s.ate30)}</td><td class="n c-x">${cel(s.mais30)}</td><td class="n">${cel(s.aberto)}${s.aVencer ? `<small>${reais(s.aVencer)} a vencer</small>` : ''}</td><td class="n"><b>${s.valor ? pc(s.emDia / s.valor) : '—'}</b></td></tr>`).join('')}</tbody></table></div>
      <p class="cpg-nota">Até o venc.: parte do valor paga antes do vencimento ou no dia. Os dias contam do vencimento até o pagamento.</p>`;
  }
  // as planilhas do BI
  function planilhaBi(v) {
    if (E.biLente === 'safra' || v === 'safra') {
      const sf = safras(); return { titulo: 'Safra dos vencimentos', descricao: 'Títulos pelo mês de vencimento · valor do título, sem juros e multa', arquivo: 'safra', cab: ['Mês de vencimento', 'Títulos', 'Valor', 'Antes do vencimento', 'No dia do vencimento', '1 a 5 dias depois', '6 a 30 dias depois', 'Mais de 30 dias depois', 'Em atraso', 'Ainda vai vencer', 'Pago até o vencimento (%)'], tipos: ['s', 'n', 'm', 'm', 'm', 'm', 'm', 'm', 'm', 'm', 'n'],
        linhas: sf.map(s => [rotulo(s.mes), s.n, s.valor, s.antes, s.noDia, s.ate5, s.ate30, s.mais30, s.atraso, s.aVencer, s.valor ? Math.round(1000 * s.emDia / s.valor) / 10 : '']), rodape: ['Total', soma(sf, s => s.n), soma(sf, s => s.valor), ...['antes', 'noDia', 'ate5', 'ate30', 'mais30', 'atraso', 'aVencer'].map(k => soma(sf, s => s[k])), ''] };
    }
    const ms = mesesBi(+E.biMeses), dk = dimAtual(), d = dimDe(dk), nd = nomeDim(dk), rec = recBi(), fim = ms[ms.length - 1];
    if (v === 'var') {
      const atual = fim === HOJE.slice(0, 7), base = E.biBase === 'ano' ? mesMais(fim, -12) : mesMais(fim, -1), lim = atual ? HOJE.slice(8) : '31', x = C.variacao(rec.filter(b => b.dia.startsWith(fim)), rec.filter(b => b.dia.startsWith(base) && b.dia.slice(8) <= lim), d.chave);
      return { titulo: 'O que explica a variação · ' + nd, descricao: `${rotulo(fim)} contra ${rotulo(base).toLowerCase()}${atual ? `, do dia 1 ao dia ${+HOJE.slice(8)}` : ''}`, arquivo: 'variacao-' + dk, cab: [nd, rotulo(base), rotulo(fim), 'Diferença', 'Variação (%)'], tipos: ['s', 'm', 'm', 'm', 'n'],
        linhas: x.l.map(g => [g.nome, g.b, g.a, g.d, g.b ? Math.round(1000 * g.d / g.b) / 10 : '']), rodape: ['Total', x.b, x.a, x.d, x.b ? Math.round(1000 * x.d / x.b) / 10 : ''] };
    }
    const mz = C.matriz(rec, d.chave, ms), gs = d.ordem ? [...mz.grupos].sort((a, b) => d.ordem(a.nome) - d.ordem(b.nome)) : mz.grupos;
    return { titulo: `Recebido por ${nd.toLowerCase()} e mês`, descricao: `${rotulo(ms[0])} a ${rotulo(fim).toLowerCase()} · pelo dia do recebimento${ms.includes(HOJE.slice(0, 7)) ? ' · o mês atual vai até ' + br(HOJE) : ''}`, arquivo: 'bi-' + dk, cab: [nd, ...ms.map(rotulo), 'Total', 'Parte (%)'], tipos: ['s', ...ms.map(() => 'm'), 'm', 'n'],
      linhas: gs.map(g => [g.nome, ...g.cel.map(c => c.valor), g.total, mz.total ? Math.round(1000 * g.total / mz.total) / 10 : '']), rodape: ['Total', ...mz.tot, mz.total, 100] };
  }

  // ---------- relatórios: os modelos de contas-receber-calculos.js, com a saída do Contas a Pagar (colunas, ordem, Excel, CSV e PDF) ----------
  const GRUPOS_REL = [['Títulos', 'roxo'], ['Recebimentos', 'verde'], ['Análises', 'azul']];
  const VER_REC = [['banco', 'Banco'], ['forma', 'Forma de pagamento'], ['plano', 'Plano de contas'], ['bairro', 'Bairro']], VER_TIT = [['situacao', 'Situação'], ['tipo', 'Tipo de cobrança'], ['bairro', 'Bairro'], ['internet', 'Internet']];
  let rel = null, regsMemo = { v: null };
  // as linhas de títulos e de recebimentos, uma vez por leitura do IXC
  function regs() {
    if (regsMemo.v !== F.versao) {
      const nomes = { banco: id => banco(id).nome, forma: b => (F.temForma ? formaDe(b)[0] : ''), plano: c => (c ? nomePlano(c) : ''), baixa: t => BAIXA[t.forma] || '' };
      regsMemo = { v: F.versao, venc: C.registros(F.titulos, 'venc', HOJE, nomes), baixa: C.registros(F.titulos, 'baixa', HOJE, nomes) };
    }
    return regsMemo;
  }
  const faixaRel = () => D.intervalo(E.mes, E.relModo, E.relDatas), faixaAntesRel = () => D.anterior(faixaRel(), E.relModo, E.relAnoAntes), textoFaixa = f => br(f[0]) + ' a ' + br(f[1]);
  const verPor = r => (r.cx ? VER_REC.filter(([k]) => k !== 'forma' || F.temForma) : VER_TIT);
  const SEM_FORMA = ['Forma', 'Baixa'];
  function montaRel() {
    rel = C.relatorio(E.rel, { regs: regs(), faixa: faixaRel(), faixaAntes: faixaAntesRel(), cortes: E.relCortes, busca: E.relBusca, hoje: HOJE, temForma: F.temForma });
    if (E.relCol >= 0 && E.relCol < rel.cab.length) rel.linhas = D.ordenar(rel.linhas, E.relCol, E.relDesce, rel.cab[E.relCol]);
    const fora = E.relFora[E.rel] || [];
    rel.cols = rel.cab.map((_, i) => i).filter(i => !i || (!fora.includes(i) && (F.temForma || !SEM_FORMA.includes(rel.cab[i]))));
    return rel;
  }
  const mostra = (v, t) => (v === '' || v == null ? '—' : t === 'm' ? din(v) : t === 'd' ? br(v) : esc(v));
  const clRel = i => ('mn'.includes(rel.tipos[i]) || rel.cab[i] === 'Variação' || rel.cab[i] === 'Parte do total' ? 'n' : '');
  function relTabela() {
    const { cab, tipos, linhas, cols, rodape, grupo, saldo, cx } = rel, n = linhas.length;
    if (!n) return vazio('Nada neste período. Mude as datas, a busca ou os filtros.');
    E.relPag = Math.max(0, Math.min(E.relPag, Math.floor((n - 1) / E.relTam))); const i0 = E.relPag * E.relTam, i1 = Math.min(n, i0 + E.relTam), inteiro = !cx && !saldo;
    // a primeira coluna abre o título, o recebimento (o título dele) ou a lista do grupo
    const primeira = l => { const t = mostra(l.v[0], tipos[0]); if (!l.itens.length) return t; if (!grupo) return bt('titulo', (l.itens[0].t || l.itens[0]).n, t, 'cpg-elo');
      return abre(grupo === 'devedor' ? l.v[0] : `${tipos[0] === 'd' ? br(l.v[0]) : l.v[0]} · ${rel.nome}`, l.itens, t, 'cpg-elo', '', '', inteiro); };
    const cel = (l, i) => (i === 0 ? primeira(l) : cab[i] === 'Situação' && l.v[i] ? selo(l.v[i], TOM[l.v[i]]) : cab[i] === 'Internet' && l.v[i] ? selo(l.v[i], TOM_NET[l.v[i]]) : mostra(l.v[i], tipos[i]));
    return `<div class="cpg-rola cpg-alto"><table class="cpg-tab cpg-rel cr-rel"><thead><tr>${cols.map(i => `<th class="${clRel(i)}" aria-sort="${i === E.relCol ? (E.relDesce ? 'descending' : 'ascending') : 'none'}">${bt('relOrdena', i, esc(cab[i]) + (i === E.relCol ? (E.relDesce ? ' ↓' : ' ↑') : ''), 'cpg-ord')}</th>`).join('')}</tr></thead>
      <tbody>${linhas.slice(i0, i1).map(l => `<tr>${cols.map(i => `<td class="${clRel(i)}">${cel(l, i)}</td>`).join('')}</tr>`).join('')}</tbody>
      <tfoot><tr>${cols.map(i => `<td class="${clRel(i)}">${rodape[i] === '' || rodape[i] == null ? '' : i ? mostra(rodape[i], tipos[i]) : esc(rodape[i])}</td>`).join('')}</tr></tfoot></table></div>
      <div class="cpg-pag"><span>${i0 + 1} a ${i1} de ${n.toLocaleString('pt-BR')} · O total soma todas as páginas</span><div class="cpg-lado">${sel('relTam', [10, 15, 30, 50], E.relTam, 'Linhas por página')}${bt('relPag', -1, ic('ChevronLeft'), 'cpg-bi', `aria-label="Página anterior" ${E.relPag ? '' : 'disabled'}`)}${bt('relPag', 1, ic('ChevronRight'), 'cpg-bi', `aria-label="Próxima página" ${i1 < n ? '' : 'disabled'}`)}</div></div>`;
  }
  // barras de um "ver por": cada grupo abre a lista dele
  function barrasRel(gs, nome, inteiro) {
    gs = gs.filter(g => g.valor > 0).sort((a, b) => b.valor - a.valor); const total = soma(gs, g => g.valor); if (!total) return vazio('Sem valores neste período.');
    return `<div class="cpg-barras">${gs.slice(0, 6).map(g => abre(`${g.nome} · ${nome}`, g.l.map(x => x.item), `<span>${esc(g.nome)}</span><b>${din(g.valor)}</b><small>${C.pctTxt(g.valor, total)}</small><em><i style="width:${100 * g.valor / gs[0].valor}%;background:var(--cpg-p)"></i></em>`, 'cpg-barra', '', '', inteiro)).join('')}</div>${gs.length > 6 ? `<p class="cpg-nota cr-rel-n">E mais ${gs.length - 6}. A tabela traz todos.</p>` : ''}`;
  }
  const gruposDe = (l, chave, f) => { const m = new Map(); for (const x of l) { const k = chave(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return [...m].map(([nome, g]) => ({ nome, l: g, valor: soma(g, f) })); };
  function relCorpo() {
    const r = montaRel(), comp = r.grupo === 'comparar', n = x => x.toLocaleString('pt-BR');
    const q = comp ? [['Agora', din(r.total)], ['Antes', din(r.totalAntes)], ['Diferença', din(r.total - r.totalAntes)], ['Variação', esc(C.variacaoTxt(r.total, r.totalAntes))]]
      : r.cx ? [['Recebido', din(r.total)], ['Recebimentos', n(r.itens.length)], ['Clientes', n(r.clientes)], ['Depois do vencimento', din(r.depois)]]
        : r.saldo ? [['Títulos', n(r.itens.length)], ['Clientes', n(r.clientes)], ['Em aberto', din(r.aberto)], ['Em atraso', din(r.atraso)]]
          : [['Títulos', n(r.itens.length)], ['Valor', din(r.total)], ['Recebido', din(r.recebido)], ['Em aberto', din(r.aberto)]];
    let graf = '';
    if (r.itens.length) {
      const opc = verPor(r), k = opc.some(o => o[0] === E.relGraf) ? E.relGraf : opc[0][0], f = r.saldo ? x => x.aberto : x => x.valor, inteiro = !r.cx && !r.saldo, nomeK = opc.find(o => o[0] === k)[1];
      const ch = x => String(x[k] || (k === 'bairro' ? 'Sem bairro' : 'Não informado'));
      const partes = r.cx ? [{ nome: 'Até o vencimento', l: r.itens.filter(x => x.data <= x.venc) }, { nome: 'Depois do vencimento', l: r.itens.filter(x => x.data > x.venc) }].map(g => ({ ...g, valor: soma(g.l, x => x.valor) }))
        : r.saldo ? [{ nome: 'Em atraso', l: r.itens.filter(x => x.venc < HOJE) }, { nome: 'A vencer', l: r.itens.filter(x => x.venc >= HOJE) }].map(g => ({ ...g, valor: soma(g.l, x => x.aberto) }))
          : [{ nome: 'Recebido', l: r.itens.filter(x => x.recebido > 0), valor: r.recebido }, { nome: 'Em aberto', l: r.itens.filter(x => x.aberto > 0), valor: r.aberto }];
      graf = `<div class="cpg-g2">${caixa((r.saldo ? 'Em aberto' : r.cx ? 'Recebido' : 'Títulos') + ' por ' + nomeK.toLowerCase(), barrasRel(gruposDe(r.itens, ch, f), r.nome, inteiro), sel('relGraf', opc, k, 'Ver por'))}${caixa(r.cx ? 'Prazo dos recebimentos' : r.saldo ? 'Atraso' : 'Recebido e em aberto', barrasRel(partes, r.nome, inteiro))}</div>`;
    }
    return `<article class="cpg-cx cpg-numeros">${q.map(([t, v]) => `<div><small>${t}</small><b>${v}</b></div>`).join('')}</article>${graf}${caixa('Detalhes', relTabela(), bt('relColunas', '', ic('Settings2', 16) + 'Colunas', 'cpg-claro') + bt('relCsv', '', ic('Download', 16) + 'CSV', 'cpg-claro') + bt('relXls', '', ic('FileSpreadsheet', 16) + 'Excel', 'cpg-claro') + bt('relPdf', '', ic('Printer', 16) + 'PDF', 'cpg-claro'))}`;
  }
  function relatorios() {
    const r = C.CATALOGO[E.rel], f = faixaRel(), base = r.base === 'baixa' ? 'Pelo dia do recebimento' : 'Pelo vencimento', nc = Object.keys(E.relCortes).length, comp = r.grupo === 'comparar';
    // a tela guarda 12 meses (e tudo o que está em aberto); o IXC tem recebimentos desde o primeiro mês do espelho
    const antes = r.base === 'baixa' ? (f[0] < inicio() ? `O IXC só tem recebimentos desde ${br(inicio())}.` : '') : f[0] < F.desde ? `Antes de ${br(F.desde)}, só os títulos ainda em aberto.` : '';
    return `<div class="cpg-tit cr-rel-topo"><div class="cpg-lado">${bt('catalogo', '', ic('FolderOpen', 17) + `Todos os ${C.CATALOGO.length}`, 'cpg-forte')}${sel('rel', C.CATALOGO.map((c, i) => [i, c.nome]), E.rel, 'Relatório')}${bt('meus', '', ic('ListChecks', 17) + 'Meus relatórios', 'cpg-claro')}</div>
      <div class="cpg-lado">${sel('relModo', D.PERIODOS.map((p, i) => [i, p]), E.relModo, 'Período')}${E.relModo === 5 ? bi('relDatasVer', '', 'CalendarRange', 'Mudar as datas', 'cpg-claro') : ''}${bt('relFiltros', '', ic('SlidersHorizontal', 16) + 'Filtros' + (nc ? ` (${nc})` : ''), 'cpg-claro')}</div></div>
      <div class="cpg-cond"><span>${ic('CalendarDays', 16)}${base} · ${textoFaixa(f)}</span>${Object.entries(E.relCortes).map(([k, v]) => bt('relTiraCorte', k, esc(v) + ic('X', 13), 'cpg-corte', `aria-label="Tirar o filtro ${esc(C.CAMPOS[k] || k)}: ${esc(v)}"`)).join('')}${nc || E.relModo ? elo('relLimpa', '', 'Limpar') : ''}${comp ? `<span class="cpg-compara">Comparar com ${sel('relAnoAntes', [['', 'Período anterior'], ['1', 'Mesmo período do ano passado']], E.relAnoAntes ? '1' : '', 'Comparar com')}<small>${textoFaixa(faixaAntesRel())}</small></span>` : ''}${antes ? `<span class="cr-cond-n">${antes}</span>` : ''}</div>
      <div class="cpg-tit"><div><h2>${esc(r.nome)}</h2><small>${esc(r.texto)}</small></div>${procura('relBusca', E.relBusca, 'Cliente, bairro, nº ou contrato')}</div><div id="cr-rel" class="cpg-corpo">${relCorpo()}</div>`;
  }
  const relDados = () => ({ cab: rel.cols.map(i => rel.cab[i]), tipos: rel.cols.map(i => rel.tipos[i]), linhas: rel.linhas.map(l => rel.cols.map(i => l.v[i])), rodape: rel.cols.map(i => rel.rodape[i] ?? '') });
  const relTexto = () => [textoFaixa(faixaRel()), rel.grupo === 'comparar' ? 'contra ' + textoFaixa(faixaAntesRel()) : '', ...Object.entries(E.relCortes).map(([k, v]) => (C.CAMPOS[k] || k) + ': ' + v), E.relBusca ? 'Busca: ' + E.relBusca : '', 'Tirado em ' + br(HOJE)].filter(Boolean).join(' · ');
  const nomeRel = () => 'MoviOne-receber-' + D.norm(rel.nome).replace(/[^a-z0-9]+/g, '-') + '-' + (E.relModo ? faixaRel().join('-a-') : E.mes);
  // PDF: a impressão do navegador, numa folha só com o relatório (o mesmo papel do Contas a Pagar)
  function imprimir() {
    const { cab, tipos, linhas, rodape } = relDados(); if (!linhas.length) return avisa('Não há linhas para imprimir.', true);
    document.getElementById('cpg-papel')?.remove(); const p = document.createElement('div'); p.id = 'cpg-papel'; p.className = cab.length > 8 ? 'larga' : '';
    const cl = i => ('mn'.includes(tipos[i]) || cab[i] === 'Variação' || cab[i] === 'Parte do total' ? 'n' : tipos[i] === 'd' ? 'd' : ''), cel = (v, i) => esc(v === '' || v == null ? '' : tipos[i] === 'm' ? reais(v) : tipos[i] === 'd' ? br(v) : v);
    p.innerHTML = `<h1>${esc(rel.nome)}</h1><p>Contas a receber · ${esc(relTexto())}</p><table><thead><tr>${cab.map((c, i) => `<th class="${cl(i)}">${esc(c)}</th>`).join('')}</tr></thead><tbody>${linhas.map(l => `<tr>${l.map((v, i) => `<td class="${cl(i)}">${cel(v, i)}</td>`).join('')}</tr>`).join('')}</tbody><tfoot><tr>${cab.map((_, i) => `<td class="${cl(i)}">${i ? cel(rodape[i], i) : 'Total'}</td>`).join('')}</tr></tfoot></table>`;
    document.body.appendChild(p); document.body.classList.add('cpg-imprime');
    const fim = () => { document.body.classList.remove('cpg-imprime'); p.remove(); window.removeEventListener('afterprint', fim); }; window.addEventListener('afterprint', fim); window.print();
  }
  const catalogo = () => janela('Relatórios', GRUPOS_REL.map(([g, tom], k) => `<h3 class="cpg-sub">${g}</h3><div class="cpg-cat">${C.CATALOGO.map((r, i) => (r.lado === k ? bt('relatorio', i, `${bola(r.icone, tom)}<span>${esc(r.nome)}<small>${esc(r.texto)}</small></span>`, i === E.rel ? 'on' : '') : '')).join('')}</div>`).join(''), 'cpg-larga');
  const colunasRel = () => janela('Colunas do relatório', `<div class="cpg-cols2">${rel.cab.map((c, i) => (F.temForma || !SEM_FORMA.includes(c) ? `<label><input type="checkbox" name="c" value="${i}" ${rel.cols.includes(i) ? 'checked' : ''} ${i ? '' : 'disabled'}>${esc(c)}</label>` : '')).join('')}</div><p class="cpg-nota">Excel, CSV e PDF saem com as colunas marcadas e todas as linhas.</p><div class="cpg-botoes">${bt('fecha', '', 'Voltar', 'cpg-claro')}${bt('relColAplica', '', 'Aplicar', 'cpg-forte')}</div>`);
  function filtrosRel() {
    const r = C.CATALOGO[E.rel], l = regs()[r.base], campos = Object.entries(C.CAMPOS).filter(([k]) => k !== 'forma' || F.temForma);
    const valores = k => [...new Set(l.map(x => String(C.CHAVES[k](x, HOJE))))].sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }));
    janela('Filtros do relatório', `<div class="cpg-form">${campos.map(([k, n]) => `<label class="cpg-l"><span>${n}</span><select class="cpg-campo" name="${k}"><option value="">Todos</option>${valores(k).map(v => `<option value="${esc(v)}"${E.relCortes[k] === v ? ' selected' : ''}>${esc(v)}</option>`).join('')}</select></label>`).join('')}</div>
      <p class="cpg-nota">Valem em todos os relatórios. Nos de títulos, banco, forma e plano são os do último recebimento; nos de recebimento, os de cada um.</p><div class="cpg-botoes">${bt('fecha', '', 'Voltar', 'cpg-claro')}${bt('relFiltra', '', 'Aplicar', 'cpg-forte')}</div>`);
  }
  const datasRel = () => { const [a, b] = E.relDatas || faixaRel(), campo = (n, k, v) => `<label class="cpg-l"><span>${n}</span><input class="cpg-campo" type="date" name="${k}" value="${v}" required></label>`;
    janela('Escolher datas', `<div class="cpg-form">${campo('De', 'de', a)}${campo('Até', 'ate', b)}</div><p class="cpg-erro" role="alert"></p><div class="cpg-botoes">${bt('fecha', '', 'Voltar', 'cpg-claro')}${bt('relDatasOk', '', 'Aplicar', 'cpg-forte')}</div>`); };

  // "Meus relatórios": gravados no banco (receber_relatorios), cada pessoa vê só os seus, em qualquer computador
  let meus = null;                                                          // null: ainda não leu; texto: não deu para ler
  async function lerMeus() {
    try {
      const { data, error } = await sbClient.from('receber_relatorios').select('id,nome,config,criado_em').order('criado_em', { ascending: false }); if (error) throw error;
      meus = (data || []).filter(m => m && typeof m.nome === 'string' && m.config && C.CATALOGO[m.config.rel]);
    } catch (e) { meus = /receber_relatorios|PGRST205|42P01/.test(String(e && ((e.code || '') + ' ' + (e.message || '')))) ? 'Os relatórios salvos ainda não estão disponíveis no banco.' : 'Não deu para ler os relatórios salvos agora.'; }
  }
  const periodoDe = c => (c.relModo === 5 && Array.isArray(c.relDatas) ? textoFaixa(c.relDatas) : D.PERIODOS[c.relModo] || D.PERIODOS[0]);
  async function janMeus() {
    const t = 'Meus relatórios';
    if (meus === null || typeof meus === 'string') { janela(t, `<div class="cpg-vazio cr-abrindo">${ic('RefreshCw', 24)}<span>Abrindo os relatórios salvos…</span></div>`); await lerMeus(); if (!jan || !jan.open || jan.getAttribute('aria-label') !== t) return; }
    const erro = typeof meus === 'string' ? meus : '', l = erro ? [] : meus;
    janela(t, `<p class="cpg-nota cr-cima">Salva o relatório com o período, os filtros, as colunas, a busca e a ordem. Fica gravado no MoviOne só para você e abre em qualquer computador. O período acompanha o mês escolhido.</p>
      <div class="cpg-meu"><label class="cpg-l"><span>Nome</span><input class="cpg-campo" type="text" name="nome" maxlength="50" placeholder="Ex.: Pix da semana"></label>${bt('meuSalva', '', 'Salvar o atual', 'cpg-forte', erro ? 'disabled' : '')}</div><p class="cpg-erro" role="alert">${esc(erro)}</p>
      <h3 class="cpg-sub">Salvos</h3>${l.map((m, i) => `<div class="cpg-pagto">${bt('meuAbre', i, `<span><b>${esc(m.nome)}</b><small>${esc(C.CATALOGO[m.config.rel].nome)} · ${esc(periodoDe(m.config))}</small></span>`, 'cpg-item')}${bi('meuTira', i, 'X', 'Tirar dos salvos')}</div>`).join('') || (erro ? '' : '<p class="cpg-nota">Nenhum ainda.</p>')}`);
  }
  async function meuSalva() {
    const campo = jan.querySelector('input[name="nome"]'), nome = String((campo && campo.value) || '').trim(), erro = x => { jan.querySelector('.cpg-erro').textContent = x; };
    if (!nome) return erro('Dê um nome.'); if (meus.some(m => D.norm(m.nome) === D.norm(nome))) return erro('Já existe um com esse nome.');
    const config = { rel: E.rel, relModo: E.relModo, relDatas: E.relModo === 5 ? E.relDatas : null, relAnoAntes: E.relAnoAntes, relCortes: { ...E.relCortes }, relBusca: E.relBusca, relCol: E.relCol, relDesce: E.relDesce, relTam: E.relTam, relGraf: E.relGraf, relFora: E.relFora[E.rel] || [] };
    try {
      const { data, error } = await sbClient.from('receber_relatorios').insert({ nome, config }).select('id,nome,config,criado_em'); if (error) throw error;
      meus = [(data && data[0]) || { nome, config }, ...meus]; avisa('Relatório salvo em Meus relatórios.'); janMeus();
    } catch (e) { erro(/23505|duplicate/.test(String(e && ((e.code || '') + ' ' + (e.message || '')))) ? 'Já existe um com esse nome.' : 'Não deu para salvar agora. Tente de novo.'); }
  }
  // o que vem do banco passa pelos mesmos limites da tela
  function meuAbre(i) {
    const m = (Array.isArray(meus) ? meus : [])[+i]; if (!m) return; const c = m.config, datas = Array.isArray(c.relDatas) && c.relDatas.length === 2 && c.relDatas.every(d => /^\d{4}-\d{2}-\d{2}$/.test(d)) ? c.relDatas : null;
    const modo = Number.isInteger(c.relModo) && c.relModo >= 0 && c.relModo <= 5 ? c.relModo : 0, cortes = Object.fromEntries(Object.entries(c.relCortes || {}).filter(([k, v]) => C.CAMPOS[k] && typeof v === 'string'));
    Object.assign(E, { rel: c.rel, relModo: modo === 5 && !datas ? 0 : modo, relDatas: datas, relAnoAntes: !!c.relAnoAntes, relCortes: cortes, relBusca: typeof c.relBusca === 'string' ? c.relBusca.slice(0, 80) : '', relCol: Number.isInteger(c.relCol) ? c.relCol : -1, relDesce: !!c.relDesce,
      relTam: [10, 15, 30, 50].includes(c.relTam) ? c.relTam : 15, relGraf: typeof c.relGraf === 'string' ? c.relGraf : '', relPag: 0 });
    E.relFora[c.rel] = Array.isArray(c.relFora) ? c.relFora.filter(Number.isInteger) : [];
    fechar(); if (E.aba !== REL) ir(REL); else desenhar();
  }
  async function meuTira(i) {
    const m = (Array.isArray(meus) ? meus : [])[+i]; if (!m) return;
    try { if (m.id) { const { error } = await sbClient.from('receber_relatorios').delete().eq('id', m.id); if (error) throw error; } meus = meus.filter(x => x !== m); janMeus(); } catch (e) { avisa('Não deu para tirar agora. Tente de novo.', true); }
  }

  // ---------- checagens: o que vale conferir com o IXC (as do banco vêm de ixc_receber_checagens) ----------
  let chk = { dados: null, erro: '', lendo: false, em: '' };
  async function lerChecagens() {
    if (chk.lendo) return; chk.lendo = true;
    try { const { data, error } = await sbClient.rpc('ixc_receber_checagens'); if (error) throw error; chk = { dados: data || {}, erro: '', lendo: false, em: new Date().toISOString() }; }
    catch (e) { chk = { dados: null, erro: /ixc_receber_checagens|PGRST202|42883/.test(String(e && ((e.code || '') + ' ' + (e.message || '')))) ? 'As checagens do banco ainda não estão disponíveis.' : String((e && e.message) || e).slice(0, 160), lendo: false, em: '' }; }
    if (E.aba === CHECA && naTela()) desenhar();
  }
  const semNome = n => nomeBom(n) || 'Cliente sem cadastro no MoviOne';
  const linkTit = (n, t) => (F.porN.has(String(n)) ? bt('titulo', n, t, 'cpg-elo') : t);
  const tabelaChk = (cab, linhas, nums = []) => `<div class="cpg-rola"><table class="cpg-tab cr-chk-t"><thead><tr>${cab.map((c, i) => `<th class="${nums.includes(i) ? 'n' : ''}">${c}</th>`).join('')}</tr></thead><tbody>${linhas.map(l => `<tr>${l.map((c, i) => `<td class="${nums.includes(i) ? 'n' : ''}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  const resto = (n, max) => (n > max ? `<p class="cpg-nota cr-chk-n">E mais ${n - max}. A planilha traz todos.</p>` : '');
  const caixaChk = (t, estado, corpo) => `<article class="cpg-cx cr-chk"><div class="cpg-cx-t"><h2>${t}</h2><div class="cpg-lado">${estado}</div></div>${corpo}</article>`;
  // o que cada checagem achou, numa lista só (a planilha e o resumo usam)
  function achados() {
    const d = chk.dados || {}, out = { semBaixa: [], semBanco: C.semBanco(recBi()), dup: C.duplicados(F.titulos), estornos: [], todosEstornos: [], conc: C.conciliacao(d.diario || [], HOJE) };
    out.semBaixa = (d.sem_baixa || []).map(([n, nome, venc, valor, baixado, reneg, contrato]) => ({ n: String(n), nome: semNome(nome), venc, valor: +valor || 0, baixado, reneg: !!reneg, contrato: contrato || '' }));
    out.todosEstornos = (d.estornos || []).map(([k, n, nome, dia, quando, valor, bc, st]) => ({ k, n: String(n), nome: semNome(nome), dia, quando: quando || '', valor: +valor || 0, banco: +bc || 0, st }));
    out.estornos = out.todosEstornos.filter(x => x.quando.startsWith(E.mes));
    return out;
  }
  function checagens() {
    if (!chk.dados && !chk.erro && !chk.lendo) lerChecagens();
    const a = achados(), d = chk.dados, conferir = [d && a.semBaixa.some(x => !x.reneg), a.semBanco.length, a.dup.casos.length, d && a.conc.pendentes.length].filter(Boolean).length;
    const banco = !d ? (chk.erro ? `<div class="cpg-aviso cpg-falta">${ic('TriangleAlert', 20)}<span><b>${esc(chk.erro)}</b> As checagens que dependem dele ficam de fora; as outras usam a leitura da tela.</span>${bt('chkDeNovo', '', 'Tentar de novo', 'cpg-claro')}</div>` : '') : '';
    const espera = t => `<article class="cpg-cx cr-chk"><div class="cpg-cx-t"><h2>${t}</h2></div><div class="cpg-vazio cr-abrindo">${ic('RefreshCw', 24)}<span>Conferindo no banco…</span></div></article>`;
    const semDado = t => caixaChk(t, selo('Sem dados', 'cinza'), `<p class="cpg-nota cr-chk-n">Não deu para conferir agora.</p>`);
    const pelaBase = (t, f) => (d ? f() : chk.lendo || !chk.erro ? espera(t) : semDado(t));
    return `<div class="cpg-cond cr-chk-topo"><span>${ic('ShieldCheck', 16)}${d || chk.erro ? (conferir ? `${qt(conferir, 'checagem tem', 'checagens têm')} algo para conferir` : 'Nada para conferir') : 'Conferindo…'}${chk.em ? ` · conferido às ${horaDe(chk.em)}` : ''}</span><span class="cpg-lado">${bt('chkDeNovo', '', ic('RefreshCw', 16) + 'Conferir de novo', 'cpg-claro', chk.lendo ? 'disabled' : '')}${bt('planilha', 'checagens', ic('FileSpreadsheet', 16) + 'Excel', 'cpg-claro')}</span></div>${banco}
      ${pelaBase('Título recebido sem recebimento', () => chkSemBaixa(a))}${chkSemBanco(a)}${chkDuplicados(a)}${pelaBase('Estornos do mês', () => chkEstornos(a))}${pelaBase('Dia com linha do IXC sem conciliar', () => chkConciliacao(a))}`;
  }
  function chkSemBaixa(a) {
    const l = a.semBaixa, ver = l.filter(x => !x.reneg), est = ver.length ? selo(qt(ver.length, 'para conferir', 'para conferir'), 'lar') : l.length ? selo(qt(l.length, 'renegociado', 'renegociados'), 'azul') : selo('Tudo certo', 'verde');
    const desde = chk.dados.desde ? br(chk.dados.desde) : '';
    return caixaChk('Título recebido sem recebimento', est, `<p class="cpg-nota cr-chk-n">O IXC marca o título como recebido, mas não há nenhum recebimento ligado a ele${desde ? ` (baixas desde ${desde})` : ''}: o valor não entra no caixa nem no Livro Diário. Renegociado é normal, porque a dívida passou para outros títulos. Os outros vale abrir no IXC.</p>${l.length ? tabelaChk(['Cliente', 'Nº', 'Vencimento', 'Valor', 'Baixado em', 'Motivo provável'], l.slice(0, 20).map(x => [esc(x.nome), linkTit(x.n, esc(x.n)), br(x.venc), din(x.valor), br(x.baixado), x.reneg ? selo('Renegociado', 'azul') : selo('Baixado sem dinheiro', 'lar')]), [3]) + resto(l.length, 20) : ''}`);
  }
  function chkSemBanco(a) {
    const l = a.semBanco;
    return caixaChk('Recebimento em conta do IXC sem banco no MoviOne', l.length ? selo(qt(l.length, 'conta sem banco', 'contas sem banco'), 'lar') : selo('Tudo certo', 'verde'), l.length
      ? `<p class="cpg-nota cr-chk-n">Esse dinheiro fica fora do Livro Diário e do saldo dos bancos até a conta do IXC ser ligada a um banco do MoviOne. Peça ao administrador para ligar.</p>${tabelaChk(['Conta do IXC', 'Recebimentos', 'Valor', 'Primeiro', 'Último'], l.map(g => [abre(banco(g.banco).nome, g.l, esc(banco(g.banco).nome), 'cpg-elo'), g.l.length, din(g.valor), br(g.de), br(g.ate)]), [1, 2])}`
      : `<p class="cpg-nota cr-chk-n">Todos os recebimentos que a tela tem (desde ${br(inicio())}) entraram em conta do IXC ligada a um banco do MoviOne.</p>`);
  }
  function chkDuplicados(a) {
    const { casos, normais } = a.dup, mostra = casos.slice(0, 20);
    return caixaChk('Cliente com dois títulos no mesmo mês', casos.length ? selo(qt(casos.length, 'caso', 'casos'), 'lar') : selo('Tudo certo', 'verde'),
      `<p class="cpg-nota cr-chk-n">Duas mensalidades do mesmo contrato vencendo no mesmo mês, sem proporcional, nos últimos 12 meses e no que está em aberto. Pode ser cobrança em dobro.</p>${casos.length ? tabelaChk(['Cliente', 'Contrato', 'Mês', 'Títulos', 'Valor', 'O que conferir'], mostra.map(c => [esc(c.cli.nome), esc(c.contrato || '—'), rotulo(c.mes), abre(`${c.cli.nome} · ${rotulo(c.mes).toLowerCase()}`, c.titulos, c.titulos.map(t => esc(t.n)).join(', '), 'cpg-elo', '', '', true), din(c.valor),
        c.todosPagos ? selo('Pagou os dois: veja se pagou em dobro', 'lar') : c.abertos ? selo(`${qt(c.abertos, 'em aberto', 'em aberto')}: veja se cobrou em dobro`, 'lar') : selo('Confira no IXC', 'cinza')]), [4]) + resto(casos.length, 20) : ''}${normais ? `<p class="cpg-nota cr-chk-n">Outros ${qt(normais, 'cliente tem', 'clientes têm')} mais de um título no mesmo mês por contratos diferentes, instalação, venda ou proporcional, o que é normal.</p>` : ''}`);
  }
  function chkEstornos(a) {
    const l = a.estornos, meses = agrupa(a.todosEstornos, x => x.quando.slice(0, 7)).sort((x, y) => y.nome.localeCompare(x.nome)), agora = { R: ['Recebido de novo', 'verde'], P: ['Em parte', 'azul'], A: ['Em aberto', 'lar'], C: ['Cancelado', 'cinza'] };
    const linha = x => [esc(x.nome), linkTit(x.n, esc(x.n)), x.k === 'b' ? `Recebimento de ${br(x.dia)} desfeito${x.banco ? ' · ' + esc(banco(x.banco).nome) : ''}` : 'Recebimento estornado no IXC', din(x.valor), x.k === 'b' ? `Desfeito em ${br(x.quando)}` : `Última mudança em ${br(x.quando)}`, selo(...(agora[x.st] || ['—', 'cinza']))];
    return caixaChk('Estornos do mês', l.length ? selo(`${qt(l.length, 'estorno', 'estornos')} em ${nomeMes(E.mes)}`, 'azul') : selo(`Nenhum em ${nomeMes(E.mes)}`, 'verde'),
      `<p class="cpg-nota cr-chk-n">Recebimento que o IXC desfez e título que o IXC marca como estornado, pelo mês escolhido. No título estornado vale o dia da última mudança dele, que costuma ser o novo pagamento.</p>${l.length ? tabelaChk(['Cliente', 'Nº', 'O que houve', 'Valor', 'Quando', 'Agora'], l.slice(0, 20).map(linha), [3]) + resto(l.length, 20) : ''}${meses.length ? `<div class="cr-chk-meses"><small>Nos últimos 12 meses:</small>${meses.map(g => bt('chkMes', g.nome, `${curto(g.nome)} · ${g.l.length}`, 'cpg-corte' + (g.nome === E.mes ? ' on' : ''), `aria-pressed="${g.nome === E.mes}"`)).join('')}</div>` : ''}`);
  }
  function chkConciliacao(a) {
    const c = a.conc, linhas = [], dias = c.dias.filter(x => x.falta > 0 || x.hoje).slice(0, 30);
    for (const x of dias) for (const b of x.bancos) linhas.push([br(x.dia), esc(b.nome || banco(b.banco).nome), `${b.conc} de ${b.n}`, din(b.rec), b.tar ? din(b.tar) : '—', x.hoje ? selo('Hoje: o extrato ainda não fechou', 'cinza') : b.conc < b.n ? selo('Falta conciliar', 'lar') : selo('Conciliado', 'verde')]);
    const est = c.pendentes.length ? selo(qt(c.pendentes.length, 'dia para conciliar', 'dias para conciliar'), 'lar') : c.dias.length ? selo('Tudo conciliado', 'verde') : selo('Sem linhas ainda', 'cinza');
    return caixaChk('Dia com linha do IXC sem conciliar', est, `<p class="cpg-nota cr-chk-n">Desde ${br(chk.dados.diario_desde || F.diario_desde)}, cada dia do IXC vira uma linha por banco e plano de contas no Livro Diário, mais a tarifa do boleto. Conciliar é conferir essas linhas com o extrato do banco, em Bancos.${c.conciliados ? ` ${qt(c.conciliados, 'dia já está conciliado', 'dias já estão conciliados')}.` : ''}</p>${linhas.length ? tabelaChk(['Dia', 'Banco', 'Linhas conciliadas', 'Recebido', 'Tarifa', 'Situação'], linhas, [3, 4]) : ''}<div class="cr-chk-fim">${bt('chkBancos', '', ic('Landmark', 16) + 'Abrir Bancos', 'cpg-claro')}</div>`);
  }
  function planilhaChecagens() {
    const a = achados(), l = [];
    for (const x of a.semBaixa) l.push(['Título recebido sem recebimento', x.nome, x.n, x.venc, x.valor, x.reneg ? 'Renegociado' : 'Baixado sem dinheiro' + (x.baixado ? ' em ' + br(x.baixado) : '')]);
    for (const g of a.semBanco) for (const b of g.l) l.push(['Recebimento em conta do IXC sem banco', b.t.cli.nome, b.t.n, b.dia, b.valor, banco(g.banco).nome]);
    for (const c of a.dup.casos) for (const t of c.titulos) l.push(['Cliente com dois títulos no mesmo mês', c.cli.nome, t.n, t.venc, t.valor, `Contrato ${c.contrato || '—'} · ${situacao(t)}`]);
    for (const x of a.estornos) l.push(['Estorno do mês', x.nome, x.n, x.quando, x.valor, x.k === 'b' ? `Recebimento de ${br(x.dia)} desfeito` : 'Título estornado no IXC']);
    for (const x of a.conc.pendentes) for (const b of x.bancos) if (b.conc < b.n) l.push(['Dia sem conciliar', b.nome || banco(b.banco).nome, '', x.dia, b.rec, `${b.n - b.conc} de ${b.n} linhas sem conciliar`]);
    return { titulo: 'Checagens do Contas a Receber', descricao: `Posição de ${br(HOJE)} · estornos de ${rotulo(E.mes).toLowerCase()}`, arquivo: 'checagens', sufixo: HOJE, cab: ['Checagem', 'Cliente ou conta', 'Nº do título', 'Data', 'Valor', 'Detalhe'], tipos: ['s', 's', 's', 'd', 'm', 's'], linhas: l, rodape: ['', '', '', '', soma(l, x => x[4]), ''] };
  }

  // ---------- janelas ----------
  function janela(titulo, corpo, cls = '') {
    if (!jan) { jan = document.createElement('dialog'); document.body.append(jan); jan.addEventListener('click', e => { if (e.target === jan) fechar(); else clique(e); }); }
    jan.className = 'cpg cpg-jan ' + cls; jan.setAttribute('aria-label', titulo);
    jan.innerHTML = `<div class="cpg-jan-t"><h2 tabindex="-1">${esc(titulo)}</h2>${bi('fecha', '', 'X', 'Fechar')}</div><div class="cpg-jan-c">${corpo}</div>`;
    if (!jan.open) jan.showModal(); jan.scrollTop = 0; jan.querySelector('h2').focus({ preventScroll: true });
  }
  const fechar = () => { if (jan && jan.open) jan.close(); };
  const dado = (n, v) => `<div><small>${n}</small><b>${v}</b></div>`;
  function verTitulo(n) {
    const t = F.porN.get(String(n)); if (!t) return; const st = situacao(t), a = aberto(t), acr = soma(t.baixas, b => b.acr), desc = soma(t.baixas, b => b.desc);
    janela('Título nº ' + t.n, `<div class="cpg-tit"><div><h3>${esc(t.cli.nome)}</h3><small>${esc(t.que)}${t.contrato ? ' · contrato ' + esc(t.contrato) : ''} · ${esc(t.cli.bairro)}</small></div>${selo(st, TOM[st])}</div>
      <div class="cpg-dados">${dado('Vencimento', br(t.venc))}${dado('Emissão', br(t.emissao))}${dado('Valor', din(t.valor))}${a ? dado('Em aberto', din(a)) : t.sit === 'C' ? dado('Situação', 'Cancelado no IXC') : dado('Recebido', din(recebido(t)))}${acr ? dado('Juros e multa', din(acr)) : ''}${desc ? dado('Desconto', din(desc)) : ''}${a && t.venc < HOJE ? dado('Em atraso há', qt(dias(t.venc, HOJE), 'dia', 'dias')) : ''}${dado('Internet', selo(t.cli.internet, TOM_NET[t.cli.internet]))}</div>
      ${t.baixas.length ? `<h3 class="cpg-sub">${t.sit === 'P' ? 'Recebido em parte' : t.baixas.length > 1 ? 'Recebimentos' : 'Recebimento'}</h3>${t.baixas.map(b => `<div class="cpg-pagto">${bolaBanco(b.banco)}<span><b>${din(b.valor)}</b><small>${br(b.dia)} · ${esc(banco(b.banco).nome)}${F.temForma ? ' · ' + esc(formaDe(b)[0]) : ''} · ${esc(nomePlano(b.plano))}</small></span></div>`).join('')}${BAIXA[t.forma] ? `<p class="cpg-nota">${BAIXA[t.forma]}${t.forma === 'R' ? ', pelo retorno do banco' : ', feita pela equipe no IXC'}.</p>` : ''}` : ''}
      <div class="cpg-aviso cr-fim">${ic('Info', 19)}<span>Para mudar, dar baixa ou estornar, use o IXC. A mudança aparece aqui na leitura seguinte.</span></div>`);
  }
  // a lista atrás de um número: recebimentos (têm o título em .t) ou títulos em aberto
  function verLista(i) {
    const g = guardados[+i]; if (!g || !g.itens.length) return;
    const receb = !!g.itens[0].t, l = [...g.itens].sort((a, b) => (receb ? b.valor - a.valor : a.venc.localeCompare(b.venc) || aberto(b) - aberto(a))), v = x => (receb || g.inteiro ? x.valor : aberto(x)), c = l[0].cli;
    // a lista de um cliente (Em atraso: a janela tem o nome dele) ou de quem vence num dia (calendário)
    const varios = !receb && (g.nome !== c.nome || new Set(l.map(t => t.cli.id)).size > 1), quando = t => (g.inteiro && !aberto(t) ? (t.sit === 'R' ? `recebido${pagoEm(t) ? ' em ' + br(pagoEm(t)) : ''}` : situacao(t).toLowerCase()) : t.venc < HOJE ? `venceu ${br(t.venc)} · ${qt(dias(t.venc, HOJE), 'dia', 'dias')}` : t.venc === HOJE ? 'vence hoje' : `vence ${br(t.venc)}`);
    janela(g.nome, `<p class="cpg-nota cr-cima">${receb ? qt(l.length, 'recebimento', 'recebimentos') : qt(l.length, 'título', 'títulos')} · <b>${din(soma(l, v))}</b>${receb || varios ? '' : ` · ${esc(c.bairro)} · internet ${c.internet.toLowerCase()}`}</p>${g.nota ? `<p class="cpg-nota cr-cima">${esc(g.nota)}</p>` : ''}${l.slice(0, 80).map(x => { const t = receb ? x.t : x; return bt('titulo', t.n, `${receb ? bolaBanco(x.banco) : bola('ReceiptText', TOM[situacao(t)])}<span><b>${esc(receb || varios ? t.cli.nome : t.que)}</b><small>${receb ? `${esc(t.que)} · venc. ${curta(t.venc)}${F.temForma ? ' · ' + esc(formaDe(x)[0]) : ''}` : varios ? `${esc(t.que)} · ${quando(t)}` : quando(t)}</small></span><b>${din(v(x))}</b>`, 'cpg-item'); }).join('')}${l.length > 80 ? `<p class="cpg-nota cr-cima">E mais ${l.length - 80}. A planilha traz todos.</p>` : ''}`);
  }
  /* Os contratos por trás da previsão do mês, por dia de vencimento (lidos do banco na hora). */
  async function verPrevisao(mes) {
    const p = previsto(mes), nome = 'Previsão de ' + rotulo(mes).toLowerCase(), topoP = `<p class="cpg-nota cr-cima">${qt(p.qtd, 'contrato ativo ainda sem boleto', 'contratos ativos ainda sem boleto')} · <b>${din(p.valor)}</b>. O valor é o do último boleto de cada um.</p>`;
    janela(nome, topoP + `<div class="cpg-vazio cr-abrindo">${ic('RefreshCw', 24)}<span>Abrindo os contratos…</span></div>`);
    let l; try { const { data, error } = await sbClient.rpc('ixc_receber_detalhe', { p_chave: 'c|' + mes }); if (error) throw error; l = data || []; } catch (e) { l = String((e && e.message) || e).slice(0, 160); }
    if (!jan || !jan.open || jan.getAttribute('aria-label') !== nome) return;
    if (typeof l === 'string') return janela(nome, topoP + `<div class="cpg-vazio">${ic('CircleAlert', 24)}<span>Não deu para abrir: ${esc(l)}</span>${bt('previsao', mes, 'Tentar de novo', 'cpg-claro')}</div>`);
    const cent = x => Math.round((+x.valor || 0) * 100), ds = [...new Set(l.map(x => x.venc))].sort();
    janela(nome, topoP + (ds.map(d => { const g = l.filter(x => x.venc === d); return `<details class="cr-dia"><summary><b>Vence ${curta(d)}</b><small>${qt(g.length, 'contrato', 'contratos')}</small><b>${din(soma(g, cent))}</b></summary>${g.map(x => `<div class="cpg-item">${bola('Users', 'cinza')}<span><b>${esc(nomeBom(x.cliente) || 'Cliente sem cadastro no MoviOne')}</b><small>contrato ${esc(x.contrato)}</small></span><b>${din(cent(x))}</b></div>`).join('')}</details>`; }).join('') || vazio('Nenhum contrato sem boleto neste mês.')));
  }
  function verIxc() {
    const h = horaDe(F.lido_em), ruim = F.erro || falha, velha = atrasada();
    janela('Leitura do IXC', `<div class="cpg-aviso ${ruim || velha ? 'cpg-falta' : 'cr-ok'}">${ic(ruim || velha ? 'TriangleAlert' : 'CircleCheck', 20)}<span>${ruim ? `<b>A última tentativa não deu certo.</b> ${esc(ruim)}. Os números são os da leitura ${h ? 'das ' + h : 'anterior'}.` : velha ? `<b>${h ? 'A última leitura foi às ' + h + '.' : 'Ainda não houve leitura.'}</b> O MoviOne lê de 15 em 15 minutos, das 7h às 22h.` : `<b>Tudo em dia.</b> Última leitura às ${h}. O MoviOne lê de 15 em 15 minutos, das 7h às 22h.`}</span></div>
      ${F.erro_transf && !ruim ? `<div class="cpg-aviso cpg-falta">${ic('TriangleAlert', 20)}<span><b>As transferências entre bancos não vieram na última leitura.</b> O MoviOne tenta de novo sozinho. ${esc(F.erro_transf)}</span></div>` : ''}${pendente()}
      <h3 class="cpg-sub">Como funciona</h3><ul class="cr-lista"><li>O IXC manda: título, vencimento, baixa, juros, desconto, tarifa e cancelamento.</li><li>O MoviOne só lê. Nada daqui muda o IXC.</li><li>Estornou ou cancelou no IXC? Na leitura seguinte sai daqui também.</li><li>A transferência entre bancos feita no IXC aparece aqui sozinha. Se alguém digitar a mesma nos dois, fica uma só.</li><li>Desde ${br(F.diario_desde)}, cada dia vira uma linha por banco e plano de contas no Livro Diário.</li><li>Mês que ainda não tem boleto: cada contrato ativo entra como previsão, com o valor do último boleto dele. Quando o IXC gera o boleto, a previsão sai.</li></ul>
      <h3 class="cpg-sub">Como separa por plano de contas</h3><ul class="cr-lista"><li><b>Mensalidade de Internet:</b> venceu no mês em que foi paga, ou depois.</li><li><b>Mensalidade Meses Anterior:</b> venceu em mês que já passou.</li><li><b>Taxa Comodato:</b> cobrança com o item TAXA - COMODATO no IXC (instalação, mudança).</li><li><b>Vendas:</b> cobrança com um produto do estoque.</li></ul>`);
  }

  // ---------- ler o IXC agora ----------
  async function ler() {
    if (E.lendo) return; E.lendo = true; desenhar(); let r = null, erro = '';
    try { r = await ixaAPI('receber.sincronizar', {}, 58e3); if (r && r.ok === false) erro = r.erro || 'o IXC não respondeu'; } catch (e) { erro = String((e && e.message) || e); }
    await carregar(); E.lendo = false; if (naTela()) desenhar();
    if (erro) return avisa('Não deu para ler o IXC agora: ' + erro, true);
    if (r && r.pulado) return avisa(/andamento/.test(r.pulado) ? 'O IXC já está sendo lido. Aguarde um instante.' : 'A leitura do IXC está desligada.');
    const b = (r && r.baixas) || {}, tr = (r && r.transferencias) || {}, p = [b.novas ? qt(b.novas, 'recebimento novo', 'recebimentos novos') : '', b.mudadas ? qt(b.mudadas, 'corrigido', 'corrigidos') : '', b.desfeitas ? qt(b.desfeitas, 'estornado', 'estornados') : '', tr.novas ? qt(tr.novas, 'transferência nova', 'transferências novas') : ''].filter(Boolean);
    avisa(p.length ? 'Do IXC: ' + p.join(', ') + '.' : 'Nada novo no IXC.');
  }

  // ---------- planilhas ----------
  const EXCEL = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  function baixar(conteudo, nome, tipo = EXCEL) { const a = document.createElement('a'); a.download = nome; a.href = URL.createObjectURL(new Blob([conteudo], { type: tipo })); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
  function planilha(v) {
    let p;
    if (E.aba === BI) p = planilhaBi(v);
    else if (E.aba === CHECA) p = planilhaChecagens();
    else if (E.aba === TITULOS) {
      const l = filtrados(); p = { titulo: 'Títulos a receber', descricao: E.tudo ? 'Todos os meses' : temData() ? 'Com os filtros da tela' : 'Vencimento em ' + rotulo(E.mes), arquivo: 'titulos', cab: ['Nº', 'Cliente', 'Bairro', 'O que é', 'Contrato', 'Vencimento', 'Pagamento', 'Banco', 'Valor', 'Recebido', 'Em aberto', 'Situação'], tipos: ['s', 's', 's', 's', 's', 'd', 'd', 's', 'm', 'm', 'm', 's'],
        linhas: l.map(t => [t.n, t.cli.nome, t.cli.bairro, t.que, t.contrato, t.venc, pagoEm(t), t.baixas.length ? banco(t.baixas.at(-1).banco).nome : '', t.valor, recebido(t), aberto(t), situacao(t)]), rodape: ['', '', '', '', '', '', '', '', soma(l, t => t.valor), soma(l, recebido), soma(l, aberto), ''] };
    } else if (E.aba === DIAS && E.rv === 'lista') {
      const l = recebimentos(); p = { titulo: 'Extrato de recebimentos', descricao: temPer() ? `${E.per[0] ? br(E.per[0]) : 'Início'} a ${E.per[1] ? br(E.per[1]) : 'hoje'}` : rotulo(E.mes), arquivo: 'extrato', cab: ['Dia', 'Cliente', 'Bairro', 'O que é', 'Nº do título', 'Vencimento', 'Banco', 'Forma', 'Baixa', 'Plano de contas', 'Juros e multa', 'Desconto', 'Recebido'], tipos: ['d', 's', 's', 's', 's', 'd', 's', 's', 's', 's', 'm', 'm', 'm'],
        linhas: l.map(b => [b.dia, b.t.cli.nome, b.t.cli.bairro, b.t.que, b.t.n, b.t.venc, banco(b.banco).nome, F.temForma ? formaDe(b)[0] : '', BAIXA[b.t.forma] || '', `${b.plano} ${nomePlano(b.plano)}`, b.acr, b.desc, b.valor]), rodape: ['', '', '', '', '', '', '', '', '', '', soma(l, b => b.acr), soma(l, b => b.desc), soma(l, b => b.valor)] };
    } else if (E.aba === CAL) {
      const r = diasDoMes(E.mes, true), a = diasDoMes(E.mes, false); p = { titulo: 'Calendário do Contas a Receber', descricao: rotulo(E.mes), arquivo: 'calendario', cab: ['Dia', 'Dia da semana', 'Recebido', 'Recebimentos', 'Em aberto (títulos)', 'Títulos em aberto', 'Contratos sem boleto', 'Contratos'], tipos: ['d', 's', 'm', 'n', 'm', 'n', 'm', 'n'],
        linhas: r.map((x, i) => [x.d, diaSem(x.d), x.vt, x.itens.length, a[i].vt, a[i].itens.length, a[i].vp, a[i].qp]), rodape: ['', '', soma(r, x => x.vt), soma(r, x => x.itens.length), soma(a, x => x.vt), soma(a, x => x.itens.length), soma(a, x => x.vp), soma(a, x => x.qp)] };
    } else if (E.aba === DIAS) {
      const l = doMes().sort((a, b) => a.dia.localeCompare(b.dia) || a.banco - b.banco); p = { titulo: 'Recebimentos do IXC', descricao: rotulo(E.mes), arquivo: 'recebimentos', cab: ['Dia', 'Banco', 'Cliente', 'O que é', 'Nº do título', 'Vencimento', 'Juros e multa', 'Desconto', 'Recebido'], tipos: ['d', 's', 's', 's', 's', 'd', 'm', 'm', 'm'],
        linhas: l.map(b => [b.dia, banco(b.banco).nome, b.t.cli.nome, b.t.que, b.t.n, b.t.venc, b.acr, b.desc, b.valor]), rodape: ['', '', '', '', '', '', soma(l, b => b.acr), soma(l, b => b.desc), soma(l, b => b.valor)] };
    } else if (E.aba === PROJ) {
      const c = prevista(E.dias), cen = testes(E.dias).cen; p = { titulo: 'Previsão de entradas', descricao: `${br(c.p.dias[0].data)} a ${br(c.p.dias.at(-1).data)} · títulos em aberto e contratos sem boleto`, arquivo: 'previsao', cab: ['Dia', 'Vencem', 'Deve entrar', 'Cauteloso', 'Otimista', 'Somado'], tipos: ['d', 'm', 'm', 'm', 'm', 'm'],
        linhas: c.p.dias.map(x => [x.data, x.vence, Math.round(x.valor), Math.round(x.valor * cen.baixo), Math.round(x.valor * cen.alto), Math.round(x.somado)]), rodape: ['', c.venc, Math.round(c.p.total), Math.round(c.p.total * cen.baixo), Math.round(c.p.total * cen.alto), ''] };
    } else {
      const l = quemDeve().flatMap(x => x.l.map(t => [x.cli.nome, x.cli.bairro, x.cli.internet, t.que, t.n, t.venc, dias(t.venc, HOJE), aberto(t)])); p = { titulo: 'Clientes em atraso', descricao: 'Posição de ' + br(HOJE), arquivo: 'em-atraso', cab: ['Cliente', 'Bairro', 'Internet', 'O que é', 'Nº do título', 'Vencimento', 'Dias', 'Em aberto'], tipos: ['s', 's', 's', 's', 's', 'd', 'n', 'm'], linhas: l, rodape: ['', '', '', '', '', '', '', soma(l, x => x[7])] };
    }
    if (!p.linhas.length) return avisa('Não há linhas para exportar.', true);
    baixar(D.planilha({ ...p, aba: 'Contas a receber' }), `MoviOne-receber-${p.arquivo}-${p.sufixo ? p.sufixo : E.aba === ATRASO || E.aba === PROJ ? HOJE : E.aba === DIAS && E.rv === 'lista' && temPer() ? (E.per[0] || F.desde) + '-a-' + (E.per[1] || HOJE) : E.mes}.xlsx`);
  }

  // ---------- comandos ----------
  const ACOES = {
    aba: v => ir(+v), mes: v => { const m = mesMais(E.mes, +v); if (F && (m < F.desde.slice(0, 7) || m > mesMais(HOJE.slice(0, 7), 12))) return avisa(+v < 0 ? 'A tela guarda os últimos 12 meses.' : 'Ainda não há títulos tão à frente.'); E.mes = m; E.linhas = 40; desenhar(); },
    mesHoje: () => { E.mes = hoje().slice(0, 7); E.linhas = 40; desenhar(); }, sit: v => ir(TITULOS, { sit: v }), prox: () => ir(TITULOS, { sit: 'Em aberto', venc: [HOJE, diaMais(HOJE, 7)] }), faixa: v => ir(ATRASO, { faixa: +v }),
    lista: verLista, titulo: verTitulo, previsao: verPrevisao, fecha: fechar, ixc: verIxc, ler, planilha, denovo: () => { falha = ''; desenhar(); abrir(); },
    ordem: k => { if (E.ord === k) E.desce = !E.desce; else { E.ord = k; E.desce = k !== 'cli'; } desenhar(); },
    mais: () => { E.linhas += 40; desenhar(); }, maisA: () => { E.linhasA += 25; desenhar(); }, limpar: () => ir(TITULOS), limpaData: k => { E[k] = ['', '']; desenhar(); },
    dias: v => { E.dias = +v; E.pDia = ''; desenhar(); }, pDia: v => { E.pDia = v; desenhar(); }, tira: n => { E.fora.add(String(n)); desenhar(); avisa('Título fora da previsão. Para voltar, toque em “Voltar todos”.'); }, volta: () => { E.fora.clear(); desenhar(); },
    meta: verMeta, salvaMeta: m => salvaMeta(m), metaPlan: m => salvaMeta(m, true),
    porOnde: v => { E.porOnde = v; desenhar(); }, cal: v => { E.cal = v; desenhar(); }, carteira: () => ir(TITULOS, { sit: 'Em aberto', tudo: true }), bairro: b => ir(ATRASO, { buscaA: b }),
    rv: v => { if (E.aba !== DIAS) return ir(DIAS, { rv: v }); E.rv = v; E.linhasR = 50; desenhar(); }, per: k => { E.per = atalho(k); E.linhasR = 50; desenhar(); }, limparR: () => ir(DIAS, { rv: 'lista' }), maisR: () => { E.linhasR += 50; desenhar(); },
    proj7: () => { E.dias = 7; E.pDia = ''; ir(PROJ); },
    biLente: v => { E.biLente = v; desenhar(); }, biMes: v => { E.mes = v; desenhar(); }, biVence: v => { E.mes = v; ir(TITULOS); },
    // relatórios
    catalogo, relatorio: v => { Object.assign(E, { rel: +v, relCol: -1, relDesce: false, relBusca: '', relPag: 0 }); fechar(); if (E.aba !== REL) ir(REL); else desenhar(); },
    relOrdena: v => { const c = +v; E.relDesce = E.relCol === c ? !E.relDesce : rel.tipos[c] !== 's'; E.relCol = c; E.relPag = 0; desenhar(); }, relPag: v => { E.relPag += +v; desenhar(); },
    relColunas: colunasRel, relColAplica: () => { const fica = [...jan.querySelectorAll('input[name="c"]:checked')].map(x => +x.value); E.relFora[E.rel] = rel.cab.map((_, i) => i).filter(i => i && !fica.includes(i)); if (E.relFora[E.rel].includes(E.relCol)) E.relCol = -1; fechar(); desenhar(); },
    relFiltros: filtrosRel, relFiltra: () => { const c = {}; jan.querySelectorAll('select[name]').forEach(x => { if (x.value) c[x.name] = x.value; }); Object.assign(E, { relCortes: c, relPag: 0 }); fechar(); desenhar(); },
    relTiraCorte: k => { const c = { ...E.relCortes }; delete c[k]; Object.assign(E, { relCortes: c, relPag: 0 }); desenhar(); }, relLimpa: () => { Object.assign(E, { relCortes: {}, relModo: 0, relDatas: null, relAnoAntes: false, relPag: 0 }); desenhar(); },
    relDatasVer: datasRel, relDatasOk: () => { const a = jan.querySelector('[name="de"]').value, b = jan.querySelector('[name="ate"]').value; if (!a || !b || a > b) { jan.querySelector('.cpg-erro').textContent = 'A primeira data tem de vir antes da última.'; return; } Object.assign(E, { relDatas: [a, b], relModo: 5, relPag: 0 }); fechar(); desenhar(); },
    relCsv: () => { const d = relDados(); if (!d.linhas.length) return avisa('Não há linhas para exportar.', true); baixar(D.csv(d.cab, d.linhas.map(l => l.map((v, i) => D.texto(v, d.tipos[i])))), nomeRel() + '.csv', 'text/csv;charset=utf-8'); },
    relXls: () => { const d = relDados(); if (!d.linhas.length) return avisa('Não há linhas para exportar.', true); baixar(D.planilha({ titulo: rel.nome, descricao: relTexto(), ...d, aba: 'Contas a receber' }), nomeRel() + '.xlsx'); },
    relPdf: imprimir, meus: janMeus, meuSalva, meuAbre, meuTira,
    // checagens
    chkDeNovo: () => { chk = { dados: null, erro: '', lendo: false, em: '' }; desenhar(); }, chkMes: m => { E.mes = m; desenhar(); }, chkBancos: () => { if (typeof navTo === 'function') navTo('bancos', null); },
  };
  // as listas de escolha que não são só "guardar o valor e redesenhar"
  const MUDA = {
    rel: v => ACOES.relatorio(v), relTam: v => { Object.assign(E, { relTam: +v || 15, relPag: 0 }); desenhar(); }, relGraf: v => { E.relGraf = v; desenhar(); }, relAnoAntes: v => { E.relAnoAntes = v === '1'; desenhar(); },
    relModo: v => { if (+v === 5) { if (!E.relDatas) E.relDatas = faixaRel(); Object.assign(E, { relModo: 5, relPag: 0 }); desenhar(); return datasRel(); } Object.assign(E, { relModo: +v, relDatas: null, relPag: 0 }); desenhar(); },
  };
  function clique(e) { const b = e.target.closest('[data-cr]'); if (!b || b.disabled) return; ACOES[b.dataset.cr]?.(b.dataset.v); }
  // data digitada: vale quando está completa; a lista se refaz sem tirar a pessoa do campo
  let esperaData = 0;
  function mudaData(c) { const k = c.dataset.crd.slice(0, -1), i = +c.dataset.crd.slice(-1); if (c.value === E[k][i] || (c.value && c.value < '2000-01-01')) return; E[k][i] = c.value; E.linhas = 40; E.linhasR = 50; clearTimeout(esperaData); esperaData = setTimeout(desenhar, document.activeElement === c ? 700 : 0); }
  function ouvir(el) {
    el.addEventListener('click', clique);
    el.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('tr[data-cr]')) { e.preventDefault(); clique(e); } });
    el.addEventListener('input', e => { const k = e.target.dataset.cri; if (k) { E[k] = e.target.value; E.linhas = 40; E.linhasA = 25; E.linhasR = 50; E.relPag = 0; desenhar(); } });
    el.addEventListener('change', e => { const k = e.target.dataset.crm; if (k && MUDA[k]) MUDA[k](e.target.value); else if (k) { E[k] = k === 'tudo' ? e.target.value === '1' : e.target.value; E.linhas = 40; E.linhasR = 50; desenhar(); } else if (e.target.dataset.crd) mudaData(e.target); });
    el.addEventListener('keyup', e => { if (e.target.dataset.crd) mudaData(e.target); });                 // apagar pelo teclado não dispara o change
    el.addEventListener('focusout', e => { const c = e.target; if (c.dataset.crd) { if (c.validity && c.validity.badInput) c.value = ''; mudaData(c); } });
  }

  // ---------- entrada ----------
  const naTela = () => !!document.getElementById('page-' + TELA)?.classList.contains('active');
  let pronto = false, relogio = 0;
  async function abrir() {
    const el = raiz(); if (!el) return;
    if (!pronto) { ouvir(el); pronto = true; }
    if (!E.mes) E.mes = hoje().slice(0, 7);
    if (E.aba === MANUAL && typeof renderContas === 'function') try { renderContas(); } catch (e) { console.warn('contas', e); }
    desenhar(); clearInterval(relogio); relogio = setInterval(vigiar, LER_CADA_MS);
    await carregar(); if (naTela()) desenhar();
  }
  // a tela aberta acompanha sozinha; quem está digitando não é interrompido
  async function vigiar() {
    if (!naTela()) return clearInterval(relogio);
    if (document.hidden || E.lendo || (jan && jan.open)) return;
    await carregar(); const digita = raiz()?.contains(document.activeElement) && /INPUT|SELECT/.test(document.activeElement.tagName);
    if (naTela() && !digita && E.aba !== MANUAL) desenhar();
  }
  // atalho dos outros módulos: abre já no lugar certo
  function ver(oque, mes) {
    navTo(TELA); if (!naTela()) return; const m = mes || hoje().slice(0, 7), h = hoje();
    if (oque === 'Recebidos') ir(DIAS); else if (oque === 'Hoje') ir(TITULOS, { sit: 'Em aberto', venc: [h, h] }); else if (oque === 'Semana') ir(TITULOS, { sit: 'Em aberto', venc: [diaMais(h, 1), diaMais(h, 7)] }); else if (oque === 'Atraso') ir(ATRASO); else ir(TITULOS, { sit: 'Em aberto' });
    E.mes = m; desenhar();
  }
  window.ContasReceber = { abrir, ir, ver, carregar, nomeBom, redesenhar: () => { if (!naTela()) return; if (E.aba === MANUAL && typeof renderContas === 'function') renderContas(); }, abas: { PAINEL, TITULOS, DIAS, CAL, ATRASO, PROJ, KPI, BI, REL, CHECA, MANUAL } };
})();
