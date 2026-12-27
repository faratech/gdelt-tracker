#!/bin/bash
# Install or update GDELT tracker as a systemd service, from a checkout of this
# repository. It brings its own Node and user, listens only on this machine, and
# changes nothing else. Run it again after pulling to update.
set -euo pipefail

name=gdelt-tracker
home=/opt/$name
port=${PORT:-8000}
node_line=latest-v24.x
source=$(cd "$(dirname "$0")/.." && pwd)

[ "$(id -u)" = 0 ] || { echo "Run this as root." >&2; exit 1; }
command -v systemctl > /dev/null || { echo "This needs systemd." >&2; exit 1; }
case $(uname -m) in
  x86_64) arch=x64 ;;
  aarch64) arch=arm64 ;;
  *) echo "There is no Node for $(uname -m)." >&2; exit 1 ;;
esac
if ! systemctl is-active --quiet $name && (exec 3<> "/dev/tcp/127.0.0.1/$port") 2> /dev/null; then
  echo "Port $port is in use. Choose another: PORT=8001 $0" >&2
  exit 1
fi

mkdir -p $home
# Not in /tmp, where some systems do not let programs run.
work=$(mktemp -d $home/work.XXXXXX)
trap 'rm -rf "$work"' EXIT
chmod 755 "$work"
id $name > /dev/null 2>&1 || useradd --system --user-group --home-dir /var/lib/$name --shell "$(command -v nologin || echo /bin/false)" $name

if [ ! -x $home/node/bin/node ]; then
  echo "Getting Node"
  sums=$(curl -fsSL "https://nodejs.org/dist/$node_line/SHASUMS256.txt")
  line=$(grep -- "-linux-$arch.tar.gz\$" <<< "$sums")
  file=${line##* }
  curl -fsSL "https://nodejs.org/dist/$node_line/$file" -o "$work/$file"
  (cd "$work" && sha256sum --check --quiet <<< "$line")
  mkdir "$work/node"
  tar -xzf "$work/$file" -C "$work/node" --strip-components=1 --no-same-owner
  mv "$work/node" $home/node
fi

echo "Building"
mkdir "$work/build"
tar -C "$source" --exclude=./.git --exclude=./node_modules --exclude=./dist \
  --exclude='.env*' --exclude='*.env' --exclude='*.key' --exclude='openrouter-api-key' \
  -cf - . | tar -C "$work/build" -xf -
chown -R $name: "$work/build"
# Packages can run code while they install, so this is not done as root.
nice runuser -u $name -- env HOME="$work/build" PATH="$home/node/bin:$PATH" bash -c 'cd "$1" && npm ci --no-audit --no-fund && npm run build' - "$work/build"
rm -rf $home/app.new
mkdir $home/app.new
cp -r "$work/build/dist" "$work/build/package.json" $home/app.new/
chown -R root: $home/app.new
chmod -R a+rX $home

cat > /etc/systemd/system/$name.service <<UNIT
[Unit]
Description=GDELT tracker
After=network-online.target
Wants=network-online.target

[Service]
User=$name
WorkingDirectory=$home/app
ExecStart=$home/node/bin/node --disable-warning=ExperimentalWarning dist/server.js
Environment=NODE_ENV=production HOST=127.0.0.1 PORT=$port TRUST_PROXY=1
Environment=ARCHIVE_DIR=/var/lib/$name/news TRANSLATE_DIR=/var/lib/$name/models REMOVED_FILE=/etc/$name.removed
# Further settings, one NAME=value a line.
EnvironmentFile=-/etc/$name.env
StateDirectory=$name
Restart=always
RestartSec=5
# Other programs on this machine come first.
MemoryHigh=2G
MemoryMax=3G
CPUQuota=200%
Nice=10
IOSchedulingClass=idle
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
UNIT

rm -rf $home/app.old
[ ! -d $home/app ] || mv $home/app $home/app.old
mv $home/app.new $home/app
# On systems with SELinux, programs need the labels of their place.
! command -v restorecon > /dev/null || restorecon -R $home /etc/systemd/system/$name.service
systemctl daemon-reload
systemctl enable --quiet $name
systemctl restart $name
for _ in $(seq 60); do
  if curl -fs "http://127.0.0.1:$port/healthz" > /dev/null; then
    echo "Running at http://127.0.0.1:$port. The first week of news takes a few minutes to load."
    exit 0
  fi
  sleep 1
done
echo "It did not start. Its last messages:" >&2
journalctl -u $name -n 30 --no-pager >&2
exit 1
