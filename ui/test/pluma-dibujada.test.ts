import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { exchange, openChat } from './support/chat-page.ts'
import { FakeEvent } from './support/dom.ts'

const read = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')
const css = read('styles/chat.css').replace(/\/\*[\s\S]*?\*\//g, '')
const block = (sheet: string, selector: string) => {
  const from = sheet.indexOf(`${selector} {`)
  assert.ok(from >= 0, selector)
  return sheet.slice(from, sheet.indexOf('}', from))
}

test('the chat composer and dictation panel use standard monochrome controls', () => {
  const composer = read('chat/Composer.tsx')
  for (const name of ['plus', 'send', 'stop']) assert.ok(composer.includes(`<ChatIcon name="${name}"`), name)
  assert.match(composer, /<DictationControl\b/)
  assert.match(read('views/Quick.tsx'), /<DictationControl\b/)
  const dictation = read('components/DictationStatus.tsx')
  assert.match(dictation, /recording \? <ChatIcon name="check"/, 'finish dictation before editing or sending')
  assert.doesNotMatch(dictation, /<ChatIcon name="stop"/, 'reserve Stop for the active task')
  assert.match(dictation, /name=\{phase === 'transcribing' \? 'text' : 'mic'\}/)
  assert.doesNotMatch(read('ui/ChatIcon.tsx'), /InkStamp|<image|filter=|var\(--wash/)
  assert.doesNotMatch(read('views/Bitacora.tsx'), /bt-talk|onTalk|abrirChatBitacora|<input|requestSay/)
})

test('sending and stopping use neutral controls with distinct symbols', () => {
  assert.match(block(css, '.round.halt'), /background: var\(--paper-raised\)/)
  assert.match(block(css, '.round.send'), /background: var\(--ink\)/)
  assert.match(block(css, '.round.send'), /color: var\(--paper-raised\)/)
  assert.doesNotMatch(css, /halt-sweep/)
})

test('the composer is a pill for a single line and keeps full-size controls as the draft grows', () => {
  const composer = block(css, '.composer')
  assert.match(composer, /padding: 6px;/)
  assert.match(composer, /border-radius: 28px;/)
  assert.match(composer, /gap: 4px;/)
  assert.match(css, /\.composer \.round-gap \{\s*min-width: 44px;\s*min-height: 44px;/)
  assert.match(block(css, '.composer textarea'), /padding: 10px 8px 11px;/)
  assert.match(css, /\.composer \.round,\n\.composer \.round-gap \{\n\s*width: 40px;\n\s*height: 40px;/)
})

test('the field is as tall as its words, also when the window changes under a draft', async (t) => {
  assert.match(block(css, '.composer textarea'), /field-sizing: content;/)
  assert.equal(css.match(/field-sizing/g)?.length, 1, 'on every device, by one rule')
  // Where the browser does not do it by itself (none does here), it is measured.
  const chat = await openChat(t, [{ id: 'cnv_faro', title: 'Faro', main: true, said: exchange('a', 2) }])
  const field = chat.$('textarea')
  let tall = 64
  Object.defineProperty(field, 'scrollHeight', { configurable: true, get: () => tall })
  await chat.draft('Un borrador que ocupa tres líneas')
  assert.equal(field.style.height, '64px')
  tall = 41
  window.dispatchEvent(new FakeEvent('resize') as unknown as Event)
  assert.equal(field.style.height, '41px', 'wider, it needs two')
})
