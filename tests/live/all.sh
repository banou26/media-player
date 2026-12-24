#!/bin/bash
# all.sh <chromium|webkit|firefox>: looks at a deployed site in one browser, ADDRESS says which. Ends with 1 when something is not as it should be.
engine=$1 red=0
command -v timeout > /dev/null || timeout() { shift; "$@"; }
cd "$(dirname "$0")/../.." && mkdir -p .vitest-attachments/shots
look() {
  local name=$1 want=$2 out
  shift 2
  out=$(timeout 420 node "tests/live/$name.mjs" "$@" 2>&1)
  echo "::group::$name"; echo "$out" | cut -c1-600; echo "::endgroup::"
  if grep -qE "$want" <<< "$out"; then echo "ok   $name"; else echo "RED  $name: no '$want'"; red=1; fi
}
look check '^problems +\[\]$' $engine
look storage 'reloaded .*Weekend' $engine
look queue 'page errors \[\]' $engine
look preview 'page errors \[\]' $engine
if [ $engine = chromium ]; then
  look link '^page errors \[\]'
  look still ' 0 stood still' 20
fi
if [ $engine != firefox ]; then
  out=$(STREAM=https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8 timeout 420 node tests/live/after.mjs $engine 2>&1)
  echo "::group::after"; echo "$out" | cut -c1-400; echo "::endgroup::"
  n=$(grep -c '"media":\[\[false' <<< "$out")
  if [ "$n" = 6 ]; then echo "ok   after"; else echo "RED  after: $n of 6"; red=1; fi
fi
exit $red
