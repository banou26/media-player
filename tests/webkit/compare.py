"""compare.py <known.txt> <vitest's JSON report>...: the tests that fail and are not known to, and the known ones that pass."""
import json
import sys

known = {}
reason = ''
for line in open(sys.argv[1]):
    line = line.rstrip()
    if line.startswith('#'):
        reason = line.lstrip('# ')
    elif line:
        known[line] = reason

seen = {}
broken = []
for path in sys.argv[2:]:
    text = open(path).read()
    if not text:
        broken.append(f'(the run of {path}.log broke off)')
        continue
    for file in json.loads(text)['testResults']:
        name = file['name'].split('/tests/')[-1]
        if file['status'] == 'failed' and not file['assertionResults']:
            broken.append(name)
        for test in file['assertionResults']:
            seen[f"{name} > {test['fullName']}"] = test

failed = {name for name, test in seen.items() if test['status'] == 'failed'}
new = sorted(failed - known.keys())
better = sorted(name for name in known if name in seen and seen[name]['status'] == 'passed')
print(f"{len(seen)} tests, {len(failed)} fail, {len(failed) - len(new)} of them are known")
for name in broken:
    print('NOT RUN', name)
for name in new:
    print('NEW    ', name, '|', (seen[name]['failureMessages'] or ['?'])[0].split('\n')[0][:160])
for name in better:
    print('PASSES ', name, '| known for:', known[name])
sys.exit(bool(new or broken))
