<p align="center">
  <img src="apps/web/public/logo.png" alt="Heximes Mail" width="88" height="88">
</p>

<h1 align="center">Heximes Mail</h1>

<p align="center">
  Tarayıcıda çalışan, IMAP/SMTP uyumlu, uçtan uca şifrelemeli web posta istemcisi.
</p>

<p align="center">
  <img alt="Node" src="https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white">
  <img alt="React" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black">
  <img alt="Fastify" src="https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white">
  <img alt="OpenPGP" src="https://img.shields.io/badge/OpenPGP-PGP%2FMIME-0E7C4A">
</p>

---

## İçindekiler

- [Özellikler](#özellikler)
- [Mimari](#mimari)
- [Gereksinimler](#gereksinimler)
- [Hızlı başlangıç](#hızlı-başlangıç)
- [Ortam değişkenleri](#ortam-değişkenleri)
- [Komutlar](#komutlar)
- [Üretime alma](#üretime-alma)
- [Uçtan uca şifreleme](#uçtan-uca-şifreleme)
- [Güvenlik](#güvenlik)
- [Bağımlılıklar](#bağımlılıklar)
- [Proje yapısı](#proje-yapısı)

## Özellikler

**Posta**
- Herhangi bir IMAP/SMTP sunucusuyla çalışır (Gmail, Outlook, Yandex, iCloud, Yahoo, Zoho hazır ayarlarıyla).
- Giriş ekranından sunucu ayarı girilebilir. Ayar yalnızca o kullanıcının oturumu için geçerlidir.
- Postalar konuya göre konuşmalar halinde gruplanır.
- Arama ve gelişmiş filtreler: gönderen, konu, içerik, tarih aralığı, ekli, okunmamış.
- Zengin metin editörü (Tiptap), imza, hızlı yanıt şablonları, sürükle-bırak ekler.
- Gönderimi geri alma. Taslaklar otomatik kaydedilir.
- Canlı güncelleme: IMAP IDLE ve Server-Sent Events. Ayrıca sekme açıkken arka planda düzenli yenileme.

**Arayüz**
- Gmail benzeri düzen: büyük "Oluştur" düğmesi, tek satırlı liste, satır üzerine gelince hızlı işlemler.
- Toplu seçim: Tümü / Hiçbiri / Okunmuş / Okunmamış / Yıldızlı / Yıldızsız. Kısayollar: `Shift`+tıklama, `Ctrl+A`, `Esc`.
- Hızlı ayarlar paneli: tema (açık / koyu / sistem), renk paleti, liste yoğunluğu.
- Yeni posta yazma paneli sağda açılır.
- Posta gövdesi içeriğin boyuna göre boyutlanır; geniş bültenler alana sığacak şekilde küçültülür.
- PWA olarak kurulabilir ve çevrimdışıyken uygulama kabuğu açılır.

**Güvenlik ve gizlilik**
- Uçtan uca şifreleme (OpenPGP, RFC 3156 PGP/MIME). Ayrıntılar [aşağıda](#uçtan-uca-şifreleme).
- Uzak görseller varsayılan olarak gizlidir. İstenirse sunucu üzerinden, SSRF korumalı vekille yüklenir; IP adresiniz görselin sitesine gitmez.
- Posta HTML'i DOMPurify ile temizlenir. Gövde, komut çalıştıramayan bir iframe kum havuzunda ve sıkı bir CSP ile gösterilir.

## Mimari

npm çalışma alanları (workspaces) kullanan bir monorepo:

| Paket | Görev |
| --- | --- |
| `apps/api` | Fastify API. IMAP (imapflow) ve SMTP (nodemailer) bağlantıları, oturumlar, SSE, görsel vekili, OpenPGP anahtar doğrulama |
| `apps/web` | React 19 + Vite tek sayfa uygulaması (TanStack Router/Query/Virtual, Tiptap, Tailwind 4) |
| `packages/shared` | Ortak tipler, doğrulama, HTML temizleme, konuşma anahtarları |

```
Tarayıcı ──HTTPS──▶ API (Fastify) ──IMAP/SMTP──▶ Posta sunucusu
   ▲                    │
   └──── SSE (canlı) ───┘          İsteğe bağlı: Redis (oturum, ayar, anahtar)
```

## Gereksinimler

- **Node.js 22 veya üzeri** (24 ile test edildi) ve npm
- Bir IMAP/SMTP posta hesabı. Gmail ve iCloud gibi sağlayıcılarda **uygulama şifresi** gerekir.
- *(İsteğe bağlı)* Üretim için **Redis 6+**

## Hızlı başlangıç

```bash
git clone <depo-adresi> heximes-mail
cd heximes-mail
npm install
cp .env.example .env      # Windows: copy .env.example .env
npm run dev
```

- Web arayüzü: <http://localhost:5173>. Vite, `/api` isteklerini API'ye yönlendirir.
- API: <http://127.0.0.1:3000>

Giriş ekranında e-posta adresinizi ve şifrenizi girin. Sunucu ayarları bilinen sağlayıcılar için adresten otomatik tahmin edilir; gerekirse "Sunucu ayarları" bölümünden düzenleyebilirsiniz.

> `.env` olmadan da çalışır: oturumlar bellekte tutulur ve kullanıcılar sunucu ayarını giriş ekranında girer. Ancak API yeniden başlarsa herkesin yeniden giriş yapması gerekir.

## Ortam değişkenleri

Tümü `.env.example` dosyasında açıklamalarıyla birlikte yer alır.

| Değişken | Varsayılan | Açıklama |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` olduğunda güvenlik başlıkları sıkılaşır |
| `PORT` / `HOST` | `3000` / `127.0.0.1` | API'nin dinlediği adres |
| `SERVE_WEB` | üretimde `1` | Derlenmiş arayüzü API üzerinden sun |
| `SESSION_TTL_HOURS` | `12` | Oturum ömrü |
| `LOG_LEVEL` | `info` | Günlüklere şifre, içerik, konu ve adres yazılmaz |
| `SEND_UNDO_SECONDS` | `10` | Gönderimi geri alma süresi |
| `ALLOW_CUSTOM_SERVERS` | `0` | Yalnız geliştirme: giriş ekranından özel IMAP/SMTP sunucusu girilebilsin. Üretimde `1` ise uygulama açılmaz |
| `CUSTOM_SERVER_ALLOWLIST` | — | İsteğe bağlı, virgülle ayrılmış alan adları. Doluysa giriş ekranında yalnız bunlar ve alt alan adları kullanılabilir |
| `IMAP_HOST` `IMAP_PORT` `IMAP_SECURE` | — / `993` / `true` | Varsayılan IMAP sunucusu. `ALLOW_CUSTOM_SERVERS=0` ise zorunludur |
| `SMTP_HOST` `SMTP_PORT` `SMTP_SECURE` | — / `465` / `true` | Varsayılan SMTP sunucusu |
| `REDIS_URL` | — | Verilirse oturumlar, ayarlar ve anahtarlar Redis'te kalıcı olur |
| `CRED_KEY` | — | 32 baytlık anahtarın base64 hali. **`REDIS_URL` verildiyse zorunludur.** Üretmek için: `openssl rand -base64 32` |
| `TRUST_PROXY` | `0` | Ters vekil (nginx vb.) arkasındaysanız `1` yapın |

## Komutlar

Kök dizinde çalıştırılır:

| Komut | Ne yapar |
| --- | --- |
| `npm run dev` | API'yi (tsx watch) ve web arayüzünü (Vite) birlikte, izleme modunda başlatır |
| `npm run build` | Tüm paketlerde tip kontrolü yapar ve web arayüzünü `apps/web/dist` içine derler |
| `npm start` | API'yi başlatır. `SERVE_WEB=1` ise derlenmiş arayüzü de sunar |
| `npm test` | Vitest testlerini çalıştırır (API + ortak paket) |
| `npm run typecheck` | TypeScript tip kontrolü |
| `npm run lint` | ESLint |

## Üretime alma

```bash
npm ci
npm run build
NODE_ENV=production SERVE_WEB=1 REDIS_URL=redis://127.0.0.1:6379 CRED_KEY=<base64-anahtar> npm start
```

Öneriler:
- Uygulamayı **HTTPS** arkasında çalıştırın. Oturum çerezi `__Host-` önekli ve `Secure`'dur, bu yüzden HTTPS gerekir.
- Ters vekil kullanıyorsanız `TRUST_PROXY=1` yapın ve SSE için yanıt tamponlamasını kapatın (nginx: `proxy_buffering off;`).
- Redis ve `CRED_KEY` kullanın. Böylece yeniden başlatmada oturumlar ve OpenPGP anahtarları kaybolmaz. Posta şifreleri Redis'te AES-256-GCM ile şifreli tutulur.

## Uçtan uca şifreleme

Heximes Mail, **OpenPGP** standardını kullanır. Proton Mail, Thunderbird, GnuPG ve Mailvelope kullananlarla karşılıklı çalışır.

- **Anahtar:** *Ayarlar › Uçtan uca şifreleme* bölümünde tarayıcıda oluşturulur (Curve25519) veya var olan anahtar yüklenir. Özel anahtar ayrı bir **şifreleme parolasıyla kilitlenip** sunucuya öyle gönderilir. Sunucu kilitsiz anahtarı kabul etmez ve parolayı hiçbir zaman görmez.
- **Gönderme:** Yazma panelindeki **Şifrele** düğmesiyle açılır. Alıcı anahtarları kayıtlı kişilerde, ardından alan adının WKD dizininde ve son olarak keys.openpgp.org'da aranır. İçerik ve ekler tarayıcıda şifrelenir ve imzalanır; sunucu yalnızca şifreli metni görür.
- **Okuma:** Şifreli postalar, anahtarın kilidi açıldıktan sonra tarayıcıda çözülür ve imza doğrulanır. Kilidi açılmış anahtar yalnızca o sekmenin belleğinde durur.

**Sınırlar:**
- Konu satırı görünür kalır (PGP/MIME'ın doğası gereği).
- Şifreli postalar taslak olarak kaydedilmez.
- **Şifreleme parolasını unutursanız şifreli postalar kurtarılamaz.** Ayarlar'daki "Yedek indir" ile kilitli anahtarınızı yedekleyin.

## Güvenlik

- **Oturum ve istek güvenliği:** `__Host-` önekli, HttpOnly ve SameSite oturum çerezi. CSRF koruması (özel başlık, Origin kontrolü ve oturuma özel belirteç). Giriş denemelerine hız sınırı.
- **Özel sunucu ayarları:** Yalnızca alan adı kabul edilir ve izinli posta portları kullanılabilir (IMAP 993/143, SMTP 465/587/25/2525). Özel veya iç ağa çözülen adresler reddedilir ve bağlantı çözümlenen IP'ye sabitlenir (DNS rebinding koruması). Şifresiz portlarda STARTTLS zorunludur.
- **Kötüye kullanım sınırları:** Giriş kilidi hesap+IP çiftine bağlıdır; başkası yanlış şifre deneyerek hesabınızı kilitleyemez. Dağıtık denemelere karşı hesap başına genel bir tavan da vardır. Anahtar aramada istek başına 20 adres, kullanıcı başına 10 dakikada 120 arama ve sınırlı eşzamanlılık uygulanır. Bekleyen gönderimler kullanıcı başına sınırlıdır; büyük gövde (49 MB) yalnız şifreli gönderim ucunda kabul edilir.
- **İletim güvenliği:** Üretimde `Strict-Transport-Security` (HSTS) başlığı gönderilir.
- **Görsel vekili:** Yalnızca 80/443 portları. Özel IP'ler engellenir. En fazla 3 yönlendirme, 5 sn zaman aşımı ve 2 MB sınır var. Yalnızca raster görseller kabul edilir (SVG reddedilir).
- **Gövde gösterimi:** DOMPurify ile temizleme, komut çalıştırılamayan sandbox iframe ve `default-src 'none'` CSP. Bağlantılardaki şüpheli hedefler işaretlenir.

## Bağımlılıklar

### Çalışma zamanı — API (`apps/api`)

| Paket | Sürüm | Kullanım |
| --- | --- | --- |
| [fastify](https://fastify.dev) | ^5.12 | HTTP sunucusu |
| @fastify/cookie | ^11.1 | Oturum çerezleri |
| @fastify/multipart | ^10.1 | Ek yükleme |
| @fastify/static | ^11.0 | Derlenmiş arayüzü sunma |
| [imapflow](https://imapflow.com) | ^1.7 | IMAP istemcisi (IDLE dahil) |
| [nodemailer](https://nodemailer.com) | ^10.6 | SMTP gönderimi, MIME/PGP/MIME oluşturma |
| [postal-mime](https://github.com/postalsys/postal-mime) | ^4.2 | MIME ayrıştırma |
| [openpgp](https://openpgpjs.org) | ^6.3 | Anahtar doğrulama, WKD araması |
| [ioredis](https://github.com/redis/ioredis) | ^5.11 | Redis bağlantısı (isteğe bağlı) |
| [zod](https://zod.dev) | ^4.6 | İstek doğrulama |

### Çalışma zamanı — Web (`apps/web`)

| Paket | Sürüm | Kullanım |
| --- | --- | --- |
| react, react-dom | ^19.3 | Arayüz |
| @tanstack/react-router | ^1.171 | Yönlendirme |
| @tanstack/react-query | ^5.108 | Sunucu verisi, önbellek, arka plan yenileme |
| @tanstack/react-virtual | ^3.15 | Sanal liste (binlerce posta) |
| @tiptap/* | ^3.35 | Zengin metin editörü |
| [openpgp](https://openpgpjs.org) | ^6.3 | Tarayıcıda şifreleme ve çözme (gerektiğinde yüklenir) |
| postal-mime | ^4.2 | Çözülen PGP/MIME içeriğini ayrıştırma |
| dompurify | ^3.5 | HTML temizleme |
| lucide-react | ^1.94 | Simgeler |
| @fontsource-variable/inter | ^5.3 | Yazı tipi |
| zod | ^4.6 | Doğrulama |

### Çalışma zamanı — Ortak (`packages/shared`)

| Paket | Sürüm | Kullanım |
| --- | --- | --- |
| dompurify | ^3.5 | Posta HTML'ini temizleme |

### Geliştirme

| Paket | Sürüm | Kullanım |
| --- | --- | --- |
| typescript | ~5.9 | Tip sistemi |
| vite | ^8.4 | Geliştirme sunucusu ve derleme |
| @vitejs/plugin-react | ^6.3 | React desteği |
| tailwindcss, @tailwindcss/vite | ^4.3 | Stil |
| tsx | ^4.23 | API'yi TypeScript ile doğrudan çalıştırma |
| vitest | ^5.1 | Birim ve entegrasyon testleri |
| jsdom | ^31.3 | Test ortamında DOM |
| eslint, @eslint/js, typescript-eslint, eslint-plugin-react-hooks | ^9.39 / ^8.76 / ^7.1 | Kod denetimi |
| @playwright/test | ^1.66 | Tarayıcı otomasyonu |
| @types/node, @types/react, @types/react-dom, @types/nodemailer | — | Tip tanımları |

Tam ve kilitli sürüm listesi için `package-lock.json` dosyasına bakın.

## Proje yapısı

```
heximes-mail/
├── apps/
│   ├── api/
│   │   ├── src/
│   │   │   ├── app.ts            # Rotalar, oturum, CSRF, SSE
│   │   │   ├── config.ts         # Ortam değişkenleri
│   │   │   ├── lib/              # crypto, server-guard, pgp-keys, preview
│   │   │   ├── mail/imap/        # IMAP bağlantı yöneticisi ve sağlayıcı
│   │   │   ├── media/proxy.ts    # SSRF korumalı görsel/anahtar indirme
│   │   │   └── stores/           # Bellek ve Redis depoları
│   │   └── test/                 # Vitest + sahte posta sağlayıcısı
│   └── web/
│       ├── public/               # PWA manifest, service worker, simgeler
│       └── src/
│           ├── components/       # Liste, okuma, yazma, ayarlar, şifreleme
│           ├── lib/              # api, pgp, queries, prefs, pwa
│           └── styles/
├── packages/shared/              # Tipler, doğrulama, temizleme
├── assets/                       # Logo kaynak dosyaları
└── scripts/dev.mjs               # API + web birlikte geliştirme
```
"# Heximes-Mail" 
