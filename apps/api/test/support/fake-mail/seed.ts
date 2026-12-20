import { LABEL_FOLDERS, STARRED_FOLDER_ID, escapeHtml, type Address, type FolderKind } from '@heximes/shared';
import { FAKE_CUSTOMERS } from '../fake-commerce';
import { invoicePdf, sampleCsv, sampleText, tinyPng } from './samples';

export interface FakeAttachment {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  inline: boolean;
  contentId?: string;
  content: Buffer;
}

export interface FakeMessage {
  id: string;
  folderId: string;
  subject: string;
  from: Address;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  replyTo?: Address[];
  date: string;
  text: string;
  html?: string;
  attachments: FakeAttachment[];
  seen: boolean;
  flagged: boolean;
  draft: boolean;
  messageId: string;
  inReplyTo?: string;
  references?: string[];
}

export interface FakeAccountSeed {
  email: string;
  password: string;
  mustChangePassword: boolean;
  messages: FakeMessage[];
}

export const SELF_EMAIL = 'info@yesilvadi.com';
export const SELF_NAME = 'Yeşil Vadi Müşteri Hizmetleri';

export const DEMO_ACCOUNTS: { email: string; password: string; note: string; mustChangePassword?: boolean }[] = [
  { email: 'info@yesilvadi.com', password: 'demo1234', note: '300 örnek posta' },
  { email: 'destek@yesilvadi.com', password: 'demo1234', note: '60 örnek posta' },
  {
    email: 'yeni@yesilvadi.com',
    password: 'ilk-giris-2026',
    note: 'İlk girişte şifre değiştirme ekranı',
    mustChangePassword: true,
  },
];

export const FAKE_FOLDERS: { id: string; name: string; kind: FolderKind; group: string }[] = [
  { id: 'inbox', name: 'Gelen', kind: 'inbox', group: 'Posta' },
  { id: STARRED_FOLDER_ID, name: 'Yıldızlı', kind: 'starred', group: 'Posta' },
  { id: 'drafts', name: 'Taslak', kind: 'drafts', group: 'Posta' },
  { id: 'sent', name: 'Gönderilen', kind: 'sent', group: 'Posta' },
  ...LABEL_FOLDERS.map((f) => ({ id: f.id, name: f.name, kind: 'label' as const, group: 'Etiketler' })),
  { id: 'archive', name: 'Arşiv', kind: 'archive', group: 'Diğer' },
  { id: 'spam', name: 'Spam', kind: 'spam', group: 'Diğer' },
  { id: 'trash', name: 'Çöp', kind: 'trash', group: 'Diğer' },
  { id: 'siparisler', name: 'Toptan', kind: 'custom', group: 'Klasörlerim' },
  { id: 'iadeler', name: 'Arşiv 2025', kind: 'custom', group: 'Klasörlerim' },
  { id: 'faturalar', name: 'Faturalar', kind: 'custom', group: 'Klasörlerim' },
];

export const THREAD_FOLDER_IDS = ['inbox', 'sent', 'archive', 'siparisler', 'iadeler', 'faturalar'];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type NewAttachment = Omit<FakeAttachment, 'id' | 'size' | 'inline'> & {
  id?: string;
  size?: number;
  inline?: boolean;
};
type NewMessage = Omit<FakeMessage, 'id' | 'messageId' | 'attachments' | 'cc' | 'bcc' | 'draft' | 'seen' | 'flagged'> & {
  id?: string;
  messageId?: string;
  cc?: Address[];
  bcc?: Address[];
  draft?: boolean;
  seen?: boolean;
  flagged?: boolean;
  attachments?: NewAttachment[];
};

function addr(name: string, email: string): Address {
  return { name, email };
}

function customerAddress(i: number): Address {
  const c = FAKE_CUSTOMERS[i % FAKE_CUSTOMERS.length]!;
  return { name: c.name, email: c.email };
}

function htmlFromText(text: string): string {
  const paras = text
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1f2933">${paras}</div>`;
}

function fill(template: string, name: string, orderNo: string, trackingNo: string): string {
  return template.split('{{ad}}').join(name).split('{{no}}').join(orderNo).split('{{takip}}').join(trackingNo);
}

const CUSTOMER_MESSAGES: string[] = [
  'Merhaba,\n\n{{no}} numaralı siparişimle ilgili bir sorum var. Siparişim şu an hangi aşamada?\n\nTeşekkürler,\n{{ad}}',
  'İyi günler,\n\n{{no}} numaralı siparişimin faturasını bulamıyorum. E-posta adresime tekrar gönderebilir misiniz?\n\nSaygılarımla,\n{{ad}}',
  'Merhaba,\n\n{{no}} numaralı siparişimdeki ürünün stokta olup olmadığını öğrenmek istiyorum. Yakın zamanda tekrar sipariş vermeyi düşünüyorum.\n\nİyi çalışmalar,\n{{ad}}',
  'Merhaba,\n\n{{no}} numaralı siparişimin teslimat adresini değiştirmek istiyorum. Henüz kargoya verilmediğini gördüm, yardımcı olabilir misiniz?\n\nTeşekkürler,\n{{ad}}',
  'Selamlar,\n\n{{no}} numaralı siparişimin kargo takip numarasıyla ilgili bir sorun yaşıyorum. Takip ekranında kayıt görünmüyor. Kontrol edebilir misiniz?\n\n{{ad}}',
  'Merhaba,\n\n{{no}} numaralı siparişimde yanlış ürün geldi. Doğru ürünle değişim için ne yapmam gerekiyor?\n\nTeşekkürler,\n{{ad}}',
  'İyi günler,\n\n{{no}} numaralı siparişimde kullanmak istediğim indirim kuponu sepette geçerli olmadı. Yardımcı olabilir misiniz?\n\n{{ad}}',
  'Merhaba,\n\n{{no}} numaralı siparişim için kurumsal fatura talep ediyorum. Vergi bilgilerimizi nasıl iletebilirim?\n\nİyi çalışmalar,\n{{ad}}',
];

const SUPPORT_MESSAGES: string[] = [
  'Merhaba {{ad}} Hanım/Bey,\n\n{{no}} numaralı siparişinizi kontrol ettik. Paketiniz kargoya teslim edildi; takip numaranız {{takip}}. Kargonuzu taşıyıcı firmamızın sitesinden takip edebilirsiniz.\n\nSaygılarımızla,\nYeşil Vadi Müşteri Hizmetleri',
  'Merhaba {{ad}},\n\nTalebinizi aldık. {{no}} numaralı siparişinizle ilgili inceleme başlattık; en kısa sürede tekrar bilgi vereceğiz.\n\nSaygılarımızla,\nYeşil Vadi Müşteri Hizmetleri',
  'Merhaba {{ad}},\n\n{{no}} numaralı siparişinizin faturasını ekte tekrar gönderdik. Başka bir konuda yardıma ihtiyacınız olursa bu postayı yanıtlamanız yeterli.\n\nİyi günler dileriz.\nYeşil Vadi Müşteri Hizmetleri',
  'Merhaba {{ad}},\n\n{{no}} numaralı siparişinizdeki ürün stoklarımıza yeni girdi. Sipariş vermeden önce stok durumunu tekrar kontrol edebilirsiniz.\n\nSaygılarımızla,\nYeşil Vadi Müşteri Hizmetleri',
];

const CUSTOMER_SUBJECTS = [
  'Siparişim ne zaman gelir? ({no})',
  'Faturamı bulamıyorum ({no})',
  'Ürün stokta var mı? ({no})',
  'Sipariş adresimi değiştirebilir miyim? ({no})',
  'Kargo takip numaram çalışmıyor ({no})',
  'Yanlış ürün geldi ({no})',
  'İndirim kuponu kullanılamıyor ({no})',
  'Kurumsal fatura talebi ({no})',
  'Ürün hakkında soru ({no})',
  'Siparişimi iptal etmek istiyorum ({no})',
  'Teslimat saatini değiştirebilir miyiz? ({no})',
  'Hediye paketi yapılıyor mu? ({no})',
  'Sipariş onayı gelmedi ({no})',
  'İade formu hakkında ({no})',
  'Ürün değişimi yapabilir miyim? ({no})',
];

const OTHER_FROM: Address[] = [
  addr('Hızlı Kargo', 'bilgi@hizlikargo.example'),
  addr('Doğa Organik Toptan', 'siparis@dogaorganik.example'),
  addr('Anka Ambalaj', 'satis@ankaambalaj.example'),
  addr('Deniz Tekstil', 'deniz@deniztekstil.example'),
  addr('Bulut Teknoloji', 'fatura@bulutteknoloji.example'),
  addr('Kargo Bildirim', 'bildirim@hizlikargo.example'),
];

const OTHER_SUBJECTS = [
  'Kargo güncellemesi ({no})',
  'Aralık ayı fiyat listesi ({no})',
  'e-Fatura bilgilendirmesi ({no})',
  'Yeni sezon ürün kataloğu ({no})',
  'Tedarik sevkiyatı hakkında ({no})',
  'Sipariş onayınız ({no})',
];

const SPAM: { subject: string; from: Address; text: string }[] = [
  { subject: 'Kazandınız! Hediye çekiniz sizi bekliyor', from: addr('Ödül Merkezi', 'kazandiniz@promo.example'), text: 'Tebrikler! 5.000 TL değerinde alışveriş çekinizi almak için hemen tıklayın.' },
  { subject: 'Son şans: %90 indirim', from: addr('Fırsat Kulübü', 'firsat@promo.example'), text: 'Bu teklif sadece bugün geçerli. Kaçırmayın!' },
  { subject: 'Ucuz takipçi ve beğeni paketleri', from: addr('Sosyal Paket', 'satis@spam.example'), text: 'Sosyal medya hesaplarınız için uygun fiyatlı paketler.' },
  { subject: 'Kredi başvurunuz onaylandı', from: addr('Hızlı Finans', 'teklif@spam.example'), text: 'Başvurunuz ön onaylıdır. Bilgilerinizi güncellemek için formu doldurun.' },
  { subject: 'Kargonuz adresinizde bekliyor', from: addr('Kargo Servisi', 'teslimat@spam.example'), text: 'Teslimat için küçük bir ücret ödemeniz gerekiyor.' },
  { subject: 'Aylık ücretsiz hediye', from: addr('Sadakat Kulübü', 'hediye@promo.example'), text: 'Üyeliğiniz devam ediyor. Hediyenizi almak için giriş yapın.' },
  { subject: 'Yatırım fırsatı: garantili kazanç', from: addr('Finans Danışman', 'firsat@spam.example'), text: 'Yüksek getirili özel bir fırsatı sizinle paylaşmak istiyoruz.' },
  { subject: 'Faturanızda hata var', from: addr('Destek Ekibi', 'destek@spam.example'), text: 'Fatura bilgilerinizi doğrulamak için ekteki formu doldurun.' },
  { subject: 'Ücretsiz tatil kazandınız', from: addr('Turizm Kampanya', 'tatil@promo.example'), text: 'Hemen kayıt olun, ücretsiz tatil fırsatını kaçırmayın.' },
  { subject: 'Mobil hattınız kapatılacak', from: addr('Operatör', 'uyari@spam.example'), text: 'Hattınızın kapanmaması için ödeme yapmanız gerekiyor.' },
  { subject: 'Yeni iş fırsatı: evden çalışma', from: addr('Kariyer Merkezi', 'is@spam.example'), text: 'Günde 2 saat çalışarak ek gelir elde edin.' },
  { subject: 'Büyük çekilişe katılmak için son 2 saat', from: addr('Çekiliş', 'cekilis@promo.example'), text: 'Çekilişe katılmak için formu doldurmanız yeterli.' },
];

const DRAFT_ITEMS: { subject: string; body: string; to?: Address }[] = [
  { subject: 'Toplu sipariş teklifi', body: 'Merhaba,\n\nKurumsal hediye paketlerimiz için 100 adetlik toplu sipariş talebiniz için teklifimizi hazırlıyoruz. Renk ve baskı seçeneklerini netleştirdiğimizde fiyat listesini paylaşacağız.\n\nSaygılarımızla,' },
  { subject: 'Sipariş gecikmesi hakkında bilgilendirme', body: 'Merhaba {{ad}},\n\nYoğunluk nedeniyle siparişinizde kısa bir gecikme yaşanıyor. Paketiniz yarın kargoya verilecek.\n\nAnlayışınız için teşekkür ederiz.', to: FAKE_CUSTOMERS[0] ? addr(FAKE_CUSTOMERS[0].name, FAKE_CUSTOMERS[0].email) : undefined },
  { subject: 'Tedarikçiye fiyat sorusu', body: 'Merhaba,\n\nAralık ayı fiyat listenizi inceledik. Nevresim takımlarında 200 adetlik sipariş için güncel birim fiyatı paylaşabilir misiniz?\n\nİyi çalışmalar,' },
  { subject: 'İade süreci hakkında kısa not', body: 'İade kargo kodunuzu oluşturduk. Kargonuzu en yakın şubeye teslim ettiğinizde süreç otomatik olarak başlayacak.', to: FAKE_CUSTOMERS[1] ? addr(FAKE_CUSTOMERS[1].name, FAKE_CUSTOMERS[1].email) : undefined },
  { subject: 'Yeni sezon ürünleri duyurusu', body: 'Merhaba,\n\nYeni sezon ürünlerimiz mağazamızda yerini aldı. İlk siparişinizde geçerli indirim kuponunuzu bu postanın sonunda bulabilirsiniz.\n\nİyi günler dileriz.' },
  { subject: 'Kargo firmasıyla teslimat görüşmesi', body: 'Hızlı Kargo ekibiyle yaptığımız görüşmede, hafta sonu teslimatlarının aynı gün içinde yapılacağı bilgisini aldık. Sözleşme ekte.\n\nSaygılarımızla,' },
  { subject: 'Kurumsal fatura bilgileri', body: 'Vergi bilgilerinizi güncelledik. Bundan sonraki faturalar yeni bilgilerle düzenlenecek.' },
];

function pdfAttachment(filename: string, orderNo: string): NewAttachment {
  const content = invoicePdf(orderNo);
  return { filename, mimeType: 'application/pdf', content };
}

function buildMainMessages(now: number): FakeMessage[] {
  const rng = mulberry32(20261219);
  const out: FakeMessage[] = [];
  let counter = 0;

  const mins = (m: number) => new Date(now - m * 60_000).toISOString();

  function add(input: NewMessage): FakeMessage {
    counter += 1;
    const id = input.id ?? `m${counter}`;
    const attachments: FakeAttachment[] = (input.attachments ?? []).map((a, j) => ({
      ...a,
      id: a.id ?? `a${counter}_${j + 1}`,
      size: a.content.length,
      inline: a.inline ?? false,
    }));
    const msg: FakeMessage = {
      ...input,
      id,
      cc: input.cc ?? [],
      bcc: input.bcc ?? [],
      draft: input.draft ?? false,
      seen: input.seen ?? true,
      flagged: input.flagged ?? false,
      attachments,
      messageId: input.messageId ?? `<${id}@posta.heximes.local>`,
    };
    out.push(msg);
    return msg;
  }

  // ---------- Öne çıkan (sabit) iletiler: testler ve demo bu içeriğe güvenir ----------
  const ayse = customerAddress(0);
  const mehmet = customerAddress(1);
  const sahin = customerAddress(2);

  const ayseFirst = add({
    folderId: 'inbox',
    subject: 'Siparişim ne zaman gelir?',
    from: ayse,
    to: [addr(SELF_NAME, SELF_EMAIL)],
    date: mins(2 * 24 * 60),
    seen: true,
    text: 'Merhaba,\n\nDün verdiğim SV-10482 numaralı siparişimin ne zaman elime ulaşacağını öğrenmek istiyorum.\n\nTeşekkürler,\nAyşe Kaya',
    html: htmlFromText('Merhaba,\n\nDün verdiğim SV-10482 numaralı siparişimin ne zaman elime ulaşacağını öğrenmek istiyorum.\n\nTeşekkürler,\nAyşe Kaya'),
  });

  const replyMsg = add({
    folderId: 'sent',
    subject: 'Re: Siparişim ne zaman gelir?',
    from: addr(SELF_NAME, SELF_EMAIL),
    to: [ayse],
    date: mins(20 * 60),
    inReplyTo: ayseFirst.messageId,
    text: 'Merhaba Ayşe Hanım,\n\nSV-10482 numaralı siparişiniz kargoya verildi. Takip numaranız: HK-8842-1903. Kargonuz bugün dağıtımda görünüyor.\n\nSaygılarımızla,\nYeşil Vadi Ekibi',
    html: htmlFromText('Merhaba Ayşe Hanım,\n\nSV-10482 numaralı siparişiniz kargoya verildi. Takip numaranız: HK-8842-1903. Kargonuz bugün dağıtımda görünüyor.\n\nSaygılarımızla,\nYeşil Vadi Ekibi'),
  });

  const featuredHtml = `<!doctype html><html><body>
<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;line-height:1.5">
<p>Merhaba,</p>
<p><strong>SV-10482</strong> numaralı siparişimin kargosu bugün dağıtımda görünüyor. Adresimde kimse olmayabilir; komşuya teslim edilebilir mi?</p>
<table role="presentation" cellpadding="6" cellspacing="0" style="border-collapse:collapse;margin:12px 0;width:100%;max-width:420px">
<tr><td style="border:1px solid #d9d9d9;background:#f6f7f6">Sipariş</td><td style="border:1px solid #d9d9d9">SV-10482</td></tr>
<tr><td style="border:1px solid #d9d9d9;background:#f6f7f6">Takip no</td><td style="border:1px solid #d9d9d9">HK-8842-1903</td></tr>
</table>
<p><img src="cid:logo@yesilvadi" alt="Yeşil Vadi" width="120" height="24"></p>
<p style="color:#555">Faturam ektedir.</p>
<p><img src="https://gonderici-gorsel.example/kargo-durumu.png" alt="Kargo durumu" width="480" height="120"></p>
<p>İyi çalışmalar,<br>Ayşe Kaya</p>
</div></body></html>`;

  add({
    folderId: 'inbox',
    subject: 'Re: Siparişim ne zaman gelir?',
    from: ayse,
    to: [addr(SELF_NAME, SELF_EMAIL)],
    date: mins(6),
    seen: false,
    inReplyTo: replyMsg.messageId,
    references: [ayseFirst.messageId, replyMsg.messageId],
    text: 'Merhaba,\n\nSV-10482 numaralı siparişimin kargosu bugün dağıtımda görünüyor. Adresimde kimse olmayabilir; komşuya teslim edilebilir mi?\n\nİyi çalışmalar,\nAyşe Kaya',
    html: featuredHtml,
    attachments: [
      { filename: 'Sipariş-Faturası.pdf', mimeType: 'application/pdf', content: invoicePdf('SV-10482') },
      { filename: 'logo.png', mimeType: 'image/png', content: tinyPng(), inline: true, contentId: 'logo@yesilvadi' },
    ],
  });

  add({
    folderId: 'inbox',
    subject: 'İadem ne durumda?',
    from: mehmet,
    to: [addr(SELF_NAME, SELF_EMAIL)],
    date: mins(60),
    seen: false,
    text: 'Merhaba,\n\nSV-10455 numaralı siparişimdeki termos için iade talebi oluşturdum (R-2201). Süreç ne zaman sonuçlanır?\n\nTeşekkürler,\nMehmet Demir',
  });

  add({
    folderId: 'inbox',
    subject: 'Siparişimde eksik ürün var',
    from: sahin,
    to: [addr(SELF_NAME, SELF_EMAIL)],
    date: mins(120),
    seen: false,
    flagged: true,
    text: 'Merhaba,\n\nSV-10490 numaralı siparişimdeki tencere setinde kapak eksik geldi. Eksik parçayı nasıl talep edebilirim?\n\nTeşekkürler,\nŞahin Öztürk',
    html: `<div style="font-family:Georgia,serif;font-size:15px;color:#222"><p>Merhaba,</p><p><strong>SV-10490</strong> numaralı siparişimdeki tencere setinde kapak eksik geldi. Eksik parçayı nasıl talep edebilirim?</p><p>Teşekkürler,<br>Şahin Öztürk</p></div>`,
  });

  const xssHtml = `<!doctype html><html><head><title>Fırsat</title>
<style>body{background:url(https://kotu.example/izle.png)}</style>
<link rel="stylesheet" href="https://kotu.example/stil.css">
</head><body>
<h2>Bu haftanın fırsatları</h2>
<p>Seçili ürünlerde <strong>%20 indirim</strong>. Kampanya pazar akşamına kadar geçerli.</p>
<script>alert('xss-script')</script>
<img src="x" onerror="alert('xss-img')">
<iframe src="https://kotu.example/cerceve"></iframe>
<form action="https://kotu.example/topla"><input name="kart" placeholder="Kart numarası"><button type="submit">Gönder</button></form>
<p><a href="https://baska-adres.example/teklif">https://magaza-guvenli.example/teklif</a></p>
<p><a href="javascript:alert('xss-link')">Bozuk bağlantı</a></p>
<p><a href="https://yesilvadi.example/kampanya" onclick="alert('xss-tik')" style="color:#0b6339;font-weight:bold">Kampanya sayfası</a></p>
<p style="background:url(https://kotu.example/izle2.png);color:#333">Detaylar mağazamızda.</p>
<svg onload="alert('xss-svg')"><circle r="10"/></svg>
<object data="https://kotu.example/x.swf"></object>
<marquee onstart="alert('xss-marquee')">Sınırlı stok</marquee>
</body></html>`;

  add({
    folderId: 'inbox',
    subject: 'Haftanın fırsatları',
    from: addr('Kampanya', 'kampanya@firsat-postasi.example'),
    to: [addr(SELF_NAME, SELF_EMAIL)],
    date: mins(180),
    seen: false,
    text: 'Bu haftanın fırsatları\n\nSeçili ürünlerde %20 indirim. Kampanya pazar akşamına kadar geçerli.\n\nKampanya sayfası: https://magaza-guvenli.example/kampanya',
    html: xssHtml,
  });

  add({
    folderId: 'inbox',
    subject: 'Kargo güncellemesi: SV-10482 yolda',
    from: addr('Hızlı Kargo', 'bilgi@hizlikargo.example'),
    to: [addr(SELF_NAME, SELF_EMAIL)],
    date: mins(300),
    seen: true,
    flagged: true,
    text: 'Sayın alıcı,\n\nSV-10482 numaralı gönderiniz dağıtıma çıkmıştır. Teslimat görevlimiz bugün 09:00-17:00 arasında adresinizde olacaktır.\n\nHızlı Kargo',
    html: `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222"><p>Sayın alıcı,</p><p><strong>SV-10482</strong> numaralı gönderiniz dağıtıma çıkmıştır. Teslimat görevlimiz bugün 09:00-17:00 arasında adresinizde olacaktır.</p><p>Hızlı Kargo</p></div>`,
  });

  const elif = customerAddress(4);
  add({
    folderId: 'sent',
    subject: 'Siparişiniz kargoda',
    from: addr(SELF_NAME, SELF_EMAIL),
    to: [elif],
    date: mins(480),
    text: 'Merhaba Elif Hanım,\n\nSV-10501 numaralı siparişiniz kargoya verildi. Takip numaranız: HK-8851-4410.\n\nSaygılarımızla,\nYeşil Vadi Ekibi',
    html: htmlFromText('Merhaba Elif Hanım,\n\nSV-10501 numaralı siparişiniz kargoya verildi. Takip numaranız: HK-8851-4410.\n\nSaygılarımızla,\nYeşil Vadi Ekibi'),
  });

  add({
    folderId: 'drafts',
    subject: 'Toplu sipariş teklifi',
    from: addr(SELF_NAME, SELF_EMAIL),
    to: [addr('Doğa Organik Toptan', 'siparis@dogaorganik.example')],
    date: mins(30),
    seen: true,
    draft: true,
    text: 'Merhaba,\n\nKurumsal hediye paketlerimiz için 100 adetlik toplu sipariş talebiniz için teklifimizi hazırlıyoruz. Renk ve baskı seçeneklerini netleştirdiğimizde fiyat listesini paylaşacağız.\n\nSaygılarımızla,',
  });

  // ---------- Üretilen 291 ileti ----------
  const generatedInbox: FakeMessage[] = [];
  let lastPair: { subject: string; from: Address } | null = null;

  for (let i = 0; i < 179; i += 1) {
    const minutesAgo = 200 + i * 150 + Math.floor(rng() * 90);
    const orderNo = `SV-${12000 + i}`;
    const usePair = i % 9 === 8 && lastPair !== null && rng() < 0.8;
    let from: Address;
    let subject: string;
    let text: string;
    if (usePair && lastPair) {
      from = lastPair.from;
      subject = lastPair.subject.startsWith('Re:') ? lastPair.subject : `Re: ${lastPair.subject}`;
      text = fill(CUSTOMER_MESSAGES[i % CUSTOMER_MESSAGES.length]!, from.name, orderNo, 'HK-0000-0000');
    } else if (rng() < 0.78) {
      from = customerAddress(i);
      subject = CUSTOMER_SUBJECTS[i % CUSTOMER_SUBJECTS.length]!.replace('({no})', `(${orderNo})`);
      text = fill(CUSTOMER_MESSAGES[i % CUSTOMER_MESSAGES.length]!, from.name, orderNo, 'HK-0000-0000');
      lastPair = { subject, from };
    } else {
      from = OTHER_FROM[i % OTHER_FROM.length]!;
      subject = OTHER_SUBJECTS[i % OTHER_SUBJECTS.length]!.replace('({no})', `(${orderNo})`);
      text = `Merhaba,\n\n${orderNo} referanslı gönderimizle ilgili güncel bilgi aşağıdadır. Sorularınız için bize ulaşabilirsiniz.\n\n${from.name}`;
      lastPair = null;
    }
    const html = rng() < 0.38 ? htmlFromText(text) : undefined;
    const attachments: NewAttachment[] = [];
    if (rng() < 0.12) attachments.push(pdfAttachment('Fatura.pdf', orderNo));
    else if (rng() < 0.05) attachments.push({ filename: 'Kargo-Takip.csv', mimeType: 'text/csv', content: sampleCsv(orderNo) });
    const msg = add({
      folderId: 'inbox',
      subject,
      from,
      to: [addr(SELF_NAME, SELF_EMAIL)],
      date: mins(minutesAgo),
      seen: rng() < 0.5,
      flagged: rng() < 0.06,
      text,
      html,
      attachments,
    });
    generatedInbox.push(msg);
  }

  // Gönderilen: 20'si üretilen gelen iletilerine yanıt, 23'ü bağımsız.
  for (let r = 0; r < 20; r += 1) {
    const target = generatedInbox[r * 9 + 3];
    if (!target) continue;
    const targetTs = Date.parse(target.date);
    const replyTs = Math.min(now - 90 * 60_000, targetTs + (60 + Math.floor(rng() * 240)) * 60_000);
    const orderMatch = /SV-\d+/.exec(target.subject);
    const orderNo = orderMatch ? orderMatch[0] : `SV-${13000 + r}`;
    const body = fill(SUPPORT_MESSAGES[r % SUPPORT_MESSAGES.length]!, target.from.name, orderNo, `HK-${8800 + r}-${1000 + r * 7}`);
    const replySubject = target.subject.startsWith('Re: ') ? target.subject : `Re: ${target.subject}`;
    add({
      folderId: 'sent',
      subject: replySubject,
      from: addr(SELF_NAME, SELF_EMAIL),
      to: [target.from],
      date: new Date(replyTs).toISOString(),
      inReplyTo: target.messageId,
      text: body,
      html: rng() < 0.4 ? htmlFromText(body) : undefined,
      attachments: r % 7 === 0 ? [pdfAttachment('Fatura.pdf', orderNo)] : [],
    });
  }
  for (let i = 0; i < 23; i += 1) {
    const c = customerAddress(i + 3);
    const orderNo = `SV-${13500 + i}`;
    const body = fill(SUPPORT_MESSAGES[(i + 1) % SUPPORT_MESSAGES.length]!, c.name, orderNo, `HK-${8850 + i}-${1200 + i * 3}`);
    add({
      folderId: 'sent',
      subject: `Siparişiniz hakkında (${orderNo})`,
      from: addr(SELF_NAME, SELF_EMAIL),
      to: [c],
      date: mins(360 + i * 310 + Math.floor(rng() * 120)),
      text: body,
      html: i % 3 === 0 ? htmlFromText(body) : undefined,
      attachments: i % 9 === 0 ? [pdfAttachment('Sipariş-Faturası.pdf', orderNo)] : [],
    });
  }

  // Arşiv
  for (let i = 0; i < 25; i += 1) {
    const orderNo = `SV-${11000 + i}`;
    const from = i % 3 === 0 ? OTHER_FROM[i % OTHER_FROM.length]! : customerAddress(i + 2);
    const subject = i % 2 === 0 ? `Sipariş özeti (${orderNo})` : `Eski destek talebi (${orderNo})`;
    const text = `Merhaba,\n\n${orderNo} numaralı siparişinize ait yazışma arşive taşındı. İleride tekrar ihtiyaç duyarsanız bu iletiyi Arşiv klasöründe bulabilirsiniz.\n\n${from.name}`;
    add({
      folderId: 'archive',
      subject,
      from,
      to: [addr(SELF_NAME, SELF_EMAIL)],
      date: mins(15000 + i * 420 + Math.floor(rng() * 200)),
      seen: true,
      flagged: i % 8 === 0,
      text,
      html: i % 3 === 0 ? htmlFromText(text) : undefined,
    });
  }

  // Spam
  SPAM.forEach((s, i) => {
    add({
      folderId: 'spam',
      subject: s.subject,
      from: s.from,
      to: [addr(SELF_NAME, SELF_EMAIL)],
      date: mins(2000 + i * 260 + Math.floor(rng() * 100)),
      seen: false,
      text: s.text,
      html: `<div style="font-family:Arial,sans-serif"><h3>${escapeHtml(s.subject)}</h3><p>${escapeHtml(s.text)}</p><p><a href="https://promo.example/teklif">Hemen inceleyin</a></p></div>`,
    });
  });

  // Çöp
  for (let i = 0; i < 10; i += 1) {
    add({
      folderId: 'trash',
      subject: `Silinen bildirim (${`SV-${11500 + i}`})`,
      from: i % 2 === 0 ? addr('Hızlı Kargo', 'bildirim@hizlikargo.example') : addr('Kampanya', 'kampanya@firsat-postasi.example'),
      to: [addr(SELF_NAME, SELF_EMAIL)],
      date: mins(8000 + i * 170 + Math.floor(rng() * 60)),
      seen: true,
      text: `Bu ileti ${`SV-${11500 + i}`} numaralı siparişle ilgili eski bir bildirimdir ve çöp kutusuna taşınmıştır.`,
    });
  }

  // Taslaklar
  DRAFT_ITEMS.forEach((d, i) => {
    add({
      folderId: 'drafts',
      subject: d.subject,
      from: addr(SELF_NAME, SELF_EMAIL),
      to: d.to ? [d.to] : [],
      date: mins(45 + i * 420),
      seen: true,
      draft: true,
      text: d.body,
      html: i % 2 === 0 ? htmlFromText(d.body) : undefined,
      attachments: i === 5 ? [pdfAttachment('Kargo-Sozlesmesi.pdf', 'SV-10990')] : [],
    });
  });

  // Özel klasörler
  for (let i = 0; i < 8; i += 1) {
    const orderNo = `SV-${14000 + i}`;
    const from = customerAddress(i);
    const text = `Merhaba,\n\n${orderNo} numaralı siparişimin durumunu öğrenmek istiyorum. Sipariş özeti ekte yer alıyor.\n\n${from.name}`;
    add({
      folderId: 'siparisler',
      subject: `Sipariş bildirimi (${orderNo})`,
      from,
      to: [addr(SELF_NAME, SELF_EMAIL)],
      date: mins(700 + i * 290 + Math.floor(rng() * 100)),
      seen: i % 2 === 0,
      flagged: i === 1,
      text,
      html: i % 2 === 0 ? htmlFromText(text) : undefined,
      attachments: i % 4 === 0 ? [{ filename: 'Kargo-Takip.csv', mimeType: 'text/csv', content: sampleCsv(orderNo) }] : [],
    });
  }
  for (let i = 0; i < 4; i += 1) {
    const c = customerAddress(i + 1);
    add({
      folderId: 'iadeler',
      subject: `İade talebi (R-${2300 + i})`,
      from: c,
      to: [addr(SELF_NAME, SELF_EMAIL)],
      date: mins(900 + i * 330),
      seen: i > 1,
      text: `Merhaba,\n\n${`R-${2300 + i}`} numaralı iade talebimle ilgili bir gelişme var mı? Ürünü kargoya vermem gereken adresi bekliyorum.\n\n${c.name}`,
      attachments: i === 0 ? [{ filename: 'İade-Formu.txt', mimeType: 'text/plain', content: sampleText('R-2300') }] : [],
    });
  }
  const muhasebe = addr('Muhasebe', 'muhasebe@yesilvadi.com');
  for (let i = 0; i < 3; i += 1) {
    add({
      folderId: 'faturalar',
      subject: `e-Fatura ${`GIB-2026-${900 + i}`}`,
      from: muhasebe,
      to: [addr(SELF_NAME, SELF_EMAIL)],
      date: mins(4000 + i * 520),
      seen: true,
      text: `Merhaba,\n\n${`GIB-2026-${900 + i}`} numaralı e-Fatura ekte bilgilerinize sunulmuştur.\n\nMuhasebe`,
      attachments: [pdfAttachment(`e-Fatura-${900 + i}.pdf`, `GIB-2026-${900 + i}`)],
    });
  }

  return out;
}

function cloneSubset(messages: FakeMessage[], prefix: string, count: number): FakeMessage[] {
  const sorted = [...messages].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, count);
  return sorted.map((m, i) => ({
    ...m,
    id: `${prefix}m${i + 1}`,
    messageId: `<${prefix}m${i + 1}@posta.heximes.local>`,
    inReplyTo: undefined,
    references: undefined,
    attachments: m.attachments.map((a, j) => ({ ...a, id: `${prefix}a${i + 1}_${j + 1}`, content: Buffer.from(a.content) })),
  }));
}

export function seedDemoAccounts(now = Date.now()): FakeAccountSeed[] {
  const main = buildMainMessages(now);
  return [
    { email: 'info@yesilvadi.com', password: 'demo1234', mustChangePassword: false, messages: main },
    { email: 'destek@yesilvadi.com', password: 'demo1234', mustChangePassword: false, messages: cloneSubset(main, 'd', 60) },
    { email: 'yeni@yesilvadi.com', password: 'ilk-giris-2026', mustChangePassword: true, messages: cloneSubset(main, 'y', 24) },
  ];
}
