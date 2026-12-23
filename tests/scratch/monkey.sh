#!/bin/bash
# monkey.sh <seconds> <first seed> [port]: serves the site as it is here and walks through it
cd "$(dirname "$0")/../.." || exit 1
port=${3:-4577}
npx vp dev --host 127.0.0.1 --port "$port" --strictPort > "/tmp/monkey-server-$port.log" 2>&1 &
server=$!
trap 'kill $server 2>/dev/null' EXIT
end=$((SECONDS + 60))
until curl -sf "http://127.0.0.1:$port/" > /dev/null || [ $SECONDS -ge $end ]; do sleep 1; done
node tests/scratch/monkey.mjs "http://127.0.0.1:$port/" "$1" "$2"
