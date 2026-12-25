import { build } from 'vite-plus'
import { expect, it } from 'vite-plus/test'

it('brings no file engine along, for a host that draws its own player over its own video', async () => {
  const [{ output }] = await build({
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    build: { write: false, target: 'esnext', lib: { entry: 'src/lib/react/player.ts', formats: ['es'] } },
  }) as { output: { modules?: Record<string, unknown> }[] }[]
  const modules = output.flatMap(({ modules }) => Object.keys(modules ?? {}))
  expect(modules).toContainEqual(expect.stringMatching(/lib\/react\/player\.ts$/))
  expect(modules.filter(id => /libav-wasm|lib\/engine/.test(id))).toEqual([])
})
