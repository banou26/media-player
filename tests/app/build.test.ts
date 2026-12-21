/// <reference types="node" />
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'vite-plus'
import { afterAll, beforeAll, expect, it } from 'vite-plus/test'

const root = join(import.meta.dirname, '../..')
const outDir = mkdtempSync(join(tmpdir(), 'fkn-player-build-'))

beforeAll(() => build({
  root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir, emptyOutDir: true, copyPublicDir: false },
}), 60_000)
afterAll(() => rmSync(outDir, { recursive: true, force: true }))

it('keeps only files the build hashed for a year, by name and within the 100 rules Cloudflare reads', () => {
  const rules = readFileSync(join(outDir, '_headers'), 'utf8').trim().split(/\n(?=\/)/)
  const paths = rules.map(rule => rule.split('\n')[0])
  expect(rules.length).toBeLessThanOrEqual(100)
  expect(new Set(rules.map(rule => rule.split('\n').slice(1).join().trim()))).toEqual(new Set(['Cache-Control: public, max-age=31536000, immutable']))
  // A pattern would also match a name this build does not hold, which Cloudflare answers with the page itself.
  expect(paths.filter(path => !/^\/assets\/[^*]+-[\w-]{8}\.\w+$/.test(path) || !existsSync(join(outDir, path)))).toEqual([])
  const page = readFileSync(join(outDir, 'index.html'), 'utf8')
  const loaded = [...page.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map(match => match[1])
  expect(loaded.length).toBeGreaterThan(1)
  expect(paths).toEqual(expect.arrayContaining(loaded))
})
