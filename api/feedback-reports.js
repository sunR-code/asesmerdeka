import {
  assertRedisConfiguredForProduction,
  evaluateAdminPinCheck,
  RedisUnavailableError,
} from './activate-license.js';
import { fetchWithTimeout } from './_lib/workspaceRetention.js';

/**
 * Vercel Serverless Function: /api/feedback-reports
 * Menangani penerimaan laporan kendala guru & pengelolaan kotak masuk admin terpusat.
 *
 * Mendukung metode:
 * - POST: Guru mengirim laporan kendala baru (tanpa perlu otentikasi)
 * - GET: Admin mengambil seluruh daftar laporan kendala (wajib PIN Admin)
 * - PATCH: Admin mengubah status penanganan laporan kendala (wajib PIN Admin)
 * - DELETE: Admin menghapus laporan kendala (wajib PIN Admin)
 *
 * Backend storage: Upstash Redis (key: asesmerdeka:feedback_reports:list) dengan in-memory fallback lokal non-produksi.
 */

const REDIS_KEY = 'asesmerdeka:feedback_reports:list';

let localFeedbackMemoryStore = [];

function hasAdminPinInQueryString(req) {
  if (req?.query && Object.prototype.hasOwnProperty.call(req.query, 'adminPin')) {
    return true;
  }
  if (typeof req?.url === 'string' && req.url.includes('?')) {
    try {
      const url = new URL(req.url, 'http://localhost');
      return url.searchParams.has('adminPin');
    } catch {
      return false;
    }
  }
  return false;
}

export function clearLocalFeedbackStore() {
  localFeedbackMemoryStore = [];
}

export function getRedisCredentials() {
  const upstashUrl = String(process.env.UPSTASH_REDIS_REST_URL || '').trim();
  const upstashToken = String(process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (upstashUrl && upstashToken) {
    return {
      url: upstashUrl,
      token: upstashToken,
      configured: true,
      source: 'UPSTASH_REDIS_REST_*',
    };
  }

  const hasPartialUpstash = Boolean(upstashUrl || upstashToken);
  const kvUrl = String(process.env.KV_REST_API_URL || '').trim();
  const kvToken = String(process.env.KV_REST_API_TOKEN || '').trim();
  if (!hasPartialUpstash && kvUrl && kvToken) {
    return {
      url: kvUrl,
      token: kvToken,
      configured: true,
      source: 'KV_REST_API_*',
    };
  }

  return { url: '', token: '', configured: false, source: null };
}

async function getStoredReports() {
  const { url, token, configured } = assertRedisConfiguredForProduction(getRedisCredentials());
  if (!configured) {
    return [...localFeedbackMemoryStore];
  }
  const endpoint = `${url.replace(/\/$/, '')}/get/${encodeURIComponent(REDIS_KEY)}`;
  let res;
  try {
    res = await fetchWithTimeout(endpoint, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    throw new RedisUnavailableError(
      'Gagal membaca laporan kendala dari Redis.',
      'REDIS_FEEDBACK_READ_FAILED'
    );
  }
  if (!res || !res.ok) {
    throw new RedisUnavailableError(
      'Gagal membaca laporan kendala dari Redis.',
      'REDIS_FEEDBACK_READ_FAILED'
    );
  }
  const data = await res.json().catch(() => null);
  if (!data || data.error) {
    throw new RedisUnavailableError(
      'Respons laporan kendala dari Redis tidak valid.',
      'REDIS_FEEDBACK_READ_FAILED'
    );
  }
  if (data.result === null || data.result === undefined) {
    return [];
  }
  if (Array.isArray(data.result)) {
    return data.result;
  }
  if (typeof data.result === 'string') {
    try {
      const parsed = JSON.parse(data.result);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      return [];
    }
  }
  return [];
}

async function saveStoredReports(reports) {
  const { url, token, configured } = assertRedisConfiguredForProduction(getRedisCredentials());
  if (!configured) {
    localFeedbackMemoryStore = [...reports];
    return { configured: false, ok: true };
  }
  const endpoint = `${url.replace(/\/$/, '')}/set/${encodeURIComponent(REDIS_KEY)}`;
  let res;
  try {
    res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify(reports),
    });
  } catch {
    throw new RedisUnavailableError(
      'Gagal menyimpan laporan kendala ke Redis.',
      'REDIS_FEEDBACK_WRITE_FAILED'
    );
  }
  if (!res || !res.ok) {
    throw new RedisUnavailableError(
      'Gagal menyimpan laporan kendala ke Redis.',
      'REDIS_FEEDBACK_WRITE_FAILED'
    );
  }
  const data = await res.json().catch(() => null);
  if (data && data.error) {
    throw new RedisUnavailableError(
      'Respons penyimpanan laporan kendala dari Redis tidak valid.',
      'REDIS_FEEDBACK_WRITE_FAILED'
    );
  }
  return { configured: true, ok: true };
}

function safeParseJson(data) {
  if (typeof data !== 'string') return data;
  try {
    return JSON.parse(data);
  } catch {
    return {};
  }
}

function extractAdminPin(req) {
  let pin = '';
  if (req.body) {
    const body = typeof req.body === 'string' ? safeParseJson(req.body) : req.body;
    if (body && typeof body.adminPin === 'string') {
      pin = body.adminPin;
    }
  }
  if (!pin && req.headers) {
    if (typeof req.headers['x-admin-pin'] === 'string') {
      pin = req.headers['x-admin-pin'];
    } else if (typeof req.headers['authorization'] === 'string') {
      const auth = req.headers['authorization'].trim();
      if (auth.toLowerCase().startsWith('bearer ')) {
        pin = auth.slice(7).trim();
      }
    }
  }
  return pin.trim();
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Admin-Pin');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  try {
    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? safeParseJson(req.body) : req.body || {};
      const category = String(body.category || '').trim();
      const description = String(body.description || '').trim();

      if (!category || !description) {
        return res.status(400).json({
          ok: false,
          error: 'Kategori dan deskripsi kendala wajib diisi.',
        });
      }

      const randSuffix = Math.random().toString(36).substring(2, 8).toUpperCase();
      const newReport = {
        id: `REP-${Date.now()}-${randSuffix}`,
        createdAt: new Date().toISOString(),
        category,
        description,
        contact: typeof body.contact === 'string' ? body.contact.trim() : '',
        context: typeof body.context === 'object' && body.context !== null ? body.context : {},
        status: 'baru',
      };

      const reports = await getStoredReports();
      reports.unshift(newReport);
      await saveStoredReports(reports);

      return res.status(200).json({
        ok: true,
        report: newReport,
      });
    }

    if (hasAdminPinInQueryString(req)) {
      return res.status(400).json({
        ok: false,
        reason: 'QUERY_PIN_FORBIDDEN',
        error: 'PIN Admin tidak diizinkan melalui parameter URL. Gunakan header X-Admin-Pin atau body.',
      });
    }

    if (req.method === 'GET') {
      const pin = extractAdminPin(req);
      const pinCheck = evaluateAdminPinCheck(pin);
      if (!pinCheck.configured) {
        return res.status(503).json({
          ok: false,
          reason: 'ADMIN_PIN_NOT_CONFIGURED',
          error: 'Konfigurasi PIN Admin server belum tersedia.',
        });
      }
      if (!pinCheck.valid) {
        return res.status(401).json({
          ok: false,
          error: 'Unauthorized: PIN Admin tidak valid',
        });
      }

      const reports = await getStoredReports();
      return res.status(200).json({
        ok: true,
        reports,
      });
    }

    if (req.method === 'PATCH') {
      const pin = extractAdminPin(req);
      const pinCheck = evaluateAdminPinCheck(pin);
      if (!pinCheck.configured) {
        return res.status(503).json({
          ok: false,
          reason: 'ADMIN_PIN_NOT_CONFIGURED',
          error: 'Konfigurasi PIN Admin server belum tersedia.',
        });
      }
      if (!pinCheck.valid) {
        return res.status(401).json({
          ok: false,
          error: 'Unauthorized: PIN Admin tidak valid',
        });
      }

      const body = typeof req.body === 'string' ? safeParseJson(req.body) : req.body || {};
      const reportId = String(body.reportId || req.query?.reportId || '').trim();
      const status = String(body.status || '').trim();

      if (!reportId || !['baru', 'ditinjau', 'selesai'].includes(status)) {
        return res.status(400).json({
          ok: false,
          error: 'Parameter reportId dan status valid (baru/ditinjau/selesai) wajib diisi.',
        });
      }

      const reports = await getStoredReports();
      const reportIndex = reports.findIndex((r) => r.id === reportId);
      if (reportIndex === -1) {
        return res.status(404).json({
          ok: false,
          error: 'Laporan kendala tidak ditemukan.',
        });
      }

      reports[reportIndex] = {
        ...reports[reportIndex],
        status,
        updatedAt: new Date().toISOString(),
      };

      await saveStoredReports(reports);
      return res.status(200).json({
        ok: true,
        report: reports[reportIndex],
      });
    }

    if (req.method === 'DELETE') {
      const pin = extractAdminPin(req);
      const pinCheck = evaluateAdminPinCheck(pin);
      if (!pinCheck.configured) {
        return res.status(503).json({
          ok: false,
          reason: 'ADMIN_PIN_NOT_CONFIGURED',
          error: 'Konfigurasi PIN Admin server belum tersedia.',
        });
      }
      if (!pinCheck.valid) {
        return res.status(401).json({
          ok: false,
          error: 'Unauthorized: PIN Admin tidak valid',
        });
      }

      const body = typeof req.body === 'string' ? safeParseJson(req.body) : req.body || {};
      const reportId = String(body.reportId || req.query?.reportId || '').trim();

      if (!reportId) {
        return res.status(400).json({
          ok: false,
          error: 'Parameter reportId wajib diisi.',
        });
      }

      const reports = await getStoredReports();
      const nextReports = reports.filter((r) => r.id !== reportId);
      if (nextReports.length === reports.length) {
        return res.status(404).json({
          ok: false,
          error: 'Laporan kendala tidak ditemukan.',
        });
      }

      await saveStoredReports(nextReports);
      return res.status(200).json({
        ok: true,
        deleted: true,
      });
    }

    res.setHeader('Allow', 'GET, POST, PATCH, DELETE, OPTIONS');
    return res.status(405).json({
      ok: false,
      error: 'Metode HTTP tidak diizinkan.',
    });
  } catch (error) {
    if (error instanceof RedisUnavailableError || error?.name === 'RedisUnavailableError' || error?.statusCode === 503) {
      return res.status(503).json({
        ok: false,
        redisUnavailable: true,
        reason: error?.reason || 'REDIS_UNAVAILABLE',
        error: error?.message || 'Layanan penyimpanan server sementara tidak tersedia.',
      });
    }
    return res.status(500).json({
      ok: false,
      reason: 'INTERNAL_SERVER_ERROR',
      error: 'Terjadi kesalahan internal pada server.',
    });
  }
}
