/**
 * Fase 5 (Task 14.5L) — Legacy L1–L4 Backfill Reconstructor & Diff Engine.
 *
 * Kelompok Data Lama:
 * - L1 (exempt_legacy): Master seeds, kode perpetual tanpa expiresAt, atau reseller master (RS26).
 * - L2 (annual_backfill_eligible): Akun tahunan ber-expiresAt valid yang belum memiliki
 *   manifest owned_keys:v1 atau belum terdaftar di ZSET retensi cleanup_due:v1.
 * - L3 (school_legacy_devices_audit): Lisensi sekolah ber-devices[] tanpa teacherSeats{}.
 *   Wajib review manual (tidak pernah mengarang ID guru fiktif).
 * - L4 (legacy_pin_and_orphan_scan): SCAN terpagar atas workspace :pin_<CLEAN_PIN> dan
 *   chunk :chk:* liar di dalam scope <CODE> dengan pengecualian keras asesmerdeka:shared:*.
 *
 * Invarian:
 * - `runWorkspaceRetentionBackfillDiff` 100% baca-saja (mutated: false).
 * - `applyWorkspaceRetentionBackfill` non-destruktif (tidak pernah menghapus key),
 *   diblokir di Production kecuali WORKSPACE_BACKFILL_ENABLED === 'true',
 *   memegang distributed lock SEAT + SYNC_WS, dan memakai SET ... NX agar tidak menimpa
 *   manifest yang baru ditulis Cloud Sync konkuren.
 */

import {
  RETENTION_CLEANUP_DUE_REDIS_KEY,
  LUA_SYNC_RETENTION_ZSET_SCRIPT,
  buildWorkspaceOwnedKeysRedisKey,
  computeRetentionDeadlineIso,
  computeRetentionDeadlineMs,
  createReadOnlyRetentionClient,
  deriveCustomerIdFromLicenseCode,
  fetchWithTimeout,
  isLiveProductionRuntime,
  isResellerMasterRecord,
  isSchoolLicenseFallback,
  isSharedCurriculumRedisKey,
  isValidOwnedWorkspaceKey,
  maskLicenseCodeForOutput,
  normalizeCleanCode,
  normalizeWorkspaceGeneration,
  sanitizeDiagnosticText,
  sanitizeRetentionSegment,
} from './workspaceRetention.js';
import { logRetentionBackfillEvent } from './structuredLogger.js';

export const L1_PERPETUAL_PREFIXES = ['GM26', 'SK26', 'GP26', 'SP26', 'SL26', 'DV26'];
const MAX_BACKFILL_BATCH_LIMIT = 25;
const MAX_BACKFILL_SCAN_ITERATIONS = 20;

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function extractCodePrefix(cleanCode) {
  const parts = normalizeCleanCode(cleanCode).split('-');
  if (parts.length >= 3 && (parts[1] === 'STG1' || parts[1] === 'STG2')) {
    return parts[2];
  }
  return parts[1] || '';
}

function isL1PerpetualCandidate(cleanCode, seatRecord, regItem) {
  if (isResellerMasterRecord(cleanCode, seatRecord, regItem)) {
    return { exempt: true, reason: 'RESELLER_MASTER_EXEMPT' };
  }
  const prefix = extractCodePrefix(cleanCode);
  const expiresAt = seatRecord?.expiresAt ?? regItem?.expiresAt ?? null;
  if (L1_PERPETUAL_PREFIXES.includes(prefix) && !expiresAt) {
    return { exempt: true, reason: 'PERPETUAL_LEGACY_EXEMPT' };
  }
  if (regItem?.isMasterSeed === true && !expiresAt) {
    return { exempt: true, reason: 'MASTER_SEED_EXEMPT' };
  }
  return { exempt: false, reason: null };
}

function buildDeterministicBaseKeys(cleanCode, workspaceGeneration, seatRecord) {
  const safeCode = normalizeCleanCode(cleanCode);
  const safeGen = normalizeWorkspaceGeneration(workspaceGeneration);
  const genSegment = safeGen >= 2 ? `:gen_${safeGen}` : '';
  const candidates = new Set();

  if (isSchoolLicenseFallback(safeCode, seatRecord?.maxSeats, seatRecord)) {
    const teacherSeats = isPlainObject(seatRecord?.teacherSeats) ? seatRecord.teacherSeats : {};
    for (const tKey of Object.keys(teacherSeats)) {
      const cleanTeacher = sanitizeRetentionSegment(tKey);
      if (cleanTeacher) {
        candidates.add(`asesmerdeka:sync:v1:${safeCode}${genSegment}:guru_${cleanTeacher}`);
      }
    }
  } else {
    candidates.add(`asesmerdeka:sync:v1:${safeCode}${genSegment}:MAIN`);
  }
  return Array.from(candidates);
}

async function reconstructOwnedKeysManifest({
  cleanCode,
  workspaceGeneration,
  seatRecord,
  reader,
  nowIso,
}) {
  const baseKeysToCheck = buildDeterministicBaseKeys(cleanCode, workspaceGeneration, seatRecord);
  const baseKeys = {};
  const chunkCatalog = {};
  const activeChunkKeySet = new Set();
  const issues = [];

  for (const baseKey of baseKeysToCheck) {
    if (!isValidOwnedWorkspaceKey(baseKey, cleanCode, workspaceGeneration)) {
      issues.push('INVALID_BASE_KEY_SCOPE');
      continue;
    }
    const rawBase = await reader.getRawString(baseKey);
    if (!rawBase) continue;

    let parsedBase = null;
    try {
      parsedBase = JSON.parse(rawBase);
    } catch {
      issues.push('CORRUPT_WORKSPACE_JSON');
      continue;
    }
    if (!isPlainObject(parsedBase)) {
      issues.push('CORRUPT_WORKSPACE_JSON');
      continue;
    }
    if (parsedBase.licenseCode && normalizeCleanCode(parsedBase.licenseCode) !== cleanCode) {
      issues.push('WORKSPACE_LICENSE_MISMATCH');
      continue;
    }

    const activeChunkKeys = [];
    const storageFormat = parsedBase.storageFormat === 'chunked_v1' ? 'chunked_v1' : 'inline';
    const revision = Number(parsedBase.revision) || 1;

    if (storageFormat === 'chunked_v1' && Array.isArray(parsedBase.chunkRefs)) {
      for (const ref of parsedBase.chunkRefs) {
        if (!ref || typeof ref.hash !== 'string' || !ref.hash) {
          issues.push('INVALID_ACTIVE_CHUNK_REF');
          continue;
        }
        const chunkKey = `${baseKey}:chk:${ref.hash.slice(0, 16)}`;
        if (!isValidOwnedWorkspaceKey(chunkKey, cleanCode, workspaceGeneration)) {
          issues.push('INVALID_ACTIVE_CHUNK_SCOPE');
          continue;
        }
        const rawChunk = await reader.getRawString(chunkKey);
        if (!rawChunk) {
          issues.push('MISSING_ACTIVE_CHUNK');
          continue;
        }
        let parsedChunk = null;
        try {
          parsedChunk = JSON.parse(rawChunk);
        } catch {
          issues.push('CORRUPT_ACTIVE_CHUNK_JSON');
          continue;
        }
        if (parsedChunk?.sha256 && parsedChunk.sha256 !== ref.hash) {
          issues.push('ACTIVE_CHUNK_HASH_MISMATCH');
          continue;
        }
        activeChunkKeys.push(chunkKey);
        activeChunkKeySet.add(chunkKey);
        chunkCatalog[chunkKey] = {
          baseKey,
          hash: ref.hash,
          uncompressedBytes: Number(ref.bytes) || 0,
          envelopeBytes: Buffer.byteLength(rawChunk, 'utf8'),
          state: 'active',
          firstSeenRevision: revision,
          lastReferencedRevision: revision,
          pendingRequestId: '',
          updatedAt: parsedBase.updatedAt || nowIso,
        };
      }
    }

    baseKeys[baseKey] = {
      storageFormat,
      lastRevision: revision,
      updatedAt: parsedBase.updatedAt || nowIso,
      activeChunkKeys,
    };
  }

  return {
    manifest: {
      schemaVersion: 1,
      cleanLicenseCode: cleanCode,
      customerId: seatRecord?.customerId || deriveCustomerIdFromLicenseCode(cleanCode),
      workspaceGeneration,
      baseKeys,
      chunkCatalog,
      updatedAt: nowIso,
    },
    activeChunkKeySet,
    hasWorkspaceData: Object.keys(baseKeys).length > 0,
    issues,
  };
}

/**
 * Diff read-only L1–L4 untuk audit migrasi dan perencanaan backfill tanpa satu pun mutasi Redis.
 */
export async function runWorkspaceRetentionBackfillDiff(options = {}) {
  const maxScanLimit = Math.min(Math.max(1, Math.floor(Number(options.maxScanLimit) || 50)), 200);
  const maxScanIterations = Math.min(
    Math.max(1, Math.floor(Number(options.maxScanIterations) || MAX_BACKFILL_SCAN_ITERATIONS)),
    MAX_BACKFILL_SCAN_ITERATIONS
  );
  const nowIso = new Date(
    Number.isFinite(Number(options.nowMs)) ? Math.floor(Number(options.nowMs)) : Date.now()
  ).toISOString();

  const reader = createReadOnlyRetentionClient(options);
  const [regList, zsetAll] = await Promise.all([
    reader.getRegistry(),
    reader.zrangeAllCandidates(maxScanLimit),
  ]);

  const zsetScoreMap = new Map();
  const codeSet = new Set();
  const regByCode = new Map();
  let sharedCurriculumExcludedCount = 0;

  for (const item of regList) {
    const clean = normalizeCleanCode(item?.code || item?.licenseCode || '');
    if (clean && !regByCode.has(clean)) {
      regByCode.set(clean, item);
      codeSet.add(clean);
    }
  }
  for (const z of zsetAll) {
    if (isSharedCurriculumRedisKey(z.member)) {
      sharedCurriculumExcludedCount += 1;
      continue;
    }
    const clean = normalizeCleanCode(z.member);
    if (clean) {
      zsetScoreMap.set(clean, z.score);
      codeSet.add(clean);
    }
  }
  if (Array.isArray(options.candidateCodes)) {
    for (const raw of options.candidateCodes) {
      if (isSharedCurriculumRedisKey(raw)) {
        sharedCurriculumExcludedCount += 1;
        continue;
      }
      const clean = normalizeCleanCode(raw);
      if (clean) codeSet.add(clean);
    }
  }

  const L1 = [];
  const L2 = [];
  const L3 = [];
  const L4 = [];
  const proposedActions = [];
  const errors = [];

  const scanCodes = Array.from(codeSet).slice(0, maxScanLimit);
  for (const cleanCode of scanCodes) {
    const maskedCode = maskLicenseCodeForOutput(cleanCode);
    try {
      const regItem = regByCode.get(cleanCode) || null;
      const seatRecord = await reader.getSeat(cleanCode);

      // Grup L1: Perpetual / Master Seeds / Reseller Master
      const l1Check = isL1PerpetualCandidate(cleanCode, seatRecord, regItem);
      if (l1Check.exempt) {
        L1.push({
          maskedCode,
          group: 'L1',
          classification: 'exempt_legacy',
          reason: l1Check.reason,
          action: 'EXEMPT_PERPETUAL',
        });
        continue;
      }

      const workspaceGeneration = normalizeWorkspaceGeneration(seatRecord?.workspaceGeneration);
      const isSchool = isSchoolLicenseFallback(
        cleanCode,
        seatRecord?.maxSeats || regItem?.maxSeats,
        seatRecord
      );
      const hasLegacySchoolDevicesOnly =
        isSchool &&
        !isPlainObject(seatRecord?.teacherSeats) &&
        Array.isArray(seatRecord?.devices) &&
        seatRecord.devices.length > 0;

      // Grup L3: Sekolah legacy devices[] tanpa teacherSeats{}
      if (hasLegacySchoolDevicesOnly) {
        const mappedPreview =
          isPlainObject(options.teacherSeatMapping) &&
          isPlainObject(options.teacherSeatMapping[cleanCode])
            ? Object.keys(options.teacherSeatMapping[cleanCode]).length
            : 0;
        L3.push({
          maskedCode,
          group: 'L3',
          status: 'NEEDS_MANUAL_REVIEW',
          reason: 'SCHOOL_UNMAPPED_TEACHER_SEATS',
          legacyDeviceCount: seatRecord.devices.length,
          previewMappedTeacherCount: mappedPreview,
        });
        proposedActions.push({
          maskedCode,
          group: 'L3',
          action: 'MANUAL_TEACHER_SEAT_AUDIT',
        });
        continue;
      }

      // Grup L4: Bounded SCAN atas :pin_* dan orphan chunk :chk:*
      const scannedKeys =
        typeof reader.scanKeys === 'function'
          ? await reader.scanKeys(`asesmerdeka:sync:v1:${cleanCode}*`, {
              count: 100,
              maxIterations: maxScanIterations,
              maxKeys: 200,
            })
          : [];
      const legacyPinKeys = [];
      const candidateOrphanChunkKeys = [];

      const manifestKey = buildWorkspaceOwnedKeysRedisKey(cleanCode, workspaceGeneration);
      const existingManifestRaw = await reader.getRawString(manifestKey);
      const recon = await reconstructOwnedKeysManifest({
        cleanCode,
        workspaceGeneration,
        seatRecord,
        reader,
        nowIso,
      });

      for (const rawKey of scannedKeys) {
        if (isSharedCurriculumRedisKey(rawKey)) {
          sharedCurriculumExcludedCount += 1;
          continue;
        }
        if (rawKey.includes(':pin_')) {
          legacyPinKeys.push(rawKey);
        } else if (rawKey.includes(':chk:') && !recon.activeChunkKeySet.has(rawKey)) {
          candidateOrphanChunkKeys.push(rawKey);
        }
      }

      if (legacyPinKeys.length > 0 || candidateOrphanChunkKeys.length > 0) {
        L4.push({
          maskedCode,
          group: 'L4',
          status: 'NEEDS_MANUAL_REVIEW',
          legacyPinKeyCount: legacyPinKeys.length,
          untrackedOrphanChunkCount: candidateOrphanChunkKeys.length,
        });
        proposedActions.push({
          maskedCode,
          group: 'L4',
          action: 'MANUAL_REVIEW_LEGACY_PIN_OR_ORPHAN',
        });
      }

      // Grup L2: Akun tahunan ber-expiresAt valid tanpa manifest owned_keys dan/atau tanpa entry ZSET
      const expiresAt = seatRecord?.expiresAt ?? regItem?.expiresAt ?? null;
      const deadlineMs = computeRetentionDeadlineMs(expiresAt);
      const missingManifest = !existingManifestRaw && recon.hasWorkspaceData;
      const currentZsetScore = zsetScoreMap.get(cleanCode);
      const missingZset = deadlineMs !== null && currentZsetScore === undefined;
      const staleZset =
        deadlineMs !== null &&
        currentZsetScore !== undefined &&
        Math.abs(currentZsetScore - deadlineMs) > 1000;

      if (deadlineMs !== null && (missingManifest || missingZset || staleZset)) {
        const eligibleForAutoApply = recon.issues.length === 0 && Boolean(seatRecord);
        L2.push({
          maskedCode,
          group: 'L2',
          customerId: seatRecord?.customerId || deriveCustomerIdFromLicenseCode(cleanCode),
          workspaceGeneration,
          expiresAt,
          retentionDeadline: computeRetentionDeadlineIso(expiresAt),
          missingManifest,
          missingZset,
          staleZset,
          eligibleForAutoApply,
          reconstructedBaseKeyCount: Object.keys(recon.manifest.baseKeys).length,
          reconstructedChunkCount: Object.keys(recon.manifest.chunkCatalog).length,
          issues: recon.issues,
          cleanCodeInternal: eligibleForAutoApply ? cleanCode : undefined,
        });
        proposedActions.push({
          maskedCode,
          group: 'L2',
          action: eligibleForAutoApply ? 'BACKFILL_MANIFEST_AND_ZSET' : 'NEEDS_MANUAL_REVIEW',
        });
      }
    } catch (err) {
      errors.push({
        candidateMasked: maskedCode,
        code: err?.code || 'BACKFILL_DIFF_ERROR',
        message: sanitizeDiagnosticText(err?.message || 'Error analyzing legacy record'),
      });
    }
  }

  const l4LegacyPinCount = L4.reduce((sum, x) => sum + x.legacyPinKeyCount, 0);
  const l4UntrackedOrphanCount = L4.reduce((sum, x) => sum + x.untrackedOrphanChunkCount, 0);

  const report = {
    readOnly: true,
    dryRun: true,
    mutated: false,
    evaluatedAt: nowIso,
    summary: {
      totalScanned: scanCodes.length,
      l1ExemptCount: L1.length,
      l2MappableCount: L2.filter((x) => x.eligibleForAutoApply).length,
      l2ReviewCount: L2.filter((x) => !x.eligibleForAutoApply).length,
      l3SchoolAuditCount: L3.length,
      l4LegacyPinCount,
      l4UntrackedOrphanCount,
      sharedCurriculumExcludedCount,
    },
    groups: {
      L1,
      L2: L2.map(({ cleanCodeInternal: _omitted, ...rest }) => rest),
      L3,
      L4,
    },
    proposedActions,
    errors,
  };

  logRetentionBackfillEvent('info', 'backfill_diff_completed', report.summary);
  return {
    ...report,
    _internalL2Candidates: options.includeInternalCandidates ? L2 : undefined,
  };
}

/**
 * Penerapan backfill L2 non-destruktif (hanya SET ... NX owned_keys dan ZADD cleanup_due:v1).
 * - Diblokir di Production kecuali WORKSPACE_BACKFILL_ENABLED === 'true'.
 * - Wajib confirmBackfill === true.
 * - Tidak pernah menghapus key apa pun.
 */
export async function applyWorkspaceRetentionBackfill(options = {}) {
  const isProd = isLiveProductionRuntime();
  if (isProd && String(process.env.WORKSPACE_BACKFILL_ENABLED || '').trim() !== 'true') {
    const err = new Error(
      'Backfill retensi diblokir pada Production hingga WORKSPACE_BACKFILL_ENABLED=true diaktifkan.'
    );
    err.statusCode = 403;
    err.reason = 'PRODUCTION_BACKFILL_BLOCKED';
    throw err;
  }

  if (options.confirmBackfill !== true) {
    const err = new Error('Konfirmasi eksplisit confirmBackfill=true wajib dikirim.');
    err.statusCode = 400;
    err.reason = 'BACKFILL_CONFIRMATION_REQUIRED';
    throw err;
  }

  const batchLimit = Math.min(
    Math.max(1, Math.floor(Number(options.batchLimit) || MAX_BACKFILL_BATCH_LIMIT)),
    MAX_BACKFILL_BATCH_LIMIT
  );
  const nowIso = new Date(
    Number.isFinite(Number(options.nowMs)) ? Math.floor(Number(options.nowMs)) : Date.now()
  ).toISOString();

  const diff = await runWorkspaceRetentionBackfillDiff({
    ...options,
    includeInternalCandidates: true,
  });
  const eligible = (diff._internalL2Candidates || [])
    .filter((entry) => entry.eligibleForAutoApply && entry.cleanCodeInternal)
    .slice(0, batchLimit);

  const creds = options.creds;
  const withLockFn = options.withDistributedLockFn;
  const evalScriptFn = options.evalScriptFn;
  const reader = createReadOnlyRetentionClient(options);

  let appliedManifestCount = 0;
  let appliedZsetCount = 0;
  let skippedConcurrentManifestCount = 0;
  const results = [];
  const errors = [];

  for (const candidate of eligible) {
    const cleanCode = candidate.cleanCodeInternal;
    const maskedCode = candidate.maskedCode;

    const executeOne = async () => {
      const seatRecord = await reader.getSeat(cleanCode);
      if (!seatRecord || !seatRecord.expiresAt) {
        return { maskedCode, status: 'SKIPPED_MISSING_SEAT' };
      }
      const deadlineMs = computeRetentionDeadlineMs(seatRecord.expiresAt);
      if (deadlineMs === null) {
        return { maskedCode, status: 'SKIPPED_INVALID_EXPIRY' };
      }
      const gen = normalizeWorkspaceGeneration(seatRecord.workspaceGeneration);
      const manifestKey = buildWorkspaceOwnedKeysRedisKey(cleanCode, gen);
      let manifestWritten = false;
      let zsetUpdated = false;

      if (candidate.missingManifest) {
        const recon = await reconstructOwnedKeysManifest({
          cleanCode,
          workspaceGeneration: gen,
          seatRecord,
          reader,
          nowIso,
        });
        if (recon.issues.length > 0 || !recon.hasWorkspaceData) {
          return { maskedCode, status: 'SKIPPED_RECHECK_ISSUE', reasons: recon.issues };
        }
        if (creds && creds.configured) {
          const endpoint = String(creds.url || '').replace(/\/$/, '');
          const setNxRes = await fetchWithTimeout(endpoint, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${creds.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(['SET', manifestKey, JSON.stringify(recon.manifest), 'NX']),
          });
          if (!setNxRes || !setNxRes.ok) {
            throw new Error(`HTTP_${setNxRes?.status || 503}_SET_NX_MANIFEST`);
          }
          const setNxData = await setNxRes.json().catch(() => null);
          if (setNxData?.result === 'OK') {
            manifestWritten = true;
            appliedManifestCount += 1;
          } else {
            skippedConcurrentManifestCount += 1;
          }
        } else if (options.localOwnedKeysStore instanceof Map) {
          if (!options.localOwnedKeysStore.has(manifestKey)) {
            options.localOwnedKeysStore.set(manifestKey, JSON.stringify(recon.manifest));
            manifestWritten = true;
            appliedManifestCount += 1;
          } else {
            skippedConcurrentManifestCount += 1;
          }
        }
      }

      if (candidate.missingZset || candidate.staleZset) {
        if (creds && creds.configured) {
          if (typeof evalScriptFn === 'function') {
            await evalScriptFn(
              LUA_SYNC_RETENTION_ZSET_SCRIPT,
              [RETENTION_CLEANUP_DUE_REDIS_KEY],
              ['ZADD', cleanCode, String(deadlineMs)]
            );
          } else {
            const endpoint = String(creds.url || '').replace(/\/$/, '');
            const zRes = await fetchWithTimeout(endpoint, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${creds.token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify([
                'EVAL',
                LUA_SYNC_RETENTION_ZSET_SCRIPT,
                '1',
                RETENTION_CLEANUP_DUE_REDIS_KEY,
                'ZADD',
                cleanCode,
                String(deadlineMs),
              ]),
            });
            if (!zRes || !zRes.ok) {
              throw new Error(`HTTP_${zRes?.status || 503}_ZADD_RETENTION`);
            }
          }
          zsetUpdated = true;
          appliedZsetCount += 1;
        } else if (options.localZsetStore instanceof Map) {
          options.localZsetStore.set(cleanCode, deadlineMs);
          zsetUpdated = true;
          appliedZsetCount += 1;
        }
      }

      return {
        maskedCode,
        status: manifestWritten || zsetUpdated ? 'APPLIED' : 'SKIPPED_ALREADY_SYNCED',
        manifestWritten,
        zsetUpdated,
      };
    };

    try {
      const outcome =
        typeof withLockFn === 'function'
          ? await withLockFn([`SEAT:${cleanCode}`, `SYNC_WS:${cleanCode}`], executeOne, {
              fenceNamespace: `SEAT:${cleanCode}`,
            })
          : await executeOne();
      results.push(outcome);
    } catch (err) {
      errors.push({
        candidateMasked: maskedCode,
        code: err?.reason || err?.code || 'BACKFILL_APPLY_FAILED',
        message: sanitizeDiagnosticText(err?.message || 'Backfill candidate failed'),
      });
    }
  }

  const finalReport = {
    ok: errors.length === 0,
    applied: true,
    mutated: appliedManifestCount > 0 || appliedZsetCount > 0,
    evaluatedAt: nowIso,
    scannedCount: diff.summary.totalScanned,
    eligibleCount: eligible.length,
    appliedManifestCount,
    appliedZsetCount,
    skippedConcurrentManifestCount,
    errorCount: errors.length,
    results,
    errors,
  };
  logRetentionBackfillEvent(
    errors.length > 0 ? 'warn' : 'info',
    'backfill_apply_completed',
    {
      scannedCount: finalReport.scannedCount,
      eligibleCount: finalReport.eligibleCount,
      appliedManifestCount,
      appliedZsetCount,
      skippedConcurrentManifestCount,
      errorCount: errors.length,
    }
  );
  return finalReport;
}
