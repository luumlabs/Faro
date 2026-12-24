// What happens in the scene of Faro on Screen (desk.ts): she asks where something is, and then for it to be done.
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import type { App } from '../../server/src/app.ts'
import { bus, type FaroEvent } from '../../server/src/bus.ts'
import { L } from '../demo/words.ts'
import type { Words } from './desk.ts'

export const KWH = [312, 298, 265, 231, 204, 226, 268, 281, 244, 247, 212]
export const words: Words = {
  menu: L('Tables,File,Edit,View,Insert,Window,Help', 'Tablas,Archivo,Edición,Ver,Insertar,Ventana,Ayuda').split(','),
  key: L('space', 'espacio'),
  time: L('Tue Dec 8  8:12 AM', 'Mar 8 dic  8:12'),
  name: L('Home bills', 'Cuentas de casa'),
  tools: L('Table,Chart,Share', 'Tabla,Gráfico,Compartir').split(','),
  title: L('Electricity', 'Luz'),
  heads: [L('Month', 'Mes'), 'kWh'],
  months: L('January,February,March,April,May,June,July,August,September,October,November', 'Enero,Febrero,Marzo,Abril,Mayo,Junio,Julio,Agosto,Septiembre,Octubre,Noviembre').split(','),
  kinds: L('Columns,Line,Area,Pie', 'Columnas,Línea,Área,Circular').split(','),
}

export async function story(app: App, js: (code: string) => Promise<any>): Promise<void> {
  const agentId = app.agents.main()!.id, chat = app.conversations.create(agentId, 'chat', words.title).id
  const tell = (event: object) => js(`tell(${JSON.stringify(event)})`)
  const publish = (event: FaroEvent) => bus.publish({ conversationId: chat, agentId, ...event })
  /** Her words, as they are heard. */
  const says = async (text: string) => {
    await tell({ hearing: true })
    const said = text.split(' ')
    for (let i = 1; i <= said.length; i++) {
      await js(`voice(${i % 3 ? 0.16 : 0.07})`)
      await tell({ partial: said.slice(0, i).join(' ') })
      await wait(130)
    }
    await js('voice(0)')
    await wait(220)
    const id = randomUUID()
    await tell({ said: text, id, spoken: false })
    app.conversations.add(chat, { role: 'user', content: text, source: 'mac', meta: { requestId: id } })
    publish({ type: 'run.started', runId: id, startedAt: new Date().toISOString() })
    await tell({ chat, running: true })
    await tell({ arrived: id })
  }
  const answers = async (text: string) => {
    const messageId = randomUUID()
    for (const word of text.match(/\S+\s*/g)!) {
      publish({ type: 'message.delta', messageId, kind: 'text', delta: word })
      await wait(45)
    }
    app.conversations.add(chat, { id: messageId, role: 'assistant', content: text, source: 'agent' })
    publish({ type: 'run.finished' })
    await tell({ chat, running: false })
  }
  /** A step of Faro's: its line in the glass, the light on what it touches and the press. */
  const does = async (name: string, args: object, place: string) => {
    const id = randomUUID()
    app.conversations.add(chat, { role: 'assistant', content: '', source: 'agent', toolCalls: [{ id, name, arguments: JSON.stringify(args) }] })
    publish({ type: 'companion.light', at: await js(`spot('${place}')`), passing: true })
    await wait(430)
    await js(`press('${place}')`)
    await wait(300)
    return () => app.conversations.add(chat, { role: 'tool', content: 'ok', toolCallId: id, toolName: name })
  }

  await wait(500)
  await js('keys(true)')
  await wait(450)
  await tell({ open: true })
  await tell({ chat, running: false })
  await tell({ eyes: 'open' })
  await wait(500)
  await js('keys(false)')
  await wait(500)
  await says(L('Where do I change the chart type?', '¿Dónde cambio el tipo de gráfico?'))
  await wait(350)
  publish({ type: 'companion.light', at: await js(`spot('chart')`), passing: false })
  await wait(350)
  await answers(L('Up here, in Chart.', 'Aquí arriba, en Gráfico.'))
  await wait(1900)
  await says(L('Make it a line, and add November', 'Ponlo en línea y añade noviembre'))
  const line = { para_que: L('Switch the chart to a line', 'Cambiar el gráfico a línea') }, opened = await does('mac_click', line, 'chart'), picked = await does('mac_click', line, 'line')
  opened()
  picked()
  const typed = await does('mac_set_text', { para_que: L('Write November’s 212 kWh', 'Escribir los 212 kWh de noviembre') }, 'cell')
  for (const part of ['2', '21', '212']) {
    await js(`type('${part}')`)
    await wait(110)
  }
  await js('entered()')
  typed()
  await wait(500)
  publish({ type: 'companion.light' })
  await answers(L('Done. At 212 kWh, it’s your lowest month since May.', 'Listo. Con 212 kWh, es tu mes más bajo desde mayo.'))
  await wait(2600)
  await tell({ open: false })
  await wait(700)
}
