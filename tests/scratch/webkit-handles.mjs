// webkit-handles.mjs <url>: what Safari's engine does with kept folder handles and with a changed navigator.mediaSession
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { webkit } from 'playwright'

const context = await webkit.launchPersistentContext(mkdtempSync(join(tmpdir(), 'wk-')), { headless: true })
const page = await context.newPage()
await page.goto(process.argv[2] + 'player.webmanifest')
const db = `const open = () => new Promise((resolve, reject) => { const r = indexedDB.open('probe', 1); r.onupgradeneeded = () => r.result.createObjectStore('kept'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) });
const put = async value => { const base = await open(); await new Promise((resolve, reject) => { const t = base.transaction('kept', 'readwrite'); t.objectStore('kept').put(value, 'dir'); t.oncomplete = resolve; t.onerror = () => reject(t.error) }) };
const get = async () => { const base = await open(); return new Promise((resolve, reject) => { const r = base.transaction('kept').objectStore('kept').get('dir'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) }) };
const names = async dir => { const all = []; for await (const name of dir.keys()) all.push(name); return all };`
const run = body => page.evaluate(`(async () => { ${db} try { ${body} } catch (error) { return error.name + ': ' + error.message } })()`)
console.log('before', await run(`const root = await navigator.storage.getDirectory(); for (const name of await names(root)) await root.removeEntry(name, { recursive: true });
  const dir = await root.getDirectoryHandle('Films', { create: true }); await dir.getFileHandle('A.mp4', { create: true }); await put(dir);
  await dir.getFileHandle('B.mp4', { create: true }); const kept = await get();
  return [await names(dir), kept?.constructor.name, kept && await names(kept), kept && await kept.isSameEntry(dir)]`))
await page.reload()
console.log('after a reload', await run(`const root = await navigator.storage.getDirectory(); const dir = await root.getDirectoryHandle('Films'); const kept = await get();
  await dir.getFileHandle('C.mp4', { create: true });
  return [await names(dir), kept?.constructor.name, kept && await names(kept), kept && await kept.isSameEntry(dir)]`))
console.log('accents', await run(`const root = await navigator.storage.getDirectory(); await root.getDirectoryHandle('Caf\\u00e9', { create: true }); const one = await names(root);
  await root.getDirectoryHandle('Cafe\\u0301', { create: true }); return [one.map(escape), (await names(root)).map(escape)]`))
console.log('media session', await run(`const { mediaSession } = navigator; if (!mediaSession) return 'none';
  mediaSession.setActionHandler = () => {}; mediaSession.mark = 1; const now = navigator.mediaSession.mark; await new Promise(resolve => setTimeout(resolve, 100));
  return [now, navigator.mediaSession.mark, navigator.mediaSession === mediaSession, String(navigator.mediaSession.setActionHandler).slice(0, 40)]`))
await context.close()
