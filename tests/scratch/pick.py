# pick.py <suite> <folder>: links every film and song of FFmpeg's suite into one folder, without still pictures and raw samples
import json, os, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
suite, folder = sys.argv[1:3]
os.makedirs(folder, exist_ok=True)
skip = ('h264-conformance/', 'hevc-conformance/', 'vvc-conformance/', 'exr/', 'dds/', 'png/', 'jpeg2000/', 'gif/', 'bmp/', 'tiff/', 'webp/', 'sub/', 'filter-reference/')
def ask(path):
    if path.startswith(skip) or os.path.getsize(os.path.join(suite, path)) > 30e6: return None
    run = subprocess.run(['ffprobe', '-v', 'quiet', '-show_streams', '-show_format', '-of', 'json', os.path.join(suite, path)], capture_output=True, stdin=subprocess.DEVNULL)
    try: info = json.loads(run.stdout or b'{}')
    except ValueError: return None
    form = info.get('format', {}).get('format_name', '')
    if not form or form.endswith('_pipe') or form in ('image2', 'tty', 'ansi', 'webp', 'gif', 'apng', 'ico', 'srt', 'ass', 'webvtt', 'concat', 'ffmetadata', 'data', 'rawvideo'): return None
    return path if any(s.get('codec_type') in ('video', 'audio') for s in info.get('streams', [])) else None
paths = [os.path.relpath(os.path.join(root, name), suite) for root, _, names in os.walk(suite) for name in names]
with ThreadPoolExecutor(4) as pool: kept = [one for one in pool.map(ask, sorted(paths)) if one]
for path in kept: os.link(os.path.join(suite, path), os.path.join(folder, path.replace('/', '_').replace(' ', '_')))
print(len(kept), 'of', len(paths), 'files')
