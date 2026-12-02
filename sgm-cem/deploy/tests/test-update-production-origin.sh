#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
UPDATE_SCRIPT="$SCRIPT_DIR/../update-production.sh"

assert_valid() {
  local origin=$1 output
  if ! output=$(env SGM_PUBLIC_ORIGIN="$origin" bash "$UPDATE_SCRIPT" --verifier-origine 2>&1); then
    printf 'FAIL origine attendue valide: %s\n%s\n' "$origin" "$output" >&2
    return 1
  fi
  [[ $output == *"Origine autorisée : $origin"* ]] || {
    printf 'FAIL résultat inattendu pour: %s\n%s\n' "$origin" "$output" >&2
    return 1
  }
  printf 'PASS origine valide: %s\n' "$origin"
}

assert_invalid() {
  local origin=$1 output
  if output=$(env SGM_PUBLIC_ORIGIN="$origin" bash "$UPDATE_SCRIPT" --verifier-origine 2>&1); then
    printf 'FAIL origine rejetée attendue: %s\n%s\n' "$origin" "$output" >&2
    return 1
  fi
  [[ $output == *"SGM_PUBLIC_ORIGIN doit être"* ]] || {
    printf 'FAIL erreur inattendue pour: %s\n%s\n' "$origin" "$output" >&2
    return 1
  }
  printf 'PASS origine refusée: %s\n' "$origin"
}

for origin in \
  'https://sgm-cem.16-170-15-97.sslip.io' \
  'https://sgm-cem-16-170-15-97.sslip.io' \
  'https://sgm-cem.0-255-0-255.sslip.io' \
  'https://sgm-cem-0-255-0-255.sslip.io' \
  'https://sgm-cem.16-170-15-97.sslip.io:443' \
  'https://sgm-cem.16-16-63-155.sslip.io' \
  'https://16.16.63.155'; do
  assert_valid "$origin"
done

for origin in \
  'https://sgm-cem.256-170-15-97.sslip.io' \
  'https://sgm-cem-999-170-15-97.sslip.io' \
  'https://sgm-cem.01-170-15-97.sslip.io' \
  'https://other.16-170-15-97.sslip.io' \
  'https://sgm-cem.16-170-15-97.sslip.io.evil.test' \
  'http://sgm-cem.16-170-15-97.sslip.io' \
  'https://sgm-cem.16-170-15-97.sslip.io:0' \
  'https://sgm-cem.16-170-15-97.sslip.io:444' \
  'https://sgm-cem.16-170-15-97.sslip.io/dashboard' \
  'https://sgm-cem.16-170-15-97.sslip.io?next=https://evil.test' \
  'https://sgm-cem.16-170-15-97.sslip.io#section' \
  'https://user@sgm-cem.16-170-15-97.sslip.io'; do
  assert_invalid "$origin"
done

printf 'Toutes les validations d’origine sont réussies.\n'
