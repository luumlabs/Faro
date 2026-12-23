// English: the same keys as Spanish.
import type { Mirror } from '../../../../shared/i18n.ts'
import type es from '../es/index.ts'
import ajustes from './ajustes.ts'
import approvalCard from './approvalCard.ts'
import articulos from './articulos.ts'
import avisos from './avisos.ts'
import asks from './asks.ts'
import bienvenida from './bienvenida.ts'
import chat from './chat.ts'
import chatTurn from './chatTurn.ts'
import choiceCard from './choiceCard.ts'
import companion from './companion.ts'
import concedido from './concedido.ts'
import conexiones from './conexiones.ts'
import cuaderno from './cuaderno.ts'
import explorar from './explorar.ts'
import fmt from './fmt.ts'
import platform from './platform.ts'
import quick from './quick.ts'
import store from './store.ts'
import theme from './theme.ts'
import visual from './visual.ts'
import ui from './ui.ts'

export default {
  ajustes,
  approvalCard,
  articulos,
  avisos,
  asks,
  bienvenida,
  chat,
  chatTurn,
  choiceCard,
  companion,
  concedido,
  conexiones,
  cuaderno,
  explorar,
  fmt,
  platform,
  quick,
  store,
  theme,
  visual,
  ui,
} satisfies Mirror<typeof es>
