/* Contas a Pagar do MoviOne: a tela (painel, lançamentos, agendamentos, KPIs, BI,
   relatórios e auditoria; os centros de custo ficam em contas-pagar-centros.js). Os números
   vêm de contas-pagar-dados.js. Gravar é sempre com
   as funções que o MoviOne já tem (pagar, pagar em parte, estornar, cancelar, editar),
   para o IXC, os saldos, os avisos e a auditoria seguirem iguais.

   Ícones: Lucide, Copyright (c) 2026 Lucide Icons and Contributors (licença ISC), e parte
   deles do Feather, Copyright (c) 2013-present Cole Bemis (licença MIT).
   ISC: Permission to use, copy, modify, and/or distribute this software for any purpose
   with or without fee is hereby granted, provided that the above copyright notice and this
   permission notice appear in all copies. THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR
   DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
   MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL,
   DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
   OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS
   ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE. */
(function () {
  'use strict';
  const D = window.ContasPagarDados;
  if (!D) return;
  const TELA = 'pagar';
  const ICONES = {
    LayoutDashboard: '<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>',
    ReceiptText: '<path d="M13 16H8"/><path d="M14 8H8"/><path d="M16 12H8"/><path d="M4 3a1 1 0 0 1 1-1 1.3 1.3 0 0 1 .7.2l.933.6a1.3 1.3 0 0 0 1.4 0l.934-.6a1.3 1.3 0 0 1 1.4 0l.933.6a1.3 1.3 0 0 0 1.4 0l.933-.6a1.3 1.3 0 0 1 1.4 0l.934.6a1.3 1.3 0 0 0 1.4 0l.933-.6A1.3 1.3 0 0 1 19 2a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1 1.3 1.3 0 0 1-.7-.2l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.934.6a1.3 1.3 0 0 1-1.4 0l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-1.4 0l-.934-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-.7.2 1 1 0 0 1-1-1z"/>',
    CalendarClock: '<path d="M16 14v2.2l1.6 1"/><path d="M16 2v4"/><path d="M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5"/><path d="M3 10h5"/><path d="M8 2v4"/><circle cx="16" cy="16" r="6"/>',
    ChartNoAxesCombined: '<path d="M12 16v5"/><path d="M16 14v7"/><path d="M20 10v11"/><path d="m22 3-8.646 8.646a.5.5 0 0 1-.708 0L9.354 8.354a.5.5 0 0 0-.707 0L2 15"/><path d="M4 18v3"/><path d="M8 14v7"/>',
    ChartPie: '<path d="M21 12c.552 0 1.005-.449.95-.998a10 10 0 0 0-8.953-8.951c-.55-.055-.998.398-.998.95v8a1 1 0 0 0 1 1z"/><path d="M21.21 15.89A10 10 0 1 1 8 2.83"/>',
    FileChartColumn: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M8 18v-1"/><path d="M12 18v-6"/><path d="M16 18v-3"/>',
    ShieldCheck: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
    Wallet: '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
    CircleAlert: '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
    Clock3: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6h4"/>',
    CircleCheck: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    ChevronLeft: '<path d="m15 18-6-6 6-6"/>',
    ChevronRight: '<path d="m9 18 6-6-6-6"/>',
    CalendarDays: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/><path d="M8 18h.01"/><path d="M12 18h.01"/><path d="M16 18h.01"/>',
    Plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    SlidersHorizontal: '<path d="M10 5H3"/><path d="M12 19H3"/><path d="M14 3v4"/><path d="M16 17v4"/><path d="M21 12h-9"/><path d="M21 19h-5"/><path d="M21 5h-7"/><path d="M8 10v4"/><path d="M8 12H3"/>',
    Ellipsis: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    Search: '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>',
    Download: '<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>',
    X: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    ChartSpline: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M7 16c.5-2 1.5-7 4-7 2 0 2 3 4 3 2.5 0 4.5-5 5-7"/>',
    Banknote: '<rect width="20" height="12" x="2" y="6" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M6 12h.01M18 12h.01"/>',
    ListChecks: '<path d="M13 5h8"/><path d="M13 12h8"/><path d="M13 19h8"/><path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/>',
    CalendarPlus: '<path d="M16 19h6"/><path d="M16 2v4"/><path d="M19 16v6"/><path d="M21 12.598V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h8.5"/><path d="M3 10h18"/><path d="M8 2v4"/>',
    FileClock: '<path d="M16 22h2a2 2 0 0 0 2-2V8a2.4 2.4 0 0 0-.706-1.706l-3.588-3.588A2.4 2.4 0 0 0 14 2H6a2 2 0 0 0-2 2v2.85"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M8 14v2.2l1.6 1"/><circle cx="8" cy="16" r="6"/>',
    Landmark: '<path d="M10 18v-7"/><path d="M11.12 2.198a2 2 0 0 1 1.76.006l7.866 3.847c.476.233.31.949-.22.949H3.474c-.53 0-.695-.716-.22-.949z"/><path d="M14 18v-7"/><path d="M18 18v-7"/><path d="M3 22h18"/><path d="M6 18v-7"/>',
    CreditCard: '<rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" x2="22" y1="10" y2="10"/>',
    Layers: '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/>',
    Building2: '<path d="M10 12h4"/><path d="M10 8h4"/><path d="M14 21v-3a2 2 0 0 0-4 0v3"/><path d="M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2"/><path d="M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/>',
    CalendarRange: '<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4"/><path d="M3 10h18"/><path d="M8 2v4"/><path d="M17 14h-6"/><path d="M13 18H7"/><path d="M7 14h.01"/><path d="M17 18h.01"/>',
    ChartColumn: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
    FolderOpen: '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
    FileSpreadsheet: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M8 13h2"/><path d="M14 13h2"/><path d="M8 17h2"/><path d="M14 17h2"/>',
    Printer: '<path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 9V3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v6"/><rect x="6" y="14" width="12" height="8" rx="1"/>',
    Settings2: '<path d="M14 17H5"/><path d="M19 7h-9"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
    ChevronsUpDown: '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
    Lightbulb: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
    Calculator: '<rect width="16" height="20" x="4" y="2" rx="2"/><line x1="8" x2="16" y1="6" y2="6"/><line x1="16" x2="16" y1="14" y2="18"/><path d="M16 10h.01"/><path d="M12 10h.01"/><path d="M8 10h.01"/><path d="M12 14h.01"/><path d="M8 14h.01"/><path d="M12 18h.01"/><path d="M8 18h.01"/>',
    TriangleAlert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    Undo2: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/>',
    History: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
    Pencil: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
    Bell: '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
    Users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><path d="M16 3.128a4 4 0 0 1 0 7.744"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><circle cx="9" cy="7" r="4"/>',
    Fuel: '<path d="M14 13h2a2 2 0 0 1 2 2v2a2 2 0 0 0 4 0v-6.998a2 2 0 0 0-.59-1.42L18 5"/><path d="M14 21V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v16"/><path d="M2 21h13"/><path d="M3 9h11"/>',
    Car: '<path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/>',
    Zap: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
    RadioTower: '<path d="M4.9 16.1C1 12.2 1 5.8 4.9 1.9"/><path d="M7.8 4.7a6.14 6.14 0 0 0-.8 7.5"/><circle cx="12" cy="9" r="2"/><path d="M16.2 4.8c2 2 2.26 5.11.8 7.47"/><path d="M19.1 1.9a9.96 9.96 0 0 1 0 14.1"/><path d="M9.5 18h5"/><path d="m8 22 4-11 4 11"/>',
    Cable: '<path d="M17 19a1 1 0 0 1-1-1v-2a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2a1 1 0 0 1-1 1z"/><path d="M17 21v-2"/><path d="M19 14V6.5a1 1 0 0 0-7 0v11a1 1 0 0 1-7 0V10"/><path d="M21 21v-2"/><path d="M3 5V3"/><path d="M4 10a2 2 0 0 1-2-2V6a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2a2 2 0 0 1-2 2z"/><path d="M7 5V3"/>',
    Router: '<rect width="20" height="8" x="2" y="14" rx="2"/><path d="M6.01 18H6"/><path d="M10.01 18H10"/><path d="M15 10v4"/><path d="M17.84 7.17a4 4 0 0 0-5.66 0"/><path d="M20.66 4.34a8 8 0 0 0-11.31 0"/>',
    Boxes: '<path d="M2.97 12.92A2 2 0 0 0 2 14.63v3.24a2 2 0 0 0 .97 1.71l3 1.8a2 2 0 0 0 2.06 0L12 19v-5.5l-5-3-4.03 2.42Z"/><path d="m7 16.5-4.74-2.85"/><path d="m7 16.5 5-3"/><path d="M7 16.5v5.17"/><path d="M12 13.5V19l3.97 2.38a2 2 0 0 0 2.06 0l3-1.8a2 2 0 0 0 .97-1.71v-3.24a2 2 0 0 0-.97-1.71L17 10.5l-5 3Z"/><path d="m17 16.5-5-3"/><path d="m17 16.5 4.74-2.85"/><path d="M17 16.5v5.17"/><path d="M7.97 4.42A2 2 0 0 0 7 6.13v4.37l5 3 5-3V6.13a2 2 0 0 0-.97-1.71l-3-1.8a2 2 0 0 0-2.06 0l-3 1.8Z"/><path d="M12 8 7.26 5.15"/><path d="m12 8 4.74-2.85"/><path d="M12 13.5V8"/>',
    ShoppingCart: '<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/>',
    ClipboardCheck: '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/>',
    CalendarCheck: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="m9 16 2 2 4-4"/>',
    Check: '<path d="M20 6 9 17l-5-5"/>',
    MapPin: '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
    ChevronDown: '<path d="m6 9 6 6 6-6"/>',
    Wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    Info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  };
  const ABAS = [['Dashboard', 'LayoutDashboard'], ['Lançamentos', 'ReceiptText'], ['Agendamentos', 'CalendarClock'], ['KPIs', 'ChartNoAxesCombined'], ['BI', 'ChartPie'], ['Relatórios', 'FileChartColumn'], ['Auditoria', 'ShieldCheck'], ...(window.ContasPagarCentros ? [['Centros de custo', 'Layers']] : [])];
  const [PAINEL, LANC, AGENDA, KPI, BI, REL, AUD, CENTRO] = ABAS.keys();
  const CORES = ['#6059ed', '#1eb8a4', '#589cf9', '#ffb455', '#ef7098', '#97a2bf'];
  const TOM = { Paga: 'verde', Vencida: 'verm', 'Vence hoje': 'lar', Agendada: 'roxo', 'Em aprovação': 'lar', Parcial: 'azul' };
  const TOM_CAT = ['roxo', 'verde', 'azul', 'lar', 'verm'];
  const FORMAS = ['Pix', 'Boleto', 'Transferência', 'Débito automático', 'Cartão', 'Dinheiro'];
  const DO_PLANO = [['4.2.1', 'RadioTower'], ['4.2', 'Cable'], ['6.5', 'Cable'], ['5.6.3', 'RadioTower'], ['5.6', 'Zap'], ['5.2.3', 'Zap'], ['5.3', 'Users'], ['4.4.1', 'Fuel'], ['5.5.7', 'Fuel'], ['5.5.8', 'Car'], ['5.5.9', 'Car'],
    ['5.5.5', 'Boxes'], ['5.4.1', 'Calculator'], ['5.2.4', 'Building2'], ['5.2.8', 'ShoppingCart'], ['5.5.2', 'ShoppingCart'], ['5.5.3', 'ShoppingCart'], ['5.5', 'Settings2'], ['4.1', 'Landmark'], ['5.1', 'Landmark'], ['7', 'Landmark'], ['3', 'Landmark'], ['6.1', 'ChartSpline']];

  // o que está escolhido na tela (vale enquanto a página está aberta)
  const E = { aba: 0, mes: '', filtro: 'Todas', cat: '', conta: '', busca: '', venc: ['', ''], pago: ['', ''], tudo: false, ordem: 'Vencimento', linhas: 150, marcar: false, marcados: new Set(), meses: 6,
    lente: 0, agrupa: 'cat', medida: 'valor', modo: 0, datas: null, cortes: {}, anoAntes: false, historico: 6,
    rel: 0, relBusca: '', relCol: -1, relDesce: false, relPag: 0, relTam: 15, relFora: {}, relGraf: 'cat',
    agPor: 'venc', agConta: '', agDia: '', agTodas: false, audEscopo: 0, audTipo: '', audBusca: '', dias: 30, porAgenda: true, cenario: null, comEntradas: true, projDia: '' };

  // ---------- peças ----------
  const raiz = () => document.getElementById('cpg');
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const ic = (n, t = 18) => `<svg aria-hidden="true" width="${t}" height="${t}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${ICONES[n] || ICONES.ReceiptText}</svg>`;
  const val = t => `<span class="val-monetario">${t}</span>`;               // some com o "Ocultar" do topo
  const din = c => `<span class="val-monetario cpg-rs">${D.reais(c)}</span>`;
  const contas = n => `${n} ${n === 1 ? 'conta' : 'contas'}`;
  const bt = (acao, v, miolo, cls = '', extra = '') => `<button type="button" class="cpg-b ${cls}" data-cp="${acao}" data-v="${esc(v)}" ${extra}>${miolo}</button>`;
  const bi = (acao, v, icone, dica, cls = '') => bt(acao, v, ic(icone), 'cpg-bi ' + cls, `aria-label="${esc(dica)}" title="${esc(dica)}"`);
  const elo = (acao, v, texto, icone) => bt(acao, v, (icone ? ic(icone, 16) : '') + texto, 'cpg-elo');
  const opcoes = (l, v) => l.map(o => { const [a, t] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(a)}"${String(a) === String(v) ? ' selected' : ''}>${esc(t)}</option>`; }).join('');
  const sel = (nome, l, v, rotulo) => `<select class="cpg-campo" data-cpm="${nome}" data-f="${nome}" aria-label="${esc(rotulo)}">${opcoes(l, v)}</select>`;
  const procura = (nome, v, dica) => `<label class="cpg-busca">${ic('Search', 17)}<input type="search" data-cpi="${nome}" data-f="${nome}" value="${esc(v)}" placeholder="${esc(dica)}" aria-label="${esc(dica)}"></label>`;
  const caixa = (t, corpo, lado = '', cls = '') => `<article class="cpg-cx ${cls}"><div class="cpg-cx-t"><h2>${t}</h2>${lado ? `<div class="cpg-lado">${lado}</div>` : ''}</div>${corpo}</article>`;
  const selo = (t, tom = 'cinza') => `<span class="cpg-selo cpg-${tom}">${esc(t)}</span>`;
  const vazio = (t, icone = 'CircleCheck') => `<div class="cpg-vazio">${ic(icone, 24)}<span>${t}</span></div>`;
  const nota = t => `<p class="cpg-nota">${t}</p>`;
  const bola = (icone, tom, t = 18) => `<span class="cpg-bola cpg-${tom}">${ic(icone, t)}</span>`;
  const segmentos = (acao, l, atual) => `<div class="cpg-seg">${l.map((t, i) => bt(acao, i, t, i === atual ? 'on' : '', `aria-pressed="${i === atual}"`)).join('')}</div>`;
  const icone = t => { const c = t.codigo; return (DO_PLANO.find(([p]) => c === p || c.startsWith(p + '.')) || [0, 'ReceiptText'])[1]; };
  const tomCat = t => TOM_CAT[D.CATEGORIAS.indexOf(t.cat)] || 'cinza';
  const eixo = c => (Math.abs(c) >= 1e8 ? (c / 1e8).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' mi' : Math.abs(c) >= 1e5 ? (c / 1e5).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' mil' : (c / 100).toLocaleString('pt-BR', { maximumFractionDigits: 0 })).replace('-', '−');
  const degrau = m => { const u = 10 ** Math.floor(Math.log10(Math.max(4000, m) / 4)); return Math.max(1, Math.ceil(m / 4 / u)) * u; };
  const ab = t => t.aberto, pg = t => t.pago;

  // listas que se abrem ao tocar num número ou numa barra
  let guardados = [];
  const guarda = (nome, itens) => guardados.push({ nome, itens }) - 1;
  const abreLista = (nome, itens, miolo, cls = '', extra = '') => (itens.length ? bt('lista', guarda(nome, itens), miolo, cls, extra) : `<span class="cpg-b cpg-parado ${cls}">${miolo}</span>`);

  // ---------- dados ----------
  let memo = { ref: null };
  function titulos() {
    const ref = _cache.sf_lancamentos || [], h = hoje();
    if (memo.ref !== ref || memo.dia !== h || memo.n !== ref.length || memo.semId) memo = { ref, dia: h, n: ref.length, semId: ref.some(l => l.id == null), lista: D.montar(ref, h) };
    return memo.lista;
  }
  const doMes = (m = E.mes) => D.ativas(D.doMes(titulos(), m));
  const acha = id => titulos().find(t => String(t.id) === String(id));
  const deAntes = () => { const h = hoje(); return titulos().filter(t => D.vencida(t, h) && t.venc < E.mes + '-01').sort((a, b) => a.venc.localeCompare(b.venc)); };
  const mesAtual = () => E.mes === hoje().slice(0, 7);
  const podeMudar = () => typeof podeEditarTela !== 'function' || podeEditarTela(TELA);
  const temPendente = () => titulos().some(t => D.aberta(t) && !t.aprovada);      // alguma conta espera aprovação?

  // ---------- moldura ----------
  function topo() {
    const fila = typeof _ixpSelo === 'undefined' ? 0 : _ixpSelo.n;
    return `<div class="cpg-topo"><div class="cpg-mes" ${E.aba === BI && E.lente === 4 ? 'hidden' : ''}>${bi('mesAnda', -1, 'ChevronLeft', 'Mês anterior')}${bt('mesEscolhe', '', ic('CalendarDays', 17) + `<span>${D.rotuloMes(E.mes)}</span>`, 'cpg-mes-nome', 'title="Escolher o mês"')}${bi('mesAnda', 1, 'ChevronRight', 'Próximo mês')}</div>
      <div class="cpg-ferr">${bt('lembrete', '', ic('Bell', 17) + '<span>Lembrete</span>', 'cpg-claro cpg-sino', 'aria-label="Lembrete" title="Lembrete das contas no WhatsApp"')}${bt('ixc', '', '⇄ IXC' + (fila ? ` <span class="ixp-selo">${fila > 99 ? '99+' : fila}</span>` : ''), 'cpg-claro', `id="btn-ixc-pagar" data-dica="Contas a pagar no IXC" title="${fila ? contas(fila) + ' na fila do IXC à sua espera' : 'Contas a pagar no IXC'}"`)}${podeMudar() ? bt('nova', '', ic('Plus', 18) + '<span>Novo lançamento</span>', 'cpg-forte') : ''}</div></div>
      <nav class="cpg-abas" aria-label="Partes do Contas a Pagar">${ABAS.map(([t, i], k) => bt('aba', k, ic(i) + t, k === E.aba ? 'on' : '', k === E.aba ? 'aria-current="page"' : '')).join('')}</nav>`;
  }
  function desenhar() {
    const el = raiz(); if (!el) return;
    if (!E.mes) E.mes = hoje().slice(0, 7);
    if (!jan || !jan.open) guardados = [];
    const ativo = el.contains(document.activeElement) ? document.activeElement : null, foco = ativo ? ativo.dataset.f : '', cursor = ativo && ativo.type === 'search' ? ativo.selectionStart : null;
    el.innerHTML = topo() + `<section class="cpg-corpo">${[painel, lancamentos, agendamentos, kpis, bi_, relatorios, auditoria, centros.desenhar][E.aba]()}</section>`;
    const at = el.querySelector('.cpg-abas .on'); if (at) at.parentElement.scrollLeft = at.offsetLeft - 24;
    for (const b of el.querySelectorAll('.cpg-seg .on')) { const s = b.parentElement; if (b.offsetLeft + b.offsetWidth - s.offsetLeft > s.clientWidth) s.scrollLeft = b.offsetLeft - s.offsetLeft - 40; }
    const volta = foco ? el.querySelector(`[data-f="${CSS.escape(foco)}"]`) : null;
    if (volta) { volta.focus({ preventScroll: true }); if (cursor != null) volta.setSelectionRange(cursor, cursor); }
    if (memo.semId) esperaNumero();
  }
  // conta recém-lançada: o número nasce no banco e, quando chega, a tela se refaz
  let esperando = 0;
  function esperaNumero(n = 0) {
    clearTimeout(esperando);
    esperando = setTimeout(() => { if (!raiz()?.offsetParent) return; if ((_cache.sf_lancamentos || []).some(l => l.id == null)) { if (n < 240) esperaNumero(n + 1); } else desenhar(); }, 250);
  }
  function ir(aba, filtro) {
    Object.assign(E, semDatas(), { aba, filtro: filtro || 'Todas', busca: '', cat: '', conta: '', marcar: false, agDia: '', agTodas: false }); E.marcados.clear();
    fechar(); desenhar(); window.scrollTo(0, 0);
  }

  // ---------- gráficos ----------
  function rosca(gs, rotulo, grande, abre = abreLista) {
    gs = D.enxugar(gs.filter(g => g.valor > 0), 6); const total = D.soma(gs); let ini = 0;
    if (!total) return vazio('Sem valores neste período.');
    const cor = (g, i) => g.cor || CORES[i % 6], arcos = gs.map((g, i) => { const p = g.valor / total * 100, a = `<circle cx="60" cy="60" r="50" fill="none" stroke="${cor(g, i)}" stroke-width="17" pathLength="100" stroke-dasharray="${Math.max(.05, p - (gs.length > 1 ? .7 : 0))} 100" stroke-dashoffset="${-ini}"/>`; ini += p; return a; }).join('');
    return `<div class="cpg-rosca ${grande ? 'cpg-grande' : ''}"><div class="cpg-anel"><svg viewBox="0 0 120 120" aria-hidden="true"><g transform="rotate(-90 60 60)">${arcos}</g></svg><div><small>${rotulo}</small><b>${din(total)}</b></div></div><div class="cpg-leg">${gs.map((g, i) =>
      abre(g.nome, g.itens, `<i style="background:${cor(g, i)}"></i><span>${esc(g.nome)}<small>${din(g.valor)}</small></span><b>${D.pct(g.valor, total)}</b>`, 'cpg-leg-l')).join('')}</div></div>`;
  }
  function barras(gs, n = 6, coloridas) {
    gs = gs.filter(g => g.valor > 0); const total = D.soma(gs); if (!total) return vazio('Sem valores neste período.');
    return `<div class="cpg-barras">${gs.slice(0, n).map((g, i) => abreLista(g.nome, g.itens, `<span>${esc(g.nome)}</span><b>${din(g.valor)}</b><small>${D.pct(g.valor, total)}</small><em><i style="width:${100 * g.valor / gs[0].valor}%;background:${coloridas ? CORES[i % 6] : 'var(--cpg-p)'}"></i></em>`, 'cpg-barra')).join('')}</div>`;
  }
  // colunas com duas partes (pago e em aberto, por exemplo)
  function colunas(q, nomes) {
    if (!q.some(g => g.valor)) return vazio('Sem movimento no período.');
    const topo = degrau(Math.max(...q.map(g => g.valor))) * 4;
    return `<div class="cpg-chave"><span>${nomes[0]}</span><span>${nomes[1]}</span></div><div class="cpg-colrola"><div class="cpg-cols" style="min-width:${q.length * 44}px">${[0, 1, 2, 3, 4].map(i => `<u style="bottom:${i * 25}%"><span>${val(eixo(topo * i / 4))}</span></u>`).join('')}${q.map(g => abreLista(g.nome, g.itens,
      `<span class="cpg-torre" style="height:${g.valor / topo * 100}%"><i style="height:${g.valor ? (g.valor - g.baixo) / g.valor * 100 : 0}%"></i></span><span class="cpg-eixox">${esc(g.nome)}</span><span class="cpg-dica"><b>${esc(g.nome)} · ${din(g.valor)}</b>${nomes[0]} · ${din(g.baixo)}<br>${nomes[1]} · ${din(g.valor - g.baixo)}</span>`, 'cpg-col')).join('')}</div></div>`;
  }
  function evolucao() {
    const n = E.meses, ms = Array.from({ length: n }, (_, i) => D.mesMais(E.mes, i + 1 - n)), por = new Map();
    for (const t of D.ativas(titulos())) { const m = t.venc.slice(0, 7); por.set(m, (por.get(m) || 0) + t.valor); }
    const v = ms.map(m => por.get(m) || 0), a = ms.map(m => por.get(D.mesMais(m, -n)) || 0), tem = a.some(Boolean), topo = degrau(Math.max(...v, ...a)) * 4, X = i => 6 + i * (488 / (n - 1)), Y = c => 167 - c / topo * 157;
    const curva = l => l.map((c, i) => { const x = X(i), y = Y(c), k = (x + X(i - 1)) / 2; return i ? `C${k} ${Y(l[i - 1])} ${k} ${y} ${x} ${y}` : `M${x} ${y}`; }).join(' ');
    return `<div class="cpg-chave cpg-linhas"><span>Período atual</span>${tem ? '<span>Período anterior</span>' : ''}</div><div class="cpg-linha">${[0, 1, 2, 3, 4].map(i => `<u style="top:${(10 + 157 * i / 4) / 1.72}%"><span>${val(eixo(topo * (4 - i) / 4))}</span></u>`).join('')}
      <svg viewBox="0 0 500 172" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="cpg-som" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#6962fa" stop-opacity=".24"/><stop offset="1" stop-color="#6962fa" stop-opacity=".01"/></linearGradient></defs><path d="${curva(v)}L494 167L6 167Z" fill="url(#cpg-som)"/>${tem ? `<path d="${curva(a)}" stroke="#20b5a3" fill="none" stroke-width="2.3" stroke-dasharray="6 5" vector-effect="non-scaling-stroke"/>` : ''}<path d="${curva(v)}" stroke="#6059ed" fill="none" stroke-width="3" vector-effect="non-scaling-stroke"/></svg>
      ${ms.map((m, i) => bt('mesVai', m, `<i style="top:${Y(v[i]) / 1.72}%"></i><span class="cpg-dica ${i < 2 ? 'ini' : i > n - 3 ? 'fim' : ''}"><b>${D.rotuloMes(m)}</b>${din(v[i])}${tem ? `<br>${D.rotuloMes(D.mesMais(m, -n))}<br>${din(a[i])}` : ''}</span>`, 'cpg-ponto', `style="left:${X(i) / 5}%;width:${100 / n}%" aria-label="Ver ${D.rotuloMes(m)}"`)).join('')}
      ${ms.map((m, i) => (n === 12 && i % 2 === 0 ? '' : `<span class="cpg-tique" style="left:${X(i) / 5}%">${D.mesCurto(m + '-01').slice(0, 3)}</span>`)).join('')}</div>`;
  }

  // ---------- dashboard ----------
  const ONDA = Array.from({ length: 16 }, (_, k) => `<path d="M1 ${58 + k * 1.5} C45 ${65 - k * 2} 60 ${3 + k * 4} 96 ${21 + k * 2} S141 ${5 + k * 5} 154 ${2 + k * 2}" stroke="currentColor" stroke-opacity="${(.42 - k * .021).toFixed(3)}" stroke-width="1.25"/>`).join('');
  const cartao = (i, t, v, n, filtro, tom) => bt('ver', filtro, `<span class="cpg-cart-t">${bola(i, tom, 20)}${t}</span><strong>${din(v)}</strong><small>${contas(n)}${filtro === 'Com pagamento' ? ' deste mês' : ''}</small><svg class="cpg-onda" viewBox="0 0 135 66" fill="none" aria-hidden="true">${ONDA}</svg>`, 'cpg-cart cpg-' + tom);
  function painel() {
    const h = hoje(), a = doMes(), o = a.filter(D.aberta), v = o.filter(t => t.venc < h), hj = o.filter(t => t.venc === h), p = a.filter(pg), antes = deAntes();
    const s = mesAtual() ? D.projecao(titulos(), { hoje: h, dias: 7 }) : null, sem = s ? s.semAgenda : [];
    return `<div class="cpg-g4">${cartao('Wallet', 'Em aberto', D.soma(o, ab), o.length, 'Em aberto', 'roxo')}${cartao('CircleAlert', 'Vencidas', D.soma(v, ab), v.length, 'Vencidas', 'verm')}${cartao('Clock3', 'Vencem hoje', D.soma(hj, ab), hj.length, 'Vencem hoje', 'lar')}${cartao('CircleCheck', 'Valor pago', D.soma(a, pg), p.length, 'Com pagamento', 'verde')}</div>
      ${antes.length ? `<div class="cpg-alerta">${ic('TriangleAlert', 20)}<span><b>${contas(antes.length)} de meses anteriores ${antes.length === 1 ? 'está vencida' : 'estão vencidas'}</b> · ${din(D.soma(antes, ab))}</span>${elo('ver', 'Vencidas de antes', 'Ver')}</div>` : ''}
      ${s && s.itens.length ? `<div class="cpg-prox"><div><b>${din(s.saida)} em saídas nos próximos 7 dias</b><small>${D.dataBr(s.de).slice(0, 5)} a ${D.dataBr(s.ate).slice(0, 5)} · ${contas(s.itens.length)} · ${din(D.soma(sem, ab))} sem agendamento · Inclui o que já venceu</small></div>${bt('projetar', 7, ic('ChartSpline') + 'Projetar caixa', 'cpg-branco')}</div>` : ''}
      <div class="cpg-g2">${caixa('Evolução das despesas', evolucao(), sel('meses', [[6, '6 meses'], [12, '12 meses']], E.meses, 'Quantos meses'))}${caixa('Despesas por categoria', rosca(D.grupos(a, 'cat'), 'Total', true), bi('biDe', 'cat', 'SlidersHorizontal', 'Analisar no BI'))}</div>
      ${caixa('Vencidas e próximos vencimentos', tabela(o.slice(0, 8), true), elo('ver', 'Em aberto', 'Ver todas'))}`;
  }

  // ---------- lançamentos ----------
  const dono = (t, tom) => `<div class="cpg-dono">${bola(icone(t), tom || tomCat(t))}<div><b>${esc(t.quem)}</b><small>${esc(t.detalhe)}${t.serie ? ` · ${t.serie.n || '?'}/${t.serie.de || '?'}` : ''}</small></div></div>`;
  // o dia agendado (em vermelho se ele já passou e a conta segue em aberto)
  const agendaDa = (t, n) => (!t.agenda ? '' : D.aberta(t) && t.agenda < hoje() ? `<small class="cpg-perigo">Era para ${D.dataBr(t.agenda).slice(0, n)}</small>` : `<small class="cpg-ag">Agendada ${n > 5 ? 'para ' : ''}${D.dataBr(t.agenda).slice(0, n)}</small>`);
  const prazoDa = t => { const n = D.vencida(t, hoje()) ? D.dif(hoje(), t.venc) : 0; return n ? `<small class="cpg-perigo">há ${n} ${n === 1 ? 'dia' : 'dias'}</small>` : agendaDa(t, 5); };
  // o dia em que foi paga: o último pagamento (com o filtro de data, o último dentro dele)
  const ultimoPg = t => t.pagamento || (t.per ? t.per.ultimo : t.pagamentos.at(-1)), diaPg = p => (p.semData ? 'Sem data' : D.dataBr(p.data));
  function pagaEm(t) {
    const p = ultimoPg(t), n = t.pagamentos.length, k = t.per ? t.per.n : n; if (!p) return '<span class="cpg-apaga">—</span>';
    return (p.semData ? '<span class="cpg-apaga" title="O dia do pagamento não foi registrado">Sem data</span>' : diaPg(p)) + (p.semData ? '<small>vale o vencimento</small>' : k < n ? `<small>${k} de ${n} pagamentos</small>` : n > 1 ? `<small>em ${n} vezes</small>` : '');
  }
  const pagaCel = t => { const p = ultimoPg(t); return p ? `<small class="cpg-cel">${p.semData ? 'Pago, sem a data' : (D.aberta(t) ? 'Parte em ' : 'Pago em ') + diaPg(p).slice(0, D.aberta(t) ? 5 : 10)}</small>` : ''; };
  function tabela(l, curta) {
    if (!l.length) return vazio(curta ? 'Nenhuma conta em aberto neste mês.' : datasDe('pago') ? 'Nenhum pagamento com esses filtros.' : 'Nenhuma conta com esses filtros.');
    const muda = podeMudar(), marca = !curta && E.marcar, caixinha = (v, on, dica) => `<input type="checkbox" class="cpg-ck" data-f="m-${esc(v)}" ${on ? 'checked' : ''} aria-label="${esc(dica)}">`;
    return `<div class="cpg-rola"><table class="cpg-tab cpg-contas${curta ? ' cpg-curta' : ''}${marca ? ' cpg-marcando' : ''}${l[0].per ? ' cpg-porpago' : ''}"><thead><tr>${marca ? `<th class="c-marca" data-cp="marcaTudo">${caixinha('tudo', l.every(t => E.marcados.has(String(t.id))), 'Marcar todas')}</th>` : ''}<th>Quem recebe</th><th class="c-cat">Categoria</th><th>Vencimento</th>${curta ? '' : '<th class="c-paga">Pagamento</th><th class="n c-valor">Valor</th><th class="n c-pago">Pago</th>'}<th class="n">Em aberto</th><th>Situação</th><th><span class="cpg-so">Ações</span></th></tr></thead><tbody>${l.map(t =>
      `<tr data-cp="${marca ? 'marca' : 'conta'}" data-v="${esc(t.id)}" class="${D.aberta(t) ? 'cpg-deve' : ''}${marca && E.marcados.has(String(t.id)) ? ' on' : ''}">${marca ? `<td class="c-marca">${caixinha(t.id, E.marcados.has(String(t.id)), 'Marcar ' + t.quem)}</td>` : ''}<td class="c-quem">${dono(t)}</td><td class="c-cat">${esc(t.cat)}</td><td class="c-venc">${D.dataBr(t.venc)}${prazoDa(t)}${curta ? '' : pagaCel(t)}</td>${curta ? '' : `<td class="c-paga">${pagaEm(t)}</td><td class="n c-valor">${din(t.cancelada ? t.era : t.valor)}</td><td class="n c-pago">${din(t.per ? t.per.valor : t.pago)}${t.per && t.per.valor !== t.pago ? '<small>nessas datas</small>' : ''}</td>`}<td class="n c-aberto"><b>${din(t.aberto)}</b></td><td class="c-sit">${selo(t.situacao, TOM[t.situacao])}${t.ixc ? '<small>vem do IXC</small>' : t.projecao ? `<small>${t.restoCancelado ? 'projeção encerrada' : 'projeção'}</small>` : t.restoCancelado ? '<small>resto cancelado</small>' : t.pago && D.aberta(t) && t.situacao !== 'Parcial' ? '<small class="c-parte">paga em parte</small>' : ''}</td><td class="cpg-ac">${marca ? '' : (D.aberta(t) && muda ? bt('pagar', t.id, 'Pagar', 'cpg-claro cpg-mini') : '') + bi('conta', t.id, 'Ellipsis', 'Abrir a conta')}</td></tr>`).join('')}</tbody></table></div>`;
  }
  // Filtros por data, de vencimento (venc) e de pagamento (pago): dois campos, de e até. Sem nenhum, a lista é a do mês do topo.
  // Um campo só vale "a partir de" ou "até". Com datas entram contas de qualquer mês; com os dois filtros, a conta tem de estar nos dois.
  const INICIO = '0000', FIM = '9999', emOrdem = ([a, b]) => (!a && !b ? null : a && b && a > b ? [b, a] : [a || INICIO, b || FIM]), datasDe = q => emOrdem(E[q]);
  function textoDatas(q) {
    const [a, b] = datasDe(q), d = D.dataBr;
    return a === INICIO ? 'até ' + d(b) : b === FIM ? 'a partir de ' + d(a) : a === b ? 'em ' + d(a) : `de ${d(a).slice(0, a.slice(0, 4) === b.slice(0, 4) ? 5 : 10)} a ${d(b)}`;
  }
  // troca as datas de um deles: a ordem da lista e o mês do topo acompanham
  function porDatas(q, par) {
    const f = emOrdem(par), h = hoje(), tinha = !!datasDe('pago'), tem = q === 'pago' ? !!f : tinha;
    return { [q]: par, tudo: false, linhas: 150, ...(f ? { mes: (f[0] <= h && h <= f[1] ? h : f[1] === FIM ? f[0] : f[1]).slice(0, 7) } : {}), ...(f && E.filtro === 'Vencidas de antes' ? { filtro: 'Todas' } : {}),
      ordem: tem && !tinha && E.ordem === 'Vencimento' ? 'Pagamento' : tinha && !tem && E.ordem === 'Pagamento' ? 'Vencimento' : E.ordem };
  }
  const semDatas = () => ({ ...porDatas('pago', ['', '']), venc: ['', ''] });
  // as setas e a escolha do mês: o pagamento passa para o mês novo inteiro; as datas de vencimento saem (o mês já é o do vencimento)
  const noMes = mes => ({ mes, relPag: 0, agDia: '', tudo: false, venc: ['', ''], ...(datasDe('pago') ? { pago: [mes + '-01', D.fimDoMes(mes)] } : {}) });
  // no toque quem aparece é o texto, com o campo do aparelho por cima (o iPhone mostra em branco o campo vazio)
  const escrita = d => (d ? D.dataBr(d) : 'dd/mm/aaaa');
  function caixaDatas(q) {
    const nome = q === 'venc' ? 'Vencimento' : 'Pagamento', dia = (i, r) => `<label class="cpg-dt${E[q][i] ? ' tem' : ''}"><span aria-hidden="true">${escrita(E[q][i])}</span><input type="date" data-cpd="${q}" data-i="${i}" data-f="${q}${i}" value="${esc(E[q][i])}" min="2000-01-01" max="2099-12-31" aria-label="${nome} ${r}"></label>`;
    return `<div class="cpg-entre${datasDe(q) ? ' on' : ''}" data-q="${q}" role="group" aria-label="Data de ${nome.toLowerCase()}"><b>${nome}<span> de</span></b>${dia(0, 'de')}<b>até</b>${dia(1, 'até')}${bi('tiraDatas', q, 'X', `Tirar as datas de ${nome.toLowerCase()}`)}</div>`;
  }
  // refaz a aba menos os campos de data: assim o calendário aberto e a digitação não se perdem
  function refazEmVolta() {
    const el = raiz(), cima = document.getElementById('cpg-f'); if (!cima.contains(document.activeElement)) cima.innerHTML = filtrosDeCima();
    el.querySelector('.cpg-mes-nome span').textContent = D.rotuloMes(E.mes); el.querySelector('.cpg-cx-t h2').textContent = tituloDaLista(); document.getElementById('cpg-lista').innerHTML = resultado();
    for (const c of el.querySelectorAll('.cpg-entre')) { const q = c.dataset.q; c.classList.toggle('on', !!datasDe(q)); c.querySelectorAll('.cpg-dt').forEach((l, i) => { l.classList.toggle('tem', !!E[q][i]); l.firstChild.textContent = escrita(E[q][i]); }); }
  }
  const pelaMetade = c => (c.value ? c.value < '2000' || c.value > '2100' : c.validity.badInput);
  function mudaData(c) {
    const q = c.dataset.cpd, i = +c.dataset.i, par = [...E[q]]; if (pelaMetade(c) || c.value === par[i]) return;
    par[i] = c.value; Object.assign(E, porDatas(q, par)); refazEmVolta();
  }
  // saiu do campo sem terminar a data: ela não vale e o campo esvazia (a lista espera um instante, para não engolir o clique que tirou a pessoa dali)
  function saiDaData(c) { if (c.isConnected && pelaMetade(c)) { c.value = ''; setTimeout(() => c.isConnected && mudaData(c), 250); } }
  const mexendoNaData = () => E.aba === LANC && !!document.activeElement?.dataset?.cpd && raiz().contains(document.activeElement);
  const diaDoPg = t => (ultimoPg(t) || { data: '' }).data, vale = t => (t.per ? t.per.valor : t.valor);
  const ORDENS = { Vencimento: () => 0, Pagamento: (a, b) => diaDoPg(b).localeCompare(diaDoPg(a)) || vale(b) - vale(a), 'Maior valor': (a, b) => vale(b) - vale(a), Nome: (a, b) => a.quem.localeCompare(b.quem, 'pt-BR') };
  function filtradas(semData = false) {
    const h = hoje(), q = D.norm(E.busca), pago = semData ? null : datasDe('pago'), venc = semData ? null : datasDe('venc');
    // com a data de pagamento, a conta escolhida é a de onde saiu cada pagamento
    const base = pago ? D.pagasEntre(titulos(), pago, E.conta) : (E.filtro === 'Vencidas de antes' ? deAntes() : semData || venc || E.tudo ? titulos() : D.doMes(titulos(), E.mes)).filter(t => !E.conta || t.conta === E.conta);
    return base.filter(t => (!venc || (t.venc >= venc[0] && t.venc <= venc[1])) && D.casa(t, E.filtro, h) && (!E.cat || t.cat === E.cat) && (!q || D.norm([t.quem, t.nome, t.detalhe, t.plano, t.doc, t.id].join(' ')).includes(q)))
      .sort((a, b) => ORDENS[E.ordem](a, b) || a.venc.localeCompare(b.venc) || b.valor - a.valor);
  }
  // procurar vale para o mês (ou as datas) da tela; o que há fora aparece num aviso
  function resultado() {
    const l = filtradas(), pago = datasDe('pago'), venc = datasDe('venc'), tem = new Set(l.map(t => t.idx)), fora = E.busca.trim() && !E.tudo && E.filtro !== 'Vencidas de antes' ? filtradas(true).filter(t => !tem.has(t.idx)).length : 0;
    const n = pago ? D.soma(l, t => t.per.n) : 0, falta = D.soma(l, ab), comVenc = venc ? ' com vencimento ' + textoDatas('venc') : '';
    return `<p class="cpg-resumo">${pago ? `${contas(l.length)} ${l.length === 1 ? 'paga' : 'pagas'} ${textoDatas('pago')}${comVenc && ',' + comVenc}${n > l.length ? ` · ${n} pagamentos` : ''} · Pago <b>${din(D.soma(l, vale))}</b>${falta ? ` · Ainda em aberto <b>${din(falta)}</b>` : ''}`
      : `${contas(l.length)}${E.tudo ? ' em todos os meses' : comVenc} · Em aberto <b>${din(falta)}</b> · Pago <b>${din(D.soma(l, pg))}</b>`}${E.tudo ? ' · ' + elo('soMes', '', 'Só ' + D.rotuloMes(E.mes).toLowerCase()) : fora ? ' · ' + elo('todosMeses', '', `Mais ${fora} em ${pago || venc ? 'outras datas' : 'outros meses'}`) : ''}</p>${tabela(l.slice(0, E.linhas))}${l.length > E.linhas ? `<div class="cpg-centro">${elo('maisLinhas', '', `Mostrar mais (${l.length - E.linhas})`)}</div>` : ''}${E.marcar ? barraMarcadas() : ''}`;
  }
  const marcadas = () => titulos().filter(t => E.marcados.has(String(t.id)));
  function barraMarcadas() {
    const l = marcadas(), n = l.length, abertas = n > 0 && l.every(D.aberta), ixc = l.some(t => t.ixc), b = (v, t, vale, porque, cls = 'cpg-claro') => bt('lote', v, t, cls + ' cpg-mini', vale && !(ixc && v !== 'centro') ? '' : `disabled title="${ixc ? 'Há conta que vem do IXC: corrija lá' : porque}"`);
    return `<div class="cpg-lote" role="region" aria-label="Contas marcadas"><span><b>${n ? contas(n) + (n === 1 ? ' marcada' : ' marcadas') : 'Toque nas contas para marcar'}</b>${n ? `<small>${din(D.soma(l, t => t.aberto || t.valor))}</small>` : ''}</span><div class="cpg-lado">${b('agendar', 'Agendar', abertas && l.every(t => t.aprovada), 'Só contas em aberto')}${b('estornar', 'Estornar', n > 0 && l.every(t => t.quitada), 'Só contas pagas')}${b('cancelar', 'Cancelar', abertas, 'Só contas em aberto')}${centros.pode ? b('centro', 'Centro de custo', n > 0, 'Marque uma conta') : ''}${b('excluir', 'Excluir', n > 0, 'Marque uma conta', 'cpg-claro cpg-perigo')}</div>${bi('selecionar', '', 'X', 'Sair da seleção')}</div>`;
  }
  const tituloDaLista = () => (E.filtro === 'Vencidas de antes' ? 'Vencidas de meses anteriores' : 'Lançamentos');
  function filtrosDeCima() {
    const nomes = [...new Set(titulos().map(t => t.conta))].sort();
    return `${procura('busca', E.busca, 'Nome, plano de contas ou nº')}${sel('filtro', [...Object.keys(D.FILTROS), ...(deAntes().length ? ['Vencidas de antes'] : [])], E.filtro, 'Situação')}${sel('cat', [['', 'Categorias'], ...D.CATEGORIAS], E.cat, 'Categoria')}${sel('conta', [['', 'Contas'], ...nomes], E.conta, 'Conta de saída')}${sel('ordem', Object.keys(ORDENS).map(o => [o, 'Ordem: ' + o.toLowerCase()]), E.ordem, 'Ordem')}${E.busca || E.cat || E.conta || datasDe('venc') || datasDe('pago') || E.filtro !== 'Todas' ? elo('ver', 'Todas', 'Limpar') : ''}`;
  }
  function lancamentos() {
    return caixa(tituloDaLista(), `<div class="cpg-filtros" id="cpg-f">${filtrosDeCima()}</div><div class="cpg-filtros cpg-datas">${caixaDatas('venc')}${caixaDatas('pago')}</div><div id="cpg-lista">${resultado()}</div>`, (podeMudar() ? bt('selecionar', '', ic('ListChecks', 16) + 'Selecionar', 'cpg-claro' + (E.marcar ? ' on' : ''), `aria-pressed="${E.marcar}"`) : '') + bt('csvLista', '', ic('Download', 16) + 'CSV', 'cpg-claro'));
  }

  // ---------- agendamentos ----------
  const ETAPAS = [['A aprovar', 'lar', t => D.aberta(t) && !t.aprovada], ['A agendar', 'azul', t => D.aberta(t) && t.aprovada && !t.agenda], ['Agendadas', 'roxo', t => D.aberta(t) && t.aprovada && !!t.agenda], ['Pagas', 'verde', t => !D.aberta(t)]];
  const daAgenda = () => (E.agPor === 'agenda' ? D.ativas(titulos()).filter(t => D.quando(t).startsWith(E.mes)).sort((a, b) => D.quando(a).localeCompare(D.quando(b))) : doMes()).filter(t => (!E.agConta || t.conta === E.agConta) && (!E.agDia || D.quando(t) === E.agDia));
  function agendamentos() {
    const a = daAgenda(), nomes = [...new Set(titulos().map(t => t.conta))].sort(), etapas = ETAPAS.map((e, i) => [...e, i]).filter((e, i) => i || temPendente()), muda = podeMudar();
    const cartaoAg = (t, i, tom) => `<div class="cpg-ficha" ${muda && i < 3 ? 'draggable="true"' : ''} data-id="${esc(t.id)}">${bt('conta', t.id, `<span class="cpg-ficha-t">${bola(icone(t), tom, 16)}${ic('Ellipsis', 16)}</span><b>${esc(t.quem)}</b><small>${esc(t.detalhe)}</small><strong>${din(i === 3 ? t.pago : t.aberto)}</strong>${i < 3 && t.pago ? `<small>Já pago · ${din(t.pago)}</small>` : ''}<small class="${t.situacao === 'Vencida' ? 'cpg-perigo' : ''}">Vence em ${D.dataBr(t.venc)}</small>${t.agenda && i < 3 ? agendaDa(t, 10) : i === 3 && t.pagamentos.length ? `<small>${t.pagamentos.at(-1).semData ? 'Paga, sem a data' : 'Paga em ' + diaPg(t.pagamentos.at(-1))}</small>` : ''}`, 'cpg-ficha-b')}<div class="cpg-ficha-p">${selo(t.situacao, TOM[t.situacao])}${muda && i === 1 ? `<span class="cpg-lado">${bt('agendar', t.id, 'Agendar', 'cpg-elo')}${bt('pagar', t.id, 'Pagar', 'cpg-elo')}</span>` : muda && i === 2 ? bt('pagar', t.id, 'Pagar', 'cpg-elo') : muda && i === 0 ? bt('aprovar', t.id, 'Aprovar', 'cpg-elo') : `<small>${esc(t.forma)}</small>`}</div></div>`;
    return `<div class="cpg-tit"><div><h2>Agendamentos</h2><small>${muda ? '<span class="cpg-mouse">Arraste um cartão ou use os botões para mudar de etapa. </span>' : ''}Agendar só marca o dia: não manda nada ao banco.</small></div><div class="cpg-lado">${sel('agPor', [['venc', 'Pelo vencimento'], ['agenda', 'Pelo dia agendado']], E.agPor, 'Organizar por')}${sel('agConta', [['', 'Todas as contas'], ...nomes], E.agConta, 'Conta de saída')}${bt('calendario', '', ic('CalendarDays', 17) + (E.agDia ? D.dataBr(E.agDia) : 'Calendário'), 'cpg-claro')}${E.agDia ? elo('agDia', '', 'Limpar') : ''}</div></div>
      <div class="cpg-quadro" style="--n:${etapas.length}">${etapas.map(([nome, tom, f, i]) => { const l = a.filter(f); if (i === 2) l.sort((x, y) => x.agenda.localeCompare(y.agenda)); const mostra = i === 3 && !E.agTodas ? l.slice(-8).reverse() : l;
        return `<section class="cpg-raia cpg-${tom}" data-etapa="${i}"><div class="cpg-raia-t"><h3>${nome}</h3>${selo(l.length, tom)}<b>${din(D.soma(l, i === 3 ? pg : ab))}</b></div>${mostra.map(t => cartaoAg(t, i, tom)).join('') || vazio('Nenhuma conta aqui.')}${l.length > mostra.length ? elo('agTodas', '', `Ver as ${l.length}`) : ''}</section>`; }).join('')}</div>`;
  }

  // ---------- kpis ----------
  function kpis() {
    const h = hoje(), l = doMes(), k = D.indicadores(l, h), de = D.dataBr(h).slice(0, 5), at = D.dataBr(D.somar(h, 6)).slice(0, 5);
    const q = [['Pagas no prazo', D.pct(k.emDia, k.pagas), `${k.emDia} de ${contas(k.pagas)} pagas até o vencimento`, 'Pagas'], ['Saldo vencido', D.pct(k.vencido, k.aberto), `${din(k.vencido)} de ${din(k.aberto)} em aberto`, 'Vencidas'], ['Já agendado', D.pct(k.agendado, k.aberto), `${din(k.agendado)} com dia marcado, do que está em aberto`, 'Agendadas'],
      ['Quanto já foi pago', D.pct(k.pago, k.total), `${din(k.pago)} de ${din(k.total)} do mês`, 'Com pagamento'], ['Atraso médio', k.nVencidas ? k.atraso.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' dias' : '—', k.nVencidas ? `Média das ${contas(k.nVencidas)} vencidas` : 'Nenhuma conta vencida neste mês', 'Vencidas'], ['Hoje e próximos 6 dias', din(k.proximos), `${contas(k.nProximos)} com vencimento de ${de} a ${at}, neste mês`, 'Próximos 7 dias']];
    const o = l.filter(D.aberta), fx = D.FAIXAS.map((nome, i) => { const s = o.filter(t => D.faixaDe(t, h) === i); return { nome: nome, itens: s, valor: D.soma(s, ab) }; }), mx = Math.max(1, ...fx.map(f => f.valor));
    return `<div class="cpg-g3">${q.map(([t, v, s, f]) => bt('ver', f, `<h3>${t}</h3><strong>${v}</strong><small>${s}</small>`, 'cpg-kpi')).join('')}</div>${caixa('Saldo por tempo de atraso', `<div class="cpg-faixas">${fx.map((f, i) => abreLista(f.nome, f.itens, `<span>${f.nome} <small>${contas(f.itens.length)}</small></span><b>${din(f.valor)}</b><em><i style="width:${f.valor / mx * 100}%;background:${i ? '#d9536c' : 'var(--cpg-p)'}"></i></em>`, 'cpg-barra')).join('')}</div>`)}`;
  }

  // ---------- bi ----------
  const LENTES = ['Despesas', 'Quem recebe', 'Vencimentos', 'Pagamentos', 'Projeção'], MEDIDAS = [['valor', 'Despesa total'], ['aberto', 'Em aberto'], ['pago', 'Valor pago']];
  const faixa = () => D.intervalo(E.mes, E.modo, E.datas), faixaAntes = () => D.anterior(faixa(), E.modo, E.anoAntes), textoFaixa = r => D.dataBr(r[0]) + ' a ' + D.dataBr(r[1]);
  const medida = (t, v, s, itens, i, tom) => abreLista(t, itens, `<span class="cpg-cart-t">${bola(i, tom)}${t}</span><strong>${v}</strong><small>${s}</small>`, 'cpg-med');
  function periodo() {
    const n = Object.keys(E.cortes).length;
    return `<div class="cpg-lado">${sel('modo', D.PERIODOS.map((p, i) => [i, p]), E.modo, 'Período')}${E.modo === 5 ? bi('datas', '', 'CalendarRange', 'Mudar as datas', 'cpg-claro') : ''}${bt('filtros', '', ic('SlidersHorizontal', 16) + 'Filtros' + (n ? ` (${n})` : ''), 'cpg-claro')}</div>`;
  }
  function condicoes(base, comparaCom) {
    return `<div class="cpg-cond"><span>${ic('CalendarDays', 16)}${base} · ${textoFaixa(faixa())}</span>${Object.entries(E.cortes).map(([k, v]) => bt('tiraCorte', k, esc(v) + ic('X', 13), 'cpg-corte')).join('')}${Object.keys(E.cortes).length || E.modo ? elo('limpaBi', '', 'Limpar') : ''}${comparaCom ? `<span class="cpg-compara">Comparar com ${sel('anoAntes', [['', 'Período anterior'], ['1', 'Mesmo período do ano passado']], E.anoAntes ? '1' : '', 'Comparar com')}<small>${textoFaixa(faixaAntes())}</small></span>` : ''}</div>`;
  }
  function historico(cx) {
    const ms = Array.from({ length: E.historico }, (_, i) => D.mesMais(E.mes, i + 1 - E.historico));
    const q = ms.map(m => { const l = D.recorte(titulos(), [m + '-01', D.fimDoMes(m)], cx ? 'baixa' : 'venc', E.cortes); return { nome: D.mesCurto(m + '-01'), itens: l, valor: D.soma(l), baixo: cx ? D.soma(l.filter(x => x.data <= x.venc)) : D.soma(l, pg) }; });
    return caixa(cx ? 'Pagamentos por mês' : 'Evolução das despesas', colunas(q, cx ? ['No prazo', 'Em atraso'] : ['Pago', 'Em aberto']) + nota(`Meses completos até ${D.rotuloMes(E.mes).toLowerCase()} · ${cx ? 'Pelo dia do pagamento' : 'Pelo vencimento'}`), sel('historico', [[6, '6 meses'], [12, '12 meses']], E.historico, 'Quantos meses'));
  }
  function comparativo(a, antes, chave, abc) {
    const l = D.comparar(a, antes, chave); if (!l.length) return '';
    const cab = [D.CAMPOS[chave], 'Qtd.', 'Agora', 'Antes', 'Variação', 'Parte do total', ...(abc ? ['Acumulado', 'Classe'] : [])];
    return caixa(abc ? 'Curva ABC de quem recebe' : 'Comparação por ' + D.CAMPOS[chave].toLowerCase(), nota((E.anoAntes ? 'Contra o mesmo período do ano passado: ' : 'Contra o período anterior: ') + textoFaixa(faixaAntes()) + (abc ? '. Classe A soma 80% dos gastos, B vai até 95% e C é o resto.' : '')) + `<div class="cpg-rola"><table class="cpg-tab cpg-rel"><thead><tr>${cab.map((c, i) => `<th class="${i && i < 7 ? 'n' : ''}">${c}</th>`).join('')}</tr></thead><tbody>${l.slice(0, 40).map(g =>
      `<tr><td>${abreLista(g.nome, g.itens, esc(g.nome), 'cpg-elo')}</td><td class="n">${g.itens.length}</td><td class="n">${din(g.valor)}</td><td class="n">${abreLista(g.nome + ' · antes', g.antes, din(g.valorAntes), g.antes.length ? 'cpg-elo' : '')}</td><td class="n">${D.variacao(g.valor, g.valorAntes)}</td><td class="n">${g.parte}</td>${abc ? `<td class="n">${g.acumulado}</td><td>${selo(g.classe, { A: 'roxo', B: 'azul', C: 'verde' }[g.classe])}</td>` : ''}</tr>`).join('')}</tbody></table></div>`, bt('csvComp', guarda(cab, l.map(g => [g.nome, g.itens.length, D.semRS(g.valor), D.semRS(g.valorAntes), D.variacao(g.valor, g.valorAntes), g.parte, ...(abc ? [g.acumulado, g.classe] : [])])), ic('Download', 16) + 'CSV', 'cpg-claro'));
  }
  function bi_() {
    const cab = `<div class="cpg-tit">${segmentos('lente', LENTES, E.lente)}${E.lente === 4 ? `<div class="cpg-lado">${sel('dias', [[7, '7 dias'], [15, '15 dias'], [30, '30 dias'], [60, '60 dias']], E.dias, 'Quantos dias')}${sel('porAgenda', [['1', 'Pelo dia agendado'], ['', 'Pelo vencimento']], E.porAgenda ? '1' : '', 'Data usada')}</div>` : periodo()}</div>`;
    if (E.lente === 4) return cab + projecao();
    const h = hoje(), cx = E.lente === 3, base = cx ? 'baixa' : 'venc', T = titulos(), a = D.recorte(T, faixa(), base, E.cortes), p = D.recorte(T, faixaAntes(), base, E.cortes), o = cx ? [] : a.filter(D.aberta), v = o.filter(t => t.venc < h), tot = D.soma(a), ant = D.soma(p), dizVar = ant ? D.variacao(tot, ant) + (E.anoAntes ? ' em um ano' : ' contra o período anterior') : 'Sem período anterior para comparar';
    let m = '', meio = '', fim = '';
    if (E.lente === 0) {
      const f = { valor: t => t.valor, aberto: ab, pago: pg }[E.medida], por = D.grupos(a, E.agrupa, f), mud = D.comparar(a, p, 'cat').map(g => ({ ...g, d: g.valor - g.valorAntes })).sort((x, y) => Math.abs(y.d) - Math.abs(x.d))[0];
      m = medida('Despesas', din(tot), dizVar, a, 'Wallet', 'roxo') + medida('Valor pago', din(D.soma(a, pg)), D.pct(D.soma(a, pg), tot) + ' do total', a.filter(pg), 'CircleCheck', 'verde') + medida('Em aberto', din(D.soma(o, ab)), contas(o.length), o, 'Clock3', 'lar') + medida('Em atraso', din(D.soma(v, ab)), contas(v.length), v, 'CircleAlert', 'verm');
      meio = `<div class="cpg-g2">${historico(false)}${caixa('Composição', rosca(por, 'Total'), sel('agrupa', [['cat', 'Categoria'], ['plano', 'Plano de contas'], ['quem', 'Quem recebe'], ['conta', 'Conta de saída']], E.agrupa, 'Agrupar por') + sel('medida', MEDIDAS, E.medida, 'Valor'))}</div>${mud && ant && tot && mud.d ? `<div class="cpg-aviso">${ic('Lightbulb', 22)}<span><b>${esc(mud.nome)}</b> teve a maior mudança: ${mud.d > 0 ? 'subiu' : 'caiu'} ${din(Math.abs(mud.d))}, de ${din(mud.valorAntes)} para ${din(mud.valor)}.</span></div>` : ''}<div class="cpg-g2">${caixa('Quem mais recebeu', barras(D.grupos(a, 'quem', f)), elo('relatorio', 12, 'Relatório'))}${caixa('Plano de contas', barras(D.grupos(a, 'plano', f), 6, true), elo('relatorio', 11, 'Relatório'))}</div>`;
      fim = comparativo(a, p, 'cat');
    } else if (E.lente === 1) {
      const g = D.grupos(a, 'quem'), tres = g.slice(0, 3), antes = new Set(p.map(x => x.chaveQuem)), novos = a.filter(x => !antes.has(x.chaveQuem)), cl = { A: [], B: [], C: [] }; D.comparar(a, [], 'quem').forEach(x => cl[x.classe]?.push(...x.itens));
      m = medida('Quem recebeu', g.length, contas(a.length) + ' no período', a, 'Building2', 'roxo') + medida('Os três maiores', D.pct(D.soma(tres), tot), din(D.soma(tres)), tres.flatMap(x => x.itens), 'ChartPie', 'azul') + medida('Média de cada um', din(g.length ? Math.round(tot / g.length) : 0), 'No período escolhido', a, 'Calculator', 'verde') + medida('Novos no período', new Set(novos.map(x => x.chaveQuem)).size, din(D.soma(novos)), novos, 'Users', 'lar');
      meio = `<div class="cpg-g2">${caixa('Maiores despesas', barras(g, 8), elo('relatorio', 12, 'Relatório'))}${caixa('Concentração', rosca(Object.entries(cl).map(([k, itens]) => ({ nome: 'Classe ' + k, itens, valor: D.soma(itens) })), 'Despesas'))}</div>`; fim = comparativo(a, p, 'quem', true);
    } else if (E.lente === 2) {
      const prox = o.filter(t => D.casa(t, 'Próximos 7 dias', h)), sem = o.filter(t => !t.agenda), nomes = ['Vencido', 'Hoje', '1 a 7 d', '8 a 15 d', '16 a 30 d', '31 d ou +'], cai = t => { const d = D.dif(t.venc, h); return d < 0 ? 0 : !d ? 1 : d <= 7 ? 2 : d <= 15 ? 3 : d <= 30 ? 4 : 5; };
      m = medida('Saldo vencido', din(D.soma(v, ab)), contas(v.length) + ' em atraso', v, 'CircleAlert', 'verm') + medida('Próximos 7 dias', din(D.soma(prox, ab)), 'Conta com hoje', prox, 'CalendarDays', 'azul') + medida('Sem agendamento', din(D.soma(sem, ab)), contas(sem.length), sem, 'CalendarClock', 'lar') + medida('Pagas em parte', din(D.soma(o.filter(pg), ab)), 'O que ainda falta delas', o.filter(pg), 'ListChecks', 'roxo');
      const q = nomes.map((nome, i) => { const s = o.filter(t => cai(t) === i); return { nome, itens: s, valor: D.soma(s, ab), baixo: D.soma(s.filter(t => t.agenda), ab) }; });
      meio = `<div class="cpg-g2">${caixa('Vencimentos e agenda', colunas(q, ['Agendado', 'Sem agenda']), elo('relatorio', 2, 'Relatório'))}${caixa('Saldo por situação', rosca(D.grupos(o, 'situacao', ab), 'Em aberto'))}</div><div class="cpg-g2">${caixa('Dias que mais pesam', barras(D.grupos(o, 'venc', ab).map(g => ({ ...g, nome: D.dataBr(g.nome) }))), elo('relatorio', 13, 'Relatório'))}${caixa('Tempo de atraso', barras(D.grupos(v, t => D.FAIXAS[D.faixaDe(t, h)], ab), 6, true), elo('relatorio', 14, 'Relatório'))}</div>`;
      fim = caixa('Por ordem de vencimento', tabela(o.slice(0, 10), true), elo('relatorio', 2, 'Relatório'));
    } else {
      const noP = a.filter(x => x.data <= x.venc), at = a.filter(x => x.data > x.venc);
      m = medida('Total pago', din(tot), dizVar, a, 'Banknote', 'verde') + medida('Pagamentos', a.length, `de ${contas(new Set(a.map(x => x.titulo)).size)}`, a, 'ListChecks', 'roxo') + medida('No prazo', D.pct(noP.length, a.length), `${noP.length} de ${a.length} pagamentos`, noP, 'CircleCheck', 'azul') + medida('Pago em atraso', din(D.soma(at)), `${at.length} pagamentos depois do prazo`, at, 'Clock3', 'lar');
      meio = `<div class="cpg-g2">${historico(true)}${caixa('Conta de saída', rosca(D.grupos(a, 'conta'), 'Pago'), elo('relatorio', 8, 'Relatório'))}</div>`; fim = comparativo(a, p, 'conta');
    }
    return `${cab}${condicoes(cx ? 'Pelo dia do pagamento' : 'Pelo vencimento', E.lente !== 2)}<div class="cpg-g4">${m}</div>${meio}${fim}`;
  }

  // ---------- projeção do caixa ----------
  function saldoDasContas() { try { return gdBancos().reduce((s, _, i) => s + D.cent(calcSaldoConta(i)), 0); } catch (e) { return 0; } }
  function aReceber() {
    const h = hoje(), ate = D.somar(h, 59), m = new Map();
    for (const l of _cache.sf_lancamentos || []) if (l.status === 'A Receber' && !l.cancelado && l.aReceber > 0 && l.data >= h && l.data <= ate) m.set(l.data, (m.get(l.data) || 0) + D.cent(l.aReceber));
    return [...m].sort().map(([data, valor]) => ({ data, valor }));
  }
  const cenario = () => (E.cenario ? { ...E.cenario, entradas: [...(E.cenario.receber ? aReceber() : []), ...E.cenario.extras] } : null);
  let proj = null;
  function linhaDaProjecao(c) {
    const sim = !!c.cenario, v = c.pontos.map(p => (sim ? p.saldo : p.acumulado)), dois = sim && c.entradas ? c.pontos.map(p => p.outro) : [], tudo = [...v, ...dois, sim ? c.cenario.reserva : 0, 0], passo = degrau(Math.max(...tudo) - Math.min(...tudo)), chao = Math.floor(Math.min(...tudo) / passo) * passo, teto = Math.max(passo, Math.ceil(Math.max(...tudo) / passo) * passo), X = i => 100 * i / (v.length - 1), Y = n => 100 * (teto - n) / (teto - chao), risco = l => l.map((n, i) => (i ? 'L' : 'M') + X(i) + ' ' + Y(n)).join(' ');
    const nm = Math.min(v.length, v.length < 9 ? 8 : 6) - 1, marcas = new Set(Array.from({ length: nm + 1 }, (_, i) => Math.round((v.length - 1) * i / nm))), nomes = c.comEntradas ? ['Com as entradas', 'Sem as entradas'] : ['Sem as entradas', 'Com as entradas'];
    let grade = ''; for (let n = chao; n <= teto; n += passo) grade += `<u style="top:${Y(n)}%"><span>${val(eixo(n))}</span></u>`;
    return `<div class="cpg-chave cpg-linhas"><span>${sim ? (dois.length ? nomes[0] : 'Saldo no fim do dia') : 'Saídas somadas'}</span>${dois.length ? `<span>${nomes[1]}</span>` : ''}${sim && c.cenario.reserva ? `<span class="cpg-res">Reserva de ${din(c.cenario.reserva)}</span>` : ''}</div><div class="cpg-linha cpg-alta">${grade}<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d="${risco(v)} L100 ${Y(0)} L0 ${Y(0)}Z" fill="#665bf6" fill-opacity=".13"/>${dois.length ? `<path d="${risco(dois)}" fill="none" stroke="#20b5a3" stroke-dasharray="6 4" stroke-width="2.2" vector-effect="non-scaling-stroke"/>` : ''}<path d="${risco(v)}" fill="none" stroke="#6a5ff0" stroke-width="2.8" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>${sim && c.cenario.reserva ? `<path d="M0 ${Y(c.cenario.reserva)}H100" stroke="#d57b18" stroke-dasharray="5 4" stroke-width="1.6" vector-effect="non-scaling-stroke"/>` : ''}</svg>
      ${c.pontos.map((p, i) => bt('projDia', p.data, `<i style="top:${Y(v[i])}%;${!p.saida && !p.previsto && v.length > 15 ? 'opacity:0' : ''}"></i><span class="cpg-dica ${i < v.length * .31 ? 'ini' : i > v.length * .7 ? 'fim' : ''}"><b>${D.dataBr(p.data)}</b>Saídas ${din(p.saida)}<br>${sim ? 'Saldo ' + din(p.saldo) : 'Somado ' + din(p.acumulado)}</span>`, `cpg-ponto ${p.data === E.projDia ? 'on' : ''} ${sim && p.saldo < c.cenario.reserva ? 'baixo' : ''}`, `style="left:${X(i)}%;width:${100 / v.length}%" aria-label="Dia ${D.dataBr(p.data)}"`) + (marcas.has(i) ? `<span class="cpg-tique" style="left:${X(i)}%">${D.dataBr(p.data).slice(0, 5)}</span>` : '')).join('')}</div>`;
  }
  function diaDaProjecao(p) {
    return `<div class="cpg-dia-t"><h3>${D.dataBr(p.data)} · ${contas(p.itens.length)}</h3><b>${din(p.saida)}</b></div>${proj.cenario ? `<p class="cpg-nota">Entradas previstas ${din(p.previsto)} · Saldo no fim do dia <b class="${p.saldo < 0 ? 'cpg-perigo' : ''}">${din(p.saldo)}</b></p>` : ''}<div class="cpg-dia-l">${p.itens.map(t => bt('conta', t.id, `${bola(icone(t), t.situacao === 'Vencida' ? 'verm' : 'roxo', 16)}<span>${esc(t.quem)}<small>${t.agenda && E.porAgenda ? 'Agendada para ' + D.dataBr(t.agenda) : 'Vence em ' + D.dataBr(t.venc)}</small></span><b>${din(t.aberto)}</b>`, 'cpg-item')).join('') || vazio('Nenhum pagamento neste dia.')}</div>`;
  }
  function projecao() {
    const c = proj = D.projecao(titulos(), { hoje: hoje(), dias: E.dias, porAgenda: E.porAgenda, cenario: cenario(), comEntradas: E.comEntradas }), dia = c.pontos.find(p => p.data === E.projDia) || c.abaixo || c.maior; E.projDia = dia.data;
    const sim = c.cenario, diz = sim ? (c.abaixo ? `O saldo fica abaixo da reserva a partir de <b>${D.dataBr(c.abaixo.data)}</b>. No pior dia, faltam <b>${din(c.falta)}</b>.` : `O saldo cobre a reserva todos os dias. A menor folga é de <b>${din(c.pior.saldo - sim.reserva)}</b>, em ${D.dataBr(c.pior.data)}.`) : 'Use o saldo das contas e o que há a receber para ver em que dia pode faltar dinheiro.';
    return `<div class="cpg-cond"><span>${ic('CalendarDays', 16)}${textoFaixa([c.de, c.ate])} · Todas as contas em aberto</span></div>
      <div class="cpg-g4">${medida('Saídas previstas', din(c.saida), contas(c.itens.length), c.itens, 'Wallet', 'roxo')}${medida('Sem agendamento', din(D.soma(c.semAgenda, ab)), contas(c.semAgenda.length), c.semAgenda, 'CalendarClock', 'lar')}${sim ? `<div class="cpg-med"><span class="cpg-cart-t">${bola('Banknote', c.final < 0 ? 'verm' : 'verde')}Saldo no fim</span><strong>${din(c.final)}</strong><small>Entradas ${c.comEntradas ? 'de ' + din(c.entradas) : 'fora da conta'}</small></div><div class="cpg-med"><span class="cpg-cart-t">${bola('ShieldCheck', c.abaixo ? 'verm' : 'verde')}Menor saldo</span><strong>${din(c.pior.saldo)}</strong><small>Em ${D.dataBr(c.pior.data)}</small></div>` : medida('Já vencidas', din(D.soma(c.vencidas, ab)), contas(c.vencidas.length), c.vencidas, 'CircleAlert', 'verm') + medida('Dia mais pesado', din(c.maior.saida), D.dataBr(c.maior.data), c.maior.itens, 'ChartColumn', 'azul')}</div>
      <div class="cpg-aviso ${sim && c.abaixo ? 'cpg-falta' : ''}">${ic(sim && c.abaixo ? 'TriangleAlert' : 'Calculator', 22)}<span>${diz}${sim ? `<small>Saldo de hoje ${din(sim.saldo)} · Reserva ${din(sim.reserva)}${sim.receber ? ' · Contas a receber em aberto incluídas' : ''}</small>` : ''}</span><div class="cpg-lado">${sim && c.entradas ? bt('comEntradas', '', c.comEntradas ? 'Ver sem as entradas' : 'Ver com as entradas', 'cpg-claro') : ''}${bt('simular', '', ic('Calculator', 17) + (sim ? 'Mudar' : 'Simular saldo'), 'cpg-forte')}</div></div>
      <div class="cpg-g2 cpg-gproj">${caixa(sim ? 'Saldo previsto' : 'Saídas somadas', linhaDaProjecao(c) + nota('Toque em um ponto para ver as contas do dia.'))}<article class="cpg-cx cpg-dia" id="cpg-dia" aria-live="polite">${diaDaProjecao(dia)}</article></div>
      ${nota((E.porAgenda ? 'Vale o dia agendado e, sem ele, o vencimento.' : 'Vale o vencimento, mesmo com agendamento.') + ' O que já venceu entra no primeiro dia.')}
      ${caixa('Dias com movimento', `<div class="cpg-rola"><table class="cpg-tab cpg-rel cpg-dias"><thead><tr><th>Dia</th><th class="n">Contas</th><th class="n">Saídas</th><th class="n">Somado</th>${sim ? '<th class="n">Entradas</th><th class="n">Saldo</th>' : ''}</tr></thead><tbody>${c.pontos.filter(p => p.itens.length || p.previsto).map(p => `<tr><td>${abreLista(D.dataBr(p.data), p.itens, D.dataBr(p.data), p.itens.length ? 'cpg-elo' : '')}</td><td class="n">${p.itens.length}</td><td class="n">${din(p.saida)}</td><td class="n">${din(p.acumulado)}</td>${sim ? `<td class="n">${din(p.entrada)}</td><td class="n"><b class="${p.saldo < sim.reserva ? 'cpg-perigo' : ''}">${din(p.saldo)}</b></td>` : ''}</tr>`).join('')}</tbody></table></div>`, bt('xlsProj', '', ic('FileSpreadsheet', 16) + 'Excel', 'cpg-claro'))}`;
  }

  // ---------- relatórios ----------
  let rel = null;
  const GRAFICOS = { cat: 'Categoria', plano: 'Plano de contas', quem: 'Quem recebe', conta: 'Conta de saída', situacao: 'Situação' };
  function montaRel() {
    rel = D.relatorio(E.rel, { titulos: titulos(), faixa: faixa(), faixaAntes: faixaAntes(), cortes: E.cortes, busca: E.relBusca, hoje: hoje() });
    if (E.relCol >= 0) rel.linhas = D.ordenar(rel.linhas, E.relCol, E.relDesce, rel.cab[E.relCol]);
    rel.cols = rel.cab.map((_, i) => i).filter(i => !(E.relFora[E.rel] || []).includes(i));
    return rel;
  }
  const mostra = (v, t) => (v === '' || v == null ? '—' : t === 'm' ? din(v) : t === 'd' ? D.dataBr(v) : esc(v));
  function relTabela() {
    const { cab, tipos, linhas, cols, rodape, grupo } = rel, n = linhas.length; if (!n) return vazio('Nada neste período. Mude as datas ou os filtros.', 'Search');
    E.relPag = Math.min(E.relPag, Math.floor((n - 1) / E.relTam)); const i0 = E.relPag * E.relTam, i1 = Math.min(n, i0 + E.relTam), cl = i => ('mn'.includes(tipos[i]) || cab[i] === 'Variação' || cab[i] === 'Parte do total' ? 'n' : '');
    return `<div class="cpg-rola cpg-alto"><table class="cpg-tab cpg-rel"><thead><tr>${cols.map(i => `<th class="${cl(i)}">${bt('relOrdena', i, cab[i] + (i === E.relCol ? (E.relDesce ? ' ↓' : ' ↑') : ''), 'cpg-ord')}</th>`).join('')}</tr></thead><tbody>${linhas.slice(i0, i1).map(l => `<tr>${cols.map(i => { const t = mostra(l.v[i], tipos[i]); return `<td class="${cl(i)}">${i === 0 && l.itens.length ? (grupo ? abreLista(tipos[0] === 'd' ? D.dataBr(l.v[0]) : l.v[0], l.itens, t, 'cpg-elo') : bt('conta', l.itens[0].id, t, 'cpg-elo')) : cab[i] === 'Situação' ? selo(l.v[i], TOM[l.v[i]]) : t}</td>`; }).join('')}</tr>`).join('')}</tbody><tfoot><tr>${cols.map(i => `<td class="${cl(i)}">${rodape[i] === '' || rodape[i] == null ? '' : mostra(rodape[i], i ? tipos[i] : 's')}</td>`).join('')}</tr></tfoot></table></div>
      <div class="cpg-pag"><span>${i0 + 1} a ${i1} de ${n} · O total soma todas as páginas</span><div class="cpg-lado">${sel('relTam', [10, 15, 30, 50], E.relTam, 'Linhas por página')}${bt('relPag', -1, ic('ChevronLeft'), 'cpg-bi', `aria-label="Página anterior" ${E.relPag ? '' : 'disabled'}`)}${bt('relPag', 1, ic('ChevronRight'), 'cpg-bi', `aria-label="Próxima página" ${i1 < n ? '' : 'disabled'}`)}</div></div>`;
  }
  function relCorpo() {
    const r = montaRel(), f = r.saldo ? ab : x => x.valor, comp = r.grupo === 'comparar', q = comp ? [['Agora', din(r.total)], ['Antes', din(D.soma(r.antes))], ['Diferença', din(r.total - D.soma(r.antes))], ['Variação', D.variacao(r.total, D.soma(r.antes))]] : r.cx ? [['Pago', din(r.pago)], ['Pagamentos', r.itens.length], ['Quem recebeu', new Set(r.itens.map(x => x.chaveQuem)).size], ['Depois do prazo', din(D.soma(r.itens.filter(x => x.data > x.venc)))]] : [['Contas', r.itens.length], ['Valor', din(r.total)], ['Pago', din(r.pago)], ['Em aberto', din(r.aberto)]];
    const outro = r.cx ? caixa('Prazo dos pagamentos', rosca(D.grupos(r.itens, x => (x.data <= x.venc ? 'No prazo' : 'Em atraso')), 'Pago')) : r.saldo ? caixa('Agendamento', rosca(D.grupos(r.itens, t => (t.agenda ? 'Agendado' : 'Sem agenda'), ab), 'Em aberto')) : caixa('Pago e em aberto', rosca([{ nome: 'Pago', itens: r.itens.filter(pg), valor: r.pago }, { nome: 'Em aberto', itens: r.itens.filter(D.aberta), valor: r.aberto }], 'Total'));
    return `<article class="cpg-cx cpg-numeros">${q.map(([t, v]) => `<div><small>${t}</small><b>${v}</b></div>`).join('')}</article>${r.itens.length ? `<div class="cpg-g2">${caixa(r.saldo ? 'Em aberto' : r.cx ? 'Pagamentos' : 'Despesas', barras(D.grupos(r.itens, E.relGraf, f), 5, true), sel('relGraf', Object.entries(GRAFICOS), E.relGraf, 'Ver por'))}${outro}</div>` : ''}${caixa('Detalhes', relTabela(), bt('relColunas', '', ic('Settings2', 16) + 'Colunas', 'cpg-claro') + bt('relCsv', '', ic('Download', 16) + 'CSV', 'cpg-claro') + bt('relXls', '', ic('FileSpreadsheet', 16) + 'Excel', 'cpg-claro') + bt('relPdf', '', ic('Printer', 16) + 'PDF', 'cpg-claro'), 'cpg-det')}`;
  }
  function relatorios() {
    const r = D.CATALOGO[E.rel], base = { baixa: 'Pelo dia do pagamento', agenda: 'Pelo dia agendado', venc: 'Pelo vencimento' }[r.base];
    return `<div class="cpg-tit"><div class="cpg-lado">${bt('catalogo', '', ic('FolderOpen', 17) + `Todos os ${D.CATALOGO.length}`, 'cpg-forte')}${sel('rel', D.CATALOGO.map((c, i) => [i, c.nome]), E.rel, 'Relatório')}${bt('meus', '', ic('ListChecks', 17) + 'Meus relatórios', 'cpg-claro')}</div>${periodo()}</div>${condicoes(base, r.grupo === 'comparar')}
      <div class="cpg-tit"><div><h2>${r.nome}</h2><small>${r.texto}</small></div>${procura('relBusca', E.relBusca, 'Nome, plano de contas ou documento')}</div><div id="cpg-rel" class="cpg-corpo">${relCorpo()}</div>`;
  }

  // ---------- auditoria ----------
  const EVENTOS = { criacao: ['Criação', 'roxo'], criacao_recorrente: ['Criação em série', 'roxo'], criacao_parcelada: ['Criação em parcelas', 'roxo'], alteracao: ['Edição', 'azul'], agendamento: ['Agendamento', 'roxo'], desagendamento: ['Agenda retirada', 'cinza'], aprovacao: ['Aprovação', 'verde'], pagamento: ['Pagamento', 'verde'], pagamento_parcial: ['Pagamento em parte', 'verde'], estorno: ['Estorno', 'verm'], estorno_baixa_parcial: ['Estorno de parte', 'verm'], cancelamento: ['Cancelamento', 'verm'], exclusao: ['Exclusão', 'verm'], centro_custo: ['Centro de custo', 'azul'] };
  const DESFAZ = ['estorno', 'estorno_baixa_parcial', 'cancelamento', 'exclusao'], ESCOPOS = ['Todas', 'Em aberto', 'Pagas', 'Estornos e cancelamentos'];
  let aud = { mes: '', linhas: null, erro: '' };
  async function buscaAuditoria(mes) {
    aud = { mes, linhas: null, erro: '' };
    try {
      const { data, error } = await sbClient.from('auditoria').select('id,usuario_nome,usuario_email,acao,modulo,registro_tabela,registro_id,detalhe,created_at').in('modulo', ['Contas a Pagar', 'Livro Diário']).in('registro_tabela', ['lancamentos', 'centros_regras', 'centros_areas', 'centros_projetos'])
        .gte('created_at', mes + '-01T00:00:00-03:00').lt('created_at', D.mesMais(mes, 1) + '-01T00:00:00-03:00').order('created_at', { ascending: false }).limit(1000);
      if (error) throw error; if (aud.mes !== mes) return;
      const meus = new Map(); for (const t of titulos()) { meus.set(String(t.id), t); for (const p of t.pagamentos) meus.set(String(p.id), t); }
      // o Livro Diário também guarda o que é a receber: daqui só entra o que é conta a pagar
      aud.linhas = (data || []).map(l => (l.registro_tabela && l.registro_tabela !== 'lancamentos' ? { ...l, registro_id: null } : l)).filter(l => l.modulo === 'Contas a Pagar' || meus.has(String(l.registro_id))).map(l => ({ ...l, titulo: meus.get(String(l.registro_id)) || null, texto: String(l.detalhe || '').replace(/<[^>]*>/g, ''), quando: new Date(l.created_at) }));
    } catch (e) { if (aud.mes === mes) aud.erro = 'Não deu para ler o histórico agora.'; }
    if (E.aba === AUD && aud.mes === mes) desenhar();
  }
  const horaBr = d => d.toLocaleString('pt-BR', { timeZone: 'America/Fortaleza', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(',', ' ·');
  const noEscopo = (l, i) => [true, l.titulo && D.aberta(l.titulo), l.titulo && !D.aberta(l.titulo) && !l.titulo.cancelada, DESFAZ.includes(l.acao)][i];
  const audFiltra = () => { const q = D.norm(E.audBusca); return aud.linhas.filter(l => noEscopo(l, E.audEscopo) && (!E.audTipo || l.acao === E.audTipo) && (!q || D.norm([l.titulo?.quem, l.registro_id, l.texto, l.usuario_nome, l.usuario_email].join(' ')).includes(q))); };
  function audTabela() {
    const l = audFiltra(); if (!l.length) return vazio('Nenhum registro com esses filtros.', 'History');
    return `<div class="cpg-rola"><table class="cpg-tab cpg-aud"><thead><tr><th>Quando</th><th>Quem fez</th><th>Conta</th><th>O que foi</th><th>Detalhe</th></tr></thead><tbody>${l.slice(0, 300).map(x => `<tr><td class="c-hora">${horaBr(x.quando)}</td><td class="c-pessoa">${esc(x.usuario_nome || x.usuario_email || 'Sistema')}</td><td class="c-conta">${x.titulo ? bt('conta', x.titulo.id, `#${esc(x.registro_id)} · ${esc(x.titulo.quem)}`, 'cpg-elo') : x.registro_id ? '#' + esc(x.registro_id) : ''}</td><td class="c-ev">${selo(...(EVENTOS[x.acao] || [x.acao, 'cinza']))}</td><td class="cpg-largo">${val(esc(x.texto))}</td></tr>`).join('')}</tbody></table></div>${l.length > 300 ? nota(`Mostrando os 300 mais recentes de ${l.length}. Use a busca ou o CSV para ver o resto.`) : ''}`;
  }
  function auditoria() {
    if (aud.mes !== E.mes) buscaAuditoria(E.mes);
    if (aud.erro) return caixa('Histórico das contas', vazio(aud.erro, 'TriangleAlert') + `<div class="cpg-centro">${bt('audDeNovo', '', 'Tentar de novo', 'cpg-claro')}</div>`);
    if (!aud.linhas) return caixa('Histórico das contas', '<div class="cpg-vazio"><span>Lendo o histórico…</span></div>');
    const n = i => (i === 1 || i === 2 ? new Set(aud.linhas.filter(l => noEscopo(l, i)).map(l => l.titulo.id)).size : aud.linhas.filter(l => noEscopo(l, i)).length), c = [['Registros do mês', 'History', 'roxo'], ['Contas em aberto', 'Clock3', 'lar'], ['Contas pagas', 'CircleCheck', 'verde'], ['Estornos e cancelamentos', 'Undo2', 'verm']];
    return `<div class="cpg-g4">${c.map(([t, i, tom], k) => bt('audEscopo', k, `${bola(i, tom, 20)}<span><small>${t}</small><b>${n(k)}</b></span>`, 'cpg-conta-n')).join('')}</div>${caixa('Histórico das contas', `<div class="cpg-filtros">${segmentos('audEscopo', ESCOPOS, E.audEscopo)}${procura('audBusca', E.audBusca, 'Conta, pessoa ou nº')}${sel('audTipo', [['', 'Tudo o que foi feito'], ...[...new Set(aud.linhas.map(l => l.acao))].map(a => [a, (EVENTOS[a] || [a])[0]])], E.audTipo, 'O que foi feito')}</div><div id="cpg-aud">${audTabela()}</div>`, bt('audCsv', '', ic('Download', 16) + 'CSV', 'cpg-claro'))}`;
  }

  // ---------- janelas ----------
  let jan = null;
  const avisa = (t, erro) => (typeof showToast === 'function' ? showToast(t, !!erro) : null);
  const fechar = () => { if (jan && jan.open) jan.close(); };
  function janela(titulo, corpo, larga) {
    if (!jan) {
      jan = document.createElement('dialog'); jan.id = 'cpg-janela'; jan.className = 'cpg cpg-jan'; document.body.appendChild(jan); ouvir(jan);
      for (const [id, cls] of [['modal-inatividade', 'open'], ['auth-screen', 'visible']]) { const el = document.getElementById(id); if (el) new MutationObserver(() => { if (el.classList.contains(cls)) fechar(); }).observe(el, { attributes: true, attributeFilter: ['class'] }); }
      let fora = false; jan.addEventListener('pointerdown', e => { fora = e.target === jan; }); jan.addEventListener('click', e => { if (fora && e.target === jan) jan.close(); });
    }
    jan.classList.toggle('cpg-larga', !!larga);
    jan.innerHTML = `<div class="cpg-jan-t"><h2 tabindex="-1" autofocus>${titulo}</h2>${bi('fecha', '', 'X', 'Fechar')}</div><div class="cpg-jan-c">${corpo}</div>`;
    if (!jan.open) jan.showModal(); jan.scrollTop = 0;
  }
  const campo = (rot, nome, v = '', tipo = 'text', extra = '') => `<label class="cpg-l"><span>${rot}</span><input class="cpg-campo" name="${nome}" type="${tipo}" value="${esc(v)}" ${extra}></label>`;
  const escolhe = (rot, nome, l, v) => `<label class="cpg-l"><span>${rot}</span><select class="cpg-campo" name="${nome}">${opcoes(l, v)}</select></label>`;
  const formulario = (envia, corpo, botao, extra = '') => `<form data-cps="${envia}" ${extra}><div class="cpg-form">${corpo}</div><p class="cpg-erro" role="alert"></p><div class="cpg-botoes">${bt('fecha', '', 'Voltar', 'cpg-claro')}<button class="cpg-b cpg-forte" type="submit">${botao}</button></div></form>`;
  const erro = t => { const e = jan.querySelector('.cpg-erro'); if (e) e.textContent = t; };

  function conta(id) {
    const t = acha(id); if (!t) return avisa('Conta não encontrada. Atualize a tela.', true);
    const a = D.aberta(t), muda = podeMudar() && !t.ixc, q = [['Valor', din(t.cancelada ? t.era : t.valor)], ['Em aberto', din(t.aberto)], ['Pago', din(t.pago)], ['Vencimento', D.dataBr(t.venc)], ['Agendada para', t.agenda ? D.dataBr(t.agenda) : '—'], ['Emissão', D.dataBr(t.emissao)], ['Plano de contas', esc(t.plano)], ['Conta de saída', esc(t.conta)], ['Forma de pagamento', esc(t.forma || '—')], ['Documento', esc(t.doc || '—')], ['Tipo', t.serie ? `${t.serie.tipo === 'parcela' ? 'Parcela' : 'Recorrente'} ${t.serie.n || '?'} de ${t.serie.de || '?'}` : 'Conta única'], ['Categoria', esc(t.cat)], ...(t.cheque ? [['Cheque', esc(t.cheque)]] : [])], irmas = t.serie && t.serie.grupo ? titulos().filter(x => x.serie && x.serie.grupo === t.serie.grupo).sort((x, y) => (x.serie.n || 0) - (y.serie.n || 0)) : [];
    const mais = muda ? [t.agenda ? elo('desagendar', t.id, 'Tirar da agenda') : '', a ? elo('cancelar', t.id, t.pago ? 'Cancelar o resto' : 'Cancelar a conta') : '', elo('excluir', t.id, 'Excluir')].filter(Boolean) : [];
    janela('Conta #' + esc(t.id), `<div class="cpg-tit"><div class="cpg-dono">${bola(icone(t), tomCat(t), 20)}<div><h3>${esc(t.quem)}</h3><small>${esc(t.detalhe)}</small></div></div>${selo(t.situacao, TOM[t.situacao])}</div>
      <div class="cpg-dados">${q.map(([n, v]) => `<div><small>${n}</small><b>${v}</b></div>`).join('')}${t.historico && D.norm(t.historico) !== D.norm(t.quem) ? `<div class="cpg-todo"><small>Escrito no lançamento</small>${val(esc(t.historico))}</div>` : ''}${irmas.length > 1 ? `<div class="cpg-todo">${elo('irmas', t.id, `Ver as ${irmas.length} contas desta ${t.serie.tipo === 'parcela' ? 'compra parcelada' : 'recorrência'}`)}</div>` : ''}</div>
      ${t.ixc ? nota('Vem do IXC, que lança a tarifa de cada boleto pago. Para corrigir, use o IXC: aqui muda na leitura seguinte.') : ''}${t.projecao && !t.restoCancelado ? nota('É uma projeção, para ter noção do mês. A tarifa da Lytex chega do IXC e vai abatendo dela; em aberto fica o que falta. Ela não vai para o IXC.') : ''}${t.restoCancelado ? nota(t.projecao ? `Projeção do mês encerrada: sobraram ${din(t.restoCancelado)}. Vale o que a tarifa somou.` : `O resto de ${din(t.restoCancelado)} foi cancelado. Vale o que já foi pago.`) : ''}
      ${t.pagamentos.length ? `<h3 class="cpg-sub">Pagamentos</h3>${t.pagamentos.map(p => `<div class="cpg-pagto">${bola('Banknote', 'verde', 16)}<span><b>${din(p.valor)}</b><small>${diaPg(p)} · ${esc(p.conta)}${p.forma ? ' · ' + esc(p.forma) : ''}</small></span>${p.ixc ? `<div title="Vem do IXC: só muda lá">${selo('IXC', 'roxo')}</div>` : muda ? elo('estornar', p.id, 'Estornar') : ''}</div>`).join('')}` : ''}
      ${muda ? `<div class="cpg-botoes cpg-pe"><div class="cpg-lado cpg-mais">${mais.join('')}</div>${t.cancelada || t.restoCancelado ? '' : bt('editar', t.id, ic('Pencil', 16) + 'Editar', 'cpg-claro')}${a ? (t.aprovada ? bt('agendar', t.id, ic('CalendarClock', 16) + (t.agenda ? 'Mudar o dia' : 'Agendar'), 'cpg-claro') + bt('pagar', t.id, ic('Check', 16) + 'Pagar', 'cpg-forte') : bt('aprovar', t.id, ic('Check', 16) + 'Aprovar', 'cpg-forte')) : ''}</div>` : ''}
      ${centros.naConta(t)}<h3 class="cpg-sub">Histórico</h3><div id="cpg-hist"><p class="cpg-nota">Lendo…</p></div>`, true);
    historicoDa(t); if (!centros.pronto()) centros.carregar();
  }
  async function historicoDa(t) {
    let l = null; const ids = [t.id, ...t.pagamentos.map(p => p.id)].filter(x => x != null).map(String);
    try { const { data, error } = await sbClient.from('auditoria').select('id,usuario_nome,usuario_email,acao,registro_id,detalhe,created_at').eq('registro_tabela', 'lancamentos').in('registro_id', ids).order('created_at', { ascending: false }).limit(60); if (!error) l = data; } catch (e) { /* sem o histórico a conta abre igual */ }
    const el = jan.querySelector('#cpg-hist'); if (!el || !jan.querySelector('h2')?.textContent.endsWith('#' + t.id)) return;
    el.innerHTML = !l ? nota('Não deu para ler o histórico agora.') : (l.filter(x => ids.includes(String(x.registro_id))).map(x => `<div class="cpg-ev">${selo(...(EVENTOS[x.acao] || [x.acao, 'cinza']))}<span><b>${esc(x.usuario_nome || x.usuario_email || 'Sistema')}</b><small>${horaBr(new Date(x.created_at))}</small>${val(esc(String(x.detalhe || '').replace(/<[^>]*>/g, '')))}</span></div>`).join('') || nota('Nada registrado além do lançamento, em ' + D.dataBr(t.emissao) + '.'));
  }
  function verLista(i) {
    const g = guardados[i]; if (!g) return; const cx = g.itens[0]?.ehBaixa, l = g.itens;
    janela(esc(g.nome), `<div class="cpg-tit"><b>${cx ? l.length + (l.length === 1 ? ' pagamento' : ' pagamentos') : contas(l.length)}</b>${bt('csvGuardado', i, ic('Download', 16) + 'CSV', 'cpg-claro')}</div><p class="cpg-nota">${cx ? 'Pago ' + din(D.soma(l)) : `Valor ${din(D.soma(l))} · Pago ${din(D.soma(l, pg))} · Em aberto ${din(D.soma(l, ab))}`}</p><div class="cpg-dia-l">${l.slice(0, 200).map(t => bt('conta', t.id, `${bola(icone(t), tomCat(t), 16)}<span>${esc(t.quem)}<small>${cx ? 'Pago em ' + D.dataBr(t.data) + ' · ' + esc(t.conta) : 'Vence em ' + D.dataBr(t.venc) + ' · ' + esc(t.situacao)}</small></span><b>${din(cx ? t.valor : t.aberto || t.valor)}</b>`, 'cpg-item')).join('')}</div>`, true);
  }
  function agendar(ids) {
    const l = [].concat(ids).map(acha).filter(Boolean), t = l[0]; if (!t) return; const h = hoje(), um = l.length === 1, bancos = typeof gdBancos === 'function' ? gdBancos().map(b => b.nome) : [t.conta], dia = um ? (t.agenda >= h ? t.agenda : t.venc > h ? t.venc : h) : h;
    janela(um ? 'Agendar pagamento' : 'Agendar pagamentos', `<h3>${um ? esc(t.quem) : contas(l.length)} · ${din(D.soma(l, ab))}</h3>${nota(`${um ? `Vence em ${D.dataBr(t.venc)}. ` : ''}Agendar só marca o dia no MoviOne: não manda nada ao banco.`)}` + formulario('agendar', campo('Dia do pagamento', 'dia', dia, 'date', `min="${h}" required`) + (um ? (t.estornada ? campo('Conta de saída', 'fixa', t.conta, 'text', 'disabled title="Conta estornada: o novo pagamento sai da mesma conta"') : escolhe('Conta de saída', 'conta', bancos.includes(t.conta) ? bancos : [t.conta, ...bancos], t.conta)) + escolhe('Forma de pagamento', 'forma', [['', 'Não informada'], ...FORMAS], t.forma) : ''), 'Agendar', `data-ids="${esc(l.map(x => x.id).join(','))}"`));
  }
  function calendario() {
    const l = D.ativas(titulos()).filter(t => D.quando(t).startsWith(E.mes) && (!E.agConta || t.conta === E.agConta)), h = hoje(), n = +D.fimDoMes(E.mes).slice(8), vago = new Date(E.mes + '-01T12:00:00Z').getUTCDay();
    janela('Calendário · ' + D.rotuloMes(E.mes), `<p class="cpg-nota">${din(D.soma(l, ab))} em aberto. Vale o dia agendado e, sem ele, o vencimento.</p><div class="cpg-cal">${['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map(d => `<b>${d}</b>`).join('')}${'<span></span>'.repeat(vago)}${Array.from({ length: n }, (_, i) => { const d = E.mes + '-' + D.pad(i + 1), q = l.filter(t => D.quando(t) === d), falta = q.filter(D.aberta).length; return bt('agDia', d, `${i + 1}<small>${q.length ? q.length + `<span> ${q.length === 1 ? 'conta' : 'contas'}</span>` : ''}</small>`, (falta ? 'tem ' : q.length ? 'pago ' : '') + (d === h ? 'hoje' : ''), `aria-label="${D.dataBr(d)}, ${contas(q.length)}"`); }).join('')}</div>${elo('agDia', '', 'Ver o mês inteiro')}`, true);
  }
  function filtros() {
    const T = titulos(), l = k => [...new Set(k === 'conta' || k === 'forma' ? T.flatMap(t => [t[k], ...t.pagamentos.map(p => p[k])]) : T.map(t => t[k]))].map(v => v || 'Não informado').filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }));
    janela('Filtros', formulario('filtros', Object.entries(D.CAMPOS).map(([k, n]) => escolhe(n, k, [['', 'Todos'], ...l(k)], E.cortes[k] || '')).join('') + '<p class="cpg-nota cpg-todo">Valem no BI e nos Relatórios. Nos relatórios de pagamento, a conta e a forma são as do pagamento.</p>', 'Aplicar'));
  }
  const datas = () => { const [a, b] = faixa(); janela('Escolher datas', formulario('datas', campo('De', 'de', a, 'date', 'required') + campo('Até', 'ate', b, 'date', 'required'), 'Aplicar')); };
  const catalogo = () => janela('Relatórios', ['Contas e prazos', 'Pagamentos', 'Análises'].map((g, k) => `<h3 class="cpg-sub">${g}</h3><div class="cpg-cat">${D.CATALOGO.map((r, i) => (r.lado === k ? bt('relatorio', i, `${bola(r.icone, ['roxo', 'verde', 'azul'][k])}<span>${r.nome}<small>${r.texto}</small></span>`, i === E.rel ? 'on' : '') : '')).join('')}</div>`).join(''), true);
  const colunasDoRel = () => janela('Colunas do relatório', `<form data-cps="colunas"><div class="cpg-cols2">${rel.cab.map((c, i) => `<label><input type="checkbox" name="c" value="${i}" ${rel.cols.includes(i) ? 'checked' : ''} ${i ? '' : 'disabled'}>${c}</label>`).join('')}</div>${nota('Excel, CSV e PDF saem com as colunas marcadas e todas as linhas.')}<div class="cpg-botoes">${bt('fecha', '', 'Voltar', 'cpg-claro')}<button class="cpg-b cpg-forte" type="submit">Aplicar</button></div></form>`);
  // consultas salvas: ficam neste navegador, separadas por usuário
  const chaveMeus = () => 'movi_cp_relatorios_' + ((window._usuario || {}).id || '');
  const meus = () => { try { return JSON.parse(localStorage.getItem(chaveMeus()) || '[]').filter(x => x && D.CATALOGO[x.rel] && typeof x.nome === 'string'); } catch (e) { return []; } };
  const guardaMeus = l => { try { localStorage.setItem(chaveMeus(), JSON.stringify(l)); return true; } catch (e) { erro('O navegador não deixou salvar.'); return false; } };
  const janMeus = () => janela('Meus relatórios', `${nota('Salva o relatório com os filtros, as colunas, a busca e a ordem. O período acompanha o mês escolhido.')}<form data-cps="meu" class="cpg-meu">${campo('Nome', 'nome', '', 'text', 'maxlength="50" required placeholder="Ex.: Combustível do mês"')}<button class="cpg-b cpg-forte" type="submit">Salvar o atual</button></form><p class="cpg-erro" role="alert"></p><h3 class="cpg-sub">Salvos neste navegador</h3>${meus().map((m, i) => `<div class="cpg-pagto">${bt('meuAbre', i, `<span><b>${esc(m.nome)}</b><small>${esc(D.CATALOGO[m.rel].nome)} · ${esc(m.modo === 5 && m.datas ? textoFaixa(m.datas) : D.PERIODOS[m.modo] || '')}</small></span>`, 'cpg-item')}${bi('meuTira', i, 'X', 'Tirar dos salvos')}</div>`).join('') || nota('Nenhum ainda.')}`);
  const linhaEntrada = (d, v) => `<div class="cpg-entrada">${campo('Dia', 'dia', d, 'date', `min="${hoje()}" max="${D.somar(hoje(), 59)}"`)}${campo('Valor (R$)', 'valor', v, 'text', 'inputmode="decimal" placeholder="0,00"')}${bi('entradaTira', '', 'X', 'Tirar esta entrada')}</div>`;
  const semR = c => D.reais(c).slice(3);
  function simular() {
    const c = E.cenario, r = aReceber(), s = saldoDasContas();
    janela('Simular o saldo', nota('Começa com o saldo de hoje das contas bancárias do MoviOne. É só uma conta de previsão: nada é gravado.') + formulario('simular', campo('Saldo de hoje (R$)', 'saldo', semR(c ? c.saldo : s), 'text', 'inputmode="decimal" required') + campo('Reserva que não quer gastar (R$)', 'reserva', semR(c ? c.reserva : 0), 'text', 'inputmode="decimal"') + `<label class="cpg-marca cpg-todo"><input type="checkbox" name="receber" ${!c || c.receber ? 'checked' : ''}><span>Contar as contas a receber em aberto<small>${r.length ? `${din(D.soma(r))} nos próximos 60 dias, no vencimento de cada uma` : 'Não há contas a receber em aberto nos próximos 60 dias'}</small></span></label><div class="cpg-todo"><div class="cpg-tit"><h3>Outras entradas</h3>${elo('entradaMais', '', 'Adicionar', 'Plus')}</div><div id="cpg-entradas">${(c ? c.extras : []).map(e => linhaEntrada(e.data, semR(e.valor))).join('')}</div></div>`, 'Simular') + (c ? `<div class="cpg-centro">${elo('simularLimpa', '', 'Voltar para só as saídas')}</div>` : ''));
  }

  // ---------- gravar (sempre pelas funções do MoviOne) ----------
  const indice = id => gd('sf_lancamentos').findIndex(l => String(l.id) === String(id));
  const comConta = f => id => { const i = indice(id); if (i < 0) return avisa('Esta conta mudou. Atualize a tela.', true); fechar(); f(i, gd('sf_lancamentos')[i].id); };
  function grava(ts, campos, acao, detalhe, pronto) {
    if (typeof soVerBarra === 'function' && soVerBarra()) return;
    const lc = gd('sf_lancamentos'), feitas = [];
    for (const t of ts) { const i = lc.findIndex(l => String(l.id) === String(t.id)); if (i >= 0 && lc[i].status === 'A Pagar') { lc[i] = { ...lc[i], ...campos }; feitas.push(t); } }
    if (!feitas.length) { fechar(); desenhar(); return avisa('Esta conta mudou. Confira de novo.', true); }
    sd('sf_lancamentos', lc); for (const t of feitas) registrarAuditoria(acao, 'Contas a Pagar', 'lancamentos', t.id, detalhe(t));
    Object.assign(E, { marcar: false }); E.marcados.clear(); fechar(); if (typeof refreshFinanceiro === 'function') refreshFinanceiro(); else desenhar(); avisa(pronto);
  }

  // ---------- arquivos ----------
  function baixar(conteudo, nome, tipo) { const a = document.createElement('a'); a.download = nome; a.href = URL.createObjectURL(new Blob([conteudo], { type: tipo })); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
  const salvaCsv = (cab, linhas, nome) => (linhas.length ? baixar(D.csv(cab, linhas), nome + '.csv', 'text/csv;charset=utf-8') : avisa('Não há linhas para exportar.', true));
  const CAB = ['Nº', 'Quem recebe', 'Detalhe', 'Plano de contas', 'Categoria', 'Vencimento', 'Pago em', 'Agendada para', 'Situação', 'Valor', 'Pago', 'Em aberto', 'Conta', 'Forma', 'Documento'];
  const emLinhas = l => l.map(t => [t.id, t.quem, t.detalhe, t.plano, t.cat, D.dataBr(t.venc), ultimoPg(t) ? diaPg(ultimoPg(t)) : '', t.agenda ? D.dataBr(t.agenda) : '', t.situacao, D.semRS(t.valor), D.semRS(t.per ? t.per.valor : t.pago), D.semRS(t.aberto), t.conta, t.forma, t.doc]);
  const relDados = () => ({ cab: rel.cols.map(i => rel.cab[i]), tipos: rel.cols.map(i => rel.tipos[i]), linhas: rel.linhas.map(l => rel.cols.map(i => l.v[i])), rodape: rel.cols.map(i => rel.rodape[i]) });
  const relTexto = () => [textoFaixa(faixa()), rel.grupo === 'comparar' ? 'contra ' + textoFaixa(faixaAntes()) : '', ...Object.entries(E.cortes).map(([k, v]) => D.CAMPOS[k] + ': ' + v), E.relBusca ? 'Busca: ' + E.relBusca : '', 'Tirado em ' + D.dataBr(hoje())].filter(Boolean).join(' · ');
  const EXCEL = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', nomeArq = t => 'MoviOne-' + D.norm(t).replace(/[^a-z0-9]+/g, '-') + '-' + E.mes;
  // PDF: a impressão do navegador, numa folha só com o relatório
  function imprimir() {
    const { cab, tipos, linhas, rodape } = relDados(); if (!linhas.length) return avisa('Não há linhas para imprimir.', true);
    document.getElementById('cpg-papel')?.remove(); const p = document.createElement('div'); p.id = 'cpg-papel'; p.className = cab.length > 8 ? 'larga' : ''; const cl = i => ('mn'.includes(tipos[i]) || cab[i] === 'Variação' || cab[i] === 'Parte do total' ? 'n' : tipos[i] === 'd' ? 'd' : ''), cel = (v, i) => esc(tipos[i] === 'm' && typeof v === 'number' ? D.reais(v) : D.texto(v, tipos[i]));
    p.innerHTML = `<h1>${esc(rel.nome)}</h1><p>Contas a pagar · ${esc(relTexto())}</p><table><thead><tr>${cab.map((c, i) => `<th class="${cl(i)}">${c}</th>`).join('')}</tr></thead><tbody>${linhas.map(l => `<tr>${l.map((v, i) => `<td class="${cl(i)}">${cel(v, i)}</td>`).join('')}</tr>`).join('')}</tbody><tfoot><tr>${cab.map((_, i) => `<td class="${cl(i)}">${i ? cel(rodape[i] ?? '', i) : 'Total'}</td>`).join('')}</tr></tfoot></table>`;
    document.body.appendChild(p); document.body.classList.add('cpg-imprime'); const fim = () => { document.body.classList.remove('cpg-imprime'); p.remove(); window.removeEventListener('afterprint', fim); }; window.addEventListener('afterprint', fim); window.print();
  }

  // ---------- o que cada botão faz ----------
  const muda = (campos, f = desenhar) => { Object.assign(E, campos); f(); };
  function relista() { const el = document.getElementById('cpg-lista'), f = el.contains(document.activeElement) ? document.activeElement.dataset.f : ''; el.innerHTML = resultado(); if (f) el.querySelector(`[data-f="${CSS.escape(f)}"]`)?.focus({ preventScroll: true }); }
  // o que vale para várias contas de uma vez: cada uma passa pela confirmação de sempre
  async function lote(v) {
    const l = marcadas(), nome = { estornar: 'estornar', cancelar: 'cancelar', excluir: 'excluir' }[v]; if (!l.length) return; if (v === 'agendar') return agendar(l.map(t => t.id)); if (v === 'centro') return ACOES.ctVarias(l.map(t => t.id));
    if (l.length > 1 && !confirm(`Você vai ${nome} ${l.length} contas (${D.reais(D.soma(l, t => t.aberto || t.valor))}).\n\nO MoviOne pede uma confirmação para cada uma. Continuar?`)) return;
    for (const { id } of l) { const i = indice(id); if (i >= 0) await { estornar: estornarLancamento, cancelar: cancelarLancamento, excluir: deletarLanc }[v](i, gd('sf_lancamentos')[i].id); }
    E.marcados.clear(); muda({ marcar: false });
  }
  const ACOES = {
    fecha: fechar, aba: v => ir(+v), ver: v => ir(LANC, v), mesAnda: v => muda(noMes(D.mesMais(E.mes, +v))), mesVai: v => { E.mes = v; ir(LANC); },
    mesEscolhe: () => janela('Escolher o mês', formulario('mes', `<label class="cpg-l cpg-todo"><span>Mês</span><input class="cpg-campo" type="month" name="mes" value="${E.mes}" min="2020-01" max="2099-12" required></label>`, 'Ver o mês') + `<div class="cpg-centro">${elo('mesHoje', '', 'Voltar para o mês atual')}</div>`),
    mesHoje: () => { fechar(); muda(noMes(hoje().slice(0, 7))); }, nova: () => { fechar(); abrirModalLancamento('pagar'); }, lembrete: () => finAbrir(), ixc: () => ixpAbrir(),
    conta, lista: v => verLista(+v), pagar: comConta((i, id) => abrirModalQuitar(i, id)), editar: comConta(i => abrirModalLancamento(null, i)), cancelar: comConta((i, id) => cancelarLancamento(i, id)), excluir: comConta((i, id) => deletarLanc(i, id)), estornar: comConta((i, id) => estornarLancamento(i, id)),
    agendar, desagendar: id => { const t = acha(id); if (t) grava([t], { agendadoPara: null }, 'desagendamento', () => `${t.quem}: saiu da agenda de ${D.dataBr(t.agenda)}`, 'Tirada da agenda.'); }, aprovar: id => { const t = acha(id); if (t) grava([t], { aprovacao: null }, 'aprovacao', () => `${t.quem} — ${D.reais(t.aberto)}`, 'Conta aprovada.'); },
    irmas: id => { const t = acha(id), g = t?.serie?.grupo; if (g) verLista(guarda(t.quem, titulos().filter(x => x.serie && x.serie.grupo === g).sort((a, b) => (a.serie.n || 0) - (b.serie.n || 0)))); },
    todosMeses: () => muda({ ...semDatas(), tudo: true }), soMes: () => muda({ tudo: false, linhas: 150 }), tiraDatas: q => muda(porDatas(q, ['', ''])), maisLinhas: () => muda({ linhas: E.linhas + 150 }),
    selecionar: () => { E.marcados.clear(); muda({ marcar: !E.marcar }); }, marca: v => { if (!E.marcados.delete(v)) E.marcados.add(v); relista(); }, marcaTudo: () => { const l = filtradas().slice(0, E.linhas).map(t => String(t.id)), todas = l.every(x => E.marcados.has(x)); l.forEach(x => (todas ? E.marcados.delete(x) : E.marcados.add(x))); relista(); }, lote,
    csvLista: () => { const p = datasDe('pago'), f = p || datasDe('venc'); salvaCsv(p ? CAB.map(c => (c === 'Pago' ? 'Pago nessas datas' : c)) : CAB, emLinhas(filtradas()), f ? `MoviOne-contas-${p ? 'pagas' : 'a-pagar'}-${f[0] === INICIO ? 'ate-' + f[1] : f[1] === FIM ? 'desde-' + f[0] : f[0] === f[1] ? f[0] : f.join('-a-')}` : E.tudo ? 'MoviOne-contas-a-pagar-todos-os-meses' : nomeArq('contas a pagar')); }, csvGuardado: v => { const g = guardados[+v]; if (g) salvaCsv(CAB, emLinhas(g.itens), nomeArq(g.nome)); }, csvComp: v => { const g = guardados[+v]; if (g) salvaCsv(g.nome, g.itens, nomeArq('comparativo')); },
    calendario, agDia: v => { fechar(); muda({ agDia: v, ...(v ? { agPor: 'agenda' } : {}) }); }, agTodas: () => muda({ agTodas: true }),
    projetar: v => { Object.assign(E, { lente: 4, dias: +v, projDia: '' }); ir(BI); }, biDe: v => { Object.assign(E, { lente: 0, agrupa: v }); ir(BI); }, lente: v => muda({ lente: +v }), filtros, datas, tiraCorte: v => { delete E.cortes[v]; muda({ relPag: 0 }); }, limpaBi: () => muda({ cortes: {}, modo: 0, anoAntes: false, relPag: 0 }),
    projDia: v => { E.projDia = v; const p = proj.pontos.find(x => x.data === v); document.getElementById('cpg-dia').innerHTML = diaDaProjecao(p); raiz().querySelectorAll('.cpg-alta .cpg-ponto').forEach(b => b.classList.toggle('on', b.dataset.v === v)); },
    simular, simularLimpa: () => { fechar(); muda({ cenario: null, projDia: '' }); }, comEntradas: () => muda({ comEntradas: !E.comEntradas, projDia: '' }), entradaMais: () => jan.querySelector('#cpg-entradas').insertAdjacentHTML('beforeend', linhaEntrada(hoje(), '')), entradaTira: (_, b) => b.closest('.cpg-entrada').remove(),
    relatorio: v => { Object.assign(E, { rel: +v, relCol: -1, relDesce: false, relBusca: '', relPag: 0 }); if (E.aba !== REL) ir(REL); else { fechar(); desenhar(); } }, catalogo, meus: janMeus, relColunas: colunasDoRel, relPdf: imprimir, relPag: v => muda({ relPag: E.relPag + +v }),
    relOrdena: v => muda({ relDesce: E.relCol === +v ? !E.relDesce : rel.tipos[+v] !== 's', relCol: +v, relPag: 0 }), relCsv: () => { const d = relDados(); salvaCsv(d.cab, d.linhas.map(l => l.map((v, i) => D.texto(v, d.tipos[i]))), nomeArq(rel.nome)); },
    relXls: () => (rel.linhas.length ? baixar(D.planilha({ titulo: rel.nome, descricao: relTexto(), ...relDados() }), nomeArq(rel.nome) + '.xlsx', EXCEL) : avisa('Não há linhas para exportar.', true)),
    xlsProj: () => { const s = !!proj.cenario, cab = ['Dia', 'Contas', 'Saídas', 'Somado', ...(s ? ['Entradas', 'Saldo'] : [])], tipos = ['d', 'n', 'm', 'm', 'm', 'm'].slice(0, cab.length); baixar(D.planilha({ titulo: 'Projeção do caixa', descricao: textoFaixa([proj.de, proj.ate]), cab, tipos, linhas: proj.pontos.map(p => [p.data, p.itens.length, p.saida, p.acumulado, ...(s ? [p.entrada, p.saldo] : [])]), rodape: ['Total', proj.itens.length, proj.saida, proj.saida, ...(s ? [proj.comEntradas ? proj.entradas : 0, proj.final] : [])] }), nomeArq('projecao do caixa') + '.xlsx', EXCEL); },
    meuAbre: v => { const m = meus()[+v]; if (m) { const { nome, ...c } = m; Object.assign(E, c, { relPag: 0 }); fechar(); desenhar(); } }, meuTira: v => { if (guardaMeus(meus().filter((_, i) => i !== +v))) janMeus(); },
    audEscopo: v => muda({ audEscopo: +v }), audDeNovo: () => { aud.mes = ''; desenhar(); }, audCsv: () => salvaCsv(['Quando', 'Quem fez', 'Nº', 'Conta', 'O que foi', 'Detalhe'], audFiltra().map(l => [horaBr(l.quando), l.usuario_nome || l.usuario_email || '', l.registro_id || '', l.titulo ? l.titulo.quem : '', (EVENTOS[l.acao] || [l.acao])[0], l.texto]), nomeArq('historico')),
  };
  const MUDA = { filtro: v => muda({ ...(v === 'Vencidas de antes' ? semDatas() : {}), filtro: v }), cat: v => muda({ cat: v }), conta: v => muda({ conta: v }), ordem: v => muda({ ordem: v }), meses: v => muda({ meses: +v }), agPor: v => muda({ agPor: v, agDia: '' }), agConta: v => muda({ agConta: v }), anoAntes: v => muda({ anoAntes: !!v }), historico: v => muda({ historico: +v }), agrupa: v => muda({ agrupa: v }), medida: v => muda({ medida: v }),
    dias: v => muda({ dias: +v, projDia: '' }), porAgenda: v => muda({ porAgenda: !!v, projDia: '' }), rel: v => ACOES.relatorio(v), relTam: v => muda({ relTam: +v, relPag: 0 }), relGraf: v => muda({ relGraf: v }), audTipo: v => muda({ audTipo: v }), modo: v => { if (+v === 5) { desenhar(); return datas(); } muda({ modo: +v, relPag: 0 }); } };
  const DIGITA = { busca: v => { Object.assign(E, { busca: v, linhas: 150 }); document.getElementById('cpg-lista').innerHTML = resultado(); }, relBusca: v => { Object.assign(E, { relBusca: v, relPag: 0 }); document.getElementById('cpg-rel').innerHTML = relCorpo(); }, audBusca: v => { E.audBusca = v; document.getElementById('cpg-aud').innerHTML = audTabela(); } };
  const ENVIA = {
    mes: (f, d) => { fechar(); muda(noMes(d.get('mes'))); },
    datas: (f, d) => { const a = d.get('de'), b = d.get('ate'); if (!a || !b || a > b) return erro('A primeira data tem de vir antes da última.'); fechar(); muda({ datas: [a, b], modo: 5, mes: b.slice(0, 7), relPag: 0 }); },
    filtros: (f, d) => { fechar(); muda({ cortes: Object.fromEntries([...d].filter(([, v]) => v)), relPag: 0 }); },
    colunas: (f, d) => { const fica = d.getAll('c').map(Number); E.relFora[E.rel] = rel.cab.map((_, i) => i).filter(i => i && !fica.includes(i)); if (E.relFora[E.rel].includes(E.relCol)) E.relCol = -1; fechar(); desenhar(); },
    meu: (f, d) => { const nome = String(d.get('nome')).trim(), l = meus(); if (!nome) return erro('Dê um nome.'); if (l.some(m => D.norm(m.nome) === D.norm(nome))) return erro('Já existe um com esse nome.'); if (guardaMeus([{ nome, rel: E.rel, relBusca: E.relBusca, relCol: E.relCol, relDesce: E.relDesce, relTam: E.relTam, relGraf: E.relGraf, relFora: { [E.rel]: E.relFora[E.rel] || [] }, modo: E.modo, datas: E.datas, cortes: { ...E.cortes }, anoAntes: E.anoAntes }, ...l])) janMeus(); },
    agendar: (f, d) => {
      const l = f.dataset.ids.split(',').map(acha).filter(Boolean), dia = d.get('dia'), um = l.length === 1; if (!dia || dia < hoje()) return erro('Escolha hoje ou um dia à frente.');
      const b = um && typeof gdBancos === 'function' ? gdBancos().find(x => x.nome === d.get('conta')) : null;
      grava(l, { agendadoPara: dia, ...(um ? { formaPagamento: d.get('forma') || null } : {}), ...(b ? { conta: b.nome, contaId: b.id } : {}) }, 'agendamento', t => `${t.quem} — ${D.reais(t.aberto)}: ${t.agenda ? 'de ' + D.dataBr(t.agenda) + ' para ' : 'para '}${D.dataBr(dia)}, ${b ? b.nome : t.conta}`, um ? 'Agendada para ' + D.dataBr(dia) + '.' : `${contas(l.length)} para ${D.dataBr(dia)}.`);
    },
    simular: (f, d) => { const saldo = D.lerValor(d.get('saldo'), true), reserva = d.get('reserva').trim() ? D.lerValor(d.get('reserva')) : 0, dias = d.getAll('dia'), extras = d.getAll('valor').map((v, i) => ({ data: dias[i], valor: D.lerValor(v) })).filter((e, i) => d.getAll('valor')[i].trim()); if (!Number.isFinite(saldo) || !Number.isFinite(reserva)) return erro('Confira o saldo e a reserva. Escreva, por exemplo, 1.000,00.'); if (extras.some(e => !(e.valor > 0) || !e.data)) return erro('Confira as entradas: dia e valor maior que zero.'); fechar(); muda({ cenario: { saldo, reserva, receber: !!d.get('receber'), extras }, comEntradas: true, projDia: '' }); },
  };
  // centros de custo: outro arquivo, com as peças desta tela
  const contaAberta = () => { const h = jan && jan.open ? /^Conta #(\d+)$/.exec(jan.querySelector('h2')?.textContent || '') : null; return h ? acha(h[1]) : null; };
  const centros = window.ContasPagarCentros ? { pode: true, ...window.ContasPagarCentros.tela({ E, ic, din, bt, bi, elo, opcoes, sel, procura, caixa, selo, vazio, nota, bola, segmentos, rosca, esc, contas, icone, tomCat, janela, janelaAberta: () => !!(jan && jan.open), fechar, campo, escolhe, formulario, erro, avisa, titulos, acha, podeMudar, baixar, salvaCsv, nomeArq, EXCEL, desenhar,
    leu: () => { if (naTela() && E.aba === CENTRO) desenhar(); const t = contaAberta(); if (t) centros.encheConta(t); } }) } : { pode: false, naConta: () => '', pronto: () => true, vencer() {}, ACOES: {}, MUDA: {}, DIGITA: {}, ENVIA: {} };
  Object.assign(ACOES, centros.ACOES); Object.assign(MUDA, centros.MUDA); Object.assign(DIGITA, centros.DIGITA); Object.assign(ENVIA, centros.ENVIA);
  function ouvir(el) {
    el.addEventListener('click', e => { const b = e.target.closest('[data-cp]'); if (b && el.contains(b) && !b.disabled) ACOES[b.dataset.cp]?.(b.dataset.v, b); });
    el.addEventListener('change', e => { const c = e.target.closest('[data-cpm],[data-cpd]'); if (c) c.dataset.cpd ? mudaData(c) : MUDA[c.dataset.cpm]?.(c.value); });
    el.addEventListener('keyup', e => { if (e.target.dataset?.cpd) mudaData(e.target); });          // apagar pelo teclado não dispara o change
    el.addEventListener('focusout', e => { if (e.target.dataset?.cpd) saiDaData(e.target); });
    el.addEventListener('input', e => { const c = e.target.closest('[data-cpi]'); if (c) DIGITA[c.dataset.cpi]?.(c.value); });
    el.addEventListener('submit', e => { const f = e.target.closest('[data-cps]'); if (f) { e.preventDefault(); ENVIA[f.dataset.cps]?.(f, new FormData(f)); } });
  }
  // arrastar um cartão de uma etapa para outra
  function arrastar(el) {
    let id = null; const raia = e => e.target.closest?.('.cpg-raia'), solta = () => el.querySelectorAll('.cpg-raia.sobre').forEach(r => r.classList.remove('sobre'));
    el.addEventListener('dragstart', e => { const f = e.target.closest?.('.cpg-ficha'); if (f) { id = f.dataset.id; e.dataTransfer.setData('text/plain', id); e.dataTransfer.effectAllowed = 'move'; } });
    el.addEventListener('dragover', e => { const r = raia(e); if (id && r) { e.preventDefault(); if (!r.classList.contains('sobre')) { solta(); r.classList.add('sobre'); } } });
    el.addEventListener('dragend', () => { id = null; solta(); });
    el.addEventListener('drop', e => { const r = raia(e), t = id && acha(id); solta(); id = null; if (!r || !t) return; e.preventDefault(); const para = +r.dataset.etapa, de = ETAPAS.findIndex(([, , f]) => f(t)); if (para === de || de === 3) return; if (de === 0) return para === 0 ? 0 : avisa('Aprove a conta antes de agendar ou pagar.', true); if (para === 1) ACOES.desagendar(t.id); else if (para === 2) agendar(t.id); else if (para === 3) ACOES.pagar(t.id); else avisa('Esta conta já foi aprovada.'); });
  }

  // ---------- entrada ----------
  let pronto = false;
  function abrir() {
    const el = raiz(); if (!el) return;
    if (!pronto) { ouvir(el); arrastar(el); pronto = true; }
    aud.mes = ''; centros.vencer(); desenhar();                           // o histórico e os centros são relidos a cada visita
    if (typeof ixpSelo === 'function') ixpSelo();                         // quantas contas esperam alguém na fila do IXC
  }
  // atalho dos outros módulos: abre já filtrado, no mês pedido
  function ver(oque, mes) {
    navTo(TELA); if (!naTela()) return; if (mes) E.mes = mes;
    if (oque === 'Pagos') { Object.assign(E, { modo: 0, cortes: {} }); ACOES.relatorio(1); } else ir(LANC, oque);
  }
  const naTela = () => !!document.getElementById('page-' + TELA)?.classList.contains('active');
  window.ContasPagar = { abrir, redesenhar: () => { if (naTela()) mexendoNaData() ? refazEmVolta() : desenhar(); }, ir, conta, ver };
})();
