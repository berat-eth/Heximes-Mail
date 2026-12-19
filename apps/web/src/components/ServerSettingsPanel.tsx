import { useId } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, ChevronDown, Info, Server } from 'lucide-react';
import type { MailServerSettings, ServerEndpoint } from '@heximes/shared';
import {
  IMAP_PORT_OPTIONS,
  SERVER_PRESETS,
  SMTP_PORT_OPTIONS,
  secureForPort,
  type ServerPreset,
} from '../lib/servers';

export const EMPTY_SERVER: MailServerSettings = {
  imap: { host: '', port: 993, secure: true },
  smtp: { host: '', port: 465, secure: true },
  username: '',
};

/** Ayarlar bir hazır sağlayıcıyla birebir eşleşiyorsa onu döndürür. */
export function matchPreset(s: MailServerSettings): ServerPreset | null {
  const same = (a: ServerEndpoint, b: ServerEndpoint) =>
    a.host.trim().toLowerCase() === b.host && a.port === b.port && a.secure === b.secure;
  return SERVER_PRESETS.find((p) => same(s.imap, p.settings.imap) && same(s.smtp, p.settings.smtp)) ?? null;
}

export function serverProblem(s: MailServerSettings): string | null {
  if (!s.imap.host.trim()) return 'Gelen posta (IMAP) sunucu adresini girin.';
  if (!s.smtp.host.trim()) return 'Giden posta (SMTP) sunucu adresini girin.';
  return null;
}

function EndpointRow({
  kind,
  value,
  onChange,
}: {
  kind: 'imap' | 'smtp';
  value: ServerEndpoint;
  onChange: (v: ServerEndpoint) => void;
}) {
  const id = useId();
  const ports = kind === 'imap' ? IMAP_PORT_OPTIONS : SMTP_PORT_OPTIONS;
  const isImap = kind === 'imap';
  return (
    <fieldset className="srv-group">
      <legend>
        {isImap ? <ArrowDownToLine size={14} aria-hidden="true" /> : <ArrowUpFromLine size={14} aria-hidden="true" />}
        {isImap ? 'Gelen posta (IMAP)' : 'Giden posta (SMTP)'}
      </legend>
      <div className="srv-row">
        <div className="srv-host">
          <label className="form-label" htmlFor={`${id}-host`}>
            Sunucu
          </label>
          <input
            id={`${id}-host`}
            className="field"
            value={value.host}
            onChange={(e) => onChange({ ...value, host: e.target.value })}
            placeholder={isImap ? 'imap.alanadi.com' : 'smtp.alanadi.com'}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            inputMode="url"
          />
        </div>
        <div className="srv-port">
          <label className="form-label" htmlFor={`${id}-port`}>
            Port
          </label>
          <select
            id={`${id}-port`}
            className="field"
            value={value.port}
            onChange={(e) => {
              const port = Number(e.target.value);
              onChange({ ...value, port, secure: secureForPort(port) });
            }}
          >
            {ports.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
        <div className="srv-sec">
          <label className="form-label" htmlFor={`${id}-sec`}>
            Güvenlik
          </label>
          <select
            id={`${id}-sec`}
            className="field"
            value={value.secure ? 'tls' : 'starttls'}
            onChange={(e) => onChange({ ...value, secure: e.target.value === 'tls' })}
          >
            <option value="tls">SSL/TLS</option>
            <option value="starttls">STARTTLS</option>
          </select>
        </div>
      </div>
    </fieldset>
  );
}

/**
 * Giriş ekranındaki IMAP/SMTP ayarları. Ayarlar yalnız bu kullanıcının oturumu için kullanılır;
 * sunucunun varsayılan (.env) ayarlarını değiştirmez.
 */
export function ServerSettingsPanel({
  open,
  onToggle,
  active,
  defaultLabel,
  value,
  onChange,
  presetId,
  onPresetChange,
}: {
  /** Bölümün açık (görünür) olup olmadığı. */
  open: boolean;
  onToggle: () => void;
  /** Girilen ayarlar kullanılacak mı? (Varsayılan sunucu yoksa bölüm kapalıyken de kullanılır.) */
  active: boolean;
  defaultLabel: string | null;
  value: MailServerSettings;
  onChange: (v: MailServerSettings) => void;
  presetId: string;
  onPresetChange: (id: string) => void;
}) {
  const id = useId();
  const preset = SERVER_PRESETS.find((p) => p.id === presetId) ?? null;
  const host = value.imap.host.trim();
  const summary = active
    ? host
      ? `${host}:${value.imap.port} · ${value.smtp.host.trim() || '—'}:${value.smtp.port}`
      : 'Sunucu bilgilerini girin'
    : defaultLabel
      ? `Varsayılan: ${defaultLabel}`
      : 'Ayarlanmadı';

  return (
    <section className={`srv-panel${open ? ' open' : ''}${active && !host ? ' needs-input' : ''}`}>
      <button
        type="button"
        className="srv-toggle"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={`${id}-body`}
        title={open ? 'Sunucu ayarlarını gizle' : 'Sunucu ayarlarını göster'}
      >
        <span className="srv-toggle-icon" aria-hidden="true">
          <Server size={16} />
        </span>
        <span className="srv-toggle-text">
          <strong>Sunucu ayarları</strong>
          <small>{summary}</small>
        </span>
        <ChevronDown size={16} className="srv-chevron" aria-hidden="true" />
      </button>

      {open ? (
        <div className="srv-body" id={`${id}-body`}>
          <div>
            <label className="form-label" htmlFor={`${id}-preset`}>
              Posta sağlayıcısı
            </label>
            <select
              id={`${id}-preset`}
              className="field"
              value={presetId}
              onChange={(e) => onPresetChange(e.target.value)}
            >
              {SERVER_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
              <option value="custom">Diğer / kendi alan adım</option>
            </select>
          </div>

          {preset?.note ? (
            <p className="srv-note">
              <Info size={14} aria-hidden="true" />
              {preset.note}
            </p>
          ) : null}

          <EndpointRow kind="imap" value={value.imap} onChange={(imap) => onChange({ ...value, imap })} />
          <EndpointRow kind="smtp" value={value.smtp} onChange={(smtp) => onChange({ ...value, smtp })} />

          <div>
            <label className="form-label" htmlFor={`${id}-user`}>
              Kullanıcı adı <span className="srv-optional">(isteğe bağlı)</span>
            </label>
            <input
              id={`${id}-user`}
              className="field"
              value={value.username ?? ''}
              onChange={(e) => onChange({ ...value, username: e.target.value })}
              placeholder="Boş bırakılırsa e-posta adresiniz kullanılır"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
            />
          </div>
          <p className="hint srv-hint">
            Bu ayarlar yalnızca sizin oturumunuz için kullanılır ve bu cihazda hatırlanır. Şifreniz cihazda saklanmaz.
          </p>
        </div>
      ) : null}
    </section>
  );
}
