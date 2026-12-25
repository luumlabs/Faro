import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

/*
 * The shell's own classes belong to the shell. Every stylesheet is loaded on every screen, so a builder who names
 * something `.stage` or `.view` in another file restyles the whole app: it happened (a `.stage` for the live view
 * collapsed every place to 120px; nothing failed, the screen was simply empty).
 */

const dir = new URL('../src/styles/', import.meta.url)
const SHELL = ['app', 'top', 'top-left', 'top-right', 'places', 'place', 'place-mark', 'place-count', 'corner', 'stage', 'view', 'view-enter', 'column', 'dock']

test('no stylesheet but shell.css styles the shell\'s bare classes', () => {
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.css') && f !== 'shell.css')) {
    const css = readFileSync(new URL(file, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const rule of css.matchAll(/(^|[}\n])\s*([^{}@]+)\{/g)) {
      for (const selector of rule[2]!.split(',').map((s) => s.trim())) {
        const bare = /^\.([a-z][a-z0-9-]*)$/.exec(selector)?.[1]
        assert.ok(!bare || !SHELL.includes(bare), `${file} styles .${bare}, which is the shell's`)
      }
    }
  }
})

test('the shell has no colour that is not one of the palette\'s', () => {
  const css = readFileSync(new URL('shell.css', dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  assert.deepEqual(css.match(/#[0-9a-f]{3,8}\b/gi) ?? [], [])
})

test('the Mac window is dragged by the two sides of the top bar, never by the bar itself', () => {
  // A drag region swallows the clicks of everything it covers. On the whole bar, its veils (::before, ::after)
  // carried it too and covered the places and the gear again after their own «no-drag»: nothing up there could
  // be pressed in the Mac app, while a browser tab (which has no drag regions) worked.
  const css = readFileSync(new URL('../src/styles/shell.css', import.meta.url), 'utf8')
  const block = (selector: string) => css.slice(css.indexOf(`${selector} {`), css.indexOf('}', css.indexOf(`${selector} {`)))
  assert.doesNotMatch(block('\n.top'), /app-region/)
  // Its two sides are not drag regions either: each holds what the place in front puts there (ui/TopSlots.tsx), and
  // the window is dragged by the empty stretches beside it, which are elements of their own with nothing inside.
  assert.doesNotMatch(block('\n.top-side'), /app-region/)
  assert.match(block('\n.top-drag'), /-webkit-app-region: drag;/)
  assert.match(css, /\.top \.places,\n\.top \.corner,\n\.top-slot \{\n\s*-webkit-app-region: no-drag;/)
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /<div className="top-drag" \/>/)
  assert.match(app, /platform === 'desktop' && <div className="top-drag top-lights" \/>/)
  // No element that draws a veil of its own is a drag region.
  for (const m of css.matchAll(/([^{}\n]+)::(?:before|after)\s*\{/g)) assert.doesNotMatch(block(`\n${m[1]!.trim()}`), /app-region:\s*drag/, m[1])
})

test('a state of her bubble is never a class some stylesheet styles on its own', () => {
  // It happened: a message waiting for Faro got the class `waiting`, which is the full-screen page shown while Faro
  // connects, and the bubble became a fixed layer over the chat, its words on top of everything and off the edge.
  const thread = readFileSync(new URL('../src/chat/Thread.tsx', import.meta.url), 'utf8')
  const line = /const state = (.+)/.exec(thread)?.[1] ?? ''
  const states = [...line.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]!)
  assert.deepEqual(states, ['failed', 'held', 'sending'])
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.css'))) {
    const css = readFileSync(new URL(file, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const rule of css.matchAll(/(^|[}\n])\s*([^{}@]+)\{/g)) {
      for (const selector of rule[2]!.split(',').map((s) => s.trim())) {
        const first = /^\.([a-z][a-z0-9-]*)(?![a-z0-9-])/.exec(selector)?.[1]
        assert.ok(!first || !states.includes(first), `${file} has a rule that begins with .${first}: it would restyle her bubble`)
      }
    }
  }
})

test('a state an element of the app takes on is not a word another sheet styles on its own', () => {
  // It happened: the turn at work wore `row his live`, and `.live` is the window Faro works in. Its margin and its gaps
  // were the turn's while it lasted, and every answer in the app jumped 14 px up the moment it was done.
  const src = new URL('../src/', import.meta.url)
  const styled = new Map<string, Set<string>>()
  const named = new Map<string, Set<string>>()
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.css'))) {
    const css = readFileSync(new URL(file, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const rule of css.matchAll(/(?:^|[}{;\n])\s*([^{}@;]+)\{/g)) {
      for (const selector of rule[1]!.split(',').map((s) => s.trim())) {
        const own = /^\.([a-z][\w-]*)$/.exec(selector)?.[1]
        if (own) styled.set(own, (styled.get(own) ?? new Set()).add(file))
        for (const [, name] of selector.matchAll(/\.([a-z][\w-]*)/g)) named.set(name!, (named.get(name!) ?? new Set()).add(file))
      }
    }
  }
  // A tint, meant for whoever wears it.
  const shared = new Set(['faint'])
  const clashes: string[] = []
  for (const file of (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx'))) {
    for (const [, name] of readFileSync(new URL(file, src), 'utf8').matchAll(/className=\{`((?:[^`\\]|\\.)*)`\}/g)) {
      const own = new Set(name!.replace(/\$\{[^}]*\}/g, ' ').split(/\s+/).flatMap((word) => [...(named.get(word) ?? [])]))
      const states = [...name!.matchAll(/\$\{([^}]*)\}/g)].flatMap((m) => [...m[1]!.matchAll(/'([^']*)'/g)].flatMap((s) => s[1]!.split(/\s+/)))
      for (const state of states) {
        const others = [...(styled.get(state) ?? [])].filter((sheet) => !own.has(sheet))
        if (others.length && !shared.has(state)) clashes.push(`${file}: .${state} is styled in ${others.join(', ')}`)
      }
    }
  }
  assert.deepEqual(clashes, [])
})

test('a class one sheet styles on its own is not worn beside another in a second sheet', () => {
  // It happened: the sheet of a product was `.pd`, a diagram wore `plot pd`, and every diagram came out inside a white
  // sheet over the chat. Every style sheet is loaded on every screen, so a short name belongs to one of them.
  const alone = new Map<string, Set<string>>()
  const worn = new Map<string, Map<string, string>>()
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.css'))) {
    const css = readFileSync(new URL(file, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const rule of css.matchAll(/(?:^|[}{;\n])\s*([^{}@;]+)\{/g)) {
      for (const selector of rule[1]!.split(/,(?![^(]*\))/).map((s) => s.trim())) {
        const own = /^\.([a-z][\w-]*)$/.exec(selector)?.[1]
        if (own) alone.set(own, (alone.get(own) ?? new Set()).add(file))
        for (const part of selector.split(/\s*[>+~]\s*|\s+/)) {
          const names = [...part.replace(/:(?:not|has|is|where)\([^)]*\)/g, '').matchAll(/\.([a-z][\w-]*)/g)].map((m) => m[1]!)
          if (names.length > 1) for (const name of names) worn.set(name, (worn.get(name) ?? new Map()).set(file, part))
        }
      }
    }
  }
  // These are meant to be shared: a drawn control, the page's own words, a form and its parts, the chart as it is.
  const shared = new Set(['aj-form', 'link', 'ask', 'btn', 'faint', 'prose', 'ex-glyph', 'pl-stroke', 'plot'])
  const clashes = [...alone].flatMap(([name, files]) => (shared.has(name) ? [] : [...(worn.get(name) ?? [])].filter(([file]) => !files.has(file)).map(([file, part]) => `.${name} (${[...files].join(', ')}) is worn in ${file} as ${part}`)))
  assert.deepEqual(clashes, [])
})

test('her words that did not go are dim, and still read well by day and by night', () => {
  // By day, by night and in the deeper night of a phone: each rule says only what it changes.
  const css = readFileSync(new URL('tokens.css', dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [':root', ":root[data-theme='dark']", ":root[data-theme='dark'][data-phone]"].map((selector) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1]!.trim() === selector)![2]!)
  const dim = Number(/\.row\.hers\.failed \.said \{\s*opacity: ([\d.]+);/.exec(readFileSync(new URL('chat.css', dir), 'utf8'))?.[1])
  const [ink, bubble, paper] = ['ink', 'paper-sunk', 'paper'].map((name) => rules.map((_, when) => [...rules.slice(0, when + 1).join('').matchAll(new RegExp(`--${name}: #(..)(..)(..);`, 'g'))].at(-1)!.slice(1).map((v) => parseInt(v, 16))))
  const light = (c: number[]) => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0)
  const contrast = paper!.map((under, theme) => {
    const seen = [ink![theme]!, bubble![theme]!].map((c) => light(c.map((v, i) => v * dim + under[i]! * (1 - dim))) + 0.05)
    return Math.max(...seen) / Math.min(...seen)
  })
  assert.ok(contrast.length === 3 && contrast.every((c) => c >= 4.5), contrast.map((c) => c.toFixed(2)).join(', '))
})

test('the active title wraps within two lines and never widens the thread', () => {
  const css = readFileSync(new URL('chat.css', dir), 'utf8')
  // Every phrase but the one that waits for her yes (she reads that one whole).
  assert.match(css, /\.work:not\(\[data-activity-state='held'\]\) \.work-title \{[^}]*-webkit-line-clamp: 2;/)
  assert.match(css, /\.work-text \{[^}]*min-width: 0;/)
  assert.match(css, /\.work \{[^}]*display: flex;\s*flex-direction: column;[^}]*min-width: 0;/)
})

test('the logbook coast is a film on its own canvas: the printed plate stands in until it has its pieces', () => {
  const css = readFileSync(new URL('bitacora.css', dir), 'utf8')
  // No strip of cels stepped by percentages is left: that is what slipped a pixel between exposures.
  assert.doesNotMatch(css, /coast-exposure|coast-lamplight|fotogramas|steps\(16/)
  assert.match(css, /\.bt-coast:not\(\[data-film\]\) \{\s*background: url\('\.\.\/art\/bitacora-costa\.png'\) right bottom \/ var\(--coast-size\) no-repeat;/)
  // The plate alone is turned for the night; the film prints in the page's own ink and needs no filter.
  assert.match(css, /:root\[data-theme='dark'\] \.bt-coast:not\(\[data-film\]\) \{ filter: grayscale\(1\) invert\(1\); \}/)
  assert.doesNotMatch(css, /\.bt-coast \{[^}]*filter:/)
})
