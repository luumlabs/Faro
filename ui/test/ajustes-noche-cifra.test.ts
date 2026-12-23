// The settings list shares the navigation ink. A single measurement reads as a figure.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { asFigures } from '../src/components/chat/visual/plot.ts'
import type { Chart } from '../src/components/chat/visual/types.ts'
import { html, load } from './support/render.ts'

const g = globalThis as Record<string, unknown>
g.window ??= { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) }
g.location ??= { search: '', hash: '', href: 'http://localhost/' }
// The stand-ins the visuals need (as in piezas-nuevas.test.ts): nothing is asked of the server.
const STORE = {
  'api/store.ts': `
    const S = { conn: 'online', connectionEpoch: 0, asks: [], messages: {}, agents: [], versions: {}, settings: {}, approvals: [], running: {}, taskProgress: {}, handoffs: [], control: {}, codes: {}, frames: {}, focus: {} }
    export const useStore = (pick) => (pick ? pick(S) : S)
    export const getState = () => S
    export const setState = () => {}
    export const api = () => ({ holdMedia: () => new Promise(() => {}), releaseMedia: () => {}, get: async () => null, post: async () => ({}), on: () => () => {} })
    export const store = { get: () => S, set: () => {}, subscribe: () => () => {} }
    export const sendMessage = async () => true
    export const dropLocal = () => {}
    export const bump = () => {}
    export const toast = () => {}
  `,
  'api/asks.ts': `
    export class LooksSecret extends Error {}
    export const answerAsk = async () => undefined
    export const pendingNow = () => false
    export const loadAsks = async () => {}
    export const ask = async () => undefined
  `,
}
const { SettingArt } = await load<{ SettingArt: (p: unknown) => unknown }>('src/art/SettingArt.tsx', {})
const { Visual } = await load<{ Visual: (p: { visual: unknown }) => unknown }>('src/chat/Visual.tsx', STORE)

const read = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')
const sheet = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '')
const block = (css: string, selector: string) => {
  const at = css.indexOf(`${selector} {`)
  assert.ok(at >= 0, selector)
  return css.slice(at, css.indexOf('}', at))
}

test('all settings entries use the ink stamp grid or the painted lighthouse, with no per-row noise filters', () => {
  const icons = {
    tu: 'profile', reglas: 'routine', modelo: 'spark', conexiones: 'links', iphone: 'phone',
    mac: 'display', datos: 'archive', cofre: 'key', salud: 'bell',
  }
  for (const [name, stamp] of Object.entries(icons)) {
    const svg = html(createElement(SettingArt as never, { name }))
    assert.ok(svg.includes('data-stamp="' + stamp + '"'), name)
    assert.match(svg, /fill="currentColor"/)
    assert.match(svg, /aria-hidden="true"/)
    assert.doesNotMatch(svg, /feDisplacementMap|feTurbulence/)
  }
  const faro = html(createElement(SettingArt as never, { name: 'trabajo' }))
  assert.match(faro, /class="beacon"/)
})

test('settings artwork covers all seven new grid positions and retains the original bell and key', () => {
  const css = sheet('art/ink.css')
  const plate = read('art/settings-stamps.svg')
  assert.match(css, /settings-stamps\.svg/)
  assert.match(css, /ink-stamps\.png/)
  assert.match(css, /ink-tooth\.png/)
  for (const name of ['profile', 'routine', 'spark', 'links', 'phone', 'display', 'archive']) {
    assert.ok(plate.includes('id="' + name + '"'), name)
    assert.ok(css.includes("data-stamp='" + name + "'"), name)
  }
  assert.doesNotMatch(plate, /<filter|<script|<image/)
})

test('Ajustes captures its opener before focusing the sheet and gives focus back only in the same place', () => {
  const settings = read('views/Ajustes.tsx')
  const open = settings.indexOf('const before = document.activeElement')
  const firstFocus = settings.indexOf('sheet.current?.focus({ preventScroll: true })')
  assert.ok(open >= 0 && firstFocus > open)
  assert.match(settings, /useLayoutEffect\(\(\) => \{\n\s+const currentLayer = layer.current\n\s+if \(!currentLayer\) return\n\s+const before = document.activeElement/)
  assert.match(settings, /queueMicrotask\(\(\) => \{\n\s+if \(document.hidden \|\| !before.isConnected \|\| before.closest\('\[inert\]'\) \|\| app\?\.dataset.place !== place\) return/)
  assert.match(settings, /if \(document.activeElement === document.body\) before.focus\(\{ preventScroll: true \}\)/)
  assert.match(read('App.tsx'), /className="corner"[^\n]*onClick=\{\(event\) => \{\n\s+event.currentTarget.focus\(\{ preventScroll: true \}\)/)
})

const day: Chart = { type: 'line', title: 'Saldo de la cuenta', labels: ['1'], series: [{ name: 'Cuenta corriente', values: [2906.95] }], format: 'currency', currency: 'EUR' }

test('a line of a single moment is said as its figure, in its own format, its moment beside its name when it says something', () => {
  assert.deepEqual(asFigures(day, 'es'), { format: 'currency', currency: 'EUR', type: 'kpi', title: 'Saldo de la cuenta', items: [{ format: 'currency', currency: 'EUR', label: 'Cuenta corriente', value: 2906.95 }] })
  // A date says when; a bare number only with the axis's own word.
  assert.equal(asFigures({ type: 'area', labels: ['2026-12-01', '2026-12-02'], series: [{ name: 'Gasto', values: [12, null] }] }, 'es')?.items[0]?.note, '1 dic')
  assert.equal(asFigures({ ...day, xLabel: 'Día' } as Chart, 'es')?.items[0]?.note, 'Día 1')
  // Two moments are a line; a bar of one is a bar.
  assert.equal(asFigures({ ...day, labels: ['1', '2'], series: [{ name: 'a', values: [1, 2] }] } as Chart, 'es'), undefined)
  assert.equal(asFigures({ ...day, type: 'bar' } as Chart, 'es'), undefined)
  assert.equal(asFigures({ ...day, series: [{ name: 'a', values: [null] }] } as Chart, 'es'), undefined)
  // In the conversation: the figure under its title, never a lonely dot on an empty grid.
  const board = html(createElement(Visual as never, { visual: { v: 1, kind: 'board', title: 'Tu mes en cifras', locale: 'es', charts: [day] } }))
  assert.match(board, /<dl class="vis-metrics plot-kpis"><div><dd>2906,95\s€<\/dd><dt>Cuenta corriente<\/dt>/)
  assert.match(board, /<span class="vis-chart-title">Saldo de la cuenta<\/span>/)
  // A figure alone has the page to itself: larger than figures side by side.
  const alone = Number(/font-size: ([\d.]+)rem;/.exec(block(sheet('styles/plot.css'), '.plot-kpis > div:only-child dd'))?.[1])
  const beside = Number(/font-size: ([\d.]+)rem;/.exec(block(sheet('styles/chat.css'), '.vis-metrics dd'))?.[1])
  assert.ok(alone > beside, `${alone}rem alone, ${beside}rem beside others`)
})
