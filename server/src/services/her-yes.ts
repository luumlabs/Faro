import { gist } from '../memory/roots.ts'

const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '')

/** A yes to what she was asked. */
const YES_START = /^\W*(si+|sip|vale|ok+|okay|okey|dale|va|venga|claro|perfecto|adelante|hazlo|mandalo|mandala|envialo|enviala|publicalo|borralo|compralo|pagalo|esta bien|ta bien|de acuerdo|listo|bien|genial|me gusta|yes|yep|yeah|sure|go ahead|send it|do it|looks good|lgtm)\b/
const YES_INSIDE = /\b(mandalo|mandala|mandaselo|envialo|enviala|enviaselo|publicalo|borralo|compralo|pagalo|hazlo|puedes (mandarlo|enviarlo|publicarlo|borrarlo|comprarlo|pagarlo|hacerlo)|send it|go ahead|do it)\b/
/** …unless she starts with no, or asks for a change first. */
const NOT_YET = /^\W*(no|todavia no|aun no|espera|para)\b|\b(cambia\w*|corrige\w*|quita\w*|modifica\w*|ponle|pon |agrega\w*|anade\w*|reescrib\w*|mejor (di|pon|escribe)|change|fix|edit|add|remove|rewrite|wait|hold on)\b/
/** …or says no anywhere in it («claro que no», «vale, no lo conectes»), or asks something («ok, ¿y el resumen?»). */
const NO_INSIDE = /\b(no|nunca|tampoco|not|don'?t|never|nope)\b|[?¿]/
/** A «no» that is a yes: «no hay problema», «¿por qué no?», «cómo no». */
const NO_THAT_IS_YES = /\bno (hay|tengo|veo) (ningun )?(problema|inconveniente)\b|\bno problem\b|\bwhy not\b|¿?\b(por que|como) no\b\??/g

/** Whether her reply is a plain yes: a yes, and no change asked for. A doubtful one is not: she is asked again. */
export function saysYes(text: string): boolean {
  const p = plain(String(text ?? '')).trim()
  if (!p || p.length > 400 || NOT_YET.test(p) || NO_INSIDE.test(p.replace(NO_THAT_IS_YES, ' '))) return false
  return YES_START.test(p) || YES_INSIDE.test(p)
}

/** Words of a yes that are about nothing (the rest of them, memory/roots.ts leaves out by itself). */
const JUST_YES = /\b(sip|okey|dale|claro|perfecto|adelante|hazlo|listo|genial|supuesto|correcto|exacto|yep|yeah|sure|go|ahead|good|lgtm|course)\b/g

/** What her reply is about, besides saying yes: nothing in «sí, claro», something in «sí, mándalo». */
export const besidesYes = (text: string): string[] => gist(plain(text).replace(JUST_YES, ' '))

/** A plain no, and nothing else. */
export const saysNo = (text: string): boolean => /^\W*(?:no+|nop|nope|mejor no|que no|claro que no|ahora no|no thanks|no,? gracias)\W*$/.test(plain(String(text ?? '')).trim())
