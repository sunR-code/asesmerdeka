import crypto from 'node:crypto';
import {
  validateLicenseEnvironmentBoundary,
  RedisUnavailableError,
} from './activate-license.js';
import { maskLicenseCodeForOutput } from './_lib/workspaceRetention.js';
import {
  isVaultConfigured,
  encryptVaultSecret,
  decryptVaultSecret,
  maskSecretPreview,
  VaultConfigError,
  VaultDecryptError,
} from './_lib/cryptoVault.js';
import {
  LynkRedisError,
  normalizeLynkRefId,
  normalizeEmailAddress,
  hashNormalizedEmail,
  maskEmailAddress,
  getLynkOrderRecord,
  saveLynkOrderRecord,
} from './_lib/lynkidWebhook.js';
import { sendLicenseActivationEmail } from './_lib/emailDelivery.js';
import {
  generatePartnerRouteToken,
  hashRouteToken,
  getPartnerSellerRecord,
  savePartnerSellerRecord,
  savePartnerTokenIndex,
  deletePartnerTokenIndexByHash,
  listPartnerOrderRefIds,
  getPartnerCustomerCountFromV2,
  checkPartnerRateLimit,
  recordPartnerRateLimitAttempt,
  clearPartnerRateLimit,
  validateSecondaryForwardUrl,
} from './_lib/partnerWebhookStore.js';
import {
  resolvePartnerStatusFromRedis,
  revokePartnerCustomerOrderAudited,
} from './_lib/resellerCustomerProvisioning.js';
import { emitStructuredLog } from './_lib/structuredLogger.js';

function safeParseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function normalizeCode(raw) {
  return String(raw || '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[^A-Za-z0-9-]/g, '')
    .toUpperCase();
}

function getSafePublicAppUrl(req) {
  const configured = String(process.env.APP_PUBLIC_URL || '').trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'https:') {
        return parsed.toString().replace(/\/$/, '');
      }
    } catch {
      // fall through
    }
  }
  const host = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').trim();
  if (host && /^[a-z0-9.-]+(:\d+)?$/i.test(host) && !host.startsWith('localhost')) {
    return `https://${host}`;
  }
  return 'https://asesmerdeka.efnef.com';
}

function buildPartnerWebhookUrl(req, routeToken) {
  if (!routeToken) return null;
  return `${getSafePublicAppUrl(req)}/api/webhooks/lynk/${encodeURIComponent(routeToken)}`;
}

async function ensurePartnerSellerInitialized(partner, req) {
  let seller = await getPartnerSellerRecord(partner.resellerId);
  if (seller && seller.routeTokenHash && seller.routeTokenEncrypted) {
    return seller;
  }

  if (partner.isSuspended) {
    return seller || null;
  }

  const newToken = generatePartnerRouteToken();
  const tokenHash = hashRouteToken(newToken);
  const tokenEncrypted = encryptVaultSecret(newToken, {
    aad: `${partner.resellerId}:route_token`,
  });
  const nowIso = new Date().toISOString();

  seller = {
    resellerId: partner.resellerId,
    resellerCode: partner.resellerCode,
    environment: partner.environment,
    partnerDisplayName: seller?.partnerDisplayName || partner.label || '',
    routeTokenHash: tokenHash,
    routeTokenEncrypted: tokenEncrypted,
    merchantKeyEncrypted: seller?.merchantKeyEncrypted || null,
    merchantKeyMask: seller?.merchantKeyMask || null,
    openApiKeyEncrypted: seller?.openApiKeyEncrypted || null,
    openApiKeyMask: seller?.openApiKeyMask || null,
    productMatchTitles: Array.isArray(seller?.productMatchTitles) ? seller.productMatchTitles : [],
    capturedItemUuid: seller?.capturedItemUuid || '',
    capturedSnapshot: seller?.capturedSnapshot || null,
    captureModeActive: Boolean(seller?.captureModeActive),
    secondaryForwardUrl: seller?.secondaryForwardUrl || '',
    secondaryForwardEnabled: Boolean(seller?.secondaryForwardEnabled),
    lastTestEventAt: seller?.lastTestEventAt || null,
    lastOrderAt: seller?.lastOrderAt || null,
    createdAt: seller?.createdAt || nowIso,
    updatedAt: nowIso,
  };

  await savePartnerTokenIndex(newToken, {
    resellerId: partner.resellerId,
    resellerCode: partner.resellerCode,
    environment: partner.environment,
    updatedAt: nowIso,
  });
  await savePartnerSellerRecord(partner.resellerId, seller);
  void req;
  return seller;
}

function toSafePartnerConfigPayload(partner, seller, req, customerCount) {
  let webhookUrl = null;
  if (seller?.routeTokenEncrypted && isVaultConfigured()) {
    try {
      const dec = decryptVaultSecret(seller.routeTokenEncrypted, {
        aad: `${partner.resellerId}:route_token`,
      });
      webhookUrl = buildPartnerWebhookUrl(req, dec.plaintext);
    } catch {
      webhookUrl = null;
    }
  }

  return {
    resellerId: partner.resellerId,
    resellerStatus: partner.resellerStatus,
    isSuspended: partner.isSuspended,
    environment: partner.environment,
    maskedCode: maskLicenseCodeForOutput(partner.resellerCode),
    partnerDisplayName: seller?.partnerDisplayName || partner.label || '',
    webhookUrl,
    hasMerchantKey: Boolean(seller?.merchantKeyEncrypted),
    merchantKeyMask: seller?.merchantKeyMask || null,
    hasOpenApiKey: Boolean(seller?.openApiKeyEncrypted),
    openApiKeyMask: seller?.openApiKeyMask || null,
    productMatchTitles: Array.isArray(seller?.productMatchTitles) ? seller.productMatchTitles : [],
    capturedItemUuid: seller?.capturedItemUuid || '',
    capturedSnapshot: seller?.capturedSnapshot || null,
    captureModeActive: Boolean(seller?.captureModeActive),
    secondaryForwardUrl: seller?.secondaryForwardUrl || '',
    secondaryForwardEnabled: Boolean(seller?.secondaryForwardEnabled),
    lastTestEventAt: seller?.lastTestEventAt || null,
    lastOrderAt: seller?.lastOrderAt || null,
    customerCount: Number(customerCount || 0),
    vaultConfigured: isVaultConfigured(),
  };
}

function formatSafeOrderSummary(order) {
  if (!order || typeof order !== 'object') return null;
  const corrections = Array.isArray(order.emailCorrectionHistory)
    ? order.emailCorrectionHistory
    : [];
  return {
    refId: order.refId || '',
    status: order.status || 'unknown',
    quarantineReason: order.quarantineReason || null,
    customerName: order.customerName || '',
    customerEmailMasked: order.customerEmailMasked || order.deliveryProof?.recipientMasked || null,
    itemTitle: order.itemTitle || '',
    grandTotal: Number(order.grandTotal || 0),
    maskedLicenseCode: order.licenseCode ? maskLicenseCodeForOutput(order.licenseCode) : null,
    deliveryProof: order.deliveryProof
      ? {
          provider: order.deliveryProof.provider || 'resend',
          status: order.deliveryProof.status || 'unknown',
          emailSentAt: order.deliveryProof.emailSentAt || null,
          providerMessageId: order.deliveryProof.providerMessageId || null,
          recipientMasked: order.deliveryProof.recipientMasked || null,
          errorCode: order.deliveryProof.errorCode || null,
          attempts: Number(order.deliveryProof.attempts || 0),
        }
      : null,
    issuedAt: order.issuedAt || order.createdAt || null,
    revokedAt: order.revokedAt || null,
    revokedReason: order.revokedReason || null,
    emailCorrectionCount: corrections.length,
  };
}

function buildDeliveryProofText(doc) {
  const dp = doc.deliveryProof || {};
  return [
    '=== BUKTI PENGIRIMAN LISENSI RESMI ASESMERDEKA ===',
    `ID Dokumen    : ${doc.documentId}`,
    `Waktu Ekspor  : ${doc.generatedAt}`,
    `Mitra Resmi   : ${doc.partnerDisplayName} (${doc.resellerId})`,
    `Nomor Pesanan : ${doc.refId}`,
    `Produk        : ${doc.itemTitle || '-'}`,
    `Status Order  : ${doc.orderStatus}`,
    `Kode Lisensi  : ${doc.maskedLicenseCode || '-'}`,
    `Waktu Terbit  : ${doc.issuedAt || '-'}`,
    `Penerima      : ${doc.recipientMasked || '-'}`,
    `Provider Email: ${dp.provider || 'resend'}`,
    `Status Email  : ${dp.status || 'unknown'}`,
    `Waktu Kirim   : ${dp.emailSentAt || '-'}`,
    `Message ID    : ${dp.providerMessageId || '-'}`,
    `Percobaan     : ${Number(dp.attempts || 0)}`,
    '=================================================',
  ].join('\n');
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Partner-License');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return res.status(405).json({
      ok: false,
      reason: 'METHOD_NOT_ALLOWED',
      message: 'Metode HTTP tidak diizinkan. Gunakan POST.',
    });
  }

  try {
    const fwd = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
    const clientIp = fwd || String(req?.socket?.remoteAddress || req?.ip || 'local').trim();
    const rlCheck = await checkPartnerRateLimit(clientIp, 10, 15 * 60 * 1000);
    if (!rlCheck.allowed) {
      res.setHeader('Retry-After', String(rlCheck.retryAfterSeconds));
      return res.status(429).json({
        ok: false,
        rateLimited: true,
        retryAfterSeconds: rlCheck.retryAfterSeconds,
        reason: 'PARTNER_RATE_LIMITED',
        message: `Terlalu banyak percobaan kode mitra gagal. Coba lagi dalam ${rlCheck.retryAfterSeconds} detik.`,
      });
    }

    const body = typeof req.body === 'string' ? safeParseJson(req.body) : req.body || {};
    const rawCode = String(body.licenseCode || req.headers?.['x-partner-license'] || '').trim();
    const cleanCode = normalizeCode(rawCode);
    if (!cleanCode) {
      return res.status(400).json({
        ok: false,
        reason: 'PARTNER_LICENSE_REQUIRED',
        message: 'Kode lisensi AsesMerdeka Mitra (ASM-RS26-...) wajib diisi.',
      });
    }

    const envCheck = validateLicenseEnvironmentBoundary(cleanCode, null);
    if (!envCheck.allowed) {
      await recordPartnerRateLimitAttempt(clientIp);
      return res.status(envCheck.status || 403).json({
        ok: false,
        reason: envCheck.reason || 'ENVIRONMENT_MISMATCH',
        message: envCheck.message || 'Kode lisensi tidak cocok dengan environment server.',
      });
    }

    const partner = await resolvePartnerStatusFromRedis(cleanCode);
    if (!partner.isPartner || partner.isRevoked) {
      await recordPartnerRateLimitAttempt(clientIp);
      return res.status(403).json({
        ok: false,
        reason: partner.isRevoked ? 'PARTNER_REVOKED' : partner.reason || 'NOT_A_PARTNER_LICENSE',
        message: partner.isRevoked
          ? 'Lisensi Mitra Anda telah dicabut dan tidak dapat mengakses halaman integrasi.'
          : 'Kode yang dimasukkan bukan lisensi AsesMerdeka Mitra (ASM-RS26-...) yang aktif.',
      });
    }
    await clearPartnerRateLimit(clientIp);

    const action = String(body.action || 'get_config').trim().toLowerCase();

    // 1. auth_status / get_config
    if (action === 'auth_status' || action === 'get_config') {
      if (!isVaultConfigured()) {
        return res.status(503).json({
          ok: false,
          reason: 'PARTNER_VAULT_NOT_CONFIGURED',
          message:
            'Kunci enkripsi vault mitra (PARTNER_VAULT_ENCRYPTION_KEY) belum dikonfigurasi pada server.',
        });
      }
      const seller = await ensurePartnerSellerInitialized(partner, req);
      const customerCount = await getPartnerCustomerCountFromV2(partner.resellerId);
      return res.status(200).json({
        ok: true,
        config: toSafePartnerConfigPayload(partner, seller, req, customerCount),
        message: 'Konfigurasi integrasi Mitra berhasil dimuat.',
      });
    }

    // 2. save_config
    if (action === 'save_config') {
      if (partner.isSuspended) {
        return res.status(403).json({
          ok: false,
          reason: 'PARTNER_SUSPENDED',
          message: 'Status Mitra sedang ditangguhkan sehingga konfigurasi tidak dapat diubah.',
        });
      }
      if (!isVaultConfigured()) {
        return res.status(503).json({
          ok: false,
          reason: 'PARTNER_VAULT_NOT_CONFIGURED',
          message: 'Kunci enkripsi vault mitra belum dikonfigurasi pada server.',
        });
      }

      const seller = await ensurePartnerSellerInitialized(partner, req);
      const forwardUrlRaw =
        body.secondaryForwardUrl !== undefined
          ? String(body.secondaryForwardUrl || '').trim()
          : seller.secondaryForwardUrl || '';
      const forwardCheck = validateSecondaryForwardUrl(forwardUrlRaw);
      if (!forwardCheck.valid) {
        return res.status(400).json({
          ok: false,
          reason: forwardCheck.reason || 'INVALID_FORWARD_URL',
          message:
            'URL Secondary Forwarder tidak valid. Gunakan HTTPS publik (bukan localhost, IP privat, atau domain AsesMerdeka sendiri).',
        });
      }

      const nowIso = new Date().toISOString();
      const nextSeller = {
        ...seller,
        updatedAt: nowIso,
      };

      if (body.partnerDisplayName !== undefined) {
        nextSeller.partnerDisplayName = String(body.partnerDisplayName || '').trim().slice(0, 120);
      }

      if (typeof body.merchantKey === 'string' && body.merchantKey.trim()) {
        const cleanMerchantKey = body.merchantKey.trim();
        if (cleanMerchantKey.length < 8) {
          return res.status(400).json({
            ok: false,
            reason: 'INVALID_MERCHANT_KEY',
            message: 'Merchant Key terlalu pendek. Salin seluruh Merchant Key dari dashboard Lynk.id.',
          });
        }
        nextSeller.merchantKeyEncrypted = encryptVaultSecret(cleanMerchantKey, {
          aad: `${partner.resellerId}:lynk_merchant_key`,
        });
        nextSeller.merchantKeyMask = maskSecretPreview(cleanMerchantKey);
      }

      if (body.clearOpenApiKey === true) {
        nextSeller.openApiKeyEncrypted = null;
        nextSeller.openApiKeyMask = null;
      } else if (typeof body.openApiKey === 'string' && body.openApiKey.trim()) {
        const cleanOpenApiKey = body.openApiKey.trim();
        nextSeller.openApiKeyEncrypted = encryptVaultSecret(cleanOpenApiKey, {
          aad: `${partner.resellerId}:lynk_api_key`,
        });
        nextSeller.openApiKeyMask = maskSecretPreview(cleanOpenApiKey);
      }

      if (Array.isArray(body.productMatchTitles)) {
        nextSeller.productMatchTitles = body.productMatchTitles
          .map((t) => String(t || '').trim().slice(0, 160))
          .filter(Boolean)
          .slice(0, 10);
      } else if (typeof body.productMatchTitle === 'string') {
        const single = body.productMatchTitle.trim().slice(0, 160);
        nextSeller.productMatchTitles = single ? [single] : [];
      }

      if (body.captureModeActive !== undefined) {
        nextSeller.captureModeActive = Boolean(body.captureModeActive);
      }
      if (body.clearCapturedUuid === true) {
        nextSeller.capturedItemUuid = '';
        nextSeller.capturedSnapshot = null;
      }

      nextSeller.secondaryForwardUrl = forwardCheck.url;
      nextSeller.secondaryForwardEnabled = Boolean(
        body.secondaryForwardEnabled !== undefined
          ? body.secondaryForwardEnabled && forwardCheck.url
          : nextSeller.secondaryForwardEnabled && forwardCheck.url
      );

      await savePartnerSellerRecord(partner.resellerId, nextSeller);
      const customerCount = await getPartnerCustomerCountFromV2(partner.resellerId);

      emitStructuredLog('info', 'partner_portal', 'partner_config_saved', {
        resellerId: partner.resellerId,
        hasMerchantKey: Boolean(nextSeller.merchantKeyEncrypted),
        hasOpenApiKey: Boolean(nextSeller.openApiKeyEncrypted),
        titleCount: nextSeller.productMatchTitles.length,
        captureModeActive: nextSeller.captureModeActive,
        secondaryForwardEnabled: nextSeller.secondaryForwardEnabled,
      });

      return res.status(200).json({
        ok: true,
        config: toSafePartnerConfigPayload(partner, nextSeller, req, customerCount),
        message: 'Konfigurasi integrasi Lynk.id Mitra berhasil disimpan dengan enkripsi AES-256-GCM.',
      });
    }

    // 3. rotate_webhook_token
    if (action === 'rotate_webhook_token') {
      if (partner.isSuspended) {
        return res.status(403).json({
          ok: false,
          reason: 'PARTNER_SUSPENDED',
          message: 'Status Mitra ditangguhkan sehingga URL Webhook tidak dapat diputar ulang.',
        });
      }
      if (!isVaultConfigured()) {
        return res.status(503).json({
          ok: false,
          reason: 'PARTNER_VAULT_NOT_CONFIGURED',
          message: 'Kunci enkripsi vault mitra belum dikonfigurasi pada server.',
        });
      }

      const seller = await ensurePartnerSellerInitialized(partner, req);
      const oldHash = seller.routeTokenHash;
      const newToken = generatePartnerRouteToken();
      const newHash = hashRouteToken(newToken);
      const newEncrypted = encryptVaultSecret(newToken, {
        aad: `${partner.resellerId}:route_token`,
      });
      const nowIso = new Date().toISOString();

      await savePartnerTokenIndex(newToken, {
        resellerId: partner.resellerId,
        resellerCode: partner.resellerCode,
        environment: partner.environment,
        updatedAt: nowIso,
      });
      const nextSeller = {
        ...seller,
        routeTokenHash: newHash,
        routeTokenEncrypted: newEncrypted,
        lastTestEventAt: null,
        updatedAt: nowIso,
      };
      await savePartnerSellerRecord(partner.resellerId, nextSeller);
      if (oldHash && oldHash !== newHash) {
        await deletePartnerTokenIndexByHash(oldHash);
      }

      const customerCount = await getPartnerCustomerCountFromV2(partner.resellerId);
      emitStructuredLog('info', 'partner_portal', 'partner_webhook_token_rotated', {
        resellerId: partner.resellerId,
      });

      return res.status(200).json({
        ok: true,
        config: toSafePartnerConfigPayload(partner, nextSeller, req, customerCount),
        message: 'URL Webhook unik berhasil diperbarui. Silakan tempel URL baru ini di Dashboard Lynk.id Anda.',
      });
    }

    // 4. list_orders
    if (action === 'list_orders') {
      const safePage = Math.max(1, Math.floor(Number(body.page) || 1));
      const safePageSize = Math.min(Math.max(1, Math.floor(Number(body.pageSize) || 20)), 50);
      const offset = (safePage - 1) * safePageSize;
      const { refIds, totalCount } = await listPartnerOrderRefIds(partner.resellerId, {
        offset,
        limit: safePageSize,
      });
      const rawOrders = await Promise.all(refIds.map((ref) => getLynkOrderRecord(ref)));
      const orders = rawOrders
        .filter(
          (o) =>
            o &&
            String(o.resellerOwnerId || '').trim().toUpperCase() === partner.resellerId
        )
        .map(formatSafeOrderSummary)
        .filter(Boolean);

      return res.status(200).json({
        ok: true,
        orders,
        pagination: {
          page: safePage,
          pageSize: safePageSize,
          totalCount,
          totalPages: Math.max(1, Math.ceil(totalCount / safePageSize)),
          hasMore: offset + refIds.length < totalCount,
        },
      });
    }

    // 5. resend_order_email
    if (action === 'resend_order_email') {
      if (partner.isSuspended) {
        return res.status(403).json({
          ok: false,
          reason: 'PARTNER_SUSPENDED',
          message: 'Status Mitra sedang ditangguhkan sehingga pengiriman ulang email ditolak.',
        });
      }
      const cleanRefId = normalizeLynkRefId(body.refId || '');
      if (!cleanRefId) {
        return res.status(400).json({
          ok: false,
          reason: 'INVALID_REF_ID',
          message: 'Nomor pesanan (refId) tidak valid.',
        });
      }
      const order = await getLynkOrderRecord(cleanRefId);
      if (!order) {
        return res.status(404).json({
          ok: false,
          reason: 'ORDER_NOT_FOUND',
          message: 'Pesanan tidak ditemukan.',
        });
      }
      if (String(order.resellerOwnerId || '').trim().toUpperCase() !== partner.resellerId) {
        return res.status(403).json({
          ok: false,
          reason: 'FORBIDDEN_TENANT',
          message: 'Anda tidak memiliki akses ke pesanan mitra lain.',
        });
      }
      if (order.status !== 'issued' || !order.licenseCode) {
        return res.status(409).json({
          ok: false,
          reason: 'ORDER_NOT_ISSUED',
          message: 'Email aktivasi hanya dapat dikirim ulang untuk pesanan berstatus terbit (issued).',
        });
      }

      const nowIso = new Date().toISOString();
      let targetEmail = order.customerEmail || '';
      let targetEmailHash = order.customerEmailHash || '';
      let targetEmailMasked = order.customerEmailMasked || '';
      const correctionHistory = Array.isArray(order.emailCorrectionHistory)
        ? [...order.emailCorrectionHistory]
        : [];

      if (typeof body.correctedEmail === 'string' && body.correctedEmail.trim()) {
        const cleanCorrected = normalizeEmailAddress(body.correctedEmail);
        if (!cleanCorrected) {
          return res.status(400).json({
            ok: false,
            reason: 'INVALID_CORRECTED_EMAIL',
            message: 'Alamat email koreksi tidak valid.',
          });
        }
        correctionHistory.push({
          at: nowIso,
          previousMasked: targetEmailMasked || null,
          nextMasked: maskEmailAddress(cleanCorrected),
          reason: String(body.correctionReason || 'Koreksi email oleh Mitra').trim().slice(0, 160),
        });
        targetEmail = cleanCorrected;
        targetEmailHash = hashNormalizedEmail(cleanCorrected);
        targetEmailMasked = maskEmailAddress(cleanCorrected);
      }

      if (!targetEmail) {
        return res.status(400).json({
          ok: false,
          reason: 'MISSING_TARGET_EMAIL',
          message: 'Email penerima tidak tersedia. Masukkan email koreksi yang valid.',
        });
      }

      const seller = await getPartnerSellerRecord(partner.resellerId);
      const sentProof = await sendLicenseActivationEmail({
        toEmail: targetEmail,
        customerName: order.customerName || '',
        planId: 'reseller_customer',
        licenseCode: order.licenseCode,
        refId: cleanRefId,
        environment: order.environment || partner.environment,
        partnerDisplayName: seller?.partnerDisplayName || order.partnerDisplayName || partner.label,
      });

      const mergedProof = {
        ...sentProof,
        attempts: Number(order.deliveryProof?.attempts || 0) + (sentProof.attempts || 0),
      };

      const updatedOrder = {
        ...order,
        customerEmail: targetEmail,
        customerEmailHash: targetEmailHash,
        customerEmailMasked: targetEmailMasked,
        deliveryProof: mergedProof,
        emailCorrectionHistory: correctionHistory,
        updatedAt: nowIso,
      };
      await saveLynkOrderRecord(cleanRefId, updatedOrder);

      emitStructuredLog('info', 'partner_portal', 'partner_order_email_resent', {
        resellerId: partner.resellerId,
        refId: cleanRefId,
        deliveryStatus: mergedProof.status,
        emailCorrected: Boolean(body.correctedEmail && String(body.correctedEmail).trim()),
      });

      return res.status(200).json({
        ok: mergedProof.status === 'sent',
        deliveryStatus: mergedProof.status,
        order: formatSafeOrderSummary(updatedOrder),
        message:
          mergedProof.status === 'sent'
            ? `Email aktivasi berhasil dikirim ulang ke ${targetEmailMasked}.`
            : `Gagal mengirim ulang email aktivasi (${mergedProof.errorCode || mergedProof.status}).`,
      });
    }

    // 6. export_delivery_proof
    if (action === 'export_delivery_proof') {
      const cleanRefId = normalizeLynkRefId(body.refId || '');
      if (!cleanRefId) {
        return res.status(400).json({
          ok: false,
          reason: 'INVALID_REF_ID',
          message: 'Nomor pesanan (refId) tidak valid.',
        });
      }
      const order = await getLynkOrderRecord(cleanRefId);
      if (!order) {
        return res.status(404).json({
          ok: false,
          reason: 'ORDER_NOT_FOUND',
          message: 'Pesanan tidak ditemukan.',
        });
      }
      if (String(order.resellerOwnerId || '').trim().toUpperCase() !== partner.resellerId) {
        return res.status(403).json({
          ok: false,
          reason: 'FORBIDDEN_TENANT',
          message: 'Anda tidak memiliki akses ke pesanan mitra lain.',
        });
      }

      const seller = await getPartnerSellerRecord(partner.resellerId);
      const doc = {
        documentId: `PROOF-${cleanRefId.slice(-8).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`,
        generatedAt: new Date().toISOString(),
        resellerId: partner.resellerId,
        partnerDisplayName: seller?.partnerDisplayName || order.partnerDisplayName || partner.label || partner.resellerId,
        refId: cleanRefId,
        itemTitle: order.itemTitle || '',
        orderStatus: order.status,
        issuedAt: order.issuedAt || order.createdAt || null,
        maskedLicenseCode: order.licenseCode ? maskLicenseCodeForOutput(order.licenseCode) : null,
        recipientMasked: order.customerEmailMasked || order.deliveryProof?.recipientMasked || null,
        deliveryProof: order.deliveryProof || null,
        emailCorrectionHistory: Array.isArray(order.emailCorrectionHistory)
          ? order.emailCorrectionHistory
          : [],
      };

      return res.status(200).json({
        ok: true,
        proof: doc,
        textContent: buildDeliveryProofText(doc),
        message: 'Bukti pengiriman berhasil disusun.',
      });
    }

    // 7. revoke_order_license
    if (action === 'revoke_order_license') {
      if (partner.isSuspended) {
        return res.status(403).json({
          ok: false,
          reason: 'PARTNER_SUSPENDED',
          message: 'Status Mitra sedang ditangguhkan sehingga pencabutan tidak dapat dilakukan.',
        });
      }
      const outcome = await revokePartnerCustomerOrderAudited({
        resellerId: partner.resellerId,
        resellerCode: partner.resellerCode,
        refId: body.refId,
        reason: body.reason,
        actor: 'partner_portal',
      });
      return res.status(outcome.status || 200).json(outcome);
    }

    // 8. get_authorization_letter
    if (action === 'get_authorization_letter') {
      const seller = await getPartnerSellerRecord(partner.resellerId);
      const docHash = crypto
        .createHash('sha256')
        .update(`${partner.resellerId}:${partner.resellerCode}`, 'utf8')
        .digest('hex')
        .slice(0, 8)
        .toUpperCase();
      return res.status(200).json({
        ok: true,
        letter: {
          documentNumber: `ASM-OTR/${new Date().getUTCFullYear()}/${partner.resellerId}/${docHash}`,
          issuedDate: new Date().toISOString(),
          partnerName: seller?.partnerDisplayName || partner.label || `Mitra ${partner.resellerId}`,
          resellerId: partner.resellerId,
          maskedPartnerCode: maskLicenseCodeForOutput(partner.resellerCode),
          partnerStatus: partner.resellerStatus,
          issuerName: 'AsesMerdeka',
          officialAppUrl: getSafePublicAppUrl(req),
          rightsSummary:
            'Pemegang kode di atas merupakan Mitra Resmi AsesMerdeka yang diberi otorisasi sah untuk memasarkan dan mendistribusikan akses lisensi pelanggan AsesMerdeka Personal melalui halaman toko digital resmi milik Mitra (termasuk Lynk.id). Setiap transaksi sah berhak atas 1 (satu) kode lisensi unik resmi AsesMerdeka Personal (masa aktif 365 hari sejak aktivasi pertama, maksimal 2 perangkat pribadi). Otorisasi ini berlaku selama status keanggotaan Mitra berstatus aktif dan tidak dicabut.',
        },
      });
    }

    return res.status(400).json({
      ok: false,
      reason: 'UNKNOWN_ACTION',
      message: `Aksi '${action}' tidak dikenal pada endpoint Mitra.`,
    });
  } catch (error) {
    if (error instanceof VaultConfigError || error?.name === 'VaultConfigError') {
      return res.status(503).json({
        ok: false,
        reason: error.reason || 'PARTNER_VAULT_NOT_CONFIGURED',
        message: error.message,
      });
    }
    if (error instanceof VaultDecryptError || error?.name === 'VaultDecryptError') {
      return res.status(500).json({
        ok: false,
        reason: error.reason || 'PARTNER_VAULT_DECRYPT_FAILED',
        message: error.message,
      });
    }
    if (
      error instanceof RedisUnavailableError ||
      error instanceof LynkRedisError ||
      error?.name === 'RedisUnavailableError' ||
      error?.name === 'LynkRedisError'
    ) {
      return res.status(503).json({
        ok: false,
        redisUnavailable: true,
        reason: error.reason || 'REDIS_UNAVAILABLE',
        message: error.message || 'Layanan penyimpanan server sementara tidak tersedia.',
      });
    }
    return res.status(500).json({
      ok: false,
      reason: 'INTERNAL_SERVER_ERROR',
      message: 'Terjadi kesalahan internal pada server Mitra.',
    });
  }
}
