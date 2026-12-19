// Sahte sağlayıcı için gerçek baytlı örnek ekler (PDF, PNG, CSV, TXT).

const PNG_1X1_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

export function tinyPng(): Buffer {
  return Buffer.from(PNG_1X1_BASE64, 'base64');
}

function pdfEscape(value: string): string {
  return value
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/[\\()]/g, (m) => `\\${m}`);
}

/** Geçerli, tek sayfalık, çapraz başvuru tablosu düzgün bir PDF üretir. */
export function buildPdf(title: string, lines: string[]): Buffer {
  const ops = [
    `BT /F1 17 Tf 48 780 Td (${pdfEscape(title)}) Tj ET`,
    ...lines.map((line, i) => `BT /F1 11 Tf 48 ${742 - i * 20} Td (${pdfEscape(line)}) Tj ET`),
  ];
  const stream = ops.join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

export function invoicePdf(orderNo: string): Buffer {
  return buildPdf('Heximes Mail - Ornek Fatura', [
    `Siparis No : ${orderNo}`,
    'Tarih      : 18.12.2026',
    'Satici     : Yesil Vadi Magaza',
    'Urun       : Organik Pamuk Nevresim Takimi x 1',
    'Tutar      : 1.249,90 TL',
    '',
    'Bu belge ornek amacli uretilmistir; mali degeri yoktur.',
  ]);
}

export function sampleCsv(orderNo: string): Buffer {
  return Buffer.from(
    `takip_no;durum;konum;tarih\nHK-8842-1903;Dagitimda;Kadikoy / Istanbul;2026-12-19 07:40\nHK-8842-1903;Aktarma;Atasehir / Istanbul;2026-12-18 21:10\nHK-8842-1903;Kargoya verildi;Umraniye / Istanbul;2026-12-18 14:05\nSiparis;${orderNo};;\n`,
    'utf8',
  );
}

export function sampleText(orderNo: string): Buffer {
  return Buffer.from(
    `İade Formu — ${orderNo}\n\n1. Ürünü orijinal ambalajıyla paketleyin.\n2. Bu formu kutunun içine koyun.\n3. Kargo kodunuz ile en yakın şubeye teslim edin.\n\nSorularınız için bu postayı yanıtlayabilirsiniz.\n`,
    'utf8',
  );
}
