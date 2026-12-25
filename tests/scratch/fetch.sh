#!/bin/bash
# fetch.sh <list> <part> <parts> <folder>: takes one part of the films from FFmpeg's sample server, into one folder with plain names
set -e
awk -v part=$2 -v parts=$3 'NR % parts == part' "$1" > part.txt
mkdir -p raw "$4"
rsync -LW --timeout=120 --files-from=part.txt rsync://samples.ffmpeg.org/samples/ raw || true
python3 - part.txt raw "$4" <<'PY'
import os, re, sys
listed, raw, out = sys.argv[1:]
kept = 0
for line in open(listed):
    path = line.rstrip('\n')
    if not os.path.exists(os.path.join(raw, path)): continue
    os.rename(os.path.join(raw, path), os.path.join(out, re.sub(r'[^A-Za-z0-9._+-]+', '_', path.replace('/', '__'))))
    kept += 1
print(kept, 'films')
PY
du -sh "$4"
