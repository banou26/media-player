/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vite-plus/test'

import { isPlayable } from '../../src/app/files'
import { isPlaylist } from '../../src/app/playlists'

it('is offered by the system for every type of file it opens', () => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '../../public/player.webmanifest'), 'utf8'))
  const offered = Object.values<string[]>(manifest.file_handlers[0].accept).flat()
  const longer = (endings: string[]) =>
    endings.flatMap(ending => [...'0123456789abcdefghijklmnopqrstuvwxyz'].map(char => ending + char))
  const known = (endings: string[]) => endings.filter(ending => isPlayable('a' + ending) || isPlaylist('a' + ending))
  const two = longer(longer(['.']))
  const three = longer(two)
  const short = known([...two, ...three, ...longer(three)])
  // all endings of five letters are too many to try, but .dtshd begins like another
  const opened = [...short, ...known([...longer(longer(short)), '.dvr-ms'])]
  expect(opened.filter(ending => !offered.includes(ending))).toEqual([])
  expect(offered.filter(ending => !opened.includes(ending))).toEqual([])
})
