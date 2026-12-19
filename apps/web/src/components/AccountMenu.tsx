import { useState, type KeyboardEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Check, ChevronDown, LogOut, Plus, Settings, UserMinus } from 'lucide-react';
import { MAX_ACCOUNTS, defaultAccountColor, type SessionInfo } from '@heximes/shared';
import {
  addAccountToSession,
  logoutAllAccounts,
  removeAccountFromSession,
  useAccountSummaries,
  useAccounts,
} from '../lib/accounts';
import { errorMessage } from '../lib/api';
import { useGo } from '../lib/nav';
import { usePathname } from '../lib/nav';
import { useToast } from '../lib/toast';
import { LoginForm } from './AuthPages';
import { AccountDot, Dialog, MenuButton } from './ui';

/** Ok tuşlarıyla menü satırları arasında gezinme. */
function moveFocus(e: KeyboardEvent<HTMLDivElement>): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)'));
  if (items.length === 0) return;
  e.preventDefault();
  const at = items.indexOf(document.activeElement as HTMLElement);
  let next = at;
  if (e.key === 'ArrowDown') next = at + 1 >= items.length ? 0 : at + 1;
  else if (e.key === 'ArrowUp') next = at <= 0 ? items.length - 1 : at - 1;
  else if (e.key === 'Home') next = 0;
  else next = items.length - 1;
  items[next]?.focus();
}

/** Üst çubuktaki hesap menüsü: hesaplar arasında geçiş, hesap ekleme ve çıkış. */
export function AccountMenu() {
  const go = useGo();
  const toast = useToast();
  const pathname = usePathname();
  const { accounts, active, setActive } = useAccounts();
  const summaries = useAccountSummaries(accounts);
  const [adding, setAdding] = useState(false);

  const label = (id: string, email: string) => summaries.get(id)?.displayName || email;
  const colorOf = (id: string) => summaries.get(id)?.color ?? defaultAccountColor(id);

  const leave = useMutation({
    mutationFn: () => removeAccountFromSession(active.id),
    onSuccess: (ended) => {
      toast.push({ message: ended ? 'Çıkış yapıldı.' : `${active.email} hesabından çıkıldı.` });
      if (ended) go.toLogin();
      else if (pathname === '/posta') go.toMail({ folder: 'inbox' });
    },
    onError: (err) => toast.push({ message: errorMessage(err), tone: 'error' }),
  });
  const leaveAll = useMutation({
    mutationFn: () => logoutAllAccounts(),
    onSettled: () => {
      toast.push({ message: 'Çıkış yapıldı.' });
      go.toLogin();
    },
  });

  const choose = (id: string) => {
    if (id === active.id) return;
    setActive(id);
    // Şifresi değiştirilmesi gereken hesap yalnız şifre ekranına gider; diğer hesaplar etkilenmez.
    if (accounts.find((a) => a.id === id)?.mustChangePassword) {
      go.toPassword();
      return;
    }
    // Açık konuşma eski hesabın olduğundan liste yeni hesabın gelen kutusuyla başlar.
    if (pathname === '/posta') go.toMail({ folder: 'inbox' });
  };

  const full = accounts.length >= MAX_ACCOUNTS;
  const activeLabel = label(active.id, active.email);

  return (
    <>
      <MenuButton
        title="Hesap menüsü"
        triggerClass="btn btn-ghost account-btn"
        trigger={
          <>
            <AccountDot color={colorOf(active.id)} name={activeLabel} />
            <span className="account-email hide-mobile">{active.email}</span>
            <ChevronDown size={14} aria-hidden="true" />
          </>
        }
      >
        {(close) => (
          <div className="account-menu" onKeyDown={moveFocus}>
            <div className="menu-head">Hesaplar</div>
            <div role="group" aria-label="Hesaplar">
              {accounts.map((a) => {
                const unread = summaries.get(a.id)?.unread ?? 0;
                const name = label(a.id, a.email);
                const selected = a.id === active.id;
                return (
                  <button
                    key={a.id}
                    type="button"
                    className="menu-item account-item"
                    role="menuitemradio"
                    aria-checked={selected}
                    autoFocus={selected}
                    onClick={() => {
                      close();
                      choose(a.id);
                    }}
                  >
                    <AccountDot color={colorOf(a.id)} name={name} />
                    <span className="account-item-text">
                      <strong>{name}</strong>
                      {name !== a.email ? <small>{a.email}</small> : null}
                      {a.mustChangePassword ? <small>Şifrenin değiştirilmesi gerekiyor</small> : null}
                    </span>
                    {unread > 0 ? (
                      <span className="rail-badge" aria-label={`${unread} okunmamış`}>
                        {unread > 99 ? '99+' : unread}
                      </span>
                    ) : null}
                    {selected ? <Check size={15} aria-hidden="true" /> : null}
                  </button>
                );
              })}
            </div>
            <div className="menu-sep" />
            <button
              type="button"
              className="menu-item"
              role="menuitem"
              disabled={full}
              title={full ? `En fazla ${MAX_ACCOUNTS} hesap eklenebilir.` : undefined}
              onClick={() => {
                close();
                setAdding(true);
              }}
            >
              <Plus size={15} aria-hidden="true" />
              Hesap ekle
            </button>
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
            <div className="menu-sep" />
            {accounts.length > 1 ? (
              <>
                <button
                  type="button"
                  className="menu-item danger"
                  role="menuitem"
                  disabled={leave.isPending}
                  onClick={() => {
                    close();
                    leave.mutate();
                  }}
                >
                  <UserMinus size={15} aria-hidden="true" />
                  Bu hesaptan çık
                </button>
                <button
                  type="button"
                  className="menu-item danger"
                  role="menuitem"
                  disabled={leaveAll.isPending}
                  onClick={() => {
                    close();
                    leaveAll.mutate();
                  }}
                >
                  <LogOut size={15} aria-hidden="true" />
                  Tüm hesaplardan çık
                </button>
              </>
            ) : (
              <button
                type="button"
                className="menu-item danger"
                role="menuitem"
                disabled={leaveAll.isPending}
                onClick={() => {
                  close();
                  leaveAll.mutate();
                }}
              >
                <LogOut size={15} aria-hidden="true" />
                Çıkış yap
              </button>
            )}
          </div>
        )}
      </MenuButton>
      {adding ? (
        <Dialog title="Hesap ekle" onClose={() => setAdding(false)}>
          <p className="hint" style={{ margin: '0 0 12px' }}>
            Başka bir e-posta hesabı ekleyin. Hesaplar arasında üst çubuktaki menüden geçebilirsiniz.
          </p>
          <LoginForm
            idPrefix="add"
            submit={(input) => addAccountToSession(input.email, input.password, input.server)}
            onSuccess={(result) => {
              const account = result as SessionInfo['accounts'][number];
              setAdding(false);
              setActive(account.id);
              toast.push({ message: `${account.email} hesabı eklendi.` });
              go.toMail({ folder: 'inbox' });
            }}
            submitLabel="Hesabı ekle"
            pendingLabel="Ekleniyor…"
          />
        </Dialog>
      ) : null}
    </>
  );
}
