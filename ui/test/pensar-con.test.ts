import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chipBars, effortScale, litModel, openPlace, shortModelName, thinkFace, thinkPlaces } from '../src/components/chat/think-with.ts'
import { closeThinkWith, hostThinkSheet, openThinkWith, thinkAsk, watchThinkAsk } from '../src/components/chat/think-open.ts'
import { t as text } from '../src/i18n/index.ts'

/*
 * What Faro thinks with and how much, chosen from the field she writes in (components/chat/think-with.ts,
 * components/chat/think-open.ts):
 *  - the places offered are only those she can think with right now: the Mac's programs that have a model loaded and
 *    the cloud services that are connected, the one in use first;
 *  - how much the model thinks is a scale of bars, one per level it really takes, inked up to the level in force;
 *    a model that gives no choice has no scale;
 *  - the button says the model's short name and draws three bars; with no model it is the plug, and with a service
 *    that is no longer connected it says so;
 *  - the sheet is only asked for while a chat is on screen to draw it.
 * Invented models and services only.
 */

const provider = (id: string, label: string, over: Record<string, unknown> = {}) => ({ id, label, auth: 'api-key', experimental: false, configured: true, enabled: true, ...over })
const LOCAL = provider('local', 'Modelo local', { auth: 'none' })
const DEEPSEEK = provider('deepseek', 'DeepSeek')
const OPENAI = provider('openai', 'OpenAI')
const OFF = provider('xai', 'xAI', { configured: false, enabled: false })
const TRIAL = provider('commandcode', 'Command Code', { experimental: true, configured: false, enabled: false })
const CATALOG = {
  servers: [
    { id: 'splash', label: 'Splash', models: ['acme/Ejemplo-7B-GGUF:Q4_K_M', 'acme/Nube-Pequena-3B-GGUF:Q8_0'] },
    { id: 'ollama', label: 'Ollama', models: [] },
    { id: 'lmstudio', label: 'LM Studio', models: ['ejemplo:7b'] },
  ],
  configuredServer: 'splash',
}

test('the places: the Mac’s programs with a model loaded and the cloud services that are connected, the one in use first', () => {
  const all = [LOCAL, DEEPSEEK, OPENAI, OFF, TRIAL]
  const onMac = thinkPlaces({ provider: 'local', model: 'acme/Ejemplo-7B-GGUF:Q4_K_M' }, all, CATALOG)
  assert.deepEqual(
    onMac.map((p) => [p.key, p.label, p.local, p.inUse]),
    [
      ['local:splash', 'Splash', true, true],
      ['local:lmstudio', 'LM Studio', true, false],
      ['deepseek', 'DeepSeek', false, false],
      ['openai', 'OpenAI', false, false],
    ],
    'a program with nothing loaded, a service that is off and an experimental one never connected are not places',
  )
  assert.deepEqual(onMac[0]!.models?.map((m) => [m.id, m.label]), [['acme/Ejemplo-7B-GGUF:Q4_K_M', 'Ejemplo 7B'], ['acme/Nube-Pequena-3B-GGUF:Q8_0', 'Nube Pequena 3B']], 'a Mac program comes with its models, by their readable names')
  assert.equal(onMac[2]!.models, undefined, 'a cloud service’s are read when it is opened')
  const named = thinkPlaces({ provider: 'local', model: 'ejemplo:7b' }, all, { ...CATALOG, servers: [{ ...CATALOG.servers[2]!, names: { 'ejemplo:7b': 'Otro Ejemplo 30B' } }] })
  assert.deepEqual(named[0]!.models?.map((m) => [m.id, m.label]), [['ejemplo:7b', 'Otro Ejemplo 30B']], 'or by what the program calls them')

  const inCloud = thinkPlaces({ provider: 'openai', model: 'gpt-5.6' }, all, CATALOG)
  assert.deepEqual(inCloud.map((p) => p.key), ['openai', 'local:splash', 'local:lmstudio', 'deepseek'], 'the one in use goes first')
  assert.deepEqual(inCloud.filter((p) => p.inUse).map((p) => p.key), ['openai'], 'the Mac’s program is not in use while a cloud model is')

  // No catalog (not read yet, or the Linux client, which is not offered the Mac's programs): the cloud alone.
  assert.deepEqual(thinkPlaces({ provider: 'deepseek', model: 'deepseek-flash' }, all).map((p) => p.key), ['deepseek', 'openai'])
  // The service in use was disconnected: it is not a place to think with any more.
  assert.deepEqual(thinkPlaces({ provider: 'xai', model: 'grok-4' }, all, CATALOG).filter((p) => p.inUse), [])
  assert.deepEqual(thinkPlaces(undefined, [], null), [])
})

test('the open place is the one she chose while it is there, else the one in use, else the first; only the place in use lights a model', () => {
  const main = { provider: 'deepseek', model: 'deepseek-flash' }
  const places = thinkPlaces(main, [LOCAL, DEEPSEEK, OPENAI], CATALOG)
  assert.equal(openPlace(places, undefined)?.key, 'deepseek')
  assert.equal(openPlace(places, 'local:splash')?.key, 'local:splash')
  assert.equal(openPlace(places, 'gone')?.key, 'deepseek', 'a place that left goes back to the one in use')
  assert.equal(openPlace(thinkPlaces({ provider: 'xai', model: 'grok-4' }, [LOCAL, DEEPSEEK, OFF], CATALOG), undefined)?.key, 'local:splash', 'none in use: the first')
  assert.equal(openPlace([], undefined), undefined)
  assert.equal(litModel(places.find((p) => p.key === 'deepseek')!, main), 'deepseek-flash')
  // A model of the same name in another place is not the one in use.
  assert.equal(litModel(places.find((p) => p.key === 'openai')!, main), undefined)
  assert.equal(litModel(places.find((p) => p.key === 'local:splash')!, main), undefined)
  // A model the Mac's program lists once, chosen by its other name: the row it is listed as lights up.
  const twice = { servers: [{ id: 'splash', label: 'Splash', models: ['qwen4-oq4e'], aliases: { 'acme/Qwen4-OQ4E-Build-4bit': 'qwen4-oq4e' } }], configuredServer: 'splash' }
  const chosen = { provider: 'local', model: 'acme/Qwen4-OQ4E-Build-4bit' }
  const splash = thinkPlaces(chosen, [LOCAL], twice).find((p) => p.key === 'local:splash')!
  assert.deepEqual(splash.models?.map((m) => m.id), ['qwen4-oq4e'])
  assert.equal(litModel(splash, chosen), 'qwen4-oq4e')
  assert.equal(litModel(splash, { provider: 'local', model: 'qwen4-oq4e' }), 'qwen4-oq4e')
  assert.equal(litModel(splash, { provider: 'local', model: 'constructor' }), 'constructor', 'an inherited property is not another name')
})

test('how much it thinks: one bar per level the model takes, from a dot for nothing to its most, inked up to the level in force', () => {
  // Four levels (nothing, low, high, max), and automatic comes to «high» for this model.
  const auto = effortScale('deepseek', 'deepseek-flash', 'auto')!
  assert.deepEqual(auto.steps.map((s) => s.value), ['off', 'low', 'high', 'max'])
  assert.deepEqual(auto.steps.map((s) => s.label), [text('ajustes.esfuerzoNada'), text('ajustes.esfuerzoPoco'), text('ajustes.esfuerzoMucho'), text('ajustes.esfuerzoMaximo')])
  assert.deepEqual(auto.steps.map((s) => Number(s.height.toFixed(3))), [0, 0.333, 0.667, 1], '«nothing» is a dot; the others rise to the model’s most')
  assert.deepEqual([auto.chosen, auto.now], ['auto', 'high'])
  assert.deepEqual(auto.steps.map((s) => s.lit), [true, true, true, false])
  assert.equal(auto.auto, text('ajustes.esfuerzoAuto', { level: text('ajustes.esfuerzoMucho').toLowerCase() }))
  assert.equal(auto.word, auto.auto, 'what is in force, in words')

  const low = effortScale('deepseek', 'deepseek-flash', 'low')!
  assert.deepEqual([low.chosen, low.now, low.word], ['low', 'low', text('ajustes.esfuerzoPoco')])
  assert.deepEqual(low.steps.map((s) => s.lit), [true, true, false, false])
  const none = effortScale('deepseek', 'deepseek-flash', 'off')!
  assert.deepEqual(none.steps.map((s) => s.lit), [true, false, false, false], 'nothing: only the dot')

  // A level this model does not take (chosen for another one) shows the one it is sent instead, as in Ajustes.
  const other = effortScale('deepseek', 'deepseek-flash', 'medium')!
  assert.deepEqual([other.chosen, other.now], ['low', 'low'])
  // What its service says of a model goes before what its id suggests.
  const told = effortScale('venice', 'ejemplo-grande', 'auto', { id: 'ejemplo-grande', reasoningLevels: ['low', 'medium', 'high'], reasoningDefault: 'low' })!
  assert.deepEqual(told.steps.map((s) => [s.value, Number(s.height.toFixed(3)), s.lit]), [['low', 0.333, true], ['medium', 0.667, false], ['high', 1, false]])
  assert.equal(told.now, 'low')

  // No choice (a model that does not think, or thinks one way only): no scale at all.
  assert.equal(effortScale('venice', 'ejemplo-grande', 'auto'), null)
  assert.equal(effortScale('deepseek', 'deepseek-reasoner', 'auto'), null)
  assert.equal(effortScale('local', 'acme/Ejemplo-7B-GGUF:Q4_K_M', 'high'), null)
})

test('the button’s three bars follow the scale: none for nothing, all for the most, softer when Faro chooses by itself', () => {
  const bars = (provider: string, model: string, wanted: string) => chipBars(effortScale(provider, model, wanted))
  assert.deepEqual(bars('deepseek', 'deepseek-flash', 'off'), { lit: 0, auto: false })
  assert.deepEqual(bars('deepseek', 'deepseek-flash', 'low'), { lit: 1, auto: false })
  assert.deepEqual(bars('deepseek', 'deepseek-flash', 'high'), { lit: 2, auto: false })
  assert.deepEqual(bars('deepseek', 'deepseek-flash', 'max'), { lit: 3, auto: false })
  assert.deepEqual(bars('deepseek', 'deepseek-flash', 'auto'), { lit: 2, auto: true })
  // Six levels on three bars: the lowest that thinks still shows one bar, the highest all three.
  assert.deepEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'].map((level) => bars('openai', 'gpt-5.6', level)?.lit), [0, 1, 1, 2, 2, 3])
  assert.equal(chipBars(null), null)
  assert.equal(bars('local', 'acme/Ejemplo-7B-GGUF:Q4_K_M', 'auto'), null)
})

test('a model’s short name: a local one as its id reads, a cloud one by its service’s name for it or its id without the publisher', () => {
  assert.equal(shortModelName('local', 'acme/Ejemplo-7B-GGUF:Q4_K_M'), 'Ejemplo 7B')
  assert.equal(shortModelName('deepseek', 'deepseek-flash', 'DeepSeek Flash'), 'DeepSeek Flash')
  assert.equal(shortModelName('deepseek', 'deepseek-flash'), 'deepseek-flash')
  assert.equal(shortModelName('deepseek', 'deepseek-flash', 'deepseek-flash'), 'deepseek-flash')
  assert.equal(shortModelName('openrouter', 'acme/ejemplo-04'), 'ejemplo-04')
  assert.equal(shortModelName('openrouter', 'acme/'), 'acme/', 'never an empty name')
})

test('the button’s face: the model’s drawing and name, its bars, and all of it in words', () => {
  const all = [LOCAL, DEEPSEEK, OPENAI, OFF]
  const cloud = thinkFace({ provider: 'deepseek', model: 'deepseek-flash', reasoning: 'max' }, all, { id: 'deepseek-flash', label: 'DeepSeek Flash' })
  assert.deepEqual(cloud.mark, { kind: 'brand', id: 'deepseek' })
  assert.deepEqual([cloud.name, cloud.trouble], ['DeepSeek Flash', false])
  assert.deepEqual(cloud.bars, { lit: 3, auto: false })
  assert.equal(cloud.title, text('chat.piensoConCuanto', { model: 'DeepSeek Flash', level: text('ajustes.esfuerzoMaximo') }))

  // A local model whose family Faro does not draw is the little screen: on her Mac. It gives no choice: no bars.
  const mac = thinkFace({ provider: 'local', model: 'acme/Ejemplo-7B-GGUF:Q4_K_M', reasoning: 'auto' }, all)
  assert.deepEqual(mac.mark, { kind: 'glyph', id: 'screen' })
  assert.deepEqual([mac.name, mac.bars, mac.trouble], ['Ejemplo 7B', null, false])
  assert.equal(mac.title, text('chat.piensoCon', { model: 'Ejemplo 7B' }))
  // Kept under the name of the one there was, and served by another: its name and its drawing are those of the one that answers.
  const served = thinkFace({ provider: 'local', model: 'qwen4-ejemplo', reasoning: 'auto' }, [{ ...LOCAL, names: { 'qwen4-ejemplo': 'Muse Ejemplo 30B' } }])
  assert.deepEqual([served.name, served.mark], ['Muse Ejemplo 30B', { kind: 'brand', id: 'meta' }])
  assert.deepEqual(thinkFace({ provider: 'local', model: 'qwen4-ejemplo', reasoning: 'auto' }, [LOCAL]).mark, { kind: 'brand', id: 'qwen' })

  // Its service is no longer connected: no bars, and the words say what to do.
  const gone = thinkFace({ provider: 'xai', model: 'grok-4', reasoning: 'auto' }, all)
  assert.deepEqual([gone.name, gone.bars, gone.trouble], ['grok-4', null, true])
  assert.equal(gone.title, text('ajustes.sinPensarElige', { label: 'xAI' }))
  // Before the list of services has arrived nobody knows: it is not said that it is disconnected.
  assert.equal(thinkFace({ provider: 'xai', model: 'grok-4', reasoning: 'auto' }, []).trouble, false)

  // No model yet: the plug.
  const none = thinkFace({ provider: '', model: '' }, all)
  assert.deepEqual(none.mark, { kind: 'glyph', id: 'plug' })
  assert.deepEqual([none.name, none.title, none.bars, none.trouble], [text('ajustes.sinModelo'), text('ajustes.sinModelo'), null, false])
  assert.deepEqual(thinkFace(undefined, all).mark, { kind: 'glyph', id: 'plug' })
})

test('the sheet is asked for only while a chat is on screen to draw it', () => {
  const told: (object | null)[] = []
  const unwatch = watchThinkAsk(() => told.push(thinkAsk()))
  const button = { id: 'the button' } as unknown as HTMLElement
  assert.equal(openThinkWith(button), false, 'no chat on screen: nothing to open')
  assert.equal(thinkAsk(), null)

  const leave = hostThinkSheet()
  const leaveToo = hostThinkSheet()
  assert.equal(openThinkWith(button), true)
  assert.deepEqual(thinkAsk(), { from: button })
  closeThinkWith()
  closeThinkWith()
  assert.equal(thinkAsk(), null)
  assert.equal(told.length, 2, 'told when it opens and when it closes, once each')

  // One chat leaves: the other still draws it. A host that leaves twice counts once.
  assert.equal(openThinkWith(), true)
  leave()
  leave()
  assert.deepEqual(thinkAsk(), { from: null }, 'still open: a chat is left')
  leaveToo()
  assert.equal(thinkAsk(), null, 'the last chat left: nothing stays asked')
  assert.equal(openThinkWith(button), false)
  unwatch()
})
