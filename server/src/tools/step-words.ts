import { say, type Key } from '../i18n/index.ts'

/*
 * What a step on a page or in an app says of itself on its card and in the Bitácora, in her language. These words are
 * only for her to read: what a step presses is judged on the element itself (agents/step-guards.ts).
 */

/** What a step lands on, by its name: «Enviar», “Send”. */
export const named = (what: string): string => say('steps.nombrado', { what })

/** «Pulsar «Enviar» en example.com»; without a place, only what is pressed. */
export const pressing = (on: string, place?: string): string => (place ? say('steps.pulsarEn', { on, place }) : say('steps.pulsar', { on }))

const SCROLLS: Record<string, Key> = { up: 'steps.desplazarArriba', down: 'steps.desplazarAbajo', left: 'steps.desplazarIzquierda', right: 'steps.desplazarDerecha' }
export const scrolling = (direction: unknown): string => say(SCROLLS[String(direction)] ?? 'steps.desplazarAbajo')

/** The whole of what is typed: what comes after the 80th character is typed too. Only an absurd size is cut, and it says so. */
export function wholeText(text: unknown): string {
  const t = String(text ?? '')
  return t.length > 20_000 ? `${t.slice(0, 20_000)}${say('steps.yMas', { n: t.length - 20_000 })}` : t
}

/** A step of a batch with what the agent says it is for: she sees that «Enviar» is pressed even if it wrote «Guardar». */
export const withPurpose = (step: string, purpose: string): string => (purpose ? say('steps.para', { step, purpose }) : step)

/** The same step without that purpose (its last one: a name on the page may hold those words too). */
export const withoutPurpose = (line: string): string => line.replace(/ — (?:para|to): (?:(?! — (?:para|to): ).)*$/, '')
