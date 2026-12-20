import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ChevronDown,
  Archive,
  Building2,
  Download,
  Eye,
  FileText,
  Folder as FolderIcon,
  Forward,
  Image as ImageIcon,
  ImageOff,
  Lock,
  LockOpen,
  Paperclip,
  ShieldAlert,
  ShieldCheck,
  Printer,
  Mail as MailIcon,
  Reply,
  ReplyAll,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  STARRED_FOLDER_ID,
  linkify,
  type AttachmentMeta,
  type ComposeMode,
  type MessageDetail,
} from '@heximes/shared';
import {
  EMAIL_IFRAME_SANDBOX,
  PRINT_IFRAME_SANDBOX,
  buildEmailSrcdoc,
  sanitizeEmailHtml,
  type EmailPaper,
} from '@heximes/shared/sanitize';
import { useApi } from '../lib/accounts';
import { errorMessage } from '../lib/api';
import {
  applyBulk,
  markDetailRead,
  starMessage,
  type ToastPush,
} from '../lib/bulk';
import { formatFullDate, formatListDate, formatSize, senderName, shortAddress } from '../lib/format';
import { usePrefs } from '../lib/prefs';
import { useConversation, useCustomer, useFolders } from '../lib/queries';
import { useToast } from '../lib/toast';
import { CustomerPanel } from './CustomerPanel';
import { UnlockDialog, usePgpKey } from './EncryptionPanel';
import { decryptMail, findEncryptedPart, useKeyUnlocked } from '../lib/pgp';
import {
  Avatar,
  Dialog,
  ErrorBanner,
  MenuButton,
  Resizer,
  Spinner,
  LabelChip,
} from './ui';

export interface ReadingPaneProps {
  convId: string;
  activeMessageId: string | null;
  onSelectMessage: (id: string) => void;
  onClose: () => void;
  folderId: string;
  selfEmail: string;
  onReply: (message: MessageDetail, mode: ComposeMode) => void;
}

function readPaper(): EmailPaper {
  const cs = getComputedStyle(document.documentElement);
  const v = (name: string) => cs.getPropertyValue(name).trim();
  return {
    background: v('--paper-bg'),
    ink: v('--paper-ink'),
    muted: v('--paper-muted'),
    link: v('--paper-link'),
    warnBackground: v('--warn-bg'),
    warnInk: v('--warn-ink'),
    warnBorder: v('--warn-border'),
  };
}

function printEmail(html: string, showImages: boolean): void {
  const srcdoc = buildEmailSrcdoc(html, { showImages, paper: readPaper() });
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', PRINT_IFRAME_SANDBOX);
  frame.setAttribute('title', 'Yazdırma önizlemesi');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  let printed = false;
  frame.onload = () => {
    if (printed) return;
    printed = true;
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } catch {
      // Tarayıcı yazdırmayı engellediyse sessizce geç.
    }
    window.setTimeout(() => frame.remove(), 3000);
  };
  frame.srcdoc = srcdoc;
  document.body.appendChild(frame);
  window.setTimeout(() => {
    if (!printed) {
      printed = true;
      frame.remove();
    }
  }, 6000);
}

function normalizeCid(value: string): string {
  return value.trim().replace(/^</, '').replace(/>$/, '');
}

function scanImages(html: string): { remote: string[]; hasCid: boolean } {
  if (!html) return { remote: [], hasCid: false };
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const remote: string[] = [];
  let hasCid = false;
  doc.querySelectorAll('img').forEach((img) => {
    const src = (img.getAttribute('src') ?? '').trim();
    if (/^https?:\/\//i.test(src)) remote.push(src);
    else if (/^cid:/i.test(src)) hasCid = true;
  });
  return { remote, hasCid };
}

function estimateFrameHeight(html: string, extra = 0): number {
  const text = html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&[a-zA-Z#0-9]+;/g, 'x')
    .replace(/\s+/g, ' ')
    .trim();
  const lines = Math.max(1, Math.ceil(text.length / 66));
  return Math.max(140, Math.min(1800, 108 + lines * 22 + extra));
}

/**
 * Posta gövdesini alanına sığdırır: içerik, komut çalıştıramayan (yalnız allow-same-origin) görünmez bir
 * ölçüm çerçevesinde açılıp gerçek boyu ve genişliği okunur. Görünen çerçeve kendi kum havuzunda kalır.
 * Alandan geniş postalar (ör. 600 px bültenler) orantılı küçültülür; iç kaydırma çubuğu oluşmaz.
 */
function measureSrcdoc(srcdoc: string, width: number): Promise<{ height: number; width: number }> {
  return new Promise((resolve) => {
    const probe = document.createElement('iframe');
    probe.setAttribute('sandbox', 'allow-same-origin');
    probe.setAttribute('aria-hidden', 'true');
    probe.tabIndex = -1;
    probe.style.cssText = `position:fixed;left:-20000px;top:0;width:${width}px;height:40px;border:0;visibility:hidden;pointer-events:none`;
    let done = false;
    const finish = (value: { height: number; width: number }) => {
      if (done) return;
      done = true;
      probe.remove();
      resolve(value);
    };
    probe.onload = () => {
      try {
        const doc = probe.contentDocument;
        if (!doc) return finish({ height: 0, width });
        const el = doc.documentElement;
        finish({
          height: Math.max(el.scrollHeight, doc.body?.scrollHeight ?? 0),
          width: Math.max(el.scrollWidth, doc.body?.scrollWidth ?? 0),
        });
      } catch {
        finish({ height: 0, width });
      }
    };
    setTimeout(() => finish({ height: 0, width }), 4000);
    probe.srcdoc = srcdoc;
    document.body.appendChild(probe);
  });
}

function EmailFrame({
  html,
  showImages,
  paper,
  title,
}: {
  html: string;
  showImages: boolean;
  paper: EmailPaper;
  title: string;
}) {
  const srcdoc = useMemo(() => buildEmailSrcdoc(html, { showImages, paper }), [html, showImages, paper]);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(0);
  const [fit, setFit] = useState<{ height: number; innerWidth: number; scale: number } | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => setAvail(Math.floor(el.clientWidth));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (avail <= 0) return;
    let cancelled = false;
    const t = window.setTimeout(() => {
      void (async () => {
        const first = await measureSrcdoc(srcdoc, avail);
        if (cancelled || first.height === 0) return;
        if (first.width <= avail + 2) {
          setFit({ height: first.height, innerWidth: avail, scale: 1 });
          return;
        }
        // Geniş posta: kendi genişliğinde ölçülüp alana orantılı küçültülür.
        const innerWidth = Math.min(first.width, avail * 2.2);
        const second = await measureSrcdoc(srcdoc, innerWidth);
        if (cancelled || second.height === 0) return;
        setFit({ height: second.height, innerWidth, scale: avail / innerWidth });
      })();
    }, 60);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [srcdoc, avail]);

  const scale = fit?.scale ?? 1;
  const innerHeight = fit ? fit.height + 2 : estimateFrameHeight(html, showImages ? 180 : 0);
  return (
    <div className="email-frame-wrap" ref={wrapRef} style={{ height: Math.ceil(innerHeight * scale) }}>
      <iframe
        className="email-frame"
        title={title}
        sandbox={EMAIL_IFRAME_SANDBOX}
        referrerPolicy="no-referrer"
        scrolling={fit ? 'no' : undefined}
        srcDoc={srcdoc}
        style={{
          height: innerHeight,
          width: fit && scale < 1 ? fit.innerWidth : '100%',
          transform: scale < 1 ? `scale(${scale})` : undefined,
          transformOrigin: 'top left',
        }}
      />
    </div>
  );
}

interface FrameState {
  sanitized: string;
  hasImages: boolean;
  imagesVisible: boolean;
  displayHtml: string;
  loadingImages: boolean;
  imageError: string | null;
  loadImages: () => Promise<void>;
  hideImages: () => void;
}

/**
 * Görseli data: adresine çevirir. E-posta çerçevesi sandbox'lı (opak köken) olduğundan
 * üst sayfanın blob: adreslerini yükleyemez ("Not allowed to load local resource");
 * data: adresleri ise çerçevenin CSP'sinde izinlidir.
 */
function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Görsel okunamadı.'));
    reader.readAsDataURL(blob);
  });
}

/** E-posta gövdesini temizler; uzak görselleri ve cid eklerini yalnızca kullanıcı isterse sunucu üzerinden yükler. */
function useEmailFrame(message: MessageDetail): FrameState {
  const api = useApi();
  const sanitized = useMemo(() => sanitizeEmailHtml(message.html ?? ''), [message.html]);
  const scan = useMemo(() => scanImages(sanitized), [sanitized]);
  const inlineCids = useMemo(
    () => message.attachments.filter((a) => a.inline && a.contentId),
    [message.attachments],
  );
  const [showImages, setShowImages] = useState(false);
  const [frameHtml, setFrameHtml] = useState<string | null>(null);
  const [loadingImages, setLoadingImages] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);

  const hasImages = scan.remote.length > 0 || (scan.hasCid && inlineCids.length > 0);

  const loadImages = async () => {
    if (loadingImages || !hasImages) return;
    setLoadingImages(true);
    setImageError(null);
    try {
      const replacements = new Map<string, string>();
      let failed = 0;
      let remoteError: string | null = null;

      if (scan.remote.length > 0) {
        let items: { url: string; token: string }[] = [];
        try {
          items = (await api.remoteImages(message.id)).items;
        } catch (err) {
          remoteError = errorMessage(err);
        }
        for (const item of items) {
          if (!item.token) {
            failed += 1;
            continue;
          }
          try {
            const res = await fetch(api.mediaUrl(item.token), { credentials: 'same-origin' });
            if (!res.ok) {
              failed += 1;
              continue;
            }
            const blob = await res.blob();
            if (!blob.type.startsWith('image/')) {
              failed += 1;
              continue;
            }
            replacements.set(item.url.trim(), await blobToDataUrl(blob));
          } catch {
            failed += 1;
          }
        }
      }

      const cidMap = new Map<string, string>();
      if (scan.hasCid) {
        for (const att of inlineCids) {
          try {
            const res = await fetch(api.attachmentPreviewUrl(message.id, att.id), {
              credentials: 'same-origin',
            });
            if (!res.ok) continue;
            const blob = await res.blob();
            if (!blob.type.startsWith('image/')) continue;
            cidMap.set(normalizeCid(att.contentId ?? ''), await blobToDataUrl(blob));
          } catch {
            // Satır içi görsel yüklenemedi; diğerleriyle devam edilir.
          }
        }
      }

      if (remoteError && replacements.size === 0) {
        setImageError(remoteError);
        return;
      }
      if (scan.remote.length > 0 && replacements.size === 0 && cidMap.size === 0) {
        setImageError(failed > 0 ? `${failed} görsel yüklenemedi.` : 'Görseller yüklenemedi.');
        return;
      }

      const doc = new DOMParser().parseFromString(sanitized, 'text/html');
      doc.querySelectorAll('img').forEach((img) => {
        const src = (img.getAttribute('src') ?? '').trim();
        if (/^https?:\/\//i.test(src)) {
          const rep = replacements.get(src);
          if (rep) img.setAttribute('src', rep);
          else img.remove();
        } else if (/^cid:/i.test(src)) {
          let key = src.slice(4);
          try {
            key = decodeURIComponent(key);
          } catch {
            // Bozuk kodlama olduğu gibi denenir.
          }
          const rep = cidMap.get(normalizeCid(key));
          if (rep) img.setAttribute('src', rep);
          else img.remove();
        }
      });

      setFrameHtml(doc.body.innerHTML);
      setShowImages(true);
      if (failed > 0) setImageError(`${failed} görsel yüklenemedi.`);
    } catch (err) {
      setImageError(errorMessage(err));
    } finally {
      setLoadingImages(false);
    }
  };

  const hideImages = () => {
    setShowImages(false);
    setImageError(null);
  };

  const imagesVisible = showImages && frameHtml !== null;
  return {
    sanitized,
    hasImages,
    imagesVisible,
    displayHtml: imagesVisible ? (frameHtml as string) : sanitized,
    loadingImages,
    imageError,
    loadImages,
    hideImages,
  };
}

function PlainBody({ text }: { text: string }) {
  const tokens = useMemo(() => linkify(text), [text]);
  return (
    <div className="plain-body">
      {tokens.map((t, i) =>
        t.type === 'link' && t.href ? (
          <a key={i} href={t.href} target="_blank" rel="noopener noreferrer nofollow">
            {t.text}
          </a>
        ) : (
          <span key={i}>{t.text}</span>
        ),
      )}
    </div>
  );
}

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
const PREVIEW_EXTS = new Set(['pdf', ...IMAGE_EXTS]);

function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i >= 0 ? name.slice(i + 1).toLowerCase() : '';
}

function AttachmentPreview({
  messageId,
  attachment,
  onClose,
}: {
  messageId: string;
  attachment: AttachmentMeta;
  onClose: () => void;
}) {
  const api = useApi();
  const [url, setUrl] = useState<string | null>(null);
  const [mime, setMime] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setLoading(true);
    setError(null);
    setUrl(null);

    const run = async () => {
      try {
        const res = await fetch(api.attachmentPreviewUrl(messageId, attachment.id), {
          credentials: 'same-origin',
        });
        if (!res.ok) {
          let msg = 'Bu ek önizlenemiyor.';
          try {
            const body = (await res.json()) as { error?: { message?: string } };
            if (body.error?.message) msg = body.error.message;
          } catch {
            // Gövde JSON değilse genel mesaj kullanılır.
          }
          throw new Error(msg);
        }
        const blob = await res.blob();
        const okPdf = blob.type === 'application/pdf';
        const okImg =
          blob.type === 'image/png' ||
          blob.type === 'image/jpeg' ||
          blob.type === 'image/gif' ||
          blob.type === 'image/webp';
        if (!okPdf && !okImg) {
          throw new Error('Bu ek türü güvenlik nedeniyle önizlenemiyor.');
        }
        objectUrl = URL.createObjectURL(blob);
        if (cancelled) {
          URL.revokeObjectURL(objectUrl);
          objectUrl = null;
          return;
        }
        setMime(blob.type);
        setUrl(objectUrl);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Bu ek önizlenemiyor.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [messageId, attachment.id, api]);

  return (
    <Dialog title={`Önizleme: ${attachment.filename}`} onClose={onClose} wide>
      {loading ? (
        <div className="loading-center" style={{ padding: 24 }}>
          <Spinner size={18} />
          <span>Önizleme hazırlanıyor…</span>
        </div>
      ) : error ? (
        <ErrorBanner message={error} />
      ) : url ? (
        mime === 'application/pdf' ? (
          <iframe
            className="email-frame"
            title={`${attachment.filename} PDF önizlemesi`}
            sandbox="allow-same-origin"
            src={url}
            style={{ height: '70vh' }}
          />
        ) : (
          <img
            src={url}
            alt={attachment.filename}
            style={{
              display: 'block',
              maxWidth: '100%',
              height: 'auto',
              margin: '0 auto',
              borderRadius: 'var(--radius)',
            }}
          />
        )
      ) : null}
      <div className="dialog-actions">
        <a
          className="btn btn-primary btn-sm"
          href={api.attachmentDownloadUrl(messageId, attachment.id)}
          download={attachment.filename}
        >
          <Download size={14} aria-hidden="true" />
          İndir
        </a>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          Kapat
        </button>
      </div>
    </Dialog>
  );
}

function AttachmentList({ message }: { message: MessageDetail }) {
  const api = useApi();
  const [preview, setPreview] = useState<AttachmentMeta | null>(null);
  const visible = message.attachments.filter((a) => !(a.inline && a.contentId));
  if (visible.length === 0) return null;

  return (
    <>
      <div className="attachments" aria-label="Ekler">
        {visible.map((att) => {
          const ext = extOf(att.filename);
          const isImg = IMAGE_EXTS.has(ext);
          const canPreview = PREVIEW_EXTS.has(ext);
          return (
            <div className="attachment" key={att.id}>
              <span className="attachment-icon" aria-hidden="true">
                {isImg ? <ImageIcon size={17} /> : ext === 'pdf' ? <FileText size={17} /> : <Paperclip size={17} />}
              </span>
              <span className="attachment-meta">
                <span className="attachment-name" title={att.filename}>
                  {att.filename}
                </span>
                <span className="attachment-size">{formatSize(att.size)}</span>
              </span>
              {canPreview ? (
                <button
                  type="button"
                  className="icon-btn"
                  title="Önizle"
                  aria-label={`${att.filename} dosyasını önizle`}
                  onClick={() => setPreview(att)}
                >
                  <Eye size={15} aria-hidden="true" />
                </button>
              ) : null}
              <a
                className="icon-btn"
                href={api.attachmentDownloadUrl(message.id, att.id)}
                download={att.filename}
                title="İndir"
                aria-label={`${att.filename} dosyasını indir`}
              >
                <Download size={15} aria-hidden="true" />
              </a>
            </div>
          );
        })}
      </div>
      {preview ? (
        <AttachmentPreview
          messageId={message.id}
          attachment={preview}
          onClose={() => setPreview(null)}
        />
      ) : null}
    </>
  );
}

const SIGNATURE_TEXT = {
  gecerli: 'İmza doğrulandı',
  gecersiz: 'İmza geçersiz: içerik değiştirilmiş olabilir',
  imzasiz: 'İmzasız',
  dogrulanamadi: 'İmza doğrulanamadı (gönderenin anahtarı bulunamadı)',
} as const;

/** Uçtan uca şifreli posta: anahtarın kilidi açıksa tarayıcıda çözülüp gösterilir. */
function EncryptedBody({ message: m, paper }: { message: MessageDetail; paper: EmailPaper }) {
  const api = useApi();
  const part = useMemo(() => findEncryptedPart(m), [m]);
  const own = usePgpKey().data?.key ?? null;
  const unlocked = useKeyUnlocked(own?.fingerprint);
  const [asking, setAsking] = useState(false);
  const decrypted = useQuery({
    queryKey: ['pgp', 'decrypted', m.id, own?.fingerprint],
    enabled: unlocked && part !== null,
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    retry: false,
    queryFn: async () => {
      let payload: string | Uint8Array;
      if (part!.kind === 'inline') payload = part!.armored;
      else {
        const res = await fetch(api.attachmentDownloadUrl(m.id, part!.id), { credentials: 'same-origin' });
        if (!res.ok) throw new Error('Şifreli parça indirilemedi.');
        const bytes = new Uint8Array(await res.arrayBuffer());
        const head = new TextDecoder().decode(bytes.subarray(0, 64));
        payload = head.includes('-----BEGIN PGP') ? new TextDecoder().decode(bytes) : bytes;
      }
      const sender = await api.pgpLookup([m.from.email]).catch(() => null);
      return decryptMail(payload, sender?.items[0]?.publicKey ?? null);
    },
  });
  const files = useMemo(
    () =>
      (decrypted.data?.attachments ?? []).map((a) => ({
        ...a,
        // Tür gönderenin elindedir (ör. text/html): blob uygulamanın kökeninde açılırsa sayfa gibi
        // yorumlanabilir. Bu yüzden her zaman yalnız indirilebilir ikili veri olarak sunulur.
        url: URL.createObjectURL(new Blob([a.content.slice().buffer as ArrayBuffer], { type: 'application/octet-stream' })),
      })),
    [decrypted.data],
  );
  useEffect(() => () => files.forEach((f) => URL.revokeObjectURL(f.url)), [files]);
  const safeHtml = useMemo(
    () => (decrypted.data?.html ? sanitizeEmailHtml(decrypted.data.html) : null),
    [decrypted.data],
  );

  if (!own || !unlocked) {
    return (
      <div className="enc-locked">
        <Lock size={22} aria-hidden="true" />
        <div>
          <strong>Bu posta uçtan uca şifreli.</strong>
          <p>
            {own
              ? 'Okumak için şifreleme anahtarınızın kilidini açın. Çözme işlemi yalnız bu tarayıcıda yapılır.'
              : 'Okumak için Ayarlar › Uçtan uca şifreleme bölümünden bu postanın şifrelendiği anahtarı yükleyin.'}
          </p>
          {own ? (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setAsking(true)}>
              <LockOpen size={14} aria-hidden="true" />
              Kilidi aç ve oku
            </button>
          ) : null}
        </div>
        {asking && own ? <UnlockDialog ownKey={own} onClose={() => setAsking(false)} /> : null}
      </div>
    );
  }
  if (decrypted.isPending) {
    return (
      <div className="enc-locked">
        <Spinner /> <span>Şifre çözülüyor…</span>
      </div>
    );
  }
  if (decrypted.isError) {
    return <ErrorBanner message={errorMessage(decrypted.error)} onRetry={() => void decrypted.refetch()} />;
  }
  const sig = decrypted.data.signature;
  return (
    <>
      <div className={`enc-badge${sig === 'gecersiz' ? ' bad' : ''}`}>
        {sig === 'gecersiz' ? <ShieldAlert size={14} aria-hidden="true" /> : <ShieldCheck size={14} aria-hidden="true" />}
        <span>Uçtan uca şifreli</span>
        <span className="enc-badge-sep" aria-hidden="true">·</span>
        <span>{SIGNATURE_TEXT[sig]}</span>
      </div>
      {safeHtml && /<[a-z!/][^>]*>/i.test(safeHtml) ? (
        <EmailFrame
          html={safeHtml}
          showImages={false}
          paper={paper}
          title={`${m.subject || 'Posta'} içeriği (şifresi çözülmüş)`}
        />
      ) : (
        <PlainBody text={decrypted.data.text || '(İçerik yok)'} />
      )}
      {files.length > 0 ? (
        <div className="attachments" aria-label="Şifreli ekler">
          {files.map((f, i) => (
            <div className="attachment" key={`${f.filename}-${i}`}>
              <span className="attachment-icon" aria-hidden="true">
                <Paperclip size={17} />
              </span>
              <span className="attachment-meta">
                <span className="attachment-name" title={f.filename}>
                  {f.filename}
                </span>
                <span className="attachment-size">{formatSize(f.content.byteLength)}</span>
              </span>
              <a
                className="icon-btn"
                href={f.url}
                download={f.filename}
                title="İndir"
                aria-label={`${f.filename} dosyasını indir`}
              >
                <Download size={15} aria-hidden="true" />
              </a>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}

/** Ad varsa ad, yoksa (veya ad adresin kendisiyse) yalnız adres. */
function displayAddr(a: { name: string; email: string }): string {
  const name = a.name.trim();
  return name && name.toLowerCase() !== a.email.toLowerCase() ? name : a.email;
}

function recipientLine(m: MessageDetail): string {
  const to = m.to.map(displayAddr).join(', ') || '(Alıcı yok)';
  const cc = m.cc.length > 0 ? ` · Bilgi: ${m.cc.map(displayAddr).join(', ')}` : '';
  return `${to}${cc}`;
}

function DetailsBox({ m }: { m: MessageDetail }) {
  return (
    <div className="details-box">
      <div className="detail-row">
        <span className="k">Kimden</span>
        <span className="v">{shortAddress(m.from)}</span>
      </div>
      <div className="detail-row">
        <span className="k">Kime</span>
        <span className="v">{m.to.map(shortAddress).join(', ') || '(Alıcı yok)'}</span>
      </div>
      {m.cc.length > 0 ? (
        <div className="detail-row">
          <span className="k">Bilgi</span>
          <span className="v">{m.cc.map(shortAddress).join(', ')}</span>
        </div>
      ) : null}
      {m.bcc && m.bcc.length > 0 ? (
        <div className="detail-row">
          <span className="k">Gizli</span>
          <span className="v">{m.bcc.map(shortAddress).join(', ')}</span>
        </div>
      ) : null}
      {m.replyTo && m.replyTo.length > 0 ? (
        <div className="detail-row">
          <span className="k">Yanıt adresi</span>
          <span className="v">{m.replyTo.map(shortAddress).join(', ')}</span>
        </div>
      ) : null}
      <div className="detail-row">
        <span className="k">Tarih</span>
        <span className="v">{formatFullDate(m.date)}</span>
      </div>
      <div className="detail-row">
        <span className="k">Konu</span>
        <span className="v">{m.subject || '(Konu yok)'}</span>
      </div>
    </div>
  );
}

function MessageCard({
  message: m,
  expanded,
  isCurrent,
  onExpand,
  onReply,
  onStar,
}: {
  message: MessageDetail;
  expanded: boolean;
  isCurrent: boolean;
  onExpand: () => void;
  onReply: (message: MessageDetail, mode: ComposeMode) => void;
  onStar: () => void;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const paper = useMemo(readPaper, []);
  const frame = useEmailFrame(m);
  const encrypted = useMemo(() => findEncryptedPart(m) !== null, [m]);

  const isHtml = Boolean(
    m.html && frame.sanitized.trim() && /<[a-z!/][^>]*>/i.test(frame.sanitized),
  );

  if (!expanded) {
    return (
      <div className="msg-card" id={`msg-${m.id}`}>
        <div
          className="msg-card-head collapsed"
          role="button"
          tabIndex={0}
          aria-expanded={false}
          aria-label={`${senderName(m.from)} tarafından gönderilen iletiyi aç`}
          onClick={onExpand}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onExpand();
            }
          }}
        >
          <Avatar name={senderName(m.from)} />
          <div className="msg-collapsed-info">
            <div className="msg-collapsed-top">
              <span className="msg-sender">{senderName(m.from)}</span>
              <span className="msg-sub">
                {m.subject || '(Konu yok)'} — {m.preview || ''}
              </span>
            </div>
          </div>
          {m.hasAttachments ? (
            <span className="row-meta" title="Ek içeriyor">
              <Paperclip size={13} aria-hidden="true" />
            </span>
          ) : null}
          {m.unread ? <span className="badge">Yeni</span> : null}
          <span className="msg-date">{formatListDate(m.date)}</span>
        </div>
      </div>
    );
  }

  const fromName = displayAddr(m.from);
  const showAddr = fromName !== m.from.email;

  return (
    <article className={`msg-card${isCurrent ? ' current' : ''}`} id={`msg-${m.id}`}>
      <header className="msg-head">
        <Avatar name={senderName(m.from)} lg />
        <div className="msg-headmain">
          <div className="msg-from">
            <span className="msg-from-name">{fromName}</span>
            {showAddr ? <span className="msg-from-addr">{m.from.email}</span> : null}
          </div>
          <button
            type="button"
            className="msg-to"
            aria-expanded={detailsOpen}
            onClick={() => setDetailsOpen((o) => !o)}
            title={detailsOpen ? 'Ayrıntıları gizle' : 'Ayrıntıları göster'}
          >
            <span className="msg-to-label">Kime:</span>
            <span className="msg-to-list">{recipientLine(m)}</span>
            <ChevronDown size={14} className={`msg-to-chevron${detailsOpen ? ' open' : ''}`} aria-hidden="true" />
          </button>
        </div>
        <div className="msg-head-side">
          <time className="msg-date" dateTime={m.date} title={formatFullDate(m.date)}>
            {formatListDate(m.date)}
          </time>
          <div className="msg-head-actions">
            <button
              type="button"
              className={`icon-btn sm star-toggle${m.starred ? ' on' : ''}`}
              onClick={onStar}
              aria-label={m.starred ? 'Yıldızı kaldır' : 'Yıldızla'}
              aria-pressed={m.starred}
              title={m.starred ? 'Yıldızı kaldır' : 'Yıldızla'}
            >
              <Star size={16} fill={m.starred ? 'currentColor' : 'none'} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-btn sm"
              onClick={() => onReply(m, 'reply')}
              aria-label="Yanıtla"
              title="Yanıtla"
            >
              <Reply size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-btn sm"
              onClick={() => printEmail(frame.displayHtml, frame.imagesVisible)}
              aria-label="Yazdır"
              title="Yazdır"
            >
              <Printer size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>
      {detailsOpen ? (
        <div className="msg-details">
          <DetailsBox m={m} />
        </div>
      ) : null}
      <div className="msg-body">
        {encrypted ? (
          <EncryptedBody message={m} paper={paper} />
        ) : isHtml ? (
          <>
            {frame.hasImages && !frame.imagesVisible ? (
              <div className="banner" style={{ marginBottom: 10 }}>
                <ImageOff size={15} aria-hidden="true" style={{ marginTop: 2, flexShrink: 0 }} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  Görseller gizliliğiniz için gösterilmedi. Yalnızca güvendiğiniz gönderenler için açın.
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void frame.loadImages()}
                  disabled={frame.loadingImages}
                >
                  {frame.loadingImages ? (
                    <Spinner size={13} />
                  ) : (
                    <ImageIcon size={13} aria-hidden="true" />
                  )}
                  {frame.loadingImages ? 'Yükleniyor…' : 'Görselleri göster'}
                </button>
              </div>
            ) : null}
            <EmailFrame
              html={frame.displayHtml}
              showImages={frame.imagesVisible}
              paper={paper}
              title={`${m.subject || 'Posta'} içeriği`}
            />
            {frame.imagesVisible ? (
              <div
                className="hint"
                style={{ marginTop: 6, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}
              >
                <span>Görseller gösteriliyor.</span>
                <button
                  type="button"
                  className="link-btn"
                  style={{ fontSize: 12 }}
                  onClick={frame.hideImages}
                >
                  Görselleri gizle
                </button>
              </div>
            ) : null}
            {frame.imageError ? (
              <div className="error-text" role="status" style={{ marginTop: 6 }}>
                {frame.imageError}
              </div>
            ) : null}
          </>
        ) : (
          <PlainBody text={m.text || m.preview || '(İçerik yok)'} />
        )}

        {encrypted ? null : <AttachmentList message={m} />}

        <div className="msg-reply-bar">
          <button type="button" className="btn reply-pill" onClick={() => onReply(m, 'reply')}>
            <Reply size={15} aria-hidden="true" />
            Yanıtla
          </button>
          <button type="button" className="btn reply-pill" onClick={() => onReply(m, 'replyAll')}>
            <ReplyAll size={15} aria-hidden="true" />
            Tümüne yanıtla
          </button>
          <button type="button" className="btn reply-pill" onClick={() => onReply(m, 'forward')}>
            <Forward size={15} aria-hidden="true" />
            İlet
          </button>
        </div>
      </div>
    </article>
  );
}

export function ReadingPane({
  convId,
  activeMessageId,
  onSelectMessage,
  onClose,
  folderId,
  selfEmail,
  onReply,
}: ReadingPaneProps) {
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const { prefs, update } = usePrefs();
  const detailQuery = useConversation(convId);
  const detail = detailQuery.data;
  const { data: folders } = useFolders();

  useEffect(() => {
    if (detail) void markDetailRead(qc, api, detail);
  }, [detail, qc, api]);

  const messages = detail?.messages ?? [];
  const expandedId =
    activeMessageId && messages.some((m) => m.id === activeMessageId)
      ? activeMessageId
      : messages.length > 0
        ? messages[messages.length - 1]!.id
        : null;
  const expanded = messages.find((m) => m.id === expandedId) ?? null;

  useEffect(() => {
    if (!expandedId) return;
    document.getElementById(`msg-${expandedId}`)?.scrollIntoView({ block: 'nearest' });
  }, [expandedId, convId]);

  const customerEmail = useMemo(() => {
    if (!expanded) return null;
    if (expanded.from.email !== selfEmail) return expanded.from.email;
    const other = [...expanded.to, ...expanded.cc].find((a) => a.email !== selfEmail);
    return other?.email ?? null;
  }, [expanded, selfEmail]);
  const customerQuery = useCustomer(customerEmail);
  const customer = customerQuery.data ?? null;
  const showPanel = Boolean(customer && prefs.customerOpen);

  const moveTargets = useMemo(
    () =>
      (folders ?? []).filter(
        (f) =>
          f.id !== folderId &&
          f.id !== STARRED_FOLDER_ID &&
          (f.kind === 'inbox' || f.kind === 'archive' || f.kind === 'custom'),
      ),
    [folders, folderId],
  );

  if (!detail) {
    return (
      <section className="reading-pane" aria-label="İleti okuma">
        <div className="reading-head">
          <button
            type="button"
            className="icon-btn bp-compact-only"
            onClick={onClose}
            aria-label="Listeye dön"
            title="Listeye dön"
          >
            <ArrowLeft size={17} aria-hidden="true" />
          </button>
          <span className="spacer" />
        </div>
        <div className="reading-body">
          <div className="reading-inner" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {detailQuery.isError ? (
              <ErrorBanner
                message={`Konuşma açılamadı: ${errorMessage(detailQuery.error)}`}
                onRetry={() => void detailQuery.refetch()}
              />
            ) : (
              <>
                <div className="skeleton" style={{ height: 22, width: '55%' }} />
                <div className="skeleton" style={{ height: 64, width: '100%' }} />
                <div className="skeleton" style={{ height: 220, width: '100%' }} />
              </>
            )}
          </div>
        </div>
      </section>
    );
  }

  const runAction = async (action: 'archive' | 'trash' | 'move', target?: string) => {
    await applyBulk(qc, api, toast.push as ToastPush, action, [detail], folderId, target);
    onClose();
  };

  return (
    <>
      <section className="reading-pane" aria-label="İleti okuma">
        <div className="reading-head">
          <button
            type="button"
            className="icon-btn bp-compact-only"
            onClick={onClose}
            aria-label="Listeye dön"
            title="Listeye dön"
          >
            <ArrowLeft size={17} aria-hidden="true" />
          </button>
          <span className="spacer" />
          {expanded ? (
            <>
              <button
                type="button"
                className="icon-btn"
                onClick={() => onReply(expanded, 'reply')}
                title="Yanıtla"
                aria-label="Yanıtla"
              >
                <Reply size={16} aria-hidden="true" />
              </button>
              <span className="head-sep" aria-hidden="true" />
              {folderId !== 'archive' ? (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => void runAction('archive')}
                  title="Arşivle"
                  aria-label="Arşivle"
                >
                  <Archive size={16} aria-hidden="true" />
                </button>
              ) : null}
              {folderId !== 'trash' ? (
                <>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => void runAction('trash')}
                    title="Çöp kutusuna taşı"
                    aria-label="Çöp kutusuna taşı"
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                  <MenuButton title="Klasöre taşı" trigger={<FolderIcon size={16} aria-hidden="true" />}>
                    {(close) => (
                      <>
                        <div className="menu-head">Klasöre taşı</div>
                        {moveTargets.length === 0 ? (
                          <div className="hint" style={{ padding: '4px 10px 8px' }}>
                            Taşınacak başka klasör yok.
                          </div>
                        ) : (
                          moveTargets.map((f) => (
                            <button
                              key={f.id}
                              type="button"
                              className="menu-item"
                              role="menuitem"
                              onClick={() => {
                                close();
                                void runAction('move', f.id);
                              }}
                            >
                              <FolderIcon size={15} aria-hidden="true" />
                              {f.name}
                            </button>
                          ))
                        )}
                      </>
                    )}
                  </MenuButton>
                </>
              ) : null}
              {customer ? (
                <button
                  type="button"
                  className={`icon-btn${showPanel ? ' active' : ''}`}
                  onClick={() => update({ customerOpen: !prefs.customerOpen })}
                  aria-label={showPanel ? 'Müşteri panelini gizle' : 'Müşteri panelini göster'}
                  aria-pressed={showPanel}
                  title="Müşteri bilgileri"
                >
                  <Building2 size={16} aria-hidden="true" />
                </button>
              ) : null}
            </>
          ) : null}
          <button
            type="button"
            className="icon-btn bp-desktop-only"
            onClick={onClose}
            aria-label="Okuma panosunu temizle"
            title="Okuma panosunu temizle"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="reading-body">
          <div className="reading-inner">
            <header className="thread-head">
              <h1 className="thread-subject">
                <LabelChip conv={detail} />
                {detail.subject || '(Konu yok)'}
              </h1>
              <div className="thread-meta">
                <span className="thread-chip">
                  <MailIcon size={13} aria-hidden="true" />
                  {messages.length > 1 ? `${messages.length} ileti` : '1 ileti'}
                </span>
                {messages.some((x) => x.hasAttachments) ? (
                  <span className="thread-chip">
                    <Paperclip size={13} aria-hidden="true" />
                    Ek var
                  </span>
                ) : null}
              </div>
            </header>
            {messages.map((m) => (
              <MessageCard
                key={m.id}
                message={m}
                expanded={m.id === expandedId}
                isCurrent={m.id === expandedId && messages.length > 1}
                onExpand={() => onSelectMessage(m.id)}
                onReply={onReply}
                onStar={() => {
                  void starMessage(qc, api, toast.push as ToastPush, detail.id, m.id, !m.starred);
                }}
              />
            ))}
          </div>
        </div>
      </section>
      {showPanel && customer ? (
        <>
          <Resizer
            label="Müşteri paneli genişliğini ayarla"
            width={prefs.customerWidth}
            min={260}
            max={440}
            direction={-1}
            onChange={(w) => update({ customerWidth: w })}
          />
          <CustomerPanel
            customer={customer}
            width={prefs.customerWidth}
            onClose={() => update({ customerOpen: false })}
          />
        </>
      ) : null}
    </>
  );
}
