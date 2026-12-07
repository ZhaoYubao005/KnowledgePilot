#!/usr/bin/env bash
# Read-only inventory. No installation, firewall mutation, model pull or data write.
set -euo pipefail
[[ $(uname -s) == Linux ]] || { echo 'BLOCKED: native Linux required'; exit 1; }
printf 'UTC: '; date -u +%FT%TZ
uname -m
cat /etc/os-release
free -m
df -h / /var/lib/docker 2>/dev/null || df -h /
docker version
docker compose version
docker info --format '{{.OSType}} {{.Architecture}} {{.OperatingSystem}}'
printf '\nExisting containers (do not replace):\n'
docker ps --format '{{.Names}} {{.Status}} {{.Ports}}'
printf '\nListeners (8000/8080/11435 must be free before first start):\n'
ss -lnt
printf '\nEffective SSH settings (requires root):\n'
if [[ $EUID == 0 ]]; then
    sshd -T | awk '/^(passwordauthentication|pubkeyauthentication|permitrootlogin|gatewayports|allowtcpforwarding|permitopen|permitlisten) /'
    command -v ufw >/dev/null && ufw status verbose || true
else
    echo 'BLOCKED: privileged SSH/firewall inventory not checked'
fi
echo 'Security group, trial balance, renewal, bandwidth and paid add-ons require cloud console evidence.'
echo 'Do not count this inventory or /health as application acceptance.'
