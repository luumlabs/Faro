import { useEffect, useMemo, useRef, useState } from 'react'
import { AnswerArt } from '../art/AnswerArt.tsx'
import { StepArt } from '../art/StepArt.tsx'
import { decideApproval, endOfToday, letter, LETTER_CHARS, LETTER_LINES, MODAL_SELECTOR, moneyHeader, needsCard, needsStrong, typingIn, yesWords, type AlwaysRule, type Decision } from '../api/approvals.ts'
import { fromBrowser, ownWords } from '../api/failed.ts'
import { approvalProof, haptic, parseMoney } from '../api/platform.ts'
import { useLink } from '../api/link.ts'
import { refreshState, toast, useStore, type Approval } from '../api/store.ts'
import { cardRows, clampText, keyAnswer, outsideSource } from '../components/approval-model.ts'
import { asking, fieldLabel, humanValue, visible } from '../components/approval-words.ts'
import { words } from '../components/chat/steps.ts'
import { stepKind } from '../components/chat/step-kind.ts'
import { currency } from '../fmt.ts'
import { t } from '../i18n/index.ts'
import { Icon } from './Icon.tsx'

/*
 * A permission. It comes only for what really needs one (money above all), so it says everything it takes to decide
 * without opening anything. Faro stops and asks, in its own voice, and under the question lies the thing itself: the
 * letter as it will leave, the message, the amount and who takes it, the command. What she sees is what she approves.
 *
 * Which rows it shows and which stay behind «Detalles», the warning about outside words, when the keys answer and what
 * can be approved are rules tested apart (components/approval-model.ts, api/approvals.ts): here they are only drawn.
 */

const MONO = new Set(['Carpeta'])

/** What is left when it is about to lapse (its last two minutes); null before. */
function useLastMinutes(until: string, windowMs = 120_000): number | null {
  const end = Date.parse(until)
  const [now, setNow] = useState(() => Date.now())
  const inWindow = end - now <= windowMs
  useEffect(() => {
    if (!Number.isFinite(end)) return
    if (!inWindow) {
      const wait = setTimeout(() => setNow(Date.now()), Math.max(0, end - Date.now() - windowMs) + 50)
      return () => clearTimeout(wait)
    }
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [inWindow, end, windowMs])
  return Number.isFinite(end) && inWindow ? Math.max(0, end - now) : null
}

/** A row: its name in the language on screen, and its whole value, with what cannot be seen made visible. */
function Row({ name, value, mono }: { name: string; value: string; mono?: boolean }) {
  return (
    <div className="permit-row">
      <dt>{fieldLabel(name)}</dt>
      <dd className={mono ? 'mono' : undefined}>
        <bdi>{visible(humanValue(name, value))}</bdi>
      </dd>
    </div>
  )
}

export function PermissionCard({ approval: a, keys = false }: { approval: Approval; keys?: boolean }) {
  const agent = useStore((s) => s.agents.find((x) => x.id === a.agentId))
  const messages = useStore((s) => (a.conversationId ? s.messages[a.conversationId] : undefined))
  const [busy, setBusy] = useState<Decision | null>(null)
  const [error, setError] = useState('')
  const [more, setMore] = useState(false)
  const [whole, setWhole] = useState(false)
  const [wholeLetter, setWholeLetter] = useState(false)
  const [always, setAlways] = useState(false)
  const [cap, setCap] = useState('')
  const armedAt = useRef(Date.now())
  const alive = useRef(true)
  const left = useLastMinutes(a.expiresAt)
  // Her answer travels to the Mac: it goes only on a link that is confirmed (api/link.ts). On a screen still coming
  // back from the cache the card is there to read, its answers greyed until the Mac has said this is still asked.
  const live = useLink() === 'live'
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const money = moneyHeader(a)
  const amount = money ? currency(money.amountCents / 100, money.currency) : ''
  const site = a.action.domain ?? a.action.merchant ?? a.details.Sitio
  const store = a.details.Tienda && String(a.details.Tienda).toLowerCase() !== String(site ?? '').toLowerCase() ? a.details.Tienda : undefined
  const noCard = needsCard(a)
  const rows = useMemo(() => cardRows(a.details, { money: !!money, pays: a.category === 'payments', site, store, noCard }), [a.details, a.category, money?.amountCents, site, store, noCard])
  const outside = outsideSource(a.tainted, messages)
  const offered = !!a.always?.offered && !noCard
  const proof = needsStrong(a, 'approve') ? approvalProof() : ''
  const name = agent?.name ?? 'Faro'

  const fail = (message: string) => {
    // Its card may have gone while she decided (it lapsed, it was decided elsewhere): the outcome is told all the same.
    if (alive.current) {
      setError(message)
      setBusy(null)
    } else toast(a.title, message, 'error')
  }
  const decide = async (decision: Decision, rule?: AlwaysRule) => {
    if (busy) return
    if (decision !== 'deny' && noCard) return void window.dispatchEvent(new CustomEvent('faro:open-settings', { detail: { level: 'cofre' } }))
    if (decision === 'always' && !offered) return
    if (!live) return
    setBusy(decision)
    setError('')
    try {
      await decideApproval(a, decision, rule)
      void haptic(decision === 'deny' ? 'light' : 'success')
      // The server's word takes the card away; if it was lost on the way, the state is read again.
      void refreshState().catch(() => undefined)
    } catch (e) {
      const status = (e as { status?: number } | null)?.status
      // It is no longer as the card shows it, or her answer did arrive and the way back was lost.
      if (status === 404 || status === 409 || fromBrowser(e)) void refreshState().catch(() => undefined)
      fail(ownWords(e, 'chat.noPudeResponder'))
    }
  }
  const alwaysRule = (today: boolean): AlwaysRule | null => {
    const conditions: AlwaysRule['conditions'] = {}
    if (money && cap.trim()) {
      const max = parseMoney(cap)
      if (!max) {
        setError(t('approvalCard.elMaximoNoEsUnNumeroValido'))
        return null
      }
      conditions.maxAmountCents = max
    }
    return today ? { conditions, expiresAt: endOfToday() } : { conditions }
  }

  // The keys count from when this card gets them, not from when it came: the press that answered the last one never
  // answers this one.
  useEffect(() => {
    if (keys) armedAt.current = Date.now()
  }, [keys, a.id])
  // ⌘↩ and Esc: only the card that has waited longest, only once it could be read, never while she writes in a field
  // nor with a sheet open over it.
  useEffect(() => {
    if (!keys) return
    const onKey = (e: KeyboardEvent) => {
      if (typingIn(e.target) || always || document.querySelector(MODAL_SELECTOR)) return
      if (!live) return
      const answer = keyAnswer(e, Date.now() - armedAt.current)
      if (!answer) return
      e.preventDefault()
      void decide(answer === 'yes' ? 'approve' : 'deny')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const run = rows.run.map(([k, v]) => [k, v.trim(), clampText(v)] as const)
  // The command is the thing itself; its folder and its network are said under it.
  const command = run.find(([k]) => k === 'Comando')
  const about = run.filter((r) => r !== command)
  const cut = run.some(([, , c]) => c.more)
  const body = rows.body ? letter(rows.body[1]) : ''
  const bodyClamp = clampText(body, LETTER_LINES, LETTER_CHARS)
  // What is bought and with which card, whose number is never parted from its name.
  const receipt = [String(a.details.Concepto ?? '').trim(), noCard ? '' : humanValue('Tarjeta', String(a.details.Tarjeta ?? '')).trim().replace(/ /g, '\u00a0')].filter(Boolean).join(' · ')
  const yes = noCard ? t('ui.anadirTarjeta') : money ? t('approvalCard.pagarAmount', { amount }) : yesWords(a)
  const { limit } = rows
  const hidden = rows.technical.length > 0 || !!rows.why
  const shows = !!money || !!limit || rows.lead.length > 0 || run.length > 0 || !!body
  const details = hidden && (
    <button type="button" className="permit-more" onClick={() => setMore(!more)} aria-expanded={more}>
      {t('ui.detalles')}
      <Icon name="chevron" size={11} className="chev" />
    </button>
  )

  const notes = (
    <>
      {rows.warns && (
        <p className="permit-note">
          <bdi>{visible(rows.warns)}</bdi>
        </p>
      )}
      {noCard && <p className="permit-note">{t('ui.sinTarjeta')}</p>}
      {a.carriesForgotten && <p className="permit-note">{t('approvalCard.llevaAlgoOlvidado')}</p>}
      {outside && <p className="permit-note">{t('approvalCard.estaConversacionIncluyeTexto', { outside: t(`approvalCard.${outside}`) })}</p>}
    </>
  )

  return (
    <article className="permit" role="group" aria-busy={!!busy} data-answered={busy ?? undefined} aria-label={`${t('ui.necesitaTuPermiso', { name })}: ${a.title}`}>
      <header className="permit-asks">
        <StepArt kind={stepKind({ name: a.tool, icon: words(a.tool)[1].icon })} drawn />
        <div className="permit-asked selectable">
          <p className="permit-question">
            <bdi>{visible(asking(a, rows, !!money))}</bdi>
          </p>
          {/* What is pressed, as the page itself names it, and where. */}
          {rows.at.length > 0 && (
            <p className="permit-of">
              {rows.at.map(([k, v], i) => (
                <span key={k}>
                  {i > 0 && ' · '}
                  <bdi>{visible(v.trim())}</bdi>
                </span>
              ))}
            </p>
          )}
          {/* Words only: one quiet sentence until the last half minute, and then the seconds. When it lapses never changes. */}
          {left !== null && <p className="permit-of">{left > 30_000 ? t('approvalCard.caducaEnseguida') : t('approvalCard.quedanCeilS', { ceil: Math.ceil(left / 1000) })}</p>}
        </div>
      </header>

      {!shows && notes}
      {(shows || hidden) && (
        <div className="permit-thing selectable" data-bare={shows ? undefined : ''}>
          {money && (
            <p className="permit-sum">
              {/* The amount alone on its line; under it, who is paid and where: the name she knows first, then the site. */}
              <span className="permit-amount">{amount}</span>
              {store || site ? (
                <span className="permit-where">
                  {store ? <bdi>{visible(store)}</bdi> : null}
                  {store && site ? ' · ' : null}
                  {site ? (
                    <b className="permit-site">
                      <bdi>{visible(String(site))}</bdi>
                    </b>
                  ) : null}
                </span>
              ) : null}
              {receipt && (
                <span className="permit-of">
                  <bdi>{visible(receipt)}</bdi>
                </span>
              )}
            </p>
          )}
          {limit && (
            <p className="permit-sum">
              <span className="permit-of">{fieldLabel(limit.cap[0])}</span>
              <span className="permit-amount">
                <bdi>{visible(limit.cap[1])}</bdi>
              </span>
              {limit.what && (
                <span className="permit-where">
                  <bdi>{visible(limit.what[1])}</bdi>
                </span>
              )}
            </p>
          )}
          {command && (
            <p className="permit-command">
              <span className="sr">{fieldLabel(command[0])}: </span>
              <bdi>{visible(whole || !command[2].more ? command[1] : `${command[2].shown}…`)}</bdi>
            </p>
          )}
          {(rows.lead.length > 0 || about.length > 0) && (
            <dl className="permit-rows">
              {rows.lead.map(([k, v]) => (
                <Row key={k} name={k} value={v} />
              ))}
              {about.map(([k, v, c]) => (
                <Row key={k} name={k} value={whole || !c.more ? v : `${c.shown}…`} mono={MONO.has(k)} />
              ))}
            </dl>
          )}
          {cut && (
            <button type="button" className="link" onClick={() => setWhole(!whole)} aria-expanded={whole}>
              {whole ? t('approvalCard.verMenos') : t('approvalCard.verEntero')}
            </button>
          )}
          {body && (
            <div className="permit-letter">
              <p>
                <bdi>{visible(wholeLetter || !bodyClamp.more ? body : `${bodyClamp.shown}…`)}</bdi>
              </p>
              {bodyClamp.more && (
                <button type="button" className="link" onClick={() => setWholeLetter(!wholeLetter)} aria-expanded={wholeLetter}>
                  {wholeLetter ? t('approvalCard.verMenos') : t('approvalCard.verEntero')}
                </button>
              )}
            </div>
          )}
          {details}
          {more && (
            <dl className="permit-rows permit-how">
              {rows.technical.map(([k, v]) => (
                <Row key={k} name={k} value={v} />
              ))}
              {rows.why && <Row name={t('ui.porQue')} value={rows.why} />}
            </dl>
          )}
        </div>
      )}

      {shows && notes}

      {always && offered ? (
        <div className="permit-always rise">
          <p>{a.always?.scope ?? t('ui.siempreEsto')}</p>
          {a.always?.caveat && <p className="faint">{a.always.caveat}</p>}
          {money && (
            <label className="permit-cap">
              {t('ui.hastaPorCompra')}
              <input
                inputMode="decimal"
                value={cap}
                onChange={(e) => setCap(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    setAlways(false)
                  }
                }}
                placeholder={amount}
              />
            </label>
          )}
          <div className="permit-answers">
            <button type="button" className="btn primary" autoFocus disabled={!!busy || !live} aria-label={proof ? `${t('approvalCard.siempre')} · ${proof}` : undefined} onClick={() => { const r = alwaysRule(false); if (r) void decide('always', r) }}>
              {t('approvalCard.siempre')}
            </button>
            <button type="button" className="btn" disabled={!!busy || !live} onClick={() => { const r = alwaysRule(true); if (r) void decide('always', r) }}>
              {t('ui.soloHoy')}
            </button>
            <button type="button" className="btn quiet" onClick={() => setAlways(false)}>
              {t('ui.volver')}
            </button>
          </div>
        </div>
      ) : (
        <div className="permit-answers">
          <button type="button" className="btn primary" disabled={!!busy || (!noCard && !live)} aria-label={proof && !noCard ? `${yes} · ${proof}` : undefined} onClick={() => void decide('approve')}>
            {busy === 'approve' && <AnswerArt act="chosen" size={16} />}
            {yes}
          </button>
          <button type="button" className="btn" disabled={!!busy || !live} onClick={() => void decide('deny')}>
            {t('approvalCard.ahoraNo')}
          </button>
          {offered && (
            <button type="button" className="btn quiet" disabled={!!busy} onClick={() => setAlways(true)}>
              {t('ui.noPreguntesMas')}
            </button>
          )}
          {proof && !noCard && (
            <span className="permit-proof">{proof}</span>
          )}
        </div>
      )}
      {error && (
        <p className="ask-error" role="alert">
          {error}
        </p>
      )}
    </article>
  )
}
