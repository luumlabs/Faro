import type { App } from '../app.ts'
import { say } from '../i18n/index.ts'
import type { LedgerEntry } from './vault.ts'

/** What was paid, as Faro says it to itself («34.90 EUR»); nothing when the page never said how much. */
export const amountOf = (p: Pick<LedgerEntry, 'amountCents' | 'currency'>): string => (p.amountCents > 0 ? `${(p.amountCents / 100).toFixed(2)} ${p.currency}` : '')

/**
 * A payment that went out is one line of her day. What was paid and where rides with the row, so the Bitácora says it in the
 * language she reads now (services/today.ts), and what is known of it later is told on that same line.
 */
export function tellPayment(app: Pick<App, 'activity'>, p: LedgerEntry, conversationId: string): void {
  const amount = amountOf(p)
  app.activity.payment(p.agentId, amount ? say('browserTools.pagoEnviado', { amount, merchant: p.merchant }) : say('browserTools.compraEnviada', { merchant: p.merchant }), {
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
  tellPayment(app, ended, conversationId)
  return ended
}
