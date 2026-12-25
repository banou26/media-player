#!/bin/bash
# with-server.sh <folder> <port> <command...>: serves the folder as Cloudflare does while the command runs
cd "$(dirname "$0")/../.." || exit 1
folder=$1 port=$2
shift 2
set -m
node tests/scratch/serve.mjs "$folder" "$port" > "/tmp/serve-$port.log" 2>&1 &
server=$!
trap 'kill -- -$server 2>/dev/null' EXIT
end=$((SECONDS + 60))
until curl -sf "http://127.0.0.1:$port/" > /dev/null || [ $SECONDS -ge $end ]; do sleep 0.5; done
"$@"
