#!/usr/bin/env bash
# Confere se este servidor (Linux) serve para o MoviOne ler o MikroTik e os roteadores dos clientes.
# Só LÊ: não instala, não muda e não envia nada. O resultado aparece nesta tela e não tem senha.
#
#   curl -fsSL https://movicontrol.vercel.app/medidor/conferir.sh | bash
set -u
export LC_ALL=C.UTF-8 2>/dev/null

principal() {
  local v p i nome lista
  tem() { command -v "$1" >/dev/null 2>&1; }
  diz() { local t="${2# }"; t="${t% }"; printf '%s: %s\n' "$1" "${t:-não achei}"; }
  # abre e fecha uma conexão, por no máximo 2 segundos, sem mandar nada
  responde() { timeout 2 bash -c "exec 3<>/dev/tcp/$1/$2" 2>/dev/null; }
  chega() { [ "$(curl -s -o /dev/null -m 8 -w '%{http_code}' "$1" 2>/dev/null)" != 000 ] && echo sim || echo NÃO; }

  echo "--- MoviOne: conferência do servidor ---"

  # a máquina
  v="$( . /etc/os-release 2>/dev/null; echo "${PRETTY_NAME:-}")"
  diz "Sistema" "${v:-desconhecido} ($(uname -m))"
  v="$(systemd-detect-virt 2>/dev/null)"
  case "$v" in none) v="física" ;; '') v="não sei" ;; *) v="virtual ($v)" ;; esac
  diz "Máquina" "$v, ligada há $(awk '{printf "%d", $1/86400}' /proc/uptime 2>/dev/null) dias"
  i="$(grep -c '^processor' /proc/cpuinfo 2>/dev/null)"
  grep -qw avx /proc/cpuinfo 2>/dev/null && v="com AVX" || v="sem AVX"
  diz "Processador" "$i núcleos, $v, carga $(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null)"
  diz "Memória" "$(awk '/^MemTotal/{t=$2} /^MemAvailable/{a=$2} END{printf "%.1f GB no total, %.1f GB livres", t/1048576, a/1048576}' /proc/meminfo 2>/dev/null)"
  diz "Disco livre" "$(df -Pk / /var /opt 2>/dev/null | awk 'NR>1 && !visto[$6]++ {printf "%s%s %.0f GB", (n++ ? ", " : ""), $6, $4/1048576}')"
  [ -d /run/systemd/system ] && v="systemd" || v="sem systemd"
  diz "Base" "$v, $(python3 -V 2>&1 | grep -o 'Python [0-9.]*' || echo 'sem Python 3'), usuário $(id -un 2>/dev/null)"

  # o que já roda aqui (só os nomes)
  lista=""
  if tem systemctl; then
    for nome in docker mysql mysqld mariadb postgresql mongod redis-server nginx apache2 httpd lighttpd freeradius radiusd \
                zabbix-server grafana-server prometheus influxdb asterisk pveproxy smbd named bind9 unbound isc-dhcp-server \
                ufw firewalld unifi genieacs-cwmp; do
      systemctl is-active --quiet "$nome" 2>/dev/null && lista="$lista $nome"
    done
  fi
  diz "Já roda aqui" "${lista:-nenhum dos programas que procurei}"
  # o IXC mora aqui? (nesse caso não se instala nada nesta máquina). Procura a pasta, o programa e a página
  v="$(ls -d /var/www/*[Ii][Xx][Cc]* /var/www/html/*[Ii][Xx][Cc]* /opt/*[Ii][Xx][Cc]* /etc/*[Ii][Xx][Cc]* /usr/local/*[Ii][Xx][Cc]* /home/*[Ii][Xx][Cc]* 2>/dev/null | head -n 1)"
  [ -z "$v" ] && tem ps && v="$(ps -eo comm= 2>/dev/null | grep -i 'ixc' | head -n 1)"
  # -k só aqui: é este servidor falando com ele mesmo, e o certificado não é do endereço 127.0.0.1
  [ -z "$v" ] && curl -skL -m 5 http://127.0.0.1/ 2>/dev/null | head -c 200000 | grep -qi 'ixc' && v="página na porta 80"
  [ -n "$v" ] && v="SIM ($v)" || v="não"
  diz "IXC nesta máquina" "$v"

  # portas que os programas novos usariam (0A = porta aberta esperando conexão)
  lista=""
  for p in 80 443 3000 7547 7557 7567 8080 27017; do
    cat /proc/net/tcp /proc/net/tcp6 2>/dev/null | awk '$4=="0A"{sub(/.*:/,"",$2); print $2}' | grep -qix "$(printf '%04X' "$p")" && lista="$lista $p"
  done
  diz "Portas ocupadas" "${lista:-nenhuma das que preciso}"

  # a rede
  if tem ip; then
    lista="$(ip -4 -o addr show scope global 2>/dev/null | awk '$2 !~ /^(docker|br-|veth|virbr|lxc|lxd|cni|flannel|cali|tap|fwbr)/ {printf "%s%s", (n++ ? ", " : ""), $4}')"
    v="$(ip -4 route show default 2>/dev/null | awk '{for (i=1;i<NF;i++) if ($i=="via") {print $(i+1); exit}}')"
  else
    lista="$(hostname -I 2>/dev/null)"; v=""
  fi
  diz "Endereço" "$lista"
  if [ -n "$v" ]; then
    lista=""
    for p in 8291 8728 8729; do responde "$v" "$p" && lista="$lista $p"; done
    diz "Saída da rede" "$v$([ -n "$lista" ] && echo " (é um MikroTik, responde em$lista)" || echo " (não respondeu como MikroTik)")"
  fi
  diz "Alcança o MoviOne" "$(chega https://movicontrol.vercel.app/versao.js), o banco: $(chega https://mgtetsmcswdtvsgewcen.supabase.co/auth/v1/health)"

  echo "--- Pronto. Nada foi instalado nem mudado. Copie estas linhas e mande no chat. ---"
}
principal
