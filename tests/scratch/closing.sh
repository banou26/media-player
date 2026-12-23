#!/bin/bash
# closing.sh <port>: serves the site as it is here and closes the player in it, in Firefox and in Chromium
cd "$(dirname "$0")/../.." || exit 1
port=${1:-4579}
set -m
node tests/scratch/serve.mjs build "$port" > "/tmp/closing-server-$port.log" 2>&1 &
server=$!
trap 'kill -- -$server 2>/dev/null' EXIT
end=$((SECONDS + 60))
until curl -sf "http://127.0.0.1:$port/" > /dev/null || [ $SECONDS -ge $end ]; do sleep 1; done
for engine in ${ENGINES:-firefox chromium}; do
  echo "=== $engine"
  ENGINE=$engine node tests/scratch/closing.mjs "http://127.0.0.1:$port/"
done
