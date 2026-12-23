#!/bin/bash
# monkey.sh <seconds> <first seed> [port]: walks through the built site in build/, or with DEV=1 through the one of the dev server
cd "$(dirname "$0")/../.." || exit 1
port=${3:-4577}
# a film with a damaged spot, one with a hole, one whose rest is damaged, one of our own decoder's with both, and one that is cut off
make() { ffmpeg -hide_banner -loglevel error -y "$@"; }
source=(-f lavfi -i "testsrc2=size=640x360:rate=24:duration=60" -f lavfi -i "sine=frequency=440:sample_rate=48000:duration=60" -g 48 -pix_fmt yuv420p -c:a aac)
whole=$(mktemp -d)
make "${source[@]}" -c:v libx264 -preset ultrafast -crf 30 -movflags +faststart "$whole/film.mp4"
make -i "$whole/film.mp4" -c copy -bsf:v "noise=amount='20*between(pts*tb,10,13)'" public/damaged-spot.mkv
make -i "$whole/film.mp4" -c copy -bsf:v "noise=drop='between(pts*tb,10,13)'" public/damaged-hole.mkv
make -i "$whole/film.mp4" -c copy -bsf:v "noise=amount='20*gt(pts*tb,20)'" public/damaged-rest.mkv
make "${source[@]}" -c:v mpeg4 -b:v 800k -bsf:v "noise=amount='between(pts*tb,10,13)+gt(pts*tb,40)'" public/damaged-own.mkv
head -c $(($(wc -c < "$whole/film.mp4") * 6 / 10)) "$whole/film.mp4" > public/cut-off.mp4
rm -r "$whole"
set -m
if [ "$DEV" = 1 ]; then npx vp dev --host 127.0.0.1 --port "$port" --strictPort > "/tmp/monkey-server-$port.log" 2>&1 &
else node tests/scratch/serve.mjs build "$port" > "/tmp/monkey-server-$port.log" 2>&1 &
fi
server=$!
trap 'kill -- -$server 2>/dev/null' EXIT
end=$((SECONDS + 60))
until curl -sf "http://127.0.0.1:$port/" > /dev/null || [ $SECONDS -ge $end ]; do sleep 1; done
node tests/scratch/monkey.mjs "http://127.0.0.1:$port/" "$1" "$2"
