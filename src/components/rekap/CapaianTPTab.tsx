import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Info,
  RefreshCw,
  Target,
  User,
} from 'lucide-react';
import type {
  CalculationDiagnostic,
  KKTPReferenceInfo,
  TPAchievementResult,
} from '../../types/gradeCalculation';
import {
  formatDiagnosticForTeacher,
  formatSourceLabel,
  type RekapNilaiContextSnapshot,
} from '../../utils/gradeRecapService';

interface CapaianTPTabProps {
  snapshot: RekapNilaiContextSnapshot;
  initialSiswaId?: string | null;
}

function formatKktpSourceLabel(source: KKTPReferenceInfo['source']): string {
  switch (source) {
    case 'tp':
      return 'KKTP khusus TP';
    case 'class_policy':
      return 'KKTP kebijakan kelas';
    case 'school_profile':
      return 'KKTP profil sekolah';
    default:
      return 'Standar 71';
  }
}

function formatTpClassificationLabel(res: TPAchievementResult): {
  label: string;
  bg: string;
  fg: string;
  border: string;
} {
  if (res.completeness === 'invalid_data' || res.completeness === 'invalid_configuration' || res.completeness === 'invalid_context') {
    return { label: 'Data / Relasi TP Bermasalah', bg: '#fef2f2', fg: '#b91c1c', border: '#fecaca' };
  }
  switch (res.achievementClassification) {
    case 'achieved':
      return { label: 'Tercapai', bg: '#ecfdf5', fg: '#047857', border: '#a7f3d0' };
    case 'not_achieved':
      return { label: 'Perlu Bimbingan', bg: '#fff7ed', fg: '#c2410c', border: '#fed7aa' };
    case 'exempt':
      return { label: 'Dikecualikan', bg: '#f8fafc', fg: '#475569', border: '#cbd5e1' };
    case 'insufficient_evidence':
    default:
      return {
        label: res.completeness === 'no_evidence' ? 'Belum Ada Bukti' : 'Bukti Belum Cukup',
        bg: '#f8fafc',
        fg: '#64748b',
        border: '#cbd5e1',
      };
  }
}

function formatTpCompletenessLabel(completeness: TPAchievementResult['completeness']): string {
  switch (completeness) {
    case 'complete':
      return 'Bukti lengkap';
    case 'partial':
      return 'Sebagian bukti kosong/absen';
    case 'exempt_only':
      return 'Seluruhnya dikecualikan';
    case 'no_evidence':
      return 'Belum ada bukti';
    case 'insufficient_evidence':
      return 'Bukti belum mencukupi';
    case 'invalid_configuration':
      return 'Konfigurasi bermasalah';
    case 'invalid_context':
      return 'Konteks tidak cocok';
    case 'invalid_data':
    default:
      return 'Data tidak valid';
  }
}

export const CapaianTPTab: React.FC<CapaianTPTabProps> = ({
  snapshot,
  initialSiswaId = null,
}) => {
  const [selectedStudentId, setSelectedStudentId] = useState<string>(() => {
    if (
      initialSiswaId &&
      snapshot.activeStudents.some((s) => s.id === initialSiswaId)
    ) {
      return initialSiswaId;
    }
    return snapshot.activeStudents[0]?.id || '';
  });

  const activeStudentId = useMemo(() => {
    if (snapshot.activeStudents.some((s) => s.id === selectedStudentId)) {
      return selectedStudentId;
    }
    return snapshot.activeStudents[0]?.id || '';
  }, [snapshot.activeStudents, selectedStudentId]);

  const classTpRows = useMemo(() => {
    return snapshot.tpList.map((tp) => {
      const tpId = (tp.id || tp.kode || '').trim();
      let achievedCount = 0;
      let notAchievedCount = 0;
      let insufficientCount = 0;
      let exemptCount = 0;
      let totalEvidenceCount = 0;
      let scoredSum = 0;
      let scoredN = 0;
      let sampleKktp: KKTPReferenceInfo | null = null;
      const diagMap = new Map<string, CalculationDiagnostic>();

      for (const stu of snapshot.activeStudents) {
        const res = snapshot.tpAchievements.studentResultsByStudentId[stu.id]?.resultsByTpId[tpId];
        if (!res) continue;
        if (!sampleKktp) sampleKktp = res.kktp;
        totalEvidenceCount += res.evidenceCount;
        if (res.achievementClassification === 'achieved') achievedCount += 1;
        else if (res.achievementClassification === 'not_achieved') notAchievedCount += 1;
        else if (res.achievementClassification === 'exempt') exemptCount += 1;
        else insufficientCount += 1;

        if (res.achievementScore !== null) {
          scoredSum += res.achievementScore;
          scoredN += 1;
        }
        res.diagnostics.forEach((d) => {
          if (!diagMap.has(d.code)) diagMap.set(d.code, d);
        });
      }

      return {
        tp,
        tpId,
        achievedCount,
        notAchievedCount,
        insufficientCount,
        exemptCount,
        totalEvidenceCount,
        meanScore: scoredN > 0 ? Math.round((scoredSum / scoredN) * 100) / 100 : null,
        kktp: sampleKktp,
        diagnostics: Array.from(diagMap.values()),
      };
    });
  }, [snapshot.tpList, snapshot.activeStudents, snapshot.tpAchievements]);

  const selectedStudentResult = activeStudentId
    ? snapshot.tpAchievements.studentResultsByStudentId[activeStudentId]
    : undefined;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div
        style={{
          padding: '9px 12px',
          borderRadius: 9,
          border: '1px solid #bfdbfe',
          background: '#eff6ff',
          fontSize: 12.5,
          color: '#1e3a8a',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <Target size={15} color="#2563eb" style={{ flexShrink: 0 }} aria-hidden="true" />
        <span>
          Capaian tiap Tujuan Pembelajaran (TP) dihitung terpisah hanya dari bukti yang terkait
          pada TP tersebut. Nilai rata-rata mata pelajaran maupun STS/SAS tidak pernah menggantikan
          bukti TP yang masih kosong.
        </span>
      </div>

      {/* Ringkasan Kelas per TP */}
      <div>
        <h3 style={{ fontSize: 14, fontWeight: 700, color: '#172033', margin: '0 0 8px' }}>
          Ringkasan Ketercapaian Kelas per TP
        </h3>
        {classTpRows.length === 0 ? (
          <div
            style={{
              padding: '18px 14px',
              border: '1px dashed #cbd5e1',
              borderRadius: 9,
              fontSize: 13,
              color: '#64748b',
            }}
          >
            Belum ada Tujuan Pembelajaran (TP) yang dikonfigurasi pada konteks ini.
          </div>
        ) : (
          <div className="ws-table-wrap">
            <table className="ws-table">
              <thead>
                <tr>
                  <th style={{ width: 92, textAlign: 'left' }}>Kode TP</th>
                  <th style={{ minWidth: 220, textAlign: 'left' }}>Deskripsi TP</th>
                  <th style={{ width: 85, textAlign: 'right' }}>Bukti</th>
                  <th style={{ width: 92, textAlign: 'right' }}>KKTP</th>
                  <th style={{ width: 105, textAlign: 'right' }}>Rata-rata TP</th>
                  <th style={{ width: 95, textAlign: 'center' }}>Tercapai</th>
                  <th style={{ width: 115, textAlign: 'center' }}>Perlu Bimb.</th>
                  <th style={{ width: 120, textAlign: 'center' }}>Bukti Kurang</th>
                </tr>
              </thead>
              <tbody>
                {classTpRows.map((row) => (
                  <tr key={row.tpId}>
                    <td style={{ fontWeight: 700 }}>{row.tp.kode}</td>
                    <td>
                      <div style={{ fontWeight: 600, color: '#172033', fontSize: 12.5 }}>
                        {row.tp.materiPokok}
                      </div>
                      <div style={{ fontSize: 11.5, color: '#64748b' }}>
                        {row.tp.tujuanPembelajaran}
                      </div>
                    </td>
                    <td className="tabular-nums" style={{ textAlign: 'right' }}>
                      {row.totalEvidenceCount}
                    </td>
                    <td className="tabular-nums" style={{ textAlign: 'right' }}>
                      &ge; {row.kktp?.threshold ?? row.tp.kktpMinTuntas ?? 71}
                    </td>
                    <td className="tabular-nums" style={{ textAlign: 'right', fontWeight: 700 }}>
                      {row.meanScore !== null ? row.meanScore : '—'}
                    </td>
                    <td
                      className="tabular-nums"
                      style={{ textAlign: 'center', fontWeight: 700, color: '#047857' }}
                    >
                      {row.achievedCount}
                    </td>
                    <td
                      className="tabular-nums"
                      style={{ textAlign: 'center', fontWeight: 700, color: '#c2410c' }}
                    >
                      {row.notAchievedCount}
                    </td>
                    <td
                      className="tabular-nums"
                      style={{ textAlign: 'center', fontWeight: 600, color: '#64748b' }}
                    >
                      {row.insufficientCount + row.exemptCount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Inspeksi Capaian TP per Siswa */}
      {snapshot.activeStudents.length > 0 && (
        <div
          style={{
            border: '1px solid #e2e8f0',
            borderRadius: 10,
            background: '#ffffff',
            padding: '14px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <User size={16} color="#2563eb" aria-hidden="true" />
              <h3 style={{ fontSize: 14, fontWeight: 700, color: '#172033', margin: 0 }}>
                Inspeksi Capaian TP per Siswa
              </h3>
            </div>
            <div style={{ minWidth: 240 }}>
              <select
                aria-label="Pilih siswa untuk inspeksi capaian TP"
                className="form-select"
                value={activeStudentId}
                onChange={(e) => setSelectedStudentId(e.target.value)}
                style={{ padding: '6px 10px', fontSize: 13 }}
              >
                {snapshot.activeStudents.map((stu) => (
                  <option key={stu.id} value={stu.id}>
                    {stu.nama} (NIS {stu.nis || '-'})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {selectedStudentResult && (
            <div className="ws-table-wrap">
              <table className="ws-table">
                <thead>
                  <tr>
                    <th style={{ width: 90, textAlign: 'left' }}>TP</th>
                    <th style={{ minWidth: 200, textAlign: 'left' }}>Sumber Bukti &amp; Reassessment</th>
                    <th style={{ width: 85, textAlign: 'right' }}>Skor TP</th>
                    <th style={{ width: 125, textAlign: 'left' }}>Acuan KKTP</th>
                    <th style={{ width: 155, textAlign: 'left' }}>Capaian &amp; Kelengkapan</th>
                    <th style={{ minWidth: 210, textAlign: 'left' }}>Keterangan Diagnostik</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedStudentResult.tpResults.map((tpRes) => {
                    const classMeta = formatTpClassificationLabel(tpRes);
                    return (
                      <tr key={tpRes.tpId}>
                        <td style={{ fontWeight: 700 }}>{tpRes.tpKode || tpRes.tpId}</td>
                        <td>
                          {tpRes.selectedEvidence.length === 0 ? (
                            <span style={{ fontSize: 12, color: '#94a3b8' }}>
                              Belum ada bukti terukur
                            </span>
                          ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              {tpRes.selectedEvidence.map((ev) => (
                                <div
                                  key={`${ev.assessmentId}::${ev.selectedRecord.id}`}
                                  style={{ fontSize: 12 }}
                                >
                                  <span style={{ fontWeight: 600, color: '#172033' }}>
                                    {ev.assessmentTitle}
                                  </span>{' '}
                                  <span className="tabular-nums" style={{ color: '#2563eb', fontWeight: 700 }}>
                                    ({ev.normalizedScore !== null ? Number(ev.normalizedScore.toFixed(1)) : '—'})
                                  </span>
                                  <div style={{ fontSize: 11, color: '#64748b' }}>
                                    {formatSourceLabel(ev.sourceType, ev.granularity)}
                                  </div>
                                  {ev.reassessmentResolution.reassessmentSelected &&
                                    ev.originalRecord && (
                                      <div
                                        style={{
                                          fontSize: 11,
                                          color: '#047857',
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 4,
                                        }}
                                      >
                                        <RefreshCw size={10} aria-hidden="true" />
                                        <span>
                                          Awal {ev.originalRecord.rawScore ?? '—'} &rarr; Reassessment{' '}
                                          {ev.rawScore ?? '—'}
                                        </span>
                                      </div>
                                    )}
                                </div>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="tabular-nums" style={{ textAlign: 'right', fontWeight: 800, fontSize: 14 }}>
                          {tpRes.achievementScore !== null ? tpRes.achievementScore : '—'}
                        </td>
                        <td style={{ fontSize: 12 }}>
                          <div className="tabular-nums" style={{ fontWeight: 700 }}>
                            &ge; {tpRes.kktp.threshold}
                          </div>
                          <div style={{ fontSize: 11, color: '#64748b' }}>
                            {formatKktpSourceLabel(tpRes.kktp.source)}
                          </div>
                        </td>
                        <td>
                          <span
                            style={{
                              display: 'inline-flex',
                              padding: '2px 7px',
                              borderRadius: 6,
                              fontSize: 11.5,
                              fontWeight: 600,
                              background: classMeta.bg,
                              color: classMeta.fg,
                              border: `1px solid ${classMeta.border}`,
                            }}
                          >
                            {classMeta.label}
                          </span>
                          <div style={{ fontSize: 11, color: '#64748b', marginTop: 3 }}>
                            {formatTpCompletenessLabel(tpRes.completeness)}
                          </div>
                        </td>
                        <td>
                          {tpRes.diagnostics.length === 0 ? (
                            <span style={{ fontSize: 11.5, color: '#047857', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <CheckCircle2 size={12} aria-hidden="true" />
                              Sesuai ketentuan
                            </span>
                          ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              {tpRes.diagnostics.map((d, di) => {
                                const f = formatDiagnosticForTeacher(d);
                                return (
                                  <div
                                    key={`${d.code}_${di}`}
                                    title={d.code}
                                    style={{
                                      fontSize: 11.5,
                                      color:
                                        d.severity === 'error'
                                          ? '#b91c1c'
                                          : d.severity === 'warning'
                                          ? '#92400e'
                                          : '#334155',
                                      display: 'flex',
                                      alignItems: 'flex-start',
                                      gap: 4,
                                    }}
                                  >
                                    {d.severity === 'error' || d.severity === 'warning' ? (
                                      <AlertCircle
                                        size={12}
                                        style={{ flexShrink: 0, marginTop: 2 }}
                                        aria-hidden="true"
                                      />
                                    ) : (
                                      <Info
                                        size={12}
                                        style={{ flexShrink: 0, marginTop: 2 }}
                                        aria-hidden="true"
                                      />
                                    )}
                                    <span>
                                      <strong>{f.title}:</strong> {f.explanation}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
