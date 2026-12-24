import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { AnswerArt } from '../art/AnswerArt.tsx'
import { SettingArt } from '../art/SettingArt.tsx'
import { Mark } from '../art/Marks.tsx'
import { providerMark, type MarkRef } from '../art/marks.ts'
import { cutOff, useLink, type Link } from '../api/link.ts'
import { haptic } from '../api/platform.ts'
import { again, api, loadMessages, useStore } from '../api/store.ts'
import { visible } from '../components/approval-words.ts'
import { accountComplete, accountFields, accountHeading, accountSites, cancelledVaultReceipt, mergeVaultRequests, requestPending, savedChatLogin, savedVaultReceipt, saveProblem, type LoginPrefill } from '../components/chat/vault-create.ts'
import { formFailure, formOutcome, formPending, newerForm } from '../components/chat/private-form.ts'
import { KEY_SENTENCE, keyComplete, keyFields } from '../components/chat/proton-key.ts'
import { PROVIDER_KEY_SENTENCE, PROVIDER_OFFER_SENTENCE, providerKeyComplete, providerKeyField, providerOfferLines } from '../components/chat/provider-key.ts'
import { t } from '../i18n/index.ts'
import { CredentialMethod } from '../ui/CredentialMethod.tsx'
import type { PrivateForm } from '../../../shared/private-form.ts'
import { readProtonKeyAnswer, readProtonKeyRequest, type ProtonKeyRequest } from '../../../shared/proton-key.ts'
import { readProviderKeyAnswer, readProviderKeyRequest, type ProviderKeyRequest } from '../../../shared/provider-key.ts'
import type { VaultCreateRequest, VaultSiteNotes } from '../../../shared/vault-create.ts'

/*
 * The private forms of a conversation: an account Faro prepared for her to review (`vault_prepare_account`), a
 * login she started to give while talking, a model provider's key (`provider_connect`), and the password Proton Mail
 * Bridge shows her, which Faro asks for while connecting her Proton mail (`proton_connect`).
 *
 * They are the same kind of small form inside the thread. Its fields never pass through React state: they are read from the
 * form when she sends it, go straight to their route, and the password's field is emptied the moment the request
 * ends, whether it went well or not. What the server answers is said as a fixed sentence chosen by its status —
 * never the server's text, which could repeat what she typed. Nothing is put in a bubble, a draft or a notice.
 *
 * An account Faro prepared is named by its SITE, never by the name the model gave it, and every site it would be
 * usable on is a line of its own, whole: she can take one away, or change them in her own field, filled with them. A
 * site she did not write in the chat is said to be Faro's proposal, and one new to her or named like another she knows,
 * prominently. The model's name is neither shown nor saved.
 */

type Method = 'password' | 'email_code'
type Fields = ReturnType<typeof accountFields>

const PROBLEM = { missing: 'chat.cuentaFaltanDatos', changed: 'chat.cuentaYaNo', failed: 'chat.cuentaNoPude', unproven: 'chat.cuentaSinFaceId' } as const

/**
 * The link as a secret needs it: it goes only on a confirmed one (`linked`), never held for it (api/link.ts), and
 * until then its button waits, greyed. «Sin conexión» is said only once she is cut off (`cut`), not while the phone
 * comes back.
 */
function useReach() {
  const online = useStore((s) => s.conn === 'online')
  const link = useLink()
  return { link, linked: link === 'live' && online, cut: cutOff(link, online) }
}

/** What a private form is sending, and the one word for what went wrong with it, if something did. */
function useSending<P extends string>(failure: (status: number | undefined, errorName?: string) => P) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<P | ''>('')
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const run = async (work: () => Promise<P | void> | void, form?: HTMLFormElement) => {
    setBusy(true)
    setProblem('')
    let wrong: P | void
    try {
      wrong = await work()
    } catch (e) {
      wrong = failure((e as { status?: number } | null)?.status, (e as { name?: string } | null)?.name)
    } finally {
      // The secret does not stay in its field a moment longer than the request.
      if (form) for (const el of Array.from(form.elements)) if (el instanceof HTMLInputElement && el.type === 'password') el.value = ''
    }
    void haptic(wrong ? 'warning' : 'success')
    if (!alive.current) return
    setProblem(wrong || '')
    setBusy(false)
  }
  return { busy, problem, setProblem, run }
}

/** What a form holds as she sends it, by the name of each field. */
const valuesOf = (form: HTMLFormElement) => Object.fromEntries([...new FormData(form).entries()].map(([k, v]) => [k, typeof v === 'string' ? v : '']))

/**
 * «Sin conexión» under a private form. On a device that waits for its base (`away`) App.tsx has already said it to a
 * screen reader, once: here it is only shown. Where the link is always live (the web, the Mac app) and the socket is
 * down, nothing else says it: there it is an alert, as it always was.
 */
function OutOfReach({ link }: { link: Link }) {
  const server = useStore((s) => s.host === 'server')
  return (
    <p className="ask-error" role={link === 'away' ? undefined : 'alert'}>
      {t(server ? 'chat.sinConexionConTuBase' : 'chat.vivoSinConexion')}
    </p>
  )
}

function CredentialCard({ title, titleMark, description, note, busy, children }: { title: string; titleMark?: MarkRef; description?: string; note?: string; busy?: boolean; children: ReactNode }) {
  return (
    <article className="private-card" aria-label={title} aria-busy={busy}>
      <header className="private-heading">
        <SettingArt name="cofre" size={32} />
        <div>
          <h3>{titleMark && <Mark mark={titleMark} className="mk-credential" />}{title}</h3>
          {description && <p className="private-description">{description}</p>}
          {note && <p className="private-detail">{note}</p>}
        </div>
      </header>
      {children}
    </article>
  )
}

/** One private field. `known` is what is already known of it (a site, an address): a secret's field starts empty, always. */
function Field({ name, label, known, secret, email }: { name: string; label: string; known?: string; secret?: boolean; email?: boolean }) {
  const inputId = useId()
  const [revealed, setRevealed] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const el = inputRef.current
    if (!secret || !el) return
    const form = el.form
    // A keyboard submission must remask the field before React handles validation or signing.
    const hide = () => {
      el.type = 'password'
      setRevealed(false)
    }
    form?.addEventListener('submit', hide)
    return () => {
      form?.removeEventListener('submit', hide)
      el.value = ''
    }
  }, [secret])
  return (
    <div className="private-field">
      <label htmlFor={inputId}>{label}</label>
      <span className={`private-input-wrap${secret ? ' has-eye' : ''}`}>
        <input
          id={inputId}
          ref={inputRef}
          name={name}
          type={secret && !revealed ? 'password' : 'text'}
          defaultValue={secret ? undefined : known}
          inputMode={email ? 'email' : undefined}
          autoComplete={secret ? 'new-password' : 'off'}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={secret ? 10000 : 1000}
          data-secret={secret ? '' : undefined}
          data-1p-ignore=""
          data-lpignore="true"
        />
        {secret && (
          <button
            type="button"
            className="private-eye"
            aria-label={revealed ? t('chat.ocultarContrasena') : t('chat.mostrarContrasena')}
            onClick={() => setRevealed((v) => !v)}
          >
            {revealed ? (
              <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path d="M3.2 3.2 16.8 16.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                <path d="M8.4 5.2A7.7 7.7 0 0 1 10 5c4.2 0 7.2 3.3 8 5-.4.8-1.2 2-2.5 3.1M6.3 6.5C4.4 7.6 3.2 9.1 2 10c.8 1.7 3.8 5 8 5 1.1 0 2.1-.2 3-.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path d="M2 10c.9-2 3.8-5 8-5s7.1 3 8 5c-.9 2-3.8 5-8 5s-7.1-3-8-5Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                <circle cx="10" cy="10" r="2.4" stroke="currentColor" strokeWidth="1.6" />
              </svg>
            )}
          </button>
        )}
      </span>
    </div>
  )
}

/**
 * What Faro proposed of the sites, said before she saves; one new to her or a look-alike, prominently. Only of the
 * lines still there (`shown`): one she took away is not hers to check. Each names its site, so it still says the
 * truth while she changes them in her own field.
 */
function SiteNotes({ notes, shown }: { notes: VaultSiteNotes; shown: string[] }) {
  const left = (list: string[]) => list.filter((s) => shown.includes(s))
  const proposed = left(notes.proposed)
  if (!proposed.length) return null
  return (
    <div className="private-notes">
      <p>{t('chat.cuentaSitioPropuesto', { n: proposed.length })}</p>
      {left(notes.unfamiliar).map((site) => (
        <p key={`new:${site}`} role="note">
          {t('chat.cuentaSitioNuevo', { site: visible(site) })}
        </p>
      ))}
      {left(notes.lookalike).map((site) => (
        <p key={`like:${site}`} role="note">
          {t('chat.cuentaSitioParecido', { site: visible(site) })}
        </p>
      ))}
    </div>
  )
}

function AccountForm({
  initial,
  prepared,
  notes,
  saveWord,
  cancelWord,
  save,
  cancel,
  closeOnly = false,
  asWritten,
}: {
  initial: { domain?: string; username?: string; authMethod?: Method }
  /** The sites of an account Faro prepared: lines instead of a field, until she chooses to change them. */
  prepared?: string[]
  /** Which of them Faro proposed without her writing them (server/src/services/vault-create.ts). */
  notes?: VaultSiteNotes
  saveWord: string
  cancelWord: string
  /** Sends what the form holds; throws (with the server's status) when it was not saved. */
  save: (fields: Fields) => Promise<void>
  /** «No» for this form; throws when the server did not take it. */
  cancel: () => Promise<void> | void
  /** Its «No» only closes it here (nothing to tell the Mac), so it does not wait for the link. */
  closeOnly?: boolean
  /** «Enviar tal cual»: only on the form her own message opened; the form leaves and her words go as she wrote them. */
  asWritten?: () => void
}) {
  const { link, linked, cut } = useReach()
  const { busy, problem, setProblem, run } = useSending(saveProblem)
  const [method, setMethod] = useState<Method>(initial.authMethod === 'email_code' ? 'email_code' : 'password')
  // Sites are no secret: the ones Faro proposed are kept here so she can take one away.
  const [sites, setSites] = useState(prepared ?? [])
  // «Cambiar»: they become her own field, filled with them.
  const [editing, setEditing] = useState(false)
  const fixed = sites.length > 0 && !editing
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (busy || !linked) return
    const form = e.currentTarget
    const fields = accountFields({ ...valuesOf(form), ...(fixed ? { domain: sites.join(', ') } : {}), authMethod: method })
    if (!accountComplete(fields)) return setProblem('missing')
    void run(() => save(fields), form)
  }
  return (
    <form className="private" autoComplete="off" noValidate onSubmit={submit} aria-busy={busy}>
      <fieldset className="private-fields" disabled={busy}>
        {fixed ? (
          <div className="private-field">
            <span>{t('chat.cuentaSitios', { n: sites.length })}</span>
            <ul className="private-sites">
              {sites.map((site) => (
                <li key={site}>
                  <span className="selectable">{visible(site)}</span>
                  {sites.length > 1 && (
                    <button type="button" className="link" aria-label={t('chat.cuentaQuitarSitioDe', { site: visible(site) })} onClick={() => setSites((list) => (list.length > 1 ? list.filter((s) => s !== site) : list))}>
                      {t('chat.cuentaQuitarSitio')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
            <div className="private-site-footer">
              <span className="private-detail">{t('chat.cuentaSoloAqui', { n: sites.length })}</span>
              <button type="button" className="link" onClick={() => setEditing(true)}>
                {t('chat.cuentaCambiarSitio', { n: sites.length })}
              </button>
            </div>
          </div>
        ) : editing ? (
          <Field name="domain" label={t('chat.cuentaSitio')} known={sites.join(', ')} />
        ) : (
          <Field name="domain" label={t('chat.cuentaSitio')} known={initial.domain} />
        )}
        {notes && <SiteNotes notes={notes} shown={sites} />}
        <CredentialMethod method={method} choose={setMethod} />
        <Field name="username" label={method === 'email_code' ? t('chat.cuentaCorreo') : t('chat.cuentaUsuario')} known={initial.username} email={method === 'email_code'} />
        {/* Leaving the password method takes its field out of the page, and what it held with it. */}
        {method === 'password' && <Field name="password" label={t('chat.cuentaContrasena')} secret />}
      </fieldset>
      {method === 'email_code' && <p className="private-detail">{t('chat.cuentaCodigoLuego')}</p>}
      <div className="ask-answers">
        <button type="submit" className="btn primary" disabled={busy || !linked}>
          {busy ? t('chat.cuentaGuardando') : saveWord}
        </button>
        <button type="button" className="btn quiet" disabled={busy || (!closeOnly && link !== 'live')} onClick={() => void run(cancel)}>
          {cancelWord}
        </button>
      </div>
      {asWritten && (
        <button type="button" className="link private-as-written" disabled={busy || link !== 'live'} onClick={asWritten}>
          {t('chat.enviarTalCual')}
        </button>
      )}
      {problem && (
        <p className="ask-error" role="alert">
          {t(PROBLEM[problem])}
        </p>
      )}
      {!problem && cut && <OutOfReach link={link} />}
    </form>
  )
}

/**
 * A login she began to give while talking: her words looked like a password, so they made no bubble and no draft;
 * what was missing is asked here, privately. `prefill` carries only a site and an email address, never the secret.
 * `onAsWritten`: they were no password, and «Enviar tal cual» sends them as she wrote them (the view holds them).
 */
export function ChatLogin({ conversationId, prefill, requestId: first, onClose, onAsWritten }: { conversationId: string; prefill: LoginPrefill; requestId?: string; onClose: () => void; onAsWritten?: () => void }) {
  // One id for this form: sending it twice (a slow answer, a second tap) saves one account.
  const requestId = useRef('')
  if (!requestId.current) requestId.current = first ?? crypto.randomUUID()
  return (
    <CredentialCard title={t('chat.cuentaParaTuCofre')} description={t('chat.cuentaEscribelaAqui')} note={t('chat.cuentaLoDeAntesNo')}>
      <AccountForm
        initial={prefill}
        saveWord={t('chat.cuentaGuardar')}
        cancelWord={t('chat.cuentaAhoraNo')}
        cancel={onClose}
        closeOnly
        save={async (fields) => {
          const answer = await api().signed('POST', `/api/conversations/${encodeURIComponent(conversationId)}/credentials`, { ...fields, requestId: requestId.current })
          if (!savedChatLogin(answer)) throw new Error('')
          // Its receipts are ordinary messages: «guardada» is said by the conversation, not by this form.
          void loadMessages(conversationId).catch(() => undefined)
          onClose()
        }}
        asWritten={onAsWritten}
      />
    </CredentialCard>
  )
}

/**
 * A whole login she wrote went straight to the Cofre, and its receipts above say so. If it was a message for Faro
 * after all, one quiet word sends it as she wrote it; the account stays in the Cofre, where she can delete it.
 */
export function TakenWhole({ onAsWritten }: { onAsWritten: () => void }) {
  // Words that read as a password are never held for the link (api/link.ts): they go only on a confirmed one.
  const live = useLink() === 'live'
  return (
    <p className="row mark private-line">
      <span>{t('chat.talCualEraParaMi')}</span>
      <button type="button" className="link" disabled={!live} onClick={onAsWritten}>
        {t('chat.enviarTalCual')}
      </button>
    </p>
  )
}

/** How long «Guardada en tu Cofre» or «ya está conectado» stays under the conversation. */
const SAVED_SHOWN_MS = 6000

/** Her last message here, once the Mac has it. */
const useLastOfHers = (conversationId: string) => useStore((s) => (s.messages[conversationId] ?? []).findLast((m) => m.role === 'user' && !m.hidden && !m.pending && !m.failed)?.id ?? '')

/**
 * What was just saved, said for a moment where its form was: it leaves by itself, and at once when the conversation
 * goes on (her next message), so it never stays under everything that is said afterwards.
 */
function useSaid(conversationId: string) {
  const asked = useLastOfHers(conversationId)
  const [said, setSaid] = useState<string[]>([])
  useEffect(() => {
    if (!said.length) return
    const id = window.setTimeout(() => setSaid([]), SAVED_SHOWN_MS)
    return () => window.clearTimeout(id)
  }, [said])
  useEffect(() => setSaid([]), [asked])
  const lines = said.map((words, i) => (
    <p key={i} className="row mark private-line" role="status">
      <AnswerArt act="saved" size={16} />
      <span>{words}</span>
    </p>
  ))
  return { lines, say: (words: string) => setSaid((list) => [...list, words]) }
}

interface Kind<R> {
  /** What waits in a conversation: a list, or `{ request }` where there is one at a time. */
  path: string
  /** Brings each of them as it is opened, renewed or closed. */
  event: string
  merge: (held: R[], incoming: unknown[]) => R[]
  /** Still hers to fill in, by this clock. */
  waits: (request: R) => boolean
  /** They are read again when it changes. */
  anew?: string
}

/**
 * The forms of one kind the Mac keeps open in this conversation: read on opening and on every reconnect, and kept
 * current by their event. A read that does not get there is tried again while the link holds. One that expires, is
 * cancelled or is answered somewhere else simply leaves; `close` takes away the one she just answered here.
 */
function useRequests<R extends { expiresAt: string }>(conversationId: string, { path, event, merge, waits, anew = '' }: Kind<R>) {
  const [held, setHeld] = useState<R[]>([])
  const now = useRef({ held, merge })
  now.current = { held, merge }
  const clientEpoch = useStore((s) => s.clientEpoch)
  useEffect(() => {
    let client: ReturnType<typeof api>
    try {
      client = api()
    } catch {
      return
    }
    let last = 0
    const load = () => {
      const mine = ++last
      void again(async () => {
        if (mine !== last) return
        const before = now.current.held
        const answer = await client.get<unknown>(`${path}?conversation=${encodeURIComponent(conversationId)}`)
        if (mine !== last) return
        const found = Array.isArray(answer) ? answer : [(answer as { request?: unknown } | null)?.request]
        // The answer is all there is, but for what its event brought while it was on its way.
        setHeld((list) => now.current.merge(list.filter((r) => !before.includes(r)), found))
      }, () => false, true)
    }
    const off = client.on((e) => {
      if (e.type === 'ready') load()
      else if (e.type === event) setHeld((list) => now.current.merge(list, [e.request]))
    })
    load()
    return () => {
      last++
      off()
    }
  }, [conversationId, clientEpoch, anew])

  // One that runs out of time while on screen leaves at that moment, not at the next event.
  const [, tick] = useState(0)
  const waiting = held.filter((r) => waits(r))
  const next = waiting.length ? Math.min(...waiting.map((r) => Date.parse(r.expiresAt))) : 0
  useEffect(() => {
    if (!next) return
    const id = window.setTimeout(() => tick((n) => n + 1), Math.min(Math.max(0, next - Date.now()) + 50, 2_147_000_000))
    return () => window.clearTimeout(id)
  }, [next])

  const close = (request: unknown) => {
    setHeld((list) => merge(list, [request]))
    // What is said of it is an ordinary message of the conversation.
    void loadMessages(conversationId).catch(() => undefined)
  }
  return { waiting, close }
}

/** `merge` for a kind that has one at a time: the next takes the place of the one before. */
const one = <R extends PrivateForm>(read: (value: unknown) => R | undefined, conversationId: string) => (held: R[], incoming: unknown[]) =>
  incoming.reduce<R[]>(([now], next) => [newerForm(now, read(next), conversationId)].filter((r) => r !== undefined), held)

/** The accounts Faro prepared in this conversation and still waits for her to review. */
export function AccountRequests({ conversationId, agentId }: { conversationId: string; agentId: string }) {
  const asked = useLastOfHers(conversationId)
  const { waiting, close } = useRequests<VaultCreateRequest>(conversationId, {
    path: '/api/vault/create-requests',
    event: 'vault.create.updated',
    merge: (held, incoming) => mergeVaultRequests(held, incoming, conversationId, agentId),
    waits: (r) => requestPending(r),
    // A new message of hers closes what was prepared for the one before.
    anew: `${agentId}:${asked}`,
  })
  const { lines, say } = useSaid(conversationId)
  return (
    <>
      {lines}
      {waiting.map((r) => {
        // The card is called by its site: the model's own name for it is free text and is not shown.
        const sites = accountSites(r.fields.domain)
        const name = accountHeading(sites) ?? ''
        return (
          <CredentialCard
            key={r.id}
            title={name ? t('chat.cuentaPreparadaPara', { name: visible(name) }) : t('chat.cuentaNueva')}
            description={t('chat.cuentaPreparada')}
            note={t('chat.cuentaNuncaLaVeo')}
          >
            <AccountForm
              initial={{ username: r.fields.username, authMethod: r.fields.authMethod }}
              prepared={sites}
              notes={r.siteNotes}
              saveWord={t('chat.cuentaGuardar')}
              cancelWord={t('chat.cuentaNoLaGuardes')}
              save={async (fields) => {
                const answer = await api().signed('POST', `/api/vault/create-requests/${encodeURIComponent(r.id)}/save`, { token: r.token, fields })
                const receipt = savedVaultReceipt(answer, r)
                if (!receipt) throw new Error('')
                say(t('chat.cuentaGuardada', { name: visible(accountSites(receipt.fields.domain).join(', ') || name) }))
                close(receipt)
              }}
              cancel={async () => {
                const receipt = cancelledVaultReceipt(await api().post(`/api/vault/create-requests/${encodeURIComponent(r.id)}/cancel`, { token: r.token }), r)
                if (!receipt) throw new Error('')
                close(receipt)
              }}
            />
          </CredentialCard>
        )
      })}
    </>
  )
}

/** What a form that waits for a key is given: what it asks for, and how it says that it ended. */
interface KeyFormProps<R> {
  request: R
  close: (request: unknown) => void
  say: (words: string) => void
}

/**
 * A model provider's key, asked for while Faro connects that provider by talking. What she pastes goes from the form's
 * own field to its route and is gone from it when the request ends. From the iPhone or the iPad the save carries her
 * Face ID, as connecting a key in Ajustes does.
 */
export function ProviderKey({ conversationId }: { conversationId: string }) {
  const { waiting, close } = useRequests<ProviderKeyRequest>(conversationId, {
    path: '/api/provider-key',
    event: 'provider.key.updated',
    merge: one(readProviderKeyRequest, conversationId),
    waits: (r) => formPending(r, conversationId),
  })
  const { lines, say } = useSaid(conversationId)
  return (
    <>
      {lines}
      {waiting.map((r) => (
        <ProviderKeyForm key={r.id} request={r} close={close} say={say} />
      ))}
    </>
  )
}

/**
 * A key Faro fetched itself (`request.offer`) has no field: the card says which key, where Faro's browser read it and
 * what her yes changes, in fixed words, and has two buttons. «Conectar» goes by the same signed route with the
 * request's token alone; nothing she writes in the chat, and nothing the agent says, presses it.
 */
function ProviderKeyForm({ request, close, say }: KeyFormProps<ProviderKeyRequest>) {
  const { busy, problem, setProblem, run } = useSending<keyof typeof PROVIDER_KEY_SENTENCE>(formFailure)
  const { link, linked, cut } = useReach()
  // A Faro Server base keeps the key in a file of its own (server/src/secrets.ts), not in a Mac's keychain.
  const server = useStore((s) => s.host === 'server')
  const end = (answer: any) => {
    const ended = formOutcome(readProviderKeyAnswer(answer, request))
    if (ended !== 'saved') return ended
    close(answer.request)
    say(t('chat.llaveGuardada', { name: request.label }))
  }
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (busy || !linked) return
    const form = e.currentTarget
    const values = valuesOf(form)
    if (!providerKeyComplete(values)) return setProblem('missing')
    void run(async () => end(await api().signed('POST', `/api/provider-key/${encodeURIComponent(request.id)}/save`, { token: request.token, ...providerKeyField(values) })), form)
  }
  const cancel = () => void run(async () => close(await api().post(`/api/provider-key/${encodeURIComponent(request.id)}/cancel`, { token: request.token })))
  const disclosure = t('ajustes.alConectarIA', { name: request.label })
  const offer = request.offer
  if (offer) {
    const accept = () => void run(async () => end(await api().signed('POST', `/api/provider-key/${encodeURIComponent(request.id)}/save`, { token: request.token })))
    return (
      <CredentialCard
        title={t('chat.llaveTitulo', { name: request.label })}
        titleMark={providerMark(request.provider, request.label)}
        description={t('chat.llaveOfertaQue', { name: request.label, fin: visible(offer.fin) })}
        note={providerOfferLines(offer)
          .map((line) => t(line.key, { name: request.label, site: visible(line.site ?? '') }))
          .concat(disclosure).join(' ')}
        busy={busy}
      >
        <div className="ask-answers">
          <button type="button" className="btn primary" disabled={busy || !linked} onClick={accept}>
            {busy ? t('chat.protonClaveComprobando') : t('chat.llaveOfertaConectar', { name: request.label })}
          </button>
          <button type="button" className="btn quiet" disabled={busy || link !== 'live'} onClick={cancel}>
            {t('chat.llaveOfertaNo')}
          </button>
        </div>
        {problem && (
          <p className="ask-error" role="alert">
            {t(PROVIDER_OFFER_SENTENCE[problem], { name: request.label })}
          </p>
        )}
        {!problem && cut && <OutOfReach link={link} />}
      </CredentialCard>
    )
  }
  return (
    <CredentialCard title={t('chat.llaveTitulo', { name: request.label })} titleMark={providerMark(request.provider, request.label)} description={t('chat.llaveQue', { name: request.label })} note={t(server ? 'chat.vaDirectaATuBase' : 'chat.llavePorque', { name: request.label }) + ' ' + disclosure}>
      <form className="private" autoComplete="off" noValidate onSubmit={submit} aria-busy={busy}>
        <fieldset className="private-fields" disabled={busy}>
          <Field name="apiKey" label={t('chat.llaveCampo', { name: request.label })} secret />
        </fieldset>
        <div className="ask-answers">
          <button type="submit" className="btn primary" disabled={busy || !linked}>
            {busy ? t('chat.protonClaveComprobando') : t('chat.llaveConectar')}
          </button>
          <button type="button" className="btn quiet" disabled={busy || link !== 'live'} onClick={cancel}>
            {t('chat.cuentaAhoraNo')}
          </button>
        </div>
        {problem && (
          <p className="ask-error" role="alert">
            {t(PROVIDER_KEY_SENTENCE[problem], { name: request.label })}
          </p>
        )}
        {!problem && cut && <OutOfReach link={link} />}
      </form>
    </CredentialCard>
  )
}

/**
 * The password Proton Mail Bridge shows for mail apps, asked for while Faro connects her Proton mail. What she types
 * goes from the form's own fields to its route and is gone from them when the request ends. From the iPhone the save
 * carries her Face ID, like every password Faro can then use.
 */
export function ProtonKey({ conversationId }: { conversationId: string }) {
  const { waiting, close } = useRequests<ProtonKeyRequest>(conversationId, {
    path: '/api/connectors/proton/key-request',
    event: 'proton.key.updated',
    merge: one(readProtonKeyRequest, conversationId),
    waits: (r) => formPending(r, conversationId),
  })
  const { lines, say } = useSaid(conversationId)
  return (
    <>
      {lines}
      {waiting.map((r) => (
        <ProtonKeyForm key={r.id} request={r} close={close} say={say} />
      ))}
    </>
  )
}

function ProtonKeyForm({ request, close, say }: KeyFormProps<ProtonKeyRequest>) {
  const { busy, problem, setProblem, run } = useSending<keyof typeof KEY_SENTENCE>(formFailure)
  const { link, linked, cut } = useReach()
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (busy || !linked) return
    const form = e.currentTarget
    const values = valuesOf(form)
    if (!keyComplete(values)) return setProblem('missing')
    void run(async () => {
      const answer = await api().signed('POST', `/api/connectors/proton/key-request/${encodeURIComponent(request.id)}/save`, { token: request.token, ...keyFields(values) })
      const ended = formOutcome(readProtonKeyAnswer(answer, request))
      if (ended !== 'saved') return ended
      close(answer.request)
      say(t('chat.protonClaveGuardada'))
    }, form)
  }
  const cancel = () => void run(async () => close(await api().post(`/api/connectors/proton/key-request/${encodeURIComponent(request.id)}/cancel`, { token: request.token })))
  return (
    <CredentialCard title={t('chat.protonClaveTitulo')} description={t('chat.protonClaveQue')} note={t('chat.protonClavePorque')}>
      <form className="private" autoComplete="off" noValidate onSubmit={submit} aria-busy={busy}>
        <fieldset className="private-fields" disabled={busy}>
          <Field name="email" label={t('chat.protonClaveCorreo')} known={request.email} email />
          <Field name="password" label={t('chat.protonClaveContrasena')} secret />
        </fieldset>
        <div className="ask-answers">
          <button type="submit" className="btn primary" disabled={busy || !linked}>
            {busy ? t('chat.protonClaveComprobando') : t('chat.protonClaveGuardar')}
          </button>
          <button type="button" className="btn quiet" disabled={busy || link !== 'live'} onClick={cancel}>
            {t('chat.cuentaAhoraNo')}
          </button>
        </div>
        {problem && (
          <p className="ask-error" role="alert">
            {t(KEY_SENTENCE[problem])}
          </p>
        )}
        {!problem && cut && <OutOfReach link={link} />}
      </form>
    </CredentialCard>
  )
}
