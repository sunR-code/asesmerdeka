import { fetchWithTimeout } from './workspaceRetention.js';
import { maskEmailAddress, normalizeEmailAddress } from './lynkidWebhook.js';

function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getSafePublicAppUrl(config = {}) {
  const raw = String(
    config.appPublicUrl !== undefined ? config.appPublicUrl : process.env.APP_PUBLIC_URL || ''
  ).trim();
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'https:') {
        return parsed.toString().replace(/\/$/, '');
      }
    } catch {
      // fall through to default
    }
  }
  return 'https://asesmerdeka.vercel.app';
}

export async function sendResendEmail({ toEmail, subject, html, text, tags = [], config = {} }) {
  const cleanRecipient = normalizeEmailAddress(toEmail);
  const recipientMasked = maskEmailAddress(cleanRecipient);
  if (!cleanRecipient) {
    return {
      provider: 'resend',
      status: 'skipped_unconfigured',
      emailSentAt: null,
      providerMessageId: null,
      recipientMasked: recipientMasked || null,
      errorCode: 'INVALID_RECIPIENT',
      attempts: 0,
    };
  }

  const apiKey = String(
    config.apiKey !== undefined ? config.apiKey : process.env.RESEND_API_KEY || ''
  ).trim();
  const fromAddress = String(
    config.fromAddress !== undefined ? config.fromAddress : process.env.EMAIL_FROM_ADDRESS || ''
  ).trim();

  if (!apiKey || !fromAddress) {
    return {
      provider: 'resend',
      status: 'skipped_unconfigured',
      emailSentAt: null,
      providerMessageId: null,
      recipientMasked,
      errorCode: 'EMAIL_CONFIG_MISSING',
      attempts: 0,
    };
  }

  const fetchFn = config.fetchImpl || fetchWithTimeout;
  const endpoint = String(config.resendApiUrl || 'https://api.resend.com/emails');

  let res;
  try {
    res = await fetchFn(
      endpoint,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromAddress,
          to: [cleanRecipient],
          subject: String(subject || '').trim(),
          html: String(html || ''),
          text: String(text || ''),
          ...(Array.isArray(tags) && tags.length > 0 ? { tags } : {}),
        }),
      },
      4500
    );
  } catch (err) {
    const isAbort = err && (err.name === 'AbortError' || err.name === 'TimeoutError');
    return {
      provider: 'resend',
      status: 'failed',
      emailSentAt: null,
      providerMessageId: null,
      recipientMasked,
      errorCode: isAbort ? 'RESEND_TIMEOUT' : 'RESEND_NETWORK_ERROR',
      attempts: 1,
    };
  }

  if (!res || !res.ok) {
    const httpCode = Number(res?.status || 0);
    return {
      provider: 'resend',
      status: 'failed',
      emailSentAt: null,
      providerMessageId: null,
      recipientMasked,
      errorCode: httpCode > 0 ? `RESEND_HTTP_${httpCode}` : 'RESEND_HTTP_ERROR',
      attempts: 1,
    };
  }

  const data = await res.json().catch(() => ({}));
  return {
    provider: 'resend',
    status: 'sent',
    emailSentAt: new Date().toISOString(),
    providerMessageId: data && typeof data.id === 'string' ? data.id : null,
    recipientMasked,
    errorCode: null,
    attempts: 1,
  };
}

export async function sendLicenseActivationEmail({
  toEmail,
  customerName,
  planId,
  licenseCode,
  refId,
  environment = 'production',
  config = {},
}) {
  const isMitra = planId === 'reseller_one_time';
  const planTitle = isMitra ? 'AsesMerdeka Mitra' : 'AsesMerdeka Personal';
  const validitySummary = isMitra
    ? 'Bayar sekali tanpa perpanjangan keanggotaan mitra (termasuk lisensi pribadi maks. 2 perangkat).'
    : 'Masa aktif 365 hari sejak aktivasi pertama berhasil (maks. 2 perangkat pribadi).';
  const greetingName = String(customerName || '').trim() || 'Bapak/Ibu';
  const appUrl = getSafePublicAppUrl(config);
  const envBadge = environment === 'staging' ? '[STAGING] ' : '';

  const subject = `${envBadge}Kode Lisensi ${planTitle} Anda (Pesanan ${refId})`;

  const text = [
    `Halo ${greetingName},`,
    '',
    `Terima kasih telah membeli ${planTitle} melalui Lynk.id.`,
    `Nomor Pesanan (Ref ID): ${refId}`,
    `Kode Lisensi Anda: ${licenseCode}`,
    `Ketentuan Paket: ${validitySummary}`,
    '',
    'Cara Aktivasi:',
    `1. Buka ${appUrl}`,
    '2. Klik menu "Lisensi" pada aplikasi AsesMerdeka.',
    '3. Masukkan kode lisensi di atas, lalu klik "Aktivasi & Sinkronkan".',
    '',
    'Simpan email ini sebagai bukti pembelian resmi Anda. Jangan membagikan kode lisensi ke pihak lain karena kuota perangkat terkunci otomatis.',
    '',
    'Salam hormat,',
    'Tim AsesMerdeka',
  ].join('\n');

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #0f172a; max-width: 560px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 12px;">
      <h2 style="margin: 0 0 8px; color: #1d4ed8;">${escapeHtml(envBadge)}Aktivasi ${escapeHtml(planTitle)}</h2>
      <p style="margin: 0 0 14px; font-size: 14px; line-height: 1.55;">
        Halo <strong>${escapeHtml(greetingName)}</strong>,<br/>
        Terima kasih atas pembelian Anda melalui Lynk.id. Berikut kode lisensi resmi Anda:
      </p>
      <div style="background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 10px; padding: 14px 16px; margin-bottom: 16px;">
        <div style="font-size: 11px; font-weight: 700; color: #475569; margin-bottom: 4px;">NOMOR PESANAN (REF ID)</div>
        <div style="font-family: monospace; font-size: 13px; color: #0f172a; margin-bottom: 10px;">${escapeHtml(refId)}</div>
        <div style="font-size: 11px; font-weight: 700; color: #475569; margin-bottom: 4px;">KODE LISENSI ANDA</div>
        <div style="font-family: monospace; font-size: 15px; font-weight: 800; color: #1d4ed8; word-break: break-all;">${escapeHtml(licenseCode)}</div>
      </div>
      <p style="margin: 0 0 12px; font-size: 13px; color: #334155;"><strong>Ketentuan:</strong> ${escapeHtml(validitySummary)}</p>
      <ol style="margin: 0 0 16px; padding-left: 20px; font-size: 13px; color: #334155; line-height: 1.6;">
        <li>Buka <a href="${escapeHtml(appUrl)}" style="color: #1d4ed8; font-weight: 600;">${escapeHtml(appUrl)}</a></li>
        <li>Klik tombol <strong>Lisensi</strong> pada aplikasi AsesMerdeka.</li>
        <li>Tempel kode lisensi di atas, lalu tekan <strong>Aktivasi &amp; Sinkronkan</strong>.</li>
      </ol>
      <p style="margin: 0; font-size: 12px; color: #64748b; line-height: 1.5;">
        Simpan email ini sebagai bukti pembelian resmi. Demi keamanan, kode lisensi hanya dapat digunakan pada batas perangkat yang tertera pada paket Anda.
      </p>
    </div>
  `.trim();

  return await sendResendEmail({
    toEmail,
    subject,
    html,
    text,
    tags: [
      { name: 'category', value: 'license_activation' },
      { name: 'plan', value: isMitra ? 'mitra' : 'personal' },
    ],
    config,
  });
}

export async function sendClaimOtpEmail({
  toEmail,
  customerName,
  otpCode,
  refId,
  expiresMinutes = 10,
  config = {},
}) {
  const greetingName = String(customerName || '').trim() || 'Bapak/Ibu';
  const subject = `Kode OTP Klaim Lisensi AsesMerdeka (Pesanan ${refId})`;

  const text = [
    `Halo ${greetingName},`,
    '',
    `Anda meminta kode verifikasi untuk mengambil kembali kode lisensi pesanan Lynk.id: ${refId}`,
    `Kode OTP 6 digit Anda: ${otpCode}`,
    `Berlaku selama ${expiresMinutes} menit dan hanya dapat digunakan satu kali.`,
    '',
    'Jika Anda tidak meminta kode ini, abaikan email ini. Jangan pernah membagikan kode OTP kepada siapa pun.',
    '',
    'Tim AsesMerdeka',
  ].join('\n');

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #0f172a; max-width: 520px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 12px;">
      <h2 style="margin: 0 0 8px; color: #1d4ed8;">Verifikasi Klaim Lisensi</h2>
      <p style="margin: 0 0 12px; font-size: 14px; line-height: 1.55;">
        Halo <strong>${escapeHtml(greetingName)}</strong>,<br/>
        Masukkan kode OTP berikut untuk mengambil kode lisensi pesanan <strong>${escapeHtml(refId)}</strong>:
      </p>
      <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 10px; padding: 14px; text-align: center; margin-bottom: 14px;">
        <span style="font-family: monospace; font-size: 28px; font-weight: 900; letter-spacing: 6px; color: #1e40af;">${escapeHtml(otpCode)}</span>
      </div>
      <p style="margin: 0 0 10px; font-size: 12.5px; color: #334155;">
        Kode berlaku selama <strong>${escapeHtml(expiresMinutes)} menit</strong> dan hanya dapat dipakai <strong>1 kali</strong>.
      </p>
      <p style="margin: 0; font-size: 12px; color: #64748b;">
        Jika Anda tidak melakukan permintaan ini, abaikan email ini dan jangan bagikan kode OTP kepada siapa pun.
      </p>
    </div>
  `.trim();

  return await sendResendEmail({
    toEmail,
    subject,
    html,
    text,
    tags: [{ name: 'category', value: 'claim_otp' }],
    config,
  });
}
