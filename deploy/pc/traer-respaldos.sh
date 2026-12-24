#!/usr/bin/env bash
# Trae a esta PC los respaldos diarios que hace el VPS (segunda copia, fuera del
# servidor). No se conecta a Atlas: la IP de la PC cambia y Atlas la rechaza.
# Pesa ~100 KB al dia. Lo corre reservas-respaldo.timer; ver docs/RESPALDOS.md.
#     deploy/pc/traer-respaldos.sh
set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DESTINO="$RAIZ/deploy/.destino.json"
LOCAL="${BACKUP_DIR:-$HOME/Dastan/respaldos/reservas}"
CONSERVAR="${BACKUP_KEEP:-90}"
MAX_HORAS=48
FECHA='????-??-??T??-??-??-???Z'

avisar() {
	echo "Error: $1" >&2
	(cd "$RAIZ/backend" && AVISO="$1" node -e '
		require("dotenv").config({ quiet: true });
		require("./utils/telegram").sendTelegram(`Copia en la PC del respaldo de reservas FALLO\n${process.env.AVISO}`);
	') || true
	exit 1
}

[[ -f $DESTINO ]] || avisar "falta deploy/.destino.json (lo crea deploy/desplegar.sh)"
ip=$(jq -r .Ip "$DESTINO") usuario=$(jq -r .Usuario "$DESTINO") llave=$(jq -r .Llave "$DESTINO")

mkdir -p "$LOCAL"
chmod 700 "$LOCAL"
copiado=""
for intento in 1 2 3; do
	# Sin --delete: lo que el VPS ya borro se conserva aqui.
	if rsync -rtz --chmod=D700,F600 -e "ssh -i '$llave' -o BatchMode=yes -o ConnectTimeout=20" \
		"$usuario@$ip:/opt/reservas/respaldos/" "$LOCAL/"; then
		copiado=1
		break
	fi
	[[ $intento == 3 ]] || sleep 60
done
[[ -n $copiado ]] || avisar "no se pudo copiar del VPS"

# Completos (con manifest.json), del mas viejo al mas nuevo.
mapfile -t completos < <(cd "$LOCAL" && compgen -G "$FECHA/manifest.json" | cut -d/ -f1 | sort)
((${#completos[@]})) || avisar "no hay ningun respaldo completo"
ultimo=${completos[-1]}

gzip -t "$LOCAL/$ultimo"/*.jsonl.gz || avisar "el respaldo $ultimo esta danado"
while IFS=$'\t' read -r nombre cuantos; do
	hay=$(zcat "$LOCAL/$ultimo/$nombre.jsonl.gz" | wc -l) || avisar "falta $nombre en $ultimo"
	[[ $hay == "$cuantos" ]] || avisar "$nombre tiene $hay documentos en $ultimo y deberia tener $cuantos"
done < <(jq -r '.collections | to_entries[] | "\(.key)\t\(.value)"' "$LOCAL/$ultimo/manifest.json")

edad=$((($(date +%s) - $(date -d "$(jq -r .created_at "$LOCAL/$ultimo/manifest.json")" +%s)) / 3600))
((edad <= MAX_HORAS)) || avisar "el ultimo respaldo del VPS tiene $edad horas: revisa deploy/desplegar.sh respaldar"

sobran=$((${#completos[@]} - CONSERVAR))
for ((i = 0; i < sobran; i++)); do rm -rf -- "${LOCAL:?}/${completos[i]}"; done
echo "Respaldos en la PC: ${#completos[@]}; el ultimo, $ultimo (hace $edad h), verificado."
