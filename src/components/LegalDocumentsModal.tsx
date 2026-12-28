import React, { useEffect, useState } from 'react';
import { X, FileText, ShieldCheck, Handshake } from 'lucide-react';
import {
  LEGAL_DOCUMENTS,
  LEGAL_DOCUMENT_TAB_ORDER,
  type LegalDocumentTabId,
} from '../data/legalDocuments';

export interface LegalDocumentsModalProps {
  isOpen: boolean;
  initialTab?: LegalDocumentTabId;
  onClose: () => void;
}

const TAB_ICONS: Record<LegalDocumentTabId, React.ReactNode> = {
  terms: <FileText size={14} aria-hidden="true" />,
  privacy: <ShieldCheck size={14} aria-hidden="true" />,
  partner: <Handshake size={14} aria-hidden="true" />,
};

export const LegalDocumentsModal: React.FC<LegalDocumentsModalProps> = ({
  isOpen,
  initialTab = 'terms',
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<LegalDocumentTabId>(initialTab);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const currentDoc = LEGAL_DOCUMENTS[activeTab];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Ketentuan, Privasi, dan Program Mitra AsesMerdeka"
      data-testid="legal-documents-modal"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(15, 23, 42, 0.65)',
        backdropFilter: 'blur(4px)',
        zIndex: 1200,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 12,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: '#ffffff',
          borderRadius: 16,
          border: '1px solid #cbd5e1',
          boxShadow: '0 24px 48px -12px rgba(15, 23, 42, 0.28)',
          width: '100%',
          maxWidth: 'min(700px, calc(100vw - 24px))',
          maxHeight: '90dvh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxSizing: 'border-box',
        }}
      >
        {/* Sticky Header */}
        <div
          style={{
            padding: '16px 20px 12px',
            borderBottom: '1px solid #e2e8f0',
            background: '#f8fafc',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 16.5, fontWeight: 800, color: '#0f172a' }}>
                Dokumen Ketentuan &amp; Kebijakan
              </h2>
              <p style={{ margin: '3px 0 0', fontSize: 12, color: '#64748b' }}>
                Berlaku efektif: {currentDoc.effectiveDate}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup dokumen ketentuan"
              className="btn btn-outline btn-sm"
              style={{
                padding: 6,
                borderRadius: '50%',
                background: '#ffffff',
                flexShrink: 0,
              }}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div
            role="tablist"
            aria-label="Pilih dokumen kebijakan"
            style={{
              display: 'flex',
              gap: 6,
              marginTop: 12,
              flexWrap: 'wrap',
            }}
          >
            {LEGAL_DOCUMENT_TAB_ORDER.map((tabId) => {
              const doc = LEGAL_DOCUMENTS[tabId];
              const isSelected = tabId === activeTab;
              return (
                <button
                  key={tabId}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  data-testid={`legal-tab-${tabId}`}
                  onClick={() => setActiveTab(tabId)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '7px 12px',
                    borderRadius: 8,
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                    border: isSelected ? '1px solid #1d4ed8' : '1px solid #cbd5e1',
                    background: isSelected ? '#eff6ff' : '#ffffff',
                    color: isSelected ? '#1d4ed8' : '#334155',
                  }}
                >
                  {TAB_ICONS[tabId]}
                  <span>{doc.shortLabel}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Scrollable Content */}
        <div
          style={{
            padding: '18px 20px',
            overflowY: 'auto',
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
            color: '#1e293b',
            lineHeight: 1.6,
          }}
        >
          <div
            style={{
              padding: '12px 14px',
              borderRadius: 10,
              background: activeTab === 'partner' ? '#ecfdf5' : '#f8fafc',
              border: `1px solid ${activeTab === 'partner' ? '#a7f3d0' : '#e2e8f0'}`,
            }}
          >
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: '#0f172a' }}>
              {currentDoc.title}
            </h3>
            <p style={{ margin: '4px 0 0', fontSize: 12.5, color: '#475569' }}>
              {currentDoc.subtitle}
            </p>
          </div>

          {currentDoc.sections.map((section) => (
            <section key={section.heading} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <h4 style={{ margin: 0, fontSize: 13.5, fontWeight: 800, color: '#0f172a' }}>
                {section.heading}
              </h4>
              {section.paragraphs.map((p, idx) => (
                <p key={idx} style={{ margin: 0, fontSize: 12.5, color: '#334155' }}>
                  {p}
                </p>
              ))}
              {section.bullets && section.bullets.length > 0 && (
                <ul
                  style={{
                    margin: '2px 0 0',
                    paddingLeft: 20,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    fontSize: 12.5,
                    color: '#334155',
                  }}
                >
                  {section.bullets.map((bullet, idx) => (
                    <li key={idx}>{bullet}</li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>

        {/* Sticky Footer */}
        <div
          style={{
            padding: '12px 20px',
            borderTop: '1px solid #e2e8f0',
            background: '#f8fafc',
            display: 'flex',
            justifyContent: 'flex-end',
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            onClick={onClose}
            className="btn btn-primary btn-sm"
            style={{ padding: '8px 18px', fontSize: 12.5, fontWeight: 700 }}
          >
            Tutup
          </button>
        </div>
      </div>
    </div>
  );
};

export default LegalDocumentsModal;
