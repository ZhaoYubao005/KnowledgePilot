#!/usr/bin/env bash
# Linux-only dedicated private deployment. Does not install Docker or pull models.
set -euo pipefail
umask 077
SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
REPO=$(cd -- "$SCRIPT_DIR/../.." && pwd)
: "${KP_ECS_ROOT:?Set an absolute dedicated root, e.g. /srv/knowledgepilot-v17}"
[[ "$KP_ECS_ROOT" == /* && "$KP_ECS_ROOT" != / ]] || exit 2
action=${1:-status}
compose=(docker compose --env-file /dev/null -f "$REPO/deploy/ecs/compose.yaml" -p knowledgepilot-v17-private)
check_owned() {
    python3 - "$SCRIPT_DIR" "$KP_ECS_ROOT" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
from data_ops import owned
owned(sys.argv[2])
PY
}
case "$action" in
    init)
        [[ $EUID == 0 ]] || { echo 'init requires root for UID 10001 ownership'; exit 2; }
        python3 "$SCRIPT_DIR/data_ops.py" init "$KP_ECS_ROOT"
        # This directory has just been created exclusively; no recursive chown.
        chown 10001:10001 "$KP_ECS_ROOT/data"
        ;;
    start)
        check_owned
        [[ $(uname -s) == Linux ]] || exit 2
        for port in 8000 8080; do
            if ss -H -lnt "sport = :$port" | grep -q .; then
                echo "Refuse to replace existing listener on $port. Use restart for this stack."; exit 2
            fi
        done
        listeners=$(ss -H -lnt 'sport = :11435')
        [[ -n "$listeners" ]] || { echo 'BLOCKED: model tunnel not listening'; exit 2; }
        if awk '{print $4}' <<< "$listeners" | grep -vE '^(127\.0\.0\.1|\[::1\]):11435$' | grep -q .; then
            echo 'BLOCKED: model tunnel is exposed beyond loopback. Check GatewayPorts no.'; exit 2
        fi
        python3 "$SCRIPT_DIR/model_probe.py" --origin http://127.0.0.1:11435
        "${compose[@]}" config --quiet
        "${compose[@]}" up -d --no-build --pull never
        ;;
    stop) check_owned; "${compose[@]}" stop ;;
    restart) check_owned; "${compose[@]}" restart ;;
    status)
        check_owned
        "${compose[@]}" ps
        ids=$("${compose[@]}" ps -q)
        if [[ -n "$ids" ]]; then docker stats --no-stream $ids; fi
        free -m; df -h "$KP_ECS_ROOT"; ss -lnt
        ;;
    logs) check_owned; "${compose[@]}" logs --tail 100 ;;
    backup)
        check_owned
        : "${2:?Supply an absolute archive path outside the root}"
        "${compose[@]}" stop
        [[ -z $("${compose[@]}" ps --status running -q) ]] || { echo 'Writers still running'; exit 2; }
        # Leave stopped on failure; never report a failed archive as a backup.
        python3 "$SCRIPT_DIR/data_ops.py" backup "$KP_ECS_ROOT" "$2" --writers-stopped
        "${compose[@]}" start
        ;;
    restore)
        : "${2:?Supply backup archive}" "${3:?Supply fresh absolute destination}"
        [[ $EUID == 0 ]] || { echo 'restore requires root for ownership'; exit 2; }
        python3 "$SCRIPT_DIR/data_ops.py" restore "$2" "$3"
        # data_ops refuses existing destinations and verifies every file hash.
        chown -R 10001:10001 "$3/data"
        echo 'Restored to a fresh path only. No live data or Compose binding changed.'
        ;;
    *) echo 'Usage: stack.sh init|start|stop|restart|status|logs|backup ARCHIVE|restore ARCHIVE NEW_ROOT'; exit 2 ;;
esac
