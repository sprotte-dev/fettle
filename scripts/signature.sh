# Shared by create-certificate.sh and install-app.sh.

# The name of the certificate in the Keychain.
certificate="Fettle Code Signing"

# Whether the Keychain has the certificate with its private key.
has_certificate() {
  security find-identity -p codesigning | grep -F "\"$certificate\"" >/dev/null
}

# Signs a program or app, and keeps what the build has decided about it.
sign() {
  codesign --force --sign "$certificate" --identifier "$1" \
    --preserve-metadata=entitlements,flags "$2" &&
    codesign --verify --strict "$2"
}

# macOS names a program without a certificate from Apple by this hash. Every build has another one.
partition_of() {
  local hash
  hash=$(codesign --display --verbose=3 "$1" 2>&1 | sed -n 's/^CDHash=//p')
  [[ -n $hash ]] && echo "cdhash:$hash"
}
