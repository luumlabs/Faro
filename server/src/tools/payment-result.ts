import { amountOf, settlePayment } from '../services/paid.ts'
import { say } from '../i18n/index.ts'
import { leftToHer, type LedgerEntry } from '../services/vault.ts'
import { plainWords } from './search-passage.ts'
import { defineTool, obj, str, ToolError, type ToolContext } from './types.ts'

/** Older than this, a payment is not the one a shop speaks of now. */
export const LATELY_MS = 48 * 3_600_000

/** Said with the step that pays, where the answer is about to be read. */
export const TELL_HOW_IT_ENDED = 'Pago enviado. Cuando la tienda diga si lo aceptó, apúntalo con payment_result, con su número de pedido si lo da.'

/** A piece of an order number: letters and figures, joined as shops join them, with a figure in it. */
const PIECE = String.raw`(?=[\p{L}\p{N}._/-]*\d)[\p{L}\p{N}]+(?:[._/-][\p{L}\p{N}]+)*`
const ORDER = new RegExp(`${PIECE}(?: ${PIECE})*`, 'u')
const MAX_ORDER = 40

const oneLine = (s: unknown) => String(s ?? '').normalize('NFKC').replace(/\s+/g, ' ')

/** An order number without what the shop writes around it («Pedido n.º 406-1234567-1234567», «#1001»). */
export function orderNumberIn(text: unknown): string | undefined {
  const found = oneLine(text).match(ORDER)?.[0]
  return found && found.length > 1 && found.length <= MAX_ORDER ? found : undefined
}

/** What was read in this conversation since a payment, or she said in it: where its order number has to be. */
function heardSince(ctx: ToolContext, since: string): string {
  return ctx.app.db
    .all<{ content: string }>(
      `SELECT content FROM messages WHERE conversation_id = ? AND created_at >= ?
         AND (role = 'user' OR (role = 'tool' AND tool_name NOT IN ('payment_authorize', 'payment_result')))
       ORDER BY seq DESC LIMIT 60`,
      ctx.conversationId, since)
    .map((m) => oneLine(m.content))
    .join('\n')
}

const placeOf = (p: LedgerEntry) => p.domain ?? p.merchant
const labelOf = (p: LedgerEntry) => [placeOf(p), amountOf(p)].filter(Boolean).join(', ')
/** The words that name a payment, an amount as one of them («34,90 €», «34.90 EUR»). */
const naming = (s: string) => plainWords(s.replace(/(\d)[.,](?=\d\d\b)/g, '$1'))

/**
 * The payment the shop speaks of: the one still without an answer, or the last when all have theirs. Which of several
 * is never guessed: an answer written on another shop's payment would tell her wrong of both.
 */
function spokenOf(ctx: ToolContext, shop: unknown): LedgerEntry {
  const recent = ctx.app.vault.payments(ctx.conversationId, LATELY_MS)
  // One she had the window for may have been sent by her: only the page says so.
  const sent = recent.filter((p) => p.status !== 'authorized' || leftToHer(p))
  if (!recent.length) throw new ToolError('En esta conversación no hay un pago reciente del que apuntar el resultado.')
  if (!sent.length) throw new ToolError('Ese pago está autorizado, pero no lo has enviado: no hay resultado que apuntar. Si la página dice que ya está hecho, no pulses pagar: cuéntaselo a tu persona.')
  const named = sent.filter((p) => {
    const about = naming(`${labelOf(p)} ${p.merchant}`)
    return naming(String(shop ?? '')).every((w) => about.includes(w))
  })
  const waiting = named.filter((p) => p.status === 'submitted' || p.status === 'filled' || p.status === 'authorized')
  if (!named.length || new Set(waiting.map(labelOf)).size > 1) throw new ToolError(`Di en tienda de cuál de estos pagos se trata: ${[...new Set((waiting.length ? waiting : sent).map(labelOf))].join(' · ')}.`)
  return waiting[0] ?? named[0]!
}

/**
 * How a payment ended, as the shop said it. It only writes it down: nothing is paid, given back to her limits or sent
 * again (services/vault.ts settle).
 */
export const paymentResult = defineTool<{ resultado: string; pedido?: string; tienda?: string }>({
  name: 'payment_result',
  group: 'payments',
  description: 'Apunta cómo acabó un pago de esta conversación, cuando la tienda lo diga. Solo lo apunta.',
  parameters: obj(
    {
      resultado: str('Lo que dice la tienda', { enum: ['confirmado', 'rechazado'] }),
      pedido: str('Su número de pedido'),
      tienda: str('Cuál, si hay varios'),
    },
    ['resultado'],
  ),
  describe: () => ({ tool: 'payment_result', category: 'memory', tier: 0, title: say('browserTools.apuntarElPago'), details: {} }),
  async run(a, ctx) {
    const paid = spokenOf(ctx, a.tienda)
    if (a.resultado !== 'confirmado' && a.resultado !== 'rechazado') throw new ToolError('resultado es «confirmado» o «rechazado».')
    const order = a.resultado === 'confirmado' ? orderNumberIn(a.pedido) : undefined
    if (order && !heardSince(ctx, paid.createdAt).toLowerCase().includes(order.toLowerCase())) {
      throw new ToolError(`«${order}» no está en lo que has leído desde el pago. Pon el número que da la tienda, o apunta el resultado sin él.`)
    }
    const ended = settlePayment(ctx.app, paid, ctx.conversationId, a.resultado === 'confirmado' ? 'confirmed' : 'declined', order)
    const amount = amountOf(ended)
    const what = `${amount ? `el pago de ${amount}` : 'la compra'} en ${placeOf(ended)}`
    return {
      content: ended.status === 'confirmed'
        ? `Apuntado: ${what}, confirmado${ended.orderNumber ? `, pedido ${ended.orderNumber}` : ''}.`
        : `Apuntado: la tienda no aceptó ${what}. No lo repitas: cuéntale a tu persona qué dijo la tienda y qué opciones tiene.`,
    }
  },
})
