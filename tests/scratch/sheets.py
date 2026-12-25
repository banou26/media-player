# sheets.py <folder of films> <out folder of sweep.mjs>: what the app showed beside FFmpeg's picture of the same time, 30 films to a sheet
import json, os, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
films, out = sys.argv[1:3]
os.makedirs(out + '/pairs', exist_ok=True)
rows = [json.loads(line) for line in open(out + '/sweep.jsonl')]
def pair(row):
    name, shot = row['name'], f"{out}/shots/{row['name']}.jpg"
    if row.get('kind') != 'plays' or not os.path.exists(shot): return None
    target = f'{out}/pairs/{name}.jpg'
    text = name[-52:].replace(':', '-').replace("'", '').replace('%', '')
    small = 'scale=w=min(320\\,iw*sar*180/ih):h=-2,scale=320:180:force_original_aspect_ratio=decrease,setsar=1,pad=320:180:(ow-iw)/2:(oh-ih)/2'
    label = f"drawtext=text='{text}':fontsize=13:fontcolor=yellow:box=1:boxcolor=black:x=2:y=2"
    subprocess.run(['ffmpeg', '-v', 'quiet', '-y', '-i', shot, '-ss', str(max(0, (row.get('shot') or 0) - 0.01)), '-i', os.path.join(films, name), '-filter_complex',
        f'[0:v:0]scale=320:180:force_original_aspect_ratio=decrease,setsar=1,pad=320:180:(ow-iw)/2:(oh-ih)/2,{label}[a];[1:v:0]scale=iw*sar:ih,scale=320:180:force_original_aspect_ratio=decrease,setsar=1,pad=320:180:(ow-iw)/2:(oh-ih)/2,format=yuvj420p[b];[a][b]hstack[v]',
        '-map', '[v]', '-frames:v', '1', target], stdin=subprocess.DEVNULL, timeout=60)
    return target if os.path.exists(target) else None
with ThreadPoolExecutor(4) as pool: pairs = [one for one in pool.map(pair, rows) if one]
for i in range(0, len(pairs), 30):
    listing = f'{out}/list.txt'
    open(listing, 'w').writelines(f"file '{os.path.abspath(one)}'\nduration 1\n" for one in pairs[i:i + 30])
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listing, '-vf', 'fps=1,tile=3x10', '-frames:v', '1', '-q:v', '4', f'{out}/sheet-{i // 30:02}.jpg'], stdin=subprocess.DEVNULL)
print(len(pairs), 'pairs')
