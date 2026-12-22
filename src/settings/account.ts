// never the library's root, which needs Node's streams to load at all, and reloads the page, video and all, whenever
// another tab takes an update of FKN
import * as account from '@fkn/lib/account'
import * as fs from '@fkn/lib/cloud/fs'

import { settings } from '.'

void account.onChange(settings.accountChanged)
document.addEventListener('visibilitychange', () => void (document.hidden ? settings.flush() : settings.sync()))
window.addEventListener('pagehide', () => void settings.flush())
window.addEventListener('online', () => void settings.sync())
void settings.connect(fs)

/** Both open an FKN window, so call them from a press. */
export const signIn = async () => {
  await account.login()
  await settings.sync()
}
export const unlock = async () => {
  await fs.unlock()
  await settings.sync()
}
