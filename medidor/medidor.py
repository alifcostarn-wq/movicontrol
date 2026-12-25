#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Medidor de velocidade do MoviOne.

Roda num servidor da empresa com endereço fixo e mostra, na tela do MoviOne, do
MoviTalk e do moviTec, quanto um cliente está usando agora, por até 5 minutos.

  - Só faz conexões de SAÍDA: não abre porta nenhuma neste servidor.
  - Só LÊ o MikroTik: o usuário criado lá tem as permissões "read" e "api" e só
    entra a partir do endereço deste servidor. A conversa é cifrada (api-ssl).
  - Na primeira conexão guarda a identidade (o certificado) do MikroTik. Se ela
    mudar, para e avisa, antes de mandar a senha.
  - Do cliente recebe só o login, e não escreve esse login em lugar nenhum.

Usa só o que já vem com o Python 3.6 ou mais novo.

  medidor.py --parear CODIGO   liga este servidor ao MoviOne (feito pelo instalador)
  medidor.py --assistente      mostra os comandos do MikroTik e testa a ligação
  medidor.py --servico         fica ligado, atendendo os pedidos
  medidor.py --testar          testa a ligação com o MikroTik e sai
  medidor.py --novo-certificado  aceita a identidade nova do MikroTik (se foi trocada de propósito)
"""
import asyncio
import base64
import hashlib
import http.client
import io
import json
import os
import re
import secrets
import socket
import ssl
import struct
import subprocess
import sys
import time
import urllib.parse

VERSAO = '1'
# o endereço e a chave pública do banco, os mesmos que as páginas do MoviOne já usam
API = 'https://mgtetsmcswdtvsgewcen.supabase.co'
CHAVE = 'sb_publishable_sJbQFk74Yhxw9Mnt6r3Piw_ahaydtFQ'
CONFIG = '/etc/movione-medidor.json'
ESTADO = '/var/lib/movione-medidor'
NOME = 'mv-medidor'            # usuário, grupo, certificado e regra criados no MikroTik
DURA = 300                     # segundos de cada leitura
AO_MESMO_TEMPO = 4
SEM_NINGUEM = 25               # sem nenhuma tela olhando por este tempo, para

FALHAS = {
    'porta_fechada': 'O MikroTik não respondeu na porta segura (%s).',
    'porta_incompleta': 'O MikroTik respondeu, mas a porta segura ainda não está pronta: falta o certificado ou a liberação deste servidor (%s).',
    'certificado_mudou': 'A identidade do MikroTik mudou. Por segurança, parei antes de mandar a senha.',
    'senha_recusada': 'O MikroTik recusou o usuário ou a senha.',
    'sem_permissao': 'O usuário do MikroTik entrou, mas não tem permissão para ler.',
    'sem_pppoe': 'Entrei no MikroTik, mas ele não tem nenhum cliente PPPoE ligado.',
    'conexao_caiu': 'A conexão com o MikroTik caiu no meio da leitura.',
}


def log(texto):
    print(time.strftime('%d/%m %H:%M:%S ') + texto, flush=True)


class Falha(Exception):
    """Algo que a tela e o suporte precisam saber: um código curto e o detalhe."""

    def __init__(self, situacao, detalhe=''):
        super().__init__(situacao)
        self.situacao, self.detalhe = situacao, str(detalhe or '')[:180]

    def texto(self):
        t = FALHAS.get(self.situacao, self.situacao)
        return t % (self.detalhe or 'sem resposta') if '%s' in t else t


# ---------------------------------------------------------------- arquivos
def ler_json(caminho, padrao=None):
    try:
        with open(caminho, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return padrao


def gravar_json(caminho, dados, modo=0o640):
    novo = caminho + '.novo'
    fd = os.open(novo, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, modo)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        json.dump(dados, f, indent=1)
    try:                       # o dono é o da pasta (ou o do arquivo que já existia)
        ref = os.stat(caminho if os.path.exists(caminho) else os.path.dirname(caminho))
        os.chown(novo, ref.st_uid, ref.st_gid)
    except OSError:
        pass
    os.replace(novo, caminho)


def caminho_pino():
    return os.path.join(ESTADO, 'identidade.json')


# ---------------------------------------------------------------- MikroTik
def tamanho(n):
    """O tamanho de cada palavra na API do RouterOS, em 1 a 5 bytes."""
    if n < 0x80:
        return bytes([n])
    if n < 0x4000:
        return struct.pack('>H', n | 0x8000)
    if n < 0x200000:
        return struct.pack('>I', n | 0xC00000)[1:]
    if n < 0x10000000:
        return struct.pack('>I', n | 0xE0000000)
    return b'\xf0' + struct.pack('>I', n)


class MikroTik:
    def __init__(self, mk):
        self.mk, self.r, self.w = mk, None, None

    async def abrir(self):
        host, porta = self.mk['host'], int(self.mk.get('porta') or 8729)
        # A verificação aqui não é por autoridade (o certificado é do próprio
        # MikroTik): é pela identidade guardada na primeira conexão, logo abaixo.
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        if hasattr(ssl, 'TLSVersion'):
            ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        ctx.options |= getattr(ssl, 'OP_LEGACY_SERVER_CONNECT', 0x4)     # RouterOS antigo fala um TLS mais simples
        try:
            ctx.set_ciphers('DEFAULT:@SECLEVEL=1')
        except ssl.SSLError:
            pass
        try:
            self.r, self.w = await asyncio.wait_for(asyncio.open_connection(host, porta, ssl=ctx), 9)
        except (asyncio.TimeoutError, socket.timeout):
            raise Falha('porta_fechada', 'sem resposta')
        except ssl.SSLError as e:
            motivo = str(getattr(e, 'reason', '') or e)
            raise Falha('porta_incompleta', motivo.lower().replace('_', ' '))
        except (ConnectionResetError, asyncio.IncompleteReadError, BrokenPipeError):
            raise Falha('porta_incompleta', 'fechou a conexão')
        except ConnectionRefusedError:
            raise Falha('porta_fechada', 'recusou a conexão')
        except OSError as e:
            raise Falha('porta_fechada', e.strerror or 'erro de rede')
        self.conferir('%s:%s' % (host, porta))
        await self.entrar()
        return self

    def conferir(self, quem):
        cert = self.w.get_extra_info('ssl_object').getpeercert(binary_form=True)
        if not cert:
            raise Falha('porta_incompleta', 'sem certificado')
        agora, guardado = hashlib.sha256(cert).hexdigest(), (ler_json(caminho_pino(), {}) or {})
        if quem not in guardado:
            guardado[quem] = agora
            gravar_json(caminho_pino(), guardado, 0o600)
        elif not secrets.compare_digest(guardado[quem], agora):
            raise Falha('certificado_mudou')

    async def entrar(self):
        try:
            feito = (await self.conversa('/login', '=name=' + self.mk['usuario'], '=password=' + self.mk['senha']))[1]
            if feito.get('ret'):               # RouterOS de antes da 6.43: responde a um desafio
                resumo = hashlib.md5(b'\0' + self.mk['senha'].encode() + bytes.fromhex(feito['ret'])).hexdigest()
                await self.conversa('/login', '=name=' + self.mk['usuario'], '=response=00' + resumo)
        except Falha as e:
            if e.situacao == 'conexao_caiu':
                raise Falha('porta_incompleta', 'fechou na entrada')
            raise Falha('senha_recusada', e.detalhe)

    def mandar(self, *palavras):
        dados = b''.join(tamanho(len(p)) + p for p in (x.encode('utf-8') for x in palavras))
        self.w.write(dados + b'\0')

    async def palavra(self):
        c = (await self.r.readexactly(1))[0]
        if c < 0x80:
            n = c
        elif c < 0xC0:
            n = ((c & 0x3F) << 8) + (await self.r.readexactly(1))[0]
        elif c < 0xE0:
            n = ((c & 0x1F) << 16) + struct.unpack('>H', await self.r.readexactly(2))[0]
        elif c < 0xF0:
            n = ((c & 0x0F) << 24) + int.from_bytes(await self.r.readexactly(3), 'big')
        else:
            n = struct.unpack('>I', await self.r.readexactly(4))[0]
        if n > 1 << 20:
            raise Falha('conexao_caiu', 'resposta fora do formato')
        return (await self.r.readexactly(n)).decode('utf-8', 'replace') if n else ''

    async def frase(self, espera=12):
        """Uma resposta: o tipo (!re, !done, !trap, !fatal) e os campos."""
        async def ler():
            tipo, campos = '', {}
            while True:
                p = await self.palavra()
                if p == '':
                    if tipo:
                        return tipo, campos
                    continue
                if not tipo:
                    tipo = p
                elif p.startswith('='):
                    chave, _, valor = p[1:].partition('=')
                    campos[chave] = valor
                elif tipo == '!fatal':
                    campos['message'] = p
        try:
            return await asyncio.wait_for(ler(), espera)
        except asyncio.TimeoutError:
            raise Falha('conexao_caiu', 'o MikroTik demorou demais')
        except (asyncio.IncompleteReadError, ConnectionError, ssl.SSLError, OSError):
            raise Falha('conexao_caiu')

    async def conversa(self, *palavras):
        """Manda um comando e junta as respostas até o fim dele."""
        self.mandar(*palavras)
        linhas, erro = [], None
        while True:
            tipo, campos = await self.frase()
            if tipo == '!re':
                linhas.append(campos)
            elif tipo == '!trap':
                erro = campos.get('message', 'recusado')
            elif tipo == '!fatal':
                raise Falha('conexao_caiu', campos.get('message', ''))
            elif tipo == '!done':
                if erro is not None:
                    raise Falha('sem_permissao' if 'permission' in erro or 'policy' in erro else 'comando_recusado', erro)
                return linhas, campos

    async def interfaces(self, login):
        """As conexões PPPoE ligadas agora com este login (quase sempre uma só)."""
        campos = '=.proplist=name,user,running'
        achadas = (await self.conversa('/interface/pppoe-server/print', campos, '?user=' + login))[0]
        if not achadas:        # o login pode estar com maiúscula de um lado e minúscula do outro
            todas = (await self.conversa('/interface/pppoe-server/print', campos))[0]
            achadas = [x for x in todas if x.get('user', '').strip().lower() == login.strip().lower()]
        return [x['name'] for x in achadas if x.get('name') and x.get('running', 'true') == 'true']

    async def velocidades(self, nomes):
        """Uma leitura por segundo: (download, upload) do cliente, em Mbps.

        Na ponta do MikroTik, o que ele transmite (tx) é o download do cliente."""
        if len(nomes) == 1:
            self.mandar('/interface/monitor-traffic', '=interface=' + nomes[0])
            leu = False
            while True:
                tipo, c = await self.frase(8)
                if tipo == '!re':
                    if 'tx-bits-per-second' in c:
                        leu = True
                        yield int(c['tx-bits-per-second'] or 0) / 1e6, int(c.get('rx-bits-per-second') or 0) / 1e6
                elif tipo == '!trap':
                    if leu or re.search('no such item|does not match', c.get('message', '')):
                        raise Falha('cliente_desligado')
                elif tipo == '!done':
                    if leu:
                        raise Falha('cliente_desligado')
                    break      # sem permissão para este comando: vai pelos contadores
                elif tipo == '!fatal':
                    raise Falha('conexao_caiu')
        antes = None
        filtro = ['?name=' + n for n in nomes] + ['?#|'] * (len(nomes) - 1)
        while True:
            linhas = (await self.conversa('/interface/print', '=.proplist=name,rx-byte,tx-byte', *filtro))[0]
            agora = time.monotonic()
            linhas = [x for x in linhas if 'tx-byte' in x and 'rx-byte' in x]
            if not linhas:
                raise Falha('cliente_desligado' if antes else 'sem_permissao', 'sem contadores')
            soma = (agora, sum(int(x['tx-byte']) for x in linhas), sum(int(x['rx-byte']) for x in linhas))
            if antes:
                s = max(.2, soma[0] - antes[0])
                yield max(0, soma[1] - antes[1]) * 8 / s / 1e6, max(0, soma[2] - antes[2]) * 8 / s / 1e6
            antes = soma
            await asyncio.sleep(max(.05, 1 - (time.monotonic() - agora)))

    def fechar(self):
        if self.w:
            try:
                self.w.close()
            except Exception:
                pass
            self.w = None


async def testar(mk):
    """Entra, vê quem é, conta os clientes ligados e faz uma leitura curta."""
    c = MikroTik(mk)
    try:
        await c.abrir()
        nome = ((await c.conversa('/system/identity/print'))[0] or [{}])[0].get('name', '')
        versao = ((await c.conversa('/system/resource/print', '=.proplist=version'))[0] or [{}])[0].get('version', '')
        ligados = [x for x in (await c.conversa('/interface/pppoe-server/print', '=.proplist=name,user,running'))[0] if x.get('running', 'true') == 'true']
        if not ligados:
            raise Falha('sem_pppoe')
        leituras = c.velocidades([ligados[0]['name']])
        try:
            for _ in range(2):
                await asyncio.wait_for(leituras.__anext__(), 12)
        except asyncio.TimeoutError:
            raise Falha('conexao_caiu', 'a leitura de teste não chegou')
        except Falha as e:
            if e.situacao != 'cliente_desligado':          # ele pode ter desligado justo agora
                raise
        finally:
            await leituras.aclose()
        return {'situacao': 'ok', 'nome': nome, 'versao': versao, 'detalhe': '%d clientes ligados' % len(ligados)}
    except Falha as e:
        return {'situacao': e.situacao, 'detalhe': e.detalhe, '_texto': e.texto()}
    finally:
        c.fechar()


# ---------------------------------------------------------------- banco
def alvo():
    u = urllib.parse.urlsplit(API)
    return u.scheme == 'https', u.hostname, u.port or (443 if u.scheme == 'https' else 80)


def conectar4(host, porta, espera):
    """Sempre por IPv4: é o endereço que o MikroTik vai conhecer."""
    erro = None
    for f, t, p, _, destino in socket.getaddrinfo(host, porta, socket.AF_INET, socket.SOCK_STREAM):
        s = socket.socket(f, t, p)
        s.settimeout(espera)
        try:
            s.connect(destino)
            return s
        except OSError as e:
            erro = e
            s.close()
    raise erro or OSError('sem endereço IPv4 para ' + host)


def chamar(funcao, dados, espera=15):
    seguro, host, porta = alvo()
    con = http.client.HTTPConnection(host, porta, timeout=espera)
    s = conectar4(host, porta, espera)
    try:
        con.sock = ssl.create_default_context().wrap_socket(s, server_hostname=host) if seguro else s
        con.request('POST', '/rest/v1/rpc/' + funcao, json.dumps(dados).encode('utf-8'),
                    {'apikey': CHAVE, 'Content-Type': 'application/json', 'User-Agent': 'movione-medidor/' + VERSAO, 'Connection': 'close'})
        r = con.getresponse()
        corpo = r.read(1 << 20).decode('utf-8', 'replace')
        if r.status != 200:
            raise OSError('o banco respondeu %d' % r.status)
        return json.loads(corpo)
    finally:
        con.close()


class TempoReal:
    """O canal de avisos do banco (Supabase Realtime), por WebSocket."""

    def __init__(self):
        self.r = self.w = None
        self.canais, self.n, self.visto = {}, 0, 0

    async def ligar(self):
        seguro, host, porta = alvo()
        s = await asyncio.get_event_loop().run_in_executor(None, conectar4, host, porta, 15)
        s.setblocking(False)
        extra = {'ssl': ssl.create_default_context(), 'server_hostname': host} if seguro else {}
        self.r, self.w = await asyncio.wait_for(asyncio.open_connection(sock=s, **extra), 15)
        chave = base64.b64encode(os.urandom(16)).decode()
        self.w.write(('GET /realtime/v1/websocket?apikey=%s&vsn=1.0.0 HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
                      'Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\nUser-Agent: movione-medidor/%s\r\n\r\n'
                      % (urllib.parse.quote(CHAVE), host, chave, VERSAO)).encode())
        cab = (await asyncio.wait_for(self.r.readuntil(b'\r\n\r\n'), 15)).decode('latin-1')
        certo = base64.b64encode(hashlib.sha1((chave + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
        if ' 101 ' not in cab.split('\r\n', 1)[0] + ' ' or certo not in cab:
            raise OSError('o canal de avisos recusou: ' + cab.split('\r\n', 1)[0][:60])
        self.visto = time.monotonic()

    def quadro(self, tipo, dados):
        if not self.w:
            return
        n, m = len(dados), os.urandom(4)
        cab = bytes([0x80 | tipo]) + (bytes([0x80 | n]) if n < 126 else bytes([0xFE]) + struct.pack('>H', n) if n < 65536 else bytes([0xFF]) + struct.pack('>Q', n))
        self.w.write(cab + m + bytes(b ^ m[i % 4] for i, b in enumerate(dados)))

    async def receber(self):
        """A próxima mensagem de texto (responde aos sinais de vida no caminho)."""
        partes = []
        while True:
            a, b = await self.r.readexactly(2)
            n = b & 0x7F
            if n == 126:
                n = struct.unpack('>H', await self.r.readexactly(2))[0]
            elif n == 127:
                n = struct.unpack('>Q', await self.r.readexactly(8))[0]
            if n > 1 << 22:
                raise OSError('mensagem grande demais')
            m = await self.r.readexactly(4) if b & 0x80 else None
            d = await self.r.readexactly(n)
            if m:
                d = bytes(x ^ m[i % 4] for i, x in enumerate(d))
            self.visto = time.monotonic()
            tipo = a & 0x0F
            if tipo == 8:
                raise OSError('o canal de avisos fechou')
            if tipo == 9:
                self.quadro(10, d)
            elif tipo in (0, 1, 2):
                partes.append(d)
                if a & 0x80:
                    return b''.join(partes).decode('utf-8', 'replace')

    def mandar(self, topico, evento, dados, junto=None):
        self.n += 1
        self.quadro(1, json.dumps({'topic': topico, 'event': evento, 'payload': dados, 'ref': str(self.n), 'join_ref': junto}).encode('utf-8'))
        return str(self.n)

    def entrar(self, canal, ao_receber):
        topico = 'realtime:' + canal
        ref = str(self.n + 1)
        self.canais[topico] = {'f': ao_receber, 'ref': ref, 'pronto': False}
        self.mandar(topico, 'phx_join', {'config': {'broadcast': {'ack': False, 'self': False}, 'presence': {'key': ''}, 'postgres_changes': [], 'private': False}}, ref)

    def sair(self, canal):
        c = self.canais.pop('realtime:' + canal, None)
        if c:
            self.mandar('realtime:' + canal, 'phx_leave', {}, c['ref'])

    def avisar(self, canal, evento, dados):
        c = self.canais.get('realtime:' + canal)
        if c:
            self.mandar('realtime:' + canal, 'broadcast', {'type': 'broadcast', 'event': evento, 'payload': dados}, c['ref'])

    def tratar(self, texto):
        m = json.loads(texto)
        c = self.canais.get(m.get('topic'))
        p = m.get('payload') or {}
        if not c:
            return
        if m.get('event') == 'phx_reply' and m.get('ref') == c['ref']:
            c['pronto'] = p.get('status') == 'ok'
            if not c['pronto']:
                raise OSError('o canal de avisos não aceitou a entrada')
        elif m.get('event') in ('phx_error', 'phx_close'):
            raise OSError('o canal de avisos caiu')
        elif m.get('event') == 'broadcast' and isinstance(p.get('payload'), dict):
            c['f'](p.get('event'), p['payload'])

    def fechar(self):
        if self.w:
            try:
                self.w.close()
            except Exception:
                pass
        self.r = self.w = None
        self.canais = {}


# ---------------------------------------------------------------- serviço
class Servico:
    def __init__(self, cfg):
        self.cfg, self.rt = cfg, None
        self.fins, self.estado_mk, self.lendo = [], None, {}
        self.acordar, self.mk_ok = None, None

    async def rodar(self):
        self.acordar = asyncio.Event()
        log('ligado (versão %s)' % VERSAO)
        await asyncio.gather(self.avisos(), self.contatos(), self.vigia())

    # --- a ligação com o banco: por aqui chega "tem pedido"
    async def avisos(self):
        espera = 1
        while True:
            rt, pulso = TempoReal(), None
            try:
                await rt.ligar()
                rt.entrar(self.cfg['topico'], self.recado)
                self.rt = rt
                self.acordar.set()                     # o que chegou enquanto estava fora
                pulso, espera = asyncio.ensure_future(self.pulso(rt)), 1
                while True:
                    rt.tratar(await rt.receber())
            except (OSError, ValueError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, asyncio.TimeoutError) as e:
                log('canal de avisos: %s (tento de novo em %d s)' % (str(e)[:80] or type(e).__name__, espera))
            finally:
                self.rt = None
                if pulso:
                    pulso.cancel()
                rt.fechar()
                self.acordar.set()                     # sem o canal, o contato passa a ser a cada 10 s
            await asyncio.sleep(espera)
            espera = min(60, espera * 2)

    async def pulso(self, rt):
        """Sinal de vida a cada 25 s; se o outro lado ficar mudo, fecha e liga de novo."""
        while True:
            await asyncio.sleep(25)
            if time.monotonic() - rt.visto > 70:
                log('canal de avisos: mudo, ligando de novo')
                rt.fechar()
                return
            rt.mandar('phoenix', 'heartbeat', {})

    def recado(self, evento, _dados):
        if evento == 'pedido':
            self.acordar.set()

    # --- o contato com o banco: pega os pedidos e conta como está
    async def contatos(self):
        while True:
            try:
                await asyncio.wait_for(self.acordar.wait(), 120 if self.rt else 10)
            except asyncio.TimeoutError:
                pass
            self.acordar.clear()
            fins, mk = self.fins, self.estado_mk
            self.fins, self.estado_mk = [], None
            corpo = {'versao': VERSAO, 'fins': fins}
            if mk:
                corpo['mk'] = {k: v for k, v in mk.items() if not k.startswith('_')}
            try:
                r = await asyncio.get_event_loop().run_in_executor(None, chamar, 'medidor_ciclo', {'p_token': self.cfg['token'], 'p': corpo})
            except (OSError, ValueError, http.client.HTTPException) as e:
                log('banco: ' + str(e)[:80])
                self.fins, self.estado_mk = fins + self.fins, self.estado_mk or mk
                await asyncio.sleep(5)
                self.acordar.set()
                continue
            if not r.get('ok'):
                log('este medidor foi desligado no MoviOne: instale de novo com um código novo')
                await asyncio.sleep(600)
                continue
            for p in r.get('pedidos') or []:
                if len(self.lendo) >= AO_MESMO_TEMPO or p['id'] in self.lendo:
                    self.terminou(p['id'], 'ocupado', 0, True)
                    continue
                self.lendo[p['id']] = asyncio.ensure_future(self.leitura(p))
            if r.get('testar'):
                asyncio.ensure_future(self.conferir_mk())

    def terminou(self, quem, motivo, segundos, erro):
        self.fins.append({'id': quem, 'motivo': motivo, 'segundos': segundos, 'erro': erro})
        self.acordar.set()

    async def conferir_mk(self):
        r = await testar(self.cfg['mk'])
        log('MikroTik: ' + (r['detalhe'] if r['situacao'] == 'ok' else r['_texto']))
        self.estado_mk, self.mk_ok = r, r['situacao'] == 'ok'
        self.acordar.set()
        return self.mk_ok

    async def vigia(self):
        """Testa o MikroTik ao ligar e insiste até dar certo (depois, só quando usar)."""
        tentativas = 0
        while not await self.conferir_mk():
            tentativas += 1
            await asyncio.sleep(60 if tentativas < 60 else 600)

    # --- uma leitura: do MikroTik para a tela
    async def leitura(self, p):
        quem, canal = p['id'], p['canal']
        vendo, d, u = {}, [], []
        parar = asyncio.Event()

        def da_tela(evento, dados):
            tela = str(dados.get('tela') or '')[:40]
            if evento == 'vendo':
                nova = tela not in vendo or bool(dados.get('falta'))
                vendo[tela] = time.monotonic()
                if nova and d and self.rt:             # chegou no meio (ou perdeu um pedaço): recebe tudo
                    self.rt.avisar(canal, 'tudo', {'para': tela, 'd': d, 'u': u})
            elif evento == 'parar':
                vendo.pop(tela, None)
                if not vendo:
                    parar.set()

        def tela(evento, dados):
            if self.rt:
                if 'realtime:' + canal not in self.rt.canais:
                    self.rt.entrar(canal, da_tela)
                self.rt.avisar(canal, evento, dados)

        mk, motivo, erro, inicio, leituras = MikroTik(self.cfg['mk']), 'tempo', False, time.monotonic(), None
        try:
            if self.rt:
                self.rt.entrar(canal, da_tela)
            await mk.abrir()
            nomes = await mk.interfaces(p['login'])
            if not nomes:
                raise Falha('cliente_desligado')
            leituras, lote = mk.velocidades(nomes), 0
            async for baixa, sobe in leituras:
                d.append(round(baixa, 3))
                u.append(round(sobe, 3))
                fim = len(d) >= min(DURA, int(p.get('segundos') or DURA)) or time.monotonic() - inicio > DURA + 60
                if len(d) - lote >= 2 or fim:
                    tela('a', {'i': lote, 'd': d[lote:], 'u': u[lote:]})
                    lote = len(d)
                if fim:
                    break
                if parar.is_set():
                    motivo = 'parou'
                    break
                if time.monotonic() - max(vendo.values(), default=inicio) > SEM_NINGUEM:
                    motivo = 'sem_ninguem'
                    break
        except Falha as e:
            motivo, erro = e.situacao, not d
            if e.situacao not in ('cliente_desligado', 'conexao_caiu'):
                self.estado_mk, self.mk_ok = {'situacao': e.situacao, 'detalhe': e.detalhe}, False
        except Exception as e:                          # nada aqui pode derrubar o programa
            motivo, erro = 'falha', True
            log('leitura: ' + type(e).__name__)
        finally:
            if leituras is not None:
                await leituras.aclose()
            mk.fechar()
        if d and not self.mk_ok:
            self.estado_mk, self.mk_ok = {'situacao': 'ok'}, True
        tela('fim', {'motivo': motivo, 'segundos': len(d), 'erro': erro})
        log('leitura terminou: %s, %d s' % (motivo, len(d)))
        self.terminou(quem, motivo, len(d), erro)
        self.lendo.pop(quem, None)
        await asyncio.sleep(1)
        if self.rt:
            self.rt.sair(canal)


# ---------------------------------------------------------------- instalação
def passos(cfg):
    """Os comandos do MikroTik. Uma linha curta por comando; servem na versão 6 e na 7."""
    ip, mk = cfg['ip'], cfg['mk']
    return [
        ['/user group add name=%s policy=read,api' % NOME,
         '/user add name=%s group=%s password=%s' % (NOME, NOME, mk['senha']),
         '/user set %s address=%s/32' % (NOME, ip),
         '/certificate add name=mv-modelo common-name=%s days-valid=3650' % NOME,
         '/certificate sign mv-modelo name=%s' % NOME],
        [':global mvc [/ip service get api-ssl certificate]',
         ':global mvl (($mvc="none") || ([:len $mvc]=0) || ($mvc="%s"))' % NOME,
         ':if ($mvl) do={/ip service set api-ssl certificate=%s}' % NOME,
         ':if ($mvl) do={/ip service set api-ssl address=%s/32}' % ip,
         ':if ($mvl) do={/ip service set api-ssl disabled=no}',
         ':if (!$mvl) do={:put "PARE: a porta api-ssl ja tem outro uso"}'],
        # a regra já nasce completa: se alguma linha se perder na colagem, ela não libera nada a mais
        ['/ip firewall address-list add list=%s address=%s' % (NOME, ip),
         '/ip firewall filter',
         'add chain=input src-address-list=%s protocol=tcp dst-port=%s' % (NOME, mk['porta']),
         'move [find src-address-list=%s] [:pick [find dynamic=no] 0]' % NOME,
         '/'],
    ]


def desfazer():
    return ['/ip firewall filter remove [find src-address-list=%s]' % NOME,
            '/ip firewall address-list remove [find list=%s]' % NOME,
            ':global mvc [/ip service get api-ssl certificate]',
            ':global mvl ($mvc="%s")' % NOME,
            ':if ($mvl) do={/ip service set api-ssl disabled=yes certificate=none}',
            ':if ($mvl) do={/ip service set api-ssl address=""}',
            '/user remove [find name=%s]' % NOME,
            '/user group remove [find name=%s]' % NOME,
            '/certificate remove [find common-name=%s]' % NOME]


def perguntar(texto):
    try:
        with open('/dev/tty', encoding='utf-8', errors='replace') as t:
            sys.stdout.write(texto)
            sys.stdout.flush()
            linha = t.readline()
            if not linha:
                raise EOFError
            return linha.strip()
    except OSError:
        raise EOFError


def bloco(titulo, linhas, depois):
    print('\n' + '=' * 64 + '\n ' + titulo + '\n' + '-' * 64)
    print('\n'.join(linhas))
    print('-' * 64 + '\n ' + depois + '\n')


IPV4 = re.compile(r'^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$')


def interno(ip):
    a, b = (int(x) for x in ip.split('.')[:2])
    return a in (10, 127) or (a, b) == (192, 168) or (a == 172 and 16 <= b < 32) or (a == 100 and 64 <= b < 128)


def meu_endereco(host, visto):
    """O endereço com que este servidor chega ao MikroTik: o da própria saída, quando
    ele é público ou o MikroTik está na rede interna; senão, o que o banco enxergou."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect((host, 8729))                    # só escolhe a rota: nada é enviado
            daqui, la = s.getsockname()[0], s.getpeername()[0]
        if not interno(daqui) or interno(la):
            return daqui
    except OSError:
        pass
    return visto


def qual_mikrotik(sugerido):
    novo = perguntar('Endereço do MikroTik%s: ' % (' [%s] (ENTER confirma)' % sugerido if sugerido else ''))
    while novo or not sugerido:
        if IPV4.match(novo) or re.match(r'^[A-Za-z0-9.-]{4,80}$', novo) and '.' in novo:
            return novo
        novo = perguntar('Não entendi. Digite só o endereço, por exemplo 192.168.88.1: ')
    return sugerido


def parear(codigo):
    velho = ler_json(CONFIG, {}) or {}
    token = secrets.token_urlsafe(32)
    r = chamar('medidor_parear', {'p_codigo': codigo, 'p_token_hash': hashlib.sha256(token.encode()).hexdigest(), 'p_versao': VERSAO})
    if not r.get('ok'):
        # o mesmo comando rodado de novo: o código já valeu uma vez, e este servidor continua ligado
        if velho.get('token') and chamar('medidor_ciclo', {'p_token': velho['token'], 'p': {'versao': VERSAO}}).get('ok'):
            print('Este servidor já está ligado ao MoviOne.')
            return 0
        print('\nO código não valeu: ele já foi usado, venceu ou foi digitado errado.\nPeça um código novo no chat.')
        return 1
    host, ip = str(r.get('mk_host') or ''), str(r.get('ip') or '')
    try:
        host = qual_mikrotik(host)
        ip = meu_endereco(host, ip)
        while not IPV4.match(ip):
            ip = perguntar('Qual é o endereço IP fixo deste servidor? ')
    except EOFError:
        ip = meu_endereco(host, ip) if host else ip
        if not host or not IPV4.match(ip):
            print('Não consegui perguntar o endereço do MikroTik neste terminal.')
            return 1
    letras = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
    senha = str((velho.get('mk') or {}).get('senha') or '')                             # instalando de novo: a mesma
    while not (len(senha) == 20 and re.search('[A-Z]', senha) and re.search('[a-z]', senha) and re.search('[0-9]', senha)):
        senha = ''.join(secrets.choice(letras) for _ in range(20))                      # só letras e números
    gravar_json(CONFIG, {'token': token, 'topico': r['topico'], 'ip': ip,
                         'mk': {'host': host, 'porta': int(r.get('mk_porta') or 8729), 'usuario': NOME, 'senha': senha}})
    print('Servidor ligado ao MoviOne.')
    return 0


def rodar(coisa):
    laco = asyncio.new_event_loop()
    asyncio.set_event_loop(laco)
    return laco.run_until_complete(coisa)


def assistente(cfg):
    um, dois, tres = passos(cfg)
    print('\nAgora falta o MikroTik (%s). São duas colagens.' % cfg['mk']['host'])
    print('ATENÇÃO: o passo 1 mostra uma senha. Não mande foto desta tela para ninguém.')
    try:
        bloco('PASSO 1: no WinBox, abra New Terminal e cole estas linhas', um, 'Aperte ENTER no WinBox e espere aparecer "progress: done".')
        perguntar('Depois volte aqui e aperte ENTER para ver o passo 2: ')
        bloco('PASSO 2: cole estas linhas no mesmo terminal do WinBox', dois, 'Aperte ENTER no WinBox. Se aparecer "PARE", não continue e avise no chat.')
        perguntar('Depois volte aqui e aperte ENTER para testar: ')
        recusas = 0
        while True:
            print('Testando a ligação com o MikroTik...')
            r = rodar(testar(cfg['mk']))
            if r['situacao'] == 'ok':
                print('\n' + '=' * 64 + '\n PRONTO! O MikroTik respondeu: %s.\n Pode fechar esta janela e avisar no chat.\n' % r['detalhe'] + '=' * 64)
                return 0
            print('\nAinda não: ' + r['_texto'] + '  [%s]' % r['situacao'])
            calado = r['situacao'] == 'porta_fechada' and 'recusou' not in r['detalhe']
            recusas += r['situacao'] == 'porta_fechada' and not calado
            if calado or recusas > 1:                  # não respondeu: é o firewall
                bloco('PASSO 3: a porta está fechada. Cole estas linhas no MikroTik', tres, 'Aperte ENTER no WinBox. Libera só este servidor (%s), só nesta porta.' % cfg['ip'])
            elif r['situacao'] in ('porta_fechada', 'porta_incompleta'):       # respondeu, mas o serviço não está pronto
                bloco('Cole de novo o PASSO 2 no MikroTik', dois, 'Aperte ENTER no WinBox. Se aparecer "PARE", não continue e avise no chat.')
            elif r['situacao'] == 'senha_recusada':
                bloco('Cole estas linhas no MikroTik', ['/user set %s password=%s' % (NOME, cfg['mk']['senha']), '/user set %s address=%s/32' % (NOME, cfg['ip'])], 'Aperte ENTER no WinBox. Elas acertam a senha e o endereço do usuário de leitura.')
            else:
                print('Avise no chat o código entre colchetes: [%s]' % r['situacao'])
            print('MikroTik: %s. Endereço deste servidor, liberado nele: %s.' % (cfg['mk']['host'], cfg['ip']))
            fala = perguntar('ENTER testa de novo. E muda o endereço do MikroTik. S sai: ').lower()
            if fala.startswith('s'):
                break
            if fala.startswith('e'):
                cfg['mk']['host'] = qual_mikrotik(cfg['mk']['host'])
                cfg['ip'] = meu_endereco(cfg['mk']['host'], cfg['ip'])
                gravar_json(CONFIG, cfg)
                um, dois, tres = passos(cfg)
                subprocess.call(['systemctl', 'restart', 'movione-medidor.service'])
    except EOFError:
        print('\nEste terminal não aceita perguntas. Rode depois: sudo python3 /opt/movione-medidor/medidor.py --assistente')
    print('O programa continua tentando sozinho a cada minuto.')
    return 0


def main(args):
    if args[:1] == ['--parear']:
        return parear(args[1] if len(args) > 1 else '')
    if args[:1] == ['--desfazer']:
        bloco('Para tirar tudo do MikroTik, cole estas linhas', desfazer(), 'Elas apagam só o que o medidor criou.')
        return 0
    cfg = ler_json(CONFIG)
    if not cfg:
        print('Falta ligar este servidor ao MoviOne (não achei %s).' % CONFIG)
        return 1
    if args[:1] == ['--assistente']:
        return assistente(cfg)
    if args[:1] == ['--testar']:
        r = rodar(testar(cfg['mk']))
        print('MikroTik: ' + (r['detalhe'] if r['situacao'] == 'ok' else r['_texto'] + ' [%s]' % r['situacao']))
        return 0 if r['situacao'] == 'ok' else 1
    if args[:1] == ['--novo-certificado']:
        gravar_json(caminho_pino(), {}, 0o600)
        print('Certo: a próxima conexão guarda a identidade nova do MikroTik.')
        return 0
    if args[:1] == ['--servico']:
        rodar(Servico(cfg).rodar())
        return 0
    print(__doc__)
    return 1


if __name__ == '__main__':
    for _n in ('stdout', 'stderr'):                    # servidor sem idioma configurado não pode travar nos acentos
        _f = getattr(sys, _n)
        if (_f.encoding or '').lower().replace('-', '') != 'utf8':
            setattr(sys, _n, io.TextIOWrapper(_f.buffer, encoding='utf-8', errors='replace', line_buffering=True))
    try:
        sys.exit(main(sys.argv[1:]))
    except KeyboardInterrupt:
        sys.exit(130)
