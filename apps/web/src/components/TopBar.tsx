import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronDown,
  LogOut,
  Menu,
  Moon,
  PenLine,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import type { ConnectionState } from '@heximes/shared';
import { api } from '../lib/api';
import { useGo, useMailSearch } from '../lib/nav';
import { sessionQuery } from '../lib/queries';
import { DENSITIES, DENSITY_LABELS, PALETTES, PALETTE_LABELS, usePrefs, type ThemePref } from '../lib/prefs';
import { useToast } from '../lib/toast';
import { Avatar, MenuButton } from './ui';

const CONN_LABEL: Record<ConnectionState, string> = {
  connected: 'Bağlantı kuruldu',
  reconnecting: 'Yeniden bağlanıyor',
  offline: 'Çevrimdışı',
};

export function TopBar({ onOpenRail, conn }: { onOpenRail: () => void; conn: ConnectionState }) {
  const go = useGo();
  const qc = useQueryClient();
  const toast = useToast();
  const mail = useMailSearch();
  const { data: session } = useQuery(sessionQuery);
  const [term, setTerm] = useState(mail.q ?? '');

  useEffect(() => {
    setTerm(mail.q ?? '');
  }, [mail.q]);

  const logout = useMutation({
    mutationFn: () => api.logout(),
    onSettled: () => {
      qc.clear();
      qc.setQueryData(['session'], null);
      toast.push({ message: 'Çıkış yapıldı.' });
      go.toLogin();
    },
  });

  const clearSearch = () => {
    setTerm('');
    go.toMail({ folder: mail.folder || 'inbox' });
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const value = term.trim();
    if (!value) {
      if (mail.q || mail.from || mail.subject || mail.body || mail.after || mail.before || mail.hasAttachment || mail.unread) {
        clearSearch();
      }
      return;
    }
    go.toMail((prev) => ({ ...prev, q: value, m: undefined }));
  };

  const email = session?.user.email ?? '';

  return (
    <header className="topbar">
      <button type="button" className="icon-btn only-mobile" onClick={onOpenRail} aria-label="Klasörler menüsünü aç" title="Klasörler">
        <Menu size={18} aria-hidden="true" />
      </button>
      <button type="button" className="brand" onClick={() => go.toMail({ folder: mail.folder || 'inbox' })} aria-label="Heximes Mail ana sayfa" style={{ border: 0, background: 'transparent', cursor: 'pointer' }}>
        <img className="brand-logo" src="/logo.png" alt="" width={30} height={30} />
        <span className="brand-text hide-mobile">Heximes Mail</span>
      </button>

      <form className="search-form" role="search" onSubmit={onSubmit}>
        <span className="search-icon" aria-hidden="true">
          <Search size={15} />
        </span>
        <label htmlFor="hp-search" className="sr-only">
          Posta ara
        </label>
        <input
          id="hp-search"
          className="field"
          type="search"
          name="q"
          placeholder="Posta ara: kişi, konu veya içerik"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          autoComplete="off"
          enterKeyHint="search"
        />
        {term ? (
          <button
            type="button"
            className="icon-btn sm"
            onClick={clearSearch}
            aria-label="Aramayı temizle"
            title="Aramayı temizle"
            style={{ position: 'absolute', right: 4 }}
          >
            <X size={14} aria-hidden="true" />
          </button>
        ) : null}
      </form>

      <span
        className={`conn-dot ${conn}`}
        title={CONN_LABEL[conn]}
        role="img"
        aria-label={CONN_LABEL[conn]}
      />

      <button
        type="button"
        className="btn btn-primary btn-sm only-mobile-compose"
        onClick={() => go.toCompose({ from: mail.folder || 'inbox' })}
        title="Yeni posta yaz"
        style={{ height: 32, padding: '0 10px', flexShrink: 0 }}
      >
        <PenLine size={15} aria-hidden="true" />
        <span className="hide-mobile">Yeni posta</span>
      </button>

      <TopActions />

      <MenuButton
        title="Hesap menüsü"
        triggerClass="btn btn-ghost account-btn"
        trigger={
          <>
            <Avatar name={email} />
            <span className="account-email hide-mobile" style={{ maxWidth: 170, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12.5 }}>
              {email}
            </span>
            <ChevronDown size={14} aria-hidden="true" />
          </>
        }
      >
        {(close) => (
          <>
            <div className="menu-head">{email || 'Hesap'}</div>
            {session ? (
              <div className="hint" style={{ padding: '0 10px 6px' }}>
                {session.server ? session.server.imap : 'IMAP / SMTP bağlantısı'}
              </div>
            ) : null}
            <div className="menu-sep" />
            <button
              type="button"
              className="menu-item"
              role="menuitem"
              onClick={() => {
                close();
                go.toSettings();
              }}
            >
              <Settings size={15} aria-hidden="true" />
              Ayarlar
            </button>
            <button
              type="button"
              className="menu-item danger"
              role="menuitem"
              disabled={logout.isPending}
              onClick={() => {
                close();
                logout.mutate();
              }}
            >
              <LogOut size={15} aria-hidden="true" />
              {logout.isPending ? 'Çıkış yapılıyor…' : 'Çıkış yap'}
            </button>
          </>
        )}
      </MenuButton>
    </header>
  );
}

const THEMES: { value: ThemePref; label: string }[] = [
  { value: 'light', label: 'Açık' },
  { value: 'dark', label: 'Koyu' },
  { value: 'system', label: 'Sistem' },
];

function isDarkNow(theme: ThemePref): boolean {
  if (theme === 'system') return window.matchMedia('(prefers-color-scheme: dark)').matches;
  return theme === 'dark';
}

/** Üst çubuk: AI asistan, tema değiştirme ve hızlı ayarlar. */
function TopActions() {
  const go = useGo();
  const { prefs, update } = usePrefs();
  const dark = isDarkNow(prefs.theme);

  return (
    <div className="top-actions">
      <MenuButton
        title="Heximes AI"
        triggerClass="icon-btn top-icon ai-btn"
        trigger={<Sparkles size={20} aria-hidden="true" />}
      >
        {() => (
          <div className="quick-panel ai-panel">
            <div className="quick-head">
              <Sparkles size={16} aria-hidden="true" className="ai-spark" />
              Heximes AI
              <span className="badge ai-soon">Yakında</span>
            </div>
            <p className="hint">Yapay zekâ asistanı henüz bağlanmadı. Bağlandığında şunları yapabilecek:</p>
            <ul className="ai-list">
              <li>Uzun konuşmaları tek paragrafta özetleme</li>
              <li>Gelen postaya yanıt taslağı hazırlama</li>
              <li>Yazdığınız metni düzeltme ve tonunu ayarlama</li>
            </ul>
            <p className="hint">Uçtan uca şifreli postalar yapay zekâya hiçbir zaman gönderilmez.</p>
          </div>
        )}
      </MenuButton>

      <button
        type="button"
        className="icon-btn top-icon"
        onClick={() => update({ theme: dark ? 'light' : 'dark' })}
        title={dark ? 'Açık temaya geç' : 'Koyu temaya geç'}
        aria-label={dark ? 'Açık temaya geç' : 'Koyu temaya geç'}
      >
        {dark ? <Sun size={20} aria-hidden="true" /> : <Moon size={20} aria-hidden="true" />}
      </button>

      <MenuButton
        title="Hızlı ayarlar"
        triggerClass="icon-btn top-icon"
        trigger={<SlidersHorizontal size={20} aria-hidden="true" />}
      >
        {(close) => (
          <div className="quick-panel">
            <div className="quick-head">Hızlı ayarlar</div>
            <div className="quick-label" id="q-theme">Tema</div>
            <div className="seg" role="group" aria-labelledby="q-theme">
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
            <div className="quick-label" id="q-palette">Renk</div>
            <div className="quick-swatches" role="group" aria-labelledby="q-palette">
              {PALETTES.map((p) => (
                <button
                  key={p}
                  type="button"
                  className={`quick-swatch${prefs.palette === p ? ' active' : ''}`}
                  data-palette={p}
                  aria-pressed={prefs.palette === p}
                  aria-label={PALETTE_LABELS[p]}
                  title={PALETTE_LABELS[p]}
                  onClick={() => update({ palette: p })}
                />
              ))}
            </div>
            <div className="quick-label" id="q-density">Liste yoğunluğu</div>
            <div className="seg" role="group" aria-labelledby="q-density">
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
            <label className="quick-check">
              <input
                type="checkbox"
                checked={prefs.railCollapsed}
                onChange={(e) => update({ railCollapsed: e.target.checked })}
              />
              Sol menüyü daralt
            </label>
            <div className="menu-sep" />
            <button
              type="button"
              className="btn btn-sm btn-ghost quick-all"
              onClick={() => {
                close();
                go.toSettings();
              }}
            >
              <Settings size={14} aria-hidden="true" />
              Tüm ayarları gör
            </button>
          </div>
        )}
      </MenuButton>
    </div>
  );
}
