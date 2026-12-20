import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { CircleAlert, LoaderCircle, MoreHorizontal, RefreshCw, X } from 'lucide-react';
import { labelForSubject, type ConversationSummary } from '@heximes/shared';
import { errorMessage } from '../lib/api';

/** Sürüklenerek genişlik ayarlayan ayırıcı. direction=1: sağa sürüklemek genişletir, -1: sola sürüklemek genişletir. */
export function Resizer({
  label,
  width,
  min,
  max,
  direction,
  onChange,
}: {
  label: string;
  width: number;
  min: number;
  max: number;
  direction: 1 | -1;
  onChange: (width: number) => void;
}) {
  const stateRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    stateRef.current = { startX: e.clientX, startWidth: width };
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // İşaretçi yakalama desteklenmiyorsa pencere dinleyicileri yeterlidir.
    }
    el.classList.add('dragging');
    const move = (ev: PointerEvent) => {
      const st = stateRef.current;
      if (!st) return;
      const next = Math.min(max, Math.max(min, st.startWidth + direction * (ev.clientX - st.startX)));
      onChange(next);
    };
    const up = () => {
      stateRef.current = null;
      el.classList.remove('dragging');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  return (
    <div
      className="resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      title={label}
      onPointerDown={onPointerDown}
    />
  );
}

export function Spinner({ size = 16 }: { size?: number }) {
  return <LoaderCircle size={size} className="spinner" aria-hidden="true" />;
}

export function LoadingBlock({ label = 'Yükleniyor…' }: { label?: string }) {
  return (
    <div className="loading-center" role="status" aria-live="polite">
      <Spinner size={18} />
      <span>{label}</span>
    </div>
  );
}

export function SkeletonRows({ count = 6 }: { count?: number }) {
  return (
    <div className="list-state" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div className="sk-row" key={i}>
          <div className="skeleton" style={{ width: 32, height: 32, borderRadius: '50%', flexShrink: 0 }} />
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="skeleton" style={{ height: 11, width: `${38 + ((i * 17) % 30)}%` }} />
            <div className="skeleton" style={{ height: 11, width: `${62 + ((i * 11) % 24)}%` }} />
            <div className="skeleton" style={{ height: 9, width: `${44 + ((i * 7) % 30)}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  text,
  children,
}: {
  icon: ReactNode;
  title: string;
  text?: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      <span className="empty-icon" aria-hidden="true">
        {icon}
      </span>
      <h3>{title}</h3>
      {text ? <p>{text}</p> : null}
      {children}
    </div>
  );
}

export function ErrorBanner({
  message,
  onRetry,
  onDismiss,
}: {
  message: string;
  onRetry?: () => void;
  onDismiss?: () => void;
}) {
  return (
    <div className="banner banner-danger" role="alert">
      <CircleAlert size={16} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
      <span style={{ flex: 1, minWidth: 0 }}>{message}</span>
      {onRetry ? (
        <button type="button" className="btn btn-sm btn-ghost" onClick={onRetry}>
          <RefreshCw size={13} aria-hidden="true" />
          Tekrar dene
        </button>
      ) : null}
      {onDismiss ? (
        <button type="button" className="icon-btn sm" onClick={onDismiss} aria-label="Uyarıyı kapat" title="Kapat">
          <X size={14} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

export function errorText(err: unknown): string {
  return errorMessage(err);
}

export function Dialog({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    ref.current?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`dialog${wide ? ' wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={ref}
      >
        <div className="dialog-head">
          <h2 className="dialog-title">{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Pencereyi kapat" title="Kapat">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function MenuButton({
  title,
  trigger,
  triggerClass = 'icon-btn',
  align = 'right',
  children,
  disabled,
}: {
  title: string;
  trigger?: ReactNode;
  triggerClass?: string;
  align?: 'left' | 'right';
  children: (close: () => void) => ReactNode;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <span className="menu-anchor" ref={ref}>
      <button
        type="button"
        className={triggerClass}
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        {trigger ?? <MoreHorizontal size={16} aria-hidden="true" />}
      </button>
      {open ? (
        <div className={`menu${align === 'left' ? ' left' : ''}`} role="menu">
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </span>
  );
}

export function Avatar({ name, lg = false }: { name: string; lg?: boolean }) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  let text = '?';
  if (parts.length >= 2) {
    text =
      (Array.from(parts[0]!)[0] ?? '').toLocaleUpperCase('tr-TR') +
      (Array.from(parts[parts.length - 1]!)[0] ?? '').toLocaleUpperCase('tr-TR');
  } else if (parts.length === 1) {
    text = Array.from(parts[0]!).slice(0, 2).join('').toLocaleUpperCase('tr-TR');
  }
  return (
    <span className={`avatar${lg ? ' lg' : ''}`} aria-hidden="true">
      {text}
    </span>
  );
}

/** Hesabın renkli noktası: baş harf, hesap renginin üstünde. Renk 0..7 arası belirteçlerden gelir. */
export function AccountDot({ color, name, size = 'md' }: { color: number; name: string; size?: 'sm' | 'md' }) {
  const initial = Array.from(name.trim())[0]?.toLocaleUpperCase('tr-TR') ?? '?';
  return (
    <span className={`acct-dot${size === 'sm' ? ' sm' : ''}`} data-c={color} aria-hidden="true">
      {initial}
    </span>
  );
}

const LABEL_TEXT = { siparis: 'Sipariş', iade: 'İade' } as const;

/** Konudan kendiliğinden etiket çipi (postalar taşınmaz). Giden/taslak/çöp/spam konuşmalarında gösterilmez. */
export function LabelChip({ conv }: { conv: Pick<ConversationSummary, 'subject' | 'latest'> }) {
  const folder = conv.latest.folderId;
  if (folder !== 'inbox' && folder !== 'archive') return null;
  const label = labelForSubject(conv.subject);
  return label ? <span className={`label-chip ${label}`}>{LABEL_TEXT[label]}</span> : null;
}
