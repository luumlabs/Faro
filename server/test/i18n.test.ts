// Languages on the server (docs/auditoria-ui/06-idiomas.md §9): the catalogs mirror Spanish, what she reads
// follows Ajustes › Tú › Idioma, the agents are told her language, and the safety nets understand English too.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import es from '../src/i18n/es/index.ts'
import en from '../src/i18n/en/index.ts'
import { formatLocale, LANGS, shape, type Msg } from '../../shared/i18n.ts'
import { language, languageLine, languageSection, resolveLanguage, say, sayAll, setLanguage, systemLanguages } from '../src/i18n/index.ts'
import { erasePhraseOk } from '../src/gate/privacy.ts'
import { sensitiveCategory, sensitiveTopics } from '../src/memory/sensitive.ts'

type Catalog = Record<string, Record<string, Msg>>
const CATALOGS = { es, en } as unknown as Record<string, Catalog>
const SPANISH_LEFT = /[¿¡]|\b(que|para|tus|los|las|del|está|más|una|cuando|también|aquí|ningún|ninguna|todavía|ahora|después|desde|hasta|porque)\b/i

test('every language has exactly the keys of Spanish, with the same holes and real plural forms', () => {
  for (const lang of LANGS) {
    assert.deepEqual(Object.keys(CATALOGS[lang]!).sort(), Object.keys(CATALOGS.es!).sort(), `${lang}: namespaces`)
    const cats = new Intl.PluralRules(formatLocale(lang)).resolvedOptions().pluralCategories as string[]
    for (const [ns, msgs] of Object.entries(CATALOGS.es!)) {
      assert.deepEqual(Object.keys(CATALOGS[lang]![ns]!).sort(), Object.keys(msgs).sort(), `${lang}.${ns}`)
      for (const [k, src] of Object.entries(msgs)) {
        const msg = CATALOGS[lang]![ns]![k]!
        assert.equal(shape(msg), shape(src), `${lang}.${ns}.${k}`)
        if (typeof msg !== 'string') for (const c of Object.keys(msg)) assert.ok(cats.includes(c), `${lang}.${ns}.${k}: ${c}`)
      }
    }
  }
})

test('no Spanish left in the English', () => {
  const left: string[] = []
  for (const [ns, msgs] of Object.entries(CATALOGS.en!))
    for (const [k, m] of Object.entries(msgs))
      for (const s of typeof m === 'string' ? [m] : Object.values(m)) if (SPANISH_LEFT.test((s ?? '').replace(/\{\w+(:\w+)?\}/g, '')) || /[áéíóúñ]/i.test(s ?? '')) left.push(`en.${ns}.${k}: «${s}»`)
  assert.deepEqual(left, [])
})

test('no message names the iPhone alone: the app is on the iPad too', () => {
  const alone: string[] = []
  for (const lang of LANGS)
    for (const [ns, msgs] of Object.entries(CATALOGS[lang]!))
      for (const [k, m] of Object.entries(msgs))
        for (const s of typeof m === 'string' ? [m] : Object.values(m)) if (/iPhone/i.test(s ?? '') && !/iPad/.test(s ?? '')) alone.push(`${lang}.${ns}.${k}: «${s}»`)
  assert.deepEqual(alone, [])
})

test('the desktop supplies the language order and region even when the shell disagrees', () => {
  const env = { FARO_TOKENS_VIA_IPC: '1', FARO_SYSTEM_LANGUAGES: 'en-ES, es-ES', FARO_SYSTEM_LOCALE: 'es-ES-u-hc-h23', LANG: 'es_CL.UTF-8' }
  assert.deepEqual(resolveLanguage('auto', env), { choice: 'auto', lang: 'en', locale: 'en-ES-u-hc-h23' })
  assert.deepEqual(resolveLanguage('es', env), { choice: 'es', lang: 'es', locale: 'es-ES-u-hc-h23' })
  assert.equal(resolveLanguage('fr', env).choice, 'auto')
  assert.deepEqual(resolveLanguage('auto', { ...env, FARO_SYSTEM_LANGUAGES: '', FARO_SYSTEM_LOCALE: '', LANG: 'en_CA' }),
    { choice: 'auto', lang: 'es', locale: 'es-ES' })
})

test('standalone launches use gettext language order and the separate time locale', () => {
  const env = { LANGUAGE: 'fr:en.UTF-8@custom:es', LC_MESSAGES: 'es_AR.UTF-8', LC_TIME: 'fr_CA.UTF-8', LANG: 'en_GB' }
  assert.deepEqual(systemLanguages(env), ['fr', 'en', 'es', 'es_AR'])
  assert.deepEqual(resolveLanguage('auto', env), { choice: 'auto', lang: 'en', locale: 'en-CA' })
  assert.deepEqual(resolveLanguage('auto', { ...env, FARO_SYSTEM_LANGUAGES: '', FARO_SYSTEM_LOCALE: '' }),
    { choice: 'auto', lang: 'en', locale: 'en-CA' })
  assert.equal(resolveLanguage('auto', { ...env, LANGUAGE: '' }).lang, 'es')
  assert.deepEqual(resolveLanguage('auto', { ...env, LANGUAGE: '', LC_ALL: 'en_AU.UTF-8' }),
    { choice: 'auto', lang: 'en', locale: 'en-AU' })
  for (const LC_ALL of ['C', 'C.UTF-8', 'POSIX']) {
    assert.deepEqual(resolveLanguage('auto', { ...env, LC_ALL }), { choice: 'auto', lang: 'es', locale: 'es-ES' })
  }
})

test('a Mac without a shell locale reads AppleLanguages in order', () => {
  const readMac = () => '(\n    "fr-CA",\n    "en-GB",\n    es\n)'
  assert.deepEqual(systemLanguages({}, 'darwin', readMac), ['fr-CA', 'en-GB', 'es'])
  assert.deepEqual(systemLanguages({ LANG: 'es_MX.UTF-8' }, 'darwin', readMac), ['es_MX'])
  assert.deepEqual(systemLanguages({}, 'darwin', () => { throw new Error('missing preference') }), [])
  assert.deepEqual(systemLanguages({}, 'linux', readMac), [])
})

test('a generated launchd plist carries the terminal locale into the service', {
  skip: process.platform !== 'darwin' || process.getuid?.() === 0,
}, t => {
  const root = mkdtempSync(join(tmpdir(), 'faro-plist-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'bin'))
  writeFileSync(join(root, 'bin/faro-server'), '', { mode: 0o755 })
  const locale = { LANG: 'en_GB.UTF-8', LC_MESSAGES: 'es_MX', LANGUAGE: 'fr:en', LC_TIME: 'fr_CA', LC_ALL: 'en_AU' }
  const entry = join(root, 'server/dist/faro-server.js')
  const module = new URL('../src/headless/launchd.ts', import.meta.url).href
  const plist = execFileSync(process.execPath, ['--input-type=module', '-e',
    `import { launchdPlist } from ${JSON.stringify(module)}; process.stdout.write(launchdPlist(false))`, entry], {
    env: { HOME: root, FARO_DATA_DIR: join(root, 'data'), ...locale },
  })
  const job = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', '-'], { input: plist, encoding: 'utf8' }))
  for (const [key, value] of Object.entries(locale)) assert.equal(job.EnvironmentVariables[key], value)
})

test('say(): what she reads follows the setting', () => {
  try {
    setLanguage('en')
    assert.equal(say('budget.topeDeGastoAlcanzado'), 'Spending cap reached')
    assert.equal(say('attention.later'), 'Later')
    setLanguage('es')
    assert.equal(say('budget.topeDeGastoAlcanzado'), 'Tope de gasto alcanzado')
    assert.deepEqual(sayAll('attention.later').sort(), ['Later', 'Más tarde'])
  } finally {
    setLanguage('auto')
  }
})

test('erasing everything: the phrase of her language and the Spanish one both confirm (ID-A3)', () => {
  try {
    setLanguage('en')
    assert.equal(erasePhraseOk('erase everything'), true)
    assert.equal(erasePhraseOk('  Erase Everything '), true)
    assert.equal(erasePhraseOk('borrar todo'), true)
    assert.equal(erasePhraseOk('erase'), false)
    setLanguage('es')
    assert.equal(erasePhraseOk('borrar todo'), true)
  } finally {
    setLanguage('auto')
  }
})

test('the sensitive-topic net understands English too, with the same precision (ID-A4)', () => {
  assert.equal(sensitiveCategory('she takes sertraline every morning'), 'salud')
  assert.equal(sensitiveCategory('has a mortgage on the flat'), 'dinero')
  assert.equal(sensitiveCategory('is getting divorced'), 'familia')
  assert.equal(sensitiveCategory('he voted for the green party'), 'creencias')
  assert.equal(sensitiveCategory('her brother was arrested last year'), 'legal')
  assert.equal(sensitiveCategory('she works as a nurse'), undefined)
  assert.equal(sensitiveCategory('her brother is a lawyer'), undefined)
  assert.equal(sensitiveCategory('the return policy of the store'), undefined)
  assert.equal(sensitiveCategory('toma sertralina'), 'salud', 'the Spanish net is still there')
  assert.deepEqual(sensitiveTopics('she has diabetes and a mortgage').sort(), ['dinero', 'salud'])
})

test('agents are told her language: the «# Idioma» section and the line for background work (ID-A2)', async () => {
  try {
    setLanguage('en')
    assert.match(languageSection(), /^# Idioma\nEn el chat manda el idioma de la persona/)
    assert.match(languageSection(), /último mensaje humano/)
    assert.match(languageSection(), /interfaz es inglés \(English\)/)
    assert.doesNotMatch(languageSection(), /Escribe en inglés.*todo/)
    assert.match(languageLine(), /inglés/)
    setLanguage('es')
    assert.match(languageSection(), /interfaz es español/)
    assert.match(languageSection(), /si pide uno explícitamente, úsalo/)
  } finally {
    setLanguage('auto')
  }
  const { App } = await import('../src/app.ts')
  const { systemPrompt } = await import('../src/agents/prompt.ts')
  const dir = mkdtempSync(join(tmpdir(), 'faro-i18n-'))
  const app = new App({ dataDir: dir })
  try {
    const agent = app.agents.create({ template: 'main', role: 'main', provider: 'deepseek', model: 'm', reasoning: 'off' })
    app.db.setSetting('ui.language', 'en')
    setLanguage('en')
    const prompt = systemPrompt(app, agent, [])
    assert.match(prompt, /# Idioma\nEn el chat manda el idioma de la persona/)
    assert.match(prompt, /interfaz es inglés/)
    assert.doesNotMatch(prompt, /por defecto, español/)
    // A new agent from a template gets its name and line in her language; an existing one keeps its own.
    const research = app.agents.create({ template: 'research', provider: 'deepseek', model: 'm', reasoning: 'off' })
    assert.equal(research.name, 'Research')
    assert.equal(research.tagline, 'Researches and summarizes')
    assert.equal(app.agents.get(agent.id)?.name, 'Faro')
  } finally {
    setLanguage('auto')
    app.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('«Más tarde» is Faro\'s in every language: an agent cannot add it as an option, in Spanish or in English', async () => {
  const { App } = await import('../src/app.ts')
  const { createAsk } = await import('../src/services/attention.ts')
  const dir = mkdtempSync(join(tmpdir(), 'faro-i18n-'))
  const app = new App({ dataDir: dir })
  try {
    const agent = app.agents.create({ template: 'main', role: 'main', provider: 'deepseek', model: 'm', reasoning: 'off' })
    const conv = app.conversations.current(agent.id)
    const ask = (label: string) => () =>
      createAsk(app, { agentId: agent.id, originConversationId: conv.id, conversationId: conv.id, question: '¿Lo hago?', options: [{ etiqueta: 'Sí', entonces: 'hazlo' }, { etiqueta: label, entonces: 'espera' }], tainted: false, origin: 'chat', foreground: false })
    assert.throws(ask('Más tarde'), /lo añade Faro/)
    assert.throws(ask('Later'), /lo añade Faro/)
  } finally {
    app.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('dates for the model are written in her locale', async () => {
  const { localNow } = await import('../src/util.ts')
  try {
    setLanguage('en')
    assert.match(localNow(), /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),/)
    setLanguage('es')
    assert.match(localNow(), /^(lunes|martes|miércoles|jueves|viernes|sábado|domingo),/)
  } finally {
    setLanguage('auto')
  }
  assert.equal(language().lang, 'es')
})
