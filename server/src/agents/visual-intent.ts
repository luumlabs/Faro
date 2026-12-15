import { calendarDate } from '../../../shared/article-dates.ts'
import { hhmm, readHour } from '../../../shared/hours.ts'

// Guidance for a direct request. The only inserted values are normalized dates and clock times.
export function visualIntentHint(text: string, tools: { charts: boolean; slides: boolean; tables?: boolean } = { charts: true, slides: true, tables: true }): string | undefined {
  if ((!tools.charts && !tools.slides && !tools.tables) || text.length > 12_000 || /[«“”"]|^\s*>|```|https?:\/\//m.test(text)) return
  const words = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  if (/\b(?:texto?|prose|prosa|parrafo|paragraph|frase|sentence|en palabras|just tell me|solo (?:el resultado|la cifra))\b/.test(words)) return
  if (/\b(?:sin|without|no)\s+(?:any\s+|ningun[ao]?\s+)?(?:imagenes|ilustraciones|dibujos|graficos|visuales|visuals?|pictures?|images?|illustrations?|drawings?)\b/.test(words)) return
  if (/\b(?:el articulo|este articulo|the article|the excerpt|esta cita|el extracto|transcripcion|transcript)\b/.test(words)) return
  if (/(?:^|[.!?;]\s*|\b(?:please|can you|could you|i (?:want|need) you to|quiero que|necesito que|por favor|puedes)\s+)(?:buy|pay|transfer|send|book|schedule|reserve|cancel|compr[ae]\w*|pag[au]\w*|transfi\w*|envi[ae]\w*|reserv[ae]\w*|agend[ae]\w*|program[ae]\w*|cancel[ae]\w*)\b/.test(words.trim())) return
  // The native table keeps cell boundaries when its rows are copied into a spreadsheet.
  if (tools.tables && !/\b(?:markdown|csv|tsv|html|json)\b/.test(words)
    && /(?:^|[,;.!?]\s*)(?:please\s+|por favor[, ]+)?(?:(?:dame|prepara(?:me)?|hazme|muestrame)\s+(?:solo\s+)?una tabla (?:para copiar|que pueda copiar|copiable)|(?:give me|show me|make|create)\s+(?:just\s+)?a (?:copyable table|table (?:i can copy|to copy)))\b/.test(words))
    return 'Use show_table once for the copyable table. Give the first column a category header and copy each item name verbatim into that column. Give each measurement its own header, with units in the header and numbers in the cells. Put the two ends of a range in separate numeric columns. Provide one row per item and leave unknown cells empty.'
  // A request to present actual quotes benefits from grounding the deck in their terms.
  // The two amounts and the direct request keep general budget advice out of this path.
  if (tools.slides && /\b(?:presupuestos|ofertas|cotizaciones|quotes|bids|estimates)\b/.test(words)
    && (words.match(/(?:[€£$]\s*\d+(?:[.,]\d+)*(?:\s*(?:eur|usd|gbp|euros?|dollars?)\b)?|\b\d+(?:[.,]\d+)*\s*(?:[€£$]|(?:eur|usd|gbp|euros?|dollars?)\b))/g) ?? []).length >= 2
    && !/\b(?:sin|no|without)\s+(?:una?\s+|any\s+)?(?:presentacion|presentation|diapositivas?|slides?|laminas?)\b|\b(?:tablas?|tables?|csv)\b/.test(words)
    && /(?:^|[.!?]\s*)(?:por favor[, ]+|please\s+)?(?:prepara(?:me)?|crea(?:me)?|haz(?:me)?|draft|prepare|make|create|build|put together)\s+(?:(?:a|an|the|short|brief|two|three|un|una|unas|la|las|dos|tres|breve|corta|\d+)\s+){0,3}(?:presentacion|diapositivas?|laminas?|presentation|slides?|slide deck|algo para ensenarlo)\b/.test(words))
    return 'For this price proposal, use show_slides and write title and slides as separate fields. Build the deck from the supplied evidence: compare all quoted amounts on one slide, give the stated terms, and close with the decision. Leave out unstated background, causes, benefits, contract terms and voting rules. Mention an unknown only as a question. Preserve the requested length and language.'
  if (!tools.charts) return
  if (/\b(?:tabla[s]?|tables?|csv|slides?|laminas?|diapositivas?|presentacion|presentation|charts?|graphs?|plots?|draw\w*|dibuj\w*|grafic\w*|visualizacion\w*)\b/.test(words)) return
  if (/\b(?:barras?|bars?|linea de tiempo|timeline|cronologia|scatterplot|funnel|embudo|diagrama?|donut|anillo|mapa|heatmap|dumbbell|kpi|histograma?|sankey|radar)\b/.test(words)) return
  return structuredHint(words) ?? suppliedDataHint(words)
}

function structuredHint(words: string): string | undefined {
  if (!/\b(?:como|cuanto|cuanta|donde|que tal|mereci\w* la pena|patron|historia|compara\w*|ensena\w*|muestra\w*|visualiza\w*|ver|how|which|where|cluster|pattern|milestones?|show|compare|visualise|visualize|lay out|give me a visual)\b/.test(words)) return
  const values = words.match(/\d+(?:[.,]\d+)?/g) ?? []
  if (values.length < 4 || /\b(?:no (?:tengo|tiene|hay)|(?:don't|do not|don’t) have|haven't (?:got|measured)|without)\b.{0,45}\b(?:cifras?|datos|medidas|importes?|valor(?:es)?|measurements?|numbers?|data|amounts?)\b/.test(words)) return
  const cue = (type: string, fields: string) => `If a visual helps, show ONE ${type} in show_chart. ${fields} Copy the supplied observations. Omit extra pieces, computed captions and unsupplied thresholds or dates. Use the person's language and requested format.`
  if ((words.match(/\d\s*→\s*[−-]?\d/g) ?? []).length >= 2)
    return cue('dumbbell', 'One {label,before,after} in items per subject, keeping direction and the stated unit or currency.')
  if ((words.match(/\d\s*[–—]\s*[−-]?\d/g) ?? []).length >= 2
    && /\b(?:minimo|maximo|barato|caro|horquilla|intervalo|rango|range|cheapest|lowest|highest|minimum|maximum)\w*\b/.test(words)
    && !/\b(?:18|19|20|21)\d{2}\s*[–—]\s*(?:18|19|20|21)\d{2}\b|\b\d{1,2}:\d{2}\b/.test(words))
    return cue('range', 'One {label,min,max} in items per category; set the stated unit or currency.')
  if (/\b(habitos?|habits?|patron|pattern)\b/.test(words) && /\b(dias?|days?|noches?|nights?|semanas?|weeks?)\b/.test(words))
    return cue('heatmap', 'For repeated observations, x contains ordered days, y names the rows and values has one row per y. Unknown cells are null.')
  if (/\b(de es[oa]s?|de l[oa]s cuales|of (?:that|those|which)|in turn|a su vez)\b/.test(words) && /\b(repart\w*|distrib\w*|asign\w*|allocat\w*|split\w*|destin\w*|flow\w*)\b/.test(words))
    return cue('flow', 'Use links:[{from,to,value}]. Keep each named intermediate total as a node; its outgoing links start there.')
  if (values.length >= 5 && /(?:\d{1,16}(?:[.,]\d{1,12})?\s{0,4}[,;·|]\s{0,4}){3}/.test(words) && /\b(distrib\w*|frecuenc\w*|frequenc\w*|cluster\w*|peak[s]?|concentr\w*|se reparten|spread out)\b/.test(words))
    return cue('histogram', 'For the frequency of a single measurement, supply the original observations in values. Faro bins these.')
}

function narrativeHint(words: string): string | undefined {
  if (/\b(?:no quiero|no (?:me )?(?:muestres|cuentes|ensenes)|do not (?:show|tell)|don't (?:want|show|tell)|instead of|en vez de)\b/.test(words)) return
  // A chronology preserves the precision of the supplied dates. A hierarchy needs at least two
  // relationships and an explicit request to understand its structure.
  if (/\b(?:historia|evolucion|hitos|history|milestones?)\b/.test(words)
    && /\b(?:cuentame|muestra\w*|ensena\w*|ordenar|repasar|show|walk me through|lay out|tell me)\b/.test(words)
    && new Set(words.match(/\b(?:1[5-9]|20)\d{2}\b/g) ?? []).size >= 3)
    return 'Use one timeline in show_chart. Include every stated milestone as {date,title} in events, retaining the supplied year and any events sharing a year. Keep names and places as given. A year stays a year.'
  const family = /\b(?:ver|ensena\w*|muestra\w*|show|see)\b[^.!?;:]{0,40}\b(?:familia|family)\b/.test(words)
    && (words.match(/\b(?:(?:tuvo|tiene|had|has)\s+(?:(?:un[ao]?|dos|tres|cuatro|cinco|a|an|one|two|three|four|five|\d+)\s+)?(?:hij[oa]s?|children|child|sons?|daughters?)|tuvo a (?!su |cargo\b|mano\b)\p{L}+)\b/gu) ?? []).length >= 2
  const organization = /\b(?:como se organiza|estructura del?|how .{1,45}(?:is organized|is organised)|reporting structure|chain of command)\b/.test(words)
    && (words.match(/\b(?:dirige|coordina|supervisa|reports? to|leads?|manages?|oversees?)\b/g) ?? []).length >= 2
  if (organization)
    return 'Show the reporting structure as one diagram in show_chart, with a node per named person or role. Write one directed edge from manager to each of their direct reports, including siblings. Recheck every edge against its clause. Use the person’s language.'
  if (family)
    return 'Use one tree in show_chart. First identify each stated parent or manager and all their direct children or reports. When A leads B and C, B and C are siblings. A later statement about B never changes the parent of C. The top person or role is the root {label,children}; use an organization or family name only as the chart title. Check each parent-child pair against the text. Keep unnamed people by their stated relationship.'
}

// Offer a native piece when a person asks to interpret a set of observations already in their message.
function suppliedDataHint(words: string): string | undefined {
  if (/\b(?:no (?:tengo|tiene|hay)|faltan|aun no|sin (?:datos|cifras)|without|don't have|haven't|undecided)\b/.test(words)) return
  if (/\b(?:and|then|y|luego|despues)\s+(?:(?:also|then|please|despues|luego|tambien)\s+)*(?:send|pay|book|buy|cancel|schedule|transfer|envi[ae]\w*|pag[au]\w*|reserv[ae]\w*|compr[ae]\w*|cancel[ae]\w*|agend[ae]\w*|transfi\w*)\b/.test(words)) return
  if (/\b(?:just|only|solo|solamente)\s+(?:give me\s+|dime\s+|quiero\s+)?(?:a |the |el |un |una |la )?(?:total|sum|number|answer|cifra|numero|resultado|suma)\b/.test(words)) return
  const narrative = narrativeHint(words)
  if (narrative) return narrative
  const question = /\b(?:como|que tal|que pinta|donde|dudo entre|decidir|tiene que ver|hay relacion|estoy gastando|se (?:me )?(?:caen|pierde)|ensena\w*|muestr\w*|ponme el plan|how|where|related|compare|which|show|lay out|give me a visual)\b/
  if (!question.test(words)) return
  const measurements = words.match(/\d+(?:[.,]\d+)?/g) ?? []
  const budget = /\b(?:budget|allowance|presupuesto|tope|limite|que me puse)\b/.test(words)
  if (budget && /\b(?:gastad\w*|spent|used|consum\w*)\b/.test(words)) {
    const marked = words.match(/(?:[€£$]\s*\d+(?:[.,]\d+)*|\d+(?:[.,]\d+)*\s*(?:[€£$]|\b(?:eur|euros?|usd|dollars?|gbp|pounds?)\b))/g) ?? []
    const codes = new Set(marked.map(amount => /€|eur/.test(amount) ? 'EUR' : /£|gbp|pound/.test(amount) ? 'GBP' : 'USD'))
    const spent = /\b(?:gastad\w*|spent|used)\s+\d+(?:[.,]\d+)*(?=\s*(?:[.;,!?]|$|(?:y quedan|so far)\b))/.test(words)
    if (codes.size !== 1 || (marked.length < 2 && !spent) || /\b(?:no|not|nunca|never)\b/.test(words)) return
    return 'For this spending-limit question, show one gauge with the two amounts supplied: {type:"gauge",value:amountAlreadySpent,max:budget,format:"currency",currency:code}. The maximum already shows the limit. Omit target, bands and estimates. Copy the amounts in their original currency.'
  }
  if (measurements.length < 4 || !/[,;·:]/.test(words)) return
  const week = calendarHint(words)
  if (week) return week
  if (/\b(?:tren|train|itinerar\w*|journey|trayecto)\b/.test(words)) {
    const times = [...words.matchAll(/\b\d{1,2}:\d{2}(?: ?[ap]m)?\b/g)].flatMap(match => {
      const time = readHour(match[0])
      return time ? [hhmm(time)] : []
    })
    if (times.length >= 2 && times.length <= 20) return `Display one route in source order. The stated clock times are ${times.join(', ')}. Include each on the exact action it modifies. Also include EVERY named untimed stop (time omitted), including stops between travel and the next timed visit. Give each stop the actual place and the action, and copy stated durations to detail. Leave out unstated dates, arrivals, destinations and transport. A request to see this plan requires no calendar changes.`
  }
  if (/\b(?:decidir|dudo entre|choose between|which (?:option|offer)|que opcion)\b/.test(words))
    return 'Compare these alternatives in one table in show_chart. Use the alternatives for rows and the supplied attributes with units for columns. Keep each observed value attached to its option. Base the recommendation on the stated priority and these attributes only. Omit unreported product qualities, ratings or advantages.'
  return 'For this display or interpretation of supplied observations, call show_chart with ONE piece before explaining. Choose by structure: time series → line (labels and series:[{name,values}], align periods using null for unrecorded ones); measured pairs → scatter (series:[{name,points:[{x,y}]}]); shared ratings → radar; successive remaining counts → funnel; opening balance and signed changes → waterfall; separate goals → progress; appointments → calendar; a journey → route; forecast → weather. Copy the given facts and units. Leave out extra thresholds, projections, unstated dates, places and connections. Displaying an existing plan alone calls for no calendar changes.'
}


const weekdays = ['lunes|monday', 'martes|tuesday', 'miercoles|wednesday', 'jueves|thursday', 'viernes|friday', 'sabado|saturday', 'domingo|sunday']
const months = ['enero|january', 'febrero|february', 'marzo|march', 'abril|april', 'mayo|may', 'junio|june', 'julio|july', 'agosto|august', 'septiembre|setiembre|september', 'octubre|october', 'noviembre|november', 'diciembre|december']
const weekdayPattern = weekdays.join('|')
const weekAnchor = new RegExp(`\\b(${weekdayPattern})(?:,\\s*|\\s+)(\\d{4}-\\d{2}-\\d{2}|\\d{1,2} (?:de )?[a-z]+ (?:de )?\\d{4}|[a-z]+ \\d{1,2}(?:st|nd|rd|th)?,? \\d{4})\\b`, 'g')
const weekdayTime = new RegExp(`\\b(${weekdayPattern})(?:(?:,\\s*|\\s+)(?:at |a las? )?)(\\d{1,2}:\\d{2}(?: ?[ap]m)?)\\b`, 'g')

/** An explicit, consistent Monday establishes one whole week without consulting the clock or a calendar service. */
function calendarHint(words: string): string | undefined {
  if (!/\b(?:semana|week|roster|agenda)\b/.test(words) || /\b(?:semanas|weeks|semana siguiente|following week)\b/.test(words)) return
  if (/\b(?:every|alternate|cada)\b/.test(words) || new RegExp(`\\b(?:next|following) (?:${weekdayPattern})\\b`).test(words)) return
  const anchors = [...words.matchAll(weekAnchor)]
  if (anchors.length !== 1) return
  const [, day, date] = anchors[0]!
  if (day !== 'lunes' && day !== 'monday') return
  let iso = date!
  if (!/^\d{4}-/.test(iso)) {
    const [first, second, year] = iso.replace(/ de /g, ' ').replace(/(\d)(?:st|nd|rd|th)\b|,/g, '$1').split(/\s+/)
    const dayFirst = /^\d/.test(first!)
    const month = months.findIndex(names => names.split('|').includes(dayFirst ? second! : first!)) + 1
    if (!month) return
    iso = `${year}-${String(month).padStart(2, '0')}-${(dayFirst ? first! : second!).padStart(2, '0')}`
  }
  if (!calendarDate(iso)) return
  const monday = new Date(iso + 'T00:00:00Z')
  if (monday.getUTCDay() !== 1) return
  const dates = weekdays.map((_, i) => new Date(monday.getTime() + i * 86_400_000).toISOString().slice(0, 10))
  const times = [...words.matchAll(weekdayTime)].flatMap(([, name, clock]) => {
    const time = readHour(clock)
    const weekday = weekdays.findIndex(names => names.split('|').includes(name!))
    return time && weekday >= 0 ? [`${dates[weekday]} ${hhmm(time)}`] : []
  })
  if (times.length < 2) return
  const names = weekdays.map((names, i) => `${names.split('|')[day === 'lunes' ? 0 : 1]}=${dates[i]}`)
  return `Display one week calendar in show_chart, with an event for each stated appointment. Verified dates for this week: ${names.join(', ')}. Times directly attached to a weekday: ${times.join(', ')}. The date that establishes the week is a calendar heading; do not add a start-of-week event. Include each actual appointment and no extra event. Keep the stated time, including a second appointment on the same day. Do not create or change appointments.`
}
