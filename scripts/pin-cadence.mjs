import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Pin the client and worker from the same preview until the next registry release.
const root = resolve(import.meta.dirname, '..')
const web = resolve(process.argv[2] ?? '../cadence/web')
const run = (cwd, ...args) => execFileSync('npm', args, { cwd, stdio: 'inherit' })
const manifest = dir => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
const previous = manifest(root).devDependencies['@banou/cadence']
const pkg = manifest(join(web, 'library'))
if (!pkg.private || pkg.name !== '@banou/cadence') throw new Error('Expected a private Cadence library build.')
const stage = mkdtempSync(join(tmpdir(), 'cadence-client-'))
try {
  run(web, 'run', 'build:lib')
  for (const file of ['dist', 'README.md']) cpSync(join(web, 'library', file), join(stage, file), { recursive: true })
  const hash = createHash('sha256')
  for (const name of readdirSync(join(stage, 'dist')).sort()) hash.update(readFileSync(join(stage, 'dist', name)))
  pkg.version += '.dev.' + hash.digest('hex').slice(0, 12)
  writeFileSync(join(stage, 'package.json'), JSON.stringify(pkg, null, 2) + '\n')
  const archive = 'vendor/banou-cadence-' + pkg.version + '.tgz'
  run(stage, 'pack', '--ignore-scripts', '--pack-destination', join(root, 'vendor'))
  run(root, 'install', '--save-dev', '--ignore-scripts', '--no-audit', '--no-fund', './' + archive)
  if (/^file:vendor\/banou-cadence-[\w.-]+\.tgz$/.test(previous) && previous !== 'file:' + archive) {
    rmSync(join(root, previous.slice(5)), { force: true })
  }
} finally {
  rmSync(stage, { recursive: true, force: true })
}
