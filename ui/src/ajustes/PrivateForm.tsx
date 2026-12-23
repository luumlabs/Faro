import { useId, useLayoutEffect, useRef, type FormEvent, type HTMLAttributes, type ReactNode } from 'react'
import { t } from '../i18n/index.ts'
import { useAct } from './doing.ts'
import { Fail } from './parts.tsx'

/*
 * The one form of Settings and the first run for what is private: a card, a password, a key. Its fields never pass
 * through React's state: they are read when it is sent and go straight to their route. What is secret (`data-secret`)
 * leaves the page the moment the request does, also while Face ID signs it, and when the form is left.
 */

/**
 * `send` starts the request. A sentence instead of one is what is missing: nothing has been sent, so it is said and what
 * was written stays, to be corrected. `refused` is said in place of the base's own reason, where that one could repeat
 * what was written. `note` is what to know before the button is pressed; `beside`, the other ways out. Until what
 * `onDone` starts is over, the form is still at it.
 */
export function PrivateForm({ children, send, onDone, onCancel, action, doing = t('ajustes.guardando'), refused, note, beside }: {
  children: ReactNode
  send: (fields: Record<string, string>) => string | Promise<unknown>
  onDone?: () => unknown
  onCancel?: () => void
  action: string
  doing?: string
  refused?: string
  note?: string
  beside?: ReactNode
}) {
  const noted = useId()
  const form = useRef<HTMLFormElement>(null)
  const { busy, failed, run } = useAct()
  const forget = () => form.current?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-secret]').forEach((el) => (el.value = ''))
  useLayoutEffect(() => forget, [])
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const fields = Object.fromEntries([...new FormData(e.currentTarget).entries()].map(([k, v]) => [k, typeof v === 'string' ? v : '']))
    void run(async () => {
      const going = send(fields)
      if (typeof going === 'string') throw new Error(going)
      forget()
      await going.catch((e) => {
        throw refused ? new Error(refused) : e
      })
      await onDone?.()
    })
  }
  return (
    <form ref={form} className="aj-form" autoComplete="off" noValidate onSubmit={submit}>
      {note && (
        <p className="provider-use" id={noted}>
          {note}
        </p>
      )}
      <fieldset disabled={busy}>{children}</fieldset>
      <div className="aj-form-do">
        <button type="submit" className="btn primary" aria-describedby={note && noted} disabled={busy}>
          {busy ? doing : action}
        </button>
        {onCancel && (
          <button type="button" className="btn quiet" onClick={() => (forget(), onCancel())}>
            {t('ajustes.cancelar')}
          </button>
        )}
        {beside}
      </div>
      <Fail>{failed}</Fail>
    </form>
  )
}

/** A field nobody completes, corrects or keeps. `secret` leaves the page with the request; `hidden` is not shown while it is typed. */
export function Field({ name, label, secret, hidden, half, value, placeholder, focus, ...typing }: {
  name: string
  label: string
  secret?: boolean
  hidden?: boolean
  half?: boolean
  value?: string
  placeholder?: string
  focus?: boolean
  maxLength?: number
} & Pick<HTMLAttributes<HTMLInputElement>, 'inputMode' | 'autoCapitalize'>) {
  return (
    <label className={`aj-field${half ? '' : ' wide'}`}>
      <span>{label}</span>
      <input name={name} type={hidden ? 'password' : 'text'} defaultValue={secret ? undefined : value} placeholder={placeholder} autoFocus={focus} data-secret={secret ? '' : undefined} {...UNKEPT} {...typing} />
    </label>
  )
}

/** What tells the system and the password managers to leave a field alone. */
export const UNKEPT = { autoComplete: 'off', autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false, 'data-1p-ignore': '', 'data-lpignore': 'true' } as const
