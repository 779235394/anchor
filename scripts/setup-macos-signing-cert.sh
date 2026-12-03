#!/usr/bin/env bash
set -euo pipefail

# Generate a long-lived (20-year) self-signed macOS Code Signing certificate (.p12)
# strictly OUTSIDE the Git repository (default: ~/.anchor-signing/) so Anchor releases
# embed a stable Designated Requirement (`identifier "com.anchor.workbench" and
# certificate leaf = H"<SHA1>"`) and preserve macOS TCC permissions across all updates.
#
# Usage:
#   bash scripts/setup-macos-signing-cert.sh               # generate locally only
#   bash scripts/setup-macos-signing-cert.sh --upload-gh   # generate (or reuse) & set GitHub Secrets via gh CLI
#   bash scripts/setup-macos-signing-cert.sh --out-dir /custom/dir

OUT_DIR="${HOME}/.anchor-signing"
CERT_CN="Anchor Release Signing"
DAYS=7300
UPLOAD_GH=0
FORCE=0

while [ $# -gt 0 ]; do
  case "$1" in
    --out-dir)
      OUT_DIR="$2"
      shift 2
      ;;
    --cn)
      CERT_CN="$2"
      shift 2
      ;;
    --days)
      DAYS="$2"
      shift 2
      ;;
    --upload-gh)
      UPLOAD_GH=1
      shift
      ;;
    --force)
      FORCE=1
      shift
      ;;
    -h|--help)
      sed -n '3,14p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

# Safety guardrail: refuse to write private key materials inside a Git repository (check BEFORE mkdir!)
CHECK_DIR="$OUT_DIR"
while [ ! -d "$CHECK_DIR" ]; do
  PARENT_DIR="$(dirname "$CHECK_DIR")"
  [ "$PARENT_DIR" = "$CHECK_DIR" ] && break
  CHECK_DIR="$PARENT_DIR"
done
if git -C "$CHECK_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "ERROR: Refusing to store signing certificate inside a Git repository: $OUT_DIR" >&2
  echo "Please use an external directory such as ~/.anchor-signing" >&2
  exit 1
fi
mkdir -p "$OUT_DIR"
ABS_OUT_DIR="$(cd "$OUT_DIR" && pwd)"
chmod 700 "$ABS_OUT_DIR"

KEY_PATH="$ABS_OUT_DIR/anchor-macos-signing.key"
CRT_PATH="$ABS_OUT_DIR/anchor-macos-signing.crt"
P12_PATH="$ABS_OUT_DIR/anchor-macos-signing.p12"
PASS_PATH="$ABS_OUT_DIR/anchor-macos-signing.pass"
B64_PATH="$ABS_OUT_DIR/anchor-macos-signing.p12.base64"
INFO_PATH="$ABS_OUT_DIR/certificate-info.txt"

if [ -f "$P12_PATH" ] && [ "$FORCE" -ne 1 ]; then
  echo "Existing certificate found at: $P12_PATH"
  echo "Reusing existing identity to avoid breaking macOS TCC continuity (pass --force only if you truly intend to rotate)."
else
  PASS="$(openssl rand -hex 24)"
  umask 077

  openssl req -x509 -newkey rsa:2048 -days "$DAYS" -nodes \
    -keyout "$KEY_PATH" \
    -out "$CRT_PATH" \
    -subj "/CN=${CERT_CN}" \
    -addext "basicConstraints=critical,CA:FALSE" \
    -addext "keyUsage=critical,digitalSignature" \
    -addext "extendedKeyUsage=codeSigning" 2>/dev/null

  # Export .p12 with legacy cipher when OpenSSL 3+ supports -legacy (for maximum macOS security compatibility)
  if openssl pkcs12 -export -legacy \
    -in "$CRT_PATH" -inkey "$KEY_PATH" \
    -out "$P12_PATH" -passout "pass:${PASS}" 2>/dev/null; then
    :
  else
    openssl pkcs12 -export \
      -in "$CRT_PATH" -inkey "$KEY_PATH" \
      -out "$P12_PATH" -passout "pass:${PASS}"
  fi

  printf '%s' "$PASS" > "$PASS_PATH"
  base64 -i "$P12_PATH" | tr -d '\r\n' > "$B64_PATH"
  chmod 600 "$KEY_PATH" "$CRT_PATH" "$P12_PATH" "$PASS_PATH" "$B64_PATH"
fi

CERT_SHA1="$(openssl x509 -in "$CRT_PATH" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g')"
CERT_DATES="$(openssl x509 -in "$CRT_PATH" -noout -dates)"

cat > "$INFO_PATH" <<EOF
Common Name: ${CERT_CN}
SHA-1 Identity: ${CERT_SHA1}
${CERT_DATES}
P12 File: ${P12_PATH}
Password File: ${PASS_PATH}
Base64 File: ${B64_PATH}
EOF
chmod 600 "$INFO_PATH"

echo "=== macOS Self-Signed Code Signing Certificate Ready ==="
echo "  Directory:      $ABS_OUT_DIR"
echo "  Common Name:    $CERT_CN"
echo "  SHA-1 Identity: $CERT_SHA1"
echo "  Validity:       $(printf '%s' "$CERT_DATES" | tr '\n' ' ')"
echo ""
echo "IMPORTANT: Back up '$ABS_OUT_DIR' safely (e.g. password manager / encrypted backup)."
echo "           Keeping this exact .p12 unchanged guarantees macOS TCC permissions survive all future updates."

if [ "$UPLOAD_GH" -eq 1 ]; then
  if ! command -v gh >/dev/null 2>&1; then
    echo "ERROR: 'gh' CLI not found; install GitHub CLI or set Secrets manually." >&2
    exit 1
  fi
  echo ""
  echo "Uploading GitHub Actions Secrets via gh CLI..."
  gh secret set APPLE_CERTIFICATE < "$B64_PATH"
  gh secret set APPLE_CERTIFICATE_PASSWORD < "$PASS_PATH"
  printf '%s' "$CERT_SHA1" | gh secret set APPLE_SIGNING_IDENTITY
  echo "Uploaded secrets: APPLE_CERTIFICATE, APPLE_CERTIFICATE_PASSWORD, APPLE_SIGNING_IDENTITY"
else
  echo ""
  echo "Next step: upload the 3 secrets to GitHub Actions (either rerun with --upload-gh, or run):"
  echo "  gh secret set APPLE_CERTIFICATE < \"$B64_PATH\""
  echo "  gh secret set APPLE_CERTIFICATE_PASSWORD < \"$PASS_PATH\""
  echo "  printf '%s' \"$CERT_SHA1\" | gh secret set APPLE_SIGNING_IDENTITY"
fi
