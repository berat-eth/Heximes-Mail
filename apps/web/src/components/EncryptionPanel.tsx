import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, KeyRound, Lock, LockOpen, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import type { PgpOwnKey } from '@heximes/shared';
import { useApi } from '../lib/accounts';
import { errorMessage, type Api } from '../lib/api';
import {
  formatFingerprint,
  generateKeyPair,
  lockKey,
  prepareImportedKey,
  unlockKey,
  useKeyUnlocked,
} from '../lib/pgp';
import { useToast } from '../lib/toast';
import { formatDateTime } from '../lib/format';
import { Dialog, Spinner } from './ui';

export const pgpKeyQuery = (api: Api) =>
  ({ queryKey: ['pgp', 'key', api.accountId], queryFn: () => api.pgpKey(), staleTime: 5 * 60_000 }) as const;

/** Hesabın kendi anahtarı; yazma ekranı gönderen hesap değişince o hesabın anahtarını ister. */
export function usePgpKey(forApi?: Api) {
  const ctx = useApi();
  return useQuery(pgpKeyQuery(forApi ?? ctx));
}

/** Özel anahtarın kilidini bu sekme için açar (parola hiçbir yere gönderilmez). */
export function UnlockDialog({
  ownKey,
  onClose,
  onUnlocked,
}: {
  ownKey: PgpOwnKey;
  onClose: () => void;
  onUnlocked?: () => void;
}) {
  const [pass, setPass] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await unlockKey(ownKey, pass);
      setPass('');
      onUnlocked?.();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title="Şifreleme anahtarının kilidini aç" onClose={onClose}>
      <form className="pgp-form" onSubmit={(e) => void submit(e)}>
        <p className="hint">
          Şifreleme parolanız yalnız bu tarayıcıda kullanılır, sunucuya gönderilmez. Kilit sekme kapanınca
          kendiliğinden kapanır.
        </p>
        <label className="form-label" htmlFor="pgp-unlock">
          Şifreleme parolası
        </label>
        <input
          id="pgp-unlock"
          className="field"
          type="password"
          autoComplete="current-password"
          autoFocus
          value={pass}
          onChange={(e) => setPass(e.target.value)}
        />
        {error ? <p className="error-text" role="alert">{error}</p> : null}
        <div className="pgp-actions">
          <button type="button" className="btn" onClick={onClose}>
            Vazgeç
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || pass === ''}>
            {busy ? <Spinner size={14} /> : <LockOpen size={14} aria-hidden="true" />}
            Kilidi aç
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/pgp-keys' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function CreateKey({ email }: { email: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const [mode, setMode] = useState<'new' | 'import'>('new');
  const [name, setName] = useState('');
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [armored, setArmored] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (mode === 'new' && pass !== pass2) {
      setError('Parolalar eşleşmiyor.');
      return;
    }
    setBusy(true);
    try {
      const pair = mode === 'new' ? await generateKeyPair(name, email, pass) : await prepareImportedKey(armored, pass);
      const { key } = await api.savePgpKey(pair.publicKey, pair.privateKey);
      await unlockKey(key, pass);
      qc.setQueryData(pgpKeyQuery(api).queryKey, { key });
      toast.push({ message: 'Şifreleme anahtarınız hazır.' });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="pgp-form" onSubmit={(e) => void submit(e)}>
      <div className="seg" role="group" aria-label="Anahtar kaynağı">
        <button type="button" className={mode === 'new' ? 'active' : undefined} onClick={() => setMode('new')}>
          Yeni anahtar oluştur
        </button>
        <button type="button" className={mode === 'import' ? 'active' : undefined} onClick={() => setMode('import')}>
          Var olan anahtarı yükle
        </button>
      </div>
      {mode === 'new' ? (
        <>
          <label className="form-label" htmlFor="pgp-name">
            Anahtardaki ad (isteğe bağlı)
          </label>
          <input id="pgp-name" className="field" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
        </>
      ) : (
        <>
          <label className="form-label" htmlFor="pgp-import">
            Özel anahtar (parolayla korunan, "-----BEGIN PGP PRIVATE KEY BLOCK-----")
          </label>
          <textarea
            id="pgp-import"
            className="field pgp-textarea"
            value={armored}
            onChange={(e) => setArmored(e.target.value)}
            spellCheck={false}
          />
        </>
      )}
      <label className="form-label" htmlFor="pgp-pass">
        {mode === 'new' ? 'Şifreleme parolası (en az 10 karakter)' : 'Anahtarın parolası'}
      </label>
      <input
        id="pgp-pass"
        className="field"
        type="password"
        autoComplete="new-password"
        value={pass}
        onChange={(e) => setPass(e.target.value)}
      />
      {mode === 'new' ? (
        <>
          <label className="form-label" htmlFor="pgp-pass2">
            Parola (tekrar)
          </label>
          <input
            id="pgp-pass2"
            className="field"
            type="password"
            autoComplete="new-password"
            value={pass2}
            onChange={(e) => setPass2(e.target.value)}
          />
          <p className="hint pgp-warn">
            Bu parola posta parolanızdan farklı olmalı. Unutursanız şifreli postalarınız <strong>kurtarılamaz</strong>;
            sunucu bu parolayı bilmez ve sıfırlayamaz.
          </p>
        </>
      ) : null}
      {error ? <p className="error-text" role="alert">{error}</p> : null}
      <div className="pgp-actions">
        <button type="submit" className="btn btn-primary" disabled={busy || pass === ''}>
          {busy ? <Spinner size={14} /> : <KeyRound size={14} aria-hidden="true" />}
          {mode === 'new' ? (busy ? 'Anahtar oluşturuluyor…' : 'Anahtar oluştur') : 'Anahtarı yükle'}
        </button>
      </div>
    </form>
  );
}

function ContactKeys() {
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const contacts = useQuery({ queryKey: ['pgp', 'contacts', api.accountId], queryFn: () => api.pgpContacts() });
  const [armored, setArmored] = useState('');
  const add = useMutation({
    mutationFn: () => api.addPgpContact(armored),
    onSuccess: ({ key }) => {
      setArmored('');
      void qc.invalidateQueries({ queryKey: ['pgp', 'contacts', api.accountId] });
      toast.push({ message: `${key.emails.join(', ')} için anahtar eklendi.` });
    },
  });
  const remove = useMutation({
    mutationFn: (fp: string) => api.deletePgpContact(fp),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['pgp', 'contacts', api.accountId] }),
  });
  return (
    <div className="pgp-contacts">
      <div className="form-label">Kişi anahtarları</div>
      <p className="hint">
        Alıcının anahtarı yazarken otomatik aranır (alan adının anahtar dizini ve keys.openpgp.org). Bulunamayanlar
        için açık anahtarı buraya yapıştırabilirsiniz.
      </p>
      {contacts.data && contacts.data.items.length > 0 ? (
        <ul className="pgp-list">
          {contacts.data.items.map((k) => (
            <li key={k.fingerprint}>
              <div>
                <div className="pgp-list-mail">{k.emails.join(', ')}</div>
                <code className="pgp-fp">{formatFingerprint(k.fingerprint)}</code>
              </div>
              <button
                type="button"
                className="icon-btn"
                aria-label={`${k.emails[0]} anahtarını sil`}
                title="Sil"
                onClick={() => remove.mutate(k.fingerprint)}
              >
                <Trash2 size={15} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <textarea
        className="field pgp-textarea"
        placeholder="-----BEGIN PGP PUBLIC KEY BLOCK-----"
        aria-label="Kişinin açık anahtarı"
        value={armored}
        onChange={(e) => setArmored(e.target.value)}
        spellCheck={false}
      />
      {add.isError ? <p className="error-text" role="alert">{errorMessage(add.error)}</p> : null}
      <div className="pgp-actions">
        <button type="button" className="btn btn-sm" disabled={armored.trim() === '' || add.isPending} onClick={() => add.mutate()}>
          <UserPlus size={14} aria-hidden="true" />
          Anahtarı ekle
        </button>
      </div>
    </div>
  );
}

export function EncryptionSettings({ email }: { email: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const keyQuery = usePgpKey();
  const own = keyQuery.data?.key ?? null;
  const unlocked = useKeyUnlocked(own?.fingerprint);
  const [unlocking, setUnlocking] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.deletePgpKey(),
    onSuccess: () => {
      lockKey();
      setConfirmDelete(false);
      qc.setQueryData(pgpKeyQuery(api).queryKey, { key: null });
    },
  });

  return (
    <section className="settings-section" aria-labelledby="s-e2e">
      <h2 id="s-e2e">
        <ShieldCheck size={18} aria-hidden="true" className="pgp-title-icon" />
        Uçtan uca şifreleme
      </h2>
      <p>
        OpenPGP ile postalar tarayıcınızda şifrelenir ve yalnız alıcı açabilir; sunucu ve posta sağlayıcısı içeriği
        göremez. Proton Mail, Thunderbird ve GnuPG kullananlarla uyumludur. Konu satırı şifrelenmez.
      </p>
      {keyQuery.isPending ? (
        <Spinner />
      ) : keyQuery.isError ? (
        <p className="error-text">{errorMessage(keyQuery.error)}</p>
      ) : own ? (
        <>
          <div className="kv">
            <span className="k">Parmak izi</span>
            <code className="pgp-fp">{formatFingerprint(own.fingerprint)}</code>
          </div>
          <div className="kv">
            <span className="k">Oluşturma</span>
            <span>{formatDateTime(new Date(own.createdAt).toISOString())}</span>
          </div>
          <div className="kv">
            <span className="k">Durum</span>
            <span className={`pgp-state${unlocked ? ' on' : ''}`}>
              {unlocked ? <LockOpen size={14} aria-hidden="true" /> : <Lock size={14} aria-hidden="true" />}
              {unlocked ? 'Kilit açık (bu sekmede)' : 'Kilitli'}
            </span>
          </div>
          <div className="pgp-actions start">
            {unlocked ? (
              <button type="button" className="btn btn-sm" onClick={lockKey}>
                <Lock size={14} aria-hidden="true" />
                Kilitle
              </button>
            ) : (
              <button type="button" className="btn btn-sm btn-primary" onClick={() => setUnlocking(true)}>
                <LockOpen size={14} aria-hidden="true" />
                Kilidi aç
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => download(`${email}-acik-anahtar.asc`, own.publicKey)}
            >
              <Download size={14} aria-hidden="true" />
              Açık anahtarı indir
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => download(`${email}-ozel-anahtar-yedek.asc`, own.privateKey)}
              title="Parolayla kilitli yedeği indirir"
            >
              <Download size={14} aria-hidden="true" />
              Yedek indir
            </button>
            <button type="button" className="btn btn-sm btn-danger" onClick={() => setConfirmDelete(true)}>
              <Trash2 size={14} aria-hidden="true" />
              Anahtarı sil
            </button>
          </div>
          <ContactKeys />
          {unlocking ? <UnlockDialog ownKey={own} onClose={() => setUnlocking(false)} /> : null}
          {confirmDelete ? (
            <Dialog title="Şifreleme anahtarı silinsin mi?" onClose={() => setConfirmDelete(false)}>
              <div className="pgp-form">
                <p>
                  Anahtarı silerseniz bu anahtarla şifrelenmiş eski postaları <strong>bir daha açamazsınız</strong>.
                  Önce yedeğini indirmeniz önerilir.
                </p>
                {remove.isError ? <p className="error-text">{errorMessage(remove.error)}</p> : null}
                <div className="pgp-actions">
                  <button type="button" className="btn" onClick={() => setConfirmDelete(false)}>
                    Vazgeç
                  </button>
                  <button type="button" className="btn btn-danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
                    Kalıcı olarak sil
                  </button>
                </div>
              </div>
            </Dialog>
          ) : null}
        </>
      ) : (
        <CreateKey email={email} />
      )}
    </section>
  );
}
