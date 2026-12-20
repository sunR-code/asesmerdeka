import type { SiswaItem } from '../types/kelasHarian';
import { hashIdentifier32 } from './storageIdentity';

export type RosterImportMode = 'replace' | 'merge';

export type StudentIdentityResolutionStatus =
  | 'matched_existing'
  | 'new_student'
  | 'duplicate_nis'
  | 'duplicate_nisn'
  | 'duplicate_in_file'
  | 'ambiguous_identity'
  | 'identity_conflict'
  | 'invalid';

export type StudentManualResolutionChoice =
  | { action: 'link_existing'; siswaId: string }
  | { action: 'create_new' }
  | { action: 'skip' };

export interface ResolvedStudentImportRow {
  rowIndex: number;
  incoming: SiswaItem;
  resolvedSiswa: SiswaItem | null;
  status: StudentIdentityResolutionStatus;
  matchedBy?: 'siswaId' | 'nisn' | 'nis' | 'manual_link';
  matchedExistingSiswa?: SiswaItem;
  candidateExistingSiswa?: SiswaItem[];
  message?: string;
}

export interface RosterIdentityResolutionResult {
  ok: boolean;
  canApplySafely: boolean;
  mode: RosterImportMode;
  rows: ResolvedStudentImportRow[];
  resolvedStudents: SiswaItem[];
  matchedCount: number;
  newCount: number;
  duplicateCount: number;
  ambiguousRows: ResolvedStudentImportRow[];
  conflictRows: ResolvedStudentImportRow[];
  invalidRows: ResolvedStudentImportRow[];
  errors: string[];
  warnings: string[];
}

function isEphemeralPreviewId(id: string): boolean {
  return !id || id.startsWith('siswa_imp_preview_');
}

export function generateStableStudentId(existingIds: Set<string>, seed?: string): string {
  const token = hashIdentifier32(seed || `${Date.now()}_${existingIds.size + 1}`);
  let seq = existingIds.size + 1;
  let candidate = `siswa_imp_${token}_${seq}`;
  while (existingIds.has(candidate)) {
    seq += 1;
    candidate = `siswa_imp_${token}_${seq}`;
  }
  existingIds.add(candidate);
  return candidate;
}

function buildResolvedActiveStudent(
  incoming: SiswaItem,
  resolvedId: string,
  noUrut: number,
  existingMatch?: SiswaItem
): SiswaItem {
  return {
    ...incoming,
    id: resolvedId,
    noUrut,
    nis: (incoming.nis || '').trim(),
    nisn: (incoming.nisn || '').trim() || existingMatch?.nisn || undefined,
    nama: (incoming.nama || '').trim(),
    statusAktif: 'aktif',
  };
}

/**
 * Menentukan identitas siswa secara deterministik saat impor roster.
 * Prioritas pencocokan:
 * 1. `siswaId` internal yang sudah dikenal (bukan ID preview).
 * 2. `nisn` non-kosong yang unik.
 * 3. `nis` non-kosong yang unik.
 * Dilarang keras mencocokkan siswa otomatis hanya berdasarkan `nama`.
 */
export function resolveStudentRosterImport(
  incomingRows: SiswaItem[],
  existingStudents: SiswaItem[],
  options?: {
    mode?: RosterImportMode;
    existingArchived?: SiswaItem[];
    isExistingSimulated?: boolean;
    manualResolutions?: Record<number, StudentManualResolutionChoice>;
  }
): RosterIdentityResolutionResult {
  const mode: RosterImportMode = options?.mode === 'merge' ? 'merge' : 'replace';
  const isSimulated = Boolean(options?.isExistingSimulated);
  const manualResolutions = options?.manualResolutions || {};

  const activePool = isSimulated ? [] : Array.isArray(existingStudents) ? existingStudents : [];
  const archivedPool = isSimulated
    ? []
    : Array.isArray(options?.existingArchived)
    ? options.existingArchived
    : [];
  const activeIdSet = new Set(activePool.map((s) => s.id));
  const combinedPool = [...activePool, ...archivedPool];

  const byId = new Map<string, SiswaItem>();
  const byNisn = new Map<string, SiswaItem[]>();
  const byNis = new Map<string, SiswaItem[]>();
  const byLowerName = new Map<string, SiswaItem[]>();
  const usedIds = new Set<string>(combinedPool.map((s) => s.id).filter(Boolean));

  for (const s of combinedPool) {
    if (s.id) byId.set(s.id, s);
    const nisn = (s.nisn || '').trim();
    if (nisn) {
      const list = byNisn.get(nisn) || [];
      list.push(s);
      byNisn.set(nisn, list);
    }
    const nis = (s.nis || '').trim();
    if (nis) {
      const list = byNis.get(nis) || [];
      list.push(s);
      byNis.set(nis, list);
    }
    const lowerName = (s.nama || '').trim().toLowerCase();
    if (lowerName) {
      const list = byLowerName.get(lowerName) || [];
      list.push(s);
      byLowerName.set(lowerName, list);
    }
  }

  const seenNisInFile = new Map<string, number>();
  const seenNisnInFile = new Map<string, number>();
  const seenUnnamedInFile = new Map<string, number>();
  const claimedExistingIds = new Set<string>();

  const resolvedRows: ResolvedStudentImportRow[] = [];
  const resolvedStudents: SiswaItem[] = [];
  let matchedCount = 0;
  let newCount = 0;
  let duplicateCount = 0;

  incomingRows.forEach((rawStudent, idx) => {
    const rowIndex = idx + 1;
    const nama = (rawStudent.nama || '').trim();
    const nis = (rawStudent.nis || '').trim();
    const nisn = (rawStudent.nisn || '').trim();
    const rawId = (rawStudent.id || '').trim();

    const normalizedIncoming: SiswaItem = {
      ...rawStudent,
      nama,
      nis,
      nisn: nisn || undefined,
      statusAktif: rawStudent.statusAktif || 'aktif',
    };

    if (!nama || nama.length < 2) {
      resolvedRows.push({
        rowIndex,
        incoming: normalizedIncoming,
        resolvedSiswa: null,
        status: 'invalid',
        message: 'Nama siswa kosong atau kurang dari 2 huruf.',
      });
      return;
    }

    if (nis && seenNisInFile.has(nis)) {
      duplicateCount++;
      resolvedRows.push({
        rowIndex,
        incoming: normalizedIncoming,
        resolvedSiswa: null,
        status: 'duplicate_in_file',
        message: `NIS "${nis}" ganda di dalam daftar impor (baris ke-${seenNisInFile.get(nis)}).`,
      });
      return;
    }

    if (nisn && seenNisnInFile.has(nisn)) {
      duplicateCount++;
      resolvedRows.push({
        rowIndex,
        incoming: normalizedIncoming,
        resolvedSiswa: null,
        status: 'duplicate_in_file',
        message: `NISN "${nisn}" ganda di dalam daftar impor (baris ke-${seenNisnInFile.get(nisn)}).`,
      });
      return;
    }

    if (nis) seenNisInFile.set(nis, rowIndex);
    if (nisn) seenNisnInFile.set(nisn, rowIndex);

    // 1. Cek resolusi manual eksplisit bila disediakan oleh guru
    const manualChoice = manualResolutions[rowIndex];
    if (manualChoice) {
      if (manualChoice.action === 'skip') {
        resolvedRows.push({
          rowIndex,
          incoming: normalizedIncoming,
          resolvedSiswa: null,
          status: 'invalid',
          message: 'Baris dilewati sesuai pilihan tinjauan guru.',
        });
        return;
      }
      if (manualChoice.action === 'link_existing') {
        const target = byId.get(manualChoice.siswaId);
        if (!target || claimedExistingIds.has(target.id)) {
          resolvedRows.push({
            rowIndex,
            incoming: normalizedIncoming,
            resolvedSiswa: null,
            status: 'identity_conflict',
            message: `Target siswa manual (${manualChoice.siswaId}) tidak valid atau sudah dipasangkan ke baris lain.`,
          });
          return;
        }
        claimedExistingIds.add(target.id);
        const finalStudent = buildResolvedActiveStudent(
          normalizedIncoming,
          target.id,
          resolvedStudents.length + 1,
          target
        );
        matchedCount++;
        resolvedStudents.push(finalStudent);
        resolvedRows.push({
          rowIndex,
          incoming: normalizedIncoming,
          resolvedSiswa: finalStudent,
          status: 'matched_existing',
          matchedBy: 'manual_link',
          matchedExistingSiswa: target,
          message: `Ditautkan manual ke identitas "${target.nama}" (${target.id}).`,
        });
        return;
      }
      if (manualChoice.action === 'create_new') {
        const freshId = generateStableStudentId(usedIds, `${nisn}|${nis}|${nama}|manual_${rowIndex}`);
        const finalStudent = buildResolvedActiveStudent(
          normalizedIncoming,
          freshId,
          resolvedStudents.length + 1
        );
        newCount++;
        resolvedStudents.push(finalStudent);
        resolvedRows.push({
          rowIndex,
          incoming: normalizedIncoming,
          resolvedSiswa: finalStudent,
          status: 'new_student',
          message: 'Dibuat sebagai siswa baru sesuai konfirmasi guru.',
        });
        return;
      }
    }

    // 2. Saat menimpa dataset simulasi, jangan pernah menautkan ke ID/NIS dummy bawaan (AUD-214)
    if (isSimulated) {
      const preservedOrFreshId = !isEphemeralPreviewId(rawId)
        ? rawId
        : generateStableStudentId(usedIds, `real|${nisn}|${nis}|${nama}|${rowIndex}`);
      usedIds.add(preservedOrFreshId);
      const finalStudent = buildResolvedActiveStudent(
        normalizedIncoming,
        preservedOrFreshId,
        resolvedStudents.length + 1
      );
      newCount++;
      resolvedStudents.push(finalStudent);
      resolvedRows.push({
        rowIndex,
        incoming: normalizedIncoming,
        resolvedSiswa: finalStudent,
        status: 'new_student',
      });
      return;
    }

    // 3. Cari kecocokan terverifikasi berdasarkan ID -> NISN -> NIS
    const idMatch = !isEphemeralPreviewId(rawId) ? byId.get(rawId) : undefined;
    const nisnMatches = nisn ? byNisn.get(nisn) || [] : [];
    const nisMatches = nis ? byNis.get(nis) || [] : [];

    if (nisnMatches.length > 1) {
      resolvedRows.push({
        rowIndex,
        incoming: normalizedIncoming,
        resolvedSiswa: null,
        status: 'ambiguous_identity',
        candidateExistingSiswa: nisnMatches,
        message: `NISN "${nisn}" dimiliki lebih dari satu siswa di rombel (${nisnMatches.map((s) => s.nama).join(', ')}). Konfirmasi manual diperlukan.`,
      });
      return;
    }

    if (nisMatches.length > 1) {
      resolvedRows.push({
        rowIndex,
        incoming: normalizedIncoming,
        resolvedSiswa: null,
        status: 'ambiguous_identity',
        candidateExistingSiswa: nisMatches,
        message: `NIS "${nis}" dimiliki lebih dari satu siswa di rombel (${nisMatches.map((s) => s.nama).join(', ')}). Konfirmasi manual diperlukan.`,
      });
      return;
    }

    const nisnMatch = nisnMatches.length === 1 ? nisnMatches[0] : undefined;
    const nisMatch = nisMatches.length === 1 ? nisMatches[0] : undefined;

    // Deteksi konflik antar-pengidentifikasi (misal ID/NISN/NIS mengarah ke siswa berbeda)
    const distinctMatchedIds = new Set<string>();
    if (idMatch) distinctMatchedIds.add(idMatch.id);
    if (nisnMatch) distinctMatchedIds.add(nisnMatch.id);
    if (nisMatch) distinctMatchedIds.add(nisMatch.id);

    if (distinctMatchedIds.size > 1) {
      const candidates = [idMatch, nisnMatch, nisMatch].filter((s): s is SiswaItem => Boolean(s));
      resolvedRows.push({
        rowIndex,
        incoming: normalizedIncoming,
        resolvedSiswa: null,
        status: 'identity_conflict',
        candidateExistingSiswa: candidates,
        message: `Konflik identitas untuk "${nama}": siswaId/NISN/NIS mengarah ke catatan siswa yang berbeda.`,
      });
      return;
    }

    const uniqueMatch = idMatch || nisnMatch || nisMatch;
    const matchedBy: 'siswaId' | 'nisn' | 'nis' | undefined = idMatch
      ? 'siswaId'
      : nisnMatch
      ? 'nisn'
      : nisMatch
      ? 'nis'
      : undefined;

    if (uniqueMatch) {
      // Cek konflik antara pengidentifikasi yang dikirim dan yang tersimpan di siswa cocok
      const existingNis = (uniqueMatch.nis || '').trim();
      const existingNisn = (uniqueMatch.nisn || '').trim();
      if (nis && existingNis && nis !== existingNis) {
        resolvedRows.push({
          rowIndex,
          incoming: normalizedIncoming,
          resolvedSiswa: null,
          status: 'identity_conflict',
          candidateExistingSiswa: [uniqueMatch],
          message: `Konflik NIS pada siswa "${uniqueMatch.nama}": NIS baru "${nis}" berbeda dari NIS tersimpan "${existingNis}".`,
        });
        return;
      }
      if (nisn && existingNisn && nisn !== existingNisn) {
        resolvedRows.push({
          rowIndex,
          incoming: normalizedIncoming,
          resolvedSiswa: null,
          status: 'identity_conflict',
          candidateExistingSiswa: [uniqueMatch],
          message: `Konflik NISN pada siswa "${uniqueMatch.nama}": NISN baru "${nisn}" berbeda dari NISN tersimpan "${existingNisn}".`,
        });
        return;
      }

      if (claimedExistingIds.has(uniqueMatch.id)) {
        duplicateCount++;
        resolvedRows.push({
          rowIndex,
          incoming: normalizedIncoming,
          resolvedSiswa: null,
          status: 'duplicate_in_file',
          message: `Siswa "${uniqueMatch.nama}" (${uniqueMatch.id}) muncul ganda dalam daftar impor.`,
        });
        return;
      }

      // Dalam mode merge, kecocokan terhadap siswa aktif dilaporkan sebagai duplikat yang dilewati
      if (mode === 'merge' && activeIdSet.has(uniqueMatch.id)) {
        duplicateCount++;
        const isNisnDup = matchedBy === 'nisn';
        resolvedRows.push({
          rowIndex,
          incoming: normalizedIncoming,
          resolvedSiswa: null,
          status: isNisnDup ? 'duplicate_nisn' : 'duplicate_nis',
          matchedBy,
          matchedExistingSiswa: uniqueMatch,
          message: isNisnDup
            ? `NISN "${nisn}" sudah ada di rombel (${uniqueMatch.nama}).`
            : `NIS "${nis || uniqueMatch.nis}" sudah ada di rombel (${uniqueMatch.nama}).`,
        });
        return;
      }

      claimedExistingIds.add(uniqueMatch.id);
      const preservedStudent = buildResolvedActiveStudent(
        normalizedIncoming,
        uniqueMatch.id,
        resolvedStudents.length + 1,
        uniqueMatch
      );
      matchedCount++;
      resolvedStudents.push(preservedStudent);
      resolvedRows.push({
        rowIndex,
        incoming: normalizedIncoming,
        resolvedSiswa: preservedStudent,
        status: 'matched_existing',
        matchedBy,
        matchedExistingSiswa: uniqueMatch,
        message:
          uniqueMatch.nama.trim().toLowerCase() !== nama.toLowerCase()
            ? `ID ${uniqueMatch.id} dipertahankan (sebelumnya "${uniqueMatch.nama}").`
            : `ID ${uniqueMatch.id} dipertahankan.`,
      });
      return;
    }

    // 4. Tidak ada ID/NISN/NIS yang cocok: periksa ambiguitas bila NIS & NISN kosong
    const lowerName = nama.toLowerCase();
    if (!nis && !nisn) {
      const sameNameExisting = byLowerName.get(lowerName) || [];
      if (sameNameExisting.length > 0) {
        resolvedRows.push({
          rowIndex,
          incoming: normalizedIncoming,
          resolvedSiswa: null,
          status: 'ambiguous_identity',
          candidateExistingSiswa: sameNameExisting,
          message: `Siswa "${nama}" tidak memiliki NIS/NISN, tetapi nama yang sama sudah ada di rombel (${sameNameExisting.length} kandidat). Pencocokan otomatis berbasis nama ditolak demi keamanan data nilai; lengkapi NIS/NISN atau lakukan penautan manual.`,
        });
        return;
      }

      if (seenUnnamedInFile.has(lowerName)) {
        resolvedRows.push({
          rowIndex,
          incoming: normalizedIncoming,
          resolvedSiswa: null,
          status: 'ambiguous_identity',
          message: `Terdapat lebih dari satu baris bernama "${nama}" tanpa NIS/NISN dalam file impor (baris ke-${seenUnnamedInFile.get(lowerName)}). Lengkapi NIS/NISN agar identitas siswa tidak tertukar.`,
        });
        return;
      }
      seenUnnamedInFile.set(lowerName, rowIndex);
    }

    // 5. Siswa benar-benar baru -> hasilkan ID baru yang stabil & unik
    const newId =
      !isEphemeralPreviewId(rawId) && !usedIds.has(rawId)
        ? rawId
        : generateStableStudentId(usedIds, `${nisn}|${nis}|${nama}|${rowIndex}`);
    usedIds.add(newId);
    const finalNewStudent = buildResolvedActiveStudent(
      normalizedIncoming,
      newId,
      resolvedStudents.length + 1
    );
    newCount++;
    resolvedStudents.push(finalNewStudent);
    resolvedRows.push({
      rowIndex,
      incoming: normalizedIncoming,
      resolvedSiswa: finalNewStudent,
      status: 'new_student',
    });
  });

  const ambiguousRows = resolvedRows.filter((r) => r.status === 'ambiguous_identity');
  const conflictRows = resolvedRows.filter((r) => r.status === 'identity_conflict');
  const invalidRows = resolvedRows.filter((r) => r.status === 'invalid');
  const inFileDups = resolvedRows.filter((r) => r.status === 'duplicate_in_file');

  const errors: string[] = [];
  const warnings: string[] = [];

  if (ambiguousRows.length > 0) {
    errors.push(
      `${ambiguousRows.length} baris memiliki identitas ambigu (NIS/NISN kosong atau ganda) sehingga tidak dapat dipasangkan otomatis.`
    );
  }
  if (conflictRows.length > 0) {
    errors.push(
      `${conflictRows.length} baris memiliki konflik pengidentifikasi siswa (siswaId/NIS/NISN saling bertentangan).`
    );
  }
  if (inFileDups.length > 0) {
    warnings.push(`${inFileDups.length} baris duplikat ditemukan di dalam daftar impor.`);
  }

  const canApplySafely =
    ambiguousRows.length === 0 && conflictRows.length === 0 && inFileDups.length === 0;

  return {
    ok: canApplySafely && resolvedStudents.length > 0,
    canApplySafely,
    mode,
    rows: resolvedRows,
    resolvedStudents,
    matchedCount,
    newCount,
    duplicateCount,
    ambiguousRows,
    conflictRows,
    invalidRows,
    errors,
    warnings,
  };
}
