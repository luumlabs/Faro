import type { Db } from '../db.ts'
import { unsay, unsayMatter } from '../memory/told.ts'

/** faro.db, or a copy of it opened to put it right (backup-scrub.ts). */
export type Base = Pick<Db, 'all' | 'get' | 'run'>

/**
 * How each thing that is deleted by itself leaves a base, by its table: faro.db when it is deleted and, right after,
 * the copies that still have it (backups.ts), so a restored one does not bring it back.
 */
export const ERASE = {
  /** Returns the steps of other conversations that say less now. */
  conversations(db: Base, id: string): string[] {
    // Standing instructions remain until she removes them; the deleted chat's quote and references do not. What they
    // carry of her bank data was kept on each when it was said (gate/preferences.ts).
    db.run("UPDATE standing_instructions SET quote = '', conversation_id = NULL, message_id = NULL WHERE conversation_id = ?", id)
    // A payment made from an incognito chat is never told afterwards (services/own-activity.ts): its row keeps that the
    // chat was incognito once the chat is gone.
    db.run('UPDATE ledger SET incognito = 1 WHERE conversation_id = ? AND EXISTS (SELECT 1 FROM conversations WHERE id = ? AND incognito = 1)', id, id)
    const steps = unsay(db, id)
    db.run('DELETE FROM conversations WHERE id = ?', id)
    return steps
  },
  matters(db: Base, id: string) {
    unsayMatter(db, id)
    return db.run('DELETE FROM matters WHERE id = ?', id)
  },
  folders: (db: Base, id: string) => db.run('DELETE FROM folders WHERE id = ?', id),
  tasks: (db: Base, id: string) => db.run('DELETE FROM tasks WHERE id = ?', id),
  standing_instructions: (db: Base, id: string) => db.run('DELETE FROM standing_instructions WHERE id = ?', id),
  rules(db: Base, id: string) {
    // Filled cards may already have charged: retain their reservations in history.
    db.run("UPDATE ledger SET status = CASE WHEN status = 'filled' THEN 'submitted' ELSE 'void' END WHERE rule_id = ? AND status IN ('authorized', 'filled')", id)
    return db.run('DELETE FROM rules WHERE id = ?', id)
  },
  vault_items(db: Base, id: string) {
    db.run('DELETE FROM vault_use WHERE item_id = ?', id)
    return db.run('DELETE FROM vault_items WHERE id = ?', id)
  },
  mcp_servers(db: Base, id: string) {
    db.run('DELETE FROM settings WHERE key IN (?, ?, ?)', `mcp.toolAliases.${id}`, `mcp.money.${id}`, `mcp.bank.${id}`)
    db.run("UPDATE settings SET value = json_remove(value, '$.\"' || ? || '\"') WHERE key = 'mcp.looks'", id)
    return db.run('DELETE FROM mcp_servers WHERE id = ?', id)
  },
  /** A phone is no longer trusted; its row says since when and why. */
  devices: (db: Base, id: string, reason: 'removed' | 'replaced' | 'expired' = 'removed') =>
    db.run('UPDATE devices SET revoked = 1, revoked_at = ?, revoked_reason = ? WHERE id = ? AND revoked = 0', new Date().toISOString(), reason, id),
}

/** An incognito chat that sat unused this long has ended (gate/privacy.ts). */
export const INCOGNITO_IDLE_MS = 12 * 3_600_000

/** One thing deleted: its table and its id. */
export type Erased = [table: keyof typeof ERASE, id: string]
