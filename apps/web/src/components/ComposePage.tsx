import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import { useQuery } from '@tanstack/react-query';
import { Editor } from '@tiptap/core';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import UnderlineExtension from '@tiptap/extension-underline';
import LinkExtension from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import {
  ArrowLeft,
  Bold,
  Italic,
  Link2,
  List as ListIcon,
  Lock,
  LockOpen,
  ListOrdered,
  Paperclip,
  Quote,
  Redo2,
  Send,
  Trash2,
  Underline as UnderlineIcon,
  Undo2,
  X,
} from 'lucide-react';
import {
  escapeHtml,
  fillPlaceholders,
  isValidEmail,
  unknownPlaceholders,
  validateOutbound,
  defaultAccountColor,
  type Address,
  type AttachmentMeta,
  type ComposeMode,
  type MessageDetail,
  type PlaceholderContext,
  type QuickReply,
  type SendInput,
  type UserSettings,
} from '@heximes/shared';
import { useRouterState } from '@tanstack/react-router';
import { sanitizeEmailHtml } from '@heximes/shared/sanitize';
import { getApi, getClient, useAccountSummaries, useAccounts, useAccountId, useApi } from '../lib/accounts';
import { errorMessage, type Api } from '../lib/api';
import { formatFullDate, formatSize, htmlToPlain, shortAddress } from '../lib/format';
import { useGo } from '../lib/nav';
import {
  useContacts,
  useCustomer,
  useSettings,
  type ComposeSearch,
} from '../lib/queries';
import { useToast } from '../lib/toast';
import { AccountDot, Dialog, ErrorBanner, Spinner } from './ui';
import { UnlockDialog, usePgpKey } from './EncryptionPanel';
import { buildInnerMime, encryptMime, isUnlocked, type PlainPart } from '../lib/pgp';

const MAX_ATTACHMENTS = 10;
const MAX_TOTAL_BYTES = 25 * 1024 * 1024;
const TINY_IMAGE =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const MENTION_RE = /(ekte|ekli|ekleri|ek olarak|eklenmiştir|eklenen|fatura|belge|dosya|pdf|zip|görsel|resim)/i;

interface InitialDraft {
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  html: string;
  draftId: string | null;
  attachments: AttachmentMeta[];
  inReplyTo?: string;
  references?: string[];
  warnings: string[];
}

function textToHtml(text: string): string {
  const blocks = text.replace(/\r\n/g, '\n').split(/\n{2,}/);
  const html = blocks
    .map((block) => `<p>${block.split('\n').map((line) => escapeHtml(line)).join('<br>')}</p>`)
    .join('');
  return html || '<p></p>';
}

/** Alıntılanan HTML'deki uzak görselleri yükleme yapmayan bir yer tutucuya çevirir. */
function neutraliseRemoteImages(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('img').forEach((img) => {
    const src = (img.getAttribute('src') ?? '').trim();
    if (/^https?:\/\//i.test(src)) {
      img.setAttribute('src', TINY_IMAGE);
      img.setAttribute('alt', 'Görsel gizlilik için gösterilmedi');
    }
  });
  return doc.body.innerHTML;
}

function dedupeAddresses(list: Address[]): Address[] {
  const seen = new Set<string>();
  const out: Address[] = [];
  for (const a of list) {
    const email = a.email.trim();
    const key = email.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ name: a.name.trim(), email });
  }
  return out;
}

async function buildInitialDraft(opts: {
  mode: ComposeMode;
  source: MessageDetail | null;
  isDraft: boolean;
  settings: UserSettings;
  selfEmail: string;
  api: Api;
}): Promise<InitialDraft> {
  const { mode, source, isDraft, settings, selfEmail, api } = opts;
  const signature = settings.signatureHtml ?? '';

  if (isDraft && source) {
    const attachments: AttachmentMeta[] = [];
    const warnings: string[] = [];
    for (const att of source.attachments) {
      try {
        const res = await fetch(api.attachmentDownloadUrl(source.id, att.id), {
          credentials: 'same-origin',
        });
        if (!res.ok) {
          warnings.push(`${att.filename} eki geri yüklenemedi.`);
          continue;
        }
        const blob = await res.blob();
        const file = new File([blob], att.filename, {
          type: att.mimeType || blob.type || 'application/octet-stream',
        });
        const meta = await api.upload(file);
        attachments.push(meta);
      } catch {
        warnings.push(`${att.filename} eki geri yüklenemedi.`);
      }
    }
    return {
      to: source.to,
      cc: source.cc,
      bcc: source.bcc ?? [],
      subject: source.subject,
      html: source.html ?? (source.text ? textToHtml(source.text) : '<p></p>'),
      draftId: source.id,
      attachments,
      inReplyTo: source.inReplyTo,
      references: source.references,
      warnings,
    };
  }

  if (source && (mode === 'reply' || mode === 'replyAll' || mode === 'forward')) {
    const self = selfEmail.trim().toLowerCase();
    const replyTargets = source.replyTo && source.replyTo.length > 0 ? source.replyTo : [source.from];
    let to: Address[] = [];
    let cc: Address[] = [];
    const bcc: Address[] = [];
    let subject = source.subject;

    if (mode === 'reply') {
      to = dedupeAddresses(replyTargets.filter((a) => a.email.trim().toLowerCase() !== self));
      subject = /^\s*(re|yanıt|ynt)\s*:/i.test(source.subject) ? source.subject : `Re: ${source.subject}`;
    } else if (mode === 'replyAll') {
      to = dedupeAddresses(
        [...replyTargets, ...source.to].filter((a) => a.email.trim().toLowerCase() !== self),
      );
      const toKeys = new Set(to.map((a) => a.email.toLowerCase()));
      cc = dedupeAddresses(
        source.cc.filter(
          (a) => a.email.trim().toLowerCase() !== self && !toKeys.has(a.email.trim().toLowerCase()),
        ),
      );
      subject = /^\s*(re|yanıt|ynt)\s*:/i.test(source.subject) ? source.subject : `Re: ${source.subject}`;
    } else {
      subject = /^\s*(fwd|fw)\s*:/i.test(source.subject) ? source.subject : `Fwd: ${source.subject}`;
    }

    const quotedRaw = source.html ? sanitizeEmailHtml(source.html) : textToHtml(source.text ?? '');
    const quotedBody = neutraliseRemoteImages(quotedRaw);
    const fromName = source.from.name.trim() || source.from.email;
    const blockquote = `<blockquote><p>${escapeHtml(formatFullDate(source.date))} tarihinde ${escapeHtml(fromName)} şunu yazdı:</p>${quotedBody}</blockquote>`;
    let html: string;
    if (mode === 'forward') {
      const header =
        `<p><strong>Kimden:</strong> ${escapeHtml(shortAddress(source.from))}<br>` +
        `<strong>Tarih:</strong> ${escapeHtml(formatFullDate(source.date))}<br>` +
        `<strong>Konu:</strong> ${escapeHtml(source.subject || '(Konu yok)')}<br>` +
        `<strong>Kime:</strong> ${escapeHtml(source.to.map(shortAddress).join(', ') || '(Alıcı yok)')}</p>`;
      html = `${signature}<p></p><p>---------- Yönlendirilen ileti ----------</p>${header}${blockquote}`;
    } else {
      html = `${signature}<p></p>${blockquote}`;
    }
    const references =
      mode === 'forward'
        ? undefined
        : Array.from(
            new Set([...(source.references ?? []), ...(source.messageId ? [source.messageId] : [])]),
          );
    return {
      to,
      cc,
      bcc,
      subject,
      html,
      draftId: null,
      attachments: [],
      inReplyTo: mode === 'forward' ? undefined : source.messageId,
      references,
      warnings: [],
    };
  }

  return {
    to: [],
    cc: [],
    bcc: [],
    subject: '',
    html: signature || '<p></p>',
    draftId: null,
    attachments: [],
    warnings: [],
  };
}

/** Yazma ve imza karşılaştırması aynı düzenleyici eklentilerini kullanır. */
function composeExtensions(placeholder: boolean) {
  return [
    StarterKit.configure({ link: false, underline: false }),
    UnderlineExtension,
    LinkExtension.configure({
      openOnClick: false,
      autolink: true,
      linkOnPaste: true,
      HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
    }),
    ...(placeholder ? [Placeholder.configure({ placeholder: 'Postanızı yazın…' })] : []),
  ];
}

/** HTML'in düzenleyicideki (normalleşmiş) karşılığı; imzanın değişip değişmediğini anlamak için. */
function normalizedHtml(html: string): string {
  const probe = new Editor({ extensions: composeExtensions(false), content: html || '<p></p>' });
  try {
    return probe.getHTML();
  } finally {
    probe.destroy();
  }
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

function parseAddressPart(raw: string): Address {
  const trimmed = raw.trim();
  const m = /^(.*)<([^>]+)>\s*$/.exec(trimmed);
  if (m) {
    return { name: (m[1] ?? '').trim().replace(/^["']|["']$/g, '').trim(), email: (m[2] ?? '').trim() };
  }
  return { name: '', email: trimmed.replace(/^["']|["']$/g, '').trim() };
}

function RecipientField({
  id,
  label,
  value,
  onChange,
  autoFocus,
  api,
}: {
  id: string;
  label: string;
  value: Address[];
  onChange: (next: Address[]) => void;
  autoFocus?: boolean;
  /** Öneriler gönderen hesabın kişilerinden gelir. */
  api: Api;
}) {
  const [text, setText] = useState('');
  const [focused, setFocused] = useState(false);
  const [hi, setHi] = useState(0);
  const debounced = useDebounced(text.trim(), 220);
  const contactsQuery = useContacts(debounced, focused && debounced.length >= 2, api);
  const suggestions = useMemo(() => {
    const q = debounced.toLocaleLowerCase('tr-TR');
    return (contactsQuery.data ?? [])
      .filter(
        (a) =>
          a.email.toLowerCase().includes(q) ||
          a.name.toLocaleLowerCase('tr-TR').includes(q),
      )
      .filter((a) => !value.some((v) => v.email.toLowerCase() === a.email.toLowerCase()))
      .slice(0, 6);
  }, [contactsQuery.data, debounced, value]);
  const open = focused && text.trim().length >= 2 && suggestions.length > 0;
  const activeHi = open ? Math.min(hi, suggestions.length - 1) : 0;

  const addAddresses = (list: Address[]) => {
    const next = [...value];
    for (const a of list) {
      if (!a.email) continue;
      if (next.some((v) => v.email.toLowerCase() === a.email.toLowerCase())) continue;
      next.push(a);
    }
    onChange(next);
  };

  const commitText = () => {
    const raw = text.trim();
    if (!raw) return;
    const parts = raw
      .split(/[,;]/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map(parseAddressPart);
    addAddresses(parts);
    setText('');
    setHi(0);
  };

  const addSuggestion = (a: Address) => {
    addAddresses([a]);
    setText('');
    setHi(0);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (open && e.key === 'ArrowDown') {
      e.preventDefault();
      setHi((h) => Math.min(suggestions.length - 1, h + 1));
      return;
    }
    if (open && e.key === 'ArrowUp') {
      e.preventDefault();
      setHi((h) => Math.max(0, h - 1));
      return;
    }
    if (e.key === 'Enter' && open) {
      e.preventDefault();
      const pick = suggestions[activeHi] ?? suggestions[0];
      if (pick) addSuggestion(pick);
      return;
    }
    if (e.key === 'Enter' || e.key === 'Tab' || e.key === ',' || e.key === ';') {
      if (text.trim()) {
        e.preventDefault();
        commitText();
      } else if (e.key === 'Enter') {
        e.preventDefault();
      }
      return;
    }
    if (e.key === 'Backspace' && text === '' && value.length > 0) {
      e.preventDefault();
      onChange(value.slice(0, -1));
    }
  };

  return (
    <div className="recipient-box">
      {value.map((a, idx) => {
        const valid = isValidEmail(a.email.trim());
        return (
          <span className={`chip${valid ? '' : ' invalid'}`} key={`${a.email}-${idx}`}>
            <span title={a.email}>{a.name ? `${a.name} <${a.email}>` : a.email}</span>
            <button
              type="button"
              onClick={() => onChange(value.filter((_, i) => i !== idx))}
              aria-label={`${a.email} alıcısını kaldır`}
              title="Kaldır"
            >
              <X size={12} aria-hidden="true" />
            </button>
          </span>
        );
      })}
      <input
        id={id}
        type="text"
        value={text}
        autoFocus={autoFocus}
        autoComplete="off"
        spellCheck={false}
        aria-label={label}
        aria-invalid={value.some((a) => !isValidEmail(a.email.trim())) || undefined}
        placeholder={value.length === 0 ? 'Ad veya e-posta adresi yazın' : ''}
        onChange={(e) => {
          setText(e.target.value);
          setHi(0);
        }}
        onKeyDown={onKeyDown}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          if (text.trim()) commitText();
        }}
      />
      {open ? (
        <div className="suggest-list" role="listbox" aria-label="Kişi önerileri">
          {suggestions.map((s, i) => (
            <button
              key={s.email}
              type="button"
              role="option"
              aria-selected={i === activeHi}
              className={`suggest-item${i === activeHi ? ' hi' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setHi(i)}
              onClick={() => addSuggestion(s)}
            >
              <strong>{s.name || s.email}</strong>
              <small>{s.email}</small>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ComposeForm({
  initial,
  mode,
  accountId,
  signature,
  quickReplies,
  onBack,
  inDrawer = false,
}: {
  initial: InitialDraft;
  mode: ComposeMode;
  /** Postanın başladığı hesap; yeni postada "Kimden" ile değiştirilebilir. */
  accountId: string;
  /** Başlangıçta eklenen imza (hesap değişince değişmediyse yenisiyle değiştirilir). */
  signature: string;
  quickReplies: QuickReply[];
  onBack: () => void;
  inDrawer?: boolean;
}) {
  const toast = useToast();
  const { accounts, active } = useAccounts();
  const summaries = useAccountSummaries(accounts);
  const [fromId, setFromId] = useState(accountId);
  // Geciken işlemler (otomatik kayıt, geri alma) kendi başladıkları andaki api'yi tutar.
  const api = getApi(fromId);
  const qc = getClient(fromId);
  const selfEmail = accounts.find((a) => a.id === fromId)?.email ?? '';
  // Yanıt, ilet ve taslakta gönderen iletinin hesabıdır ve değişmez.
  const senderFixed = mode !== 'new' || initial.draftId !== null;
  const senderChoices = accounts.filter((a) => !a.mustChangePassword);
  const [changingSender, setChangingSender] = useState(false);
  const sigRef = useRef(signature);

  const [to, setTo] = useState<Address[]>(initial.to);
  const [cc, setCc] = useState<Address[]>(initial.cc);
  const [bcc, setBcc] = useState<Address[]>(initial.bcc);
  const [showCc, setShowCc] = useState(initial.cc.length > 0);
  const [showBcc, setShowBcc] = useState(initial.bcc.length > 0);
  const [subject, setSubject] = useState(initial.subject);
  const [html, setHtml] = useState(initial.html || '<p></p>');
  const [attachments, setAttachments] = useState<AttachmentMeta[]>(initial.attachments);
  const [uploading, setUploading] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [tick, setTick] = useState(0);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmMissing, setConfirmMissing] = useState(false);
  const [sending, setSending] = useState(false);
  const [warnings] = useState(initial.warnings);
  const [encrypt, setEncrypt] = useState(false);
  const [askUnlock, setAskUnlock] = useState(false);
  const ownKey = usePgpKey(api).data?.key ?? null;
  // Eklerin dosyaları tarayıcıda tutulur: şifreli gönderimde ekler burada şifrelenir.
  const localFilesRef = useRef(new Map<string, File>());

  const sentRef = useRef(false);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const saveInFlightRef = useRef<Promise<unknown> | null>(null);
  const draftIdRef = useRef<string | null>(initial.draftId);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const touch = useCallback(() => {
    dirtyRef.current = true;
    setTick((t) => t + 1);
  }, []);

  const plainText = useMemo(() => htmlToPlain(html), [html]);
  const mentionsAttachment = MENTION_RE.test(`${subject}\n${plainText}`);
  const missingAttachmentWarning = attachments.length === 0 && uploading === 0 && mentionsAttachment;

  const recipientEmail =
    to.find((a) => isValidEmail(a.email.trim()) && a.email.trim().toLowerCase() !== selfEmail.toLowerCase())
      ?.email ?? null;
  const customerQuery = useCustomer(recipientEmail, api);

  const recipientEmails = useMemo(
    () =>
      [...new Set([...to, ...cc, ...bcc].map((a) => a.email.trim().toLowerCase()).filter((e) => isValidEmail(e)))].sort(),
    [to, cc, bcc],
  );
  const keysQuery = useQuery({
    queryKey: ['pgp', 'lookup', fromId, recipientEmails],
    queryFn: () => api.pgpLookup(recipientEmails),
    enabled: encrypt && recipientEmails.length > 0,
    staleTime: 5 * 60_000,
  });
  const missingKeys = (keysQuery.data?.items ?? []).filter((k) => !k.publicKey).map((k) => k.email);
  const customer = customerQuery.data ?? null;

  const buildDraftInput = useCallback(
    () => ({
      draftId: draftIdRef.current ?? undefined,
      to,
      cc,
      bcc,
      subject,
      html,
      text: htmlToPlain(html),
      attachmentIds: attachments.map((a) => a.id),
      inReplyTo: initial.inReplyTo,
      references: initial.references,
    }),
    [to, cc, bcc, subject, html, attachments, initial.inReplyTo, initial.references],
  );

  const buildSendInput = useCallback(
    (): SendInput => ({
      ...buildDraftInput(),
      mode,
    }),
    [buildDraftInput, mode],
  );

  const hasMeaningfulContent = useCallback(() => {
    if (subject.trim() !== '' || to.length > 0 || cc.length > 0 || bcc.length > 0 || attachments.length > 0) {
      return true;
    }
    if (plainText.trim() === '') return false;
    if (initial.draftId) return true;
    // Kendiliğinden eklenen imza tek başına yazılmış içerik sayılmaz.
    return plainText.trim() !== htmlToPlain(sigRef.current).trim();
  }, [subject, to.length, cc.length, bcc.length, attachments.length, plainText, initial.draftId]);

  const editor = useEditor({
    extensions: composeExtensions(true),
    content: initial.html || '<p></p>',
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: 'tiptap',
        'aria-label': 'Posta içeriği',
        role: 'textbox',
        'aria-multiline': 'true',
      },
    },
    onUpdate: ({ editor: ed }) => {
      setHtml(ed.getHTML());
      touch();
    },
  });

  // Taslağı hemen kaydeder. İstek, başladığı andaki hesabın api'siyle gider; hesap sonradan değişse de kaymaz.
  const saveNow = useCallback(() => {
    if (
      savingRef.current ||
      sentRef.current ||
      sending ||
      encrypt ||
      uploading > 0 ||
      !dirtyRef.current ||
      !hasMeaningfulContent()
    ) {
      return;
    }
    savingRef.current = true;
    dirtyRef.current = false;
    setSaveState('saving');
    const request = api
      .saveDraft(buildDraftInput())
      .then((res) => {
        draftIdRef.current = res.id;
        if (sentRef.current) return;
        setSaveState('saved');
        void qc.invalidateQueries({ queryKey: ['folders'] });
        void qc.invalidateQueries({ queryKey: ['conversations', 'drafts'] });
      })
      .catch((err: unknown) => {
        if (sentRef.current) return;
        dirtyRef.current = true;
        setSaveState('error');
        setFormError(`Taslak kaydedilemedi: ${errorMessage(err)}`);
      })
      .finally(() => {
        savingRef.current = false;
        saveInFlightRef.current = null;
        if (dirtyRef.current && !sentRef.current && !sending) setTick((t) => t + 1);
      });
    saveInFlightRef.current = request;
  }, [api, qc, sending, encrypt, uploading, hasMeaningfulContent, buildDraftInput]);
  const saveNowRef = useRef(saveNow);
  saveNowRef.current = saveNow;

  // Taslak otomatik kaydı: içerik değiştikten 1,5 sn sonra kaydeder.
  useEffect(() => {
    if (!dirtyRef.current) return;
    const timer = window.setTimeout(() => saveNowRef.current(), 1500);
    return () => window.clearTimeout(timer);
  }, [tick, sending, encrypt, uploading]);

  // Etkin hesap değişince ya da sekme gizlenince/kapanınca bekleyen taslak hemen kendi hesabına kaydedilir.
  useEffect(() => {
    saveNowRef.current();
  }, [active.id]);
  useEffect(() => {
    const flush = () => saveNowRef.current();
    const onHide = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, []);

  // Yazma sırasında tarayıcıdan ayrılmayı uyar (Taslak zaten kaydediliyorsa yine de sorulur).
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (sentRef.current || !hasMeaningfulContent()) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [hasMeaningfulContent]);

  const openFilePicker = () => fileInputRef.current?.click();

  const uploadFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setFormError(null);
    let count = attachments.length + uploading;
    let total = attachments.reduce((s, a) => s + a.size, 0);
    for (const file of files) {
      if (count >= MAX_ATTACHMENTS) {
        toast.push({ message: `En fazla ${MAX_ATTACHMENTS} ek eklenebilir.`, tone: 'error' });
        break;
      }
      if (total + file.size > MAX_TOTAL_BYTES) {
        toast.push({
          message: 'Eklerin toplam boyutu 25 MB sınırını aşıyor. Daha küçük bir dosya seçin.',
          tone: 'error',
        });
        continue;
      }
      if (encrypt) {
        // Şifreli postada dosya sunucuya yüklenmez; gönderirken tarayıcıda şifrelenir.
        const meta: AttachmentMeta = {
          id: `local-${crypto.randomUUID()}`,
          filename: file.name,
          size: file.size,
          mimeType: file.type || 'application/octet-stream',
          inline: false,
        };
        localFilesRef.current.set(meta.id, file);
        setAttachments((prev) => [...prev, meta]);
        count += 1;
        total += file.size;
        touch();
        continue;
      }
      setUploading((u) => u + 1);
      try {
        const meta = await api.upload(file);
        localFilesRef.current.set(meta.id, file);
        setAttachments((prev) => [...prev, meta]);
        count += 1;
        total += meta.size;
        touch();
      } catch (err) {
        toast.push({ message: `${file.name}: ${errorMessage(err)}`, tone: 'error' });
      } finally {
        setUploading((u) => u - 1);
      }
    }
  };

  const onFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    void uploadFiles(files);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    void uploadFiles(files);
  };

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      setDragOver(true);
    }
  };

  const onDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
    touch();
  };

  const applyQuickReply = (q: QuickReply) => {
    const ctx: PlaceholderContext = {
      musteri_adi: customer?.name ?? (to[0]?.name.trim() || undefined),
      siparis_no: customer?.orders[0]?.id,
      takip_no:
        customer?.shipment?.trackingNo ??
        customer?.orders.find((o) => o.trackingNo)?.trackingNo,
    };
    const filled = fillPlaceholders(q.body, ctx);
    const unknown = unknownPlaceholders(filled);
    if (unknown.length > 0) {
      toast.push({ message: `Bilinmeyen yer tutucu: ${unknown.join(', ')}`, tone: 'error' });
    }
    editor?.chain().focus('end').insertContent(textToHtml(filled)).run();
  };

  const setLink = () => {
    if (!editor) return;
    const prev = (editor.getAttributes('link').href as string | undefined) ?? '';
    const input = window.prompt('Bağlantı adresi (https://…)', prev || 'https://');
    if (input === null) return;
    const trimmed = input.trim();
    if (!trimmed) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      return;
    }
    const candidate = /^(https?:\/\/|mailto:)/i.test(trimmed) ? trimmed : `https://${trimmed}`;
    let safe: string | null = null;
    try {
      const u = new URL(candidate);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        if (!u.username && !u.password) safe = u.href;
      } else if (u.protocol === 'mailto:') {
        safe = `mailto:${decodeURIComponent(u.pathname)}`;
      }
    } catch {
      safe = null;
    }
    if (!safe || /\s/.test(safe)) {
      toast.push({ message: 'Geçersiz bağlantı adresi.', tone: 'error' });
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: safe }).run();
  };

  /**
   * Gönderen hesabı değiştirir: taslak önce yeni hesaba kaydedilir, ancak o başarılıysa eskisi silinir.
   * İmza kullanıcı dokunmadıysa yeni hesabın imzasıyla değişir; ekler (oturuma bağlı) korunur.
   */
  const changeSender = async (nextId: string) => {
    if (nextId === fromId || changingSender || sending || sentRef.current) return;
    setChangingSender(true);
    savingRef.current = true;
    setFormError(null);
    const fromApi = api;
    const toApi = getApi(nextId);
    try {
      if (saveInFlightRef.current) {
        try {
          await saveInFlightRef.current;
        } catch {
          // Devam eden kayıt başarısızsa yeni hesaba yine de kaydedilir.
        }
      }
      const oldDraftId = draftIdRef.current;
      if (!encrypt && (oldDraftId || hasMeaningfulContent())) {
        // Kayıt sürerken yazılanlar yeniden "kaydedilmemiş" sayılır.
        dirtyRef.current = false;
        const res = await toApi.saveDraft({ ...buildDraftInput(), draftId: undefined }).catch((err: unknown) => {
          dirtyRef.current = true;
          throw err;
        });
        draftIdRef.current = res.id;
        setSaveState('saved');
        if (oldDraftId) {
          try {
            await fromApi.deleteDraft(oldDraftId);
          } catch {
            toast.push({ message: 'Önceki hesaptaki taslak silinemedi. Taslaklar klasöründen silebilirsiniz.', tone: 'error' });
          }
        }
        for (const id of [fromId, nextId]) {
          void getClient(id).invalidateQueries({ queryKey: ['folders'] });
          void getClient(id).invalidateQueries({ queryKey: ['conversations', 'drafts'] });
        }
      } else {
        // Eski hesabın taslak kimliği yeni hesapta başka bir postayı gösterebilir.
        draftIdRef.current = null;
      }
      if (editor && initial.draftId === null) {
        try {
          const next = (await toApi.settings()).signatureHtml ?? '';
          const oldSig = normalizedHtml(sigRef.current);
          const current = editor.getHTML();
          // İmza düzenlenmişse ya da başa yazılmamışsa dokunulmaz.
          if (current.startsWith(oldSig)) {
            editor.commands.setContent(normalizedHtml(next) + current.slice(oldSig.length), { emitUpdate: false });
            setHtml(editor.getHTML());
            sigRef.current = next;
            // Henüz bir şey yazılmadıysa yalnız imza için taslak oluşturulmaz.
            if (draftIdRef.current) touch();
          }
        } catch {
          // İmza alınamazsa metin olduğu gibi kalır.
        }
      }
      setFromId(nextId);
    } catch (err) {
      setFormError(`Gönderen değiştirilemedi: ${errorMessage(err)}`);
    } finally {
      savingRef.current = false;
      setChangingSender(false);
      if (dirtyRef.current) setTick((t) => t + 1);
    }
  };

  const handleDeleteDraft = async () => {
    if (sentRef.current || sending || changingSender) return;
    sentRef.current = true;
    try {
      if (saveInFlightRef.current) {
        try {
          await saveInFlightRef.current;
        } catch {
          // Devam eden kayıt başarısız olsa da silme denenir.
        }
      }
      const id = draftIdRef.current;
      if (id) {
        await api.deleteDraft(id);
        void qc.invalidateQueries({ queryKey: ['folders'] });
        void qc.invalidateQueries({ queryKey: ['conversations', 'drafts'] });
      }
      toast.push({ message: 'Taslak silindi.' });
      onBack();
    } catch (err) {
      sentRef.current = false;
      toast.push({ message: `Taslak silinemedi: ${errorMessage(err)}`, tone: 'error' });
    }
  };

  const handleClose = async () => {
    if (sentRef.current || sending || changingSender) return;
    if (encrypt) {
      if (hasMeaningfulContent() && !window.confirm('Şifreli postalar taslak olarak kaydedilmez. Yazdıklarınız silinsin mi?')) {
        return;
      }
      sentRef.current = true;
      onBack();
      return;
    }
    sentRef.current = true;
    try {
      if (saveInFlightRef.current) {
        try {
          await saveInFlightRef.current;
        } catch {
          // Aşağıda yeniden denenir.
        }
      }
      if (dirtyRef.current && hasMeaningfulContent() && uploading === 0) {
        dirtyRef.current = false;
        setSaveState('saving');
        const res = await api.saveDraft(buildDraftInput());
        draftIdRef.current = res.id;
        setSaveState('saved');
        void qc.invalidateQueries({ queryKey: ['folders'] });
        void qc.invalidateQueries({ queryKey: ['conversations', 'drafts'] });
        toast.push({ message: 'Taslak kaydedildi.' });
      }
      onBack();
    } catch (err) {
      sentRef.current = false;
      setSaveState('error');
      setFormError(`Taslak kaydedilemedi: ${errorMessage(err)}`);
    }
  };

  const toggleEncrypt = async () => {
    if (encrypt) {
      setEncrypt(false);
      // Yalnız tarayıcıda duran ekler düz gönderim için sunucuya yüklenir.
      const localOnly = attachments.filter((a) => a.id.startsWith('local-'));
      if (localOnly.length > 0) {
        setAttachments((prev) => prev.filter((a) => !a.id.startsWith('local-')));
        const files = localOnly.map((a) => localFilesRef.current.get(a.id)).filter((f): f is File => !!f);
        localOnly.forEach((a) => localFilesRef.current.delete(a.id));
        setUploading((u) => u + files.length);
        for (const file of files) {
          try {
            const meta = await api.upload(file);
            localFilesRef.current.set(meta.id, file);
            setAttachments((prev) => [...prev, meta]);
          } catch (err) {
            toast.push({ message: `${file.name}: ${errorMessage(err)}`, tone: 'error' });
          } finally {
            setUploading((u) => u - 1);
          }
        }
      }
      return;
    }
    if (!ownKey) {
      toast.push({
        message: 'Şifreli posta için önce Ayarlar › Uçtan uca şifreleme bölümünden bir anahtar oluşturun.',
        tone: 'error',
      });
      return;
    }
    setEncrypt(true);
    setSaveState('idle');
    // Şifrelemeye geçince sunucudaki düz metin taslak silinir.
    const id = draftIdRef.current;
    if (id) {
      draftIdRef.current = null;
      try {
        await saveInFlightRef.current;
      } catch {
        // yok say
      }
      void api
        .deleteDraft(id)
        .then(() => void qc.invalidateQueries({ queryKey: ['conversations', 'drafts'] }))
        .catch(() => undefined);
    }
  };

  /** Gövdeyi ve ekleri tarayıcıda şifreler; sunucuya yalnız şifreli parça gider. */
  const encryptInput = async (input: ReturnType<typeof buildSendInput>) => {
    if (!ownKey) throw new Error('Şifreleme anahtarınız bulunamadı.');
    const lookup = await api.pgpLookup(recipientEmails);
    const missing = lookup.items.filter((k) => !k.publicKey).map((k) => k.email);
    if (missing.length > 0) {
      throw new Error(
        `Şu alıcıların şifreleme anahtarı yok: ${missing.join(', ')}. Şifrelemeyi kapatın ya da Ayarlar'dan anahtarlarını ekleyin.`,
      );
    }
    const parts: PlainPart[] = [];
    for (const a of attachments) {
      const file = localFilesRef.current.get(a.id);
      if (!file) {
        throw new Error(`"${a.filename}" eki şifrelenemiyor (bu cihazda değil). Eki kaldırıp yeniden ekleyin.`);
      }
      parts.push({ filename: a.filename, mimeType: a.mimeType, content: new Uint8Array(await file.arrayBuffer()) });
    }
    const mime = buildInnerMime({ subject: input.subject, html: input.html, text: input.text, attachments: parts });
    // Kendi anahtarına da şifrelenir: Gönderilenler'deki kopyayı okuyabilmeniz için.
    const keys = [...lookup.items.map((k) => k.publicKey as string), ownKey.publicKey];
    const encrypted = await encryptMime(mime, keys, ownKey.fingerprint);
    return { ...input, html: '', text: '', attachmentIds: [], encrypted };
  };

  const doSend = async (bypassWarning = false) => {
    if (sending || sentRef.current || changingSender) return;
    setFormError(null);
    if (uploading > 0) {
      setFormError('Dosyalar hâlâ yükleniyor. Lütfen yüklemenin bitmesini bekleyin.');
      return;
    }
    const input = buildSendInput();
    const problems = validateOutbound(
      {
        subject: input.subject,
        to: input.to,
        cc: input.cc,
        bcc: input.bcc,
        attachmentIds: input.attachmentIds,
        html: input.html,
        inReplyTo: input.inReplyTo,
        references: input.references,
      },
      selfEmail,
    );
    if (problems.length > 0) {
      setFormError(problems.join(' '));
      return;
    }
    if (!bypassWarning && missingAttachmentWarning) {
      setConfirmMissing(true);
      return;
    }
    setConfirmMissing(false);
    setSending(true);
    sentRef.current = true;
    try {
      if (saveInFlightRef.current) {
        try {
          await saveInFlightRef.current;
        } catch {
          // Devam eden taslak kaydı başarısız oldu; gönderim yine denenir.
        }
      }
      const res = await api.send(encrypt ? await encryptInput(input) : input);
      void qc.invalidateQueries({ queryKey: ['folders'] });
      void qc.invalidateQueries({ queryKey: ['conversations'] });
      if (res.undoMs > 0) {
        toast.push({
          message: 'Postanız gönderiliyor…',
          actionLabel: 'Geri al',
          durationMs: Math.max(1200, res.undoMs + 150),
          onAction: () => {
            void api
              .cancelSend(res.id)
              .then(() => {
                toast.push({ message: 'Gönderim geri alındı.' });
                void qc.invalidateQueries({ queryKey: ['folders'] });
                void qc.invalidateQueries({ queryKey: ['conversations'] });
              })
              .catch((err: unknown) => {
                toast.push({ message: errorMessage(err), tone: 'error' });
              });
          },
        });
      } else {
        toast.push({ message: 'Posta gönderildi.' });
      }
      onBack();
    } catch (err) {
      sentRef.current = false;
      setSending(false);
      setFormError(errorMessage(err));
      touch();
    }
  };

  const title =
    mode === 'reply'
      ? 'Yanıtla'
      : mode === 'replyAll'
        ? 'Tümüne yanıtla'
        : mode === 'forward'
          ? 'İlet'
          : initial.draftId
            ? 'Taslağı düzenle'
            : 'Yeni posta';

  const statusText =
    saveState === 'saving'
      ? 'Kaydediliyor…'
      : saveState === 'saved'
        ? 'Taslak kaydedildi'
        : saveState === 'error'
          ? 'Taslak kaydedilemedi'
          : '';

  return (
    <div className="compose-page">
      <header className="compose-top">
        <button
          type="button"
          className="icon-btn"
          onClick={() => void handleClose()}
          title={inDrawer ? 'Kapat (taslak kaydedilir)' : 'Kapat ve postaya dön'}
          aria-label={inDrawer ? 'Yazma panelini kapat' : 'Kapat ve postaya dön'}
          disabled={sending}
        >
          {inDrawer ? <X size={18} aria-hidden="true" /> : <ArrowLeft size={18} aria-hidden="true" />}
        </button>
        <h1 className="compose-title">{title}</h1>
        <span className="compose-status" role="status" aria-live="polite">
          {statusText}
        </span>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={() => void handleDeleteDraft()}
          title="Taslağı sil"
          disabled={sending}
        >
          <Trash2 size={14} aria-hidden="true" />
          <span className="hide-mobile">Taslağı sil</span>
        </button>
        <button
          type="button"
          className={`btn btn-sm enc-toggle${encrypt ? ' on' : ''}`}
          onClick={() => void toggleEncrypt()}
          aria-pressed={encrypt}
          title={encrypt ? 'Uçtan uca şifreleme açık' : 'Uçtan uca şifrele'}
          disabled={sending}
        >
          {encrypt ? <Lock size={14} aria-hidden="true" /> : <LockOpen size={14} aria-hidden="true" />}
          <span className="hide-mobile">{encrypt ? 'Şifreli' : 'Şifrele'}</span>
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void doSend()}
          disabled={sending || uploading > 0}
        >
          {sending ? <Spinner size={14} /> : <Send size={14} aria-hidden="true" />}
          {sending ? 'Gönderiliyor…' : 'Gönder'}
        </button>
      </header>

      <main className="compose-main">
        <div
          className={`compose-card${dragOver ? ' drop-active' : ''}`}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
        >
          {formError ? (
            <div style={{ padding: '10px 12px 0' }}>
              <ErrorBanner message={formError} onDismiss={() => setFormError(null)} />
            </div>
          ) : null}
          {encrypt ? (
            <div className="enc-banner" role="status">
              <Lock size={14} aria-hidden="true" />
              <div>
                <strong>Uçtan uca şifreli.</strong> İçerik ve ekler tarayıcınızda şifrelenir; konu satırı şifrelenmez ve
                taslak kaydedilmez.
                {keysQuery.isFetching ? <span className="enc-muted"> Alıcı anahtarları aranıyor…</span> : null}
                {missingKeys.length > 0 ? (
                  <span className="enc-missing"> Anahtarı bulunamayan: {missingKeys.join(', ')}</span>
                ) : keysQuery.data && recipientEmails.length > 0 ? (
                  <span className="enc-ok"> Tüm alıcıların anahtarı bulundu.</span>
                ) : null}
                {ownKey && !isUnlocked(ownKey.fingerprint) ? (
                  <button type="button" className="link-btn" onClick={() => setAskUnlock(true)}>
                    {' '}İmzalamak için kilidi aç
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          {askUnlock && ownKey ? <UnlockDialog ownKey={ownKey} onClose={() => setAskUnlock(false)} /> : null}
          {warnings.length > 0 ? (
            <div style={{ padding: '10px 12px 0' }}>
              <div className="banner" role="note">
                {warnings.join(' ')}
              </div>
            </div>
          ) : null}

          <div className="compose-line">
            {senderFixed || senderChoices.length < 2 ? (
              <>
                <span className="from-label">Kimden</span>
                <span className="from-fixed">
                  <AccountDot
                    color={summaries.get(fromId)?.color ?? defaultAccountColor(fromId)}
                    name={selfEmail}
                    size="sm"
                  />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{selfEmail}</span>
                </span>
              </>
            ) : (
              <>
                <label htmlFor="c-from">Kimden</label>
                <select
                  id="c-from"
                  className="field from-select"
                  value={fromId}
                  disabled={sending || uploading > 0 || changingSender}
                  onChange={(e) => void changeSender(e.target.value)}
                >
                  {senderChoices.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.email}
                    </option>
                  ))}
                </select>
              </>
            )}
          </div>

          <div className="compose-line">
            <label htmlFor="c-to">Kime</label>
            <RecipientField
              id="c-to"
              api={api}
              label="Kime"
              value={to}
              autoFocus={!initial.draftId}
              onChange={(v) => {
                setTo(v);
                touch();
              }}
            />
            <div style={{ display: 'flex', gap: 6 }}>
              {!showCc ? (
                <button
                  type="button"
                  className="link-btn"
                  style={{ fontSize: 12 }}
                  onClick={() => setShowCc(true)}
                >
                  Bilgi
                </button>
              ) : null}
              {!showBcc ? (
                <button
                  type="button"
                  className="link-btn"
                  style={{ fontSize: 12 }}
                  onClick={() => setShowBcc(true)}
                >
                  Gizli
                </button>
              ) : null}
            </div>
          </div>

          {showCc ? (
            <div className="compose-line">
              <label htmlFor="c-cc">Bilgi</label>
              <RecipientField
                id="c-cc"
              api={api}
                label="Bilgi (Cc)"
                value={cc}
                onChange={(v) => {
                  setCc(v);
                  touch();
                }}
              />
            </div>
          ) : null}

          {showBcc ? (
            <div className="compose-line">
              <label htmlFor="c-bcc">Gizli</label>
              <RecipientField
                id="c-bcc"
              api={api}
                label="Gizli (Bcc)"
                value={bcc}
                onChange={(v) => {
                  setBcc(v);
                  touch();
                }}
              />
            </div>
          ) : null}

          <div className="compose-line">
            <label htmlFor="c-subject">Konu</label>
            <input
              id="c-subject"
              className="field subject-line"
              value={subject}
              onChange={(e) => {
                setSubject(e.target.value);
                touch();
              }}
              placeholder="Posta konusu"
              autoComplete="off"
            />
          </div>

          <div className="editor-shell">
            <div className="toolbar" role="toolbar" aria-label="Biçimlendirme araçları">
              <button
                type="button"
                className={`icon-btn sm${editor?.isActive('bold') ? ' active' : ''}`}
                title="Kalın"
                aria-label="Kalın"
                aria-pressed={Boolean(editor?.isActive('bold'))}
                onClick={() => editor?.chain().focus().toggleBold().run()}
              >
                <Bold size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={`icon-btn sm${editor?.isActive('italic') ? ' active' : ''}`}
                title="İtalik"
                aria-label="İtalik"
                aria-pressed={Boolean(editor?.isActive('italic'))}
                onClick={() => editor?.chain().focus().toggleItalic().run()}
              >
                <Italic size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={`icon-btn sm${editor?.isActive('underline') ? ' active' : ''}`}
                title="Altı çizili"
                aria-label="Altı çizili"
                aria-pressed={Boolean(editor?.isActive('underline'))}
                onClick={() => editor?.chain().focus().toggleUnderline().run()}
              >
                <UnderlineIcon size={15} aria-hidden="true" />
              </button>
              <span className="sep" aria-hidden="true" />
              <button
                type="button"
                className={`icon-btn sm${editor?.isActive('bulletList') ? ' active' : ''}`}
                title="Madde listesi"
                aria-label="Madde listesi"
                onClick={() => editor?.chain().focus().toggleBulletList().run()}
              >
                <ListIcon size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={`icon-btn sm${editor?.isActive('orderedList') ? ' active' : ''}`}
                title="Numaralı liste"
                aria-label="Numaralı liste"
                onClick={() => editor?.chain().focus().toggleOrderedList().run()}
              >
                <ListOrdered size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={`icon-btn sm${editor?.isActive('blockquote') ? ' active' : ''}`}
                title="Alıntı"
                aria-label="Alıntı"
                onClick={() => editor?.chain().focus().toggleBlockquote().run()}
              >
                <Quote size={15} aria-hidden="true" />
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
              <span className="sep" aria-hidden="true" />
              <button
                type="button"
                className="icon-btn sm"
                title="Geri al"
                aria-label="Geri al"
                disabled={!editor?.can().undo()}
                onClick={() => editor?.chain().focus().undo().run()}
              >
                <Undo2 size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-btn sm"
                title="Yinele"
                aria-label="Yinele"
                disabled={!editor?.can().redo()}
                onClick={() => editor?.chain().focus().redo().run()}
              >
                <Redo2 size={15} aria-hidden="true" />
              </button>
            </div>
            <EditorContent editor={editor} />
          </div>

          {missingAttachmentWarning ? (
            <div style={{ padding: '0 12px 10px' }}>
              <div className="banner" role="note">
                <Paperclip size={15} aria-hidden="true" style={{ marginTop: 2, flexShrink: 0 }} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  Ek eklemeyi unuttunuz mu? Postanızda ekten söz ediyorsunuz ancak henüz ek eklemediniz.
                </span>
                <button type="button" className="btn btn-sm" onClick={openFilePicker}>
                  Ek ekle
                </button>
              </div>
            </div>
          ) : null}

          <div className="compose-extra">
            <div className="row" style={{ gap: 8 }}>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                onChange={onFileInput}
                aria-hidden="true"
                tabIndex={-1}
              />
              <button type="button" className="btn btn-sm" onClick={openFilePicker}>
                <Paperclip size={14} aria-hidden="true" />
                Ek ekle
              </button>
              <span className="hint">
                En fazla 10 ek, toplam 25 MB. Dosyaları buraya sürükleyip bırakabilirsiniz.
              </span>
            </div>

            {attachments.length > 0 || uploading > 0 ? (
              <div className="row" style={{ gap: 6 }} aria-label="Ekler">
                {attachments.map((att) => (
                  <span className="attach-chip" key={att.id}>
                    <Paperclip size={13} aria-hidden="true" />
                    <span title={att.filename}>{att.filename}</span>
                    <span className="hint">{formatSize(att.size)}</span>
                    <button
                      type="button"
                      className="icon-btn sm"
                      onClick={() => removeAttachment(att.id)}
                      aria-label={`${att.filename} ekini kaldır`}
                      title="Eki kaldır"
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </span>
                ))}
                {uploading > 0 ? (
                  <span className="attach-chip">
                    <Spinner size={12} />
                    Yükleniyor…
                  </span>
                ) : null}
              </div>
            ) : null}

            {quickReplies.length > 0 ? (
              <div>
                <div className="hint" style={{ marginBottom: 5 }}>
                  Hızlı yanıtlar — yer tutucular müşteri bilgileriyle doldurulur
                </div>
                <div className="quick-list">
                  {quickReplies.map((q) => (
                    <button
                      key={q.id}
                      type="button"
                      className="btn btn-sm"
                      title={q.body.slice(0, 140)}
                      onClick={() => applyQuickReply(q)}
                    >
                      {q.title || 'Hızlı yanıt'}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </main>

      {confirmMissing ? (
        <Dialog title="Ek eklemeyi unuttunuz mu?" onClose={() => setConfirmMissing(false)}>
          <p style={{ margin: '0 0 4px', fontSize: 13.5, lineHeight: 1.55 }}>
            Postanızda ekten söz ediyorsunuz ancak ek eklenmemiş görünüyor. Yine de göndermek
            istiyor musunuz?
          </p>
          <div className="dialog-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setConfirmMissing(false);
                openFilePicker();
              }}
            >
              <Paperclip size={14} aria-hidden="true" />
              Ek ekle
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => {
                setConfirmMissing(false);
                void doSend(true);
              }}
            >
              Yine de gönder
            </button>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}

export function ComposePage({
  drawerSearch,
  onClose,
}: {
  /** Verildiğinde ekran sağdaki panelde çalışır; parametreler adres çubuğundan okunmaz. */
  drawerSearch?: ComposeSearch;
  onClose?: () => void;
} = {}) {
  const go = useGo();
  const routeSearch = useRouterState({ select: (s) => ({ ...(s.location.search as ComposeSearch) }) });
  const inDrawer = drawerSearch !== undefined;
  const search = drawerSearch ?? routeSearch;
  const mode: ComposeMode =
    search.mode === 'reply' || search.mode === 'replyAll' || search.mode === 'forward'
      ? search.mode
      : 'new';
  const replyToId = search.replyTo || null;
  const draftId = search.draftId || null;
  const sourceId = replyToId ?? draftId;
  const fromFolder = search.from || 'inbox';
  const isDraft = Boolean(draftId && !replyToId);
  const back = () => {
    if (onClose) onClose();
    else go.toMail({ folder: fromFolder });
  };

  const api = useApi();
  const accountId = useAccountId();
  const { accounts } = useAccounts();
  const settingsQuery = useSettings();
  const sourceQuery = useQuery({
    queryKey: ['message', sourceId],
    queryFn: () => api.message(sourceId as string),
    enabled: Boolean(sourceId),
    retry: false,
    staleTime: 0,
  });

  const [initial, setInitial] = useState<InitialDraft | null>(null);
  const [initError, setInitError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const selfEmail = accounts.find((a) => a.id === accountId)?.email ?? '';

  useEffect(() => {
    if (!settingsQuery.data || !selfEmail) return;
    if (sourceId && !sourceQuery.data) return;
    let cancelled = false;
    setInitError(null);
    const run = async () => {
      try {
        const draft = await buildInitialDraft({
          mode,
          source: sourceId ? (sourceQuery.data ?? null) : null,
          isDraft,
          settings: settingsQuery.data as UserSettings,
          selfEmail,
          api,
        });
        if (!cancelled) setInitial(draft);
      } catch (err) {
        if (!cancelled) setInitError(errorMessage(err));
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [settingsQuery.data, sourceQuery.data, sourceId, mode, isDraft, selfEmail, nonce, api]);

  const retry = () => {
    setInitError(null);
    setInitial(null);
    if (sourceId && sourceQuery.isError) void sourceQuery.refetch();
    if (settingsQuery.isError) void settingsQuery.refetch();
    setNonce((n) => n + 1);
  };

  const sourceError = sourceId && sourceQuery.isError ? sourceQuery.error : null;
  const errorMessageText =
    initError ??
    (sourceError
      ? `Posta kaynağı açılamadı: ${errorMessage(sourceError)}`
      : settingsQuery.isError
        ? `Ayarlar yüklenemedi: ${errorMessage(settingsQuery.error)}`
        : null);

  const ready = initial !== null && !errorMessageText;

  if (!ready) {
    return (
      <div className="compose-page">
        <header className="compose-top">
          <button
            type="button"
            className="icon-btn"
            onClick={back}
            title={inDrawer ? 'Kapat' : 'Postaya dön'}
            aria-label={inDrawer ? 'Yazma panelini kapat' : 'Postaya dön'}
          >
            {inDrawer ? <X size={18} aria-hidden="true" /> : <ArrowLeft size={18} aria-hidden="true" />}
          </button>
          <h1 className="compose-title">{isDraft ? 'Taslağı düzenle' : 'Posta yaz'}</h1>
          <span className="compose-status" />
        </header>
        <main className="compose-main">
          {errorMessageText ? (
            <div className="compose-card" style={{ padding: 16 }}>
              <ErrorBanner message={errorMessageText} onRetry={retry} />
              <div style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={back}
                >
                  {inDrawer ? 'Kapat' : 'Postaya dön'}
                </button>
              </div>
            </div>
          ) : (
            <div className="loading-center">
              <Spinner size={18} />
              <span>Posta hazırlanıyor…</span>
            </div>
          )}
        </main>
      </div>
    );
  }

  return (
    <ComposeForm
      key={`${mode}-${sourceId ?? 'new'}-${initial.draftId ?? 'x'}`}
      initial={initial}
      mode={mode}
      accountId={accountId}
      signature={settingsQuery.data?.signatureHtml ?? ''}
      quickReplies={settingsQuery.data?.quickReplies ?? []}
      onBack={back}
      inDrawer={inDrawer}
    />
  );
}
