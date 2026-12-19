export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

/** Sağlayıcıların fırlattığı, kullanıcıya olduğu gibi gösterilebilen Türkçe hata. */
export class MailError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode = 502,
  ) {
    super(message);
    this.name = 'MailError';
  }
}

export const errors = {
  unauthorized: () => new AppError(401, 'UNAUTHENTICATED', 'Oturumunuz sona erdi. Lütfen yeniden giriş yapın.'),
  badRequest: (message: string) => new AppError(400, 'BAD_REQUEST', message),
  notFound: (message = 'Aradığınız kayıt bulunamadı.') => new AppError(404, 'NOT_FOUND', message),
  conflict: (message: string) => new AppError(409, 'CONFLICT', message),
  csrf: () => new AppError(403, 'CSRF', 'İstek doğrulanamadı. Sayfayı yenileyip tekrar deneyin.'),
  tooMany: (message: string, retryAfterSeconds?: number) => {
    const e = new AppError(429, 'TOO_MANY_REQUESTS', message);
    return Object.assign(e, { retryAfterSeconds });
  },
  unsupported: (message: string) => new AppError(501, 'UNSUPPORTED', message),
  payloadTooLarge: (message: string) => new AppError(413, 'PAYLOAD_TOO_LARGE', message),
  unprocessable: (message: string) => new AppError(422, 'UNPROCESSABLE', message),
  upstream: (message = 'Posta sunucusuna şu an ulaşamıyoruz. Lütfen biraz sonra tekrar deneyin.') =>
    new AppError(502, 'MAIL_UNAVAILABLE', message),
};

export function friendlyMailError(err: unknown): string {
  if (err instanceof AppError) return err.message;
  if (err instanceof MailError) return err.message;
  return 'İşlem şu an tamamlanamadı. Lütfen biraz sonra tekrar deneyin.';
}
