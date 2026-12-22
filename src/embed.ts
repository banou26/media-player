import type { EmbeddedPlayerApi, EmbeddingApp } from './lib/embed/protocol'

import { onConnect } from '@fkn/lib/packages'

import { PLAYER_PROTOCOL } from './lib/embed/protocol'

// FKN's page is light on a light computer, and shows until the player is drawn
document.documentElement.style.cssText = 'height: 100%; background: #000; color-scheme: dark'
document.body.style.cssText = 'height: 100%; margin: 0; overflow: hidden'

const player = import('./embed/player')

// Registered before anything is fetched, since the app that mounts this waits for it. It is refused if the player cannot
// be loaded, and shows its own.
onConnect<EmbeddingApp, EmbeddedPlayerApi>(async ({ protocol }) => {
  if (protocol !== PLAYER_PROTOCOL) throw new Error('This player speaks ' + PLAYER_PROTOCOL)
  const { show } = await player
  return { show }
}, async ({ remote, port }) => (await player).open(remote, port))
