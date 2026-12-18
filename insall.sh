#!/bin/bash

set -exuo pipefail

nodejs_version="26.15.1"

# https://nodejs.org/dist/v${nodejs_version}/SHASUMS256.txt
nodejs_checksum="1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd"

nodejs_url="https://nodejs.org/dist/v${nodejs_version}/node-v${nodejs_version}-linux-x64.tar.gz"

curl -Ls "${nodejs_url}" -o "node-v${nodejs_version}-linux-x64.tar.gz"

# checksum
sha256sum -c <<<"${nodejs_checksum} node-v${nodejs_version}-linux-x64.tar.gz" | grep OK

# install
# SUDO_PASSWORD が設定されていれば非対話（sudo -S）、なければ対話 sudo。
if [ -n "${SUDO_PASSWORD:-}" ]; then
  printf '%s\n' "$SUDO_PASSWORD" | sudo -S tar -C /usr/local --strip-components 1 -xzf "node-v${nodejs_version}-linux-x64.tar.gz"
else
  sudo tar -C /usr/local --strip-components 1 -xzf "node-v${nodejs_version}-linux-x64.tar.gz"
fi
