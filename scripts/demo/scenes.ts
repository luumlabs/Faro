// What the demo's model knows how to do: what starts it, the tools it calls and what it says at the end. The tools are
// Faro's own and really run; only the web behind them is invented (web.ts).
import { L, weekday } from './words.ts'
import { PACKS, READS, THREAD } from './web.ts'

export interface Scene {
  on: RegExp
  /** How to ask for it: what the model suggests to whoever says anything else. */
  ask?: string
  title: string
  steps: { tool: string; args: Record<string, unknown>; first?: string }[]
  say: string
}

const MONTHS = L('Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov', 'Ene Feb Mar Abr May Jun Jul Ago Sep Oct Nov').split(' ')
const KWH = [312, 298, 265, 231, 204, 226, 268, 281, 244, 247, 212]
const [alisio] = PACKS
const [wind, ice] = THREAD.said
const said = (id: string) => `https://www.reddit.com/r/${THREAD.community}/comments/${THREAD.post}/comment/${id}/`

export const SCENES: Scene[] = [
  {
    // Before the daypacks: her choice names one of them.
    on: /alisio/i,
    title: L('A daypack for Teide', 'Una mochila para el Teide'),
    steps: [{
      tool: 'payment_authorize',
      args: { merchant: alisio.shop, amount: alisio.price, currency: 'EUR', description: alisio.name },
    }],
    say: L(`It’s in the basket at ${alisio.shop}. I just need your yes.`, `Ya está en la cesta de ${alisio.shop}. Solo falta tu sí.`),
  },
  {
    on: /daypack|backpack|mochila/i,
    ask: L('I need a daypack for climbing Teide, with room for water and a jacket', 'Necesito una mochila para subir al Teide, con sitio para agua y chaqueta'),
    title: L('A daypack for Teide', 'Una mochila para el Teide'),
    steps: [{
      tool: 'show_chart',
      args: { charts: [{ type: 'things', items: PACKS.map(({ url, short, image, note }) => ({ url, title: short, image, note })) }] },
    }],
    say: L('Three that would do for the climb, all for pick-up today. The Alisio weighs half as much as the others and fits in the cabin. Shall I order it?', 'Tres que te sirven para la subida y puedes recoger hoy. La Alisio pesa la mitad que las otras y entra en cabina. ¿Te la pido?'),
  },
  {
    on: /electricity|luz/i,
    ask: L('How much electricity have I used this year?', '¿Cuánta luz he gastado este año?'),
    title: L('Home electricity', 'La luz de casa'),
    steps: [{
      tool: 'show_chart',
      args: {
        title: L('Home electricity', 'Luz de casa'),
        charts: [
          { type: 'kpi', unit: 'kWh', format: 'integer', items: [
            { label: L('November', 'Noviembre'), value: KWH.at(-1), delta: -14, deltaFormat: 'percent', deltaLabel: L('vs October', 'frente a octubre'), goodWhen: 'down' },
            { label: L('Monthly average', 'Media al mes'), value: 253 },
            { label: L('Year to date', 'En lo que va de año'), value: KWH.reduce((all, one) => all + one), trend: KWH },
          ] },
          { type: 'bar', title: L('Use by month', 'Consumo por mes'), unit: 'kWh', format: 'integer', labels: MONTHS, series: [{ name: L('Use', 'Consumo'), values: KWH }],
            highlight: MONTHS.at(-1), target: { value: 253, label: L('Your average', 'Tu media') }, marks: [{ at: MONTHS[8], label: L('New plan', 'Tarifa nueva') }] },
        ],
      },
    }],
    say: L('November was your lowest month since May, 14% less than October. You’ve stayed below average since you changed plans.', 'Noviembre ha sido tu mes más bajo desde mayo, un 14 % menos que octubre. Desde que cambiaste de tarifa no has pasado de tu media.'),
  },
  {
    on: /cable car|telef[eé]rico/i,
    ask: L('Is the Teide cable car worth it in December?', '¿Merece la pena el teleférico del Teide en diciembre?'),
    title: L('The Teide cable car', 'El teleférico del Teide'),
    steps: [{
      tool: 'web_search',
      args: { query: L('Teide cable car in December worth it', 'teleférico del Teide en diciembre merece la pena'), also: [L('Teide cable car closed wind', 'teleférico Teide cierra por viento'), L('Teide cable car or hike up', 'teleférico del Teide o subir andando')] },
      first: L('I’ll look at the guides, and at what people who’ve just been up say.', 'Miro las guías y lo que cuenta quien acaba de subir.'),
    }],
    say: L(
      `Yes, if you go early. In December the wind decides, and the guides and Reddit agree on it:\n\n- [u/${wind.by}](${said(wind.id)}): “Take the first car up. By noon the wind had closed it.”\n- [u/${ice.by}](${said(ice.id)}) walked up and wouldn’t do it again in December: five hours, and ice on the last stretch.\n\nI’d take the 9:00 car on ${weekday(3)} and keep ${weekday(4)} in reserve.`,
      `Sí, si vas temprano. En diciembre manda el viento, y en eso coinciden las guías y Reddit:\n\n- [u/${wind.by}](${said(wind.id)}): «Coged la primera cabina. A mediodía ya lo habían cerrado por el viento».\n- [u/${ice.by}](${said(ice.id)}) subió andando y no lo repetiría en diciembre: cinco horas y hielo en el último tramo.\n\nYo cogería la de las 9:00 del ${weekday(3)} y dejaría el ${weekday(4)} de reserva.`,
    ),
  },
  {
    on: /slides|l[aá]minas/i,
    ask: L('Three days in Tenerife: put it together in slides', 'Tres días en Tenerife: ponlo en láminas'),
    title: L('Three days in Tenerife', 'Tres días en Tenerife'),
    steps: [{
      tool: 'show_slides',
      args: {
        title: L('Three days in Tenerife', 'Tres días en Tenerife'),
        slides: [
          { layout: 'cards', title: L('Three unhurried days', 'Tres días a buen ritmo'), subtitle: L('Mornings outdoors and calm afternoons by the sea', 'Mañanas al aire libre y tardes tranquilas junto al mar'), items: [
            { badge: weekday(2, true), title: L('La Laguna & Anaga', 'La Laguna y Anaga'), detail: L('Early walk through laurel forest and lunch by the north coast.', 'Paseo temprano entre laurisilva y almuerzo frente a la costa norte.'), tone: 'good' },
            { badge: weekday(3, true), title: L('Cañadas & Mount Teide', 'Las Cañadas y el Teide'), detail: L('Mid-morning cable car and Izaña viewpoint at dusk.', 'Teleférico a media mañana y mirador de Izaña al caer la tarde.'), tone: 'accent' },
            { badge: weekday(4, true), title: L('Garachico & flight home', 'Garachico y regreso'), detail: L('Natural sea pools in the morning before heading to the airport.', 'Charcos naturales por la mañana antes de volver al aeropuerto.') },
          ] },
          { layout: 'choice', title: L(`Which route shall we set up for ${weekday(2)}?`, `¿Qué ruta dejamos lista para el ${weekday(2)}?`), asunto: 'ruta', options: [
            { label: L('Anaga cloud forest', 'Bosque de Anaga'), detail: L('Gentle 3 h loop from Cruz del Carmen with sea views.', 'Circular suave de 3 h desde Cruz del Carmen con vistas al mar.'), recommended: true, entonces: L('Schedule the Anaga route', 'Apuntar la ruta de Anaga') },
            { label: 'Roques de García', detail: L('Flat 2 h volcanic trail at the foot of Mount Teide.', 'Sendero volcánico llano de 2 h al pie del Teide.'), entonces: L('Schedule Roques de García', 'Apuntar Roques de García') },
          ] },
          { layout: 'callout', kicker: L('All in place', 'Todo en orden'), title: L('Flight tomorrow at 9:40 from Terminal 4', 'Vuelo mañana a las 9:40 desde la T4'), body: L('Leave home around 7:30: there’s road work on the M-40.', 'Sal de casa hacia las 7:30: hay obras en la M-40.'), tone: 'good' },
        ],
      },
    }],
    say: L(`Here it is, in three slides. On the second one you can pick ${weekday(2, true)}’s route.`, `Te lo he armado en tres láminas; en la segunda puedes elegir la ruta del ${weekday(2)}.`),
  },
  {
    on: /\bread\b|leer|lectura/i,
    ask: L('Find me something good to read about the island', 'Búscame algo bueno para leer sobre la isla'),
    title: L('Reads about the island', 'Lecturas de la isla'),
    steps: [{ tool: 'show_chart', args: { charts: [{ type: 'links', items: READS.map(({ url, note, quote }) => ({ url, note, ...(quote ? { quote } : {}) })) }] } }],
    say: L('Tap one to read it right here.', 'Toca una para leerla aquí mismo.'),
  },
  {
    on: /tomorrow|ma[nñ]ana/i,
    ask: L('What do I have tomorrow?', '¿Qué tengo mañana?'),
    title: L('Tomorrow', 'Mañana'),
    steps: [],
    say: L('Your flight to Tenerife leaves from Barajas T4 at 9:40. Leave home around 7:30: there’s road work on the M-40. In the evening, dinner with Ana and Pablo.', 'Tu vuelo a Tenerife sale de Barajas T4 a las 9:40. Sal de casa hacia las 7:30: hay obras en la M-40. Por la noche cenas con Ana y Pablo.'),
  },
]
