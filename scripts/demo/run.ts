// npm run demo [en|es]: Faro with an invented week, in a browser. No model, no key and nothing of yours: when it
// closes, all of it goes.
import { spawn } from 'node:child_process'
import { startDemo } from './base.ts'
import { servePage } from './page.ts'
import { L } from './words.ts'

const { url, key } = await startDemo(), address = `${await servePage()}/#server=${url}&token=${key}`
console.log(`\n  ${L('Faro, with an invented week', 'Faro, con una semana inventada')}\n  ${address}\n\n  ${L('Control-C closes it.', 'Control-C la cierra.')}\n`)
// Where no browser opens (BROWSER=none, a computer without a screen), the address is there to be copied.
if (process.env.BROWSER !== 'none') spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [address], { stdio: 'ignore' }).on('error', () => undefined)
