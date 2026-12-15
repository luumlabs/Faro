import type { Message } from '../agents/conversations.ts'
import { herWord } from '../../../shared/her-words.ts'
import { asksAuthenticationAnswer, authenticationAnswerRanges } from './authentication.ts'
import { detectSecret } from './memory.ts'
import { credentialIn } from '../skills/guard.ts'

export function isPrivateEpisodeText(text: string): boolean {
  return /\b(?:pass(?:word|code)|contraseñas?|otp|totp|pin|autenticaci[oó]n|authentication|security question|recovery (?:code|question)|pregunta de seguridad|c[oó]digo de (?:verificaci[oó]n|acceso|recuperaci[oó]n))\b/iu.test(text)
    || asksAuthenticationAnswer(text) || authenticationAnswerRanges(text).length > 0 || !!detectSecret(text) || !!credentialIn(text)
}

export function isPersonalEpisodeTurn(role: string, source: string, content: string): boolean {
  const personal = role === 'user' ? herWord({ role, source }) : role === 'assistant' && source === 'agent'
  return personal && content.length <= 8000 && !isPrivateEpisodeText(content)
}

/** Reflection already holds both of these windows. Mark privacy at origin so upkeep never reopens their messages. */
export function plainEpisodeSource(original: Message[], reflected: Message[]): boolean {
  if (!original.length || original.length > 48 || original.length !== reflected.length) return false
  return original.every((m, i) => m.seq === reflected[i]!.seq && m.content === reflected[i]!.content
    && !m.hidden && !m.toolCalls?.length && !m.images?.length && !m.files?.length && !m.meta?.taintedOrder
    && isPersonalEpisodeTurn(m.role, m.source, m.content))
}
