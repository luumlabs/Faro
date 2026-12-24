import { useEffect, useState } from 'react'
import { answerAsk, LooksSecret, type Ask } from '../api/asks.ts'
import { askContract, choiceOnly, vaultReviewRequired } from '../api/ask-policy.ts'
import { MODAL_SELECTOR } from '../api/approvals.ts'
import { ownWords } from '../api/failed.ts'
import { useLink } from '../api/link.ts'
import { haptic } from '../api/platform.ts'
import { toast, useStore } from '../api/store.ts'
import { visible } from '../components/approval-words.ts'
import { AnswerArt } from '../art/AnswerArt.tsx'
import { clock, dayShort } from '../fmt.ts'
import { t } from '../i18n/index.ts'

/*
 * A question of Faro's: the sentence, why it asks if that is needed, and its answers, the one it recommends first. It
 * can be answered in her own words or left for later, except those that only take buttons.
 *
 * A review of changes in the Cofre is another kind of question: it shows each change whole (which entry, of which
 * account, how it is and how it would be, or that it is deleted, with its sites and when it was saved) and is only
 * answered with its buttons, with the seal of the card she saw. If several entries match what she asked to delete, each
 * has its «Borrar esta» and none is recommended: she chooses.
 */

/** What she was writing, by question: if the answer does not get there, the card comes back with her words. */
const kept = new Map<string, string>()

function Sites({ sites }: { sites: string[] }) {
  if (!sites.length) return <span className="faint">{t('choiceCard.vaultNoSites')}</span>
  return (
    <>
      {sites.map((s, i) => (
        <div key={i}>
          <bdi>{visible(s)}</bdi>
        </div>
      ))}
    </>
  )
}

type Picker = { busy: boolean; choose: (option: string) => void }
type Change = NonNullable<Ask['vaultEdit']>['changes'][number]

/** One entry of the review: how it is and how it would be, or that it goes (its sites and when it was saved). */
function VaultChange({ c, picking, option, pick }: { c: Change; picking: boolean; option?: { id: string; label: string }; pick?: Picker }) {
  return (
    <div className="vault-change">
      <p className="vault-item">
        <bdi>{visible(c.name)}</bdi>
        {c.username !== null && (
          <span className="faint">
            {' · '}
            {t('choiceCard.vaultAccount')}: <bdi>{visible(c.username)}</bdi>
          </span>
        )}
      </p>
      {c.remove && (
        <dl className="ask-rows">
          {c.currentSites.length > 0 && (
            <div className="ask-row">
              <dt>{t('choiceCard.vaultSites')}</dt>
              <dd>
                <Sites sites={c.currentSites} />
              </dd>
            </div>
          )}
          {c.savedAt && (
            <div className="ask-row">
              <dt>{t('choiceCard.vaultSavedAt')}</dt>
              <dd>{`${dayShort(c.savedAt)} · ${clock(c.savedAt)}`}</dd>
            </div>
          )}
          {!picking && (
            <div className="ask-row">
              <dt>{t('choiceCard.vaultAfter')}</dt>
              <dd>{t('choiceCard.vaultRemoved')}</dd>
            </div>
          )}
        </dl>
      )}
      {c.pass && <p className="ask-note">{t('choiceCard.vaultFromPass')}</p>}
      {option && pick && (
        <div className="ask-answers">
          <button type="button" className="btn" disabled={pick.busy} aria-label={visible(option.label)} onClick={() => pick.choose(option.id)}>
            {t('choiceCard.vaultPickThis')}
          </button>
        </div>
      )}
      {c.newName !== undefined && (
        <dl className="ask-rows">
          <div className="ask-row">
            <dt>{`${t('choiceCard.vaultName')} · ${t('choiceCard.vaultCurrent')}`}</dt>
            <dd>
              <bdi>{visible(c.name)}</bdi>
            </dd>
          </div>
          <div className="ask-row">
            <dt>{t('choiceCard.vaultAfter')}</dt>
            <dd>
              <bdi>{visible(c.newName)}</bdi>
            </dd>
          </div>
        </dl>
      )}
      {c.sites !== undefined && (
        <>
          <dl className="ask-rows">
            <div className="ask-row">
              <dt>{`${t('choiceCard.vaultSites')} · ${t('choiceCard.vaultCurrent')}`}</dt>
              <dd>
                <Sites sites={c.currentSites} />
              </dd>
            </div>
            <div className="ask-row">
              <dt>{t('choiceCard.vaultAfter')}</dt>
              <dd>
                <Sites sites={c.sites} />
              </dd>
            </div>
          </dl>
          <p className="ask-note">{t('choiceCard.vaultReplaceSites')}</p>
        </>
      )}
    </div>
  )
}

/** «Borrar esta» on each entry of a card that asks her which one to delete. */
const isPick = (id: string) => id.startsWith('vault-pick-')

function VaultChanges({ ask, pick }: { ask: Ask; pick?: Picker }) {
  const review = ask.vaultEdit!
  const picking = !!review.pick
  const removing = review.changes.filter((c) => c.remove).length
  return (
    <section className="vault-changes selectable" aria-label={t('choiceCard.vaultChanges')}>
      {review.changes.map((c, i) => (
        <VaultChange key={c.itemId} c={c} picking={picking} option={picking ? ask.options.find((o) => o.id === `vault-pick-${i}`) : undefined} pick={pick} />
      ))}
      {removing > 0 && !picking && <p className="ask-note">{t('choiceCard.vaultRemoveForGood', { n: removing })}</p>}
    </section>
  )
}

function Answers({ ask }: { ask: Ask }) {
  const [busy, setBusy] = useState(false)
  const [picked, setPicked] = useState<string | null>(null)
  const [error, setError] = useState('')
  // Her words read as a password and did not go: the sentence that says so offers «Enviar tal cual».
  const [asWritten, setAsWritten] = useState(false)
  const [writing, setWriting] = useState(() => !!kept.get(ask.id))
  // Left with the keys, the field gives the focus back to the answer that opened it.
  const [left, setLeft] = useState(false)
  const leave = (byKeys: boolean) => {
    setLeft(byKeys)
    setWriting(false)
  }
  const [text, setText] = useState(() => kept.get(ask.id) ?? '')
  // An answer travels to the Mac: it goes only on a link that is confirmed (api/link.ts). On a screen still coming
  // back from the cache she can read the question and start writing; the answers wait, greyed, for the Mac.
  const live = useLink() === 'live'
  const buttonsOnly = choiceOnly(ask)
  const review = vaultReviewRequired(ask)
  // The recommended one goes first and stands out; with none, the first one does.
  const options = [...ask.options].sort((a, b) => Number(b.recommended) - Number(a.recommended))
  const first = options.find((o) => o.recommended) ?? options[0]

  useEffect(() => {
    if (text.trim()) kept.set(ask.id, text)
    else kept.delete(ask.id)
  }, [ask.id, text])

  const answer = async (choice: Parameters<typeof answerAsk>[1]) => {
    if (busy || !live) return
    setBusy(true)
    setPicked('option' in choice ? choice.option : 'later' in choice ? '__later__' : '__text__')
    setError('')
    setAsWritten(false)
    try {
      await answerAsk(ask.id, choice, ask.vaultEdit?.token)
      kept.delete(ask.id)
      void haptic('success')
    } catch (e) {
      const message = ownWords(e, 'chat.noPudeResponder')
      // Refused by the server (because it looked like a password, say): what she wrote is not kept for later.
      const status = (e as { status?: number })?.status
      if (typeof status === 'number' && status >= 400 && status < 500) kept.delete(ask.id)
      // It read as a password and never left this screen: her words stay in the field, and the sentence says so there.
      if (e instanceof LooksSecret) setAsWritten(e.asWritten)
      // The card goes while the answer travels and comes back if it did not get there: the reason is said where it
      // can be seen.
      else toast(ask.question.slice(0, 80), message, 'error')
      setError(message)
      setPicked(null)
      setBusy(false)
    }
  }

  // A review of the Cofre that does not bring its changes cannot be decided from here.
  if (review && !ask.vaultEdit) return <p className="ask-note">{t('choiceCard.vaultOpenFullReview')}</p>
  // Choosing which one to delete: each entry with its button, and down here only «Ninguna».
  const picking = !!ask.vaultEdit?.pick
  if (writing && !buttonsOnly && !review)
    return (
      <form
        className="ask-write rise"
        onSubmit={(e) => {
          e.preventDefault()
          if (text.trim()) void answer({ text: text.trim() })
        }}
      >
        <input
          autoFocus
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            // Changed words are not the ones it held: the offer to send those as written goes with its sentence.
            if (asWritten) {
              setAsWritten(false)
              setError('')
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !document.querySelector(MODAL_SELECTOR)) {
              e.preventDefault()
              e.stopPropagation()
              leave(true)
            }
          }}
          placeholder={t('ui.tuRespuesta')}
          aria-label={t('ui.tuRespuesta')}
          maxLength={1000}
        />
        <button type="submit" className="btn primary" disabled={busy || !live || !text.trim()}>
          {t('ui.responder')}
        </button>
        <button type="button" className="btn quiet" onClick={(e) => leave(!e.detail)}>
          {t('ui.volver')}
        </button>
        {error && (
          <p className="ask-error" role="alert">
            {error}
            {asWritten && (
              <>
                {' '}
                <button type="button" className="link" disabled={busy || !live || !text.trim()} onClick={() => void answer({ text: text.trim(), plain: true })}>
                  {t('chat.enviarTalCual')}
                </button>
              </>
            )}
          </p>
        )}
      </form>
    )
  return (
    <>
      {picking && <VaultChanges ask={ask} pick={{ busy: busy || !live, choose: (option) => void answer({ option }) }} />}
      <div className="ask-answers">
        {options.filter((o) => !(picking && isPick(o.id))).map((o) => (
          <button key={o.id} type="button" className={`btn${o === first ? ' primary' : ''}${picked === o.id ? ' picked' : ''}`} disabled={busy || !live} aria-label={o.recommended ? `${o.label} (${t('ui.recomendada')})` : undefined} onClick={() => void answer({ option: o.id })}>
            {picked === o.id && <AnswerArt act="chosen" size={16} />}
            <bdi>{visible(o.label)}</bdi>
          </button>
        ))}
        {!buttonsOnly && !review && (
          <span className="ask-rest">
            <button type="button" className="btn quiet" autoFocus={left} disabled={busy} onClick={() => setWriting(true)}>
              {t('ui.otraCosa')}
            </button>
            <button type="button" className="btn quiet" disabled={busy || !live} onClick={() => void answer({ later: true })}>
              {t('ui.masTarde')}
            </button>
          </span>
        )}
      </div>
      {error && (
        <p className="ask-error" role="alert">
          {error}
        </p>
      )}
    </>
  )
}

/**
 * `inChat`: inside the conversation, a doubt of Faro's is something it says, with no sheet around it: the question in
 * its voice and the answers under it, small. A review of the Cofre is still its whole card.
 */
export function AskCard({ ask, inChat = false }: { ask: Ask; inChat?: boolean }) {
  const agent = useStore((s) => s.agents.find((x) => x.id === ask.agentId))
  // A question already answered, withdrawn or expired offers no live buttons.
  if (ask.status !== 'open') return null
  const talk = inChat && !vaultReviewRequired(ask)
  return (
    <article className={`ask${talk ? ' talk' : ''}`} role="group" aria-label={`${agent?.name ?? 'Faro'}: ${ask.question}`}>
      <p className="ask-what selectable">
        <bdi>{visible(ask.question)}</bdi>
      </p>
      {ask.why && (
        <p className="ask-why selectable">
          <bdi>{visible(ask.why)}</bdi>
        </p>
      )}
      {vaultReviewRequired(ask) && ask.vaultEdit && !ask.vaultEdit.pick && <VaultChanges ask={ask} />}
      {/*
        * If what is asked or how it can be answered changes, what was written and what was chosen start from nothing.
        */}
      <Answers key={askContract(ask)} ask={ask} />
    </article>
  )
}
