import { Building2, X } from 'lucide-react';
import type {
  CustomerOrder,
  CustomerProfile,
  CustomerReturn,
  CustomerShipment,
} from '@heximes/shared';
import { formatMoney, formatShortDate } from '../lib/format';
import { Avatar } from './ui';

const ORDER_LABEL: Record<CustomerOrder['status'], string> = {
  hazırlanıyor: 'Hazırlanıyor',
  kargoda: 'Kargoda',
  'teslim edildi': 'Teslim edildi',
  iptal: 'İptal edildi',
};

const ORDER_TONE: Record<CustomerOrder['status'], string> = {
  hazırlanıyor: 'warn',
  kargoda: 'warn',
  'teslim edildi': 'ok',
  iptal: 'bad',
};

const RETURN_LABEL: Record<CustomerReturn['status'], string> = {
  alındı: 'Alındı',
  inceleniyor: 'İnceleniyor',
  onaylandı: 'Onaylandı',
  reddedildi: 'Reddedildi',
};

const RETURN_TONE: Record<CustomerReturn['status'], string> = {
  alındı: '',
  inceleniyor: 'warn',
  onaylandı: 'ok',
  reddedildi: 'bad',
};

function ShipmentBlock({ shipment }: { shipment: CustomerShipment }) {
  return (
    <div className="order-card">
      <div className="kv">
        <span className="k">Taşıyıcı</span>
        <span>{shipment.carrier}</span>
      </div>
      <div className="kv">
        <span className="k">Takip no</span>
        <span>{shipment.trackingNo}</span>
      </div>
      <div className="kv">
        <span className="k">Durum</span>
        <span>{shipment.status}</span>
      </div>
      {shipment.eta ? (
        <div className="kv">
          <span className="k">Tahmini teslim</span>
          <span>{formatShortDate(shipment.eta)}</span>
        </div>
      ) : null}
      {shipment.events.length > 0 ? (
        <ol className="timeline">
          {shipment.events.map((ev, idx) => {
            const isLast = idx === shipment.events.length - 1;
            return (
              <li key={`${ev.date}-${idx}`} className={`timeline-item ${isLast ? 'current' : 'done'}`}>
                <div>{ev.label}</div>
                <div className="timeline-date">
                  {formatShortDate(ev.date)}
                  {ev.location ? ` · ${ev.location}` : ''}
                </div>
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
}

export function CustomerPanel({
  customer,
  onClose,
  width,
}: {
  customer: CustomerProfile;
  onClose: () => void;
  width?: number;
}) {
  return (
    <aside
      className="customer-panel"
      aria-label="Müşteri bilgileri"
      style={width ? { width } : undefined}
    >
      <div className="customer-panel-head">
        <span style={{ display: 'inline-flex', color: 'var(--accent)' }} aria-hidden="true">
          <Building2 size={16} />
        </span>
        <strong style={{ fontSize: 13, flex: 1, minWidth: 0 }}>Müşteri Bilgileri</strong>
        <button
          type="button"
          className="icon-btn sm"
          onClick={onClose}
          aria-label="Müşteri panelini kapat"
          title="Kapat"
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>
      <div className="customer-panel-body">
        <div className="customer-section">
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <Avatar name={customer.name} lg />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 14 }}>{customer.name}</div>
              <div className="hint" style={{ overflowWrap: 'anywhere' }}>
                {customer.email}
              </div>
            </div>
          </div>
          {customer.phone ? (
            <div className="kv">
              <span className="k">Telefon</span>
              <span>{customer.phone}</span>
            </div>
          ) : null}
          {customer.customerSince ? (
            <div className="kv">
              <span className="k">Müşteri tarihi</span>
              <span>{formatShortDate(customer.customerSince)}</span>
            </div>
          ) : null}
        </div>

        <div className="customer-section">
          <h4>Siparişler ({customer.orders.length})</h4>
          {customer.orders.length === 0 ? (
            <div className="hint">Sipariş bulunmuyor.</div>
          ) : (
            customer.orders.map((o) => (
              <div className="order-card" key={o.id}>
                <div className="order-top">
                  <span>{o.id}</span>
                  <span className={`status-pill ${ORDER_TONE[o.status]}`}>{ORDER_LABEL[o.status]}</span>
                </div>
                <div className="order-items">
                  {o.items.map((it) => `${it.quantity} × ${it.name}`).join(', ')}
                </div>
                <div className="order-sub">
                  {formatShortDate(o.date)} · {formatMoney(o.total)}
                </div>
                {o.trackingNo ? (
                  <div className="order-sub">
                    {o.carrier ? `${o.carrier} · ` : ''}Takip: {o.trackingNo}
                  </div>
                ) : null}
              </div>
            ))
          )}
        </div>

        {customer.shipment ? (
          <div className="customer-section">
            <h4>Kargo Takibi</h4>
            <ShipmentBlock shipment={customer.shipment} />
          </div>
        ) : null}

        <div className="customer-section">
          <h4>İadeler ({customer.returns.length})</h4>
          {customer.returns.length === 0 ? (
            <div className="hint">İade talebi bulunmuyor.</div>
          ) : (
            customer.returns.map((r) => (
              <div className="return-item" key={r.id}>
                <div className="order-top">
                  <span>{r.id}</span>
                  <span className={`status-pill ${RETURN_TONE[r.status]}`}>{RETURN_LABEL[r.status]}</span>
                </div>
                <div className="order-sub">
                  {r.orderId} · {formatShortDate(r.date)}
                </div>
                <div className="order-items">{r.reason}</div>
              </div>
            ))
          )}
        </div>
      </div>
    </aside>
  );
}
