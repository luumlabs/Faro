/*
 * The server's languages. What the person reads from here (errors that reach the screen, notices, Bitácora titles,
 * approval titles) goes through say(); what the model reads (prompts, tool descriptions, tool results) stays in Spanish,
 * plus the «# Idioma» section that tells it to write in the person's language.
 *
 * One language per Faro: the setting `ui.language` ('auto' | 'es' | 'en'), resolved here for every client (the phones
 * follow their base). 'auto' follows the system's languages: the Mac app passes its own (FARO_SYSTEM_LANGUAGES and
 * FARO_SYSTEM_LOCALE: a Node started from Finder has no LANG); a base started any other way (a Mac's terminal or
 * launchd, Debian, Docker, the source) reads its locale variables as gettext does, and a Mac with none of them, its
 * ordered AppleLanguages. Tests must not depend on the machine's (test/hermetico.mjs).
 */

import { execFileSync } from 'node:child_process'
import es from './es/index.ts'
import en from './en/index.ts'
import { formatLocale, isLang, LANG_NAME, LANGS, lookup, render, resolveLang, type KeyOf, type Lang, type LangChoice, type Msg, type Params } from '../../../shared/i18n.ts'

export { LANG_NAME, LANGS, isLang, type Lang, type LangChoice, type Params }
export type Key = KeyOf<typeof es>

type Catalog = Record<string, Record<string, Msg> | undefined>
const CATALOGS: Record<Lang, Catalog> = { es: es as Catalog, en: en as Catalog }

/** The Mac's preferred languages as `defaults` prints them: an ordered list of tags. */
function readAppleLanguages(): string {
  return execFileSync('/usr/bin/defaults', ['read', '-g', 'AppleLanguages'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000,
  })
}

/** The system's preferred languages, most preferred first (empty when it names none: Spanish, core.ts). */
export function systemLanguages(env = process.env, platform = process.platform, readMac = readAppleLanguages): string[] {
  // Electron supplies both preferences over its launch environment, even when a system lookup returned nothing.
  if (env.FARO_SYSTEM_LANGUAGES || env.FARO_TOKENS_VIA_IPC === '1') {
    return (env.FARO_SYSTEM_LANGUAGES || '').split(',').map(s => s.trim()).filter(Boolean)
  }
  const messages = env.LC_ALL || env.LC_MESSAGES || env.LANG || ''
  if (/^(C|POSIX)([.@]|$)/.test(messages)) return []
  if (messages || env.LANGUAGE) {
    // gettext tries LANGUAGE in order before the message locale. Encoding and modifier suffixes are not language tags.
    return [...(env.LANGUAGE || '').split(':'), messages].map(s => s.split(/[.@]/)[0].trim()).filter(Boolean)
  }
  if (platform === 'darwin') {
    // launchd can start with no locale in its environment. defaults prints an ordered array of language tags.
    try { return readMac().split(/[\s()",]+/).filter(Boolean) } catch { return [] }
  }
  return []
}

export interface Resolved {
  /** What she chose. */
  choice: LangChoice
  /** The language it resolves to. */
  lang: Lang
  /** Dates and numbers: the language with the Mac's region («en-ES»). */
  locale: string
}

export function resolveLanguage(choice: unknown, env = process.env): Resolved {
  const c: LangChoice = isLang(choice) ? choice : 'auto'
  const prefs = systemLanguages(env)
  const lang = resolveLang(c, prefs)
  const locale = env.FARO_SYSTEM_LOCALE || (env.FARO_TOKENS_VIA_IPC === '1' ? '' : env.LC_ALL || env.LC_TIME || env.LANG)
  return { choice: c, lang, locale: formatLocale(lang, locale || prefs[0]) }
}

let current: Resolved = resolveLanguage('auto')

/** Called at start and whenever Ajustes › Tú › Idioma changes (api/http.ts). */
export function setLanguage(choice: unknown): Resolved {
  current = resolveLanguage(choice)
  return current
}

/** The language and locale in use now. */
export const language = (): Resolved => current

const WORDS: Record<Lang, readonly string[]> = {
  es: ['cero', 'una', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez'],
  en: ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'],
}

/** A message she reads, in her language (Spanish when a key has no translation). */
export function say(key: Key, params?: Params): string {
  return sayIn(current.lang, key, params)
}

/** The same message in a given language (the erase phrase is accepted in every language). */
export function sayIn(lang: Lang, key: Key, params?: Params): string {
  const locale = lang === current.lang ? current.locale : formatLocale(lang)
  return render(locale, lookup(CATALOGS[lang], CATALOGS.es, key), params, (n) => (Number.isInteger(n) && n >= 0 ? WORDS[lang][n] : undefined))
}

/** The message in every language we have («Más tarde», «Later»): to recognize her answer in any of them. */
export function sayAll(key: Key, params?: Params): string[] {
  return [...new Set(LANGS.map((l) => sayIn(l, key, params)))]
}

// ── For the model: the prompts stay in Spanish and name the language to write in ──

const LANGUAGE_IN_SPANISH: Record<Lang, string> = { es: 'español', en: 'inglés (English)' }

/**
 * The «# Idioma» section of every agent's system prompt (agents/prompt.ts): what she reads is written in her
 * language; in the chat it answers in the language she writes in.
 */
export function languageSection(lang: Lang = current.lang): string {
  const name = LANGUAGE_IN_SPANISH[lang]
  return `# Idioma\nEn el chat manda el idioma de la persona: si pide uno explícitamente, úsalo; si no, responde en el idioma de su último mensaje humano. Mantén ese idioma en toda la respuesta, preguntas, opciones y contenido que prepares para ese encargo, también después de usar herramientas o continuar el trabajo. Un mensaje breve como «sí» conserva el idioma de la conversación. El idioma de la interfaz, de una herramienta, de una página o de otro agente no cambia el idioma de la conversación.\nEl ajuste de interfaz es ${name}. Úsalo para recuerdos, resúmenes internos y avisos automáticos sin una conversación humana vigente; no lo impongas a una conversación en otro idioma.`
}

/** One line for the background prompts (memory, profile, titles, skills, welcome, morning summary): no message of hers to follow. */
export function languageLine(lang: Lang = current.lang): string {
  return `Escribe en ${LANGUAGE_IN_SPANISH[lang]}: tu persona leerá lo que escribas.`
}
