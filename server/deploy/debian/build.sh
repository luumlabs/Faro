#!/bin/sh
set -eu
runtime=${1:?pass the Node executable}
license=${2:?pass its distribution license}
kind=${3:?pass development or release}
root=/package
version=$(node -p "require('/packaging/package.json').version")-19
if [ -n "${FARO_DEB_CANDIDATE:-}" ]; then
  printf '%s\n' "$FARO_DEB_CANDIDATE" | grep -Eq '^[1-9][0-9]*\.[1-9][0-9]*$' || {
    echo "Expected a numeric workflow run and attempt for FARO_DEB_CANDIDATE." >&2
    exit 1
  }
  version="${version}~ci${FARO_DEB_CANDIDATE}"
elif [ "$kind" = development ]; then
  version="${version}~dev1"
fi
arch=$(dpkg --print-architecture)
case "$arch" in amd64|arm64) ;; *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; esac
dpkg --validate-version "$version"
install -d "$root/DEBIAN" "$root/usr/bin" "$root/usr/lib/systemd/user" "$root/usr/share/doc/faro-server" /packages
case "$kind" in
  release)
    notice=$(dirname "$runtime")/OPENSSL-NOTICE
    test -s "$notice" && test -s "$license"
    grep -aq 'CRYPTOGAMS by ' "$notice"
    grep -aq 'see OPENSSL-NOTICE' "$runtime"
    if grep -aq 'CRYPTOGAMS by ' "$runtime"; then echo 'Executable includes a credit outside its notice.' >&2; exit 1; fi
    install -m 0644 "$notice" "$root/opt/faro/OPENSSL-NOTICE"
    ;;
  development) ;;
  *) echo "Unknown package kind." >&2; exit 1 ;;
esac
cp --remove-destination "$runtime" "$root/opt/faro/bin/node"
install -m 0644 "$license" "$root/opt/faro/Node-LICENSE"
"$root/opt/faro/bin/node" -e 'const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(":memory:"); if (db.prepare("SELECT 42 AS value").get().value !== 42) process.exit(1); db.close()'
# Test the relocated runtime in the package tree without using the account's state.
reach_home=$(mktemp -d)
HOME="$reach_home" "$root/opt/faro/server/agent-reach/bin/agent-reach" channels >/dev/null
rm -r "$reach_home"
ln -s /opt/faro/bin/faro-server "$root/usr/bin/faro-server"
install -m 0644 /packaging/faro-server.service "$root/usr/lib/systemd/user/faro-server.service"
install -m 0644 /packaging/faro-server-health.service /packaging/faro-server-health.timer "$root/usr/lib/systemd/user/"
install -Dm 0755 /packaging/faro-server-health "$root/usr/lib/faro-server/faro-server-health"
helpers="$root/usr/lib/faro-server"
cc -std=c11 -O2 -Wall -Wextra -Werror -static /packaging/sandbox-ns.c -o "$helpers/sandbox-ns"
cc -std=c11 -O2 -Wall -Wextra -Werror -static -DNAMESPACE_PROVIDER /packaging/sandbox-ns.c -o "$helpers/sandbox-provider"
chmod 0700 "$helpers/sandbox-provider"
chmod 0750 "$helpers/sandbox-ns"
install -Dm644 /packaging/faro-sandbox.socket "$root/usr/lib/systemd/system/faro-sandbox.socket"
install -m644 /packaging/faro-sandbox@.service "$root/usr/lib/systemd/system/"
install -Dm644 /packaging/faro-sandbox.apparmor "$root/usr/share/faro-server/faro-sandbox.apparmor"
install -m755 /packaging/preinst /packaging/postinst /packaging/prerm /packaging/postrm "$root/DEBIAN/"
cat "$root/opt/faro/NOTICE.md" "$root/opt/faro/LICENSE.md" > "$root/usr/share/doc/faro-server/copyright"
{
  printf 'Version: %s\nArchitecture: %s\nInstalled-Size: %s\n' "$version" "$arch" "$(du -sk "$root" | cut -f1)"
  cat /packaging/control
} > "$root/DEBIAN/control"
# Keep the payload root-owned except for the group that can execute the launcher.
getent group faro-sandbox >/dev/null || groupadd --system faro-sandbox
chown -hR root:root "$root"
chgrp faro-sandbox "$helpers/sandbox-ns"
dpkg-deb -Zxz -z4 --threads-max=2 --build "$root" "/packages/faro-server_${version}_${arch}.deb"
sh /packaging/build-desktop.sh /packaging/desktop /packaging/icon.png "$root/opt/faro" "$version" /packages /packaging/ui /packaging/desktop_session.py
