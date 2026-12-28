import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { Account, AppConfig } from '../../shared/types.ts';
import { ApiError, confirmEmail, resetPassword, sendConfirmCode, sendResetCode, signIn, signUp } from './api.ts';

export type AccountStep = 'sign-in' | 'sign-up' | 'confirm' | 'forgot' | 'reset';

const TITLE: Record<AccountStep, string> = { 'sign-in': 'Sign in', 'sign-up': 'Create an account', confirm: 'Confirm your email address', forgot: 'Forgot your password?', reset: 'Choose a new password' };
const BUTTON: Record<AccountStep, string> = { 'sign-in': 'Sign in', 'sign-up': 'Create account', confirm: 'Confirm', forgot: 'Send code', reset: 'Save and sign in' };

interface Props {
  start: AccountStep;
  /** Why the traveller is asked, when they did not press Sign in themselves. */
  reason?: string;
  account: Account | null;
  email: AppConfig['email'];
  /** True when only a confirmed address will do. */
  mustConfirm: boolean;
  onAccount: (account: Account) => void;
  /** Called once everything asked for is done. */
  onDone: (account: Account) => void;
  onClose: () => void;
}

/** Signing in, signing up, and the codes that go with them. */
export function AccountDialog({ start, reason, account, email: mail, mustConfirm, onAccount, onDone, onClose }: Props) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState(start);
  const [email, setEmail] = useState(account?.email ?? '');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field?: string; message: string } | null>(null);
  const [said, setSaid] = useState('');

  const go = (next: AccountStep) => {
    setStep(next);
    setError(null);
    setSaid('');
    setCode('');
    setPassword('');
  };
  const attempt = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setSaid('');
    try {
      await work();
    } catch (e) {
      setError(e instanceof ApiError ? { field: e.field, message: e.message } : { message: 'Something went wrong. Try again.' });
    } finally {
      setBusy(false);
    }
  };
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    dialog.current?.showModal();
    // An older code has probably run out by now.
    if (start === 'confirm') void attempt(async () => { await sendConfirmCode(); });
  }, []);
  /** Signed in. The address may still have to be confirmed. */
  const entered = async (got: Account, isNew: boolean) => {
    onAccount(got);
    if (got.confirmed || !mail || !(isNew || mustConfirm)) return onDone(got);
    // A new account has just been sent its code.
    go('confirm');
    if (!isNew) await sendConfirmCode();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void attempt(async () => {
      if (step === 'sign-in') await entered(await signIn(email, password), false);
      if (step === 'sign-up') await entered(await signUp(email, password), true);
      if (step === 'forgot') { await sendResetCode(email); go('reset'); }
      if (step === 'reset') await entered(await resetPassword(email, code, password), false);
      if (step === 'confirm') {
        const confirmed = await confirmEmail(code);
        onAccount(confirmed);
        onDone(confirmed);
      }
    });
  };
  const again = () => void attempt(async () => {
    await (step === 'confirm' ? sendConfirmCode() : sendResetCode(email));
    setSaid('A new code is on its way.');
  });

  const input = (name: 'email' | 'password' | 'code', label: string, value: string, set: (v: string) => void, more: React.InputHTMLAttributes<HTMLInputElement>, hint?: string) => {
    const wrong = error?.field === name;
    return (
      <div className="field">
        <label htmlFor={`${id}-${name}`}>{label}</label>
        <input
          id={`${id}-${name}`} value={value} required aria-invalid={wrong} aria-describedby={wrong || hint ? `${id}-${name}-note` : undefined}
          onChange={(e) => { set(e.target.value); setError(null); }} {...more}
        />
        {wrong ? <p className="error" id={`${id}-${name}-note`} role="alert">{error.message}</p> : hint && <p className="hint" id={`${id}-${name}-note`}>{hint}</p>}
      </div>
    );
  };
  const typesCode = step === 'confirm' || step === 'reset';
  const picksPassword = step === 'sign-up' || step === 'reset';
  const fields = [...(step === 'confirm' ? [] : ['email']), ...(typesCode ? ['code'] : []), ...(step === 'confirm' || step === 'forgot' ? [] : ['password'])];

  return (
    <dialog ref={dialog} className="account-dialog" aria-labelledby={`${id}-title`} onClose={onClose}>
      <form key={step} onSubmit={submit} noValidate>
        <h2 id={`${id}-title`}>{TITLE[step]}</h2>
        {reason && (step === 'sign-in' || step === 'sign-up') && <p>{reason}</p>}
        {step === 'forgot' && <p>Enter your email address to get a code.</p>}
        {step === 'confirm' && <p>We sent a code to <b>{account?.email ?? email}</b>. It lets us email your tickets there.</p>}
        {step === 'reset' && <p>If <b>{email}</b> has an account, a code is on its way.</p>}
        {typesCode && mail === 'outbox' && <p className="notice">Email is not set up yet. The code is in the newest file in <code>data/outbox</code>, in the app’s folder.</p>}
        {/* Kept in the form for the new password too, so that password managers save it under the right address. */}
        {step !== 'confirm' && input('email', 'Email', email, setEmail, { type: 'email', autoComplete: 'username', autoFocus: step !== 'reset', readOnly: step === 'reset' })}
        {typesCode && input('code', 'Code', code, setCode, { inputMode: 'numeric', autoComplete: 'one-time-code', autoFocus: true, maxLength: 12 })}
        {(step === 'sign-in' || picksPassword) && input('password', picksPassword && step === 'reset' ? 'New password' : 'Password', password, setPassword,
          { type: 'password', autoComplete: picksPassword ? 'new-password' : 'current-password', maxLength: 200 }, picksPassword ? 'At least 10 characters.' : undefined)}
        {error && !fields.includes(error.field ?? '') && <p className="error" role="alert">{error.message}</p>}
        <button className="primary" disabled={busy}>{busy ? 'One moment…' : BUTTON[step]}</button>
        <p role="status">{said}</p>
      </form>
      <div className="account-links">
        {step === 'sign-in' && <button type="button" className="quiet" onClick={() => go('sign-up')}>Create an account</button>}
        {step === 'sign-in' && mail && <button type="button" className="quiet" onClick={() => go('forgot')}>Forgot password</button>}
        {(step === 'sign-up' || step === 'forgot' || step === 'reset') && <button type="button" className="quiet" onClick={() => go('sign-in')}>Sign in instead</button>}
        {typesCode && <button type="button" className="quiet" disabled={busy} onClick={again}>Send a new code</button>}
        <button type="button" className="quiet" onClick={() => dialog.current?.close()}>{step === 'confirm' ? 'Later' : 'Cancel'}</button>
      </div>
    </dialog>
  );
}
