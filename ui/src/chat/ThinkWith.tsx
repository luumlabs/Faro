import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { selectLocalModel, setEffort, thinkWith } from '../ajustes/acts.ts'
import { infoOf, isOn, knownRows, modelChoices, modelNote, sentence, thinkingTrouble, type ModelInfo } from '../ajustes/logic.ts'
import { cutOff, useLink } from '../api/link.ts'
import { mobileLayout, mobileOS, platform } from '../api/platform.ts'
import { api, useStore } from '../api/store.ts'
import { Mark } from '../art/Marks.tsx'
import { modelMark, providerMark } from '../art/marks.ts'
import { ViewActiveContext } from '../art/sky-motion.ts'
import { closeThinkWith, hostThinkSheet, openThinkWith, thinkAsk, watchThinkAsk } from '../components/chat/think-open.ts'
import { effortScale, litModel, openPlace, thinkFace, thinkPlaces, type ChipBars, type EffortScale, type ThinkPlace } from '../components/chat/think-with.ts'
import { holdInertOutside, topModal } from '../components/inert.ts'
import { device, t } from '../i18n/index.ts'
import { ChatIcon } from '../ui/ChatIcon.tsx'
import { anchoredPopover } from './anchored-popover.ts'
import { slideSideways } from './sideways.ts'
import type { HostModelCatalog } from '../../../shared/host-models.ts'
import { supportedEfforts } from '../../../shared/model-policy.ts'
import '../styles/think-with.css'

/*
 * What Faro thinks with and how much, from the field she writes in: a small button beside the microphone (the
 * model's drawing, its name where there is room, three bars for how much it thinks) and the sheet it opens, with the
 * models she can choose right now and the scale of effort. Nothing here goes through Ajustes; connecting a new
 * service still does. The words and the rules are those of Ajustes › Modelo de IA (components/chat/think-with.ts).
 *
 * The sheet is drawn outside the composer's form (a field inside it would send her message on Return, and the
 * form's own gestures would hear its taps): the button only asks for it (components/chat/think-open.ts), and
 * `ThinkSheetHost`, beside the form, draws it. Choosing a model or a level changes her base: only on a link that is confirmed.
 */

// ── What was read of her base, kept in this page ──

/**
 * The lists last read from her base, by client (another base is another client) and never stored: the sheet opens
 * with what it knew and reads it again behind. Every asking takes a turn, and what it brings is kept for the base
 * that was asked and never over something asked later: the button and the sheet read the same list, and their
 * answers can come back in the other order.
 */
interface Shelf {
  lists: Map<string, unknown>
  /** The last turn given for each list, and the turn of what is kept of it. */
  asked: Map<string, number>
  kept: Map<string, number>
}
const shelves = new WeakMap<object, Shelf>()
const readers = new Set<() => void>()
let reads = 0
function shelfOf(client: object): Shelf {
  let shelf = shelves.get(client)
  if (!shelf) shelves.set(client, (shelf = { lists: new Map(), asked: new Map(), kept: new Map() }))
  return shelf
}
const recall = <T,>(path: string): T | undefined => shelfOf(api()).lists.get(path) as T | undefined
function turnFor(client: object, path: string): number {
  const shelf = shelfOf(client)
  const turn = (shelf.asked.get(path) ?? 0) + 1
  shelf.asked.set(path, turn)
  return turn
}
function remember(client: object, path: string, turn: number, data: unknown) {
  const shelf = shelfOf(client)
  if (turn < (shelf.kept.get(path) ?? 0)) return
  shelf.kept.set(path, turn)
  shelf.lists.set(path, data)
  reads++
  for (const reader of readers) reader()
}
/** Reads a list of her base and keeps it. */
function read<T>(path: string): Promise<T> {
  const client = api()
  const turn = turnFor(client, path)
  return client.get<T>(path).then((data) => {
    remember(client, path, turn, data)
    return data
  })
}
const watchReads = (reader: () => void) => {
  readers.add(reader)
  return () => void readers.delete(reader)
}
const useReads = () => useSyncExternalStore(watchReads, () => reads)

const modelsOf = (provider: string) => `/api/providers/${provider}/models`
const CATALOG = '/api/providers/local/catalog'

/** A list of her base while something shows it: what was known at once, read again now, on a return and when her services change. */
function useRead<T>(path: string | null): { data: T | undefined; failed: string; reload: () => void } {
  const epoch = useStore((s) => s.connectionEpoch)
  useReads()
  const [failed, setFailed] = useState<{ path: string; why: string }>()
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    if (!path) return
    let alive = true
    let generation = 0
    const load = () => {
      const request = ++generation
      read<T>(path).then(
        () => alive && request === generation && setFailed(undefined),
        (e) => alive && request === generation && setFailed({ path, why: sentence(e) }),
      )
    }
    load()
    const off = api().on((e: { type?: string }) => e?.type === 'providers.updated' && load())
    return () => {
      alive = false
      off()
    }
  }, [path, epoch, turn])
  return { data: path ? recall<T>(path) : undefined, failed: failed?.path === path ? failed.why : '', reload: useCallback(() => setTurn((n) => n + 1), []) }
}

// ── The button beside the microphone ──

function Bars({ lit, auto }: ChipBars) {
  return (
    <svg className={auto ? 'think-bars auto' : 'think-bars'} width="14" height="12" viewBox="0 0 14 12" aria-hidden="true" focusable="false">
      {[0, 1, 2].map((i) => (
        <rect key={i} x={i * 5.5} y={8 - i * 4} width="3" height={4 + i * 4} rx="1.5" className={i < lit ? 'on' : undefined} />
      ))}
    </svg>
  )
}

/** How long the chat is left alone before the button asks, by itself, what a model it cannot read can think. */
const LEARN_MS = 1500

/**
 * The model in use and how much it thinks. `compact`: no room for the name (the iPhone). A model whose id says
 * nothing about its levels, or is the name of another, is looked up in the list of whoever serves it, once and behind, so
 * the bars are true before the sheet has ever been opened.
 */
export function ThinkChip({ compact = false }: { compact?: boolean }) {
  const main = useStore((s) => s.agents.find((a) => a.role === 'main'))
  const providers = useStore((s) => s.providers)
  const live = useLink() === 'live'
  const at = useSyncExternalStore(watchThinkAsk, thinkAsk)
  const trigger = useRef<HTMLButtonElement>(null)
  useReads()
  const path = main?.provider && main.model ? modelsOf(main.provider) : null
  const list = path ? recall<ModelInfo[]>(path) : undefined
  const provider = providers.find((p) => p.id === main?.provider)
  const unread = !!path && !list && isOn(provider) && (!supportedEfforts(main!.provider, main!.model).length || !!provider?.names?.[main!.model])
  useEffect(() => {
    if (!unread || !live || !path) return
    const timer = setTimeout(() => void read<ModelInfo[]>(path).catch(() => undefined), LEARN_MS)
    return () => clearTimeout(timer)
  }, [unread, live, path])
  if (!main) return null
  const face = thinkFace(main, providers, infoOf(list, main.model))
  return (
    <button
      ref={trigger}
      type="button"
      className={`think-chip${compact ? ' compact' : ''}${face.trouble ? ' off' : ''}`}
      aria-haspopup="dialog"
      aria-expanded={!!at && !!at.from && at.from === trigger.current}
      aria-label={face.title}
      title={face.title}
      onClick={(e) => openThinkWith(e.currentTarget)}
    >
      <Mark mark={face.mark} className="think-chip-mark" />
      <span className="think-chip-name">{face.name}</span>
      {face.bars ? <Bars {...face.bars} /> : null}
    </button>
  )
}

// ── The sheet ──

/**
 * The arrow keys inside a group of options (the models, the levels, the places): the focus goes to the one before
 * or after, and Home and End to its ends, so the group is one stop for Tab. Returns the one it went to. It never
 * chooses: a model or a level changes her base, and that takes a press of its own.
 */
function moveAmong(e: ReactKeyboardEvent<HTMLElement>, options: string): HTMLElement | undefined {
  if (e.altKey || e.ctrlKey || e.metaKey) return undefined
  const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0
  if (!step && e.key !== 'Home' && e.key !== 'End') return undefined
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>(options)].filter((el) => !el.hasAttribute('disabled'))
  const at = all.indexOf(e.target as HTMLElement)
  if (at < 0) return undefined
  e.preventDefault()
  const to = all[e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (at + step + all.length) % all.length]
  to?.focus()
  return to
}

/** How much it thinks: «Auto» and one bar per level the model takes; a tap sets it. */
function Effort({ scale, disabled, onSet }: { scale: EffortScale; disabled: boolean; onSet: (level: string) => void }) {
  return (
    <div className="think-effort">
      <div className="think-row">
        <h3 id="think-effort" className="sheet-label">
          {t('ajustes.esfuerzo')}
        </h3>
        <span className="think-word">{scale.word}</span>
      </div>
      <div className={scale.chosen === 'auto' ? 'think-scale auto' : 'think-scale'} role="radiogroup" aria-labelledby="think-effort" onKeyDown={(e) => void moveAmong(e, '[role="radio"]')}>
        <button type="button" role="radio" aria-checked={scale.chosen === 'auto'} tabIndex={scale.chosen === 'auto' || !scale.steps.some((s) => s.value === scale.chosen) ? 0 : -1} className="think-auto" disabled={disabled} aria-label={scale.auto} title={scale.auto} onClick={() => onSet('auto')}>
          {t('chat.piensoAuto')}
        </button>
        <span className="think-steps">
          {scale.steps.map((s) => (
            <button
              key={s.value}
              type="button"
              role="radio"
              aria-checked={scale.chosen === s.value}
              tabIndex={scale.chosen === s.value ? 0 : -1}
              className={`think-step${s.lit ? ' lit' : ''}${s.height ? '' : ' none'}`}
              disabled={disabled}
              aria-label={s.label}
              title={s.label}
              onClick={() => onSet(s.value)}
            >
              <span className="think-bar" style={{ '--h': s.height } as CSSProperties} />
            </button>
          ))}
        </span>
      </div>
    </div>
  )
}

/** The models of the place that is open: the one in use carries the lamp's dot. */
function Models({ place, list, current, disabled, onChoose }: { place: ThinkPlace; list: ModelInfo[]; current: string | undefined; disabled: boolean; onChoose: (model: string) => void }) {
  const [filter, setFilter] = useState('')
  const shown = modelChoices(place.provider, list, current, filter)
  const house = providerMark(place.provider, place.label)
  return (
    <>
      {list.length > 12 ? (
        <input
          className="sheet-search think-filter"
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            // Esc with words in it empties it; the sheet stays (its own Esc lets this one through).
            if (e.key !== 'Escape' || !filter) return
            e.stopPropagation()
            setFilter('')
          }}
          placeholder={t('ajustes.buscarModelo')}
          aria-label={t('ajustes.buscarModelo')}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
        />
      ) : null}
      <div className="think-list" role="radiogroup" aria-describedby="think-location" aria-label={t('ajustes.modelos')} onKeyDown={(e) => void moveAmong(e, '.think-model')}>
        {shown.map((m, i) => (
          <button key={m.id} type="button" role="radio" aria-checked={m.id === current} tabIndex={m.id === current || (i === 0 && !shown.some((o) => o.id === current)) ? 0 : -1} className="think-model" disabled={disabled} onClick={() => onChoose(m.id)}>
            <Mark mark={modelMark(place.provider, m.id, m.label) ?? house} className="think-model-mark" />
            {/* Its name and, for one on the Mac, what tells this version from another. The whole id, under the pointer. */}
            <span className="think-model-what" title={m.label && m.label !== m.id ? m.id : undefined}>
              <span>{m.label && m.label !== m.id ? m.label : m.id}</span>
              {m.detail ? <small>{m.detail}</small> : null}
            </span>
            {modelNote(place.provider, m, current) ? <small className="think-model-note">{modelNote(place.provider, m, current)}</small> : null}
            <span className="think-dot" aria-hidden="true" />
          </button>
        ))}
        {!shown.length ? <p className="think-quiet">{t('ajustes.ningunModelo')}</p> : null}
      </div>
    </>
  )
}

const anchoredIOS = platform === 'mobile' && mobileOS() === 'ios'

/** Where the sheet goes on iOS or a wide screen: over the button that opened it when that is low, under it when it is high. */
function placeBeside(from: HTMLElement | null): CSSProperties | undefined {
  if (!from?.isConnected) return undefined
  const box = from.getBoundingClientRect()
  if (anchoredIOS) {
    const view = window.visualViewport
    const placement = anchoredPopover(box, {
      left: view?.offsetLeft ?? 0, top: view?.offsetTop ?? 0,
      width: view?.width ?? window.innerWidth, height: view?.height ?? window.innerHeight,
    }, window.innerHeight, device === 'iPhone')
    // In landscape the layout viewport can extend behind the sensor housing.
    return { ...placement, left: `clamp(var(--safe-left), ${placement.left}px, calc(100% - var(--safe-right) - ${placement.width}px))` }
  }
  if (mobileLayout || window.innerWidth <= 720) return undefined
  const gap = 10
  const edge = 12
  const side: CSSProperties = box.left + box.width / 2 > window.innerWidth / 2 ? { right: Math.max(edge, Math.round(window.innerWidth - box.right)) } : { left: Math.max(edge, Math.round(box.left)) }
  if (box.top + box.height / 2 > window.innerHeight / 2) return { ...side, bottom: Math.round(window.innerHeight - box.top + gap), maxHeight: Math.max(240, Math.round(box.top - gap - edge)) }
  return { ...side, top: Math.round(box.bottom + gap), maxHeight: Math.max(240, Math.round(window.innerHeight - box.bottom - gap - edge)) }
}

/**
 * One change of her base at a time, whichever sheet asked for it. Kept by the host, which outlives a sheet: one she
 * closes with its change still on its way leaves the next one waiting for it, and what comes back belongs to the
 * sheet that asked — a choice that went closes that sheet and no other, and one that failed is said in it, or over
 * the field she writes in when it is gone (in a sheet that is closed nobody would read why).
 */
interface Change {
  busy: boolean
  /** Why the last change of the sheet that is open did not go. */
  failed: string
  /** `closes`: a model was chosen, and the sheet that asked closes when it has gone. */
  run: (change: () => Promise<unknown>, closes?: boolean) => void
  clear: () => void
}

function useChange(say: ((sentence: string) => void) | undefined): Change {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const running = useRef(false)
  const here = useRef(true)
  const tell = useRef(say)
  tell.current = say
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])
  const run = useCallback((change: () => Promise<unknown>, closes = false) => {
    if (running.current) return
    const mine = thinkAsk()
    running.current = true
    setBusy(true)
    setFailed('')
    void change()
      .then(
        () => {
          if (closes && thinkAsk() === mine) closeThinkWith()
        },
        (e) => {
          if (!here.current) return
          if (thinkAsk() === mine) setFailed(sentence(e))
          else tell.current?.(sentence(e))
        },
      )
      .finally(() => {
        running.current = false
        if (here.current) setBusy(false)
      })
  }, [])
  return { busy, failed, run, clear: useCallback(() => setFailed(''), []) }
}

function ThinkSheet({ from, act, onClose }: { from: HTMLElement | null; act: Change; onClose: () => void }) {
  const layer = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  const main = useStore((s) => s.agents.find((a) => a.role === 'main'))
  const providers = useStore((s) => s.providers)
  const link = useLink()
  const online = useStore((s) => s.conn === 'online')
  // On a Faro Server base the base is named, not a Mac: where it is out of reach and where a local model runs.
  const server = useStore((s) => s.host === 'server')
  // Choosing changes her base: only on a link that is confirmed (api/link.ts). The lists stay hers to read meanwhile.
  const live = link === 'live' && online
  const [tab, setTab] = useState<string>()
  const [beside, setBeside] = useState(() => placeBeside(from))

  const catalog = useRead<HostModelCatalog>(CATALOG)
  const places = thinkPlaces(main, providers, catalog.data)
  const place = openPlace(places, tab)
  const mine = places.find((p) => p.inUse)
  // The list of whoever serves the one in use says how much it can think; the open place's is what she chooses from.
  const mineList = useRead<ModelInfo[]>(mine ? modelsOf(mine.provider) : null)
  const otherList = useRead<ModelInfo[]>(place && !place.local && place.key !== mine?.key ? modelsOf(place.provider) : null)
  const placeList = place?.local ? { data: knownRows(place.models ?? [], place.inUse ? mineList.data : undefined), failed: '', reload: () => {} } : place?.key === mine?.key ? mineList : otherList

  const info = infoOf(mineList.data, main?.model)
  const face = thinkFace(main, providers, info)
  const trouble = thinkingTrouble(main, providers)
  const scale = !face.trouble && main?.provider && main.model ? effortScale(main.provider, main.model, main.reasoning, info) : null

  // It takes the screen while it is open: the rest is inert, Esc closes it, the focus starts inside and goes back
  // to the button that opened it.
  useEffect(() => {
    const el = panel.current
    if (!el || !layer.current) return
    const release = holdInertOutside(layer.current)
    el.querySelector<HTMLElement>('.think-model[aria-checked="true"]')?.focus({ preventScroll: true })
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !topModal(layer.current)) return
      // The filter with words in it keeps this Esc for itself: it empties, and the next one closes.
      const box = e.target as HTMLInputElement | null
      if (box?.matches?.('.think-filter') && box.value) return
      e.preventDefault()
      e.stopPropagation()
      close.current()
    }
    const onResize = () => {
      if (from?.isConnected) setBeside(placeBeside(from))
    }
    // The buttons it stands among: on the phone a run that starts meanwhile takes the button away.
    const beside = from?.closest<HTMLElement>('.composer-go') ?? null
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onResize)
    const viewport = anchoredIOS ? window.visualViewport : null
    viewport?.addEventListener('resize', onResize)
    viewport?.addEventListener('scroll', onResize)
    const observer = anchoredIOS && from && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null
    if (from) observer?.observe(from)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onResize)
      viewport?.removeEventListener('resize', onResize)
      viewport?.removeEventListener('scroll', onResize)
      observer?.disconnect()
      release()
      // Back to the button that opened it, or to the one that stands in its place now: never to nothing (a screen
      // reader would lose its place) nor to the field she writes in (the keyboard would come up).
      const back = from?.isConnected ? from : beside?.isConnected ? [...beside.querySelectorAll<HTMLElement>('button')].find((b) => !b.hasAttribute('disabled')) : undefined
      back?.focus({ preventScroll: true })
    }
  }, [from])

  const choose = (at: ThinkPlace, model: string) => {
    if (!live || act.busy || model === litModel(at, main)) return
    const base = api()
    act.run(async () => {
      if (!at.local) return thinkWith(at.provider, model)
      await selectLocalModel(at.server!, model)
      // The program that serves it is now the one in use: what is remembered of that base says so at once — over
      // what was read of it meanwhile, and ahead of anything asked before this that has not answered yet.
      const known = shelfOf(base).lists.get(CATALOG) as HostModelCatalog | undefined
      if (known) remember(base, CATALOG, turnFor(base, CATALOG), { ...known, configuredServer: at.server! })
    }, true)
  }
  const setLevel = (level: string) => {
    if (!live || act.busy || !scale || level === scale.chosen) return
    act.run(() => setEffort(level))
  }
  // What it said of a change that did not go is about this sheet and the model and level it showed then: it goes
  // with the sheet, and when another is in use (the change did reach her base after all, or she changed it elsewhere).
  const clear = act.clear
  useEffect(() => clear, [clear, main?.provider, main?.model, main?.reasoning])
  const toSettings = () => {
    close.current()
    window.dispatchEvent(new CustomEvent('faro:open-settings', { detail: { level: 'modelo' } }))
  }

  const looking = !places.length && !catalog.data && !catalog.failed
  return createPortal(
    <div ref={layer} className="sheet-layer think-layer" data-popover={anchoredIOS && beside ? '' : undefined} data-modal>
      <div className="sheet-veil" onClick={onClose} />
      <div ref={panel} className={beside ? 'think-sheet' : 'think-sheet low'} style={beside} role="dialog" aria-modal="true" aria-label={t('chat.conQuePienso')} tabIndex={-1}>
        <div className="think-head">
          <h2 className="sheet-label">{t('chat.conQuePienso')}</h2>
          <button type="button" className="sheet-close" aria-label={t('ajustes.cerrar')} onClick={onClose}>
            <ChatIcon name="close" size={14} />
          </button>
        </div>
        <p className="think-now">
          <Mark mark={face.mark} className="think-now-mark" />
          <span>{face.name}</span>
        </p>
        {trouble ? <p className="think-say">{trouble}</p> : null}
        {cutOff(link, online) ? (
          <p className="think-say" role={link === 'away' ? undefined : 'alert'}>
            {t(server ? 'chat.sinConexionConTuBase' : 'chat.vivoSinConexion')}
          </p>
        ) : null}
        {scale ? <Effort scale={scale} disabled={!live || act.busy} onSet={setLevel} /> : null}

        <section className="think-choose" aria-label={t('ajustes.modelos')}>
          {places.length > 1 ? (
            <div
              ref={slideSideways}
              className="think-places"
              role="tablist"
              aria-label={t('chat.piensoDonde')}
              onKeyDown={(e) => {
                // Looking at another place changes nothing of her base: the arrows open the one they go to.
                const to = moveAmong(e, '.think-place')?.getAttribute('data-place')
                if (to) setTab(to)
              }}
            >
              {places.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  role="tab"
                  id={`think-place-${p.key}`}
                  data-place={p.key}
                  aria-selected={p.key === place?.key}
                  aria-controls="think-panel"
                  tabIndex={p.key === place?.key ? 0 : -1}
                  className="think-place"
                  onClick={() => setTab(p.key)}
                >
                  <Mark mark={providerMark(p.provider, p.label)} className="think-place-mark" />
                  <span>{p.label}</span>
                </button>
              ))}
            </div>
          ) : null}
          {place ? (
            <div className="think-panel" id="think-panel" {...(places.length > 1 ? { role: 'tabpanel', 'aria-labelledby': `think-place-${place.key}` } : {})}>
              <p className="think-where" id="think-location">{place.local
                ? t(server ? 'ajustes.dondeBase' : 'ajustes.dondeLocal', { server: place.label })
                : t(place.inUse ? 'ajustes.dondeNube' : 'ajustes.alElegirIA', { label: place.label })}</p>
              {placeList.data ? (
                <Models key={place.key} place={place} list={placeList.data} current={litModel(place, main)} disabled={!live || act.busy} onChoose={(model) => choose(place, model)} />
              ) : placeList.failed ? (
                <p className="think-quiet">
                  {placeList.failed}{' '}
                  <button type="button" className="link" onClick={placeList.reload}>
                    {t('ajustes.reintentar')}
                  </button>
                </p>
              ) : (
                <p className="think-quiet">{t('ajustes.leyendoModelos')}</p>
              )}
            </div>
          ) : (
            // With nothing to think with, the line above already says what to do.
            (looking || !trouble) && (
              <p className="think-quiet" role="status">
                {looking ? t(server ? 'ajustes.buscandoModelosEnTuBase' : 'ajustes.buscandoLocal') : t('chat.piensoSinNada')}
              </p>
            )
          )}
          {act.failed ? (
            <p className="think-say" role="alert">
              {act.failed}
            </p>
          ) : null}
        </section>

        <div className="think-foot">
          <button type="button" className="think-more" onClick={toSettings}>
            <span>{t(places.some((p) => !p.local) ? 'ajustes.conectarOtro' : 'ajustes.conectarServicio')}</span>
            <ChatIcon name="chevron" size={14} />
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

/**
 * Draws the sheet when a button asks for it. One stands beside the composer's form (the chat is one place, with one
 * composer); while the chat is not the place in front nothing stays open.
 */
export function ThinkSheetHost({ say }: { say?: (sentence: string) => void }) {
  const at = useSyncExternalStore(watchThinkAsk, thinkAsk)
  const active = useContext(ViewActiveContext)
  const act = useChange(say)
  useEffect(() => hostThinkSheet(), [])
  useEffect(() => {
    if (!active) closeThinkWith()
  }, [active])
  if (!at || !active) return null
  return <ThinkSheet from={at.from} act={act} onClose={closeThinkWith} />
}
