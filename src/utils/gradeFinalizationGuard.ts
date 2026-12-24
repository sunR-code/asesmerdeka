import type {
  BuktiAsesmenSubTP,
  KelasHarianData,
  NilaiSiswaItem,
  StatusFinalisasiRapor,
} from '../types/kelasHarian';

export type ScoreMutationAction =
  | 'update_formatif'
  | 'delete_formatif'
  | 'update_sumatif'
  | 'delete_sumatif'
  | 'update_weight_policy'
  | 'add_initial_evidence'
  | 'delete_evidence'
  | 'update_deskripsi'
  | 'update_catatan_guru'
  | 'fill_empty_scores'
  | 'apply_sample_scores'
  | 'reset_roster_scores'
  | 'ledger_upsert_record'
  | 'ledger_delete_record'
  | 'ledger_sync_auto'
  | 'ledger_excel_import';

export interface FinalizationGuardDecision {
  allowed: boolean;
  code?: 'FINALIZED_SCORE_LOCKED';
  siswaId: string;
  statusRapor?: StatusFinalisasiRapor;
  finalizedAt?: string;
  action: ScoreMutationAction;
  reason?: string;
}

export interface ScoreMutationResult {
  ok: boolean;
  blocked: boolean;
  code?:
    | 'FINALIZED_SCORE_LOCKED'
    | 'STUDENT_NOT_FOUND'
    | 'INVALID_SCORE'
    | 'INVALID_WEIGHT_POLICY'
    | 'EVIDENCE_PROTECTED'
    | 'ROSTER_FINALIZED_LOCKED'
    | 'NOT_FINALIZED'
    | 'REOPEN_REASON_REQUIRED';
  message: string;
  updated: KelasHarianData;
  affectedSiswaIds?: string[];
  skippedFinalizedSiswaIds?: string[];
}

export class FinalizedScoreLockedError extends Error {
  readonly code = 'FINALIZED_SCORE_LOCKED' as const;
  readonly siswaId: string;
  readonly action: ScoreMutationAction;
  readonly finalizedAt?: string;

  constructor(
    message: string,
    params: { siswaId: string; action: ScoreMutationAction; finalizedAt?: string }
  ) {
    super(message);
    this.name = 'FinalizedScoreLockedError';
    this.siswaId = params.siswaId;
    this.action = params.action;
    this.finalizedAt = params.finalizedAt;
  }
}

export function isNilaiItemFinalized(
  item?: Pick<NilaiSiswaItem, 'statusRapor'> | null
): boolean {
  return item?.statusRapor === 'final';
}

export function checkScoreMutationAllowed(
  item: Pick<NilaiSiswaItem, 'siswaId' | 'nama' | 'statusRapor' | 'finalizedAt'> | undefined | null,
  action: ScoreMutationAction,
  options?: { isNonDestructiveReassessment?: boolean }
): FinalizationGuardDecision {
  if (!item || item.statusRapor !== 'final') {
    return {
      allowed: true,
      siswaId: item?.siswaId || '',
      statusRapor: item?.statusRapor,
      finalizedAt: item?.finalizedAt,
      action,
    };
  }

  // Reassessment / dokumentasi remedial bersifat append-only non-destruktif tanpa menyentuh nilai akhir/deskripsi final.
  if (
    options?.isNonDestructiveReassessment === true &&
    (action === 'add_initial_evidence' ||
      action === 'ledger_upsert_record' ||
      action === 'ledger_sync_auto')
  ) {
    return {
      allowed: true,
      siswaId: item.siswaId,
      statusRapor: item.statusRapor,
      finalizedAt: item.finalizedAt,
      action,
    };
  }

  const labelNama = item.nama ? `"${item.nama}" ` : '';
  return {
    allowed: false,
    code: 'FINALIZED_SCORE_LOCKED',
    siswaId: item.siswaId,
    statusRapor: item.statusRapor,
    finalizedAt: item.finalizedAt,
    action,
    reason: `Nilai dan e-Rapor siswa ${labelNama}berstatus Final dan terkunci. Buka kunci terlebih dahulu melalui tab e-Rapor bila diperlukan revisi resmi.`,
  };
}

export function assertScoreMutationAllowed(
  item: Pick<NilaiSiswaItem, 'siswaId' | 'nama' | 'statusRapor' | 'finalizedAt'> | undefined | null,
  action: ScoreMutationAction,
  options?: { isNonDestructiveReassessment?: boolean }
): void {
  const decision = checkScoreMutationAllowed(item, action, options);
  if (!decision.allowed) {
    throw new FinalizedScoreLockedError(
      decision.reason || 'Nilai siswa berstatus Final dan terkunci.',
      {
        siswaId: decision.siswaId,
        action: decision.action,
        finalizedAt: decision.finalizedAt,
      }
    );
  }
}

function canonicalFormatifString(
  map?: { [kodeTP: string]: number | null | undefined } | null
): string {
  if (!map || typeof map !== 'object') return '{}';
  const keys = Object.keys(map)
    .filter((k) => typeof map[k] === 'number' && !Number.isNaN(map[k] as number))
    .sort();
  return JSON.stringify(keys.map((k) => [k, map[k]]));
}

function canonicalValue(val: unknown): string {
  if (val === undefined) return 'undefined';
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map((v) => canonicalValue(v)).join(',')}]`;
  const obj = val as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalValue(obj[k])}`).join(',')}}`;
}

function normalizeNullableScore(val: number | null | undefined): number | null {
  return typeof val === 'number' && !Number.isNaN(val) ? val : null;
}

function checkProtectedEvidencesPreserved(
  prevList: BuktiAsesmenSubTP[] | undefined,
  nextList: BuktiAsesmenSubTP[] | undefined
): string | null {
  const prevArr = Array.isArray(prevList) ? prevList : [];
  const nextArr = Array.isArray(nextList) ? nextList : [];
  const nextById = new Map<string, BuktiAsesmenSubTP>();
  for (const ev of nextArr) {
    if (ev?.id) nextById.set(ev.id, ev);
  }

  const prevIds = new Set<string>();
  for (const prevEv of prevArr) {
    prevIds.add(prevEv.id);
    const matching = nextById.get(prevEv.id);
    if (!matching) {
      return `Bukti asesmen (${prevEv.id}) pada siswa berstatus Final tidak dapat dihapus.`;
    }
    if (canonicalValue(prevEv) !== canonicalValue(matching)) {
      return `Bukti asesmen (${prevEv.id}) pada siswa berstatus Final tidak dapat diubah.`;
    }
  }

  for (const nextEv of nextArr) {
    if (!prevIds.has(nextEv.id) && nextEv.peranBukti !== 'reassessment') {
      return `Penambahan bukti asesmen awal baru (${nextEv.id}) pada siswa berstatus Final ditolak; gunakan jalur reassessment atau buka kunci rapor terlebih dahulu.`;
    }
  }

  return null;
}

export function detectFinalizedScoreTampering(
  persisted: KelasHarianData | null | undefined,
  next: KelasHarianData
): { tampered: boolean; siswaId?: string; nama?: string; reason?: string } {
  if (!persisted || !Array.isArray(persisted.daftarNilai) || persisted.daftarNilai.length === 0) {
    return { tampered: false };
  }

  const nextById = new Map<string, NilaiSiswaItem>(
    (Array.isArray(next.daftarNilai) ? next.daftarNilai : []).map((n) => [n.siswaId, n])
  );

  for (const prevRow of persisted.daftarNilai) {
    if (prevRow.statusRapor !== 'final') continue;
    const studentLabel = prevRow.nama ? `"${prevRow.nama}"` : `(${prevRow.siswaId})`;

    const nextRow = nextById.get(prevRow.siswaId);
    if (!nextRow) {
      return {
        tampered: true,
        siswaId: prevRow.siswaId,
        nama: prevRow.nama,
        reason: `Nilai siswa berstatus Final ${studentLabel} tidak dapat dihapus secara langsung.`,
      };
    }

    const fmtUnchanged =
      canonicalFormatifString(prevRow.nilaiFormatif) === canonicalFormatifString(nextRow.nilaiFormatif);
    const stsUnchanged =
      normalizeNullableScore(prevRow.nilaiSTS) === normalizeNullableScore(nextRow.nilaiSTS);
    const sasUnchanged =
      normalizeNullableScore(prevRow.nilaiSAS) === normalizeNullableScore(nextRow.nilaiSAS);
    const prkUnchanged =
      normalizeNullableScore(prevRow.nilaiPraktik) === normalizeNullableScore(nextRow.nilaiPraktik);
    const naUnchanged =
      normalizeNullableScore(prevRow.nilaiAkhir) === normalizeNullableScore(nextRow.nilaiAkhir);
    const predUnchanged = (prevRow.predikatKKTP || '') === (nextRow.predikatKKTP || '');
    const descUnchanged = (prevRow.deskripsiRapor || '') === (nextRow.deskripsiRapor || '');
    const noteUnchanged = (prevRow.catatanGuru || '') === (nextRow.catatanGuru || '');
    const evidenceErr = checkProtectedEvidencesPreserved(
      prevRow.buktiAsesmenSubTP,
      nextRow.buktiAsesmenSubTP
    );

    const coreContentIntact =
      fmtUnchanged &&
      stsUnchanged &&
      sasUnchanged &&
      prkUnchanged &&
      naUnchanged &&
      predUnchanged &&
      descUnchanged &&
      noteUnchanged &&
      evidenceErr === null;

    if (!coreContentIntact) {
      return {
        tampered: true,
        siswaId: prevRow.siswaId,
        nama: prevRow.nama,
        reason:
          evidenceErr ||
          `Perubahan nilai, predikat, deskripsi, atau catatan pada siswa berstatus Final ${studentLabel} ditolak. Buka kunci rapor terlebih dahulu bila hendak merevisi.`,
      };
    }
  }

  return { tampered: false };
}
