import {
  activateLicense,
  deductQuota,
  getUserQuota,
  refundQuota,
  isLicensed,
  isLocallyRevokedLicense,
  isLegacyRevokedCode,
  normalizeLicenseCodeInput,
} from './licenseManager';
import type {
  LicenseEntitlementType,
  LicenseTier,
  ResellerStatus,
  UserQuota,
} from '../types/assessment';

export { deductQuota, refundQuota };

export function getQuotaRemaining(): number {
  const quota = getUserQuota();
  if (isLicensed(quota.tier)) return Infinity;
  return quota.remainingCredits;
}

export type ActivePlanId = 'regular_annual' | 'reseller_one_time';
export type LegacyPlanId = 'pro_individu' | 'pro_sekolah' | 'pro_ai' | 'sekolah_pro';
export type OneTimePlanId = ActivePlanId;

export type PaymentMethodId =
  | 'qris'
  | 'va_bri'
  | 'va_mandiri'
  | 'va_bca'
  | 'va_bni'
  | 'ewallet_dana_gopay';

export interface OneTimePlan {
  id: ActivePlanId;
  sku: ActivePlanId;
  name: string;
  label: string;
  badge: string;
  price: number;
  priceFormatted: string;
  originalPrice?: number;
  originalPriceFormatted?: string;
  billingSummary: string;
  validityDays: number | null;
  renewalRequired: boolean;
  resellerRights: boolean;
  monthlyFee: number;
  perCustomerFee: number;
  customerLimit: number | null;
  pricingAuthority: 'PLATFORM' | 'RESELLER';
  subtitle: string;
  targetAudience: string;
  features: string[];
  clarificationNote?: string;
  paymentLinkEnv?: string;
  isComingSoon?: boolean;
}

export interface ArchivedLegacyPlan {
  id: LegacyPlanId;
  name: string;
  price: number;
  priceFormatted: string;
  retired: true;
}

export interface PaymentMethodOption {
  id: PaymentMethodId;
  name: string;
  category: 'QRIS Instan' | 'Virtual Account Bank' | 'E-Wallet';
  description: string;
  feeText: string;
  vaPrefix?: string;
}

export interface PaymentInvoiceSession {
  invoiceId: string;
  planId: ActivePlanId | LegacyPlanId;
  planName: string;
  methodId: PaymentMethodId;
  methodName: string;
  buyerName: string;
  buyerEmail: string;
  deviceId: string;
  baseAmount: number;
  uniqueCode: number;
  totalAmount: number;
  virtualAccountNumber?: string;
  qrisPayload?: string;
  createdAt: string;
  expiresAt: string;
  externalCheckoutUrl?: string;
  status?: 'pending_payment' | 'paid' | 'payment_failed' | 'expired';
  transactionId?: string;
}

const STORAGE_KEY_PAYMENT_TX_BINDINGS = 'asesmerdeka_payment_tx_bindings_v1';

interface ServerVerifiedTxRecord {
  transactionId?: string;
  licenseCode?: string;
  planId?: string;
  planType?: string;
  tier?: string;
  entitlementType?: string;
  resellerRights?: boolean;
  resellerId?: string;
  resellerStatus?: 'active' | 'suspended';
  resellerOwnerId?: string;
  expiresAt?: string | null;
  amount?: number;
  invoiceId?: string | null;
  orderId?: string | null;
  deviceId?: string | null;
  customerEmail?: string | null;
  status?: string;
  verifiedBy?: string;
}

const createdInvoiceRegistry = new Map<string, PaymentInvoiceSession>();
const serverVerifiedTxCache = new Map<string, ServerVerifiedTxRecord>();

export function clearPaymentGatewayClientCaches(): void {
  createdInvoiceRegistry.clear();
  serverVerifiedTxCache.clear();
}

function getServerPaymentAuthority(): {
  verifiedTransactions?: Map<string, ServerVerifiedTxRecord>;
  paymentOrders?: Map<string, Partial<PaymentInvoiceSession>>;
} | null {
  try {
    const auth = (globalThis as unknown as { __ASESMERDEKA_SERVER_PAYMENT_AUTHORITY__?: unknown })
      .__ASESMERDEKA_SERVER_PAYMENT_AUTHORITY__;
    return auth && typeof auth === 'object'
      ? (auth as {
          verifiedTransactions?: Map<string, ServerVerifiedTxRecord>;
          paymentOrders?: Map<string, Partial<PaymentInvoiceSession>>;
        })
      : null;
  } catch {
    return null;
  }
}

function getServerAuthorityOrder(invoiceId: string): Partial<PaymentInvoiceSession> | null {
  const cleanInv = String(invoiceId || '').trim().toUpperCase();
  if (!cleanInv) return null;
  const auth = getServerPaymentAuthority();
  if (!auth?.paymentOrders) return null;
  return (
    auth.paymentOrders.get(`asesmerdeka:mayar:order:v1:${cleanInv}`) ||
    auth.paymentOrders.get(cleanInv) ||
    null
  );
}

function getServerVerifiedTransaction(txId: string): ServerVerifiedTxRecord | null {
  const cleanTx = String(txId || '').trim().toUpperCase();
  if (!cleanTx) return null;
  const cached = serverVerifiedTxCache.get(cleanTx);
  if (cached && cached.status === 'paid' && Boolean(cached.verifiedBy)) {
    return cached;
  }
  const auth = getServerPaymentAuthority();
  if (!auth?.verifiedTransactions) return null;
  const candidate =
    auth.verifiedTransactions.get(`asesmerdeka:mayar:tx:v1:${cleanTx}`) ||
    auth.verifiedTransactions.get(cleanTx) ||
    null;
  if (candidate && candidate.status === 'paid' && Boolean(candidate.verifiedBy)) {
    return candidate;
  }
  return null;
}

/**
 * @deprecated Integrasi payment link Mayar telah dipensiunkan permanen. Selalu mengembalikan string kosong.
 */
export function getMayarPaymentLink(_planId: OneTimePlanId | LegacyPlanId | string): string {
  return '';
}

/**
 * @deprecated Integrasi payment link Mayar telah dipensiunkan permanen. Operasi ini tidak lagi menyimpan tautan Mayar.
 */
export function saveMayarPaymentLinks(_individuUrl: string, _sekolahUrl: string): void {
  // Mayar decommissioned (no-op)
}

export const ONE_TIME_PLANS: Record<ActivePlanId, OneTimePlan> = {
  regular_annual: {
    id: 'regular_annual',
    sku: 'regular_annual',
    name: 'AsesMerdeka Personal',
    label: 'Lisensi Pribadi Guru',
    badge: 'Lisensi Pribadi Guru',
    price: 149000,
    priceFormatted: 'Rp149.000',
    billingSummary: '12 Bulan (365 Hari)',
    validityDays: 365,
    renewalRequired: true,
    resellerRights: false,
    monthlyFee: 0,
    perCustomerFee: 0,
    customerLimit: null,
    pricingAuthority: 'PLATFORM',
    subtitle:
      'Akses penuh penyusunan perangkat ajar, asesmen AI, dan ekspor dokumen resmi untuk 1 guru selama 365 hari.',
    targetAudience: '1 guru • Maksimal 2 perangkat pribadi (Laptop & HP)',
    features: [
      'Generator AI & kurasi Soal Evaluasi, Kisi-kisi, Modul Ajar, LKPD, dan Rangkuman',
      'Ekspor resmi Word (.docx) & Bundel Supervisi (.zip) tanpa watermark',
      'Sinkronisasi Cloud antar 2 perangkat pribadi & Backup data (.json)',
      'Bantuan Admin resmi, pembaruan pemeliharaan aplikasi, dan masa aktif 365 hari sejak aktivasi pertama',
    ],
    paymentLinkEnv: '',
  },
  reseller_one_time: {
    id: 'reseller_one_time',
    sku: 'reseller_one_time',
    name: 'AsesMerdeka Mitra',
    label: 'Program Mitra',
    badge: 'Program Mitra',
    price: 999000,
    priceFormatted: 'Rp999.000',
    billingSummary: 'Sekali Bayar • Tanpa Iuran Bulanan',
    validityDays: null,
    renewalRequired: false,
    resellerRights: true,
    monthlyFee: 0,
    perCustomerFee: 0,
    customerLimit: null,
    pricingAuthority: 'RESELLER',
    subtitle:
      'Keanggotaan mitra distribusi mandiri disertai akses aplikasi pribadi penuh. Bayar sekali untuk melayani kebutuhan sekolah dan rekan guru.',
    targetAudience: 'Untuk pendidik atau pengelola distribusi mandiri',
    features: [
      'Sekali bayar Rp999.000 — tanpa perpanjangan keanggotaan mitra dan tanpa iuran bulanan',
      'Sudah termasuk lisensi penggunaan aplikasi pribadi penuh (maks. 2 perangkat)',
      'Tanpa biaya tambahan per penerbitan akses pelanggan dan tanpa batas kuota pelanggan',
      'Kebebasan penuh menentukan harga jual serta mengelola perpanjangan pelanggan (masa aktif pelanggan 365 hari)',
      'Dukungan bantuan Admin untuk penerbitan akses pelanggan dan pemeliharaan aplikasi',
    ],
    clarificationNote:
      'Catatan: Biaya Rp999.000 adalah aktivasi hak kemitraan satu kali (bukan deposit atau saldo pembelian lisensi pelanggan).',
    paymentLinkEnv: '',
  },
};

export const LEGACY_ARCHIVED_PLANS: Record<LegacyPlanId, ArchivedLegacyPlan> = {
  pro_individu: {
    id: 'pro_individu',
    name: 'Lisensi Guru Mandiri (Arsip)',
    price: 99000,
    priceFormatted: 'Rp 99.000',
    retired: true,
  },
  pro_sekolah: {
    id: 'pro_sekolah',
    name: 'Lisensi Kolektif Sekolah (Arsip)',
    price: 749000,
    priceFormatted: 'Rp 749.000',
    retired: true,
  },
  pro_ai: {
    id: 'pro_ai',
    name: 'Lisensi Guru Mandiri PRO (Arsip)',
    price: 199000,
    priceFormatted: 'Rp 199.000',
    retired: true,
  },
  sekolah_pro: {
    id: 'sekolah_pro',
    name: 'Lisensi Kolektif Sekolah PRO (Arsip)',
    price: 1499000,
    priceFormatted: 'Rp 1.499.000',
    retired: true,
  },
};

export const PUBLIC_VISIBLE_PLAN_IDS: ActivePlanId[] = ['regular_annual', 'reseller_one_time'];
export const RETIRED_LEGACY_PLAN_IDS: LegacyPlanId[] = [
  'pro_individu',
  'pro_sekolah',
  'pro_ai',
  'sekolah_pro',
];
export const HIDDEN_AI_PRO_PLAN_IDS: LegacyPlanId[] = [];

// Sumber tunggal konfigurasi Email Admin resmi AsesMerdeka
const DEFAULT_ADMIN_SUPPORT_EMAIL = 'bantuan@efnef.com';

/**
 * Menormalkan alamat email bantuan Admin resmi. Mengembalikan string kosong bila tidak valid.
 */
export function normalizeSupportEmail(raw: string): string {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean || /\s/.test(clean)) return '';
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) ? clean : '';
}

/**
 * Mengambil alamat email Admin resmi dari konfigurasi tunggal terpusat (atau env VITE_ADMIN_SUPPORT_EMAIL).
 */
export function getAdminSupportEmail(overrideRaw?: string): string {
  const raw =
    overrideRaw !== undefined
      ? overrideRaw
      : (import.meta as any).env?.VITE_ADMIN_SUPPORT_EMAIL ?? DEFAULT_ADMIN_SUPPORT_EMAIL;
  return normalizeSupportEmail(String(raw || ''));
}

/**
 * Menyusun subjek email pembelian/bantuan sesuai paket pilihan.
 */
export function buildEmailPurchaseSubject(planId: OneTimePlanId): string {
  const plan = ONE_TIME_PLANS[planId];
  if (!plan) {
    throw new Error(`LEGACY_PLAN_RETIRED: Paket '${String(planId)}' sudah tidak tersedia.`);
  }
  return plan.id === 'reseller_one_time'
    ? `Pendaftaran & Bantuan ${plan.name}`
    : `Pemesanan & Bantuan ${plan.name}`;
}

/**
 * Menyusun isi draf email resmi (masih dapat dibaca/diubah pengguna sebelum dikirim) sesuai paket pilihan.
 */
export function buildEmailPurchaseMessage(planId: OneTimePlanId): string {
  const plan = ONE_TIME_PLANS[planId];
  if (!plan) {
    throw new Error(`LEGACY_PLAN_RETIRED: Paket '${String(planId)}' sudah tidak tersedia.`);
  }

  if (plan.id === 'reseller_one_time') {
    return [
      "Assalamu'alaikum Admin AsesMerdeka,",
      '',
      'Saya berminat mendaftar Program Mitra berikut:',
      `- Paket: ${plan.name} (Sekali Bayar)`,
      `- Biaya Pendaftaran: ${plan.priceFormatted}`,
      '',
      'Saya memahami biaya ini merupakan aktivasi keanggotaan mitra satu kali (bukan deposit atau saldo pembelian lisensi pelanggan). Mohon informasi proses pembayaran atau bantuan aktivasi akun mitra.',
      '',
      'Terima kasih.',
    ].join('\n');
  }

  return [
    "Assalamu'alaikum Admin AsesMerdeka,",
    '',
    'Saya ingin memesan atau berkonsultasi mengenai lisensi berikut:',
    `- Paket: ${plan.name} (12 Bulan / 365 Hari)`,
    `- Harga: ${plan.priceFormatted}`,
    '',
    'Mohon informasi langkah pembayaran atau bantuan aktivasi kode lisensinya.',
    '',
    'Terima kasih.',
  ].join('\n');
}

/**
 * Membangun tautan mailto resmi menuju email Admin untuk paket tertentu.
 */
export function buildAdminEmailSupportUrl(planId: OneTimePlanId, overrideEmail?: string): string {
  const email = getAdminSupportEmail(overrideEmail);
  if (!email || !ONE_TIME_PLANS[planId]) return '';
  const subject = buildEmailPurchaseSubject(planId);
  const body = buildEmailPurchaseMessage(planId);
  return `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/**
 * Membangun tautan mailto umum menuju email resmi bantuan AsesMerdeka.
 */
export function buildGeneralAdminEmailUrl(
  subject = 'Bantuan AsesMerdeka',
  overrideEmail?: string
): string {
  const email = getAdminSupportEmail(overrideEmail);
  if (!email) return '';
  return `mailto:${email}?subject=${encodeURIComponent(subject)}`;
}

// @deprecated Kanal WhatsApp Admin digantikan oleh Lynk.id & email resmi bantuan@efnef.com.
const DEFAULT_ADMIN_WHATSAPP_NUMBER = '6282114625243';

/**
 * @deprecated Gunakan normalizeSupportEmail untuk kanal bantuan email resmi.
 */
export function normalizeWhatsAppNumber(raw: string): string {
  let digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('08')) {
    digits = `62${digits.slice(1)}`;
  } else if (digits.startsWith('8')) {
    digits = `62${digits}`;
  }
  return /^628\d{7,13}$/.test(digits) ? digits : '';
}

/**
 * @deprecated Gunakan getAdminSupportEmail untuk kanal bantuan email resmi.
 */
export function getAdminWhatsAppNumber(overrideRaw?: string): string {
  const raw =
    overrideRaw !== undefined
      ? overrideRaw
      : (import.meta as any).env?.VITE_ADMIN_WHATSAPP_NUMBER ?? DEFAULT_ADMIN_WHATSAPP_NUMBER;
  return normalizeWhatsAppNumber(String(raw || ''));
}

/**
 * @deprecated Gunakan buildEmailPurchaseMessage untuk kanal bantuan email resmi.
 */
export function buildWhatsAppPurchaseMessage(planId: OneTimePlanId): string {
  const plan = ONE_TIME_PLANS[planId];
  if (!plan) {
    throw new Error(`LEGACY_PLAN_RETIRED: Paket '${String(planId)}' sudah tidak tersedia.`);
  }

  if (plan.id === 'reseller_one_time') {
    return [
      "Assalamu'alaikum Admin AsesMerdeka.",
      '',
      'Saya berminat mendaftar Program Mitra berikut:',
      `- Paket: ${plan.name} (Sekali Bayar)`,
      `- Biaya Pendaftaran: ${plan.priceFormatted}`,
      '',
      'Saya memahami biaya ini merupakan aktivasi keanggotaan mitra satu kali (bukan deposit atau saldo pembelian lisensi pelanggan). Mohon informasi proses pembayaran dan aktivasi akun mitra. Terima kasih.',
    ].join('\n');
  }

  return [
    "Assalamu'alaikum Admin AsesMerdeka.",
    '',
    'Saya ingin memesan lisensi berikut:',
    `- Paket: ${plan.name} (12 Bulan / 365 Hari)`,
    `- Harga: ${plan.priceFormatted}`,
    '',
    'Mohon informasi langkah pembayaran dan kode aktivasinya. Terima kasih.',
  ].join('\n');
}

/**
 * Membangun URL WhatsApp wa.me resmi dengan query pesan terenkode.
 * Mengembalikan string kosong apabila nomor Admin belum tersedia/tidak valid atau paket tidak aktif.
 */
export function buildAdminWhatsAppPurchaseUrl(
  planId: OneTimePlanId,
  overrideNumber?: string
): string {
  const adminNumber = getAdminWhatsAppNumber(overrideNumber);
  if (!adminNumber || !ONE_TIME_PLANS[planId]) return '';
  const text = buildWhatsAppPurchaseMessage(planId);
  return `https://wa.me/${adminNumber}?text=${encodeURIComponent(text)}`;
}

export const PAYMENT_METHODS: PaymentMethodOption[] = [
  {
    id: 'qris',
    name: 'QRIS Instan (Semua Bank & E-Wallet)',
    category: 'QRIS Instan',
    description: 'Scan dari BRImo, Livin Mandiri, BCA Mobile, BNI, GoPay, DANA, OVO, atau ShopeePay',
    feeText: 'Bebas Biaya Admin • Aktivasi Otomatis Detik Itu Juga',
  },
  {
    id: 'va_bri',
    name: 'BRI Virtual Account (BRIVA)',
    category: 'Virtual Account Bank',
    description: 'Bayar otomatis melalui BRImo, ATM BRI, atau Internet Banking BRI',
    feeText: 'Verifikasi Otomatis 24 Jam',
    vaPrefix: '88810',
  },
  {
    id: 'va_mandiri',
    name: 'Mandiri Virtual Account (Livin)',
    category: 'Virtual Account Bank',
    description: 'Bayar otomatis melalui aplikasi Livin by Mandiri atau ATM Mandiri',
    feeText: 'Verifikasi Otomatis 24 Jam',
    vaPrefix: '89022',
  },
  {
    id: 'va_bca',
    name: 'BCA Virtual Account',
    category: 'Virtual Account Bank',
    description: 'Bayar otomatis melalui myBCA, BCA Mobile, atau KlikBCA',
    feeText: 'Verifikasi Otomatis 24 Jam',
    vaPrefix: '39015',
  },
  {
    id: 'va_bni',
    name: 'BNI Virtual Account',
    category: 'Virtual Account Bank',
    description: 'Bayar otomatis melalui Wondr by BNI, BNI Mobile, atau ATM BNI',
    feeText: 'Verifikasi Otomatis 24 Jam',
    vaPrefix: '82410',
  },
];

export function formatRupiah(amount: number): string {
  return 'Rp ' + amount.toLocaleString('id-ID');
}

function deterministicDigitsFromDevice(deviceId: string, length: number): string {
  let acc = 2166136261;
  for (let i = 0; i < deviceId.length; i++) {
    acc ^= deviceId.charCodeAt(i);
    acc = Math.imul(acc, 16777619);
  }
  const positive = Math.abs(acc);
  return String(positive).padStart(length, '4').slice(0, length);
}

export function resolvePlanMetadata(planId: string): {
  id: ActivePlanId | LegacyPlanId;
  name: string;
  price: number;
  retired: boolean;
} | null {
  if (planId in ONE_TIME_PLANS) {
    const active = ONE_TIME_PLANS[planId as ActivePlanId];
    return { id: active.id, name: active.name, price: active.price, retired: false };
  }
  if (planId in LEGACY_ARCHIVED_PLANS) {
    const legacy = LEGACY_ARCHIVED_PLANS[planId as LegacyPlanId];
    return { id: legacy.id, name: legacy.name, price: legacy.price, retired: true };
  }
  return null;
}

export function createPaymentInvoiceSession(params: {
  planId: OneTimePlanId;
  methodId: PaymentMethodId;
  buyerName: string;
  buyerEmail: string;
  deviceId: string;
}): PaymentInvoiceSession {
  const plan = ONE_TIME_PLANS[params.planId];
  if (!plan) {
    const isLegacy = RETIRED_LEGACY_PLAN_IDS.includes(params.planId as LegacyPlanId);
    throw new Error(
      isLegacy
        ? `LEGACY_PLAN_RETIRED: Paket '${String(params.planId)}' sudah dipensiunkan dari penawaran publik.`
        : `INVALID_PLAN: Paket '${String(params.planId)}' tidak ditemukan.`
    );
  }
  const method = PAYMENT_METHODS.find((m) => m.id === params.methodId) || PAYMENT_METHODS[0];

  const devDigits = deterministicDigitsFromDevice(params.deviceId, 8);
  const uniqueCode = (Number(devDigits.slice(0, 3)) % 250) + 11;
  const totalAmount = method.id === 'qris' ? plan.price : plan.price + uniqueCode;

  const now = new Date();
  const exp = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const datePart = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const invoiceId = `INV-${datePart}-${devDigits.slice(0, 5)}`;

  const virtualAccountNumber = method.vaPrefix ? `${method.vaPrefix}${devDigits}` : undefined;
  const qrisPayload =
    method.id === 'qris'
      ? `00020101021226610016ID.CO.ASESMERDEKA.WWW011893600914${devDigits}0215${invoiceId}520458125303360540${totalAmount}5802ID5918ASESMERDEKA STUDIO6007JAKARTA6304A1B2`
      : undefined;

  const createdSession: PaymentInvoiceSession = {
    invoiceId,
    planId: plan.id,
    planName: plan.name,
    methodId: method.id,
    methodName: method.name,
    buyerName: params.buyerName.trim() || 'Bapak/Ibu Guru',
    buyerEmail: params.buyerEmail.trim() || 'guru@sekolah.sch.id',
    deviceId: params.deviceId,
    baseAmount: plan.price,
    uniqueCode: method.id === 'qris' ? 0 : uniqueCode,
    totalAmount,
    virtualAccountNumber,
    qrisPayload,
    createdAt: now.toLocaleString('id-ID'),
    expiresAt: exp.toLocaleString('id-ID'),
    externalCheckoutUrl: undefined,
    status: 'pending_payment',
  };

  createdInvoiceRegistry.set(invoiceId.toUpperCase(), { ...createdSession });

  return createdSession;
}

function getTxBindings(): Record<string, { licenseCode: string; amount: number; processedAt: string }> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PAYMENT_TX_BINDINGS);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveTxBinding(txId: string, licenseCode: string, amount: number): void {
  try {
    const map = getTxBindings();
    map[txId.trim().toUpperCase()] = {
      licenseCode: normalizeLicenseCodeInput(licenseCode),
      amount,
      processedAt: new Date().toISOString(),
    };
    localStorage.setItem(STORAGE_KEY_PAYMENT_TX_BINDINGS, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function applyPaymentGatewayCallback(
  session: PaymentInvoiceSession,
  callback: {
    status: 'paid' | 'settled' | 'pending' | 'failed' | 'cancelled' | 'expired';
    transactionId?: string;
    paidAmount?: number;
    licenseCode?: string;
    teacherPin?: string;
  }
): {
  ok: boolean;
  session: PaymentInvoiceSession;
  activated: boolean;
  idempotentReplay?: boolean;
  reason?: string;
  message: string;
  quota: UserQuota;
} {
  const status = String(callback.status || '').toLowerCase();
  if (status === 'pending') {
    return {
      ok: false,
      activated: false,
      reason: 'PAYMENT_PENDING',
      session: { ...session, status: 'pending_payment' },
      message: 'Pembayaran masih pending. Lisensi belum diaktifkan sebelum pelunasan terkonfirmasi oleh server.',
      quota: getUserQuota(),
    };
  }

  if (status === 'failed' || status === 'cancelled' || status === 'expired') {
    const nextStatus = status === 'expired' ? 'expired' : 'payment_failed';
    return {
      ok: false,
      activated: false,
      reason: status === 'expired' ? 'PAYMENT_EXPIRED' : 'PAYMENT_FAILED',
      session: { ...session, status: nextStatus },
      message: `Pembayaran ${status === 'expired' ? 'kedaluwarsa' : 'gagal / dibatalkan'}. Lisensi tidak diaktifkan.`,
      quota: getUserQuota(),
    };
  }

  // Zero-Trust Browser Check: Validasi pesanan & catatan transaksi otoritatif dari server pembayaran AsesMerdeka
  const canonicalPlan = resolvePlanMetadata(session.planId);
  const originalOrder =
    createdInvoiceRegistry.get(String(session.invoiceId || '').trim().toUpperCase()) ||
    getServerAuthorityOrder(session.invoiceId);

  if (
    !canonicalPlan ||
    session.baseAmount !== canonicalPlan.price ||
    (originalOrder &&
      (originalOrder.planId !== session.planId ||
        originalOrder.baseAmount !== session.baseAmount ||
        (originalOrder.deviceId &&
          session.deviceId &&
          String(originalOrder.deviceId).trim().toUpperCase() !==
            String(session.deviceId).trim().toUpperCase())))
  ) {
    return {
      ok: false,
      activated: false,
      reason: 'PLAN_TAMPERED',
      session: { ...session, status: 'pending_payment' },
      message: 'Data paket atau sesi invoice telah dimanipulasi di browser.',
      quota: getUserQuota(),
    };
  }

  const txId = String(callback.transactionId || '').trim().toUpperCase();
  const serverTx = txId ? getServerVerifiedTransaction(txId) : null;
  if (!txId || !serverTx || serverTx.status !== 'paid') {
    return {
      ok: false,
      activated: false,
      reason: 'UNVERIFIED_PAYMENT_TRANSACTION',
      session: { ...session, status: 'pending_payment' },
      message: 'Transaksi belum terverifikasi oleh server pembayaran AsesMerdeka. Status pembayaran dari browser ditolak.',
      quota: getUserQuota(),
    };
  }

  const canonicalMinAmount = canonicalPlan.price;
  if (
    callback.paidAmount !== undefined &&
    (Number(callback.paidAmount) < canonicalMinAmount ||
      Number(callback.paidAmount) !== Number(serverTx.amount))
  ) {
    return {
      ok: false,
      activated: false,
      reason: 'AMOUNT_MANIPULATED',
      session: { ...session, status: 'payment_failed' },
      message: 'Nominal pembayaran dari browser tidak sesuai dengan catatan transaksi server.',
      quota: getUserQuota(),
    };
  }

  if (Number(serverTx.amount) < canonicalMinAmount) {
    return {
      ok: false,
      activated: false,
      reason: 'AMOUNT_MISMATCH',
      session: { ...session, status: 'payment_failed' },
      message: `Nominal transaksi server (${serverTx.amount}) kurang dari harga paket (${canonicalMinAmount}).`,
      quota: getUserQuota(),
    };
  }

  const cleanCode = normalizeLicenseCodeInput(callback.licenseCode || serverTx.licenseCode || '');
  const expectReseller = session.planId === 'reseller_one_time';
  const txIsReseller =
    serverTx.planType === 'reseller' ||
    serverTx.planId === 'reseller_one_time' ||
    serverTx.resellerRights === true;
  const codeIsReseller =
    cleanCode.startsWith('ASM-RS26-') || cleanCode.startsWith('ASM-STG2-RS26-');

  const expectRegularAnnual = session.planId === 'regular_annual';
  const expectSchool = session.planId === 'pro_sekolah' || session.planId === 'sekolah_pro';
  const txIsSchool = serverTx.planType === 'sekolah' || serverTx.planType === 'sekolah_pro';
  const codeIsSchool =
    cleanCode.startsWith('ASM-SK26-') ||
    cleanCode.startsWith('ASM-SP26-') ||
    cleanCode.startsWith('ASM-STG2-SK26-') ||
    cleanCode.startsWith('ASM-STG2-SP26-');

  const planMismatch =
    expectReseller !== txIsReseller ||
    (cleanCode && expectReseller !== codeIsReseller) ||
    expectSchool !== txIsSchool ||
    (cleanCode && expectSchool !== codeIsSchool) ||
    (expectRegularAnnual && (txIsReseller || txIsSchool || codeIsReseller || codeIsSchool));

  if (planMismatch) {
    return {
      ok: false,
      activated: false,
      reason: 'PRODUCT_PLAN_MISMATCH',
      session: { ...session, status: 'payment_failed' },
      message: 'Jenis paket pada invoice tidak sesuai dengan transaksi server.',
      quota: getUserQuota(),
    };
  }

  if (
    serverTx.licenseCode &&
    cleanCode &&
    normalizeLicenseCodeInput(serverTx.licenseCode) !== cleanCode
  ) {
    return {
      ok: false,
      activated: false,
      reason: 'TRANSACTION_ALREADY_BOUND',
      session: { ...session, status: 'pending_payment' },
      message: 'ID transaksi sudah terikat pada kode lisensi lain.',
      quota: getUserQuota(),
    };
  }

  const txInvoice = String(serverTx.invoiceId || '').trim().toUpperCase();
  const sessInvoice = String(session.invoiceId || '').trim().toUpperCase();
  const txDevice = String(serverTx.deviceId || '').trim().toUpperCase();
  const sessDevice = String(session.deviceId || '').trim().toUpperCase();
  const txEmail = String(serverTx.customerEmail || '').trim().toLowerCase();
  const sessEmail = String(session.buyerEmail || '').trim().toLowerCase();
  if (
    (txInvoice && sessInvoice && txInvoice !== sessInvoice) ||
    (txDevice && sessDevice && txDevice !== sessDevice) ||
    (txEmail && sessEmail && txEmail !== sessEmail)
  ) {
    return {
      ok: false,
      activated: false,
      reason: 'TRANSACTION_OWNERSHIP_MISMATCH',
      session: { ...session, status: 'pending_payment' },
      message: 'Transaksi ini terdaftar untuk pengguna atau perangkat lain.',
      quota: getUserQuota(),
    };
  }

  if (!cleanCode) {
    return {
      ok: false,
      activated: false,
      reason: 'AWAITING_LICENSE_CODE',
      session: { ...session, status: 'paid', transactionId: txId },
      message: 'Pembayaran lunas terverifikasi server, menunggu kode lisensi resmi.',
      quota: getUserQuota(),
    };
  }

  const resolvedExpiresAt =
    serverTx.expiresAt !== undefined
      ? serverTx.expiresAt
      : expectRegularAnnual
      ? new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString()
      : null;

  const verify = verifyGatewayReceiptCode(cleanCode, {
    transactionId: txId,
    paidAmount: Number(serverTx.amount),
    expectedMinAmount: canonicalMinAmount,
    teacherPin: callback.teacherPin,
    expiresAt: resolvedExpiresAt,
    tier: serverTx.tier as LicenseTier | undefined,
    entitlementType: serverTx.entitlementType as LicenseEntitlementType | undefined,
    resellerRights: expectReseller ? Boolean(serverTx.resellerRights) : false,
    resellerId: expectReseller ? serverTx.resellerId : undefined,
    resellerStatus: expectReseller ? serverTx.resellerStatus : undefined,
    resellerOwnerId: serverTx.resellerOwnerId,
  });

  if (!verify.success) {
    return {
      ok: false,
      activated: false,
      session: { ...session, status: 'pending_payment' },
      message: verify.message,
      quota: verify.quota,
    };
  }

  return {
    ok: true,
    activated: true,
    idempotentReplay: verify.idempotentReplay,
    session: {
      ...session,
      status: 'paid',
      transactionId: txId,
    },
    message: verify.message,
    quota: verify.quota,
  };
}

export async function verifyPaymentOrderStatusOnline(
  session: PaymentInvoiceSession,
  options?: {
    transactionId?: string;
    licenseCode?: string;
    teacherPin?: string;
  }
): Promise<{
  ok: boolean;
  session: PaymentInvoiceSession;
  activated: boolean;
  idempotentReplay?: boolean;
  reason?: string;
  message: string;
  quota: UserQuota;
}> {
  try {
    const res = await fetch('/api/activate-license', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'verify_payment_order',
        invoiceId: session.invoiceId,
        transactionId: options?.transactionId || session.transactionId || '',
        deviceId: session.deviceId,
        buyerEmail: session.buyerEmail,
        planId: session.planId,
        licenseCode: options?.licenseCode || '',
      }),
    });

    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.verified || data?.status !== 'paid') {
      const staleTxId = String(options?.transactionId || session.transactionId || '')
        .trim()
        .toUpperCase();
      if (staleTxId) {
        serverVerifiedTxCache.delete(staleTxId);
      }
      return {
        ok: false,
        activated: false,
        reason: data?.reason || 'UNVERIFIED_PAYMENT_TRANSACTION',
        session: {
          ...session,
          status:
            data?.status === 'payment_failed' || data?.status === 'expired'
              ? data.status
              : 'pending_payment',
        },
        message: data?.message || 'Pembayaran masih menunggu konfirmasi server pembayaran.',
        quota: getUserQuota(),
      };
    }

    const txId = String(data.transactionId || options?.transactionId || '').trim().toUpperCase();
    const resolvedPlanId = String(data.planId || session.planId);
    const canonicalPlan = resolvePlanMetadata(resolvedPlanId) || resolvePlanMetadata(session.planId);
    const resolvedOrderId = String(data.invoiceId || session.invoiceId || '').trim().toUpperCase();

    if (txId) {
      serverVerifiedTxCache.set(txId, {
        transactionId: txId,
        licenseCode: data.licenseCode || options?.licenseCode,
        planId: data.planId || session.planId,
        planType: data.planType,
        tier: data.tier,
        entitlementType: data.entitlementType,
        resellerRights: Boolean(data.resellerRights),
        resellerId: data.resellerId,
        resellerStatus: data.resellerStatus,
        resellerOwnerId: data.resellerOwnerId,
        expiresAt: data.expiresAt,
        amount: Number(data.amount),
        invoiceId: data.invoiceId || session.invoiceId,
        orderId: data.orderId || data.invoiceId || session.invoiceId,
        deviceId: session.deviceId,
        customerEmail: session.buyerEmail,
        status: 'paid',
        verifiedBy: data.authoritySource || 'server_verify_payment_order',
      });
    }

    if (resolvedOrderId && canonicalPlan) {
      createdInvoiceRegistry.set(resolvedOrderId, {
        ...session,
        planId: canonicalPlan.id,
        baseAmount: canonicalPlan.price,
        deviceId: session.deviceId,
        buyerEmail: session.buyerEmail,
      });
    }

    return applyPaymentGatewayCallback(session, {
      status: 'paid',
      transactionId: txId,
      paidAmount: Number(data.amount),
      licenseCode: data.licenseCode || options?.licenseCode,
      teacherPin: options?.teacherPin,
    });
  } catch {
    return {
      ok: false,
      activated: false,
      reason: 'NETWORK_UNREACHABLE',
      session: { ...session, status: 'pending_payment' },
      message: 'Gagal menghubungi server verifikasi pembayaran. Status tetap menunggu.',
      quota: getUserQuota(),
    };
  }
}

/**
 * Memverifikasi Kode Lisensi / Voucher yang diterima setelah pelunasan Invoice Payment Gateway.
 * Menolak aktivasi jika kode palsu, dicabut, nominal kurang, atau 1 transaksi dipakai ulang ke lisensi berbeda.
 */
export function verifyGatewayReceiptCode(
  receiptCode: string,
  options?: {
    transactionId?: string;
    paidAmount?: number;
    expectedMinAmount?: number;
    teacherPin?: string;
    expiresAt?: string | null;
    tier?: LicenseTier;
    entitlementType?: LicenseEntitlementType;
    resellerRights?: boolean;
    resellerId?: string;
    resellerStatus?: ResellerStatus;
    resellerOwnerId?: string;
  }
): {
  success: boolean;
  idempotentReplay?: boolean;
  message: string;
  quota: UserQuota;
} {
  const clean = normalizeLicenseCodeInput(receiptCode);
  if (!clean || isLegacyRevokedCode(clean) || isLocallyRevokedLicense(clean)) {
    return activateLicense('INVALID-EMPTY-RECEIPT');
  }

  if (
    typeof options?.paidAmount === 'number' &&
    typeof options?.expectedMinAmount === 'number' &&
    options.paidAmount < options.expectedMinAmount
  ) {
    return {
      success: false,
      message: `Nominal pembayaran (${options.paidAmount}) tidak mencukupi harga paket (${options.expectedMinAmount}).`,
      quota: getUserQuota(),
    };
  }

  const activateOpts = {
    teacherPin: options?.teacherPin,
    expiresAt: options?.expiresAt,
    tier: options?.tier,
    entitlementType: options?.entitlementType,
    resellerRights: options?.resellerRights,
    resellerId: options?.resellerId,
    resellerStatus: options?.resellerStatus,
    resellerOwnerId: options?.resellerOwnerId,
  };

  const txId = String(options?.transactionId || '').trim().toUpperCase();
  if (txId) {
    const existingBindings = getTxBindings();
    const prior = existingBindings[txId];
    if (prior) {
      if (prior.licenseCode !== clean) {
        return {
          success: false,
          message: `ID Transaksi ${txId} sudah terikat pada lisensi lain dan tidak dapat diklaim untuk lisensi berbeda.`,
          quota: getUserQuota(),
        };
      }
      const replayRes = activateLicense(clean, activateOpts);
      return {
        ...replayRes,
        idempotentReplay: true,
      };
    }
  }

  const act = activateLicense(clean, activateOpts);
  if (act.success && txId) {
    saveTxBinding(txId, clean, options?.paidAmount ?? 0);
  }
  return act;
}

/**
 * Mengambil URL checkout resmi Lynk.id untuk paket AsesMerdeka Personal / Mitra.
 * Hanya mengizinkan protokol HTTPS yang valid; mengembalikan string kosong jika belum dikonfigurasi atau tidak aman.
 */
export function getLynkCheckoutUrl(planId: ActivePlanId, overrideUrl?: string): string {
  const env = (import.meta as any)?.env || {};
  const raw =
    overrideUrl !== undefined
      ? overrideUrl
      : planId === 'reseller_one_time'
      ? env.VITE_LYNK_MITRA_CHECKOUT_URL
      : env.VITE_LYNK_PERSONAL_CHECKOUT_URL;
  const trimmed = String(raw || '').trim();
  if (!trimmed || /\s/.test(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || !parsed.hostname) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export async function requestLynkOrderClaimOtp(
  refId: string,
  email: string
): Promise<{
  ok: boolean;
  otpSent?: boolean;
  recipientMasked?: string;
  expiresInSeconds?: number;
  reason?: string;
  message: string;
}> {
  const cleanRef = String(refId || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanRef || !cleanEmail) {
    return {
      ok: false,
      reason: 'INVALID_CLAIM_INPUT',
      message: 'Nomor pesanan (Ref ID) dan email pembelian wajib diisi.',
    };
  }
  try {
    const res = await fetch('/api/activate-license', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'request_lynk_claim_otp',
        refId: cleanRef,
        email: cleanEmail,
      }),
    });
    const data = await res.json().catch(() => ({}));
    return {
      ok: Boolean(res.ok && data.ok),
      otpSent: Boolean(data.otpSent),
      recipientMasked: typeof data.recipientMasked === 'string' ? data.recipientMasked : undefined,
      expiresInSeconds: typeof data.expiresInSeconds === 'number' ? data.expiresInSeconds : undefined,
      reason: typeof data.reason === 'string' ? data.reason : undefined,
      message:
        typeof data.message === 'string' && data.message.trim()
          ? data.message
          : res.ok
          ? 'Kode OTP berhasil dikirim ke email pembelian Anda.'
          : 'Gagal mengirim kode OTP klaim pesanan.',
    };
  } catch {
    return {
      ok: false,
      reason: 'NETWORK_ERROR',
      message: 'Koneksi ke server sedang terganggu. Silakan coba beberapa saat lagi.',
    };
  }
}

export async function verifyLynkOrderClaimOtp(
  refId: string,
  email: string,
  otpCode: string
): Promise<{
  ok: boolean;
  claimed?: boolean;
  licenseCode?: string;
  planId?: string;
  reason?: string;
  message: string;
}> {
  const cleanRef = String(refId || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanOtp = String(otpCode || '').replace(/\s+/g, '');
  if (!cleanRef || !cleanEmail || !/^\d{6}$/.test(cleanOtp)) {
    return {
      ok: false,
      reason: 'INVALID_OTP_INPUT',
      message: 'Nomor pesanan, email pembelian, dan kode OTP 6 digit wajib diisi.',
    };
  }
  try {
    const res = await fetch('/api/activate-license', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'verify_lynk_claim_otp',
        refId: cleanRef,
        email: cleanEmail,
        otpCode: cleanOtp,
      }),
    });
    const data = await res.json().catch(() => ({}));
    return {
      ok: Boolean(res.ok && data.ok && data.licenseCode),
      claimed: Boolean(data.claimed),
      licenseCode: typeof data.licenseCode === 'string' ? data.licenseCode : undefined,
      planId: typeof data.planId === 'string' ? data.planId : undefined,
      reason: typeof data.reason === 'string' ? data.reason : undefined,
      message:
        typeof data.message === 'string' && data.message.trim()
          ? data.message
          : res.ok
          ? 'Verifikasi OTP berhasil. Kode lisensi Anda siap diaktifkan.'
          : 'Verifikasi kode OTP gagal.',
    };
  } catch {
    return {
      ok: false,
      reason: 'NETWORK_ERROR',
      message: 'Koneksi ke server sedang terganggu. Silakan coba beberapa saat lagi.',
    };
  }
}
