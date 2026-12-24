// A Faro with an invented week, for looking around: the real one, with a scripted model (model.ts) and an invented web
// (web.ts) behind it. It has no hands on this computer, and asks nothing of anybody outside it.
import { home } from './apart.ts'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createApi } from '../../server/src/api/http.ts'
import { attachSockets } from '../../server/src/api/ws.ts'
import { Auth } from '../../server/src/api/auth.ts'
import { App } from '../../server/src/app.ts'
import { setLanguage } from '../../server/src/i18n/index.ts'
import { log, token } from '../../server/src/util.ts'
import { answer, MODEL, SERVED_AT } from './model.ts'
import { invent } from './web.ts'
import { live } from './week.ts'
import { lang } from './words.ts'

/** Starts it on a port of its own and says where it is. `pace`: what each word of its model takes, in milliseconds. */
export async function startDemo({ pace = 40 } = {}) {
  const engine = new URL(SERVED_AT).host
  globalThis.fetch = async (asked, init) => {
    const request = new Request(asked, init), { host } = new URL(request.url)
    if (host !== engine) throw new TypeError(`the demo asks nothing of ${host}`)
    return answer(request, pace)
  }
  // Of what a base tells its log, only what goes wrong is of interest here.
  log.info = () => undefined
  const app = new App({ dataDir: home }), key = token()
  app.db.setSetting('ui.language', lang)
  setLanguage(lang)
  invent(app)
  const server = createServer(), auth = new Auth(app.db, { admin: key, strong: token(), bridge: token() })
  let network: unknown = null
  const handle = createApi(app, auth, { get: () => network, set: (status) => { network = status } })
  server.on('request', (req, res) => void handle(req, res))
  attachSockets(server, app, auth)
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
  await app.start()
  await app.providers.configure('local', { baseUrl: SERVED_AT, enabled: true })
  app.agents.update(app.agents.main()!.id, { provider: 'local', model: MODEL })
  await live(app)
  return {
    app, key,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    async close() {
      server.closeAllConnections()
      server.close()
      await app.stop()
    },
  }
}
