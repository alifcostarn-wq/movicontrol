#!/usr/bin/env bash
# Instala neste servidor a ligação do MoviOne com o MikroTik, o "medidor" (Linux com
# systemd e Python 3): a base do monitoramento do MikroTik pelo MoviOne.
#
#   curl -fsSL https://movicontrol.vercel.app/medidor/instalar.sh | bash -s -- CODIGO     (instala)
#   curl -fsSL https://movicontrol.vercel.app/medidor/instalar.sh | bash                  (atualiza o programa)
#   curl -fsSL https://movicontrol.vercel.app/medidor/instalar.sh | bash -s -- --remover  (remove)
#
# Para atualizar não precisa de código nem de mexer no MikroTik: o programa novo
# entra no lugar do antigo e confere a ligação.
#
# O que ele faz aqui: guarda um programa em /opt/movione-medidor, cria uma conta sem
# acesso (movione-medidor) e um serviço com pouca memória e pouca CPU. Não abre porta,
# não mexe em outros programas e não instala nada além disso.
set -euo pipefail

principal() {
  local base="${MEDIDOR_BASE:-https://movicontrol.vercel.app/medidor}"
  local resumo="730daf31e5d607925c7971196c5a1ed718e53e7e377f6f72d0d482506e58c457"                       # sha256 do medidor.py desta versão
  local pasta=/opt/movione-medidor config=/etc/movione-medidor.json estado=/var/lib/movione-medidor
  local conta=movione-medidor unidade=/etc/systemd/system/movione-medidor.service py baixado
  parar() { printf '\n%s\n' "$1" >&2; exit 1; }
  de_pe() {
    if systemctl is-active --quiet movione-medidor.service; then echo "Serviço: ligado."; return 0; fi
    echo "O serviço não ficou ligado. Mande estas linhas no chat (não têm senha):"
    journalctl -u movione-medidor.service -n 8 --no-pager 2>/dev/null || true
    return 1
  }

  if [ "$(id -u)" -ne 0 ]; then
    command -v sudo >/dev/null || parar "Entre como root neste servidor e rode o comando de novo."
    exec sudo -- bash -c "$(curl -fsSL "$base/instalar.sh")" instalar "$@"
  fi
  command -v systemctl >/dev/null && [ -d /run/systemd/system ] || parar "Este servidor não usa o systemd. Avise no chat antes de continuar."
  py="$(command -v python3 || true)"
  [ -n "$py" ] && "$py" -c 'import sys, ssl, asyncio; sys.exit(sys.version_info < (3, 6))' || parar "Falta o Python 3 neste servidor. Avise no chat antes de continuar."

  if [ "${1:-}" = "--remover" ]; then
    [ -f "$pasta/medidor.py" ] && "$py" -I "$pasta/medidor.py" --desfazer
    systemctl disable --now movione-medidor.service 2>/dev/null || true
    rm -f "$unidade" "$config" "$pasta/medidor.py" "$estado/identidade.json"
    rmdir "$pasta" "$estado" 2>/dev/null || true
    systemctl daemon-reload
    userdel "$conta" 2>/dev/null || true
    echo "Medidor removido deste servidor."
    return 0
  fi

  baixado="$(mktemp)"
  trap "rm -f '$baixado'" EXIT
  echo "Baixando o medidor..."
  curl -fsSL "$base/medidor.py" -o "$baixado"
  echo "$resumo  $baixado" | sha256sum -c --status || parar "O arquivo baixado não confere. Não instalei nada. Tente de novo em alguns minutos."

  id -u "$conta" >/dev/null 2>&1 || useradd --system --user-group --no-create-home --home-dir /nonexistent --shell "$(command -v nologin || echo /bin/false)" "$conta"
  install -d -m 755 "$pasta"
  install -d -m 750 -o "$conta" -g "$conta" "$estado"
  install -m 644 "$baixado" "$pasta/medidor.py"

  if [ -n "${1:-}" ]; then
    "$py" -I "$pasta/medidor.py" --parear "$1" || exit 1
  elif [ ! -f "$config" ]; then
    parar "Falta o código no fim do comando. Copie o comando inteiro que está no chat."
  fi
  chown "root:$conta" "$config"
  chmod 640 "$config"

  cat > "$unidade" <<FIM
[Unit]
Description=MoviOne: ligação com o MikroTik (medidor)
After=network-online.target
Wants=network-online.target

[Service]
User=$conta
Group=$conta
ExecStart=$py -I $pasta/medidor.py --servico
Restart=always
RestartSec=10
StateDirectory=movione-medidor
MemoryMax=96M
CPUQuota=25%
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes

[Install]
WantedBy=multi-user.target
FIM
  systemctl daemon-reload
  systemctl enable movione-medidor.service >/dev/null 2>&1
  systemctl restart movione-medidor.service
  sleep 3
  de_pe || return 1
  "$py" -I "$pasta/medidor.py" --assistente
  de_pe
}
principal "$@"
