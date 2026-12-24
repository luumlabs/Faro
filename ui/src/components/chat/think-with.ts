import { resolveEffort, type ModelEffort } from '../../../../shared/model-policy.ts'
import type { HostModelCatalog } from '../../../../shared/host-models.ts'
import { cloudProviders, effortChoices, isOn, listedName, localModelLabel, localModelRows, thinkingTrouble, type ModelInfo, type ProviderLike } from '../../ajustes/logic.ts'
import { modelMark, providerMark, type MarkRef } from '../../art/marks.ts'
import { t } from '../../i18n/index.ts'

/*
 * What Faro thinks with, and how much, from the field she writes in (chat/ThinkWith.tsx): the small button beside
 * the microphone and the sheet it opens. Only what can be chosen right now is offered: the models of the programs
 * running on her Mac and of the cloud services she has already connected. Connecting a new one stays in Ajustes.
 * The same words and the same rules as Ajustes › Modelo de IA (ajustes/logic.ts), nothing decided twice.
 */

/** The agent whose model this is, with the little these lines need. */
export interface Thinker {
  provider?: string
  model?: string
  reasoning?: string
}

/** A place Faro can think with right now: a program on her Mac, or a cloud service she has connected. */
export interface ThinkPlace {
  /** Its tab: `local:<program>` on the Mac, the provider's id in the cloud. */
  key: string
  provider: string
  /** The Mac program that serves it (the catalog's id). */
  server?: string
  label: string
  local: boolean
  inUse: boolean
  /** A Mac program comes with its models; a cloud service's are read when its tab is opened. */
  models?: ModelInfo[]
  /** A Mac program's other names for a model it lists once (shared/host-models.ts). */
  aliases?: Record<string, string>
}

/**
 * The places, the one in use first: the Mac's programs that have a model loaded, then the cloud services that are
 * connected. A service she has disconnected is not a place to think with, even if it is the one in use (the sheet
 * says so in its own line: `thinkingTrouble`).
 */
export function thinkPlaces(main: Thinker | undefined, providers: ProviderLike[], catalog?: HostModelCatalog | null): ThinkPlace[] {
  const mac: ThinkPlace[] = (catalog?.servers ?? [])
    .filter((s) => s.models.length > 0)
    .map((s) => ({ key: `local:${s.id}`, provider: 'local', server: s.id, label: s.label, local: true, inUse: main?.provider === 'local' && catalog?.configuredServer === s.id, models: localModelRows(s.models, s.names), ...(s.aliases ? { aliases: s.aliases } : {}) }))
  const cloud: ThinkPlace[] = cloudProviders(providers)
    .filter(isOn)
    .map((p) => ({ key: p.id, provider: p.id, label: p.label, local: false, inUse: main?.provider === p.id }))
  const all = [...mac, ...cloud]
  return [...all.filter((p) => p.inUse), ...all.filter((p) => !p.inUse)]
}

/** The tab that is open: the one she chose while it is still there, else the one in use, else the first. */
export function openPlace(places: ThinkPlace[], chosen: string | undefined): ThinkPlace | undefined {
  return places.find((p) => p.key === chosen) ?? places.find((p) => p.inUse) ?? places[0]
}

/** The model to light in a place's list: the one in use, and only in the place that serves it (under the name it is listed by). */
export const litModel = (place: ThinkPlace, main: Thinker | undefined): string | undefined => (place.inUse ? listedName(place, main?.model) : undefined)

/** One step of how much it thinks: its bar, and whether the ink reaches it. */
export interface EffortStep {
  value: ModelEffort
  label: string
  /** How tall its bar stands: 0 for «nothing» (a dot on the line), up to 1 for the most this model can think. */
  height: number
  /** At or under the level in force. */
  lit: boolean
}

export interface EffortScale {
  steps: EffortStep[]
  chosen: 'auto' | ModelEffort
  /** The level in force: hers, or what «automatic» comes to with this model. */
  now: ModelEffort
  /** «Automático (normal)». */
  auto: string
  /** What is in force, in words. */
  word: string
}

/**
 * How much the model in use can think, as a scale of bars from nothing to its most: one per level it really takes
 * (`effortChoices`), inked up to the level in force. Null when the model gives no choice: then nothing is shown.
 */
export function effortScale(provider: string, model: string, wanted: string | undefined, info?: ModelInfo): EffortScale | null {
  const { options, chosen } = effortChoices(provider, model, wanted, info)
  if (!options.length) return null
  const [auto, ...levels] = options as [{ value: 'auto'; label: string }, ...{ value: ModelEffort; label: string }[]]
  const now = chosen === 'auto' ? resolveEffort(provider, model, 'auto', info) : chosen
  const thinking = levels.filter((l) => l.value !== 'off')
  const at = levels.findIndex((l) => l.value === now)
  const steps = levels.map((l, i) => ({
    value: l.value,
    label: l.label,
    height: l.value === 'off' ? 0 : (thinking.findIndex((o) => o.value === l.value) + 1) / thinking.length,
    lit: i <= at,
  }))
  return { steps, chosen, now, auto: auto.label, word: chosen === 'auto' ? auto.label : (levels.find((l) => l.value === chosen)?.label ?? auto.label) }
}

/** The scale as the button draws it: three small bars, some of them inked; softer when Faro chooses by itself. */
export interface ChipBars {
  lit: 0 | 1 | 2 | 3
  auto: boolean
}

export function chipBars(scale: EffortScale | null): ChipBars | null {
  if (!scale) return null
  const thinking = scale.steps.filter((s) => s.value !== 'off')
  const at = thinking.findIndex((s) => s.value === scale.now)
  const lit = at < 0 ? 0 : Math.max(1, Math.round(((at + 1) / thinking.length) * 3))
  return { lit: lit as ChipBars['lit'], auto: scale.chosen === 'auto' }
}

/**
 * A model's name, short enough for a button: the one whoever serves it gives it, when it is known; else a local one as
 * Faro reads its id, and a cloud one by its id without whoever publishes it («editor/modelo» is «modelo»).
 */
export function shortModelName(provider: string, model: string, label?: string): string {
  if (label && label !== model) return label
  if (provider === 'local') return localModelLabel(model)
  return model.slice(model.lastIndexOf('/') + 1) || model
}

/** What the button beside the microphone shows and says. */
export interface ThinkFace {
  mark: MarkRef
  /** The model, where there is room for words (the Mac). */
  name: string
  /** All of it in words, for a screen reader and for the pointer. */
  title: string
  bars: ChipBars | null
  /** Its service is no longer connected: with this model it cannot think. */
  trouble: boolean
}

/**
 * The button's face. Its drawing is the model's own when Faro draws it, else its service's; a local model whose
 * family has no drawing is the little screen: on her Mac. The bars only when the model lets her choose.
 */
export function thinkFace(main: Thinker | undefined, providers: ProviderLike[], info?: ModelInfo): ThinkFace {
  // No model yet: the plug, for what is still to be connected.
  if (!main?.provider) return { mark: providerMark(undefined), name: t('ajustes.sinModelo'), title: t('ajustes.sinModelo'), bars: null, trouble: false }
  const provider = providers.find((p) => p.id === main.provider)
  const label = provider?.label ?? main.provider
  const local = main.provider === 'local'
  const name = main.model ? shortModelName(main.provider, main.model, local ? localModelLabel(main.model, provider?.names) : info?.label) : label
  const mark = (main.model ? modelMark(main.provider, main.model, name) : undefined) ?? providerMark(main.provider, local ? undefined : label)
  // Until the list of services arrives nobody knows whether it is still connected: it is not said that it is not.
  if (provider && provider.configured !== undefined && !isOn(provider)) return { mark, name, title: thinkingTrouble(main, providers) || t('ajustes.modeloSinConectar', { label }), bars: null, trouble: true }
  const scale = main.model ? effortScale(main.provider, main.model, main.reasoning, info) : null
  const title = scale ? t('chat.piensoConCuanto', { model: name, level: scale.word }) : t('chat.piensoCon', { model: name })
  return { mark, name, title, bars: chipBars(scale), trouble: false }
}
