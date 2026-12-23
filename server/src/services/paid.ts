import type { App } from '../app.ts'
import { say } from '../i18n/index.ts'
import type { LedgerEntry } from './vault.ts'

/** What was paid, as Faro says it to itself («34.90 EUR»); nothing when the page never said how much. */
export const amountOf = (p: Pick<LedgerEntry, 'amountCents' | 'currency'>): string => (p.amountCents > 0 ? `${(p.amountCents / 100).toFixed(2)} ${p.currency}` : '')

/**
 * A payment that went out is a line of her day. What was paid and where rides with the row, so «He hecho» says it in the
 * language she reads now (services/today.ts), and what the shop says of it later is told on that same line.
 */
export function tellPayment(app: Pick<App, 'activity'>, p: LedgerEntry, conversationId: string): void {
  const amount = amountOf(p)
  app.activity.add(p.agentId, 'payment', amount ? say('browserTools.pagoEnviado', { amount, merchant: p.merchant }) : say('browserTools.compraEnviada', { merchant: p.merchant }), {
    ledgerId: p.id,
    status: p.status,
    ...(p.orderNumber ? { orderNumber: p.orderNumber } : {}),
    amountCents: p.amountCents,
    currency: p.currency,
    merchant: p.merchant,
    domain: p.domain,
    conversationId,
  })
}

/** What the shop said of a payment: in her ledger, and in the line of her day that said it was sent. */
export function settlePayment(app: Pick<App, 'activity' | 'vault'>, p: LedgerEntry, conversationId: string, status: 'confirmed' | 'declined', orderNumber?: string): LedgerEntry {
  const ended = app.vault.settle(p.id, status, orderNumber)
  // A card that a page sent by itself as it was filled in was never told as a payment: it is one now.
  if (!app.activity.settlePayment(ended.id, { status, ...(ended.orderNumber ? { orderNumber: ended.orderNumber } : {}) })) tellPayment(app, ended, conversationId)
  return ended
}
