import React from 'react';
import type { LegalDocumentTabId } from '../data/legalDocuments';

export interface AppFooterProps {
  onOpenClassModal: () => void;
  onOpenSchoolModal: () => void;
  onOpenLicenseModal: () => void;
  onOpenGuideModal?: () => void;
  onOpenHelpModal?: () => void;
  onOpenLegalModal?: (tab: LegalDocumentTabId) => void;
  /** @deprecated Akses Portal Admin dipisahkan dari footer publik (?page=admin / pintasan terautentikasi). */
  onOpenAdminPortal?: () => void;
}

export const AppFooter: React.FC<AppFooterProps> = ({
  onOpenClassModal,
  onOpenSchoolModal,
  onOpenLicenseModal,
  onOpenGuideModal,
  onOpenHelpModal,
  onOpenLegalModal,
}) => (
  <footer
    className="no-print"
    style={{
      borderTop: '1px solid #e2e8f0',
      background: '#ffffff',
      padding: '14px 28px',
      fontSize: 12,
      color: '#64748b',
    }}
  >
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 12,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span>
          © 2026 <strong style={{ color: '#172033', fontWeight: 600 }}>AsesMerdeka</strong> · Workspace Administrasi Guru
        </span>
        {onOpenLegalModal && (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ color: '#cbd5e1' }}>·</span>
            <button
              type="button"
              data-testid="footer-legal-terms"
              onClick={() => onOpenLegalModal('terms')}
              className="ws-footer-link"
              style={{
                background: 'none',
                border: 'none',
                padding: 0,
                color: '#64748b',
                cursor: 'pointer',
                fontSize: 11.5,
                fontWeight: 500,
              }}
            >
              Syarat &amp; Ketentuan
            </button>
            <span style={{ color: '#cbd5e1' }}>·</span>
            <button
              type="button"
              data-testid="footer-legal-privacy"
              onClick={() => onOpenLegalModal('privacy')}
              className="ws-footer-link"
              style={{
                background: 'none',
                border: 'none',
                padding: 0,
                color: '#64748b',
                cursor: 'pointer',
                fontSize: 11.5,
                fontWeight: 500,
              }}
            >
              Kebijakan Privasi
            </button>
            <span style={{ color: '#cbd5e1' }}>·</span>
            <button
              type="button"
              data-testid="footer-legal-partner"
              onClick={() => onOpenLegalModal('partner')}
              className="ws-footer-link"
              style={{
                background: 'none',
                border: 'none',
                padding: 0,
                color: '#64748b',
                cursor: 'pointer',
                fontSize: 11.5,
                fontWeight: 500,
              }}
            >
              Program Mitra
            </button>
          </div>
        )}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={onOpenClassModal}
          className="ws-footer-link"
          style={{
            background: 'none',
            border: 'none',
            padding: 0,
            color: '#475569',
            cursor: 'pointer',
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          Ganti kelas/mapel
        </button>
        <span style={{ color: '#cbd5e1' }}>·</span>
        <button
          type="button"
          onClick={onOpenSchoolModal}
          className="ws-footer-link"
          style={{
            background: 'none',
            border: 'none',
            padding: 0,
            color: '#475569',
            cursor: 'pointer',
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          Profil sekolah
        </button>
        <span style={{ color: '#cbd5e1' }}>·</span>
        <button
          type="button"
          onClick={onOpenLicenseModal}
          className="ws-footer-link"
          style={{
            background: 'none',
            border: 'none',
            padding: 0,
            color: '#475569',
            cursor: 'pointer',
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          Lisensi
        </button>
        {onOpenGuideModal && (
          <>
            <span style={{ color: '#cbd5e1' }}>·</span>
            <button
              type="button"
              onClick={onOpenGuideModal}
              className="ws-footer-link"
              style={{
                background: 'none',
                border: 'none',
                padding: 0,
                color: '#1e40af',
                cursor: 'pointer',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              Panduan
            </button>
          </>
        )}
        {onOpenHelpModal && (
          <>
            <span style={{ color: '#cbd5e1' }}>·</span>
            <button
              type="button"
              onClick={onOpenHelpModal}
              className="ws-footer-link"
              style={{
                background: 'none',
                border: 'none',
                padding: 0,
                color: '#475569',
                cursor: 'pointer',
                fontSize: 12,
                fontWeight: 600,
              }}
            >
              Bantuan
            </button>
          </>
        )}
      </div>
    </div>
  </footer>
);

export default AppFooter;
