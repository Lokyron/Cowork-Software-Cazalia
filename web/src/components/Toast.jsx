import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

const ToastContext = createContext(null);

const DEFAULT_DURATION = 4500;
const MAX_VISIBLE = 3;

const ICONS = {
  ok: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path className="toast-check-path" d="M20 6 9 17l-5-5" />
    </svg>
  ),
  celebrate: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
      <path className="toast-check-path" d="M20 6 9 17l-5-5" />
    </svg>
  ),
  warn: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </svg>
  ),
  error: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <path d="m15 9-6 6" />
      <path d="m9 9 6 6" />
    </svg>
  ),
  info: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <path d="M12 16v-4" />
      <path d="M12 8h.01" />
    </svg>
  ),
};

function ToastItem({ item, onDismiss }) {
  const [leaving, setLeaving] = useState(false);
  const timerRef = useRef(null);
  const remainingRef = useRef(item.duration);
  const startedRef = useRef(Date.now());

  const startLeave = useCallback(() => {
    setLeaving(true);
    setTimeout(() => onDismiss(item.id), 220);
  }, [item.id, onDismiss]);

  useEffect(() => {
    startedRef.current = Date.now();
    timerRef.current = setTimeout(startLeave, remainingRef.current);
    return () => clearTimeout(timerRef.current);
  }, [startLeave]);

  const pause = () => {
    clearTimeout(timerRef.current);
    remainingRef.current -= Date.now() - startedRef.current;
  };

  const resume = () => {
    if (leaving) return;
    startedRef.current = Date.now();
    timerRef.current = setTimeout(startLeave, Math.max(400, remainingRef.current));
  };

  const toneClass =
    item.tone === 'celebrate' ? 'tone-accent style-celebration anim-spring'
      : item.tone === 'error' ? 'tone-error anim-glass'
        : item.tone === 'warn' ? 'tone-warn anim-glass'
          : item.tone === 'info' ? 'tone-info anim-glass'
            : 'tone-ok anim-glass';

  return (
    <div
      className={`toast ${toneClass}${leaving ? ' is-leaving' : ''}`}
      role={item.tone === 'error' ? 'alert' : 'status'}
      onMouseEnter={pause}
      onMouseLeave={resume}
    >
      <div className="toast-icon">{ICONS[item.tone] || ICONS.ok}</div>
      <div className="toast-body">
        <div className="toast-title">{item.title}</div>
        {item.desc && <div className="toast-desc">{item.desc}</div>}
      </div>
      <button
        type="button"
        className="toast-close"
        aria-label="Fermer la notification"
        title="Fermer"
        onClick={() => {
          clearTimeout(timerRef.current);
          startLeave();
        }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </svg>
      </button>
      <div className="toast-progress">
        <div className="toast-progress-bar" style={{ animationDuration: `${item.duration}ms` }} />
      </div>
    </div>
  );
}

let nextId = 1;

export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);

  const dismiss = useCallback((id) => {
    setItems((prev) => prev.filter((x) => x.id !== id));
  }, []);

  const push = useCallback((tone, title, desc = '', opts = {}) => {
    if (!title) return null;
    const id = nextId++;
    const duration = Number(opts.duration) > 0 ? Number(opts.duration) : DEFAULT_DURATION;
    setItems((prev) => [...prev.slice(-(MAX_VISIBLE - 1)), { id, tone, title, desc, duration }]);
    return id;
  }, []);

  const clear = useCallback(() => setItems([]), []);

  const api = useMemo(() => ({
    toast: {
      ok: (title, desc, opts) => push('ok', title, desc, opts),
      success: (title, desc, opts) => push('ok', title, desc, opts),
      celebrate: (title, desc, opts) => push('celebrate', title, desc, opts),
      warn: (title, desc, opts) => push('warn', title, desc, opts),
      error: (title, desc, opts) => push('error', title, desc, opts),
      info: (title, desc, opts) => push('info', title, desc, opts),
      fromFeedback: (fb, titleFallback) => {
        if (!fb) return null;
        if (typeof fb === 'string') return push('ok', fb);
        const tone = fb.type === 'error' ? 'error' : fb.type === 'warn' ? 'warn' : fb.type === 'celebrate' ? 'celebrate' : 'ok';
        return push(tone, fb.title || fb.text || titleFallback, fb.title ? fb.text : '');
      },
    },
    dismiss,
    clear,
  }), [push, dismiss, clear]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toast-viewport pos-bottom-right" aria-live="polite" aria-atomic="false">
        {items.map((item) => (
          <ToastItem key={item.id} item={item} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    const noop = () => null;
    return {
      toast: { ok: noop, success: noop, celebrate: noop, warn: noop, error: noop, info: noop, fromFeedback: noop },
      dismiss: noop,
      clear: noop,
    };
  }
  return ctx;
}
