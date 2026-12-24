import { useEffect, useState } from 'react'
import { api, useStore } from '../api/store.ts'
import { t } from '../i18n/index.ts'
import { saveSetting, signed, useLoad } from './acts.ts'
import { clip, expiryNote, lastUseWords, outOfReach, parseExpiry, signedInSites, vaultBadges, vaultFilter, vaultWords, whereWords, type BrowserProfile, type LedgerEntry, type VaultItem, type VaultKindFilter, type VaultUse } from './logic.ts'
import { Faint, Line, Remove, Retry, Says, Section, SureWords, Switch, useSure, Word, Words } from './parts.tsx'
import { Field, PrivateForm } from './PrivateForm.tsx'

/*
 * Passwords and cards: what is kept (its name, where it is used, the last four digits; never the secret), with one tap
 * further in for each thing (where it is used, when Faro last used it and for what, changing it and removing it); two
 * private forms to add more; and the sites where Faro's browser is signed in, to sign it out.
 *
 * What is typed does not go through React's state and leaves the page with the request (PrivateForm.tsx). Nothing is
 * repeated on the screen, in a notice or in a log.
 *
 * Keeping something Faro will be able to use gives it a freer hand: from the iPhone she signs it with Face ID (acts.ts
 * `signed`). The signature covers a digest of the body, not the secret, which still goes only once, straight to its
 * route.
 *
 * And the verification codes she receives: whether Faro may look for them in the Messages and the mail of her Mac and
 * put them where they are asked for. Off until she switches it on, here or by telling it in a chat; in the automatic
 * mode Faro already uses them. None is kept.
 */

type Adding = 'card' | 'login' | null

function CardForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  return (
    <PrivateForm
      action={t('ajustes.guardarTarjeta')}
      onDone={onDone}
      onCancel={onCancel}
      send={(f) => {
        const expiry = parseExpiry(f.expiry ?? '')
        if (!expiry) return t('ajustes.fechaNoValida')
        if (!(f.name ?? '').trim()) return t('ajustes.faltaNombre')
        return signed('POST', '/api/vault/cards', { number: f.number ?? '', ...expiry, cvc: (f.cvc ?? '').trim(), name: (f.name ?? '').trim() })
      }}
    >
      <Field name="number" label={t('ajustes.numeroTarjeta')} secret inputMode="numeric" />
      <Field name="expiry" label={t('ajustes.caduca')} secret inputMode="numeric" half />
      <Field name="cvc" label={t('ajustes.cvc')} secret hidden inputMode="numeric" half />
      <Field name="name" label={t('ajustes.nombreTarjeta')} />
    </PrivateForm>
  )
}

type Method = 'password' | 'email_code'

/** How a site lets its people in: with a password, or with a code it sends by email. */
function HowItEnters({ method, choose }: { method: Method; choose: (method: Method) => void }) {
  return (
    <div className="aj-field wide">
      <span>{t('chat.cuentaComoSeEntra')}</span>
      <Words
        label={t('chat.cuentaComoSeEntra')}
        value={method}
        options={[
          { value: 'password', label: t('chat.cuentaConContrasena') },
          { value: 'email_code', label: t('chat.cuentaConCodigo') },
        ]}
        onChange={choose}
      />
    </div>
  )
}

/**
 * A saved account is her user and its password, or her email alone for the sites that let her in with a code sent to
 * it (the same two ways the form in the chat offers: chat/Private.tsx). With the email alone there is no secret to
 * keep: Faro writes the email and she types the code on the page each time.
 */
function LoginForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [method, setMethod] = useState<Method>('password')
  return (
    <PrivateForm
      action={method === 'email_code' ? t('chat.cuentaGuardar') : t('ajustes.guardarContrasena')}
      onDone={onDone}
      onCancel={onCancel}
      // With the email alone no password travels at all (an undefined field is left out of what is sent and signed).
      send={(f) => signed('POST', '/api/vault/logins', { domain: (f.domain ?? '').trim(), username: (f.username ?? '').trim(), authMethod: method, password: method === 'password' ? (f.password ?? '') : undefined })}
    >
      <Field name="domain" label={t('ajustes.sitio')} />
      <HowItEnters method={method} choose={setMethod} />
      <Field name="username" label={method === 'email_code' ? t('chat.cuentaCorreo') : t('ajustes.usuario')} />
      {/* Leaving the password way takes its field out of the page, and what it held with it. */}
      {method === 'password' && <Field name="password" label={t('ajustes.contrasena')} secret hidden />}
      {method === 'email_code' && <Faint>{t('chat.cuentaCodigoLuego')}</Faint>}
    </PrivateForm>
  )
}

/**
 * A saved account, changed: its name, its sites, its user, how it signs in and, only if one is written, a new password
 * (an uncontrolled `data-secret` field; left empty, the one it has stays). From an iPhone it is signed with Face ID.
 */
function EditLoginForm({ item, onSaved, onCancel }: { item: VaultItem; onSaved: () => void; onCancel: () => void }) {
  const isPass = item.brand === 'Proton Pass'
  const prevMethod: Method = item.authMethod === 'email_code' ? 'email_code' : 'password'
  const [method, setMethod] = useState<Method>(prevMethod)
  return (
    <PrivateForm
      action={t('ajustes.guardarCambios')}
      onDone={onSaved}
      onCancel={onCancel}
      send={(f) => {
        const rotated = method === 'password' && !isPass ? (f.password ?? '') : ''
        return signed(
          'PATCH',
          `/api/vault/${encodeURIComponent(item.id)}`,
          {
            label: (f.label ?? '').trim(),
            domain: (f.domain ?? '').trim(),
            username: (f.username ?? '').trim(),
            authMethod: isPass ? undefined : method,
            password: rotated || undefined,
          },
        )
      }}
    >
      <Field name="label" label={t('ajustes.nombreCuenta')} value={item.label} />
      <Field name="domain" label={t('ajustes.sitiosCuenta')} value={item.domains.join(', ')} />
      {!isPass && <HowItEnters method={method} choose={setMethod} />}
      <Field name="username" label={method === 'email_code' ? t('chat.cuentaCorreo') : t('ajustes.usuario')} value={item.username ?? ''} />
      {!isPass && method === 'password' && (
        <Field
          name="password"
          label={t('ajustes.contrasenaOpcional')}
          placeholder={prevMethod === 'email_code' ? t('ajustes.contrasenaNueva') : t('ajustes.contrasenaDejarVacia')}
          secret
          hidden
        />
      )}
      {isPass && <Faint>{t('ajustes.protonPassNotaEditar')}</Faint>}
      {!isPass && method === 'email_code' && <Faint>{t('chat.cuentaCodigoLuego')}</Faint>}
    </PrivateForm>
  )
}

/**
 * One kept thing, a tap further in: where it is used, when Faro last used it and for what, «Editar» (for accounts) and
 * «Quitar». Only names, sites and the trail of uses: the secret is never asked for to show it.
 */
function ItemDetail({ item, ledger, ledgerFailed, onChanged }: { item: VaultItem; ledger: LedgerEntry[] | undefined; ledgerFailed: boolean; onChanged: () => Promise<void> }) {
  const main = useStore((s) => s.agents.find((a) => a.role === 'main')?.id)
  const uses = useLoad<VaultUse[]>(`/api/vault/uses?item=${encodeURIComponent(item.id)}&limit=20`)
  const [editing, setEditing] = useState(false)
  // What the screen must not keep to itself: that Faro cannot use it, or that its day has passed.
  const notes = [outOfReach(item, main) ? t('ajustes.nadieLaUsa') : '', expiryNote(item)].filter(Boolean)
  // Of a card the ledger of payments speaks; if it could not be read, its trail of uses is left (when, without the
  // amount).
  const waiting = !uses.data || (item.kind === 'card' && !ledger && !ledgerFailed)
  if (editing && item.kind === 'login') {
    return (
      <EditLoginForm
        item={item}
        onSaved={() => {
          setEditing(false)
          void onChanged()
        }}
        onCancel={() => setEditing(false)}
      />
    )
  }
  return (
    <>
      <p className="aj-say">{whereWords(item)}</p>
      {notes.map((note) => (
        <p key={note} className="aj-say">
          {note}
        </p>
      ))}
      {!uses.data && uses.failed ? <Retry onRetry={uses.reload}>{uses.failed}</Retry> : waiting ? <Faint>{t('ajustes.leyendo')}</Faint> : <p className="aj-say">{lastUseWords(item, uses.data ?? [], ledger ?? [])}</p>}
      <Says>
        <div className="aj-acts">
          {item.kind === 'login' ? <Word onClick={() => setEditing(true)}>{t('ajustes.editarCuenta')}</Word> : <span />}
          {/* It only goes from sight once the server has removed it. */}
          <Remove onRemove={() => signed('DELETE', `/api/vault/${encodeURIComponent(item.id)}`, undefined).finally(onChanged)} />
        </div>
      </Says>
    </>
  )
}

/**
 * «Sesiones abiertas»: the sites where Faro's browser (the Mac app's) is signed in. Each can be closed, and all at once
 * (which empties the whole browser: it is said when it asks).
 */
function Sessions() {
  const main = useStore((s) => s.agents.find((a) => a.role === 'main')?.id)
  const browser = `/api/agents/${main}/browser`
  // The browser comes and goes with the Mac's app: what it holds is read again when it does.
  const { data, failed, reload } = useLoad<BrowserProfile>(main ? browser : null, ['browser.status'])
  const all = useSure()
  const sites = data ? signedInSites(data) : []
  return (
    <Section label={t('ajustes.sesiones')}>
      {!data ? (
        failed ? (
          <Retry onRetry={reload}>{failed}</Retry>
        ) : (
          <Faint>{t('ajustes.leyendo')}</Faint>
        )
      ) : !data.connected ? (
        <Faint>{t('ajustes.sesionesSinMac')}</Faint>
      ) : (
        <>
          {!sites.length && <Faint>{t('ajustes.sesionesNinguna')}</Faint>}
          <Faint>{t('ajustes.sesionesCobertura')}</Faint>
          {sites.map((site) => (
            <Line key={site} label={clip(site, 80)}>
              <Remove label={t('ajustes.cerrarSesion')} yes={t('ajustes.siCerrar')} onRemove={() => api().post(`${browser}/sign-out`, { site }).finally(reload)} />
            </Line>
          ))}
          <Says>
            <div className="aj-acts">
              {all.asking ? <span className="aj-acts-say">{t('ajustes.cerrarTodasQue')}</span> : <span />}
              <SureWords sure={all} label={t('ajustes.cerrarTodas')} yes={t('ajustes.siCerrarTodas')} onYes={() => api().del(browser).finally(reload)} />
            </div>
          </Says>
        </>
      )}
    </Section>
  )
}

/** Whether Faro may use the verification codes she receives: its switch (services/codes.ts on the server). */
function Codigos() {
  const settings = useStore((s) => s.settings ?? {})
  if (settings.macAppSandbox) return null
  const auto = settings.autonomy === 'auto'
  return (
    <Section label={t('ajustes.codigosDeVerificacion')}>
      <Line label={t('ajustes.usarCodigos')} detail={auto ? `${t('ajustes.usarCodigosQue')} ${t('ajustes.usarCodigosEnAuto')}` : t('ajustes.usarCodigosQue')}>
        {auto ? <span className="aj-state">{t('ajustes.codigosActivos')}</span> : <Switch label={t('ajustes.usarCodigos')} on={settings.useCodes === true} onChange={(on) => saveSetting({ useCodes: on })} />}
      </Line>
    </Section>
  )
}

export function Cofre() {
  const { data, failed, reload } = useLoad<VaultItem[]>('/api/vault', ['vault.updated'])
  // A Faro Server base has no browser and no Mac: no open sessions, and nowhere to put a code.
  const server = useStore((s) => s.host === 'server')
  const hasCard = !!data?.some((i) => i.kind === 'card')
  const ledger = useLoad<LedgerEntry[]>(hasCard ? '/api/ledger' : null, ['ledger.updated'])
  const [open, setOpen] = useState<string | null>(null)
  const [adding, setAdding] = useState<Adding>(null)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<VaultKindFilter>('all')
  const done = () => {
    setAdding(null)
    void reload()
  }
  const showFilter = (data?.length ?? 0) >= 2
  const kindsPresent = data ? new Set(data.map((i) => (i.kind === 'card' ? 'card' : i.authMethod === 'email_code' ? 'email_code' : 'password'))) : new Set<string>()
  // A kind with nothing left is no filter: its chip is gone, and so would be the way to let go of it.
  const shownKind = kind === 'all' || kindsPresent.has(kind) ? kind : 'all'
  // And it is let go of for good: kept, it would come back by itself with the next item of that kind and hide the rest.
  const gone = !!data && kind !== shownKind
  useEffect(() => {
    if (gone) setKind('all')
  }, [gone])
  const visibleItems = data ? (showFilter ? vaultFilter(data, query, shownKind) : data) : undefined
  const kindChoices: { id: VaultKindFilter; label: string }[] = [
    { id: 'all', label: t('ajustes.filtroTodas') },
    { id: 'password', label: t('ajustes.etiquetaContrasena') },
    { id: 'email_code', label: t('ajustes.etiquetaCodigo') },
    { id: 'card', label: t('ajustes.etiquetaTarjeta') },
  ]
  return (
    <>
      <p className="aj-lead">{t('ajustes.cofreLead')}</p>
      <Section label={t('ajustes.guardado')}>
        {showFilter && (
          <div className="aj-cofre-tools">
            <input
              type="search"
              className="aj-filter"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('ajustes.buscarCofre')}
              aria-label={t('ajustes.buscarCofre')}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
            />
            {kindsPresent.size >= 2 && (
              <div className="aj-words aj-cofre-kinds" role="group" aria-label={t('ajustes.buscarCofre')}>
                {kindChoices
                  .filter((c) => c.id === 'all' || kindsPresent.has(c.id))
                  .map((c) => (
                    <button key={c.id} type="button" aria-pressed={shownKind === c.id} className="aj-word" onClick={() => setKind(c.id)}>
                      {c.label}
                    </button>
                  ))}
              </div>
            )}
          </div>
        )}
        {visibleItems?.length ? (
          visibleItems.map((item) => {
            const w = vaultWords(item)
            const badges = vaultBadges(item)
            const on = open === item.id
            return (
              <div key={item.id} className={`aj-provider${on ? ' open' : ''}`}>
                <button type="button" className="aj-line aj-go" aria-expanded={on} onClick={() => setOpen(on ? null : item.id)}>
                  <span className="aj-line-what">
                    <span>{w.name}</span>
                    {w.detail ? <small>{w.detail}</small> : null}
                    <span className="aj-tags">
                      {badges.map((b) => (
                        <span key={b.text} className={`aj-tag${b.tone !== 'neutral' ? ` ${b.tone}` : ''}`}>
                          {b.text}
                        </span>
                      ))}
                    </span>
                  </span>
                </button>
                {on ? (
                  <div className="aj-inside rise">
                    <ItemDetail item={item} ledger={ledger.data} ledgerFailed={!!ledger.failed} onChanged={reload} />
                  </div>
                ) : null}
              </div>
            )
          })
        ) : data?.length ? (
          <Faint>{t('ajustes.cofreSinResultados')}</Faint>
        ) : data ? (
          <Faint>{t('ajustes.cofreVacio')}</Faint>
        ) : failed ? (
          <Retry onRetry={reload}>{failed}</Retry>
        ) : (
          <Faint>{t('ajustes.leyendo')}</Faint>
        )}
      </Section>
      <Section label={t('ajustes.anadir')}>
        {adding === 'card' ? (
          <CardForm onDone={done} onCancel={() => setAdding(null)} />
        ) : adding === 'login' ? (
          <LoginForm onDone={done} onCancel={() => setAdding(null)} />
        ) : (
          <div className="aj-form-do">
            <button type="button" className="btn" onClick={() => setAdding('card')}>
              {t('ajustes.anadirTarjeta')}
            </button>
            <button type="button" className="btn" onClick={() => setAdding('login')}>
              {t('ajustes.anadirContrasena')}
            </button>
          </div>
        )}
      </Section>
      {server ? null : (
        <>
          <Codigos />
          <Sessions />
        </>
      )}
    </>
  )
}
