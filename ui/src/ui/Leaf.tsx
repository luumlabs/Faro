import { useRef, type ReactNode, type RefObject } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { ControlArt } from '../art/ControlArt.tsx'
import { useLayer, useSheetDrag } from '../chat/layer.ts'
import { stillNow } from '../components/explore/motion.ts'
import { t } from '../i18n/index.ts'
import '../styles/leaf.css'

/**
 * A leaf over the page with everything there is to know of one thing: on the phone it comes up from below and is
 * dragged away; on the Mac it stands in the middle, with its pictures at one side when it has them (`wide`). Its words
 * go in `leaf-words`, under a `leaf-name` that carries `name` as its id.
 */
export function Leaf({ name, onClose, foot, over, wide, className, keys, held, lang, dir, children }: {
  name: string
  onClose: () => void
  /** What can be done with it. `then`: what she asks for on her way out, once the leaf has gone. */
  foot?: (then: (act: () => void) => () => void) => ReactNode
  /** What opens on top of it. */
  over?: ReactNode
  wide?: boolean
  className?: string
  keys?: (key: string) => boolean
  held?: RefObject<HTMLDivElement | null>
  lang?: string
  dir?: string
  children: ReactNode
}) {
  const layer = useRef<HTMLDivElement>(null)
  const leaf = useRef<HTMLDivElement>(null)
  const own = useRef<HTMLDivElement>(null)
  const scroller = held ?? own
  /** It goes as it came; what she asked for on her way out does not wait for it. */
  const leave = () => {
    const el = layer.current
    if (!el || el.hasAttribute('data-leaving')) return
    if (stillNow()) return onClose()
    el.setAttribute('data-leaving', '')
    setTimeout(onClose, 190)
  }
  // The page behind is out of reach until the leaf has gone. It goes in this same touch: the iPhone lets a field take
  // the caret, and its keyboard come up, only while it answers a finger.
  const then = (act: () => void) => () => {
    flushSync(onClose)
    act()
  }
  useLayer(layer, leave, { focus: '.leaf-close', keys })
  useSheetDrag(leaf, scroller, leave, { head: '.leaf-handle' })
  return createPortal(
    <div ref={layer} className="leaf-layer" role="dialog" aria-modal="true" aria-labelledby={name} data-modal>
      <div className="leaf-veil" aria-hidden="true" onClick={leave} />
      <div ref={leaf} className={`leaf${className ? ` ${className}` : ''}`} data-wide={wide ? '' : undefined}>
        <span className="leaf-handle" aria-hidden="true">
          <ControlArt name="handle" className="ex-24" />
        </span>
        <button type="button" className="leaf-close" aria-label={t('chat.cerrar')} onClick={leave}>
          <ControlArt name="close" />
        </button>
        <div ref={scroller} className="leaf-held" lang={lang} dir={dir}>
          {children}
        </div>
        {foot && <div className="leaf-foot">{foot(then)}</div>}
      </div>
      {over}
    </div>,
    document.body,
  )
}
