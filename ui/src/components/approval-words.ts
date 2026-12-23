import { lang, t, type Key } from '../i18n/index.ts'
import type { CardRows } from './approval-model.ts'
import { deed } from './chat/doing.ts'

/*
 * The words of a permission's rows. The server sends each row with a Spanish key («Para», «Comando», «Red»…): those
 * keys are contract, and what she reads is their name in her language (ui/test/filas-en-su-idioma.test.ts walks the
 * server for every key it writes). Values a tool wrote in machine form («Internet: sí: …») are said plainly.
 */

const FIELD: Record<string, Key> = {
  Ajuste: 'approvalCard.campoAjuste',
  Alcance: 'approvalCard.campoAlcance',
  App: 'approvalCard.campoApp',
  Archivo: 'approvalCard.campoArchivo',
  Archivos: 'approvalCard.campoArchivos',
  Argumentos: 'approvalCard.campoArgumentos',
  Asunto: 'approvalCard.campoAsunto',
  Atajo: 'approvalCard.campoAtajo',
  Atención: 'approvalCard.campoAtencion',
  Aviso: 'approvalCard.campoAviso',
  Caduca: 'approvalCard.campoCaduca',
  Campo: 'approvalCard.campoCampo',
  Carpeta: 'approvalCard.campoCarpeta',
  CC: 'approvalCard.campoCc',
  Código: 'approvalCard.campoCodigo',
  Comando: 'approvalCard.campoComando',
  Compra: 'approvalCard.campoCompra',
  Concepto: 'approvalCard.campoConcepto',
  Conexión: 'approvalCard.campoConexion',
  Contenido: 'approvalCard.campoContenido',
  Control: 'approvalCard.campoControl',
  Cuándo: 'approvalCard.campoCuando',
  Cuenta: 'approvalCard.campoCuenta',
  Cuerpo: 'approvalCard.campoMensaje',
  De: 'approvalCard.campoDe',
  Desde: 'approvalCard.campoDesde',
  Efecto: 'approvalCard.campoEfecto',
  Elemento: 'approvalCard.campoElemento',
  'En respuesta a': 'approvalCard.campoEnRespuestaA',
  Entrada: 'approvalCard.campoEntrada',
  Fuente: 'approvalCard.campoFuente',
  Gastos: 'approvalCard.campoGastos',
  Herramientas: 'approvalCard.campoHerramientas',
  Idea: 'approvalCard.campoIdea',
  'Importes en la página': 'approvalCard.campoImportes',
  'Total en la página': 'approvalCard.campoTotalPagina',
  Inicio: 'approvalCard.campoInicio',
  Instrucciones: 'approvalCard.campoInstrucciones',
  Internet: 'approvalCard.campoInternet',
  Lugar: 'approvalCard.campoLugar',
  Memoria: 'approvalCard.campoMemoria',
  Mensaje: 'approvalCard.campoMensaje',
  Moneda: 'approvalCard.campoMoneda',
  Motivo: 'approvalCard.campoMotivo',
  Pagos: 'approvalCard.campoPagos',
  Para: 'approvalCard.campoPara',
  'Para qué (según el agente)': 'approvalCard.campoParaQue',
  Paso: 'approvalCard.campoPaso',
  Pasos: 'approvalCard.campoPasos',
  'Por qué': 'approvalCard.campoPorQue',
  'Por qué te pregunto': 'approvalCard.campoPorQue',
  Presupuesto: 'approvalCard.campoPresupuesto',
  Proceso: 'approvalCard.campoProceso',
  Punto: 'approvalCard.campoPunto',
  Qué: 'approvalCard.campoQue',
  'Queda así': 'approvalCard.campoQuedaAsi',
  Razón: 'approvalCard.campoMotivo',
  Recuerdo: 'approvalCard.campoRecuerdo',
  Red: 'approvalCard.campoRed',
  Sesión: 'approvalCard.campoSesion',
  Sitio: 'approvalCard.campoSitio',
  Certificado: 'approvalCard.campoCertificado',
  Sustituye: 'approvalCard.campoSustituye',
  Tarjeta: 'approvalCard.campoTarjeta',
  Tecla: 'approvalCard.campoTecla',
  Termina: 'approvalCard.campoTermina',
  Texto: 'approvalCard.campoTexto',
  Tienda: 'approvalCard.campoTienda',
  Título: 'approvalCard.campoTitulo',
  'Tope por compra': 'approvalCard.campoTopePorCompra',
  Total: 'approvalCard.campoTotal',
  'Tu orden': 'approvalCard.campoTuOrden',
  Valor: 'approvalCard.campoValor',
  Ventas: 'approvalCard.campoVentas',
}

/** The catalog key of a row's name, or undefined when the row has none. */
export const fieldKey = (key: string): Key | undefined => FIELD[key]

/** A row's name in her language; an unknown key is shown as plain words, never dropped. */
export function fieldLabel(key: string): string {
  const known = fieldKey(key)
  if (known) return t(known)
  const words = key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The site's own payment method: the server writes it in these words (and checks them again before paying). */
const SAVED_METHOD = 'Método guardado en el sitio'

/** «Internet: no», «saludar (riesgo 0)» and the site's saved method are for machines; she reads plain words. */
export function humanValue(key: string, value: string): string {
  if (key === 'Internet') return /^no\b/i.test(value) ? t('approvalCard.sinInternet') : value.replace(/^sí:\s*/i, t('approvalCard.conInternet'))
  if (key === 'Herramientas') return value.replace(/\s*\(riesgo \d\)/g, '')
  if (key === 'Tarjeta' && value.trim() === SAVED_METHOD) return t('approvalCard.metodoGuardadoEnElSitio')
  return value
}

/** What is asked in the words of its kind, when the thing itself is under the question and says the rest. */
const ASKS: Record<string, { asks: Key; when: (r: CardRows) => boolean }> = {
  mail_send: { asks: 'approvalCard.puedoCorreo', when: (r) => !!r.body && r.lead.some(([k]) => k === 'Para') },
  imessage_send: { asks: 'approvalCard.puedoMensaje', when: (r) => !!r.body && r.lead.some(([k]) => k === 'Para') },
  shell_run: { asks: 'approvalCard.puedoComando', when: (r) => r.run.some(([k]) => k === 'Comando') },
  purchase_authorize: { asks: 'approvalCard.puedoComprar', when: (r) => !!r.limit?.what },
}

/**
 * What a permission asks, as Faro would say it: «¿Puedo enviar este correo?» over the letter, «¿Puedo crear el evento
 * “Cena”?» for the rest, made of its title.
 */
export function asking(a: { tool: string; title: string }, rows: CardRows, money: boolean): string {
  if (money) return t('approvalCard.puedoPagar')
  const known = Object.hasOwn(ASKS, a.tool) ? ASKS[a.tool] : undefined
  return known?.when(rows) ? t(known.asks) : mayI(a.title)
}

/**
 * A title as a question that says it all. One that is not a deed she can be asked for in her language (a name, a verb it
 * cannot place) stays as it came: nothing is made up about what she is about to allow.
 */
export function mayI(title: string): string {
  const it = deed(title)
  return it?.lang === lang ? t('approvalCard.puedo', { hazlo: it.words }) : title
}

/**
 * Characters that are there but cannot be seen (zero-width, direction overrides): in a recipient, a site or a
 * command they can make one thing read as another. They are shown as a visible mark instead of hidden.
 */
export function visible(value: string): string {
  return value.replace(/[\p{Cf}\u2028\u2029]/gu, '\u2423')
}
