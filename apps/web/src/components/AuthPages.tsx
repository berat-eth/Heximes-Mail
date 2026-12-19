import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import type { MailServerSettings, SessionInfo } from '@heximes/shared';
import { Download, Eye, EyeOff, Lock, Mail, PanelRight, ShieldCheck, Smartphone } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LIMITS } from '@heximes/shared';
import { errorMessage, sessionApi } from '../lib/api';
import { getApi, pickActive, removeAccountFromSession, useSession } from '../lib/accounts';
import { useGo } from '../lib/nav';
import { useInstallPrompt } from '../lib/pwa';
import { useMeta } from '../lib/queries';
import { guessForDomain, loadSavedServer, presetForEmail, saveServer, SERVER_PRESETS } from '../lib/servers';
import { EMPTY_SERVER, ServerSettingsPanel, matchPreset, serverProblem } from './ServerSettingsPanel';
import { ErrorBanner, Spinner } from './ui';

const FEATURES = [
  { icon: ShieldCheck, title: 'Güvenli oturum', text: 'Şifreniz şifrelenerek saklanır, oturumunuz yalnızca bu cihaza aittir.' },
  { icon: PanelRight, title: 'Müşteri bilgisi yanınızda', text: 'Sipariş, kargo ve iade bilgisi postanın hemen yanında.' },
  { icon: Smartphone, title: 'Her cihazda uygulama', text: 'Masaüstüne veya telefonunuza yükleyip uygulama gibi kullanın.' },
];

/** Giriş ve şifre ekranlarının ortak iki sütunlu düzeni. */
function AuthLayout({ children }: { children: ReactNode }) {
  const install = useInstallPrompt();
  const year = new Date().getFullYear();
  return (
    <div className="auth-page">
      <aside className="auth-hero" aria-hidden="true">
        <svg className="auth-hero-pattern" viewBox="0 0 400 400" preserveAspectRatio="xMidYMid slice">
          <defs>
            <pattern id="hm-hex" width="56" height="97" patternUnits="userSpaceOnUse" patternTransform="scale(1.2)">
              <path d="M28 0 L56 16 L56 48 L28 64 L0 48 L0 16 Z M28 64 L28 97" fill="none" stroke="currentColor" strokeWidth="1" />
            </pattern>
          </defs>
          <rect width="400" height="400" fill="url(#hm-hex)" />
        </svg>
        <div className="auth-hero-inner">
          <div className="auth-hero-brand">
            <span className="auth-hero-logo">
              <img src="/logo.png" alt="" width={34} height={34} />
            </span>
            Heximes Mail
          </div>
          <div className="auth-hero-copy">
            <h2>İşinizin postası, tek sakin ekranda.</h2>
            <p>Müşteri yazışmalarınızı, siparişlerinizi ve ekiplerinizi aynı yerde toplayın.</p>
          </div>
          <ul className="auth-features">
            {FEATURES.map(({ icon: Icon, title, text }) => (
              <li key={title}>
                <span className="auth-feature-icon">
                  <Icon size={18} />
                </span>
                <span>
                  <strong>{title}</strong>
                  <small>{text}</small>
                </span>
              </li>
            ))}
          </ul>
          <div className="auth-hero-foot">© {year} Heximes</div>
        </div>
      </aside>
      <main className="auth-main">
        <div className="auth-card">{children}</div>
        {install ? (
          <button type="button" className="btn btn-ghost auth-install" onClick={() => void install()}>
            <Download size={15} aria-hidden="true" />
            Heximes Mail'i uygulama olarak yükle
          </button>
        ) : null}
      </main>
    </div>
  );
}

function AuthBrand() {
  return (
    <div className="auth-brand">
      <img className="brand-logo" src="/logo.png" alt="" width={40} height={40} />
      <span>Heximes Mail</span>
    </div>
  );
}

/** Solunda simge, isteğe bağlı şifre göster/gizle düğmesi olan giriş alanı. */
function AuthField({
  id,
  label,
  icon,
  type,
  value,
  onChange,
  autoComplete,
  placeholder,
  autoFocus,
}: {
  id: string;
  label: string;
  icon: ReactNode;
  type: 'email' | 'password';
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const [shown, setShown] = useState(false);
  const isPassword = type === 'password';
  return (
    <div>
      <label className="form-label" htmlFor={id}>
        {label}
      </label>
      <div className="auth-field">
        <span className="auth-field-icon" aria-hidden="true">
          {icon}
        </span>
        <input
          id={id}
          className="field"
          type={isPassword && shown ? 'text' : type}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          placeholder={placeholder}
          autoFocus={autoFocus}
          spellCheck={false}
          required
        />
        {isPassword ? (
          <button
            type="button"
            className="auth-field-toggle"
            onClick={() => setShown((v) => !v)}
            aria-label={shown ? 'Şifreyi gizle' : 'Şifreyi göster'}
            aria-pressed={shown}
            title={shown ? 'Şifreyi gizle' : 'Şifreyi göster'}
          >
            {shown ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export interface LoginInput {
  email: string;
  password: string;
  server?: MailServerSettings;
}

/** E-posta, şifre ve sunucu ayarları formu: giriş ekranı ve "Hesap ekle" penceresi aynı formu kullanır. */
export function LoginForm({
  idPrefix,
  submit,
  onSuccess,
  submitLabel,
  pendingLabel,
}: {
  idPrefix: string;
  submit: (input: LoginInput) => Promise<unknown>;
  onSuccess: (result: unknown, input: LoginInput) => void;
  submitLabel: string;
  pendingLabel: string;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  // ---- sunucu ayarları ----
  const { data: meta } = useMeta();
  const saved = useMemo(() => loadSavedServer(), []);
  const [server, setServer] = useState<MailServerSettings>(saved?.settings ?? EMPTY_SERVER);
  const [presetId, setPresetId] = useState<string>(() =>
    saved ? (matchPreset(saved.settings)?.id ?? 'custom') : 'custom',
  );
  // Kullanıcı ayarlara elle dokunduysa e-postadan otomatik algılama yapılmaz.
  const [serverTouched, setServerTouched] = useState(Boolean(saved));
  const [panelOpen, setPanelOpen] = useState(saved?.enabled ?? false);
  const customAllowed = meta?.customServers === true;
  const serverRequired = customAllowed && !meta?.defaultServer;
  const useCustom = customAllowed && (serverRequired || panelOpen);

  const detectFromEmail = (value: string) => {
    if (serverTouched) return;
    const preset = presetForEmail(value);
    if (preset) {
      setServer({ ...preset.settings, username: '' });
      setPresetId(preset.id);
      return;
    }
    const guess = guessForDomain(value);
    if (guess) {
      setServer({ ...guess, username: '' });
      setPresetId('custom');
    }
  };

  const changePreset = (id: string) => {
    setServerTouched(true);
    setPresetId(id);
    const preset = SERVER_PRESETS.find((p) => p.id === id);
    if (preset) setServer((prev) => ({ ...preset.settings, username: prev.username }));
  };

  const changeServer = (next: MailServerSettings) => {
    setServerTouched(true);
    setServer(next);
    setPresetId(matchPreset(next)?.id ?? 'custom');
    setLocalError(null);
  };

  const login = useMutation({
    mutationFn: submit,
    onSuccess: (result, input) => {
      saveServer(Boolean(input.server), input.server ?? saved?.settings ?? null);
      setPassword('');
      onSuccess(result, input);
    },
  });

  const error = localError ?? (login.error ? errorMessage(login.error) : null);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (login.isPending) return;
    const trimmed = email.trim();
    if (!trimmed || !password) {
      setLocalError('E-posta adresinizi ve şifrenizi girin.');
      return;
    }
    let serverInput: MailServerSettings | undefined;
    if (useCustom) {
      const problem = serverProblem(server);
      if (problem) {
        setPanelOpen(true);
        setLocalError(problem);
        return;
      }
      serverInput = {
        imap: { ...server.imap, host: server.imap.host.trim() },
        smtp: { ...server.smtp, host: server.smtp.host.trim() },
        ...(server.username?.trim() ? { username: server.username.trim() } : {}),
      };
    }
    setLocalError(null);
    login.mutate({ email: trimmed, password, server: serverInput });
  };

  return (
    <form className="form-stack auth-form" onSubmit={onSubmit} noValidate>
      {error ? <ErrorBanner message={error} /> : null}
      <AuthField
        id={`${idPrefix}-email`}
        label="E-posta"
        icon={<Mail size={16} />}
        type="email"
        value={email}
        onChange={(v) => {
          setEmail(v);
          setLocalError(null);
          detectFromEmail(v);
        }}
        autoComplete="username"
        placeholder="ornek@alanadi.com"
        autoFocus
      />
      <AuthField
        id={`${idPrefix}-password`}
        label="Şifre"
        icon={<Lock size={16} />}
        type="password"
        value={password}
        onChange={(v) => {
          setPassword(v);
          setLocalError(null);
        }}
        autoComplete="current-password"
        placeholder="Şifreniz"
      />
      {customAllowed ? (
        <ServerSettingsPanel
          open={panelOpen}
          onToggle={() => setPanelOpen((v) => !v)}
          active={useCustom}
          defaultLabel={meta?.defaultServer?.imap.host ?? null}
          value={server}
          onChange={changeServer}
          presetId={presetId}
          onPresetChange={changePreset}
        />
      ) : null}
      <button type="submit" className="btn btn-primary auth-submit" disabled={login.isPending}>
        {login.isPending ? (
          <>
            <Spinner size={15} />
            {pendingLabel}
          </>
        ) : (
          submitLabel
        )}
      </button>
    </form>
  );
}

export function LoginPage() {
  const qc = useQueryClient();
  const go = useGo();

  return (
    <AuthLayout>
      <AuthBrand />
      <h1 className="auth-title">Tekrar hoş geldiniz</h1>
      <p className="auth-sub">Devam etmek için e-posta hesabınızla giriş yapın.</p>

      <LoginForm
        idPrefix="login"
        submit={(input) => sessionApi.login(input.email, input.password, input.server)}
        onSuccess={(info) => {
          const session = info as SessionInfo;
          qc.setQueryData(['session'], session);
          if (pickActive(session.accounts)?.mustChangePassword) {
            go.toPassword();
          } else {
            go.toMailReplace({ folder: 'inbox' });
          }
        }}
        submitLabel="Giriş yap"
        pendingLabel="Giriş yapılıyor…"
      />

      <p className="auth-note">
        <ShieldCheck size={14} aria-hidden="true" />
        Oturum çerezi yalnızca bu site için geçerlidir. Şifreniz sunucuda düz metin olarak saklanmaz.
      </p>
    </AuthLayout>
  );
}

export function ChangePasswordPage() {
  const qc = useQueryClient();
  const go = useGo();
  const { data: session } = useSession();
  // Şifresi değiştirilmesi gereken hesap: etkin hesap.
  const active = pickActive(session?.accounts ?? []);
  const multi = (session?.accounts.length ?? 0) > 1;
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const change = useMutation({
    mutationFn: () => getApi(active!.id).changePassword(current, next, confirm),
    onSuccess: (info) => {
      qc.setQueryData(['session'], info);
      setCurrent('');
      setNext('');
      setConfirm('');
      go.toMailReplace({ folder: 'inbox' });
    },
  });

  const logout = useMutation({
    mutationFn: () => removeAccountFromSession(active!.id),
    onSuccess: (ended) => {
      if (ended) go.toLogin();
      else go.toMailReplace({ folder: 'inbox' });
    },
  });

  const error = localError ?? (change.error ? errorMessage(change.error) : null);
  const minLen = LIMITS.minPasswordLength;

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (change.isPending) return;
    if (!current) {
      setLocalError('Mevcut şifrenizi girin.');
      return;
    }
    if (!next || !confirm) {
      setLocalError('Yeni şifrenizi iki kez girin.');
      return;
    }
    if (next.length < minLen) {
      setLocalError(`Yeni şifre en az ${minLen} karakter olmalı.`);
      return;
    }
    if (next !== confirm) {
      setLocalError('Şifreler eşleşmiyor.');
      return;
    }
    if (next === current) {
      setLocalError('Yeni şifre mevcut şifreyle aynı olamaz.');
      return;
    }
    setLocalError(null);
    change.mutate();
  };

  return (
    <AuthLayout>
      <AuthBrand />
      <h1 className="auth-title">Şifrenizi belirleyin</h1>
      <p className="auth-sub">
        Hesabınızı korumak için mevcut şifrenizle giriş yaptıktan sonra yeni bir şifre belirlemeniz
        gerekiyor.
      </p>

      <form className="form-stack" onSubmit={onSubmit} noValidate>
        {error ? <ErrorBanner message={error} /> : null}
        <AuthField
          id="pw-current"
          label="Mevcut şifre"
          icon={<Lock size={16} />}
          type="password"
          value={current}
          onChange={(v) => {
            setCurrent(v);
            setLocalError(null);
          }}
          autoComplete="current-password"
          autoFocus
        />
        <AuthField
          id="pw-next"
          label="Yeni şifre"
          icon={<Lock size={16} />}
          type="password"
          value={next}
          onChange={(v) => {
            setNext(v);
            setLocalError(null);
          }}
          autoComplete="new-password"
        />
        <AuthField
          id="pw-confirm"
          label="Yeni şifre (tekrar)"
          icon={<Lock size={16} />}
          type="password"
          value={confirm}
          onChange={(v) => {
            setConfirm(v);
            setLocalError(null);
          }}
          autoComplete="new-password"
        />
        <div className="hint">
          Yeni şifre en az {minLen} karakter olmalı, mevcut şifrenizden farklı olmalı ve iki kez aynı
          yazılmalı. Çok uzun veya yaygın kullanılan şifreler kabul edilmez.
        </div>
        <button
          type="submit"
          className="btn btn-primary auth-submit"
          disabled={change.isPending}
        >
          {change.isPending ? (
            <>
              <Spinner size={15} />
              Şifre değiştiriliyor…
            </>
          ) : (
            'Şifreyi değiştir'
          )}
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          style={{ justifyContent: 'center' }}
          disabled={logout.isPending}
          onClick={() => logout.mutate()}
        >
          {logout.isPending ? 'Çıkış yapılıyor…' : multi ? 'Bu hesaptan çık' : 'Çıkış yap'}
        </button>
      </form>
    </AuthLayout>
  );
}
