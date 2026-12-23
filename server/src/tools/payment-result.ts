import { amountOf, settlePayment } from '../services/paid.ts'
import { say } from '../i18n/index.ts'
import { defineTool, obj, str, ToolError, type ToolContext } from './types.ts'

/** Older than this, a payment is not the one a shop speaks of now. */
const LATELY_MS = 48 * 3_600_000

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

/**
 * How a payment ended, as the shop said it. It only writes it down: nothing is paid, given back to her limits or sent
 * again (services/vault.ts settle).
 */
export const paymentResult = defineTool<{ resultado: string; pedido?: string }>({
  name: 'payment_result',
  group: 'payments',
  description: 'Apunta cómo acabó el último pago de esta conversación, cuando la tienda lo diga. Solo lo apunta.',
  parameters: obj(
    {
      resultado: str('Lo que dice la tienda', { enum: ['confirmado', 'rechazado'] }),
      pedido: str('Su número de pedido'),
    },
    ['resultado'],
  ),
  describe: () => ({ tool: 'payment_result', category: 'memory', tier: 0, title: say('browserTools.apuntarElPago'), details: {} }),
  async run(a, ctx) {
    const paid = ctx.app.vault.lastPayment(ctx.conversationId)
    if (!paid || Date.now() - Date.parse(paid.createdAt) > LATELY_MS) throw new ToolError('En esta conversación no hay un pago reciente del que apuntar el resultado.')
    if (paid.status === 'authorized') throw new ToolError('Ese pago está autorizado, pero no se ha enviado. No hay resultado que apuntar hasta que pulses pagar.')
    if (a.resultado !== 'confirmado' && a.resultado !== 'rechazado') throw new ToolError('resultado es «confirmado» o «rechazado».')
    const order = a.resultado === 'confirmado' ? orderNumberIn(a.pedido) : undefined
    if (order && !heardSince(ctx, paid.createdAt).toLowerCase().includes(order.toLowerCase())) {
      throw new ToolError(`«${order}» no está en lo que has leído desde el pago. Pon el número que da la tienda, o apunta el resultado sin él.`)
    }
    const ended = settlePayment(ctx.app, paid, ctx.conversationId, a.resultado === 'confirmado' ? 'confirmed' : 'declined', order)
    const amount = amountOf(ended)
    const what = `${amount ? `el pago de ${amount}` : 'la compra'} en ${ended.domain ?? ended.merchant}`
    return {
      content: ended.status === 'confirmed'
        ? `Apuntado: ${what}, confirmado${ended.orderNumber ? `, pedido ${ended.orderNumber}` : ''}.`
        : `Apuntado: la tienda no aceptó ${what}. No lo repitas: cuéntale a tu persona qué dijo la tienda y qué opciones tiene.`,
    }
  },
})
