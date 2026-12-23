// SPDX-License-Identifier: AGPL-3.0-only
// With the additional terms under section 7 of the license in NOTICE.md, at the root of the repository.
import { Capacitor } from '@capacitor/core'
import { createRoot } from 'react-dom/client'
import './styles/tokens.css'
import './styles/base.css'
import './styles/shell.css'
import './styles/cards.css'
import './styles/permit.css'
import './styles/bitacora.css'
import './styles/chat.css'
// Load the shared cascade in the same order for a cold launch and a newly opened chat.
import './art/art.css'
import './styles/explore.css'
import './styles/live.css'
import './styles/marks.css'
import './styles/senalado.css'
import './styles/articulos.css'
import './styles/guest-desktop.css'
import './styles/plot.css'
import './styles/visual.css'
import './styles/deck.css'
import './styles/outline.css'
import './styles/plot-light.css'
import './styles/plot-paint.css'
import './styles/piezas-nuevas.css'
import './styles/quick.css'
import './styles/think-with.css'
import { Waiting } from './ui/Waiting.tsx'
import { t } from './i18n/index.ts'
import { apart } from './ui/apart.tsx'
import { Safe } from './ui/Safe.tsx'
import { startShell } from './api/shell.ts'
import { prepareAndroidDrafts } from './api/drafts.ts'
// La última: el iPhone, más recogido (gana a la hoja de cada pantalla).
import './styles/phone.css'

// «?still»: todo aparece ya en su sitio, sin esperar a las entradas lentas (capturas, pruebas, y quien lo prefiera).
if (new URLSearchParams(location.search).has('still')) document.documentElement.dataset.still = ''

// Con la ventana detrás de otra, minimizada u oculta (el panel de ⌥Espacio guardado), lo que se mueve solo se queda
// quieto: nadie lo mira y repintarlo gasta batería (art.css `data-away`).
// (Solo en la Mac se mira también el foco: en el iPhone la página no siempre dice tenerlo aunque esté delante.)
const inMac = 'faroDesktop' in window
const away = () => {
  if (document.hidden || (inMac && !document.hasFocus())) document.documentElement.dataset.away = ''
  else delete document.documentElement.dataset.away
}
// The panel over her screen is looked at while another app has the keyboard, and kept awake while nobody sees it: it is
// the page itself that knows (views/Companion.tsx).
const companion = location.hash === '#companion' && !!window.faroDesktop?.companion && !Capacitor.isNativePlatform()
if (companion) document.documentElement.dataset.companion = ''
else {
  for (const event of ['focus', 'blur']) window.addEventListener(event, away)
  document.addEventListener('visibilitychange', away)
  away()
}

// «#quick»: el panel de ⌥Espacio, en su propia ventana de la Mac. Se conecta solo y no arranca el armazón.
const quick = location.hash === '#quick' && !Capacitor.isNativePlatform()
// The last resort: anything that breaks while it is drawn leaves a way back, not a blank window on every device
// (ui/Safe.tsx). The conversation's rows and the panel's answer have their own, closer ones.
const broken = <Waiting line={t('ui.algoNoFunciona')} onRetry={() => location.reload()} />
const starting = <Waiting line={t('ui.conectando')} />
// Each in its own file, drawn the moment it arrives (ui/apart.tsx: React.lazy kept the app 300 ms behind the lighthouse
// on every start, and the connection began only after that).
const App = apart(() => import('./App.tsx').then((m) => m.App), starting)
const Quick = apart(() => import('./views/Quick.tsx').then((m) => m.Quick), starting)
// What this window draws is asked for now, all of it at once; one that does not arrive is asked for again when drawn.
const Companion = apart(() => import('./views/Companion.tsx').then((m) => m.Companion), null)
const Surface = companion ? Companion : quick ? Quick : App
void Surface.preload().catch(() => undefined)
const root = createRoot(document.getElementById('root')!)
function start() {
  if (!quick && !companion) startShell()
  root.render(<Safe fallback={broken}><Surface /></Safe>)
}
if (Capacitor.getPlatform() === 'android') {
  root.render(starting)
  void prepareAndroidDrafts().then(start)
} else start()
