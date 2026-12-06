#!/bin/sh
# The sandbox of project commands on a Linux server, set up as root for the user Piomio runs as:
#   sudo sh ~<user>/.local/lib/piomio/current/packaging/linux/sandbox.sh <user>
# install.sh runs it when it runs as root; a hub installed before it existed names this line in the task's chat.
#
# 1. bubblewrap, socat and ripgrep (with apt-get), if any is missing.
# 2. Where Ubuntu's AppArmor refuses unprivileged programs user namespaces (kernel.apparmor_restrict_unprivileged_userns
#    = 1), the sandbox can't make the one it needs inside bubblewrap's. Rather than lifting that for everyone, Piomio
#    gets its own copy of bwrap, /usr/local/lib/piomio/bwrap, that only <user>'s group may run, and an AppArmor profile
#    that lets that copy make them; every other program and user stays restricted. The sandbox uses the copy when it is
#    there (packages/shared/src/sandbox-run.ts), and apt keeps it in step with the bubblewrap package.
# Undo: sudo apparmor_parser -R /etc/apparmor.d/piomio-sandbox, then delete that file, /etc/apt/apt.conf.d/90piomio-bwrap
# and /usr/local/lib/piomio.
set -eu

case "${PIOMIO_LANG:-${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}}" in
  ru*) L=ru ;;
  *) L=en ;;
esac

# What it says, in English and Russian (packages/core/test/install-script.test.ts keeps them in step).
msg() {
  case "$L:$1" in
    en:usage) echo "Run it as root with the user Piomio runs as: sudo sh %s piomio" ;;
    ru:usage) echo "Запустите от root с пользователем, от которого работает Piomio: sudo sh %s piomio" ;;
    en:fail) echo "Could not set up the sandbox of project commands; setup commands of projects will not run. Later: sudo %s" ;;
    ru:fail) echo "Не удалось настроить песочницу для команд проектов, команды подготовки проектов не запустятся. Позже: sudo %s" ;;
    en:ready) echo "The sandbox of project commands is ready." ;;
    ru:ready) echo "Песочница для команд проектов готова." ;;
  esac
}

say() {
  key=$1
  shift
  # shellcheck disable=SC2059 # the catalog's messages are the formats
  printf "$(msg "$key")\n" "$@"
}

USER_NAME="${1:-}"
if [ "$(id -u)" != 0 ] || [ -z "$USER_NAME" ] || ! id "$USER_NAME" >/dev/null 2>&1; then
  say usage "$0" >&2
  exit 1
fi

if ! command -v bwrap >/dev/null 2>&1 || ! command -v socat >/dev/null 2>&1 || ! command -v rg >/dev/null 2>&1; then
  SBX="apt-get install -y --no-install-recommends bubblewrap socat ripgrep"
  command -v apt-get >/dev/null 2>&1 || { say fail "$SBX" >&2; exit 1; }
  # shellcheck disable=SC2086 # a command line
  DEBIAN_FRONTEND=noninteractive $SBX >/dev/null 2>&1 || { say fail "$SBX" >&2; exit 1; }
fi

if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ] && command -v apparmor_parser >/dev/null 2>&1; then
  BW=/usr/local/lib/piomio/bwrap
  BWCOPY="install -m 0750 -o root -g $(id -gn "$USER_NAME") $(command -v bwrap) $BW"
  install -d -m 0755 /usr/local/lib/piomio
  $BWCOPY
  cat >/etc/apparmor.d/piomio-sandbox <<EOF
# Piomio: its own copy of bubblewrap (only the group of the user $USER_NAME may run it) may make user namespaces, for
# the sandbox of project commands. Written by Piomio's packaging/linux/sandbox.sh.
abi <abi/5.0>,
include <tunables/global>
profile piomio-sandbox $BW flags=(unconfined) {
  userns,
  include if exists <local/piomio-sandbox>
}
EOF
  cat >/etc/apt/apt.conf.d/90piomio-bwrap <<EOF
// Piomio: keeps its copy of bwrap ($BW) in step with the bubblewrap package. Written by Piomio's packaging/linux/sandbox.sh.
DPkg::Post-Invoke { "if [ -d /usr/local/lib/piomio ] && ! cmp -s $(command -v bwrap) $BW; then $BWCOPY; fi"; };
EOF
  apparmor_parser -r /etc/apparmor.d/piomio-sandbox >/dev/null 2>&1 || { say fail "$0 $USER_NAME" >&2; exit 1; }
fi
say ready
