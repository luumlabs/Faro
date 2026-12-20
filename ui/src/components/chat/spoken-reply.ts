import { guardOf } from '../private-input.ts'
import { arrange, group, NOTE_TOOLS, readTurn, type ChatMessage, type Reading } from './turn.ts'

/**
 * Automatic playback belongs to one spoken instruction. In particular, the end of a run
 * can precede the start of a queued correction. Never borrow an earlier turn's answer
 * or read a progress note aloud as the result of a stopped or failed operation.
 */
export function spokenReply(list: ChatMessage[], id: string, requestId: string): Reading | 'waiting' | undefined {
  const owner = list.findLast(m => m.role === 'user' && m.requestId === requestId && m.conversationId === id)
  if (!owner || owner.failed || owner.hidden) return
  if (owner.pending || owner.queued) return 'waiting'
  const { settled, waiting } = arrange(list)
  if (waiting.some(m => !m.failed)) return
  const turns = group(settled)
  const question = turns.at(-2)
  const reply = turns.at(-1)
  if (question?.kind !== 'user' || question.messages[0] !== owner || reply?.kind !== 'agent') return
  const messages = reply.stretches?.at(-1)?.messages
  if (!messages?.length || messages.some(m => m.conversationId !== id || ['stop', 'stopped', 'interrupted', 'paused', 'error'].includes(m.source))) return
  const reading = readTurn(messages)
  // The visual transcript can fall back to the words before a tool call. Speech needs a final answer.
  if (!reading.answer.trim() || guardOf(reading.answer)) return
  if (messages.some(m => reading.answerIds.includes(m.id) && (m.source !== 'agent' || m.toolCalls?.some(c => !NOTE_TOOLS.has(c.name))))) return
  return reading
}
