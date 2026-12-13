import { useCallback, useEffect, useRef, useState } from 'react';

const CHECK_ICON = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path className="toast-check-path" d="M20 6 9 17l-5-5" />
  </svg>
);

const ERR_ICON = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
    <circle cx="12" cy="12" r="10" />
    <path d="m15 9-6 6" />
    <path d="m9 9 6 6" />
  </svg>
);

function spawnSparks(btn) {
  if (!btn) return;
  const colors = ['#b85f3e', '#15803d', '#f59e0b', '#ffffff'];
  for (let i = 0; i < 10; i++) {
    const s = document.createElement('span');
    s.className = 'btn-spark';
    const angle = (Math.PI * 2 * i) / 10 + Math.random() * 0.3;
    const dist = 26 + Math.random() * 24;
    s.style.left = '50%';
    s.style.top = '50%';
    s.style.background = colors[i % colors.length];
    s.style.setProperty('--tx', `${Math.cos(angle) * dist}px`);
    s.style.setProperty('--ty', `${Math.sin(angle) * dist}px`);
    btn.appendChild(s);
    setTimeout(() => s.remove(), 680);
  }
}

/**
 * Hook léger pour piloter l'état visuel d'un bouton de formulaire (`idle` →
 * `loading` → `success` | `celebrate` | `error` → `idle`).
 */
export function useActionState(resetMs = 1900) {
  const [state, setState] = useState('idle');
  const timerRef = useRef(null);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const scheduleReset = useCallback(() => {
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setState('idle'), resetMs);
  }, [resetMs]);

  const run = useCallback(async (fn, { celebrate = false } = {}) => {
    clearTimeout(timerRef.current);
    setState('loading');
    try {
      const out = await fn();
      setState(celebrate ? 'celebrate' : 'success');
      scheduleReset();
      return out;
    } catch (err) {
      setState('error');
      scheduleReset();
      throw err;
    }
  }, [scheduleReset]);

  const reset = useCallback(() => {
    clearTimeout(timerRef.current);
    setState('idle');
  }, []);

  return { state, setState, run, reset };
}

/**
 * Bouton avec micro-interaction intégrée (spinner, coche animée, secousse
 * d'erreur, étincelles optionnelles).
 *
 * Peut être piloté via `actionState` (`'idle'|'loading'|'success'|'celebrate'|'error'`)
 * ou automatiquement lorsque `onClick` renvoie une Promesse.
 */
export default function ActionButton({
  children,
  onClick,
  actionState,
  loadingLabel = 'En cours…',
  successLabel = 'Enregistré !',
  errorLabel = 'Échec',
  celebrate = false,
  className = '',
  disabled = false,
  type = 'button',
  ...rest
}) {
  const [internalState, setInternalState] = useState('idle');
  const btnRef = useRef(null);
  const timerRef = useRef(null);

  const state = actionState ?? internalState;

  useEffect(() => () => clearTimeout(timerRef.current), []);

  useEffect(() => {
    if (state === 'celebrate') spawnSparks(btnRef.current);
  }, [state]);

  const handleClick = async (e) => {
    if (!onClick) return;
    const maybePromise = onClick(e);
    if (actionState === undefined && maybePromise && typeof maybePromise.then === 'function') {
      clearTimeout(timerRef.current);
      setInternalState('loading');
      try {
        await maybePromise;
        setInternalState(celebrate ? 'celebrate' : 'success');
      } catch {
        setInternalState('error');
      } finally {
        timerRef.current = setTimeout(() => setInternalState('idle'), 1900);
      }
    }
  };

  const stateClass =
    state === 'loading' ? 'is-loading'
      : state === 'success' ? 'is-success'
        : state === 'celebrate' ? 'is-celebrate'
          : state === 'error' ? 'is-error'
            : '';

  return (
    <button
      ref={btnRef}
      type={type}
      className={`btn-anim ${stateClass} ${className}`.trim()}
      disabled={disabled || state === 'loading'}
      onClick={onClick ? handleClick : undefined}
      {...rest}
    >
      <span className="btn-anim-content">
        {state === 'loading' && (
          <>
            <span className="btn-spin" aria-hidden="true" />
            <span>{loadingLabel}</span>
          </>
        )}
        {(state === 'success' || state === 'celebrate') && (
          <>
            {CHECK_ICON}
            <span>{successLabel}</span>
          </>
        )}
        {state === 'error' && (
          <>
            {ERR_ICON}
            <span>{errorLabel}</span>
          </>
        )}
        {state === 'idle' && children}
      </span>
    </button>
  );
}
