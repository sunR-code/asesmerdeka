import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { MotionConfig } from 'framer-motion';
import { AppSidebar } from './components/layout/AppSidebar';
import type { SidebarTabId } from './components/layout/AppSidebar';
import { TopHeader } from './components/layout/TopHeader';
import type { WorkspaceStorageStatus } from './components/layout/TopHeader';
import { ClassSelectorModal } from './components/layout/ClassSelectorModal';
import { getTabHeaderInfo } from './components/layout/headerMetadata';
import {
  AppErrorBanner,
  BackToHubButton,
  AppFooter,
  AppToastBanner,
  MobileBottomNav,
} from './components/layout/AppChrome';
import { ClassSemesterHub } from './components/ClassSemesterHub';
import { LicenseModal } from './components/LicenseModal';
import { LicenseLoginGate } from './components/LicenseLoginGate';
import { SchoolProfileModal } from './components/SchoolProfileModal';
import { HelpFeedbackModal } from './components/HelpFeedbackModal';
import { TeacherGuideView } from './components/TeacherGuideView';
import { LegalDocumentsModal } from './components/LegalDocumentsModal';
import type { LegalDocumentTabId } from './data/legalDocuments';
import type { AsesmenDokumen, GenerationRequest, UserQuota } from './types/assessment';
import type { RangkumanDokumen, RangkumanRequest } from './types/summary';
import type { ModulAjarDokumen, LKPDDokumen, LKPDPresetType } from './types/perangkatAjar';
import {
  getUserQuota,
  deductQuota,
  refundQuota,
  isLicensed,
  verifyActiveLicenseWithServer,
} from './utils/licenseManager';
import {
  OPEN_ADMIN_PORTAL_EVENT,
  checkIsAdminUrl,
} from './utils/adminPortalRouting';
import {
  OPEN_PARTNER_PORTAL_EVENT,
  checkIsPartnerUrl,
} from './utils/partnerPortalRouting';
import { generateAsesmen, generateRangkumanMateri } from './services/aiGenerator';
import { getBankSoal, saveToBankSoal, deleteFromBankSoal } from './utils/bankSoalStorage';
import { saveToBankRangkuman } from './utils/bankRangkumanStorage';
import { resolveSchoolId } from './utils/storageIdentity';
import {
  loadAndUpgradeBankSoal,
  loadOrInitRangkuman,
  createDefaultInitialAssessment,
} from './utils/storageInitializer';
import { buildSmartModulAjar, buildSmartLKPD } from './utils/perangkatAjarEngine';
import {
  getSchoolProfile,
  jenjangToDefaultFase,
  getSavedCustomTPList,
  hasConfirmedClassSetup,
  setConfirmedClassSetup,
} from './utils/schoolProfileStorage';
import type { SchoolProfile, CustomTPItem } from './utils/schoolProfileStorage';
import { getKelasHarianData } from './utils/kelasHarianStorage';
import { getSemesterCurriculumPlan } from './utils/kurikulumCatalog';
import {
  loadLKPDDraft,
  loadLatestLKPDDraft,
  loadLatestModulAjarDraft,
} from './utils/perangkatDraftStorage';
import { runNonDestructiveStorageMigration } from './utils/storageMigration';
import {
  pushWorkspaceToCloud,
  CLOUD_SYNC_STATUS_EVENT,
  getCloudSyncUiStatus,
  type HonestCloudStatus,
} from './utils/cloudSyncManager';

const AdminPortal = lazy(() =>
  import('./components/admin/AdminPortal').then((m) => ({ default: m.AdminPortal }))
);
const PartnerOnboardingPage = lazy(() =>
  import('./components/partner/PartnerOnboardingPage').then((m) => ({
    default: m.PartnerOnboardingPage,
  }))
);
const GeneratorForm = lazy(() =>
  import('./components/GeneratorForm').then((m) => ({ default: m.GeneratorForm }))
);
const AssessmentViewer = lazy(() =>
  import('./components/AssessmentViewer').then((m) => ({ default: m.AssessmentViewer }))
);
const BankSoalView = lazy(() =>
  import('./components/BankSoalView').then((m) => ({ default: m.BankSoalView }))
);
const RangkumanGenerator = lazy(() =>
  import('./components/RangkumanGenerator').then((m) => ({ default: m.RangkumanGenerator }))
);
const RangkumanViewer = lazy(() =>
  import('./components/RangkumanViewer').then((m) => ({ default: m.RangkumanViewer }))
);
const ModulAjarViewer = lazy(() =>
  import('./components/ModulAjarViewer').then((m) => ({ default: m.ModulAjarViewer }))
);
const LKPDViewer = lazy(() =>
  import('./components/LKPDViewer').then((m) => ({ default: m.LKPDViewer }))
);
const PaketSupervisiDashboard = lazy(() =>
  import('./components/PaketSupervisiDashboard').then((m) => ({ default: m.PaketSupervisiDashboard }))
);
const NaskahUjianSemesterView = lazy(() =>
  import('./components/ujian/NaskahUjianSemesterView').then((m) => ({ default: m.NaskahUjianSemesterView }))
);
const P5ProjectView = lazy(() =>
  import('./components/p5/P5ProjectView').then((m) => ({ default: m.P5ProjectView }))
);
const RekapNilaiPage = lazy(() =>
  import('./components/rekap/RekapNilaiPage').then((m) => ({ default: m.RekapNilaiPage }))
);

export type AppTab =
  | 'tp_list'
  | 'atp'
  | 'prota'
  | 'promes'
  | 'presensi'
  | 'jurnal'
  | 'nilai'
  | 'rekap_nilai'
  | 'rapor'
  | 'supervisi'
  | 'bank'
  | 'ujian_semester'
  | 'p5_project'
  | 'generator'
  | 'worksheet'
  | 'kisi_kisi'
  | 'teacher_guide'
  | 'rangkuman_gen'
  | 'rangkuman_view'
  | 'modul_ajar'
  | 'lkpd';

const checkIsPanduanUrl = (): boolean => {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return params.get('page') === 'panduan';
};

export function App() {
  const [isAdminPortalOpen, setIsAdminPortalOpen] = useState<boolean>(() => checkIsAdminUrl());
  const [isPartnerPortalOpen, setIsPartnerPortalOpen] = useState<boolean>(() => checkIsPartnerUrl());
  const [isPanduanOpen, setIsPanduanOpen] = useState<boolean>(() => checkIsPanduanUrl());
  const [activeTab, setActiveTab] = useState<AppTab>('tp_list');
  const [bankList, setBankList] = useState<AsesmenDokumen[]>(() => loadAndUpgradeBankSoal());
  const [currentAssessment, setCurrentAssessment] = useState<AsesmenDokumen | null>(() => {
    const initial = loadAndUpgradeBankSoal();
    return initial[0] || null;
  });
  const [currentRangkuman, setCurrentRangkuman] = useState<RangkumanDokumen | null>(() =>
    loadOrInitRangkuman()
  );
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingRangkuman, setIsLoadingRangkuman] = useState(false);
  const [quota, setQuota] = useState<UserQuota>(() => getUserQuota());
  const [schoolProfile, setSchoolProfile] = useState<SchoolProfile>(() => getSchoolProfile());
  const [isClassConfirmed, setIsClassConfirmed] = useState<boolean>(() => hasConfirmedClassSetup());
  const [isLicenseModalOpen, setIsLicenseModalOpen] = useState(false);
  const [isSchoolModalOpen, setIsSchoolModalOpen] = useState(false);
  const [isClassModalOpen, setIsClassModalOpen] = useState(false);
  const [isHelpModalOpen, setIsHelpModalOpen] = useState(false);
  const [legalModalState, setLegalModalState] = useState<{
    isOpen: boolean;
    tab: LegalDocumentTabId;
  }>({ isOpen: false, tab: 'terms' });
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastFailedGen, setLastFailedGen] = useState<
    | { kind: 'assessment'; req: GenerationRequest }
    | { kind: 'rangkuman'; req: RangkumanRequest }
    | null
  >(null);
  const [prefillAssessment, setPrefillAssessment] = useState<Partial<GenerationRequest> | null>(null);
  const [prefillRangkuman, setPrefillRangkuman] = useState<Partial<RangkumanRequest> | null>(null);
  const [currentModulAjar, setCurrentModulAjar] = useState<ModulAjarDokumen | null>(null);
  const [currentLKPD, setCurrentLKPD] = useState<LKPDDokumen | null>(null);
  const [activeLKPDTP, setActiveLKPDTP] = useState<CustomTPItem | null>(null);
  const [activeSelectedTP, setActiveTP] = useState<CustomTPItem | null>(null);
  const [loginNotice, setLoginNotice] = useState<{ text: string; isError: boolean } | null>(null);
  const [openLicenseInUpgradeMode, setOpenLicenseInUpgradeMode] = useState(false);
  const [appToast, setAppToast] = useState<string | null>(null);
  const [, setKelasHarianRev] = useState(0);
  const [draftSyncTick, setDraftSyncTick] = useState(0);
  const [storageStatus, setStorageStatus] = useState<WorkspaceStorageStatus>(() =>
    getCloudSyncUiStatus()
  );
  const mobileMenuButtonRef = useRef<HTMLButtonElement | null>(null);

  const triggerAppToast = (msg: string) => {
    setAppToast(msg);
    setTimeout(() => setAppToast(null), 3000);
  };

  const activeFase = jenjangToDefaultFase(schoolProfile.jenjang, schoolProfile.kelasUtama);
  const activePlan = getSemesterCurriculumPlan(
    schoolProfile.mataPelajaranUtama,
    activeFase,
    schoolProfile.kelasUtama,
    schoolProfile.semester,
    { schoolId: schoolProfile.schoolId, tahunAjaran: schoolProfile.tahunAjaran }
  );
  const savedTPList = getSavedCustomTPList(
    schoolProfile.mataPelajaranUtama,
    schoolProfile.kelasUtama,
    schoolProfile.semester,
    schoolProfile
  );
  const activeTPList: CustomTPItem[] =
    savedTPList && savedTPList.length > 0 ? savedTPList : activePlan.tpList;
  const activeKelasHarian = getKelasHarianData(schoolProfile, activeTPList);

  useEffect(() => {
    runNonDestructiveStorageMigration(schoolProfile);
    const refreshed = getSchoolProfile();
    if (refreshed.schoolId && refreshed.schoolId !== schoolProfile.schoolId) {
      setSchoolProfile(refreshed);
    }
  }, []);

  useEffect(() => {
    const handleFocus = () => setQuota(getUserQuota());
    const handleKelasHarianUpdated = () => setKelasHarianRev((prev) => prev + 1);
    const handleRequireLicense = (e: Event) => {
      const customEvt = e as CustomEvent<{ message?: string }>;
      setLoginNotice({
        text:
          customEvt.detail?.message ||
          'Silakan masuk menggunakan Kode Lisensi AsesMerdeka terlebih dahulu.',
        isError: true,
      });
      setQuota(getUserQuota());
      setIsLicenseModalOpen(false);
    };

    window.addEventListener('focus', handleFocus);
    window.addEventListener('asesmerdeka:kelas-harian-updated', handleKelasHarianUpdated);
    window.addEventListener('asesmerdeka:require-license', handleRequireLicense);

    if (isLicensed(quota.tier) && bankList.length === 0) {
      createDefaultInitialAssessment(schoolProfile).then((doc) => {
        setCurrentAssessment(doc);
        setBankList([doc]);
      });
    }

    return () => {
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('asesmerdeka:kelas-harian-updated', handleKelasHarianUpdated);
      window.removeEventListener('asesmerdeka:require-license', handleRequireLicense);
    };
  }, [bankList.length, schoolProfile, quota.tier]);

  const handleOpenAdminPortal = () => {
    setIsLicenseModalOpen(false);
    setIsPanduanOpen(false);
    setIsPartnerPortalOpen(false);
    setIsAdminPortalOpen(true);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('page', 'admin');
      url.searchParams.delete('admin');
      url.searchParams.delete('mitra');
      window.history.pushState({}, '', url.toString());
    } catch {
      // fallback
    }
  };

  const handleOpenPartnerPortal = () => {
    setIsLicenseModalOpen(false);
    setIsPanduanOpen(false);
    setIsAdminPortalOpen(false);
    setIsPartnerPortalOpen(true);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('page', 'mitra');
      url.searchParams.delete('mitra');
      url.searchParams.delete('admin');
      window.history.pushState({}, '', url.toString());
    } catch {
      // fallback
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleClosePartnerPortal = () => {
    setIsPartnerPortalOpen(false);
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get('page') === 'mitra' || url.searchParams.has('mitra')) {
        url.searchParams.delete('page');
        url.searchParams.delete('mitra');
        window.history.replaceState({}, '', url.toString());
      }
    } catch {
      // fallback
    }
  };

  const handleCloseAdminPortal = () => {
    setIsAdminPortalOpen(false);
    setIsLicenseModalOpen(false);
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('page');
      url.searchParams.delete('admin');
      window.history.replaceState({}, '', url.toString());
    } catch {
      // fallback
    }
  };

  const handleOpenPanduanPage = () => {
    setIsPanduanOpen(true);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('page', 'panduan');
      window.history.pushState({}, '', url.toString());
    } catch {
      // fallback
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleClosePanduanPage = () => {
    setIsPanduanOpen(false);
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get('page') === 'panduan') {
        url.searchParams.delete('page');
        window.history.replaceState({}, '', url.toString());
      }
    } catch {
      // fallback
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  useEffect(() => {
    const handlePopState = () => {
      setIsAdminPortalOpen(checkIsAdminUrl());
      setIsPartnerPortalOpen(checkIsPartnerUrl());
      setIsPanduanOpen(checkIsPanduanUrl());
    };
    const handleOpenPortalEvent = () => {
      handleOpenAdminPortal();
    };
    const handleOpenPartnerEvent = () => {
      handleOpenPartnerPortal();
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener(OPEN_ADMIN_PORTAL_EVENT, handleOpenPortalEvent);
    window.addEventListener(OPEN_PARTNER_PORTAL_EVENT, handleOpenPartnerEvent);

    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener(OPEN_ADMIN_PORTAL_EVENT, handleOpenPortalEvent);
      window.removeEventListener(OPEN_PARTNER_PORTAL_EVENT, handleOpenPartnerEvent);
    };
  }, []);

  const syncProfileUpdate = (newProf: SchoolProfile) => {
    setSchoolProfile(newProf);
    if (currentAssessment) {
      setCurrentAssessment({
        ...currentAssessment,
        namaSekolah: newProf.namaSekolah,
        namaPenyusun: newProf.namaGuru,
        tahunAjaran: newProf.tahunAjaran,
      });
    }
  };

  const handleConfirmClassChange = (confirmed: boolean) => {
    setIsClassConfirmed(confirmed);
    setConfirmedClassSetup(confirmed);
  };

  // Verifikasi status keabsahan lisensi ke Cloud Serverless/Redis saat aplikasi dibuka:
  // Jika lisensi telah dihapus/dicabut oleh Admin, atau perangkat telah di-unbind,
  // otomatis nonaktifkan dan arahkan kembali ke halaman login
  useEffect(() => {
    if (!isLicensed(quota.tier) || !quota.licenseKey) return;
    let active = true;
    verifyActiveLicenseWithServer()
      .then((res) => {
        if (!active) return;
        if (!res.valid) {
          const reset = getUserQuota();
          setQuota(reset);
          setSchoolProfile(getSchoolProfile());
          setIsClassConfirmed(hasConfirmedClassSetup());
          setLoginNotice({
            text:
              res.message ||
              'Lisensi pada perangkat ini telah dinonaktifkan atau dihapus oleh Administrator.',
            isError: true,
          });
          setIsLicenseModalOpen(false);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [quota.tier, quota.licenseKey, quota.deviceId]);

  // Dengarkan sinyal pencabutan lisensi langsung saat Admin menghapus lisensi pada browser ini
  useEffect(() => {
    const handleLicenseRevoked = () => {
      setQuota(getUserQuota());
      setSchoolProfile(getSchoolProfile());
      setIsClassConfirmed(hasConfirmedClassSetup());
      setLoginNotice({
        text: 'Lisensi pada perangkat ini telah dicabut atau dihapus oleh Administrator. Silakan masuk kembali dengan kode lisensi aktif.',
        isError: true,
      });
      setIsLicenseModalOpen(false);
    };
    window.addEventListener('asesmerdeka:license-revoked', handleLicenseRevoked);
    return () => window.removeEventListener('asesmerdeka:license-revoked', handleLicenseRevoked);
  }, []);

  useEffect(() => {
    const handleCloudStatus = (ev: Event) => {
      const detail = (ev as CustomEvent<{ status?: HonestCloudStatus }>)?.detail;
      if (detail?.status) {
        setStorageStatus(detail.status);
      } else {
        setStorageStatus(getCloudSyncUiStatus());
      }
    };
    const handleDraftSaved = () => {
      setDraftSyncTick((n) => n + 1);
    };
    window.addEventListener(CLOUD_SYNC_STATUS_EVENT, handleCloudStatus);
    window.addEventListener('asesmerdeka:workspace-draft-saved', handleDraftSaved);
    return () => {
      window.removeEventListener(CLOUD_SYNC_STATUS_EVENT, handleCloudStatus);
      window.removeEventListener('asesmerdeka:workspace-draft-saved', handleDraftSaved);
    };
  }, []);

  // Otomatis sinkronkan perubahan profil kelas/soal/draf ke Cloud (debounced 2.5 detik) jika pengguna memiliki Kode Lisensi aktif
  useEffect(() => {
    if (!isLicensed(quota.tier) || !quota.licenseKey) {
      setStorageStatus('local');
      return;
    }
    const currentUiStatus = getCloudSyncUiStatus();
    if (currentUiStatus === 'conflict' || currentUiStatus === 'reverify_required') {
      setStorageStatus(currentUiStatus);
      return;
    }
    const timer = setTimeout(() => {
      pushWorkspaceToCloud(undefined, undefined, { isAutoSync: true })
        .then((res) => {
          if (res.skippedUnchanged) {
            setStorageStatus(getCloudSyncUiStatus());
            return;
          }
          if (res.conflict) {
            setStorageStatus('conflict');
            triggerAppToast(
              'Konflik Cloud terdeteksi! Buka menu Lisensi untuk menyelesaikan sebelum menimpa data.'
            );
          } else if (res.pinReverificationRequired) {
            setStorageStatus('reverify_required');
            triggerAppToast(
              'Verifikasi ulang PIN Cloud Sync diperlukan. Buka menu Lisensi untuk melanjutkan.'
            );
          } else if (res.ok) {
            setStorageStatus(res.cloudConfigured ? 'synced' : 'unconfigured');
          } else {
            setStorageStatus('sync_error');
            if (res.payloadTooLarge || res.partialSync) {
              triggerAppToast(
                'Sinkronisasi Cloud terkendala, namun perubahan lokal dan ekspor DOCX tetap aman. Cek panel Lisensi untuk detail.'
              );
            }
          }
        })
        .catch(() => {
          setStorageStatus('sync_error');
        });
    }, 2500);
    return () => clearTimeout(timer);
  }, [schoolProfile, bankList.length, isClassConfirmed, quota.tier, quota.licenseKey, draftSyncTick]);

  const handleReloadFromCloudRestore = () => {
    const refreshedProf = getSchoolProfile();
    setSchoolProfile(refreshedProf);
    setIsClassConfirmed(hasConfirmedClassSetup());
    setStorageStatus(getCloudSyncUiStatus());
    const refreshedBank = getBankSoal();
    if (refreshedBank.length > 0) {
      setBankList(refreshedBank);
      setCurrentAssessment(refreshedBank[0]);
    }
    triggerAppToast('Seluruh riwayat kelas, nilai, dan bank soal berhasil dimuat.');
  };

  const handleGenerate = async (req: GenerationRequest) => {
    setErrorMessage(null);
    setLastFailedGen(null);
    const quotaResult = deductQuota();
    if (!quotaResult.success) {
      setErrorMessage(quotaResult.message || 'Kuota pembuatan soal Bapak/Ibu habis.');
      setIsLicenseModalOpen(true);
      return;
    }

    setQuota(quotaResult.quota);
    setIsLoading(true);
    try {
      const assessment = await generateAsesmen(req);
      setCurrentAssessment(assessment);
      saveToBankSoal(assessment, schoolProfile);
      setBankList(getBankSoal(schoolProfile));
      setActiveTab('worksheet');
    } catch (err: any) {
      const refunded = refundQuota();
      setQuota(refunded);
      setLastFailedGen({ kind: 'assessment', req });
      setErrorMessage(
        `${err.message || 'Gagal memproses asesmen.'} (Kredit kuota telah dikembalikan secara otomatis ke akun Bapak/Ibu).`
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleGenerateRangkuman = async (req: RangkumanRequest) => {
    setErrorMessage(null);
    setLastFailedGen(null);
    const quotaResult = deductQuota();
    if (!quotaResult.success) {
      setErrorMessage(quotaResult.message || 'Kuota pembuatan rangkuman materi habis.');
      setIsLicenseModalOpen(true);
      return;
    }

    setQuota(quotaResult.quota);
    setIsLoadingRangkuman(true);
    try {
      const summary = await generateRangkumanMateri(req);
      setCurrentRangkuman(summary);
      saveToBankRangkuman(summary, schoolProfile);
      setActiveTab('rangkuman_view');
    } catch (err: any) {
      const refunded = refundQuota();
      setQuota(refunded);
      setLastFailedGen({ kind: 'rangkuman', req });
      setErrorMessage(
        `${err.message || 'Gagal merangkum materi.'} (Kredit kuota telah dikembalikan secara otomatis ke akun Bapak/Ibu).`
      );
    } finally {
      setIsLoadingRangkuman(false);
    }
  };

  const handleSelectFromBank = (doc: AsesmenDokumen, targetTab: 'worksheet' | 'teacher_guide') => {
    setCurrentAssessment(doc);
    setActiveTab(targetTab);
  };

  const handleDeleteFromBank = (id: string) => {
    const updated = deleteFromBankSoal(id);
    setBankList(updated);
    if (currentAssessment?.id === id) {
      setCurrentAssessment(updated[0] || null);
    }
  };

  const handleUpdateAssessment = (updatedDoc: AsesmenDokumen) => {
    setCurrentAssessment(updatedDoc);
    saveToBankSoal(updatedDoc);
    setBankList(getBankSoal());
  };

  const handleCreateAssessmentFromRangkuman = () => {
    if (!currentRangkuman) return;
    const poinRingkas = currentRangkuman.poinUtama.map((p) => p.judul).join(', ');
    setPrefillAssessment({
      mataPelajaran: currentRangkuman.mataPelajaran,
      jenjangFase: currentRangkuman.jenjangFase,
      kelas: currentRangkuman.kelas,
      materiPokok: currentRangkuman.topik,
      tujuanPembelajaranInput: `${currentRangkuman.ringkasanSatuKalimat} (Mencakup konsep: ${poinRingkas})`,
      sourceRangkuman: currentRangkuman,
    });
    setActiveTab('generator');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleCreateRangkumanFromAssessment = () => {
    if (!currentAssessment) return;
    setPrefillRangkuman({
      mataPelajaran: currentAssessment.mataPelajaran,
      jenjangFase: currentAssessment.jenjangFase,
      kelas: currentAssessment.kelas,
      topik: currentAssessment.materiPokok,
      catatanKeinginan: `Buat lembar rangkuman belajar siswa yang mencakup Tujuan Pembelajaran: ${currentAssessment.tujuanPembelajaran.join('; ')}`,
    });
    setActiveTab('rangkuman_gen');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleInstantGenerateAssessmentFromTP = async (tp: CustomTPItem, profile: SchoolProfile) => {
    const targetFase = jenjangToDefaultFase(profile.jenjang, profile.kelasUtama);
    await handleGenerate({
      mataPelajaran: profile.mataPelajaranUtama,
      jenjangFase: targetFase,
      kelas: profile.kelasUtama,
      rombel: profile.rombelAktif,
      semester: profile.semester,
      tahunAjaran: profile.tahunAjaran,
      schoolId: resolveSchoolId(profile),
      tipeAsesmen: 'Formatif (Proses Pembelajaran)',
      materiPokok: tp.materiPokok,
      tujuanPembelajaranInput: `[TP ${tp.kode}] ${tp.tujuanPembelajaran}`,
      tpId: tp.id,
      tpKode: tp.kode,
      subTpIds: tp.subTP?.map((s) => s.id),
      tpListContext: [
        {
          id: tp.id,
          kode: tp.kode,
          materiPokok: tp.materiPokok,
          deskripsi: tp.tujuanPembelajaran,
          subTP: tp.subTP?.map((s) => ({
            id: s.id,
            kode: s.kode,
            deskripsi: s.kompetensi,
          })),
        },
      ],
      jumlahPG: 5,
      jumlahPGK: 2,
      jumlahUraian: 2,
      levelKognitif: 'Campuran Berimbang',
      sertakanRubrik: true,
      alokasiWaktu: '80 Menit',
      namaSekolah: profile.namaSekolah,
      namaGuru: profile.namaGuru,
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleInstantGenerateRangkumanFromTP = async (tp: CustomTPItem, profile: SchoolProfile) => {
    const targetFase = jenjangToDefaultFase(profile.jenjang, profile.kelasUtama);
    const defaultGaya =
      targetFase.includes('SMA') || targetFase.includes('SMK')
        ? 'Analitis & Mendalam (Cocok SMA/SMK)'
        : targetFase.includes('SMP')
        ? 'Struktur Ringkas & Poin Kunci (Infografis)'
        : 'Ceria & Analogi Sehari-hari (Cocok SD/SMP)';

    await handleGenerateRangkuman({
      modeInput: 'keinginan_user',
      mataPelajaran: profile.mataPelajaranUtama,
      jenjangFase: targetFase,
      kelas: profile.kelasUtama,
      rombel: profile.rombelAktif,
      semester: profile.semester,
      tahunAjaran: profile.tahunAjaran,
      schoolId: resolveSchoolId(profile),
      tpId: tp.id,
      tpKode: tp.kode,
      topik: tp.materiPokok,
      catatanKeinginan: tp.arahanRangkuman,
      gayaBahasa: defaultGaya,
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSelectTPForAssessment = (tp: CustomTPItem, profile: SchoolProfile) => {
    const targetFase = jenjangToDefaultFase(profile.jenjang, profile.kelasUtama);
    setPrefillAssessment({
      mataPelajaran: profile.mataPelajaranUtama,
      jenjangFase: targetFase,
      kelas: profile.kelasUtama,
      rombel: profile.rombelAktif,
      semester: profile.semester,
      tahunAjaran: profile.tahunAjaran,
      schoolId: resolveSchoolId(profile),
      materiPokok: tp.materiPokok,
      tujuanPembelajaranInput: `[TP ${tp.kode}] ${tp.tujuanPembelajaran}`,
      tpId: tp.id,
      tpKode: tp.kode,
      subTpIds: tp.subTP?.map((s) => s.id),
      tpListContext: [
        {
          id: tp.id,
          kode: tp.kode,
          materiPokok: tp.materiPokok,
          deskripsi: tp.tujuanPembelajaran,
          subTP: tp.subTP?.map((s) => ({
            id: s.id,
            kode: s.kode,
            deskripsi: s.kompetensi,
          })),
        },
      ],
      sourceRangkuman: undefined,
    });
    setActiveTab('generator');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSelectTPForRangkuman = (tp: CustomTPItem, profile: SchoolProfile) => {
    const targetFase = jenjangToDefaultFase(profile.jenjang, profile.kelasUtama);
    setPrefillRangkuman({
      mataPelajaran: profile.mataPelajaranUtama,
      jenjangFase: targetFase,
      kelas: profile.kelasUtama,
      rombel: profile.rombelAktif,
      semester: profile.semester,
      tahunAjaran: profile.tahunAjaran,
      schoolId: resolveSchoolId(profile),
      tpId: tp.id,
      tpKode: tp.kode,
      topik: tp.materiPokok,
      catatanKeinginan: tp.arahanRangkuman,
    });
    setActiveTab('rangkuman_gen');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenModulAjar = (tp: CustomTPItem, profile: SchoolProfile) => {
    setActiveTP(tp);
    const saved = loadLatestModulAjarDraft(profile, tp);
    const doc = saved?.doc || buildSmartModulAjar(tp, profile);
    setCurrentModulAjar(doc);
    setActiveTab('modul_ajar');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenLKPD = (
    tp: CustomTPItem,
    profile: SchoolProfile,
    options?: { preset?: LKPDPresetType; konteks?: string }
  ) => {
    setActiveTP(tp);
    setActiveLKPDTP(tp);
    const targetPreset = options?.preset;
    const saved = targetPreset
      ? loadLKPDDraft(profile, tp, targetPreset) || loadLatestLKPDDraft(profile, tp)?.doc
      : loadLatestLKPDDraft(profile, tp)?.doc;
    const konteks = options?.konteks?.trim() || undefined;
    const doc = saved
      ? konteks && !saved.konteksAktual
        ? { ...saved, konteksAktual: konteks }
        : saved
      : buildSmartLKPD(tp, profile, targetPreset || 'kasus', konteks);
    setCurrentLKPD(doc);
    setActiveTab('lkpd');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handlePrint = () => {
    if (!isLicensed(quota.tier)) {
      setErrorMessage(
        'Mode Pratinjau: Silakan aktifkan Lisensi AsesMerdeka terlebih dahulu untuk mencetak / menyimpan PDF resmi.'
      );
      setIsLicenseModalOpen(true);
      return;
    }
    window.print();
  };

  const isViewingDoc =
    activeTab === 'worksheet' ||
    activeTab === 'kisi_kisi' ||
    activeTab === 'teacher_guide' ||
    activeTab === 'rangkuman_view' ||
    activeTab === 'modul_ajar' ||
    activeTab === 'lkpd';

  const isClassHubSubTab = [
    'tp_list',
    'atp',
    'prota',
    'promes',
    'presensi',
    'jurnal',
    'nilai',
    'rapor',
  ].includes(activeTab);

  const activeTP =
    activeSelectedTP ||
    activeLKPDTP ||
    (currentModulAjar
      ? activeTPList.find(
          (t) =>
            (currentModulAjar.tpId && t.id === currentModulAjar.tpId) ||
            t.kode === currentModulAjar.tpKode
        )
      : undefined) ||
    (currentLKPD
      ? activeTPList.find((t) => t.id === currentLKPD.tpId || t.kode === currentLKPD.tpKode)
      : undefined) ||
    activeTPList[0];

  const headerInfo = getTabHeaderInfo(
    activeTab,
    schoolProfile,
    activeKelasHarian.daftarSiswa.length,
    isClassConfirmed
  );

  if (isAdminPortalOpen) {
    return (
      <MotionConfig reducedMotion="user">
        <Suspense
          fallback={
            <div style={{ padding: 32, textAlign: 'center', fontSize: 13, color: '#64748b' }}>
              Memuat Portal Admin...
            </div>
          }
        >
          <AdminPortal onBack={handleCloseAdminPortal} />
        </Suspense>
      </MotionConfig>
    );
  }

  if (isPartnerPortalOpen) {
    return (
      <MotionConfig reducedMotion="user">
        <Suspense
          fallback={
            <div style={{ padding: 32, textAlign: 'center', fontSize: 13, color: '#64748b' }}>
              Memuat Halaman Integrasi Mitra...
            </div>
          }
        >
          <PartnerOnboardingPage onBack={handleClosePartnerPortal} />
        </Suspense>
      </MotionConfig>
    );
  }

  if (isPanduanOpen) {
    return (
      <MotionConfig reducedMotion="user">
        <TeacherGuideView onBackToApp={handleClosePanduanPage} />
      </MotionConfig>
    );
  }

  if (!isLicensed(quota.tier)) {
    return (
      <MotionConfig reducedMotion="user">
        <LicenseLoginGate
          quota={quota}
          initialNotice={loginNotice}
          onAuthenticated={({
            quota: nextQuota,
            restoredFromCloud,
            openLicenseModalForAttention,
            statusText,
          }) => {
            setQuota(nextQuota);
            setLoginNotice(null);
            setErrorMessage(null);
            if (restoredFromCloud) {
              handleReloadFromCloudRestore();
            } else if (statusText) {
              triggerAppToast(statusText);
            }
            if (openLicenseModalForAttention) {
              setIsLicenseModalOpen(true);
            }
          }}
          onOpenPanduan={handleOpenPanduanPage}
          onOpenPartnerPortal={handleOpenPartnerPortal}
          onOpenLegalModal={(tab) => setLegalModalState({ isOpen: true, tab })}
        />
        <LegalDocumentsModal
          isOpen={legalModalState.isOpen}
          initialTab={legalModalState.tab}
          onClose={() => setLegalModalState((prev) => ({ ...prev, isOpen: false }))}
        />
      </MotionConfig>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="app-shell" style={{ minHeight: '100vh', display: 'flex', background: '#f7f8fa' }}>
        <AppSidebar
          activeTab={activeTab}
          onSelectTab={(tab: SidebarTabId) => {
            handleConfirmClassChange(true);
            setActiveTab(tab);
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          schoolProfile={schoolProfile}
          quota={quota}
          bankCount={bankList.length}
          onOpenClassModal={() => setIsClassModalOpen(true)}
          onOpenSchoolModal={() => setIsSchoolModalOpen(true)}
          onOpenLicenseModal={() => {
            setOpenLicenseInUpgradeMode(false);
            setIsLicenseModalOpen(true);
          }}
          onOpenUpgradeMitra={() => {
            setOpenLicenseInUpgradeMode(true);
            setIsLicenseModalOpen(true);
          }}
          onOpenGuideModal={handleOpenPanduanPage}
          onOpenHelpModal={() => setIsHelpModalOpen(true)}
          isMobileOpen={isMobileSidebarOpen}
          onCloseMobile={() => setIsMobileSidebarOpen(false)}
          returnFocusRef={mobileMenuButtonRef}
        />

        <div className="app-content-column" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <TopHeader
            pageSection={headerInfo.section}
            pageTitle={headerInfo.title}
            pageSubtitle={headerInfo.subtitle}
            schoolProfile={schoolProfile}
            onOpenSchoolModal={() => setIsSchoolModalOpen(true)}
            onOpenLicenseModal={() => setIsLicenseModalOpen(true)}
            onOpenGuideModal={handleOpenPanduanPage}
            onOpenHelpModal={() => setIsHelpModalOpen(true)}
            isPro={isLicensed(quota.tier)}
            storageStatus={storageStatus}
            onToggleMobileSidebar={() => setIsMobileSidebarOpen(!isMobileSidebarOpen)}
            mobileMenuButtonRef={mobileMenuButtonRef}
          />

        <main className="app-main-container" style={{ flex: 1, minWidth: 0, padding: '24px 28px 80px', maxWidth: 1240, width: '100%', margin: '0 auto' }}>
          <AppErrorBanner
            message={errorMessage}
            onDismiss={() => {
              setErrorMessage(null);
              setLastFailedGen(null);
            }}
          />
          {errorMessage && lastFailedGen && (
            <div
              className="no-print"
              style={{
                marginBottom: 16,
                padding: '12px 16px',
                borderRadius: 10,
                background: '#fff7ed',
                border: '1px solid #fed7aa',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
              }}
            >
              <span style={{ fontSize: 13, color: '#9a3412', fontWeight: 600 }}>
                Layanan AI gagal/offline. Pilih untuk mencoba AI kembali atau menyusun draf cadangan terstruktur:
              </span>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-sm btn-outline"
                  disabled={isLoading || isLoadingRangkuman}
                  onClick={() => {
                    if (lastFailedGen.kind === 'assessment') {
                      handleGenerate({ ...lastFailedGen.req, allowOfflineFallback: false });
                    } else {
                      handleGenerateRangkuman({ ...lastFailedGen.req, allowOfflineFallback: false });
                    }
                  }}
                >
                  Coba AI Lagi
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={isLoading || isLoadingRangkuman}
                  onClick={() => {
                    if (lastFailedGen.kind === 'assessment') {
                      handleGenerate({ ...lastFailedGen.req, allowOfflineFallback: true });
                    } else {
                      handleGenerateRangkuman({ ...lastFailedGen.req, allowOfflineFallback: true });
                    }
                  }}
                >
                  Gunakan Draf Cadangan Offline
                </button>
              </div>
            </div>
          )}

          <BackToHubButton
            visible={isViewingDoc}
            onBack={() => {
              setActiveTab('tp_list');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />

          {isClassHubSubTab && (
            <div className="animate-view-enter" key={activeTab}>
              <ClassSemesterHub
                schoolProfile={schoolProfile}
                onUpdateProfile={syncProfileUpdate}
                onOpenSchoolModal={() => setIsSchoolModalOpen(true)}
                onOpenLicenseModal={() => setIsLicenseModalOpen(true)}
                onInstantGenerateAssessment={handleInstantGenerateAssessmentFromTP}
                onInstantGenerateRangkuman={handleInstantGenerateRangkumanFromTP}
                onOpenModulAjar={handleOpenModulAjar}
                onOpenLKPD={handleOpenLKPD}
                onCustomAssessmentForm={handleSelectTPForAssessment}
                onCustomRangkumanForm={handleSelectTPForRangkuman}
                isGeneratingAssessment={isLoading}
                isGeneratingRangkuman={isLoadingRangkuman}
                initialConfirmed={isClassConfirmed}
                onConfirmChange={handleConfirmClassChange}
                activeSubTab={activeTab as any}
                onSelectSubTab={(tab) => {
                  handleConfirmClassChange(true);
                  setActiveTab(tab as any);
                }}
                activeModulAjar={currentModulAjar}
                activeLKPD={currentLKPD}
              />
            </div>
          )}

          <Suspense
            fallback={
              <div style={{ padding: '48px 24px', textAlign: 'center', color: '#64748b', fontWeight: 600 }}>
                Memuat tampilan dokumen...
              </div>
            }
          >
            {activeTab === 'rekap_nilai' && (
              <div className="animate-view-enter" key="rekap_nilai">
                <RekapNilaiPage
                  schoolProfile={schoolProfile}
                  onUpdateProfile={syncProfileUpdate}
                  onOpenClassModal={() => setIsClassModalOpen(true)}
                  onNavigateTab={(tab) => {
                    handleConfirmClassChange(true);
                    setActiveTab(tab as AppTab);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  onToast={triggerAppToast}
                />
              </div>
            )}

            {activeTab === 'supervisi' && (
              <div className="animate-view-enter" key="supervisi">
                <PaketSupervisiDashboard
                  schoolProfile={schoolProfile}
                  tpList={activeTPList}
                  kelasHarian={activeKelasHarian}
                  onBackToClassHub={() => setActiveTab('tp_list')}
                  onToast={triggerAppToast}
                  activeModulAjar={currentModulAjar}
                  activeLKPD={currentLKPD}
                />
              </div>
            )}

            {activeTab === 'ujian_semester' && (
              <div className="animate-view-enter" key="ujian_semester">
                <NaskahUjianSemesterView profile={schoolProfile} tpList={activeTPList} />
              </div>
            )}

            {activeTab === 'p5_project' && (
              <div className="animate-view-enter" key="p5_project">
                <P5ProjectView profile={schoolProfile} kelasHarian={activeKelasHarian} />
              </div>
            )}

            {activeTab === 'bank' && (
              <div className="animate-view-enter" key="bank">
                <BankSoalView
                  bankList={bankList}
                  schoolProfile={schoolProfile}
                  onSelectAssessment={handleSelectFromBank}
                  onDeleteAssessment={handleDeleteFromBank}
                  onGoToGenerator={() => setActiveTab('generator')}
                />
              </div>
            )}

            {activeTab === 'generator' && (
              <div className="animate-view-enter" key="generator">
                <GeneratorForm
                  onGenerate={handleGenerate}
                  isLoading={isLoading}
                  schoolProfile={schoolProfile}
                  prefillData={prefillAssessment}
                />
              </div>
            )}

            {activeTab === 'rangkuman_gen' && (
              <div className="animate-view-enter" key="rangkuman_gen">
                <RangkumanGenerator
                  onGenerate={handleGenerateRangkuman}
                  isLoading={isLoadingRangkuman}
                  schoolProfile={schoolProfile}
                  prefillData={prefillRangkuman}
                />
              </div>
            )}

            {(activeTab === 'worksheet' || activeTab === 'kisi_kisi' || activeTab === 'teacher_guide') &&
              currentAssessment && (
                <div className="animate-view-enter" key={activeTab}>
                  <AssessmentViewer
                    assessment={currentAssessment}
                    mode={activeTab}
                    quota={quota}
                    schoolProfile={schoolProfile}
                    onPrint={handlePrint}
                    onUpdateAssessment={handleUpdateAssessment}
                    onSwitchMode={(m) => setActiveTab(m)}
                    onCreateRangkumanFromAssessment={handleCreateRangkumanFromAssessment}
                    onBackToClassHub={() => setActiveTab('tp_list')}
                  />
                </div>
              )}

            {activeTab === 'modul_ajar' && currentModulAjar && (
              <div className="animate-view-enter" key="modul_ajar">
                <ModulAjarViewer
                  modul={currentModulAjar}
                  schoolProfile={schoolProfile}
                  customTP={activeTP}
                  onPrint={handlePrint}
                  onBackToClassHub={() => setActiveTab('tp_list')}
                  onDraftSaved={(doc) => setCurrentModulAjar(doc)}
                  onOpenLKPDStudio={(tpItem, opts) =>
                    handleOpenLKPD(tpItem, schoolProfile, opts)
                  }
                />
              </div>
            )}

            {activeTab === 'lkpd' && currentLKPD && (
              <div className="animate-view-enter" key="lkpd">
                <LKPDViewer
                  lkpd={currentLKPD}
                  schoolProfile={schoolProfile}
                  customTP={activeTP}
                  onPrint={handlePrint}
                  onBackToClassHub={() => setActiveTab('tp_list')}
                  onDraftSaved={(doc) => setCurrentLKPD(doc)}
                />
              </div>
            )}

            {activeTab === 'rangkuman_view' && currentRangkuman && (
              <div className="animate-view-enter" key="rangkuman_view">
                <RangkumanViewer
                  rangkuman={currentRangkuman}
                  schoolProfile={schoolProfile}
                  onPrint={handlePrint}
                  onGoToGenerator={() => setActiveTab('rangkuman_gen')}
                  onCreateAssessmentFromRangkuman={handleCreateAssessmentFromRangkuman}
                  onBackToClassHub={() => setActiveTab('tp_list')}
                  onUpdateRangkuman={(updated) => {
                    setCurrentRangkuman(updated);
                    saveToBankRangkuman(updated);
                  }}
                />
              </div>
            )}
          </Suspense>
        </main>

        <AppFooter
          onOpenClassModal={() => setIsClassModalOpen(true)}
          onOpenSchoolModal={() => setIsSchoolModalOpen(true)}
          onOpenLicenseModal={() => setIsLicenseModalOpen(true)}
          onOpenGuideModal={handleOpenPanduanPage}
          onOpenHelpModal={() => setIsHelpModalOpen(true)}
          onOpenLegalModal={(tab) => setLegalModalState({ isOpen: true, tab })}
        />
      </div>

      <MobileBottomNav
        activeTab={activeTab}
        onSelectTab={(tab) => {
          handleConfirmClassChange(true);
          setActiveTab(tab);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        onOpenMobileMenu={() => setIsMobileSidebarOpen(true)}
      />

      <ClassSelectorModal
        isOpen={isClassModalOpen}
        onClose={() => setIsClassModalOpen(false)}
        schoolProfile={schoolProfile}
        onUpdateProfile={(prof) => {
          syncProfileUpdate(prof);
          handleConfirmClassChange(true);
        }}
        onToast={triggerAppToast}
      />

      <SchoolProfileModal
        isOpen={isSchoolModalOpen}
        onClose={() => setIsSchoolModalOpen(false)}
        profile={schoolProfile}
        onUpdateProfile={syncProfileUpdate}
      />

      <LicenseModal
        isOpen={isLicenseModalOpen}
        onClose={() => {
          setIsLicenseModalOpen(false);
          setOpenLicenseInUpgradeMode(false);
        }}
        quota={quota}
        initialWhatsAppModalPlanId={openLicenseInUpgradeMode ? 'reseller_one_time' : null}
        onUpdateQuota={(newQ) => {
          setQuota(newQ);
          if (isLicensed(newQ.tier)) {
            setErrorMessage(null);
          }
        }}
        onLoggedOut={(msg) => {
          setLoginNotice({ text: msg, isError: false });
          setIsLicenseModalOpen(false);
          setOpenLicenseInUpgradeMode(false);
        }}
        onRestoredFromCloud={handleReloadFromCloudRestore}
        onOpenLegalModal={(tab) => setLegalModalState({ isOpen: true, tab })}
        onOpenPartnerPortal={handleOpenPartnerPortal}
      />

      <LegalDocumentsModal
        isOpen={legalModalState.isOpen}
        initialTab={legalModalState.tab}
        onClose={() => setLegalModalState((prev) => ({ ...prev, isOpen: false }))}
      />

      <HelpFeedbackModal
        isOpen={isHelpModalOpen}
        onClose={() => setIsHelpModalOpen(false)}
        onOpenGuide={handleOpenPanduanPage}
        activeTabName={headerInfo.title}
        activeTabId={activeTab}
        schoolProfile={schoolProfile}
        deviceId={quota.deviceId}
        isPro={isLicensed(quota.tier)}
      />

        <AppToastBanner message={appToast} />
      </div>
    </MotionConfig>
  );
}

export default App;
