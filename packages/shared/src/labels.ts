// Konudan kendiliğinden etiket: postalar taşınmaz, yalnız görünümde etiketlenir.

export type MailLabel = 'siparis' | 'iade';

/** Etiketli iletileri gösteren sanal klasörler (Yıldızlı gibi gerçek bir klasör değildir). */
export const LABEL_FOLDERS: readonly { id: string; name: string; label: MailLabel }[] = [
  { id: '__siparis__', name: 'Siparişler', label: 'siparis' },
  { id: '__iade__', name: 'İadeler', label: 'iade' },
];

export function labelOfFolder(folderId: string): MailLabel | null {
  return LABEL_FOLDERS.find((f) => f.id === folderId)?.label ?? null;
}

// Türkçe küçük harf + ASCII katlama (ı→i, ş→s, ğ→g, ü→u, ö→o, ç→c).
function fold(subject: string): string {
  return subject
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');
}

const IADE_RE = /\b(iade|geri gonder|urun degisim|degisim tale|refund|return (request|label))/;
const SIPARIS_RE =
  /\b(siparis|kargom|kargo takip|kargo guncell|kargoya verildi|teslimat|teslim edildi|your order\b|order\s*#|order (confirmation|number))/;

/** İade öncelikli, tek etiket. */
export function labelForSubject(subject: string): MailLabel | null {
  const s = fold(subject);
  if (IADE_RE.test(s)) return 'iade';
  if (SIPARIS_RE.test(s)) return 'siparis';
  return null;
}
