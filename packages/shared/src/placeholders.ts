// Hazır yanıt yer tutucuları: {{musteri_adi}}, {{siparis_no}}, {{takip_no}}

export const PLACEHOLDER_KEYS = ['musteri_adi', 'siparis_no', 'takip_no'] as const;
export type PlaceholderKey = (typeof PLACEHOLDER_KEYS)[number];

export const PLACEHOLDER_LABELS: Record<PlaceholderKey, string> = {
  musteri_adi: 'Müşteri adı',
  siparis_no: 'Sipariş no',
  takip_no: 'Takip no',
};

export type PlaceholderContext = Partial<Record<PlaceholderKey, string | undefined>>;

const TOKEN_RE = /\{\{\s*(musteri_adi|siparis_no|takip_no)\s*\}\}/g;

/**
 * Bilinen değerleri yazar; eksik olanlar için düzenlenebilir bir köşeli parantez işareti bırakır.
 * (Kullanıcı göndermeden önce elle doldurabilir.)
 */
export function fillPlaceholders(template: string, context: PlaceholderContext): string {
  return template.replace(TOKEN_RE, (_match, key: PlaceholderKey) => {
    const value = context[key]?.trim();
    return value ? value : `[${PLACEHOLDER_LABELS[key]}]`;
  });
}

/** Şablonda tanınmayan yer tutucu var mı? (Ayarlar ekranındaki uyarı için.) */
export function unknownPlaceholders(template: string): string[] {
  const known = new Set<string>(PLACEHOLDER_KEYS);
  const unknown = new Set<string>();
  for (const m of template.matchAll(/\{\{\s*([^{}\s]+)\s*\}\}/g)) {
    if (!known.has(m[1]!)) unknown.add(m[1]!);
  }
  return [...unknown];
}
