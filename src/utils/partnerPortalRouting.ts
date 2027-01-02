/**
 * Utilitas routing untuk Halaman Onboarding & Integrasi Mitra AsesMerdeka (?page=mitra).
 * Digunakan sebagai 1 halaman terpadu dengan 2 pintu masuk:
 * 1) Tautan bersih dari email pembelian AsesMerdeka Mitra (https://.../?page=mitra)
 * 2) Tombol "Integrasi Lynk.id Mitra" di dalam Modal Lisensi bagi pemegang ASM-RS26-*
 */

export const OPEN_PARTNER_PORTAL_EVENT = 'asesmerdeka:open-partner-portal';

export function checkIsPartnerUrl(search?: string): boolean {
  const query =
    typeof search === 'string'
      ? search
      : typeof window !== 'undefined'
      ? window.location.search
      : '';
  if (!query) return false;
  const params = new URLSearchParams(query);
  const page = params.get('page');
  const mitra = params.get('mitra');
  return page === 'mitra' || mitra === 'setup' || mitra === '1';
}

export function triggerOpenPartnerPortal(onCloseModal?: () => void): void {
  if (onCloseModal) onCloseModal();
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(OPEN_PARTNER_PORTAL_EVENT));
  }
}
