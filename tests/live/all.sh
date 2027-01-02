#!/bin/bash
# all.sh <chromium|webkit|firefox>: looks at a deployed site in one browser, ADDRESS says which. Ends with 1 when something is not as it should be.
engine=$1 red=0
command -v timeout > /dev/null || timeout() { shift; "$@"; }
cd "$(dirname "$0")/../.." && mkdir -p .vitest-attachments/shots || exit 1
look() {
  local name=$1 want=$2 out code
  shift 2
  out=$(timeout 420 node "tests/live/$name.mjs" "$@" 2>&1)
  code=$?
  echo "::group::$name"; echo "$out" | cut -c1-600; echo "::endgroup::"
  if [ "$code" != 0 ]; then
    echo "RED  $name: exit $code"
    red=1
  elif ! grep -qE "$want" <<< "$out"; then
    echo "RED  $name: missing '$want'"
    red=1
  else
    echo "ok   $name"
  fi
}
look check '^problems +\[\]$' "$engine"
look storage 'reloaded .*Weekend' "$engine"
look queue 'page errors \[\]' "$engine"
look preview 'page errors \[\]' "$engine"
if [ "$engine" = chromium ]; then
  look link '^page errors \[\]'
  look still ' 0 stood still' 20
fi
if [ "$engine" != firefox ]; then look after '^streams played 6$' "$engine"; fi
exit "$red"
