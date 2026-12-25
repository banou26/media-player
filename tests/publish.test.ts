/// <reference types="node" />
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

const ROOT = join(import.meta.dirname, '..')
const workflow = (name: string) => readFileSync(join(ROOT, '.github/workflows', name), 'utf8')

// without its comments, since the workflow names in prose the very things asserted absent here
const steps = workflow('publish-lib.yml').split('\n').filter((line) => !line.trim().startsWith('#')).join('\n')

const block = (name: string) => {
  const at = steps.indexOf(`- name: ${name}`)
  expect(at, `no step named ${name}`).toBeGreaterThan(-1)
  const next = steps.indexOf('- name: ', at + 1)
  return steps.slice(at, next === -1 ? undefined : next)
}

/** A step's `run: |` block under `bash -e`, which is how Actions runs a `run:`, with `stubs` as commands ahead of PATH. */
const runStep = (name: string, stubs: Record<string, string>, env: Record<string, string>) => {
  const lines = block(name).split('\n')
  const at = lines.findIndex((line) => line.trim() === 'run: |')
  expect(at, `the ${name} step has no \`run: |\` block to execute`).toBeGreaterThan(-1)
  const rest = lines.slice(at + 1)
  const end = rest.findIndex((line) => line.trim() && line.search(/\S/) <= lines[at]!.search(/\S/))
  const body = rest.slice(0, end === -1 ? undefined : end)
  const indent = body.find((line) => line.trim())!.search(/\S/)
  // Actions substitutes `${{ github.x }}` before the shell starts, with the value it also exports as GITHUB_X
  const script = body.map((line) => line.slice(indent)).join('\n')
    .replace(/\$\{\{\s*github\.(\w+)\s*\}\}/g, (_, key: string) => env[`GITHUB_${key.toUpperCase()}`] ?? '')
  const dir = mkdtempSync(join(tmpdir(), 'media-player-publish-'))
  try {
    mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true })
    writeFileSync(join(dir, 'step.sh'), script)
    for (const [command, script] of Object.entries(stubs)) writeFileSync(join(dir, command), script, { mode: 0o755 })
    const run = spawnSync('bash', ['-e', join(dir, 'step.sh')], {
      cwd: dir,
      timeout: 5000,
      encoding: 'utf8',
      env: { PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, ...env },
    })
    return { status: run.status, log: run.stdout, stderr: run.stderr }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * On workflow_run, GITHUB_SHA is main's tip when Publish starts, and npm's provenance records GITHUB_SHA as the source
 * commit. Publish has to build that same commit, and only once Test has passed on it.
 */
describe('a release waits on Test', () => {
  const triggers = steps.slice(steps.indexOf('\non:'), steps.indexOf('\nconcurrency:'))
  const job = steps.slice(steps.indexOf('\n  publish:'), steps.indexOf('runs-on:'))

  it('starts when Test completes on main, and never on the push beside it', () => {
    const test = /^name:\s*(.+)$/m.exec(workflow('test.yml'))?.[1]?.trim()
    expect(test, 'workflow_run matches the `name:` of test.yml, and a rename there stops every release').toBe('Test')
    expect(triggers).toMatch(/workflow_run:\s+workflows: \[Test\]\s+types: \[completed\]\s+branches: \[main\]/)
    expect(triggers, 'a push trigger starts the release before Test has answered').not.toMatch(/^\s+push:/m)
  })

  it('runs each test on one of the machines of Test', () => {
    const jobs = workflow('test.yml')
    const config = readFileSync(join(ROOT, 'vite.config.ts'), 'utf8')
    const runs = [...jobs.matchAll(/vp test run((?: --project \w+)+)(?: --shard (\d+)\/(\d+))?$/gm)]
    // Safari's engine is on a Mac only
    const projects = [...config.matchAll(/name: '(\w+)'/g)].map(([, name]) => name!).filter((name) => name !== 'webkit')
    expect(projects).toContain('unit')
    for (const project of projects) {
      const parts = runs.filter(([, named]) => named!.includes(' ' + project)).map(([, , part = '1', of = '1']) => `${part}/${of}`)
      const count = Math.max(parts.length, 1)
      expect(parts.toSorted(), project).toEqual(Array.from({ length: count }, (_, index) => `${index + 1}/${count}`))
    }
    const apart = /const cardTests = \[([^\]]+)\]/.exec(config)![1]!.match(/tests\/[^']+/g)!
    expect(apart.filter((file) => !jobs.includes(file))).toEqual([])
  })

  it('releases only a green Test run of a push, on the commit main is at', () => {
    const condition = job.slice(job.indexOf('if:')).replace(/\s+/g, ' ').trim()
    expect(condition, 'all three at once: a fork pull request from a branch named main also matches `branches`, and provenance names github.sha').toBe(
      "if: >- github.event_name == 'workflow_dispatch' || ( github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push' && github.event.workflow_run.head_sha == github.sha )",
    )
    expect(steps, 'checking out anything but github.sha builds a commit provenance does not name').not.toMatch(/^\s+ref:/m)
  })

  describe('a dispatch', () => {
    const STEP = 'Require a green test run for this commit'
    const SHA = 'cc889046b5d8c2b6f0b1d4bd1b6f7a2f0d1c9e3a'
    const gate = (answer: string, code = 0) => runStep(
      STEP,
      { gh: `#!/bin/sh\necho "$*" >&2\nprintf '%s' "$GH_ANSWER"\nexit ${code}\n` },
      { GITHUB_REPOSITORY: 'banou26/media-player', GITHUB_SHA: SHA, GH_ANSWER: answer },
    )

    it('runs the gate unless forced, and asks only for green push runs of test.yml on this commit', () => {
      expect(block(STEP)).toContain("if: github.event_name == 'workflow_dispatch' && inputs.force != true")
      expect(gate('1').stderr).toContain(`repos/banou26/media-player/actions/workflows/test.yml/runs?head_sha=${SHA}&event=push&status=success`)
      expect(steps, 'reading the runs of Test needs the actions scope').toMatch(/actions:\s*read/)
    })

    it('goes on when Test passed on the commit', () => {
      expect(gate('1')).toMatchObject({ status: 0 })
      expect(gate('3')).toMatchObject({ status: 0 })
    })

    it.each([
      ['no green Test run', '0', 0],
      ['an empty answer', '', 0],
      ['an answer that is not a count', 'null', 0],
      ['the API refusing', '', 1],
    ])('stops on %s', (_, answer, code) => {
      expect(gate(answer, code).status).not.toBe(0)
    })
  })
})

// setup-node 6 and later turn npm's cache on by themselves when package.json carries a devEngines npm block, which
// Vite+ has written into it before; a publish restores nothing another job wrote (HOR-1416)
describe('the publish job', () => {
  it('builds before signing and publishes the verified contents without rerunning prepack', () => {
    const phases = [
      'Build the library and FKN app', 'Sign the FKN release', 'Check the signed npm archive',
      'Publish', 'Tag the release', 'Verify the signed files served to FKN',
    ]
    const indexes = phases.map(phase => steps.indexOf('- name: ' + phase + '\n'))
    expect(indexes.every(index => index >= 0)).toBe(true)
    expect(indexes).toEqual(indexes.toSorted((a, b) => a - b))
    expect(block('Sign the FKN release')).toContain('fkn-sign release . --npm --list .fkn/keys.json')
    expect(block('Check the signed npm archive')).toContain('node scripts/check-package.mjs --signed')
    expect(block('Publish')).toMatch(/npm publish .*--ignore-scripts/)
    expect(block('Verify the signed files served to FKN')).toContain('fkn-sign verify "npm:@banou/media-player@$VERSION"')
    expect(workflow('test.yml')).toContain('npm run check:package')
  })

  it('restores no cache, even when setup-node would turn one on by itself', () => {
    const setup = steps.split(/\n\s*- /).find((step) => step.includes('actions/setup-node@')) ?? ''
    expect(setup, 'the publish job has a setup-node step').toMatch(/node-version: \d+/)
    expect(setup).toMatch(/^\s*package-manager-cache: false$/m)
    expect(setup).not.toMatch(/^\s*cache:/m)
  })
})

describe('checking the published FKN package', () => {
  const name = 'Verify the signed files served to FKN'
  const verify = (mode: 'late' | 'invalid' | 'missing') => runStep(name, {
    seq: '#!/bin/sh\necho 1 2 3 4\n',
    sleep: '#!/bin/sh\nexit 0\n',
    curl: `#!/bin/sh
      echo "registry $*" >&2
      if [ "$MODE" = missing ] || [ ! -f available ]; then touch available; exit 22; fi
    `,
    'node_modules/.bin/fkn-sign': `#!/bin/sh
      echo "cdn $*" >&2
      if [ "$MODE" = invalid ]; then exit 1; fi
      if [ ! -f served ]; then touch served; exit 2; fi
    `,
  }, { MODE: mode, VERSION: '0.10.80' })

  it('waits for the npm tarball before asking the CDN and retries a missing file', () => {
    const run = verify('late')
    expect(run.status).toBe(0)
    expect(run.stderr).toContain('https://registry.npmjs.org/@banou/media-player/-/media-player-0.10.80.tgz')
    expect(run.stderr).toContain('cdn verify npm:@banou/media-player@0.10.80 --list .fkn/keys.json')
    expect(run.stderr.match(/^(registry|cdn)/gm)).toEqual(['registry', 'registry', 'cdn', 'registry', 'cdn'])
  })

  it('fails immediately on an invalid signature', () => {
    const run = verify('invalid')
    expect(run.status).toBe(1)
    expect(run.stderr.match(/^cdn/gm)).toHaveLength(1)
  })

  it('fails after the last attempt if the upload never appears', () => {
    const run = verify('missing')
    expect(run.status).toBe(1)
    expect(run.stderr.match(/^registry/gm)).toHaveLength(4)
    expect(run.stderr).not.toContain('cdn')
  })

  it('allows verification on a rerun without building, publishing or tagging twice', () => {
    expect(block('Install')).toContain('id: install')
    expect(block('Install')).toContain("if: steps.decide.outputs.changed == 'true' || github.run_attempt > 1 || github.event_name == 'workflow_dispatch'")
    expect(block(name)).toContain("if: steps.install.outcome == 'success'")
    for (const phase of ['Build the library and FKN app', 'Sign the FKN release', 'Publish', 'Tag the release']) {
      expect(block(phase)).toMatch(/if: steps\.decide\.outputs\.changed == 'true'\n/)
    }
  })
})
