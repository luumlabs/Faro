#!/usr/bin/env bash
# CI only (.github/workflows/ci.yml, the Linux server jobs, before anything is installed with apt): a stalled Ubuntu
# mirror is left for the next one instead of taking the job's whole time limit.
#
# GitHub's Ubuntu image gives apt a list of mirrors, its regional one first and Ubuntu's own archive after it, only for
# the regional mirrors it knows: Azure's and us-east-2's (actions/runner-images configure-apt-sources.sh). A runner
# given us-west-2's mirror had no second one; that mirror stalled in the middle of a run, packages timed out one by
# one, half a minute each, and the job ran out of its 45 minutes before its last checks began (run 48083540432).
#
# Whatever regional mirror the sources name goes first here and the archive after it, and apt gives a mirror that
# does not answer 15 seconds, once, before it asks the next: the values the image uses where it has a list. Every
# package is still checked against Ubuntu's signed indexes, whichever mirror serves it. arm64 runners are served by
# ports.ubuntu.com, which has no second mirror: their sources name no *.archive.ubuntu.com, and nothing changes there.
set -euo pipefail
sources=${FARO_APT_SOURCES:-/etc/apt/sources.list.d/ubuntu.sources}
mirrors=${FARO_APT_MIRRORS:-/etc/apt/apt-mirrors.txt}
# After the image's own zz-retries, so these are the values apt uses.
conf=${FARO_APT_CONF:-/etc/apt/apt.conf.d/zzz-faro-ci}

regional=$(grep -Eo 'http://[a-z0-9-]+(\.[a-z0-9-]+)*\.archive\.ubuntu\.com/ubuntu' "$sources" | sort -u | head -n 1 || true)
if [ -n "$regional" ]; then
  printf '%s/\tpriority:1\nhttps://archive.ubuntu.com/ubuntu/\tpriority:2\nhttps://security.ubuntu.com/ubuntu/\tpriority:3\n' "$regional" > "$mirrors"
  rewritten=$(sed -E 's#http://([a-z0-9.-]+\.)?(archive|security)\.ubuntu\.com/ubuntu/?([[:space:]]|$)#mirror+file:'"$mirrors"'\3#' "$sources")
  printf '%s\n' "$rewritten" > "$sources"
fi
# Short waits only where there is somewhere else to go: with a single mirror, a timeout is a failure, not a fallback.
if grep -q 'mirror+file:' "$sources"; then
  printf 'Acquire::Retries "1";\nAcquire::http::Timeout "15";\nAcquire::https::Timeout "15";\n' > "$conf"
fi
echo "apt sources ($sources):"
cat "$sources"
if [ -f "$mirrors" ]; then
  echo "apt mirrors ($mirrors):"
  cat "$mirrors"
fi
