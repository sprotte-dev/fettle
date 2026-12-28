#!/bin/bash
# Creates a certificate that signs Fettle on this Mac, so that macOS recognizes the app after an
# update. Run it once and by yourself: it adds the certificate to your Keychain, and macOS asks for
# your password. `install-app.sh` uses it from then on.
set -euo pipefail
cd "$(dirname "$0")"
source signature.sh

folder=$(mktemp -d)
# The private key must only stay in the Keychain.
trap 'rm -rf "$folder"' EXIT
keychain=$(security default-keychain -d user | sed 's/^[[:space:]]*"\(.*\)"$/\1/')

create() {
  cat >"$folder/certificate.conf" <<CONF
[req]
prompt = no
distinguished_name = name
x509_extensions = usage
[name]
commonName = $certificate
[usage]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
CONF

  # The version that belongs to macOS, because the Keychain cannot read the files of newer ones.
  openssl=${OPENSSL:-/usr/bin/openssl}
  "$openssl" req -x509 -newkey rsa:2048 -sha256 -nodes -days 3650 -config "$folder/certificate.conf" \
    -keyout "$folder/key.pem" -out "$folder/certificate.pem"
  password=$("$openssl" rand -hex 16)
  export password
  "$openssl" pkcs12 -export -name "$certificate" -passout env:password \
    -inkey "$folder/key.pem" -in "$folder/certificate.pem" -out "$folder/certificate.p12"
  security import "$folder/certificate.p12" -k "$keychain" -P "$password" -T /usr/bin/codesign
}

# A run that was cancelled halfway can have left one that macOS does not trust yet.
if has_certificate; then
  echo "\"$certificate\" is in the Keychain already."
  security find-certificate -c "$certificate" -p "$keychain" >"$folder/certificate.pem"
else
  create
fi

# Signing something small shows whether macOS accepts the certificate. If it does not, this user
# has to trust it, for signed programs only.
cp /usr/bin/true "$folder/test"
if ! sign dev.sprotte.fettle.test "$folder/test" 2>/dev/null; then
  security add-trusted-cert -r trustRoot -p codeSign -k "$keychain" "$folder/certificate.pem"
  sign dev.sprotte.fettle.test "$folder/test"
fi

echo "macOS accepts \"$certificate\"."
echo "Now quit Fettle and run: bun run install-app"
