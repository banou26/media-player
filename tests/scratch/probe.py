# probe.py <folder> <out.json>: what FFmpeg says of every file, and how much of it it decodes
import json, os, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
folder, out = sys.argv[1:3]
def probe(name):
    path = os.path.join(folder, name)
    try:
        info = json.loads(subprocess.run(['ffprobe', '-v', 'quiet', '-show_streams', '-show_format', '-of', 'json', path], capture_output=True, stdin=subprocess.DEVNULL, timeout=60).stdout or b'{}')
        streams = [{**{k: s.get(k) for k in ('codec_type', 'codec_name', 'codec_tag_string', 'pix_fmt', 'width', 'height', 'duration', 'sample_aspect_ratio', 'channels', 'sample_rate')}, 'cover': s.get('disposition', {}).get('attached_pic')} for s in info.get('streams', [])]
        counts = {}
        for kind, long in (('v', 'video'), ('a', 'audio')):
            if any(s['codec_type'] == long for s in streams):
                run = subprocess.run(['ffmpeg', '-v', 'quiet', '-i', path, '-map', f'0:{kind}:0', '-t', '20', '-f', 'framecrc', '-'], capture_output=True, stdin=subprocess.DEVNULL, timeout=120)
                counts[kind] = sum(1 for line in run.stdout.splitlines() if not line.startswith(b'#'))
        return name, {'format': info.get('format', {}).get('format_name'), 'duration': info.get('format', {}).get('duration'), 'streams': streams, 'decoded': counts}
    except Exception as error: return name, {'failed': str(error)[:200]}
with ThreadPoolExecutor(4) as pool: known = dict(pool.map(probe, sorted(os.listdir(folder))))
json.dump(known, open(out, 'w'))
print(len(known), 'files')
