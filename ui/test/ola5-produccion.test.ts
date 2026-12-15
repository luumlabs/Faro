import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

describe('Ola 5 — rendimiento, code splitting y accesibilidad visual', () => {
  it('carga diferida para Ajustes, Pair y Welcome (cada uno en su archivo: ui/apart.tsx), y monta el chat de Faro un momento después', () => {
    const app = read('src/App.tsx')
    // No longer React.lazy: it held each of them 300 ms behind its fallback (test/pieza-aparte.test.ts).
    assert.match(app, /const Ajustes = apart\(\(\) => import\('\.\/views\/Ajustes\.tsx'\)/)
    assert.match(app, /const Pair = apart\(\(\) => import\('\.\/views\/Pair\.tsx'\)/)
    assert.match(app, /const Welcome = apart\(\(\) => import\('\.\/views\/Welcome\.tsx'\)/)
    assert.match(app, /\{settings && \(\s*<Safe reset=\{settingsJump\} fallback=\{null\}>\s*<Ajustes /)
    // Pre-mounts Faro chat after 1.8s, so going there from the Bitácora is instant.
    assert.match(app, /setMounted\(\(m\) => \(m\.includes\('faro'\) \? m : \[\.\.\.m, 'faro'\]\)\)/)
  })

  it('pausa las animaciones SMIL de SkyBirds cuando su vista no está activa', () => {
    const app = read('src/App.tsx')
    const birds = read('src/art/SkyBirds.tsx')
    const motion = read('src/art/sky-motion.ts')
    assert.match(motion, /export const ViewActiveContext = createContext<boolean>\(true\)/)
    // The place in front only: a link that is coming back (api/link.ts) does not still the page she is looking at.
    assert.match(app, /<ViewActiveContext\.Provider value=\{isActive\}>/)
    assert.match(birds, /const viewActive = useContext\(ViewActiveContext\)/)
    assert.match(birds, /\{!reduced && viewActive && \(\s*<animate/)
  })

  it('coalesce de browser.frame a un commit por frame de animación y limpieza al desconectar', () => {
    const store = read('src/api/store.ts')
    assert.match(store, /const pendingFrames = new Map<string, State\['frames'\]\[string\]>\(\)/)
    assert.match(store, /const commitFrames = rafCoalesce\(\(\) => \{/)
    assert.match(store, /case 'browser\.frame':[\s\S]*pendingFrames\.set\(e\.sessionKey,[\s\S]*commitFrames\(\)/)
    assert.match(store, /commitFrames\.cancel\(\)[\s\S]*pendingFrames\.clear\(\)/)
  })

  it('Slides.tsx evita recorrer todas las conversaciones cuando el mensaje trae conversationId directo', () => {
    const slides = read('src/chat/Slides.tsx')
    assert.match(slides, /const directConversationId = \(message as \{ conversationId\?: string \} \| undefined\)\?\.conversationId/)
    assert.match(slides, /if \(directConversationId\) return directConversationId/)
  })

  it('cards.css no anima filter: blur() en .notice y base.css soporta prefers-reduced-transparency', () => {
    const cards = read('src/styles/cards.css')
    const base = read('src/styles/base.css')
    const noticeIn = cards.match(/@keyframes notice-in \{[\s\S]*?\n\}/)?.[0] ?? ''
    const noticeOut = cards.match(/@keyframes notice-out \{[\s\S]*?\n\}/)?.[0] ?? ''
    assert.ok(noticeIn.length > 0 && noticeOut.length > 0, 'notice keyframes exist')
    assert.doesNotMatch(noticeIn, /filter:\s*blur/)
    assert.doesNotMatch(noticeOut, /filter:\s*blur/)
    assert.match(base, /@media \(prefers-reduced-transparency: reduce\)/)
  })
})
