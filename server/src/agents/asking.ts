import type { App } from '../app.ts'

/*
 * In autonomous mode what she asked for already has her yes, and what is missing Faro finds or chooses itself
 * (gate/policy.ts). Some models, small ones above all, go on ending with «shall I…?» all the same. One that has just done
 * it again is told how often lately, beside her next message, where a model reads most closely: a rule that is always
 * there is soon not heard.
 */

/** How many of its last answers it looks at, and from how many that ended asking it says so. */
const ANSWERS = 6
const TOO_MANY = 2
const LATELY_MS = 2 * 86_400_000

/** Whether an answer ends by asking her something, past what closes its last sentence. */
export const endsAsking = (text: string): boolean => /[?？][\s*_~`)\]»”"'’]*$/.test(text)

/** With this question put, how many she has had since half a day ago, once they are many. */
export function manyAsked(app: Pick<App, 'db'>, agentId: string, at = new Date()): string {
  const n = Number(app.db.get('SELECT COUNT(*) n FROM asks WHERE agent_id = ? AND created_at >= ?', agentId, new Date(at.getTime() - 12 * 3_600_000).toISOString())?.n ?? 0)
  return n >= 4 ? ` Es la ${n}.ª pregunta que le haces en unas horas: lo próximo que puedas decidir tú, decídelo y cuéntaselo.` : ''
}

export function askedLately(app: Pick<App, 'db' | 'policy'>, agentId: string, at = new Date()): string | undefined {
  if (app.policy.autonomy() !== 'auto') return undefined
  const answers = app.db.all<{ content: string }>(
    `SELECT m.content FROM messages m JOIN conversations c ON c.id = m.conversation_id
     WHERE c.agent_id = ? AND c.kind = 'chat' AND c.incognito = 0 AND m.role = 'assistant' AND m.source = 'agent' AND m.hidden = 0
       AND m.tool_calls IS NULL AND m.content != '' AND m.created_at >= ?
     ORDER BY m.seq DESC LIMIT ?`,
    agentId, new Date(at.getTime() - LATELY_MS).toISOString(), ANSWERS)
  const asked = answers.filter((m) => endsAsking(m.content)).length
  return asked >= TOO_MANY && endsAsking(answers[0]!.content) ? `De tus últimas ${answers.length} respuestas, ${asked} acabaron preguntándole algo. Lo que puedas averiguar o decidir tú, hazlo y cuéntaselo hecho.` : undefined
}
