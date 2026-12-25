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
import { mobileLayout } from './api/platform.ts'
import { prepareAndroidDrafts } from './api/drafts.ts'
// The last one: the phone, closer together (it wins over each screen's own sheet).
import './styles/phone.css'

// «?still»: everything is in its place at once, without waiting for the slow entrances (captures, tests, and whoever
// prefers it).
if (new URLSearchParams(location.search).has('still')) document.documentElement.dataset.still = ''
// A phone says that it is one before anything is drawn: its sheets are others, and its night is deeper (tokens.css).
if (mobileLayout) document.documentElement.dataset.phone = ''

// With the window behind another one, minimized or hidden (the ⌥Space panel put away), what moves by itself stays
// still: nobody is looking, and painting it again costs battery (art.css `data-away`).
// (Only on the Mac does the focus count too: on the iPhone the page does not always say it has it, even in front.)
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

// «#quick»: the ⌥Space panel, in a window of its own on the Mac. It connects by itself and does not start the shell.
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
