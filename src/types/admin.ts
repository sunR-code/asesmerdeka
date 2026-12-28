/**
 * Tipe data untuk Portal Admin Terpusat (Admin Portal & License Manager)
 */

export type AdminPlanType =
  | 'regular_annual'
  | 'reseller'
  | 'reseller_customer'
  | 'individu'
  | 'solo'
  | 'sekolah'
  | 'pro'
  | 'sekolah_pro';

export type AdminLicenseStatus = 'aktif' | 'belum_aktif';

export type LicenseLifecycleState =
  | 'pending_payment'
  | 'paid'
  | 'active'
  | 'expired'
  | 'revoked'
  | 'suspended'
  | 'payment_failed';

export interface ResellerAuditEntry {
  at: string;
  action: 'reseller_activated' | 'reseller_suspended' | 'reseller_reactivated';
  previousStatus: string | null;
  nextStatus: string;
  reason: string;
  paymentRef?: string;
  actor: string;
}

export interface CustomerRenewalAuditEntry {
  renewalRef: string;
  licenseCode: string;
  customerRef: string;
  resellerOwnerId?: string | null;
  resellerOwnerCode?: string | null;
  previousExpiresAt?: string | null;
  newExpiresAt: string;
  renewalMode: 'before_expiry' | 'after_expiry';
  renewedAt: string;
  actor: string;
  reason: string;
  validityDaysAdded?: number;
  perCustomerFee?: number;
  renewalFeeToReseller?: number;
  wholesalePrice?: number;
  platformCommissionRate?: number;
  revenueDeductionRate?: number;
  billedToReseller?: boolean;
  pricingAuthority?: 'RESELLER';
}

export interface TeacherSeatInfo {
  teacherKey: string;
  teacherLabel: string;
  status: 'active' | 'disabled';
  devices: string[];
  maxDevices: number;
  claimedAt: string;
  updatedAt: string;
  disabledAt?: string;
}

export interface AdminLicenseItem {
  code: string;
  label: string;
  planType: AdminPlanType;
  tier: string;
  maxSeats: number;
  createdAt: string;
  updatedAt?: string;
  usedSeats: number;
  devices: string[];
  status: AdminLicenseStatus;
  lifecycleState?: LicenseLifecycleState;
  activatedAt?: string | null;
  expiresAt?: string | null;
  renewedAt?: string | null;
  revokedAt?: string | null;
  suspendedAt?: string | null;
  teacherSeats?: Record<string, TeacherSeatInfo>;
  activeTeacherCount?: number;
  maxDevicesPerTeacher?: number;
  transactionId?: string;
  entitlementType?: 'regular_annual' | 'reseller_entitlement' | 'reseller_customer' | 'legacy';
  resellerRights?: boolean;
  resellerId?: string;
  resellerStatus?: 'active' | 'suspended';
  resellerOwnerId?: string;
  resellerOwnerCode?: string;
  paymentRef?: string;
  paymentVerifiedAt?: string;
  paymentAmount?: number;
  suspensionReason?: string | null;
  statusAuditLog?: ResellerAuditEntry[];
  renewalHistory?: CustomerRenewalAuditEntry[];
  renewalRequired?: boolean;
  monthlyFee?: number;
  perCustomerFee?: number;
  wholesalePrice?: number;
  platformCommissionRate?: number;
  revenueDeductionRate?: number;
  customerLimit?: number | null;
  pricingAuthority?: 'PLATFORM' | 'RESELLER';
  provisionedCustomerCount?: number;
}

export interface CreateLicensePayload {
  planType: AdminPlanType;
  label: string;
  count?: number;
  customMaxSeats?: number;
  expiresAt?: string | null;
  paymentRef?: string;
  verificationNote?: string;
  resellerId?: string;
  resellerCode?: string;
}

export type AdminPortalTab = 'licenses' | 'feedback' | 'settings';

export interface AdminPlanMeta {
  id: AdminPlanType;
  name: string;
  prefix: string;
  tier: string;
  defaultMaxSeats: number;
  description: string;
  badge: string;
}

export const ADMIN_PLAN_META: Record<AdminPlanType, AdminPlanMeta> = {
  regular_annual: {
    id: 'regular_annual',
    name: 'AsesMerdeka Biasa (12 Bulan)',
    prefix: 'RG26',
    tier: 'guru',
    defaultMaxSeats: 2,
    description: 'Paket reguler pribadi guru — Rp149.000 / 12 bulan (365 hari), tanpa hak reseller.',
    badge: 'BIASA (12 BLN)',
  },
  reseller: {
    id: 'reseller',
    name: 'AsesMerdeka Reseller (Bayar Sekali)',
    prefix: 'RS26',
    tier: 'reseller',
    defaultMaxSeats: 2,
    description:
      'Hak reseller sekali bayar (Rp999.000) tanpa renewal, termasuk akses pribadi, tanpa biaya per pelanggan & pelanggan unlimited.',
    badge: 'RESELLER',
  },
  reseller_customer: {
    id: 'reseller_customer',
    name: 'Pelanggan Reseller (Tanpa Biaya)',
    prefix: 'RC26',
    tier: 'guru',
    defaultMaxSeats: 2,
    description:
      'Akses aplikasi pelanggan di bawah akun reseller aktif — tanpa biaya per pelanggan, tanpa kredit, dan tanpa kuota berbayar.',
    badge: 'PELANGGAN RESELLER',
  },
  individu: {
    id: 'individu',
    name: 'Guru Mandiri (Laptop + HP)',
    prefix: 'GM26',
    tier: 'guru',
    defaultMaxSeats: 2,
    description: 'Lisensi personal historis untuk 1 guru di 2 perangkat pribadi (Laptop & HP).',
    badge: 'GURU MANDIRI',
  },
  solo: {
    id: 'solo',
    name: 'Guru Mandiri Solo (1 Perangkat)',
    prefix: 'SL26',
    tier: 'guru',
    defaultMaxSeats: 1,
    description: 'Lisensi personal historis terkunci ketat pada 1 perangkat saja.',
    badge: 'SOLO (1 DEV)',
  },
  sekolah: {
    id: 'sekolah',
    name: 'Kolektif Sekolah (25 Guru)',
    prefix: 'SK26',
    tier: 'sekolah',
    defaultMaxSeats: 25,
    description: 'Lisensi kelembagaan sekolah historis hingga 25 guru.',
    badge: 'SEKOLAH (25)',
  },
  pro: {
    id: 'pro',
    name: 'Guru Mandiri PRO (AI Cerdas)',
    prefix: 'GP26',
    tier: 'pro',
    defaultMaxSeats: 2,
    description: 'Lisensi guru historis dengan akses fitur lanjutan kecerdasan buatan.',
    badge: 'GURU PRO (AI)',
  },
  sekolah_pro: {
    id: 'sekolah_pro',
    name: 'Kolektif Sekolah PRO (AI Cerdas)',
    prefix: 'SP26',
    tier: 'sekolah_pro',
    defaultMaxSeats: 25,
    description: 'Lisensi sekolah historis 25 guru dengan akses penuh fitur AI cerdas.',
    badge: 'SEKOLAH PRO (AI)',
  },
};

export const ADMIN_ACTIVE_PLANS: AdminPlanMeta[] = [
  ADMIN_PLAN_META.regular_annual,
  ADMIN_PLAN_META.reseller,
  ADMIN_PLAN_META.reseller_customer,
];

export const ADMIN_PLANS: AdminPlanMeta[] = [
  ADMIN_PLAN_META.regular_annual,
  ADMIN_PLAN_META.reseller,
  ADMIN_PLAN_META.reseller_customer,
  ADMIN_PLAN_META.individu,
  ADMIN_PLAN_META.solo,
  ADMIN_PLAN_META.sekolah,
  ADMIN_PLAN_META.pro,
  ADMIN_PLAN_META.sekolah_pro,
];
