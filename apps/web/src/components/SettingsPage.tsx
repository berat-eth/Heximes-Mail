import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Bold,
  Italic,
  Link2,
  LogOut,
  Plus,
  Trash2,
  Underline as UnderlineIcon,
} from 'lucide-react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import UnderlineExtension from '@tiptap/extension-underline';
import LinkExtension from '@tiptap/extension-link';
import {
  ACCOUNT_COLORS,
  unknownPlaceholders,
  type QuickReply,
  type UserSettings,
} from '@heximes/shared';
import { logoutAllAccounts, removeAccountFromSession, syncAfterRemoval, useAccounts, useApi } from '../lib/accounts';
import { errorMessage } from '../lib/api';
import { formatDateTime, timeAgo } from '../lib/format';
import { useGo } from '../lib/nav';
import {
  DENSITY_LABELS,
  PALETTE_LABELS,
  usePrefs,
  type Density,
  type Palette,
  type ThemePref,
} from '../lib/prefs';
import { useSessions, useSettings } from '../lib/queries';
import { rootClient } from '../lib/root-client';
import { useToast } from '../lib/toast';
import { AccountDot, ErrorBanner, SkeletonRows, Spinner } from './ui';
import { EncryptionSettings } from './EncryptionPanel';
import { lockKey } from '../lib/pgp';

const PALETTES: Palette[] = ['yesil', 'mavi', 'lacivert', 'turuncu', 'bordo', 'notr'];
const DENSITIES: Density[] = ['rahat', 'normal', 'siki'];
const THEMES: { value: ThemePref; label: string }[] = [
  { value: 'light', label: 'Açık' },
  { value: 'dark', label: 'Koyu' },
  { value: 'system', label: 'Sistem' },
];

function SignatureEditor({
  initialHtml,
  onChange,
}: {
  initialHtml: string;
  onChange: (html: string) => void;
}) {
  const toast = useToast();
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: false, underline: false }),
      UnderlineExtension,
      LinkExtension.configure({
        openOnClick: false,
        autolink: true,
        HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
      }),
    ],
    content: initialHtml || '<p></p>',
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: 'tiptap',
        'aria-label': 'E-posta imzası',
        role: 'textbox',
        'aria-multiline': 'true',
        style: 'min-height:120px',
      },
    },
    onUpdate: ({ editor: ed }) => onChange(ed.getHTML()),
  });

  const setLink = () => {
    if (!editor) return;
    const input = window.prompt('Bağlantı adresi (https://…)', 'https://');
    if (input === null) return;
    const raw = input.trim();
    if (!raw) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      return;
    }
    const candidate = /^(https?:\/\/|mailto:)/i.test(raw) ? raw : `https://${raw}`;
    let safe: string | null = null;
    try {
      const u = new URL(candidate);
      if ((u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password) safe = u.href;
      else if (u.protocol === 'mailto:') safe = `mailto:${decodeURIComponent(u.pathname)}`;
    } catch {
      safe = null;
    }
    if (!safe || /\s/.test(safe)) {
      toast.push({ message: 'Geçersiz bağlantı adresi.', tone: 'error' });
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: safe }).run();
  };

  return (
    <div className="editor-shell" style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius)' }}>
      <div className="toolbar" role="toolbar" aria-label="İmza biçimlendirme">
        <button
          type="button"
          className={`icon-btn sm${editor?.isActive('bold') ? ' active' : ''}`}
          title="Kalın"
          aria-label="Kalın"
          onClick={() => editor?.chain().focus().toggleBold().run()}
        >
          <Bold size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`icon-btn sm${editor?.isActive('italic') ? ' active' : ''}`}
          title="İtalik"
          aria-label="İtalik"
          onClick={() => editor?.chain().focus().toggleItalic().run()}
        >
          <Italic size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`icon-btn sm${editor?.isActive('underline') ? ' active' : ''}`}
          title="Altı çizili"
          aria-label="Altı çizili"
          onClick={() => editor?.chain().focus().toggleUnderline().run()}
        >
          <UnderlineIcon size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`icon-btn sm${editor?.isActive('link') ? ' active' : ''}`}
          title="Bağlantı ekle"
          aria-label="Bağlantı ekle"
          onClick={setLink}
        >
          <Link2 size={15} aria-hidden="true" />
        </button>
      </div>
      <EditorContent editor={editor} />
    </div>
  );
}

function SettingsForm({ initial }: { initial: UserSettings }) {
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const [displayName, setDisplayName] = useState(initial.displayName ?? '');
  const [signatureHtml, setSignatureHtml] = useState(initial.signatureHtml);
  const [quickReplies, setQuickReplies] = useState<QuickReply[]>(initial.quickReplies);
  const [desktop, setDesktop] = useState(initial.notifications.desktop);
  const [accountColor, setAccountColor] = useState(initial.accountColor);

  const cleaned = useMemo(
    () => quickReplies.filter((q) => q.title.trim() !== '' || q.body.trim() !== ''),
    [quickReplies],
  );
  const dirty =
    displayName.trim() !== (initial.displayName ?? '') ||
    signatureHtml !== initial.signatureHtml ||
    JSON.stringify(cleaned) !== JSON.stringify(initial.quickReplies) ||
    desktop !== initial.notifications.desktop ||
    accountColor !== initial.accountColor;

  const save = useMutation({
    mutationFn: (next: UserSettings) => api.saveSettings(next),
    onSuccess: (saved) => {
      qc.setQueryData(['settings', api.accountId], saved);
      void rootClient.invalidateQueries({ queryKey: ['hesap-ozet', api.accountId] });
      toast.push({ message: 'Ayarlar kaydedildi.' });
    },
    onError: (err) => {
      toast.push({ message: `Ayarlar kaydedilemedi: ${errorMessage(err)}`, tone: 'error' });
    },
  });

  const onSave = () => {
    save.mutate({
      displayName: displayName.trim(),
      signatureHtml,
      quickReplies: cleaned,
      notifications: { desktop },
      accountColor,
    });
  };

  const addQuickReply = () => {
    setQuickReplies((prev) => [
      ...prev,
      {
        id: `qr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        title: '',
        body: '',
      },
    ]);
  };

  const onToggleDesktop = async (checked: boolean) => {
    setDesktop(checked);
    if (!checked || typeof Notification === 'undefined') return;
    if (Notification.permission === 'default') {
      try {
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') {
          toast.push({
            message: 'Tarayıcı bildirim izni verilmedi. Bildirimler yalnızca izin verirseniz gösterilir.',
            tone: 'error',
          });
        }
      } catch {
        // Bildirim izni istenemedi.
      }
    } else if (Notification.permission === 'denied') {
      toast.push({
        message: 'Tarayıcı bildirimlerine izin verilmemiş. Tarayıcı ayarlarından izin verebilirsiniz.',
        tone: 'error',
      });
    }
  };

  return (
    <>
      <div className="row" style={{ position: 'sticky', bottom: 8, zIndex: 10, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px', boxShadow: 'var(--shadow-sm)' }}>
        <span className="grow hint">
          {dirty ? 'Kaydedilmemiş değişiklikler var.' : 'Tüm değişiklikler kaydedildi.'}
        </span>
        <button type="button" className="btn btn-primary btn-sm" disabled={!dirty || save.isPending} onClick={onSave}>
          {save.isPending ? <Spinner size={13} /> : null}
          {save.isPending ? 'Kaydediliyor…' : 'Değişiklikleri kaydet'}
        </button>
      </div>

      <section className="settings-section" aria-labelledby="s-identity">
        <h2 id="s-identity">Gönderen adı</h2>
        <p>Gönderdiğiniz postalarda alıcının gördüğü ad. Boş bırakırsanız yalnızca e-posta adresiniz görünür.</p>
        <div style={{ maxWidth: 420 }}>
          <label className="form-label" htmlFor="s-display-name">
            Ad
          </label>
          <input
            id="s-display-name"
            className="field"
            value={displayName}
            maxLength={100}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Örn. Berat Şimşek veya Heximes Destek"
            autoComplete="name"
          />
        </div>
        <div>
          <div className="form-label" id="lbl-acct-color">
            Hesap rengi
          </div>
          <div className="acct-swatches" role="group" aria-labelledby="lbl-acct-color">
            {Array.from({ length: ACCOUNT_COLORS }, (_, c) => (
              <button
                key={c}
                type="button"
                className="acct-swatch"
                aria-pressed={accountColor === c}
                aria-label={`Renk ${c + 1}`}
                onClick={() => setAccountColor(c)}
              >
                <AccountDot color={c} name={displayName || '•'} />
              </button>
            ))}
          </div>
          <div className="hint">Birden çok hesap kullanıyorsanız hesabı menüde ve listelerde bu renkle ayırt edersiniz.</div>
        </div>
      </section>

      <section className="settings-section" aria-labelledby="s-signature">
        <h2 id="s-signature">E-posta imzası</h2>
        <p>Yeni posta, yanıt ve iletilerin sonuna otomatik olarak eklenir.</p>
        <SignatureEditor initialHtml={initial.signatureHtml} onChange={setSignatureHtml} />
      </section>

      <section className="settings-section" aria-labelledby="s-quick">
        <h2 id="s-quick">Hızlı yanıtlar</h2>
        <p>
          Yazarken tek tıkla eklenir. Yer tutucular müşteri bilgileriyle doldurulur:{' '}
          <code>{'{{musteri_adi}}'}</code>, <code>{'{{siparis_no}}'}</code>,{' '}
          <code>{'{{takip_no}}'}</code>
        </p>
        {quickReplies.length === 0 ? (
          <div className="hint">Henüz hızlı yanıt yok.</div>
        ) : (
          quickReplies.map((q, idx) => {
            const unknown = unknownPlaceholders(q.body);
            return (
              <div className="qr-row" key={q.id}>
                <div className="qr-top">
                  <label className="sr-only" htmlFor={`qr-title-${q.id}`}>
                    Hızlı yanıt başlığı
                  </label>
                  <input
                    id={`qr-title-${q.id}`}
                    className="field grow"
                    value={q.title}
                    maxLength={80}
                    placeholder={`Hızlı yanıt başlığı ${idx + 1}`}
                    onChange={(e) =>
                      setQuickReplies((prev) =>
                        prev.map((x) => (x.id === q.id ? { ...x, title: e.target.value } : x)),
                      )
                    }
                  />
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ color: 'var(--danger)' }}
                    title="Hızlı yanıtı sil"
                    aria-label="Hızlı yanıtı sil"
                    onClick={() => setQuickReplies((prev) => prev.filter((x) => x.id !== q.id))}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </div>
                <label className="sr-only" htmlFor={`qr-body-${q.id}`}>
                  Hızlı yanıt metni
                </label>
                <textarea
                  id={`qr-body-${q.id}`}
                  className="field"
                  rows={4}
                  value={q.body}
                  maxLength={4000}
                  placeholder="Merhaba {{musteri_adi}}, …"
                  style={{ width: '100%', height: 'auto', padding: '8px 10px', resize: 'vertical', lineHeight: 1.5 }}
                  onChange={(e) =>
                    setQuickReplies((prev) =>
                      prev.map((x) => (x.id === q.id ? { ...x, body: e.target.value } : x)),
                    )
                  }
                />
                {unknown.length > 0 ? (
                  <div className="error-text" role="alert">
                    Tanınmayan yer tutucu: {unknown.map((u) => `{{${u}}}`).join(', ')}. Bilinenler:{' '}
                    {'{{musteri_adi}}'}, {'{{siparis_no}}'}, {'{{takip_no}}'}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
        <div>
          <button type="button" className="btn btn-sm" onClick={addQuickReply}>
            <Plus size={14} aria-hidden="true" />
            Yeni hızlı yanıt ekle
          </button>
        </div>
      </section>

      <section className="settings-section" aria-labelledby="s-notifications">
        <h2 id="s-notifications">Bildirimler</h2>
        <p>Sekme arka plandayken yeni posta geldiğinde masaüstü bildirimi gösterilir.</p>
        <label className="check-row">
          <input
            type="checkbox"
            checked={desktop}
            onChange={(e) => void onToggleDesktop(e.target.checked)}
          />
          Masaüstü bildirimlerini aç
        </label>
        <div className="hint">
          Bildirim içeriğinde ileti konusu veya gönderen adresi yer almaz; yalnızca yeni posta
          olduğu bildirilir. Bildirimler için tarayıcı izni gerekir.
        </div>
      </section>
    </>
  );
}

function SessionsList() {
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const go = useGo();
  const sessions = useSessions();

  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeSession(id),
    onSuccess: (res) => {
      if (res.current) {
        // Bu oturumdan yalnız bu hesap çıkarıldı; başka hesap varsa o açık kalır.
        void syncAfterRemoval(api.accountId, res.ended).then((ended) => {
          toast.push({ message: 'Oturumunuz kapatıldı.' });
          if (ended) go.toLogin();
          else go.toMail({ folder: 'inbox' });
        });
        return;
      }
      toast.push({ message: 'Oturum kapatıldı.' });
      void qc.invalidateQueries({ queryKey: ['sessions'] });
    },
    onError: (err) => {
      toast.push({ message: `Oturum kapatılamadı: ${errorMessage(err)}`, tone: 'error' });
    },
  });

  if (sessions.isPending) return <SkeletonRows count={2} />;
  if (sessions.isError) {
    return (
      <ErrorBanner message="Oturumlar yüklenemedi." onRetry={() => void sessions.refetch()} />
    );
  }
  const items = sessions.data ?? [];
  if (items.length === 0) return <div className="hint">Aktif oturum bulunmuyor.</div>;

  return (
    <div>
      {items.map((s) => (
        <div className="session-row" key={s.id}>
          <div className="grow">
            <div style={{ fontWeight: 600, fontSize: 13, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span>{s.device || 'Bilinmeyen cihaz'}</span>
              {s.current ? <span className="badge">Bu cihaz</span> : null}
            </div>
            <div className="meta">
              Giriş: {formatDateTime(s.createdAt)} · Son etkinlik: {timeAgo(s.lastSeen)}
            </div>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            disabled={revoke.isPending}
            onClick={() => revoke.mutate(s.id)}
          >
            {s.current ? 'Oturumu kapat ve çık' : 'Oturumu kapat'}
          </button>
        </div>
      ))}
    </div>
  );
}

export function SettingsPage() {
  const go = useGo();
  const { prefs, update } = usePrefs();
  const toast = useToast();
  const settingsQuery = useSettings();
  const { accounts, active } = useAccounts();

  const logout = useMutation({
    mutationFn: () => logoutAllAccounts(),
    onSettled: () => {
      toast.push({ message: 'Çıkış yapıldı.' });
      go.toLogin();
    },
  });
  const leave = useMutation({
    mutationFn: () => removeAccountFromSession(active.id),
    onSuccess: (ended) => {
      lockKey();
      toast.push({ message: `${active.email} hesabından çıkıldı.` });
      if (ended) go.toLogin();
      else go.toMail({ folder: 'inbox' });
    },
    onError: (err) => toast.push({ message: errorMessage(err), tone: 'error' }),
  });

  return (
    <div className="settings-page">
      <div className="settings-inner">
        <div className="settings-head">
          <button
            type="button"
            className="icon-btn"
            onClick={() => go.toMail({ folder: 'inbox' })}
            aria-label="Postaya dön"
            title="Postaya dön"
          >
            <ArrowLeft size={18} aria-hidden="true" />
          </button>
          <h1>Ayarlar</h1>
          {accounts.length > 1 ? <span className="hint">{active.email}</span> : null}
        </div>

        <section className="settings-section" aria-labelledby="s-appearance">
          <h2 id="s-appearance">Görünüm</h2>
          <p>Tema, renk paleti ve yoğunluk bu cihazda saklanır.</p>
          <div>
            <div className="form-label" id="lbl-theme">
              Tema
            </div>
            <div className="seg" role="group" aria-labelledby="lbl-theme">
              {THEMES.map((t) => (
                <button
                  key={t.value}
                  type="button"
                  className={prefs.theme === t.value ? 'active' : undefined}
                  aria-pressed={prefs.theme === t.value}
                  onClick={() => update({ theme: t.value })}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="form-label" id="lbl-palette">
              Renk paleti
            </div>
            <div className="option-grid" role="group" aria-labelledby="lbl-palette">
              {PALETTES.map((p) => (
                <button
                  key={p}
                  type="button"
                  className={`option-card${prefs.palette === p ? ' active' : ''}`}
                  aria-pressed={prefs.palette === p}
                  onClick={() => update({ palette: p })}
                >
                  <span className="swatch" data-palette={p} style={{ background: 'var(--accent)' }} aria-hidden="true" />
                  <span>{PALETTE_LABELS[p]}{p === 'yesil' ? ' (varsayılan)' : ''}</span>
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="form-label" id="lbl-density">
              Yoğunluk
            </div>
            <div className="seg" role="group" aria-labelledby="lbl-density">
              {DENSITIES.map((d) => (
                <button
                  key={d}
                  type="button"
                  className={prefs.density === d ? 'active' : undefined}
                  aria-pressed={prefs.density === d}
                  onClick={() => update({ density: d })}
                >
                  {DENSITY_LABELS[d]}
                </button>
              ))}
            </div>
          </div>
          <div className="hint">
            Liste ve müşteri paneli genişliklerini ayırıcıyı sürükleyerek değiştirebilirsiniz;
            genişlikler hatırlanır.
          </div>
        </section>

        {settingsQuery.isPending ? (
          <section className="settings-section">
            <SkeletonRows count={3} />
          </section>
        ) : settingsQuery.isError ? (
          <section className="settings-section">
            <ErrorBanner
              message={`Ayarlar yüklenemedi: ${errorMessage(settingsQuery.error)}`}
              onRetry={() => void settingsQuery.refetch()}
            />
          </section>
        ) : (
          <SettingsForm initial={settingsQuery.data} />
        )}

        <EncryptionSettings email={active.email} />

        <section className="settings-section" aria-labelledby="s-sessions">
          <h2 id="s-sessions">Aktif oturumlar</h2>
          <p>
            Açık oturumları buradan kapatabilirsiniz. Tanımadığınız bir oturum görürseniz kapatın.
          </p>
          <SessionsList />
        </section>

        <section className="settings-section" aria-labelledby="s-account">
          <h2 id="s-account">Hesap</h2>
          <div className="kv">
            <span className="k">E-posta</span>
            <span>{active.email}</span>
          </div>
          <div className="kv">
            <span className="k">Posta sunucusu</span>
            <span>
              {active.server ? `${active.server.imap} · ${active.server.smtp}` : 'IMAP / SMTP'}
            </span>
          </div>
          <div className="row">
            {accounts.length > 1 ? (
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => leave.mutate()}
                disabled={leave.isPending || logout.isPending}
              >
                <LogOut size={14} aria-hidden="true" />
                {leave.isPending ? 'Çıkış yapılıyor…' : 'Bu hesaptan çık'}
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={() => logout.mutate()}
              disabled={logout.isPending || leave.isPending}
            >
              <LogOut size={14} aria-hidden="true" />
              {logout.isPending ? 'Çıkış yapılıyor…' : accounts.length > 1 ? 'Tüm hesaplardan çık' : 'Çıkış yap'}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
