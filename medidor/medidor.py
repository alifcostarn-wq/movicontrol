#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""A ligação do MoviOne com o MikroTik (o "medidor").

Roda num servidor da empresa com endereço fixo e é a base do monitoramento do
MikroTik pelo MoviOne:
  - a cada minuto olha o MikroTik (numa conexão só): clientes ligados, links,
    ping e há quanto tempo está ligado; avisa na hora as quedas (link caiu ou
    oscilou, muitos clientes caindo de uma vez, MikroTik ou internet sem
    resposta, MikroTik reiniciado) e a volta;
  - a cada 5 minutos guarda uma amostra (clientes, CPU, memória, temperatura,
    ping e o tráfego de cada link) e conta ao MoviOne como o MikroTik está;
  - quando a tela pede: ping e traceroute feitos pelo MikroTik (até o IP de um
    cliente pelo login), quanto um cliente está usando agora (até 5 minutos) e a
    lista dos clientes ligados naquele momento.

  - Só faz conexões de SAÍDA: não abre porta nenhuma neste servidor.
  - Não MUDA nada no MikroTik: o usuário criado lá tem as permissões "read"
    (ler), "api" (entrar pela API) e "test" (ping e traceroute), e só entra a
    partir do endereço deste servidor. A conversa é cifrada (api-ssl). Não tem
    "write", "sensitive" (senhas) nem "sniff" (conteúdo do tráfego).
  - Na primeira conexão guarda a identidade (o certificado) do MikroTik. Se ela
    mudar, para e avisa, antes de mandar a senha.
  - Do cliente recebe só o login, e não escreve esse login em lugar nenhum. A
    lista dos clientes ligados vai direto para a tela que pediu e não é guardada.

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

VERSAO = '4'
# o endereço e a chave pública do banco, os mesmos que as páginas do MoviOne já usam
API = 'https://mgtetsmcswdtvsgewcen.supabase.co'
CHAVE = 'sb_publishable_sJbQFk74Yhxw9Mnt6r3Piw_ahaydtFQ'
CONFIG = '/etc/movione-medidor.json'
ESTADO = '/var/lib/movione-medidor'
NOME = 'mv-medidor'            # usuário, grupo, certificado e regra criados no MikroTik
DURA = 300                     # segundos de cada leitura
AO_MESMO_TEMPO = 4
SEM_NINGUEM = 25               # sem nenhuma tela olhando por este tempo, para
LISTA_DURA = 40                # a lista dos clientes ligados espera a tela por até este tempo
LISTA_PEDACO = 400             # clientes por mensagem (cada mensagem fica bem abaixo do limite do canal)
ALVO_PING = '1.1.1.1'          # o ping de prova sai do MikroTik para a internet
# o que o usuário do MoviOne pode fazer no MikroTik: ler (menos senhas), entrar pela
# API e rodar testes (ping, traceroute). Existem com o mesmo nome no RouterOS 6 e 7.
PERMISSOES = 'read,api,test'
RODADA = 60                    # o vigia olha o MikroTik a cada minuto
AMOSTRA_A_CADA = 5             # e guarda uma amostra a cada 5 rodadas
QUEDA_MIN = 10                 # queda geral: caem de uma vez pelo menos 10 clientes
QUEDA_PARTE = 0.2              # e pelo menos 20% dos que estavam ligados
LINKS_MAX = 64                 # links por amostra (os de mais tráfego)
FILA_MAX = 300                 # avisos e amostras guardados enquanto o banco não responde
TESTE_PINGS = 10               # pings de um teste pedido pela tela
ALVO_OK = re.compile(r'^[A-Za-z0-9][A-Za-z0-9.:-]{0,79}$')

FALHAS = {
    'porta_fechada': 'O MikroTik não respondeu na porta segura (%s).',
    'porta_incompleta': 'O MikroTik respondeu, mas a porta segura ainda não está pronta: falta o certificado ou a liberação deste servidor (%s).',
    'certificado_mudou': 'A identidade do MikroTik mudou. Por segurança, parei antes de mandar a senha.',
    'senha_recusada': 'O MikroTik recusou o usuário ou a senha.',
    'sem_permissao': 'O usuário do MikroTik entrou, mas não tem permissão para ler.',
    'sem_pppoe': 'Entrei no MikroTik, mas ele não tem nenhum cliente PPPoE ligado.',
    'conexao_caiu': 'A conexão com o MikroTik caiu no meio da leitura.',
    'comando_recusado': 'O MikroTik recusou um comando (%s).',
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
def segundos(texto):
    """O tempo do RouterOS em segundos: '2w3d04:05:06' (versão 6) ou '2w3d4h5m6s' (versão 7)."""
    texto, total = str(texto or '').strip(), 0
    if not texto:
        return None
    for n, u in re.findall(r'(\d+)([wdhms])(?!s)', texto):
        total += int(n) * {'w': 604800, 'd': 86400, 'h': 3600, 'm': 60, 's': 1}[u]
    hora = re.search(r'(\d+):(\d{2}):(\d{2})', texto)
    if hora:
        total += int(hora.group(1)) * 3600 + int(hora.group(2)) * 60 + int(hora.group(3))
    return total


def numero(texto):
    try:
        return int(str(texto).strip())
    except (TypeError, ValueError):
        return None


def milis(texto):
    """Um tempo curto do RouterOS em milissegundos: '12ms' (versão 6) ou '11ms512us' (versão 7)."""
    total, achou = 0.0, False
    for n, u in re.findall(r'(\d+(?:\.\d+)?)(us|ms|s|m|h)', str(texto or '')):
        total += float(n) * {'us': .001, 'ms': 1, 's': 1000, 'm': 60000, 'h': 3600000}[u]
        achou = True
    return round(total, 1) if achou else None


def agora_iso():
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def duracao(seg):
    d, h, m = seg // 86400, seg % 86400 // 3600, seg % 3600 // 60
    return '%dd %dh' % (d, h) if d else '%dh %dmin' % (h, m) if h else '%d min' % m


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

    async def conversa(self, *palavras, cada=None, espera=12):
        """Manda um comando e junta as respostas até o fim dele (cada: chamado a cada linha)."""
        self.mandar(*palavras)
        linhas, erro = [], None
        while True:
            tipo, campos = await self.frase(espera)
            if tipo == '!re':
                linhas.append(campos)
                if cada:
                    cada(campos)
            elif tipo == '!trap':
                erro = campos.get('message', 'recusado')
            elif tipo == '!fatal':
                raise Falha('conexao_caiu', campos.get('message', ''))
            elif tipo == '!done':
                if erro is not None:
                    raise Falha('sem_permissao' if 'permission' in erro or 'policy' in erro else 'comando_recusado', erro)
                return linhas, campos

    async def primeiro(self, *palavras):
        """A primeira (e quase sempre única) linha de um print."""
        return ((await self.conversa(*palavras))[0] or [{}])[0]

    async def contar(self, comando):
        """Quantas linhas um print teria, sem trazer as linhas (pesa nada com milhares de clientes)."""
        try:
            n = (await self.conversa(comando, '=count-only='))[1].get('ret')
            if n is not None and str(n).isdigit():
                return int(n)
        except Falha as e:
            if e.situacao != 'comando_recusado':
                raise
        return len((await self.conversa(comando, '=.proplist=.id'))[0])

    async def saude(self):
        """Como o MikroTik está agora: quem é, versão, carga, memória e clientes ligados."""
        nome = (await self.primeiro('/system/identity/print')).get('name', '')
        r = await self.primeiro('/system/resource/print', '=.proplist=version,board-name,architecture-name,uptime,'
                                'cpu-load,cpu-count,free-memory,total-memory')
        info = {'nome': nome[:60], 'versao': r.get('version', '')[:40], 'placa': r.get('board-name', '')[:40],
                'arquitetura': r.get('architecture-name', '')[:20], 'ligado_seg': segundos(r.get('uptime')),
                'cpu': numero(r.get('cpu-load')), 'nucleos': numero(r.get('cpu-count')),
                'memoria_livre': numero(r.get('free-memory')), 'memoria_total': numero(r.get('total-memory'))}
        info['clientes'] = await self.contar('/ppp/active/print')
        info['servidores_pppoe'] = await self.contar('/interface/pppoe-server/server/print')
        try:                       # temperatura e tensão: as placas têm, a máquina virtual de teste não
            linhas = (await self.conversa('/system/health/print'))[0]
            valores = {x['name']: x.get('value') for x in linhas if 'name' in x}       # versão 7: uma linha por sensor
            if not valores and linhas:
                valores = linhas[0]                                                    # versão 6: tudo numa linha só
            graus = [float(v) for k, v in valores.items() if 'temperature' in k and re.match(r'^-?\d+(\.\d+)?$', str(v))]
            volts = [float(v) for k, v in valores.items() if k == 'voltage' and re.match(r'^\d+(\.\d+)?$', str(v))]
            if graus:
                info['temperatura'] = max(graus)
            if volts:
                info['tensao'] = volts[0]
        except Falha as e:
            if e.situacao == 'conexao_caiu':
                raise
        return info

    async def clientes(self):
        """Os clientes PPPoE ligados agora: login, endereço, MAC, há quanto tempo e se veio do RADIUS."""
        linhas = (await self.conversa('/ppp/active/print', '=.proplist=name,service,caller-id,address,uptime,radius'))[0]
        return [{'u': x.get('name', '')[:64], 'ip': x.get('address', '')[:45], 'mac': x.get('caller-id', '')[:40],
                 't': segundos(x.get('uptime')), 's': x.get('service', '')[:12], 'r': x.get('radius') == 'true'}
                for x in linhas if x.get('name')]

    async def pingar(self, alvo, vezes=3, cada=None):
        """Ping feito pelo próprio MikroTik (precisa da permissão test). Cada resposta
        traz a conta até ali; a última tem o resumo."""
        linhas = (await self.conversa('/ping', '=address=' + alvo, '=count=%d' % vezes, cada=cada))[0]
        fim = linhas[-1] if linhas else {}
        recebidos = numero(fim.get('received'))
        if recebidos is None:
            recebidos = sum(1 for x in linhas if x.get('time'))
        tempos = [t for t in (milis(x.get('time')) for x in linhas) if t is not None]
        media = milis(fim.get('avg-rtt'))
        if media is None and tempos:
            media = round(sum(tempos) / len(tempos), 1)
        return {'alvo': alvo, 'enviados': numero(fim.get('sent')) or len(linhas), 'recebidos': recebidos,
                'ms': media if recebidos else None}

    async def endereco_do(self, login):
        """O IP que um cliente tem agora (o da sessão PPPoE ligada), ou '' se não está ligado."""
        x = await self.primeiro('/ppp/active/print', '=.proplist=name,address', '?name=' + login)
        if not x.get('address'):            # o login pode estar com maiúscula de um lado e minúscula do outro
            todas = (await self.conversa('/ppp/active/print', '=.proplist=name,address'))[0]
            x = next((y for y in todas if y.get('name', '').strip().lower() == login.strip().lower()), {})
        return x.get('address', '')

    async def rota(self, alvo, voltas=3, cada=None):
        """Traceroute feito pelo MikroTik (permissão test). Cada volta vem numa seção
        (.section); o resultado é a última volta, com a média das anteriores."""
        secoes, atual = {}, [None]

        def guarda(c):
            s = c.get('.section', '0')
            if atual[0] is not None and s != atual[0] and cada:
                cada(saltos(secoes[atual[0]]))
            atual[0] = s
            secoes.setdefault(s, []).append(c)
        await self.conversa('/tool/traceroute', '=address=' + alvo, '=count=%d' % voltas, cada=guarda, espera=40)
        return {'alvo': alvo, 'saltos': saltos(secoes[atual[0]]) if atual[0] is not None else []}

    async def links(self):
        """As interfaces de verdade (não as dos clientes), ligadas ou não, menos as desativadas."""
        campos = '=.proplist=name,type,running,disabled,rx-byte,tx-byte,link-downs,dynamic'
        try:
            linhas = (await self.conversa('/interface/print', campos, '?dynamic=false'))[0]
        except Falha as e:
            if e.situacao != 'comando_recusado':
                raise
            linhas = []
        if not linhas:                      # a consulta não valeu nesta versão: traz todas e filtra aqui
            linhas = (await self.conversa('/interface/print', campos))[0]
        return [x for x in linhas if x.get('name') and x.get('dynamic') != 'true' and x.get('disabled') != 'true']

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


async def testar(mk, ler=True):
    """Entra, vê quem é e como está, conta os clientes ligados, faz um ping pelo
    MikroTik e, se tem cliente, uma leitura curta de velocidade (confere que o
    usuário pode ler o tráfego). Um MikroTik sem nenhum cliente também passa: a
    conversa com ele funciona."""
    c = MikroTik(mk)
    try:
        await c.abrir()
        info = await c.saude()
        try:                       # o ping sai do MikroTik: confere a permissão de testes
            info['ping'] = await c.pingar(ALVO_PING)
        except Falha as e:
            if e.situacao == 'conexao_caiu':
                raise
            info['ping'] = {'alvo': ALVO_PING, 'erro': e.situacao, 'detalhe': str(e.detalhe or '')[:80]}
        if ler and info['clientes']:
            ligados = [x for x in (await c.conversa('/interface/pppoe-server/print', '=.proplist=name,running'))[0]
                       if x.get('name') and x.get('running', 'true') == 'true']
            if ligados:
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
        if info['clientes']:
            detalhe = '%d clientes ligados' % info['clientes'] if info['clientes'] > 1 else '1 cliente ligado'
        elif info['servidores_pppoe']:
            detalhe = 'nenhum cliente ligado agora'
        else:
            detalhe = 'nenhum cliente ligado (este MikroTik não tem servidor PPPoE)'
        return {'situacao': 'ok', 'nome': info['nome'], 'versao': info['versao'], 'detalhe': detalhe, 'info': info}
    except Falha as e:
        return {'situacao': e.situacao, 'detalhe': e.detalhe, '_texto': e.texto()}
    finally:
        c.fechar()


def saltos(linhas):
    """Os saltos de uma volta do traceroute, na ordem."""
    return [{'n': i + 1, 'ip': str(x.get('address') or '')[:45],
             'perda': numero(str(x.get('loss') or '').rstrip('%')),
             'ms': milis(x.get('avg')) if milis(x.get('avg')) is not None else milis(x.get('last')),
             'status': str(x.get('status') or '')[:40]} for i, x in enumerate(linhas[:40])]


def resposta(c):
    """Uma resposta do ping, para a tela."""
    return {'n': numero(c.get('seq')), 'ms': milis(c.get('time')), 'ttl': numero(c.get('ttl')),
            'status': str(c.get('status') or '')[:40]}


def texto_ping(p):
    if not p:
        return ''
    if p.get('erro') == 'sem_permissao':
        return 'ping pelo MikroTik: sem permissão (falta "test" no grupo %s)' % NOME
    if p.get('erro'):
        return 'ping pelo MikroTik até %s: não saiu (%s)' % (p.get('alvo'), p.get('detalhe') or p['erro'])
    return 'ping pelo MikroTik até %s: %d de %d respostas%s' % (
        p.get('alvo'), p.get('recebidos') or 0, p.get('enviados') or 0,
        ', média %s ms' % ('%g' % p['ms']).replace('.', ',') if p.get('ms') is not None else '')


def resumo(info):
    """O que o MoviOne já lê do MikroTik, em duas linhas (sem senha nenhuma)."""
    partes = [info.get('placa')]
    if info.get('ligado_seg') is not None:
        partes.append('ligado há ' + duracao(info['ligado_seg']))
    if info.get('cpu') is not None:
        partes.append('CPU %d%%' % info['cpu'])
    if info.get('memoria_total'):
        partes.append('memória livre %d de %d MB' % ((info.get('memoria_livre') or 0) // 2**20, info['memoria_total'] // 2**20))
    if info.get('temperatura') is not None:
        partes.append(('%g °C' % info['temperatura']).replace('.', ','))
    return [x for x in (' · '.join(p for p in partes if p), texto_ping(info.get('ping'))) if x]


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
        self.eventos, self.amostras, self.vig = [], [], {}       # o vigia: avisos, amostras e o que ele lembra
        self.conexao, self.ultima_info = None, None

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
            eventos, amostras = self.eventos, self.amostras[:50]
            self.fins, self.estado_mk, self.eventos, self.amostras = [], None, [], self.amostras[50:]
            corpo = {'versao': VERSAO, 'fins': fins}
            if mk:
                corpo['mk'] = {k: v for k, v in mk.items() if not k.startswith('_')}
            if eventos:
                corpo['eventos'] = eventos
            if amostras:
                corpo['amostras'] = amostras
            if self.amostras:                          # sobrou: manda o resto logo em seguida
                self.acordar.set()
            try:
                r = await asyncio.get_event_loop().run_in_executor(None, chamar, 'medidor_ciclo', {'p_token': self.cfg['token'], 'p': corpo})
            except (OSError, ValueError, http.client.HTTPException) as e:
                log('banco: ' + str(e)[:80])
                self.fins, self.estado_mk = fins + self.fins, self.estado_mk or mk
                self.eventos = (eventos + self.eventos)[-FILA_MAX:]
                self.amostras = (amostras + self.amostras)[-FILA_MAX:]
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
                tipo = p.get('tipo')
                self.lendo[p['id']] = asyncio.ensure_future(
                    self.lista(p) if tipo == 'clientes' else self.teste_rede(p) if tipo in ('ping', 'traceroute') else self.leitura(p))
            if r.get('testar'):
                asyncio.ensure_future(self.conferir_mk())

    def terminou(self, quem, motivo, segundos, erro, resultado=None):
        fim = {'id': quem, 'motivo': motivo, 'segundos': segundos, 'erro': erro}
        if resultado is not None:
            fim['resultado'] = resultado
        self.fins.append(fim)
        self.acordar.set()

    async def conferir_mk(self, ler=True):
        r = dict(await testar(self.cfg['mk'], ler), host=str(self.cfg['mk']['host'])[:80])
        if ler or r['situacao'] != 'ok' or not self.mk_ok:
            log('MikroTik: ' + ('; '.join([r['detalhe']] + resumo(r['info'])) if r['situacao'] == 'ok' else r['_texto']))
        self.estado_mk, self.mk_ok = r, r['situacao'] == 'ok'
        if self.mk_ok:
            self.ultima_info = r['info']
        self.acordar.set()
        return self.mk_ok

    async def vigia(self):
        """Testa o MikroTik ao ligar e insiste até dar certo. Depois olha a cada minuto
        (quedas) e, a cada 5, conta ao MoviOne como ele está e guarda uma amostra."""
        tentativas = 0
        while not await self.conferir_mk():
            tentativas += 1
            await asyncio.sleep(60 if tentativas < 60 else 600)
        try:
            await self.sentinela(False)                # a primeira olhada: o ponto de partida
        except Exception as e:                          # nada aqui pode derrubar o programa
            log('vigia: ' + type(e).__name__)
        rodada = 0
        while True:
            await asyncio.sleep(RODADA)
            rodada += 1
            guardar = rodada % AMOSTRA_A_CADA == 0
            try:
                if guardar:
                    await self.conferir_mk(ler=False)
                await self.sentinela(guardar)
            except Exception as e:                      # nada aqui pode derrubar o programa
                log('vigia: ' + type(e).__name__)

    def evento(self, tipo, alvo='', **detalhe):
        """Uma mudança que importa (uma queda, a volta): vai ao MoviOne na hora."""
        self.eventos.append({'tipo': tipo, 'alvo': str(alvo or '')[:80], 'detalhe': detalhe, 'em': agora_iso()})
        del self.eventos[:-FILA_MAX]
        log('aviso: %s%s' % (tipo, ' ' + str(alvo) if alvo else ''))
        if self.acordar:
            self.acordar.set()

    async def talvez(self, conta, nome):
        """Uma parte da olhada que este MikroTik recusa (versão, permissão) fica de fora,
        sem parecer queda: avisa no registro uma vez só."""
        try:
            return await conta
        except Falha as e:
            if e.situacao not in ('comando_recusado', 'sem_permissao'):
                raise
            if nome not in self.vig.setdefault('recusas', set()):
                self.vig['recusas'].add(nome)
                log('vigia: o MikroTik recusou ler %s (%s)' % (nome, str(e.detalhe or e.situacao)[:60]))
            return None

    async def sentinela(self, guardar):
        """Uma olhada do vigia, sempre na mesma conexão (assim o registro do MikroTik não
        enche de entradas): há quanto tempo está ligado, clientes, links e ping."""
        v = self.vig
        try:
            if self.conexao is None:
                self.conexao = await MikroTik(self.cfg['mk']).abrir()
            c = self.conexao
            ligado = segundos((await c.primeiro('/system/resource/print', '=.proplist=uptime')).get('uptime'))
            clientes = await self.talvez(c.contar('/ppp/active/print'), 'clientes')
            links = await self.talvez(c.links(), 'links') or []
            try:
                ping = await c.pingar(ALVO_PING)
            except Falha as e:
                if e.situacao == 'conexao_caiu':
                    raise
                ping = {'alvo': ALVO_PING, 'erro': e.situacao}
        except Falha as e:
            if self.conexao:
                self.conexao.fechar()
                self.conexao = None
            v['sem_resposta'] = v.get('sem_resposta', 0) + 1
            if v['sem_resposta'] == 2:                 # duas olhadas seguidas: não é um soluço
                self.evento('mikrotik_sem_resposta', situacao=e.situacao)
            return False
        if v.get('sem_resposta', 0) >= 2:
            self.evento('mikrotik_voltou', minutos=v['sem_resposta'])
        v['sem_resposta'] = 0

        if ligado is not None and v.get('ligado') is not None and ligado < v['ligado']:
            self.evento('mikrotik_reiniciou', ligado_seg=ligado)
        if ligado is not None:
            v['ligado'] = ligado

        # links: caiu, voltou, ou caiu e voltou entre uma olhada e outra (oscilou)
        antes, agora = v.get('links'), {}
        for x in links:
            nome, on, quedas = x['name'], x.get('running') == 'true', numero(x.get('link-downs'))
            agora[nome] = (on, quedas)
            if antes is None or nome not in antes:
                continue
            era, quedas_antes = antes[nome]
            if era and not on:
                self.evento('link_caiu', nome)
            elif on and not era:
                self.evento('link_voltou', nome)
            elif on and quedas is not None and quedas_antes is not None and quedas > quedas_antes:
                self.evento('link_oscilou', nome, vezes=quedas - quedas_antes)
        v['links'] = agora

        # queda geral: muitos clientes caindo de uma vez; e a volta deles
        antes_cli = v.get('clientes')
        if v.get('queda') and time.monotonic() - v['queda'][1] > 7200:
            v['queda'] = None                          # 2 horas depois: esse passa a ser o normal
        if antes_cli is not None and clientes is not None:
            if not v.get('queda') and antes_cli >= QUEDA_MIN and antes_cli - clientes >= max(QUEDA_MIN, antes_cli * QUEDA_PARTE):
                v['queda'] = (antes_cli, time.monotonic())
                self.evento('clientes_cairam', antes=antes_cli, agora=clientes)
            elif v.get('queda') and clientes >= v['queda'][0] * 0.9:
                self.evento('clientes_voltaram', antes=v['queda'][0], agora=clientes)
                v['queda'] = None
        v['clientes'] = clientes

        # internet: o ping pelo MikroTik sem resposta duas vezes seguidas
        if not ping.get('erro'):
            if not ping.get('recebidos'):
                v['sem_internet'] = v.get('sem_internet', 0) + 1
                if v['sem_internet'] == 2:
                    self.evento('internet_sem_resposta', ALVO_PING)
            else:
                if v.get('sem_internet', 0) >= 2:
                    self.evento('internet_voltou', ALVO_PING, minutos=v['sem_internet'])
                v['sem_internet'] = 0
        v.setdefault('pings', []).append(ping)
        if guardar or v.get('amostra_em') is None:     # a primeira olhada só marca os contadores
            self.amostra(clientes, links, guardar)
        return True

    def amostra(self, clientes, links, guardar=True):
        """A amostra de 5 minutos: o tráfego médio de cada link desde a anterior."""
        v, agora = self.vig, time.monotonic()
        passou, antes, taxas, contadores = agora - v['amostra_em'] if v.get('amostra_em') else None, v.get('contadores') or {}, [], {}
        for x in links:
            rx, tx = numero(x.get('rx-byte')), numero(x.get('tx-byte'))
            if rx is None or tx is None:
                continue
            contadores[x['name']] = (rx, tx)
            a = antes.get(x['name'])
            if passou and a and rx >= a[0] and tx >= a[1]:     # contador zerado (reiniciou): fica para a próxima
                taxas.append((x['name'], round((rx - a[0]) * 8 / passou), round((tx - a[1]) * 8 / passou), int(x.get('running') == 'true')))
        v['contadores'], v['amostra_em'] = contadores, agora
        if not guardar:
            v['pings'] = []
            return
        taxas.sort(key=lambda t: -(t[1] + t[2]))
        pings = [q for q in v.get('pings', []) if not q.get('erro')]
        enviados, recebidos = sum(q.get('enviados') or 0 for q in pings), sum(q.get('recebidos') or 0 for q in pings)
        tempos = [q['ms'] for q in pings if q.get('ms') is not None]
        info = self.ultima_info or {}
        self.amostras.append({'em': agora_iso(), 'clientes': clientes, 'cpu': info.get('cpu'), 'memoria_livre': info.get('memoria_livre'),
                              'temperatura': info.get('temperatura'),
                              'ping_ms': round(sum(tempos) / len(tempos), 1) if tempos else None,
                              'ping_perda': round(100 * (enviados - recebidos) / enviados) if enviados else None,
                              'links': {t[0]: list(t[1:]) for t in taxas[:LINKS_MAX]}})
        del self.amostras[:-FILA_MAX]
        v['pings'] = []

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
            if not str(p.get('login') or '').strip():
                raise Falha('cliente_desligado')
            await mk.abrir()
            nomes = await mk.interfaces(str(p['login']))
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

    # --- ping ou traceroute pedido pela tela: feito pelo MikroTik, ao vivo
    async def teste_rede(self, p):
        """O que sai vai direto para a tela (se tiver uma olhando) e o resumo fica
        guardado no MoviOne. Pelo login, o alvo é o IP que o cliente tem agora."""
        quem, canal, tipo = p['id'], p['canal'], p.get('tipo')
        alvo, login = str(p.get('alvo') or '').strip(), str(p.get('login') or '').strip()

        def tela(evento, dados):
            if self.rt:
                if 'realtime:' + canal not in self.rt.canais:
                    self.rt.entrar(canal, lambda *_: None)
                self.rt.avisar(canal, evento, dados)

        motivo, erro, resultado, mk = 'ok', False, None, MikroTik(self.cfg['mk'])
        try:
            if self.rt:
                self.rt.entrar(canal, lambda *_: None)
            await mk.abrir()
            if login:
                alvo = await mk.endereco_do(login)
                if not alvo:
                    raise Falha('cliente_desligado')
            if not ALVO_OK.match(alvo):
                raise Falha('alvo')
            if tipo == 'ping':
                resultado = await asyncio.wait_for(mk.pingar(alvo, TESTE_PINGS, cada=lambda c: tela('p', resposta(c))), TESTE_PINGS * 3 + 20)
            else:
                resultado = await asyncio.wait_for(mk.rota(alvo, cada=lambda s: tela('h', {'saltos': s})), 120)
            if login:
                resultado['login'] = login[:64]
        except asyncio.TimeoutError:
            motivo, erro = 'demorou', True
        except Falha as e:
            motivo, erro = e.situacao, True
        except Exception as e:                          # nada aqui pode derrubar o programa
            motivo, erro = 'falha', True
            log('teste de rede: ' + type(e).__name__)
        finally:
            mk.fechar()
        tela('fim', {'motivo': motivo, 'erro': erro, 'resultado': resultado})
        log('%s terminou: %s' % (tipo, motivo))
        n = (resultado or {}).get('recebidos') if tipo == 'ping' else len((resultado or {}).get('saltos') or [])
        self.terminou(quem, motivo, n or 0, erro, resultado)
        self.lendo.pop(quem, None)
        await asyncio.sleep(1)
        if self.rt:
            self.rt.sair(canal)

    # --- a lista dos clientes ligados agora: do MikroTik direto para a tela que pediu
    async def lista(self, p):
        quem, canal = p['id'], p['canal']
        itens, servidas, vendo, inicio = None, set(), {}, time.monotonic()
        acabou = asyncio.Event()

        def mandar(para):
            """A lista em pedaços (cada mensagem do canal tem limite de tamanho)."""
            if not self.rt or itens is None:
                return
            partes = max(1, -(-len(itens) // LISTA_PEDACO))
            for i in range(partes):
                self.rt.avisar(canal, 'lista', {'para': para, 'parte': i, 'partes': partes, 'total': len(itens),
                                                'itens': itens[i * LISTA_PEDACO:(i + 1) * LISTA_PEDACO]})
            servidas.add(para)

        def da_tela(evento, dados):
            tela = str(dados.get('tela') or '')[:40]
            if evento == 'vendo':
                vendo[tela] = time.monotonic()
                if itens is not None and (tela not in servidas or dados.get('falta')):
                    mandar(tela)
            elif evento == 'parar':
                vendo.pop(tela, None)
                servidas.add(tela)
                if not vendo:
                    acabou.set()

        motivo, erro, mk = 'ok', False, MikroTik(self.cfg['mk'])
        try:
            if self.rt:
                self.rt.entrar(canal, da_tela)
            await mk.abrir()
            itens = await mk.clientes()
            for tela in list(vendo):                   # quem já estava esperando recebe agora
                mandar(tela)
            # espera a tela pegar a lista (ela avisa "parar" quando recebeu tudo)
            while not acabou.is_set() and time.monotonic() - inicio < LISTA_DURA:
                try:
                    await asyncio.wait_for(acabou.wait(), 1)
                except asyncio.TimeoutError:
                    pass
                if servidas and time.monotonic() - max(vendo.values(), default=inicio) > 12:
                    break                              # já mandou, e ninguém mais está pedindo
            if not servidas:
                motivo, erro = 'sem_ninguem', True
        except Falha as e:
            motivo, erro = e.situacao, True
            if e.situacao not in ('conexao_caiu',):
                self.estado_mk, self.mk_ok = {'situacao': e.situacao, 'detalhe': e.detalhe}, False
        except Exception as e:                          # nada aqui pode derrubar o programa
            motivo, erro = 'falha', True
            log('lista: ' + type(e).__name__)
        finally:
            mk.fechar()
        if self.rt:
            self.rt.avisar(canal, 'fim', {'motivo': motivo, 'total': len(itens) if itens is not None else None, 'erro': erro})
        log('lista dos clientes: %s, %s clientes' % (motivo, len(itens) if itens is not None else '-'))
        self.terminou(quem, motivo, len(itens) if itens is not None else 0, erro)
        self.lendo.pop(quem, None)
        await asyncio.sleep(1)
        if self.rt:
            self.rt.sair(canal)


# ---------------------------------------------------------------- instalação
def enderecos(cfg):
    """Os endereços deste servidor liberados no MikroTik (um, ou dois quando a saída é interna)."""
    return [x for x in str(cfg.get('ip') or '').split(',') if IPV4.match(x)]


def barras(cfg):
    return ','.join(x + '/32' for x in enderecos(cfg))


def passos(cfg):
    """Os comandos do MikroTik. Uma linha curta por comando; servem na versão 6 e na 7."""
    mk = cfg['mk']
    return [
        ['/user group add name=%s policy=%s' % (NOME, PERMISSOES),
         '/user group set %s policy=%s' % (NOME, PERMISSOES),
         '/user add name=%s group=%s password=%s' % (NOME, NOME, mk['senha']),
         '/user set %s address=%s' % (NOME, barras(cfg)),
         '/certificate add name=mv-modelo common-name=%s days-valid=3650' % NOME,
         '/certificate sign mv-modelo name=%s' % NOME],
        [':global mvc [/ip service get api-ssl certificate]',
         ':global mvl (($mvc="none") || ([:len $mvc]=0) || ($mvc="%s"))' % NOME,
         ':if ($mvl) do={/ip service set api-ssl certificate=%s}' % NOME,
         ':if ($mvl) do={/ip service set api-ssl address=%s}' % barras(cfg),
         ':if ($mvl) do={/ip service set api-ssl disabled=no}',
         ':if (!$mvl) do={:put "PARE: a porta api-ssl ja tem outro uso"}'],
        # a regra já nasce completa: se alguma linha se perder na colagem, ela não libera nada a mais
        ['/ip firewall address-list add list=%s address=%s' % (NOME, x) for x in enderecos(cfg)] +
        ['/ip firewall filter',
         'add chain=input src-address-list=%s protocol=tcp dst-port=%s' % (NOME, mk['porta']),
         'move [find src-address-list=%s] [:pick [find dynamic=no] 0]' % NOME,
         '/'],
    ]


def libera(cfg, novo):
    """Libera mais um endereço deste servidor no MikroTik (o usuário, a porta e o firewall)."""
    return ['/user set %s address=%s' % (NOME, barras(cfg)),
            ':global mvc [/ip service get api-ssl certificate]',
            ':if ($mvc="%s") do={/ip service set api-ssl address=%s}' % (NOME, barras(cfg)),
            '/ip firewall address-list add list=%s address=%s' % (NOME, novo)]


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
    """Os endereços com que este servidor chega ao MikroTik: o da própria saída, quando
    ele é público ou o MikroTik está na rede interna. Com a saída interna e o MikroTik
    público, vão os dois: o interno (quando a rota até ele não passa por NAT, como num
    MikroTik de teste na mesma máquina) e o que o banco enxergou (quando passa)."""
    visto = visto if IPV4.match(visto or '') else ''
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect((host, 8729))                    # só escolhe a rota: nada é enviado
            daqui, la = s.getsockname()[0], s.getpeername()[0]
        if not interno(daqui) or interno(la) or not visto or visto == daqui:
            return daqui
        return daqui + ',' + visto
    except OSError:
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
    host, visto = str(r.get('mk_host') or ''), str(r.get('ip') or '')
    try:
        host = qual_mikrotik(host)
        ip = meu_endereco(host, visto)
        while not enderecos({'ip': ip}):
            ip = perguntar('Qual é o endereço IP fixo deste servidor? ')
    except EOFError:
        ip = meu_endereco(host, visto) if host else visto
        if not host or not enderecos({'ip': ip}):
            print('Não consegui perguntar o endereço do MikroTik neste terminal.')
            return 1
    letras = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
    senha = str((velho.get('mk') or {}).get('senha') or '')                             # instalando de novo: a mesma
    while not (len(senha) == 20 and re.search('[A-Z]', senha) and re.search('[a-z]', senha) and re.search('[0-9]', senha)):
        senha = ''.join(secrets.choice(letras) for _ in range(20))                      # só letras e números
    gravar_json(CONFIG, {'token': token, 'topico': r['topico'], 'ip': ip, 'visto': visto,
                         'mk': {'host': host, 'porta': int(r.get('mk_porta') or 8729), 'usuario': NOME, 'senha': senha}})
    print('Servidor ligado ao MoviOne.')
    return 0


def rodar(coisa):
    laco = asyncio.new_event_loop()
    asyncio.set_event_loop(laco)
    return laco.run_until_complete(coisa)


def pronto(r):
    """O fim feliz do assistente: o que já chega do MikroTik e, se faltar a permissão
    de testes (o grupo de uma instalação antiga), a linha que acerta."""
    print('\n' + '=' * 64 + '\n PRONTO! O MikroTik %s (RouterOS %s) respondeu: %s.'
          % (r.get('nome') or '', r.get('versao') or '?', r['detalhe']))
    for linha in resumo(r.get('info') or {}):
        print(' ' + linha[:1].upper() + linha[1:] + '.')
    if ((r.get('info') or {}).get('ping') or {}).get('erro') == 'sem_permissao':
        print('=' * 64)
        bloco('Falta a permissão de testes (ping). Cole esta linha no MikroTik', ['/user group set %s policy=%s' % (NOME, PERMISSOES)],
              'Aperte ENTER no WinBox. O MoviOne confere de novo sozinho em até 5 minutos.')
        print('Depois pode fechar esta janela e avisar no chat.')
    else:
        print(' Pode fechar esta janela e avisar no chat.\n' + '=' * 64)
    return 0


def assistente(cfg):
    um, dois, tres = passos(cfg)
    # instalando de novo (para atualizar o programa): se este servidor já fala com o
    # MikroTik, não precisa colar nada lá
    if '%s:%s' % (cfg['mk']['host'], cfg['mk'].get('porta') or 8729) in (ler_json(caminho_pino(), {}) or {}):
        print('Conferindo a ligação com o MikroTik (%s)...' % cfg['mk']['host'])
        r = rodar(testar(cfg['mk']))
        if r['situacao'] == 'ok':
            return pronto(r)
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
                return pronto(r)
            print('\nAinda não: ' + r['_texto'] + '  [%s]' % r['situacao'])
            calado = r['situacao'] == 'porta_fechada' and 'recusou' not in r['detalhe']
            recusas += r['situacao'] == 'porta_fechada' and not calado
            if calado or recusas > 1:                  # não respondeu: é o firewall
                bloco('PASSO 3: a porta está fechada. Cole estas linhas no MikroTik', tres, 'Aperte ENTER no WinBox. Libera só este servidor (%s), só nesta porta.' % cfg['ip'])
            elif r['situacao'] in ('porta_fechada', 'porta_incompleta'):       # respondeu, mas o serviço não está pronto
                bloco('Cole de novo o PASSO 2 no MikroTik', dois, 'Aperte ENTER no WinBox. Se aparecer "PARE", não continue e avise no chat.')
            elif r['situacao'] == 'senha_recusada':
                bloco('Cole estas linhas no MikroTik', ['/user set %s password=%s' % (NOME, cfg['mk']['senha']), '/user set %s address=%s' % (NOME, barras(cfg))], 'Aperte ENTER no WinBox. Elas acertam a senha e o endereço do usuário de leitura.')
            else:
                print('Avise no chat o código entre colchetes: [%s]' % r['situacao'])
            print('MikroTik: %s. Endereço deste servidor, liberado nele: %s.' % (cfg['mk']['host'], ', '.join(enderecos(cfg))))
            print('Se o MikroTik enxerga este servidor por outro endereço (veja no WinBox em IP > Firewall > Connections,\n'
                  'nas conexões para a porta %s), digite I para liberar esse endereço também.' % cfg['mk']['porta'])
            fala = perguntar('ENTER testa de novo. E muda o endereço do MikroTik. I libera outro endereço deste servidor. S sai: ').lower()
            if fala.startswith('s'):
                break
            if fala.startswith('e'):
                visto = cfg.get('visto') or next((x for x in enderecos(cfg) if not interno(x)), '')
                cfg['mk']['host'] = qual_mikrotik(cfg['mk']['host'])
                cfg['ip'] = meu_endereco(cfg['mk']['host'], visto)
                gravar_json(CONFIG, cfg)
                um, dois, tres = passos(cfg)
                subprocess.call(['systemctl', 'restart', 'movione-medidor.service'])
            elif fala.startswith('i'):
                novo = perguntar('Endereço deste servidor que o MikroTik enxerga (por exemplo 10.0.0.5): ')
                if not IPV4.match(novo):
                    print('Não entendi esse endereço.')
                elif novo not in enderecos(cfg):
                    cfg['ip'] = ','.join(enderecos(cfg) + [novo])
                    gravar_json(CONFIG, cfg)
                    um, dois, tres = passos(cfg)
                    bloco('Cole estas linhas no MikroTik', libera(cfg, novo), 'Aperte ENTER no WinBox. Elas liberam também o endereço %s, só para o medidor.' % novo)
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
