// ============================================================================
// NexoPonto: cálculo da jornada, leitura dos relógios e gravação em partes.
// ----------------------------------------------------------------------------
// Um arquivo só para todos os lugares que precisam da mesma conta:
//   nexoponto-base.html  o aplicativo (o ponto.js coloca este arquivo dentro do quadro isolado)
//   index.html           o selo de pendências no menu do MoviOne
//   campo.html           "Meu ponto" do técnico
//   api/_ponto.js        a batida do moviTec que entra sozinha e os avisos no WhatsApp (Node)
// Nada aqui conhece tela, sessão ou banco: recebe os dados da empresa e devolve o resultado.
// ============================================================================
(function (raiz) {
  "use strict";
  // O servidor roda em UTC: quem chama de lá informa a hora daqui em usarRelogio().
  let relogio = () => new Date();
  const usarRelogio = (fn) => (relogio = fn);
  const pad = (n) => String(n).padStart(2, "0"),
    iso = (d) =>
      [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join("-"),
    today = () => iso(relogio()),
    date = (s) => new Date(s + "T12:00:00"),
    week = (d) => date(d).getDay(),
    days = (a, b) => Math.round((date(b) - date(a)) / 86400000),
    plus = (s, n) => {
      let d = date(s);
      d.setDate(d.getDate() + n);
      return iso(d);
    },
    monthAdd = (m, n) =>
      iso(new Date(+m.slice(0, 4), Number(m.slice(5)) - 1 + n, 1)).slice(0, 7),
    monthDays = (m) =>
      Array.from(
        { length: new Date(+m.slice(0, 4), +m.slice(5), 0).getDate() },
        (_, i) => m + "-" + pad(i + 1),
      ),
    fmt = (d) => (d ? d.split("-").reverse().join("/") : "—"),
    mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3)),
    hm = (n, sign = false) =>
      (n < 0 ? "−" : n > 0 && sign ? "+" : "") +
      pad(Math.floor(Math.abs(n) / 60)) +
      ":" +
      pad(Math.abs(n) % 60),
    id = () => crypto.randomUUID(),
    validTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s),
    validDate = (s) => /^\d{4}-\d\d-\d\d$/.test(s) && iso(date(s)) === s,
    active = (p, d) => p.start <= d && (!p.end || p.end >= d),
    overlap = (a, b, c, d) => a <= d && b >= c,
    get = (xs, k) => xs.find((x) => x.id === k),
    key = (p, d) => p.id + "_" + d,
    sum = (arr, k) => arr.reduce((v, x) => v + (x[k] || 0), 0),
    weekday = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
  function ensure(ok, msg) {
    if (!ok) throw Error(msg);
  }
  function timeline(ts) {
    let last = -1,
      offset = 0;
    return ts.map((t) => {
      ensure(validTime(t), "Horário inválido. Use HH:MM.");
      let n = mins(t) + offset;
      if (n < last) {
        offset += 1440;
        n += 1440;
      }
      ensure(
        n > last && n - mins(ts[0]) < 1440,
        "Revise a ordem das marcações. O intervalo deve ser menor que 24 horas e sem repetições.",
      );
      return (last = n);
    });
  }
  function duration(ns) {
    let v = 0;
    for (let i = 1; i < ns.length; i += 2) v += ns[i] - ns[i - 1];
    return v;
  }
  function night(ns, a, b) {
    let total = 0;
    for (let i = 1; i < ns.length; i += 2) {
      for (let off = -1440; off <= 2880; off += 1440)
        total += Math.max(
          0,
          Math.min(ns[i], b + off + (b < a ? 1440 : 0)) -
            Math.max(ns[i - 1], a + off),
        );
    }
    return total;
  }
  // Feriados nacionais: datas fixas em lei e a Sexta-feira Santa, que acompanha a Páscoa.
  // Estaduais, municipais e pontos facultativos continuam no cadastro de feriados.
  const nacionaisPorAno = new Map();
  function feriadosNacionais(ano) {
    if (nacionaisPorAno.has(ano)) return nacionaisPorAno.get(ano);
    const a = ano % 19,
      b = Math.floor(ano / 100),
      r = ano % 100,
      h =
        (19 * a + b - Math.floor(b / 4) - Math.floor((8 * b + 13) / 25) + 15) %
        30,
      l = (32 + 2 * (b % 4) + 2 * Math.floor(r / 4) - h - (r % 4)) % 7,
      k = Math.floor((a + 11 * h + 22 * l) / 451),
      n = h + l - 7 * k + 114,
      pascoa = ano + "-" + pad(Math.floor(n / 31)) + "-" + pad((n % 31) + 1);
    const dias = new Map(
      [
        [ano + "-01-01", "Confraternização Universal"],
        [plus(pascoa, -2), "Paixão de Cristo"],
        [ano + "-04-21", "Tiradentes"],
        [ano + "-05-01", "Dia do Trabalho"],
        [ano + "-09-07", "Independência do Brasil"],
        [ano + "-10-12", "Nossa Senhora Aparecida"],
        [ano + "-11-02", "Finados"],
        [ano + "-11-15", "Proclamação da República"],
        ...(ano >= 2024 ? [[ano + "-11-20", "Consciência Negra"]] : []),
        [ano + "-12-25", "Natal"],
      ].sort(),
    );
    nacionaisPorAno.set(ano, dias);
    return dias;
  }
  function feriadoNacional(c, d) {
    if (!c.nacionais?.ativo || c.nacionais.fora?.includes(d)) return undefined;
    const name = feriadosNacionais(+d.slice(0, 4)).get(d);
    return name && { id: "nacional-" + d, name, day: d, nacional: true };
  }
  function schedule(c, p, d, entry = {}) {
    if (p.provisional) return { expected: 0 };
    const s = get(c.scales, p.scale),
      wd = week(d);
    const i =
      s?.type === "cycle"
        ? ((days(s.base, d) % s.seq.length) + s.seq.length) % s.seq.length
        : wd;
    const shift = get(c.shifts, entry.shift ?? s?.seq[i]);
    const leave = c.leaves.find((l) => l.person === p.id && active(l, d)),
      holiday =
        p.holidays !== false &&
        (c.holidays.find((x) => x.day === d) || feriadoNacional(c, d));
    return {
      shift,
      leave,
      holiday,
      expected:
        shift && !leave && !holiday ? duration(timeline(shift.times)) : 0,
    };
  }
  // A jornada de hoje só é conferida depois que o dia termina: quem está trabalhando ou almoçando não tem
  // ponto incompleto nem saída antecipada. No turno que vira a meia-noite, vale até 2 h depois da saída.
  function emCurso(d, ts, shift, falta) {
    if (!ts.length || !(ts.length % 2 || falta)) return false;
    const agora = relogio(),
      hoje = iso(agora);
    if (d === hoje) return true;
    const saida = shift?.times.at(-1);
    return (
      d === plus(hoje, -1) &&
      !!saida &&
      saida < shift.times[0] &&
      agora.getHours() * 60 + agora.getMinutes() < mins(saida) + 120
    );
  }
  function calculate(c, p, d) {
    const frozen = c.closed?.[d.slice(0, 7)];
    const historical = frozen ? get(frozen.people, p.id) : p;
    const source = frozen
      ? {
          holidays: c.holidays,
          leaves: c.leaves,
          nacionais: frozen.nacionais,
          settings: frozen.settings,
          shifts: frozen.shifts,
          scales: frozen.scales,
        }
      : c;
    const entry = c.entries[key(p, d)] || {},
      ts = entry.times || [],
      h = schedule(source, historical || p, d, entry),
      cfg = source.settings,
      ns = timeline(ts),
      worked = duration(ns),
      conferir = !!(entry.minuteReview || entry.newMarks),
      curso = !conferir && emCurso(d, ts, h.shift, worked < h.expected),
      pending = (!!(ts.length % 2) && !curso) || conferir,
      future = d >= today() && !ts.length,
      off = !historical || !active(historical, d);
    const planned = h.shift ? timeline(h.shift.times) : [],
      target = h.expected;
    const diff = worked - target,
      excess = Math.max(0, diff);
    let absent = 0,
      late = 0,
      early = 0,
      rest = 0,
      extra = 0,
      adjust = 0,
      missing = 0;
    const count = !future && !pending && !off && !curso;
    if (count && !p.provisional) {
      if (!ts.length) absent = target;
      else if (target && diff < 0) {
        let left = -diff;
        const take = (value, tol) => {
          const n = Math.min(left, Math.max(0, value));
          left -= n;
          return n > tol ? n : 0;
        };
        late = take(ns[0] - planned[0], cfg.late);
        early = take(planned.at(-1) - ns.at(-1), cfg.early);
        rest = take(left, cfg.rest);
      }
      extra = excess > cfg.extra ? excess : 0;
      missing = absent + late + early + rest;
      adjust =
        entry.excuse === "all"
          ? missing
          : Math.min(missing, Number(entry.excuse) || 0);
    }
    const debit = missing - adjust,
      balance = extra - debit;
    let status = off
      ? "Inativo"
      : pending
        ? "Incompleto"
        : curso
          ? "Em jornada"
          : h.leave && !worked
            ? "Afastado"
            : h.holiday && !worked
              ? "Feriado"
              : !target && !worked
                ? "Folga"
                : future
                  ? "Previsto"
                  : adjust && debit === 0
                    ? "Abonado"
                    : absent
                      ? "Falta"
                      : debit
                        ? "Débito"
                        : extra
                          ? "Hora extra"
                          : "Regular";
    if (p.provisional && !pending)
      status = ts.length ? "Sem escala" : "Sem registro";
    if (conferir) status = "Conferir batidas";
    const rate = h.holiday
      ? cfg.holiday
      : week(d) === 0
        ? cfg.sunday
        : week(d) === 6
          ? cfg.saturday
          : !target
            ? cfg.off
            : cfg.normal;
    const bankMode =
      entry.bank ??
      (active(cfg, d) && (balance > 0 ? cfg.credits : cfg.debits)
        ? "all"
        : "none");
    const bank =
      bankMode === "all"
        ? balance
        : bankMode === "none"
          ? 0
          : Math.sign(balance) *
            Math.min(Math.abs(balance), Number(bankMode) || 0);
    return {
      ...h,
      p,
      d,
      entry,
      ts,
      status,
      rate,
      off,
      pending,
      curso,
      future,
      worked: count || curso ? worked : 0,
      planned: off ? 0 : target,
      night:
        count && !p.provisional ? night(ns, mins(cfg.from), mins(cfg.to)) : 0,
      extra,
      late,
      early,
      rest,
      absent,
      adjust,
      debit,
      balance,
      bank,
      payable: extra - Math.max(0, bank),
      discount: debit + Math.min(0, bank),
    };
  }
  function rows(c, p, m) {
    return monthDays(m)
      .map((d) => calculate(c, p, d))
      .filter((r) => !r.off);
  }
  function company(name) {
    return {
      id: id(),
      name,
      cnpj: "",
      address: "",
      people: [],
      shifts: [
        {
          id: "s1",
          name: "Comercial",
          times: ["08:00", "12:00", "13:00", "17:00"],
        },
      ],
      scales: [
        {
          id: "w1",
          name: "Segunda a sexta",
          type: "week",
          base: today(),
          seq: ["", "s1", "s1", "s1", "s1", "s1", ""],
        },
      ],
      departments: [],
      sectors: [],
      costs: [],
      reasons: [
        "Atestado médico",
        "Ausência justificada",
        "Serviço externo",
        "Esquecimento",
        "Ajuste de ponto",
      ].map((name) => ({ id: id(), name })),
      holidays: [],
      nacionais: { ativo: true, fora: [] },
      leaves: [],
      devices: [],
      entries: {},
      original: [],
      audit: [],
      movements: [],
      settings: {
        late: 5,
        early: 5,
        rest: 5,
        extra: 5,
        from: "22:00",
        to: "05:00",
        normal: 50,
        sunday: 100,
        saturday: 50,
        off: 100,
        holiday: 100,
        start: "2000-01-01",
        end: "2099-12-31",
        credits: true,
        debits: true,
        payCode: "",
        code50: "050",
        code100: "100",
        codeNight: "025",
        codeDebit: "010",
      },
    };
  }
  function decodeClock(bytes) {
    const b = new Uint8Array(bytes);
    if (b[0] === 255 && b[1] === 254)
      return new TextDecoder("utf-16le").decode(b);
    if (b[0] === 254 && b[1] === 255)
      return new TextDecoder("utf-16be").decode(b);
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(b);
    } catch {
      if (
        new TextDecoder()
          .decode(b.slice(0, 100))
          .toLowerCase()
          .startsWith(aglHeader)
      )
        return new TextDecoder().decode(b);
      return new TextDecoder("windows-1252").decode(b);
    }
  }
  function txtStamp(raw) {
    const d = raw.trim();
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(d))
      return d.split("/").reverse().join("-");
    return d;
  }
  // AGL usa tabulações. O número sequencial não é o NSR de um AFD.
  const aglHeader = "no\ttmno\tenno\tname\tgmno\tmode\tdatetime";
  function readAGL(line) {
    const fields = line.split("\t").map((v) => v.trim());
    if (fields.map((v) => v.toLowerCase()).join("\t") === aglHeader)
      return { ignore: true, header: "agl" };
    ensure(fields.length === 7, "AGL precisa das sete colunas do relógio.");
    const [seq, terminal, employee, rawName, group, method, stamp] = fields;
    ensure(
      [seq, terminal, employee, group, method].every((v) =>
        /^\d{1,20}$/.test(v),
      ),
      "Código AGL inválido",
    );
    const parts = /^(\d{4})\/(\d\d)\/(\d\d) (\d\d:\d\d):([0-5]\d)$/.exec(stamp);
    ensure(parts, "Data ou horário AGL inválido");
    const damaged = /[\u0080-\u009f\uFFFD]/.test(rawName);
    const label = (damaged ? rawName.replace(/[^\x20-\x7e].*$/, "") : rawName)
      .replace(/\s+/g, " ")
      .trim();
    return {
      mode: "agl",
      identifier: terminal + ":" + employee,
      terminal,
      employee,
      seq,
      group,
      method,
      label: label || "Código " + employee,
      damaged: damaged || !label,
      d: parts.slice(1, 4).join("-"),
      t: parts[4],
      sec: parts[5],
      format: "AGL TXT",
    };
  }
  function aglRoster(c, files, links, range) {
    const roster = new Map(),
      codes = new Set(c.people.map((x) => x.code));
    for (const file of files) {
      let reading = false;
      for (const raw of file.text.replace(/^\uFEFF/, "").split(/\r\n?|\n/)) {
        if (raw.trim().toLowerCase() === aglHeader) {
          reading = true;
          continue;
        }
        if (!reading || !raw.trim()) continue;
        let a;
        try {
          a = readAGL(raw);
        } catch {
          continue;
        }
        if (
          !validDate(a.d) ||
          !validTime(a.t) ||
          a.d < "1900-01-01" ||
          a.d > "2200-12-31" ||
          a.d < range.from ||
          a.d > range.to
        )
          continue;
        const ref = "agl:" + a.identifier;
        if (!roster.has(ref))
          roster.set(ref, {
            ref,
            terminal: a.terminal,
            employee: a.employee,
            label: a.label,
            damaged: a.damaged,
            first: a.d,
            last: a.d,
            n: 0,
          });
        const rec = roster.get(ref);
        rec.n++;
        if (a.d < rec.first) rec.first = a.d;
        if (a.d > rec.last) rec.last = a.d;
        if (rec.label !== a.label) rec.conflict = true;
      }
    }
    for (const r of roster.values()) {
      const previous = c.aglLinks?.[r.ref];
      let choice = links.get(r.ref) ?? previous?.id;
      if (
        r.conflict ||
        (previous && previous.label !== r.label && !links.has(r.ref))
      ) {
        r.message = "Nome divergente para o código. Confira a origem.";
        continue;
      }
      if (choice === "skip") {
        r.excluded = true;
        continue;
      }
      if (choice && choice !== "create") {
        r.person = get(c.people, choice);
        if (!r.person) r.message = "Escolha outro cadastro.";
        continue;
      }
      if (previous) {
        r.message = "Vínculo existente. Confira o cadastro.";
        continue;
      }
      let code = r.employee;
      if (codes.has(code)) code = "AGL-" + r.terminal + "-" + r.employee;
      while (codes.has(code)) code += "A";
      codes.add(code);
      r.create = true;
      r.person = {
        id: id(),
        name: r.label,
        code,
        start: r.first,
        end: "",
        scale: "",
        provisional: true,
        holidays: true,
        aglCode: r.identifier,
        damaged: r.damaged,
      };
      try {
        checkPersonPeriod(c, r.person, null);
      } catch (e) {
        r.message = e.message;
      }
    }
    return roster;
  }

  function readRecord(line, hint) {
    if (hint === "agl" || line.trim().toLowerCase() === aglHeader)
      return readAGL(line);
    // Só interpreta registros de ponto com posições reconhecidas.
    if (/^\d{10}/.test(line) && !/[;,\t]/.test(line.slice(0, 10))) {
      const type = line[9],
        nsr = line.slice(0, 9);
      if (!["3", "7"].includes(type)) {
        if (
          ["1", "2", "4", "5", "6", "8", "9"].includes(type) &&
          line.length > 20 &&
          !/^\d{10,12}[\s;,\t]+(?:\d{2}\/|\d{4}-)/.test(line)
        )
          return { ignore: true };
      } else {
        const isoMatch = line
          .slice(10)
          .match(
            /^(\d{4}-\d{2}-\d{2})T(\d\d:\d\d):([0-5]\d)([+-]\d{2}:?\d{2}|Z)([\d ]{12})/,
          );
        if (isoMatch) {
          const [, d, t, sec, zone, doc] = isoMatch;
          ensure(/^\d{11,12}$/.test(doc.trim()), "CPF incompleto");
          return {
            mode: "cpf",
            identifier: doc.trim(),
            d,
            t,
            sec,
            zone,
            nsr,
            format: "AFD 671 · " + type,
          };
        }
        if (type === "3" && /^\d{34}\s*$/.test(line))
          return {
            mode: "pis",
            identifier: line.slice(22, 34),
            d:
              line.slice(14, 18) +
              "-" +
              line.slice(12, 14) +
              "-" +
              line.slice(10, 12),
            t: line.slice(18, 20) + ":" + line.slice(20, 22),
            nsr,
            format: "AFD 1510 · 3",
          };
      }
    }
    const plain = line.replaceAll('"', "").trim();
    const head = plain
      .split(/[;,\s|]+/)[0]
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    if (["matricula", "codigo", "pis", "cpf", "identificador"].includes(head))
      return {
        header: ["pis", "cpf"].includes(head) ? head : "code",
        ignore: true,
      };
    if (/^(?:assinatura|-----BEGIN |-----END )/i.test(plain))
      return { ignore: true };
    const pieces = plain.split(/[;,\s|]+/);
    if (pieces.length === 2 && pieces[1].includes("T"))
      pieces.splice(1, 1, ...pieces[1].split("T"));
    ensure(pieces.length === 3, "Formato não reconhecido");
    let [identifier, d, t] = pieces;
    if (/^\d{2}\/\d{2}\/\d{4}$|^\d{4}-\d{2}-\d{2}$/.test(identifier))
      [d, t, identifier] = pieces;
    ensure(
      /^[\w.-]{1,40}$/.test(identifier) && /^\d\d:\d\d(?::[0-5]\d)?$/.test(t),
      "Use identificador, data e HH:MM",
    );
    return {
      mode: hint || "code",
      identifier,
      d: txtStamp(d),
      t: t.slice(0, 5),
      sec: t.slice(6),
      format: "TXT / CSV",
    };
  }
  function personLookup(c) {
    const map = new Map();
    for (const x of c.people)
      for (const mode of ["code", "pis", "cpf"]) {
        if (!x[mode]) continue;
        const id = clockIdentity(mode, x[mode]);
        if (!map.has(id)) map.set(id, []);
        map.get(id).push(x);
      }
    return map;
  }
  function clockIdentity(mode, v) {
    const raw = String(v);
    return (
      mode +
      ":" +
      (mode === "code"
        ? raw
        : raw.replace(/\D/g, "").replace(/^0(?=\d{11}$)/, ""))
    );
  }
  function assignShift(c, p, civil, t) {
    const before = plus(civil, -1);
    const shiftAt = (d) =>
      schedule(c, p, d, c.entries[key(p, d)]).shift?.times || [];
    const prior = shiftAt(before),
      now = shiftAt(civil);
    const overnight = (ts) => ts.length > 1 && ts[0] > ts.at(-1);
    if (
      overnight(prior) &&
      active(p, before) &&
      mins(t) <= mins(prior.at(-1)) + 120 &&
      (!now.length || mins(t) < mins(now[0]) - 120)
    ) {
      return before;
    }
    if (overnight(now) && mins(t) < mins(now[0]) - 120)
      throw Error("Virada de dia ambígua. Confira na planilha.");
    return civil;
  }
  function parseClock(c, files, links = new Map(), hint = "code", range = {}) {
    const roster = aglRoster(c, files, links, range),
      exact = new Set(),
      lookup = personLookup(c),
      known = new Map(),
      records = [],
      unknown = new Map(),
      formats = new Set(),
      changes = {},
      original = [],
      errors = [],
      people = new Set(),
      groups = new Map();
    let skipped = 0,
      ignored = 0,
      excluded = 0;
    for (const a of c.original) {
      const sig = [a.person, a.civil || a.d, a.t].join("|");
      // No mesmo minuto pode haver uma batida do moviTec: quem se compara com o arquivo é a do relógio.
      if (!a.mt || !known.has(sig)) known.set(sig, a);
      if (a.agl) exact.add(sig + "|" + a.sec + "|" + a.agl.ref);
    }
    for (let index = 0; index < files.length; index++) {
      const file = files[index];
      let mode = hint;
      for (const [j, raw] of file.text
        .replace(/^\uFEFF/, "")
        .split(/\r\n?|\n/)
        .entries()) {
        if (!raw.trim()) continue;
        const item = { line: j + 1, file: file.name, index };
        try {
          const a = readRecord(raw, mode);
          if (a.ignore) {
            if (a.header) mode = a.header;
            ignored++;
            continue;
          }
          formats.add(a.format);
          Object.assign(item, a);
          ensure(
            validDate(a.d) &&
              validTime(a.t) &&
              a.d >= "1900-01-01" &&
              a.d <= "2200-12-31",
            "Data ou horário inválido",
          );
          if (
            (range.from && a.d < range.from) ||
            (range.to && a.d > range.to)
          ) {
            excluded++;
            delete item.format;
            continue;
          }
          const agl = a.mode === "agl",
            ref = "agl:" + a.identifier,
            record = agl ? roster.get(ref) : null;
          if (record?.excluded) {
            excluded++;
            delete item.format;
            continue;
          }
          if (agl)
            ensure(
              record?.person && !record.message,
              record?.message || "Confira o código AGL.",
            );
          const match = clockIdentity(a.mode, a.identifier);
          const found = lookup.get(match) || [];
          let p = agl
            ? record.person
            : found.length === 1
              ? found[0]
              : get(c.people, links.get(match));
          if (!p) {
            unknown.set(match, (unknown.get(match) || 0) + 1);
            throw Error(
              found.length > 1
                ? "Identificação ambígua"
                : "Funcionário não vinculado",
            );
          }
          item.person = p.id;
          item.name = p.name;
          item.code = p.code;
          const sig = [p.id, a.d, a.t].join("|"),
            seen = known.get(sig);
          const stamp = sig + "|" + a.sec + "|" + ref;
          if (agl && exact.has(stamp)) {
            item.state = "duplicate";
            skipped++;
            continue;
          }
          const repeatedMinute = agl && seen?.agl?.ref === ref;
          if (seen && !repeatedMinute) {
            ensure(
              !(a.nsr && seen.nsr && seen.nsr !== a.nsr) &&
                !(a.sec && seen.sec && seen.sec !== a.sec),
              "Batidas diferentes no mesmo minuto. Confira os originais.",
            );
            item.state = "duplicate";
            skipped++;
            continue;
          }
          const d = assignShift(c, p, a.d, a.t);
          item.day = d;
          ensure(active(p, d), "Fora do vínculo");
          assertOpen(c, d);
          const k = key(p, d),
            entry = c.entries[k] || {};
          ensure(
            !entry.edited,
            "Dia com ajustes manuais. Confira na planilha.",
          );
          ensure(
            repeatedMinute || !entry.times?.includes(a.t),
            "Horário existente no cartão",
          );
          const row = {
            ...(agl
              ? {
                  agl: {
                    ref,
                    seq: a.seq,
                    terminal: a.terminal,
                    employee: a.employee,
                    group: a.group,
                    method: a.method,
                  },
                }
              : {}),
            person: p.id,
            d,
            civil: a.d,
            t: a.t,
            sec: a.sec,
            zone: a.zone,
            nsr: a.nsr,
            source: a.format,
            file: file.name,
            line: j + 1,
          };
          if (!groups.has(k)) groups.set(k, []);
          groups.get(k).push({ item, row });
          known.set(sig, row);
          if (agl) exact.add(stamp);
        } catch (e) {
          item.state = "error";
          item.msg = e.message;
        } finally {
          if (item.state || item.format) records.push(item);
        }
      }
    }
    for (const [k, rows] of groups) {
      const x = c.entries[k] || {},
        rawTimes = [...(x.times || []), ...rows.map((v) => v.row.t)],
        ts = [...new Set(rawTimes)];
      const collision = ts.length !== rawTimes.length;
      if (collision) for (const v of rows) v.item.conflictMinute = true;
      try {
        ensure(
          ts.length <= 8,
          "Mais de oito horários no dia. Grupo não importado.",
        );
        if (
          rows.some((v) => v.row.d !== v.row.civil) ||
          x.times?.some((t, i) => i && t < x.times[i - 1])
        ) {
          const p = get(c.people, rows[0].row.person);
          const shift = schedule(c, p, rows[0].row.d, x).shift;
          const split = mins(shift.times[0]) - 120;
          const order = (t) => mins(t) + (mins(t) < split ? 1440 : 0);
          ts.sort((a, b) => order(a) - order(b));
          ensure(
            order(ts[0]) < 1440,
            "Saída noturna sem entrada no dia anterior.",
          );
        } else ts.sort();
        timeline(ts);
        changes[k] = {
          ...x,
          times: ts,
          ...(collision ? { minuteReview: true } : {}),
        };
        for (const { row, item } of rows) {
          item.state = "new";
          people.add(row.person);
          original.push(row);
        }
      } catch (e) {
        for (const { item } of rows) {
          item.state = "error";
          item.msg = e.message;
        }
      }
    }
    for (const r of records)
      if (r.state === "error")
        errors.push(r.file + " · " + r.line + " · " + r.msg);
    const dates = original.map((x) => x.d).sort();
    return {
      roster: [...roster.values()],
      minuteDays: Object.values(changes).filter((x) => x.minuteReview).length,
      records,
      changes,
      original,
      added: original,
      errors,
      skipped,
      ignored,
      excluded,
      unknown,
      formats: [...formats],
      employees: people.size,
      from: dates[0],
      to: dates.at(-1),
    };
  }
  function commitClock(c, result, names, device) {
    ensure(result.added.length, "Não há novos registros.");
    const identifier = id(),
      count = result.added.length;
    const before = {},
      after = {};
    for (const [k, entry] of Object.entries(result.changes)) {
      assertOpen(c, k.slice(-10));
      before[k] = c.entries[k] || null;
      after[k] = JSON.stringify(entry);
    }
    const batch = {
      id: identifier,
      excluded: result.excluded,
      device,
      at: new Date().toISOString(),
      names,
      count,
      errors: result.errors.length,
      duplicates: result.skipped,
      employees: result.employees,
      from: result.from,
      to: result.to,
      before,
      after,
    };
    if (result.roster?.length) {
      const used = new Set(result.original.map((a) => a.agl?.ref));
      const selected = result.roster.filter((v) => used.has(v.ref));
      for (const rec of selected) {
        if (rec.create) checkPersonPeriod(c, rec.person, null);
        ensure(
          !c.aglLinks?.[rec.ref] || c.aglLinks[rec.ref].id === rec.person.id,
          "O vínculo AGL já existe. Confira os cadastros.",
        );
      }
      c.aglLinks ??= {};
      for (const rec of selected) {
        if (rec.create) c.people.push(rec.person);
        c.aglLinks[rec.ref] = { id: rec.person.id, label: rec.label };
      }
      batch.minuteDays = result.minuteDays;
      batch.roster = selected.map((v) => ({ id: v.person.id, ref: v.ref }));
    }
    Object.assign(c.entries, result.changes);
    c.original = c.original.concat(
      result.original.map((a) => ({ ...a, batch: identifier })),
    );
    c.imports ??= [];
    c.imports.unshift(batch);
    return batch;
  }
  function undoClock(c, b, reason) {
    ensure(
      b && !b.undone && reason.trim(),
      "Informe o motivo do cancelamento.",
    );
    for (const [k, x] of Object.entries(b.after)) {
      assertOpen(c, k.slice(-10));
      ensure(
        JSON.stringify(c.entries[k]) === x,
        "Há alterações posteriores nesse lote. Revise os dias individualmente.",
      );
    }
    for (const [k, x] of Object.entries(b.before)) {
      if (x === null) delete c.entries[k];
      else c.entries[k] = x;
    }
    b.undone = new Date().toISOString();
    b.reason = reason;
    b.archived = c.original.filter((a) => a.batch === b.id);
    c.original = c.original.filter((a) => a.batch !== b.id);
  }
  function parseMarks(c, text) {
    return parseClock(c, [{ name: "Marcações", text }]);
  }

  // Todas as decisões de revisão são invalidadas se a apuração relevante mudar.
  function reviewKey(r) {
    return JSON.stringify([
      r.ts,
      r.planned,
      r.debit,
      r.adjust,
      r.bank,
      r.shift?.times,
      r.status,
    ]);
  }
  function reviewed(r) {
    return (
      r.debit > 0 && !r.pending && r.entry.review?.signature === reviewKey(r)
    );
  }
  function issue(r) {
    return r.pending || (r.debit > 0 && !reviewed(r));
  }
  function issueType(r) {
    return r.pending ? "missing" : r.absent ? "absent" : "late";
  }
  function assertOpen(c, d) {
    const month = d.slice(0, 7);
    ensure(
      !c.closed?.[month],
      "Competência " +
        month.split("-").reverse().join("/") +
        " encerrada. Reabra em Fechamento para fazer alterações.",
    );
  }
  function assertPeriod(c, a, b) {
    for (const k of Object.keys(c.closed || {}))
      if (overlap(a, b, k + "-01", monthDays(k).at(-1))) assertOpen(c, k);
  }
  function checkPersonPeriod(c, x, old) {
    for (const k of Object.keys(c.closed || {})) {
      const bounds = (a) =>
        a
          ? monthDays(k)
              .filter((d) => active(a, d))
              .join(",")
          : "";
      if (bounds(x) !== bounds(old)) assertOpen(c, k);
    }
  }
  function periodStats(c, m) {
    const all = c.people.flatMap((x) => rows(c, x, m));
    const people = [...new Set(all.map((r) => r.p))];
    const open = all
      .filter(issue)
      .sort(
        (a, b) =>
          Number(b.pending) - Number(a.pending) ||
          b.d.localeCompare(a.d) ||
          a.p.name.localeCompare(b.p.name, "pt-BR"),
      );
    const debits = open.filter((r) => !r.pending),
      incomplete = open.length - debits.length;
    const present = all.filter(
      (r) => !r.future && (r.planned > 0 || r.ts.length > 0),
    );
    return { all, people, open, debits, incomplete, present };
  }
  function closedSnapshot(c, m, stats, note) {
    ensure(m < today().slice(0, 7), "Aguarde o término do mês para fechar.");
    ensure(stats.people.length, "Sem vínculos no mês.");
    ensure(
      !stats.people.some((x) => x.provisional),
      "Complete os cadastros AGL antes de encerrar.",
    );
    ensure(!stats.open.length, "Resolva todas as pendências antes de fechar.");
    ensure(!c.closed?.[m], "Competência já encerrada.");
    const people = stats.people.map(
      ({ id, code, name, dept, scale, cost, holidays, start, end }) => ({
        id,
        code,
        name,
        dept,
        scale,
        cost,
        holidays,
        start,
        end,
      }),
    );
    return structuredClone({
      at: new Date().toISOString(),
      note,
      people,
      settings: c.settings,
      nacionais: c.nacionais,
      shifts: c.shifts,
      scales: c.scales,
      costs: c.costs,
      departments: c.departments,
    });
  }
  function validatePeriods(x, invalid) {
    if (x.closed === undefined) return;
    ensure(
      x.closed && typeof x.closed === "object" && !Array.isArray(x.closed),
      invalid,
    );
    for (const [month, rec] of Object.entries(x.closed)) {
      ensure(
        /^\d{4}-(0[1-9]|1[0-2])$/.test(month) &&
          month < today().slice(0, 7) &&
          rec &&
          typeof rec.at === "string" &&
          typeof rec.note === "string",
        invalid,
      );
      for (const k of ["people", "shifts", "scales", "departments", "costs"])
        ensure(Array.isArray(rec[k]), invalid);
      for (const [k, v] of Object.entries(company("").settings))
        ensure(typeof rec.settings[k] === typeof v, invalid);
      for (const person of rec.people)
        ensure(
          get(x.people, person.id) &&
            get(rec.scales, person.scale) &&
            typeof person.code === "string" &&
            typeof person.name === "string",
          invalid,
        );
      for (const a of rec.scales)
        ensure(
          Array.isArray(a.seq) && a.seq.length && a.seq.length <= 14,
          invalid,
        );
      for (const a of rec.shifts) timeline(a.times);
      ensure(!periodStats(x, month).open.length, invalid);
    }
  }
  function resolveBatch(c, items, mode, reason) {
    ensure(reason.trim(), "Informe uma justificativa.");
    ensure(
      items.length && ["excuse", "keep"].includes(mode),
      "Selecione débitos para revisar.",
    );
    const next = {};
    for (const row of items) {
      const r = calculate(c, row.p, row.d);
      assertOpen(c, r.d);
      ensure(
        r.debit > 0 &&
          !r.pending &&
          reviewKey(row) === reviewKey(r) &&
          !reviewed(r),
        "Seleção desatualizada. Confira os débitos.",
      );
      let v = { ...r.entry, times: r.ts, edited: true };
      if (mode === "excuse") {
        v.excuse = "all";
        v.reason = reason;
        delete v.review;
      } else
        v.review = {
          reason,
          signature: reviewKey(r),
          at: new Date().toISOString(),
        };
      next[key(r.p, r.d)] = v;
    }
    Object.assign(c.entries, next);
  }

  // ---- Banco de horas ----
  // Todos os dias com efeito no banco, dos lançamentos manuais e da planilha, em ordem de data.
  function extrato(c, x) {
    const ds = new Set(
      Object.keys(c.entries)
        .filter((z) => z.startsWith(x.id + "_"))
        .map((z) => z.slice(-10)),
    );
    for (const [month, rec] of Object.entries(c.closed || {})) {
      if (rec.settings.debits && get(rec.people, x.id))
        for (const d of monthDays(month)) ds.add(d);
    }
    if (c.settings.debits && !x.provisional) {
      const from = x.start > c.settings.start ? x.start : c.settings.start;
      let to = x.end && x.end < today() ? x.end : today();
      if (c.settings.end < to) to = c.settings.end;
      ensure(
        days(from, to) < 50000,
        "Vínculo acima de 136 anos. Confira a admissão.",
      );
      for (let d = from; d <= to; d = plus(d, 1)) ds.add(d);
    }
    return [
      ...c.movements.filter((a) => a.person === x.id),
      ...[...ds]
        .map((d) => calculate(c, x, d))
        .filter((r) => r.bank)
        .map((r) => ({
          d: r.d,
          desc: r.status + " · Planilha",
          value: r.bank,
        })),
    ].sort((a, b) => a.d.localeCompare(b.d));
  }

  // ---- Descanso mínimo ----
  // CLT, art. 66: 11 h entre duas jornadas. Art. 71: 1 h de intervalo quando o trabalho passa de 6 h e
  // 15 min quando passa de 4 h. O TST tolera até 5 min a menos no intervalo. São avisos: não mudam o cálculo.
  function descansos(c, p, m) {
    const avisos = [];
    const jornada = (d) => {
      if (!active(p, d)) return null;
      const ts = c.entries[key(p, d)]?.times || [];
      if (!ts.length || ts.length % 2) return null;
      return timeline(ts);
    };
    for (const d of monthDays(m)) {
      const ns = jornada(d);
      if (!ns) continue;
      const antes = jornada(plus(d, -1));
      if (antes) {
        const livre = 1440 + ns[0] - antes.at(-1);
        if (livre < 660)
          avisos.push({ p, d, tipo: "jornadas", minutos: livre, minimo: 660 });
      }
      const total = duration(ns),
        minimo = total > 360 ? 60 : total > 240 ? 15 : 0;
      if (!minimo) continue;
      let maior = 0;
      for (let i = 2; i < ns.length; i += 2)
        maior = Math.max(maior, ns[i] - ns[i - 1]);
      if (maior < minimo - 5)
        avisos.push({ p, d, tipo: "intervalo", minutos: maior, minimo });
    }
    return avisos;
  }
  const textoDescanso = (a) =>
    a.tipo === "jornadas"
      ? `Só ${hm(a.minutos)} de descanso entre as jornadas (mínimo ${hm(a.minimo)})`
      : a.minutos
        ? `Intervalo de ${hm(a.minutos)} (mínimo ${hm(a.minimo)})`
        : `Sem intervalo (mínimo ${hm(a.minimo)})`;

  // ---- Custo das horas ----
  // c.valores = { noturno: % do adicional, pessoas: { id: valor da hora em centavos } }. Só chega a quem vê o
  // financeiro. É uma prévia do que o ponto gera além do salário: sem encargos e sem reflexo no descanso semanal.
  function custoHoras(c, m) {
    const adicional = c.valores?.noturno ?? 20,
      linhas = [];
    for (const x of c.people) {
      const rs = rows(c, x, m);
      if (!rs.length) continue;
      const hora = c.valores?.pessoas?.[x.id] || 0,
        extras = {};
      for (const r of rs)
        if (r.payable) extras[r.rate] = (extras[r.rate] || 0) + r.payable;
      const noite = sum(rs, "night"),
        desconto = sum(rs, "discount");
      let valorExtra = 0;
      for (const [taxa, min] of Object.entries(extras))
        valorExtra += (min / 60) * hora * (1 + taxa / 100);
      linhas.push({
        p: x,
        hora,
        extras,
        minutosExtra: sum(rs, "payable"),
        noite,
        desconto,
        valorExtra: Math.round(valorExtra),
        valorNoite: Math.round((noite / 60) * hora * (adicional / 100)),
      });
    }
    const conta = linhas.filter((l) => l.minutosExtra || l.noite);
    return {
      linhas,
      adicional,
      semValor: conta.filter((l) => !l.hora),
      pessoas: conta.filter((l) => l.hora).length,
      total: linhas.reduce((v, l) => v + l.valorExtra + l.valorNoite, 0),
    };
  }

  // ---- Gravação em partes ----
  // O banco guarda cada empresa em partes: "cadastro", "dia:AAAA-MM-DD", "orig:AAAA-MM-DD", "fechado:AAAA-MM",
  // "lote:<id>", "valores" e "auditoria" (linhas de um backup antigo). Só as partes que mudaram são enviadas.
  const FORA_DO_CADASTRO = [
    "entries",
    "original",
    "imports",
    "closed",
    "valores",
    "audit",
    "antigas",
  ];
  function partirEmpresa(x) {
    const partes = {},
      dias = {},
      originais = {},
      cadastro = {};
    for (const [k, v] of Object.entries(x))
      if (!FORA_DO_CADASTRO.includes(k)) cadastro[k] = v;
    for (const k of Object.keys(x.entries).sort())
      (dias[k.slice(-10)] ??= {})[k.slice(0, -11)] = x.entries[k];
    for (const a of x.original) (originais[a.d] ??= []).push(a);
    partes.cadastro = cadastro;
    for (const [d, v] of Object.entries(dias)) partes["dia:" + d] = v;
    for (const [d, v] of Object.entries(originais)) partes["orig:" + d] = v;
    for (const b of x.imports || []) partes["lote:" + b.id] = b;
    for (const [m, v] of Object.entries(x.closed || {}))
      partes["fechado:" + m] = v;
    if (x.valores) partes.valores = x.valores;
    if (x.antigas?.length) partes.auditoria = x.antigas;
    for (const k of Object.keys(partes)) partes[k] = JSON.stringify(partes[k]);
    return partes;
  }
  function juntarEmpresa(partes) {
    const x = { ...partes.cadastro, entries: {}, original: [], audit: [] },
      lotes = [],
      fechados = {};
    for (const k of Object.keys(partes).sort()) {
      const v = partes[k];
      if (v === null || v === undefined) continue;
      if (k.startsWith("dia:"))
        for (const [pessoa, e] of Object.entries(v))
          x.entries[pessoa + "_" + k.slice(4)] = e;
      else if (k.startsWith("orig:")) for (const a of v) x.original.push(a);
      else if (k.startsWith("lote:")) lotes.push(v);
      else if (k.startsWith("fechado:")) fechados[k.slice(8)] = v;
      else if (k === "valores") x.valores = v;
      else if (k === "auditoria") x.antigas = v;
    }
    if (lotes.length)
      x.imports = lotes.sort((a, b) => b.at.localeCompare(a.at));
    if (Object.keys(fechados).length) x.closed = fechados;
    return x;
  }
  // Partes de "agora" diferentes das que o banco tem. null = a parte ficou vazia.
  function partesMudadas(antes, agora) {
    const mudou = {};
    for (const [k, texto] of Object.entries(agora))
      if (antes[k] !== texto) mudou[k] = JSON.parse(texto);
    for (const k of Object.keys(antes)) if (!(k in agora)) mudou[k] = null;
    return mudou;
  }

  // ---- Edição ao mesmo tempo ----
  // Junta a alteração desta tela com a que outra pessoa gravou antes. base = o que as duas tinham em comum.
  // Mexeram em coisas diferentes: as duas ficam. No mesmo registro: vale a do outro e o choque é informado.
  function mesclarEmpresa(base, meu, deles) {
    const choques = [];
    const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const escolher = (b, m, d, tipo, k) => {
      if (igual(m, b)) return d;
      if (igual(d, b) || igual(m, d)) return m;
      choques.push({ tipo, chave: k });
      return d;
    };
    const porChave = (b, m, d, tipo, dentro) => {
      if (b === undefined && m === undefined && d === undefined) return d;
      const r = {};
      for (const k of new Set([
        ...Object.keys(d || {}),
        ...Object.keys(m || {}),
      ])) {
        const v = (dentro || escolher)(b?.[k], m?.[k], d?.[k], tipo, k);
        if (v !== undefined) r[k] = v;
      }
      return r;
    };
    const campos = (b, m, d, tipo, k) =>
      b && m && d
        ? porChave(b, m, d, tipo, (x, y, z) => escolher(x, y, z, tipo, k))
        : escolher(b, m, d, tipo, k);
    const lista = (b, m, d, tipo, dentro) => {
      const mapa = (xs) => Object.fromEntries((xs || []).map((x) => [x.id, x]));
      if (b === undefined && m === undefined && d === undefined) return d;
      return Object.values(porChave(mapa(b), mapa(m), mapa(d), tipo, dentro));
    };
    const linhas = (b, m, d) => {
      const diferenca = (x) => {
        const n = new Map();
        for (const a of x)
          n.set(JSON.stringify(a), (n.get(JSON.stringify(a)) || 0) + 1);
        for (const a of b)
          n.set(JSON.stringify(a), (n.get(JSON.stringify(a)) || 0) - 1);
        return n;
      };
      const conta = diferenca(m),
        r = [];
      // A mesma gravação que já chegou ao banco (a resposta se perdeu no caminho) não entra duas vezes.
      for (const [k, n] of diferenca(d))
        if (n > 0 && conta.get(k) > 0)
          conta.set(k, Math.max(0, conta.get(k) - n));
      for (const a of d) {
        const k = JSON.stringify(a);
        if (conta.get(k) < 0) conta.set(k, conta.get(k) + 1);
        else r.push(a);
      }
      for (const a of m) {
        const k = JSON.stringify(a);
        if (conta.get(k) > 0) {
          conta.set(k, conta.get(k) - 1);
          r.push(a);
        }
      }
      return r;
    };
    // O técnico bateu o ponto do dia que esta tela estava ajustando: o ajuste fica e a batida entra nele.
    const tinhaMt = new Set((base.original || []).map((a) => a.mt)),
      batidasDeles = (deles.original || []).filter(
        (a) => a.mt && !tinhaMt.has(a.mt),
      );
    const dia = (b, m, d, tipo, k) => {
      if (!igual(m, b) && !igual(d, b)) {
        const novas = batidasDeles.filter((a) => a.person + "_" + a.d === k),
          comElas = (x) => novas.reduce((v, a) => porBatida(v, a), x);
        if (novas.length && igual(comElas(b), d)) return comElas(m);
      }
      return escolher(b, m, d, tipo, k);
    };
    const r = {};
    for (const k of new Set([
      ...Object.keys(deles),
      ...Object.keys(meu),
      ...Object.keys(base),
    ])) {
      const [b, m, d] = [base[k], meu[k], deles[k]];
      if (k === "audit") r[k] = m;
      else if (k === "original") r[k] = linhas(b || [], m || [], d || []);
      else if (k === "entries") r[k] = porChave(b, m, d, k, dia);
      else if (k === "closed" || k.endsWith("Links"))
        r[k] = porChave(b, m, d, k);
      else if (k === "settings") r[k] = porChave(b, m, d, k);
      else if (k === "valores")
        r[k] = porChave(b, m, d, k, (x, y, z, t, i) =>
          i === "pessoas" ? porChave(x, y, z, t) : escolher(x, y, z, t, i),
        );
      else if (k === "people") r[k] = lista(b, m, d, k, campos);
      else if ([b, m, d].some((v) => Array.isArray(v) && v[0]?.id))
        r[k] = lista(b, m, d, k);
      else r[k] = escolher(b, m, d, "dados", k);
      if (r[k] === undefined) delete r[k];
    }
    // Fechar e reabrir dependem de tudo o que está no mês: aí não se junta, refaz. Os dias dos outros meses
    // não contam: a equipe continua batendo o ponto enquanto alguém fecha o mês passado.
    const meses = (x) => Object.keys(x.closed || {}).sort();
    const trocou = (a, b) => {
      const [x, y] = [meses(a), meses(b)];
      return [
        ...x.filter((k) => !y.includes(k)),
        ...y.filter((k) => !x.includes(k)),
      ];
    };
    const deuFechado = trocou(base, deles),
      meuFechado = trocou(base, meu),
      partesBase =
        (meuFechado.length || deuFechado.length) && partirEmpresa(base),
      mudou = (x) => Object.keys(partesMudadas(partesBase, partirEmpresa(x))),
      ehDia = (k) => /^(dia|orig):/.test(k),
      mesDe = (k) => k.slice(k.indexOf(":") + 1).slice(0, 7);
    if (
      meuFechado.length &&
      mudou(deles).some((k) => !ehDia(k) || meuFechado.includes(mesDe(k)))
    )
      choques.push({ tipo: "closed", chave: meuFechado[0] });
    if (deuFechado.length) {
      const atinge = mudou(meu).some(
        (k) =>
          (ehDia(k) && deuFechado.includes(mesDe(k))) ||
          (k === "cadastro" &&
            ["people", "leaves", "holidays", "movements", "nacionais"].some(
              (z) => !igual(base[z], meu[z]),
            )),
      );
      if (atinge) choques.push({ tipo: "closed", chave: deuFechado[0] });
    }
    // As duas telas incluíram a mesma coisa: não duplica cadastro nem marcação.
    const novos = (de, x) => {
      const tinha = new Set((de || []).map((a) => JSON.stringify(a)));
      return (x || []).filter((a) => !tinha.has(JSON.stringify(a)));
    };
    const marca = (a) =>
      [a.person, a.civil || a.d, a.t, a.sec, a.mt, a.nsr].join("|");
    const incluidas = novos(base.original, deles.original);
    const jaTem = new Set(incluidas.map(marca));
    const repetida =
      jaTem.size &&
      novos(incluidas, novos(base.original, meu.original)).find((a) =>
        jaTem.has(marca(a)),
      );
    if (repetida) choques.push({ tipo: "original", chave: repetida.d });
    const ids = new Set((base.people || []).map((a) => a.id));
    for (const a of (meu.people || []).filter((a) => !ids.has(a.id)))
      if (
        (deles.people || []).some(
          (b) =>
            b.id !== a.id &&
            ["code", "cpf", "pis"].some((k) => a[k] && a[k] === b[k]),
        )
      )
        choques.push({ tipo: "people", chave: a.id, nome: a.name });
    if (r.imports) r.imports.sort((a, b) => b.at.localeCompare(a.at));
    return { empresa: r, choques };
  }

  // ---- Batidas do moviTec ----
  // Vínculo: c.movitecLinks["movitec:<id do técnico>"] = { id: <funcionário>, label }.
  // Elas entram sozinhas, na hora em que o técnico bate (api/_ponto.js). Toda batida de técnico vinculado vira
  // uma marcação original, com o número dela em c.original[].mt, e o horário entra no dia. Só ficam de fora:
  const FORA = {
    vinculo: "Sem vínculo",
    antes: "Antes do início",
    depois: "Depois da rescisão",
    fechado: "Mês fechado",
  };
  // Destas alguém precisa cuidar: acertar a rescisão ou reabrir o mês. A do técnico sem vínculo fica à parte
  // (o cadastro dele é que falta) e a de antes do início da contagem não entra mesmo.
  const PARADAS = ["depois", "fechado"];
  // O dia com mais uma batida (o mesmo objeto, se o horário já estava nele). O que o escritório ajustou não
  // muda: num dia ajustado só entra o horário que vem depois de todos os outros. O que não couber fica nos
  // originais e o dia vai para Pendências (newMarks), onde uma pessoa decide.
  function porBatida(x = {}, { d, civil, t }, conferir) {
    const ts = x.times || [];
    if (ts.includes(t)) return x;
    const ns = timeline(ts),
      n = mins(t) + days(d, civil) * 1440,
      i = ns.filter((v) => v < n).length,
      com = (xs, v) => [...xs.slice(0, i), v, ...xs.slice(i)],
      times = com(ts, t);
    let cabe = !conferir && ts.length < 8 && (!x.edited || i === ts.length);
    try {
      // A saída da madrugada sem a entrada da véspera seria lida como o começo do dia.
      cabe &&= String(timeline(times)) === String(com(ns, n));
    } catch {
      cabe = false;
    }
    return cabe ? { ...x, times } : { ...x, times: ts, newMarks: true };
  }
  // itens: o que acontece com cada batida, pelo número dela e em ordem de horário. estado = "dentro" (já está
  // no ponto), "entra" (changes e original trazem o que muda) ou "fora" (motivo = uma das chaves de FORA).
  function lerMovitec(c, batidas) {
    const dentro = new Map(
        c.original.filter((a) => a.mt).map((a) => [a.mt, a]),
      ),
      ordem = (b) => b.data + b.hora,
      itens = new Map(),
      changes = {},
      original = [];
    for (const b of [...batidas].sort((x, y) =>
      ordem(x).localeCompare(ordem(y)),
    )) {
      const it = { b, estado: "dentro", row: dentro.get(b.id) };
      itens.set(b.id, it);
      if (it.row) continue;
      it.estado = "fora";
      const p = get(
          c.people,
          c.movitecLinks?.["movitec:" + b.tecnico_id]?.id,
        ),
        t = b.hora.slice(0, 5);
      if (!p) {
        it.motivo = "vinculo";
        continue;
      }
      let d = b.data,
        conferir = false;
      try {
        d = assignShift(c, p, b.data, t);
      } catch {
        conferir = true; // virada de dia ambígua
      }
      if (!active(p, d)) it.motivo = d < p.start ? "antes" : "depois";
      else if (c.closed?.[d.slice(0, 7)]) it.motivo = "fechado";
      if (it.motivo) {
        it.parada = PARADAS.includes(it.motivo);
        continue;
      }
      const row = {
          person: p.id,
          d,
          civil: b.data,
          t,
          sec: b.hora.slice(6),
          zone: "-0300",
          source: "moviTec",
          mt: b.id,
          ...(b.offline ? { offline: true } : {}),
        },
        k = key(p, d),
        antes = changes[k] || c.entries[k],
        depois = porBatida(antes, row, conferir);
      original.push(row);
      if (depois !== antes) changes[k] = depois;
      Object.assign(it, {
        estado: "entra",
        row,
        p,
        conferir: !depois.times.includes(t),
      });
    }
    return { itens, changes, original };
  }
  // A empresa com as batidas que ainda não entraram. Não grava nada.
  function comBatidas(c, batidas) {
    const { changes, original } = lerMovitec(c, batidas);
    if (!original.length) return c;
    return {
      ...c,
      entries: { ...c.entries, ...changes },
      original: c.original.concat(original),
    };
  }
  const batidasParadas = (c, batidas) =>
    [...lerMovitec(c, batidas).itens.values()].filter((it) => it.parada);
  // O que vai para o histórico: uma linha por batida e, se entrarem várias juntas, o total na frente.
  function textoBatidas({ itens }) {
    const linhas = [...itens.values()]
      .filter((it) => it.estado === "entra")
      .map(
        ({ b, p, conferir }) =>
          `Batida do moviTec · ${p.name} · ${fmt(b.data)} às ${b.hora.slice(0, 5)}` +
          (b.offline ? " · sem internet" : "") +
          (conferir ? " · conferir o dia" : ""),
      );
    return linhas.length > 1
      ? [linhas.length + " batidas do moviTec", ...linhas]
      : linhas;
  }

  // ---- Pendências e avisos ----
  function pendencias(c, de, ate) {
    const lista = [];
    for (const p of c.people)
      for (let d = de; d <= ate; d = plus(d, 1)) {
        const r = calculate(c, p, d);
        if (!r.off && issue(r)) lista.push(r);
      }
    return lista;
  }
  function ocorrencia(r) {
    if (r.entry.minuteReview) return "batidas no mesmo minuto";
    if (r.entry.newMarks) return "batidas do moviTec para conferir";
    if (r.pending) return "ponto incompleto (" + r.ts.join(", ") + ")";
    if (r.adjust) return "débito de " + hm(r.debit);
    if (r.absent) return "falta";
    return (
      [
        r.late && "atraso de " + hm(r.late),
        r.rest && "intervalo " + hm(r.rest) + " maior",
        r.early && "saída " + hm(r.early) + " antes",
      ]
        .filter(Boolean)
        .join(", ") || "débito de " + hm(r.debit)
    );
  }
  // O resumo cobre do último dia de envio até ontem: na segunda-feira, entram sexta, sábado e domingo.
  function periodoResumo(hoje, dias) {
    let de = plus(hoje, -1);
    for (let i = 0; i < 6 && !dias.includes(week(de)); i++) de = plus(de, -1);
    return { de, ate: plus(hoje, -1) };
  }
  const diaCurto = (d) =>
    weekday[week(d)].toLowerCase() + ", " + fmt(d).slice(0, 5);
  // Texto do resumo no WhatsApp. "" = nada para avisar.
  function textoResumo(empresas, batidas, de, ate) {
    const varias = empresas.length > 1,
      varios = de !== ate,
      blocos = [];
    const lista = (titulo, itens) =>
      itens.length
        ? [
            `*${titulo} (${itens.length})*`,
            ...itens.slice(0, 15).map((t) => "• " + t),
            ...(itens.length > 15 ? [`… e mais ${itens.length - 15}`] : []),
          ].join("\n")
        : "";
    for (const empresa of empresas) {
      const paradas = batidasParadas(empresa, batidas).filter(
          (it) => it.b.data <= ate,
        ).length,
        c = comBatidas(empresa, batidas),
        quem = (p, d) => p.name + (varios ? ` (${diaCurto(d)})` : ""),
        corrigir = pendencias(c, de, ate),
        extras = [],
        curtos = [];
      for (const p of c.people)
        for (let d = de; d <= ate; d = plus(d, 1)) {
          const r = calculate(c, p, d);
          if (!r.off && r.extra) extras.push(quem(p, d) + ": " + hm(r.extra));
        }
      for (const mes of new Set([de.slice(0, 7), ate.slice(0, 7)]))
        for (const p of c.people)
          for (const a of descansos(c, p, mes))
            if (a.d >= de && a.d <= ate)
              curtos.push(quem(p, a.d) + ": " + textoDescanso(a).toLowerCase());
      const mes = ate.slice(0, 7),
        noMes =
          pendencias(c, mes + "-01", ate).length -
          corrigir.filter((r) => r.d.startsWith(mes)).length;
      const partes = [
        lista(
          "Para corrigir",
          corrigir.map((r) => quem(r.p, r.d) + ": " + ocorrencia(r)),
        ),
        lista("Horas extras", extras),
        lista("Descanso abaixo do mínimo", curtos),
        [
          noMes > 0
            ? noMes === 1
              ? "Mais 1 pendência de dias anteriores neste mês."
              : `Mais ${noMes} pendências de dias anteriores neste mês.`
            : "",
          paradas
            ? paradas === 1
              ? "1 batida do moviTec ficou de fora: veja em Importações."
              : `${paradas} batidas do moviTec ficaram de fora: veja em Importações.`
            : "",
        ]
          .filter(Boolean)
          .join("\n"),
      ].filter(Boolean);
      if (partes.length)
        blocos.push(
          (varias ? `🏢 *${empresa.name}*\n\n` : "") + partes.join("\n\n"),
        );
    }
    if (!blocos.length) return "";
    return (
      `🕘 *Ponto de ${diaCurto(de)}${varios ? " a " + diaCurto(ate) : ""}*\n\n` +
      blocos.join("\n\n") +
      "\n\nTrate em MoviOne, no NexoPonto."
    );
  }
  // Técnicos que já deviam ter batido a entrada ou a saída. c já com as batidas do dia (comBatidas).
  // Entrada: até 1 h depois do primeiro aviso. Saída: até 2 h. No turno da noite, olha também o dia anterior.
  function lembretes(c, espera) {
    const agora = relogio(),
      hoje = iso(agora),
      minutos = agora.getHours() * 60 + agora.getMinutes(),
      lista = [];
    for (const [ref, l] of Object.entries(c.movitecLinks || {})) {
      const p = get(c.people, l.id);
      if (!p || p.provisional) continue;
      for (const d of [plus(hoje, -1), hoje]) {
        if (c.closed?.[d.slice(0, 7)]) continue;
        const r = calculate(c, p, d);
        if (r.off || !r.shift || !r.planned) continue;
        if (r.entry.minuteReview || r.entry.newMarks) continue;
        const t = minutos + (d === hoje ? 0 : 1440),
          horas = timeline(r.shift.times),
          passou = (n, limite) => t >= n + espera && t < n + espera + limite;
        const tipo =
          !r.ts.length && passou(horas[0], 60)
            ? "entrada"
            : r.ts.length % 2 && passou(horas.at(-1), 120)
              ? "saida"
              : "";
        if (tipo)
          lista.push({
            tipo,
            tecnico_id: Number(ref.slice(8)),
            p,
            d,
            hora: tipo === "entrada" ? r.shift.times[0] : r.shift.times.at(-1),
          });
      }
    }
    return lista;
  }
  // Selo do NexoPonto no menu do MoviOne. recente = resposta de ponto_recente(1º dia do mês passado).
  // paradas = batidas do moviTec que ficaram de fora e só entram se alguém resolver.
  function situacaoDoPonto(recente) {
    const mes = today().slice(0, 7);
    let pendentes = 0,
      paradas = 0,
      pessoas = 0;
    for (const e of recente.empresas) {
      const antes = juntarEmpresa(e.partes),
        c = comBatidas(antes, recente.batidas);
      paradas += batidasParadas(antes, recente.batidas).length;
      pessoas += c.people.length;
      const de = c.closed?.[monthAdd(mes, -1)] ? mes : monthAdd(mes, -1);
      pendentes += pendencias(c, de + "-01", today()).length;
    }
    return { pendentes, paradas, pessoas, empresas: recente.empresas.length };
  }

  // ---- Ponto × OS ----
  // dados = resposta de ponto_os_periodo. Uma linha por técnico e dia com ponto ou com OS.
  // "conferir" traz o que não bate: OS em dia sem ponto, fora do horário batido ou no intervalo.
  function pontoOS(c, dados, de, ate, folga = 10) {
    const dias = new Map(),
      tecnicos = new Map();
    for (const [ref, l] of Object.entries(c.movitecLinks || {})) {
      const p = get(c.people, l.id);
      if (p) tecnicos.set(Number(ref.slice(8)), p);
    }
    const linha = (tec, p, d) => {
      const k = tec + "|" + d;
      if (!dias.has(k))
        dias.set(k, {
          tecnico_id: tec,
          p,
          d,
          r: calculate(c, p, d),
          os: [],
          gps: null,
          conferir: [],
        });
      return dias.get(k);
    };
    // A OS da madrugada é do turno que começou na véspera.
    const jornada = (p, dia, hora) => {
      try {
        return assignShift(c, p, dia, hora);
      } catch {
        return dia;
      }
    };
    const semVinculo = new Set();
    for (const o of dados.os || []) {
      const p = tecnicos.get(o.tecnico_id);
      if (!p) {
        semVinculo.add(o.tecnico_id);
        continue;
      }
      const quando = o.ini || o.fim,
        d = jornada(p, quando.slice(0, 10), quando.slice(11));
      if (d < de || d > ate) continue;
      const minuto = (s) =>
          s && days(d, s.slice(0, 10)) * 1440 + mins(s.slice(11)),
        ini = minuto(o.ini);
      let fim = minuto(o.fim);
      // Encerrada muito depois: o técnico esqueceu aberta. O fim não diz nada sobre a jornada.
      if (fim !== undefined && fim !== null && fim - (ini ?? fim) > 960)
        fim = null;
      linha(o.tecnico_id, p, d).os.push({
        ...o,
        i: ini || ini === 0 ? ini : null,
        f: fim || fim === 0 ? fim : null,
      });
    }
    for (const g of dados.gps || []) {
      const p = tecnicos.get(g.tecnico_id);
      if (p && g.data >= de && g.data <= ate)
        linha(g.tecnico_id, p, g.data).gps = g;
    }
    for (const [tec, p] of tecnicos)
      for (let d = de; d <= ate; d = plus(d, 1))
        if (c.entries[key(p, d)]?.times?.length) linha(tec, p, d);
    for (const x of dias.values()) {
      const ns = timeline(x.r.ts),
        avisar = (tipo, o, minutos = 0) =>
          x.conferir.push({ tipo, numero: o?.numero, minutos });
      x.os.sort((a, b) => (a.i ?? a.f) - (b.i ?? b.f));
      if (!ns.length) {
        if (x.os.length) avisar("sem_ponto", null, x.os.length);
        continue;
      }
      if (!x.os.length) {
        x.semOS = !!x.r.worked;
        continue;
      }
      const aberto = ns.length % 2;
      for (const o of x.os) {
        const pontos = [o.i, o.f].filter((n) => n !== null);
        const antes = Math.max(...pontos.map((n) => ns[0] - n)),
          depois = aberto ? 0 : Math.max(...pontos.map((n) => n - ns.at(-1)));
        if (antes > folga) avisar("antes", o, antes);
        if (depois > folga) avisar("depois", o, depois);
        for (let i = 2; i < ns.length; i += 2)
          if (pontos.some((n) => n > ns[i - 1] + folga && n < ns[i] - folga)) {
            avisar("intervalo", o);
            break;
          }
      }
    }
    return {
      linhas: [...dias.values()].sort(
        (a, b) =>
          b.d.localeCompare(a.d) || a.p.name.localeCompare(b.p.name, "pt-BR"),
      ),
      semVinculo: [...semVinculo],
      tecnicos,
    };
  }
  const textoPontoOS = (a) =>
    ({
      sem_ponto:
        a.minutos === 1
          ? "1 OS em dia sem ponto"
          : a.minutos + " OS em dia sem ponto",
      antes: `OS ${a.numero}: trabalho ${hm(a.minutos)} antes da entrada`,
      depois: `OS ${a.numero}: trabalho até ${hm(a.minutos)} depois da saída`,
      intervalo: `OS ${a.numero}: trabalho durante o intervalo`,
    })[a.tipo];

  const api = {
    ensure,
    timeline,
    duration,
    night,
    feriadosNacionais,
    feriadoNacional,
    schedule,
    calculate,
    rows,
    company,
    decodeClock,
    txtStamp,
    readAGL,
    aglRoster,
    readRecord,
    personLookup,
    clockIdentity,
    assignShift,
    parseClock,
    commitClock,
    undoClock,
    parseMarks,
    reviewKey,
    reviewed,
    issue,
    issueType,
    assertOpen,
    assertPeriod,
    checkPersonPeriod,
    periodStats,
    closedSnapshot,
    validatePeriods,
    resolveBatch,
    extrato,
    descansos,
    custoHoras,
    partirEmpresa,
    juntarEmpresa,
    partesMudadas,
    mesclarEmpresa,
    lerMovitec,
    comBatidas,
    textoBatidas,
    pendencias,
    ocorrencia,
    periodoResumo,
    textoResumo,
    lembretes,
    situacaoDoPonto,
    pontoOS,
    usarRelogio,
    pad,
    iso,
    today,
    date,
    week,
    days,
    plus,
    monthAdd,
    monthDays,
    fmt,
    mins,
    hm,
    id,
    validTime,
    validDate,
    active,
    overlap,
    get,
    key,
    sum,
    weekday,
    aglHeader,
    textoDescanso,
    FORA,
    textoPontoOS,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else raiz.PontoNucleo = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
