/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vite-plus/test'

import { isPlayable } from '../../src/app/files'
import { isPlaylist } from '../../src/app/playlists'

it('is offered by the system for every type of file it opens, except those Chrome cannot play', () => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '../../public/player.webmanifest'), 'utf8'))
  const offered = Object.values<string[]>(manifest.file_handlers[0].accept).flat()
  const longer = (endings: string[]) =>
    endings.flatMap(ending => [...'0123456789abcdefghijklmnopqrstuvwxyz'].map(char => ending + char))
  const two = longer(longer(['.']))
  const three = longer(two)
  const opened = [...two, ...three, ...longer(three)].filter(ending => isPlayable('a' + ending) || isPlaylist('a' + ending))
  expect(opened.filter(ending => !offered.includes(ending))).toEqual(['.wma', '.aiff', '.alac', '.rmvb'])
  expect(offered.filter(ending => !opened.includes(ending))).toEqual([])
})
