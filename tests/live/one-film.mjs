const [, , checkout, ...names] = process.argv
const all = await import(checkout + '/scripts/fixture.mjs')
for (const name of names) console.log(await all[name]())
