/// <reference types="node" />
import type { TestProject } from 'vite-plus/test/node'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build, preview } from 'vite-plus'

declare module 'vite-plus/test' {
  interface ProvidedContext {
    site: { root: string, url: string }
  }
}

/** Builds the site and serves it to the tests of the app, if some are run: a page of it loads in 7 requests, and in 179 from the dev server. */
export default async (project: TestProject) => {
  if (!project.vitest.state.getPaths().some(path => path.includes('/tests/app/'))) return
  const root = join(import.meta.dirname, '../..')
  const outDir = mkdtempSync(join(tmpdir(), 'fkn-player-site-'))
  const config = { root, configFile: join(root, 'vite.config.ts'), logLevel: 'error' as const, build: { outDir, emptyOutDir: true } }
  const site = async () => {
    const { NODE_ENV } = process.env
    // Vitest's own says 'test', which builds the site with React's development code
    process.env.NODE_ENV = 'production'
    try { await build(config) } finally { process.env.NODE_ENV = NODE_ENV }
  }
  await site()
  project.onTestsRerun(site)
  const server = await preview({ ...config, preview: { host: '127.0.0.1', port: 0 } })
  project.provide('site', { root: outDir, url: server.resolvedUrls!.local[0]! })
  return async () => {
    await server.close()
    rmSync(outDir, { recursive: true, force: true })
  }
}
