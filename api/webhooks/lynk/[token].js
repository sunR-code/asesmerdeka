import {
  getRedisCredentials,
  assertRedisConfiguredForProduction,
  RedisUnavailableError,
  LockContentionError,
  FencedWriteConflictError,
} from '../../activate-license.js';
import {
  LynkRedisError,
  timingSafeEqualHexOrString,
  verifyLynkWebhookSignature,
  parseLynkWebhookPayload,
  evaluateLynkOrderEligibility,
  verifyLynkOrderViaOpenApi,
  getLynkOrderRecord,
  saveLynkOrderRecord,
  getLynkMessageRecord,
  saveLynkMessageRecord,
} from '../../_lib/lynkidWebhook.js';
import { provisionDirectLicenseForLynkOrder } from '../../_lib/licenseProvisioning.js';

const MIN_WEBHOOK_TOKEN_LENGTH = 32;

function logWebhookEvent(level, payload) {
  try {
    const line = JSON.stringify({
      event: 'lynkid_direct_webhook',
      ts: new Date().toISOString(),
      ...payload,
    });
    if (level === 'error') console.error(line);
    else console.info(line);
  } catch {
    // ignore logging error
  }
}

function extractRouteToken(req) {
  if (req?.query?.token !== undefined) {
    const raw = Array.isArray(req.query.token) ? req.query.token[0] : req.query.token;
    return String(raw || '').trim();
  }
  const rawUrl = String(req?.url || '').split('?')[0];
  const segments = rawUrl.split('/').filter(Boolean);
  return segments.length > 0 ? decodeURIComponent(segments[segments.length - 1]).trim() : '';
}

function getHeaderCaseInsensitive(headers, targetName) {
  if (!headers || typeof headers !== 'object') return '';
  const lowerTarget = targetName.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (String(k).toLowerCase() === lowerTarget) {
      return Array.isArray(v) ? String(v[0] || '') : String(v || '');
    }
  }
  return '';
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({
      ok: false,
      reason: 'METHOD_NOT_ALLOWED',
      message: 'Metode HTTP tidak diizinkan. Gunakan POST.',
    });
  }

  const startMs = Date.now();
  try {
    const configuredToken = String(process.env.LYNK_OFFICIAL_WEBHOOK_TOKEN || '').trim();
    if (!configuredToken || configuredToken.length < MIN_WEBHOOK_TOKEN_LENGTH) {
      logWebhookEvent('error', { stage: 'token_config', reason: 'WEBHOOK_NOT_CONFIGURED' });
      return res.status(503).json({
        ok: false,
        reason: 'WEBHOOK_NOT_CONFIGURED',
        message: 'Token rute webhook Lynk.id belum dikonfigurasi pada server.',
      });
    }

    const receivedToken = extractRouteToken(req);
    if (!timingSafeEqualHexOrString(receivedToken, configuredToken)) {
      logWebhookEvent('error', { stage: 'token_auth', reason: 'INVALID_WEBHOOK_TOKEN' });
      return res.status(401).json({
        ok: false,
        reason: 'INVALID_WEBHOOK_TOKEN',
        message: 'Token rute webhook tidak valid.',
      });
    }

    let rawBody;
    try {
      rawBody = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
        throw new Error('INVALID_BODY_OBJECT');
      }
    } catch {
      return res.status(400).json({
        ok: false,
        reason: 'INVALID_JSON',
        message: 'Body JSON webhook tidak valid.',
      });
    }

    const parsed = parseLynkWebhookPayload(rawBody);

    // Fast-path: test_event from Lynk.id Dashboard "Test URL" (sent without signature)
    if (parsed.event === 'test_event') {
      logWebhookEvent('info', {
        stage: 'test_event',
        httpStatus: 200,
        elapsedMs: Date.now() - startMs,
      });
      return res.status(200).json({
        ok: true,
        event: 'test_event',
        received: true,
        licenseIssued: false,
        message: 'Koneksi webhook Lynk.id AsesMerdeka aktif.',
      });
    }

    const merchantKey = String(process.env.LYNK_OFFICIAL_MERCHANT_KEY || '').trim();
    if (!merchantKey) {
      logWebhookEvent('error', { stage: 'merchant_key_config', reason: 'MERCHANT_KEY_NOT_CONFIGURED' });
      return res.status(503).json({
        ok: false,
        reason: 'MERCHANT_KEY_NOT_CONFIGURED',
        message: 'Merchant Key webhook Lynk.id belum dikonfigurasi pada server.',
      });
    }

    const sigHeader = getHeaderCaseInsensitive(req.headers, 'x-lynk-signature');
    const isSigValid = verifyLynkWebhookSignature({
      signatureHeader: sigHeader,
      grandTotal: parsed.totals.grandTotalRaw,
      refId: parsed.rawRefId,
      messageId: parsed.rawMessageId,
      merchantKey,
    });
    if (!isSigValid) {
      logWebhookEvent('error', {
        stage: 'signature_auth',
        reason: 'INVALID_SIGNATURE',
        receivedEvent: parsed.event || null,
      });
      return res.status(401).json({
        ok: false,
        reason: 'INVALID_SIGNATURE',
        message: 'Tanda tangan X-Lynk-Signature tidak valid.',
      });
    }

    if (parsed.event !== 'payment.received') {
      return res.status(200).json({
        ok: true,
        ignored: true,
        reason: 'UNHANDLED_EVENT',
        event: parsed.event,
        licenseIssued: false,
      });
    }

    if (parsed.messageAction !== 'SUCCESS') {
      return res.status(200).json({
        ok: true,
        ignored: true,
        reason: 'NON_SUCCESS_ACTION',
        licenseIssued: false,
      });
    }

    if (!parsed.messageId || !parsed.refId) {
      return res.status(400).json({
        ok: false,
        reason: 'MISSING_EVENT_IDENTIFIERS',
        message: 'Field message_id atau refId tidak lengkap atau tidak valid.',
      });
    }

    // Fail-closed Redis check in Production so Lynk marks event Failed for manual Resend
    assertRedisConfiguredForProduction(getRedisCredentials());

    const existingMsg = await getLynkMessageRecord(parsed.messageId);
    const existingOrder = await getLynkOrderRecord(parsed.refId);
    if (existingOrder?.status === 'issued' || (existingMsg && existingMsg.status === 'issued')) {
      const replayTargetRef = existingOrder?.refId || existingMsg?.refId || parsed.refId;
      const replayRes = await provisionDirectLicenseForLynkOrder({
        refId: replayTargetRef,
        messageId: parsed.messageId,
        planId: existingOrder?.planId || 'regular_annual',
        customerName: parsed.customer.name,
        customerEmail: parsed.customer.email,
      });
      if (!replayRes.ok) {
        return res.status(replayRes.status || 500).json({
          ok: false,
          reason: replayRes.reason || 'PROVISION_REPLAY_FAILED',
          licenseIssued: false,
        });
      }
      logWebhookEvent('info', {
        stage: 'idempotent_replay',
        refId: replayTargetRef,
        planId: replayRes.planId,
        deliveryStatus: replayRes.deliveryProof?.status || null,
        emailRetried: Boolean(replayRes.emailRetried),
        elapsedMs: Date.now() - startMs,
      });
      return res.status(200).json({
        ok: true,
        idempotentReplay: true,
        status: 'issued',
        planId: replayRes.planId,
        refId: replayTargetRef,
        environment: replayRes.environment,
        licenseIssued: false,
        deliveryStatus: replayRes.deliveryProof?.status || 'unknown',
        emailRetried: Boolean(replayRes.emailRetried),
      });
    }

    if (existingOrder?.status === 'quarantined') {
      return res.status(200).json({
        ok: true,
        idempotentReplay: true,
        quarantined: true,
        reason: existingOrder.quarantineReason || 'QUARANTINED',
        refId: parsed.refId,
        licenseIssued: false,
      });
    }

    const eligibility = evaluateLynkOrderEligibility(parsed);
    if (eligibility.outcome === 'ignore') {
      await saveLynkMessageRecord(parsed.messageId, {
        messageId: parsed.messageId,
        refId: parsed.refId,
        status: 'ignored',
        reason: eligibility.reason,
        processedAt: new Date().toISOString(),
      });
      return res.status(200).json({
        ok: true,
        ignored: true,
        reason: eligibility.reason,
        licenseIssued: false,
      });
    }

    if (eligibility.outcome === 'reject') {
      return res.status(eligibility.statusCode || 400).json({
        ok: false,
        reason: eligibility.reason,
        licenseIssued: false,
      });
    }

    if (eligibility.outcome === 'quarantine') {
      const nowIso = new Date().toISOString();
      await saveLynkOrderRecord(parsed.refId, {
        refId: parsed.refId,
        provider: 'lynkid',
        channel: 'direct_webhook',
        messageId: parsed.messageId,
        status: 'quarantined',
        quarantineReason: eligibility.reason,
        grandTotal: Number(parsed.totals.grandTotal) || 0,
        customerPay: Number(parsed.totals.customerPay) || 0,
        itemCount: parsed.items.length,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      await saveLynkMessageRecord(parsed.messageId, {
        messageId: parsed.messageId,
        refId: parsed.refId,
        status: 'quarantined',
        reason: eligibility.reason,
        processedAt: nowIso,
      });
      logWebhookEvent('info', {
        stage: 'quarantined',
        refId: parsed.refId,
        reason: eligibility.reason,
        elapsedMs: Date.now() - startMs,
      });
      return res.status(200).json({
        ok: true,
        quarantined: true,
        reason: eligibility.reason,
        refId: parsed.refId,
        licenseIssued: false,
      });
    }

    // Optional Mode 2 Open API Enrichment (non-blocker when LYNK_OFFICIAL_API_KEY is unset)
    const openApiCheck = await verifyLynkOrderViaOpenApi(parsed.refId);
    if (openApiCheck.performed && !openApiCheck.ok) {
      if (openApiCheck.quarantine) {
        const nowIso = new Date().toISOString();
        await saveLynkOrderRecord(parsed.refId, {
          refId: parsed.refId,
          provider: 'lynkid',
          channel: 'direct_webhook',
          messageId: parsed.messageId,
          status: 'quarantined',
          quarantineReason: openApiCheck.reason,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        await saveLynkMessageRecord(parsed.messageId, {
          messageId: parsed.messageId,
          refId: parsed.refId,
          status: 'quarantined',
          reason: openApiCheck.reason,
          processedAt: nowIso,
        });
        return res.status(200).json({
          ok: true,
          quarantined: true,
          reason: openApiCheck.reason,
          refId: parsed.refId,
          licenseIssued: false,
        });
      }
      if (openApiCheck.ignore) {
        return res.status(200).json({
          ok: true,
          ignored: true,
          reason: openApiCheck.reason,
          licenseIssued: false,
        });
      }
      return res.status(openApiCheck.statusCode || 503).json({
        ok: false,
        reason: openApiCheck.reason || 'OPEN_API_VERIFICATION_FAILED',
        licenseIssued: false,
      });
    }

    const provisionRes = await provisionDirectLicenseForLynkOrder({
      refId: parsed.refId,
      messageId: parsed.messageId,
      planId: eligibility.planId,
      customerName: parsed.customer.name,
      customerEmail: parsed.customer.email,
      customerPhone: parsed.customer.phone,
      grandTotal: eligibility.grandTotal,
      customerPay: eligibility.customerPay,
      itemTitle: eligibility.itemTitle,
      itemUuid: eligibility.itemUuid,
      openApiVerification: openApiCheck,
    });

    if (!provisionRes.ok) {
      return res.status(provisionRes.status || 500).json({
        ok: false,
        reason: provisionRes.reason || 'PROVISION_FAILED',
        licenseIssued: false,
      });
    }

    logWebhookEvent('info', {
      stage: provisionRes.idempotentReplay ? 'idempotent_replay' : 'issued',
      refId: parsed.refId,
      planId: provisionRes.planId,
      environment: provisionRes.environment,
      deliveryStatus: provisionRes.deliveryProof?.status || null,
      emailRetried: Boolean(provisionRes.emailRetried),
      elapsedMs: Date.now() - startMs,
    });

    // NEVER return raw licenseCode, raw buyer email, or secrets in webhook HTTP response.
    return res.status(200).json({
      ok: true,
      idempotentReplay: Boolean(provisionRes.idempotentReplay),
      status: provisionRes.orderStatus || 'issued',
      planId: provisionRes.planId,
      refId: parsed.refId,
      environment: provisionRes.environment,
      licenseIssued: !provisionRes.idempotentReplay,
      deliveryStatus: provisionRes.deliveryProof?.status || 'unknown',
      emailRetried: Boolean(provisionRes.emailRetried),
    });
  } catch (error) {
    if (
      error instanceof RedisUnavailableError ||
      error instanceof LynkRedisError ||
      error?.name === 'RedisUnavailableError' ||
      error?.name === 'LynkRedisError'
    ) {
      logWebhookEvent('error', { stage: 'redis', reason: error.reason || 'REDIS_UNAVAILABLE' });
      return res.status(503).json({
        ok: false,
        redisUnavailable: true,
        reason: error.reason || 'REDIS_UNAVAILABLE',
        message: 'Layanan penyimpanan sementara tidak tersedia. Silakan Resend dari Webhook History.',
      });
    }
    if (
      error instanceof LockContentionError ||
      error instanceof FencedWriteConflictError ||
      error?.name === 'LockContentionError' ||
      error?.name === 'FencedWriteConflictError'
    ) {
      logWebhookEvent('error', { stage: 'lock', reason: error.reason || 'LOCK_CONTENTION' });
      return res.status(503).json({
        ok: false,
        lockContention: true,
        reason: error.reason || 'LOCK_CONTENTION',
        message: 'Transaksi sedang diproses. Silakan coba lagi atau Resend dari Webhook History.',
      });
    }
    logWebhookEvent('error', { stage: 'unhandled', reason: 'INTERNAL_SERVER_ERROR' });
    return res.status(500).json({
      ok: false,
      reason: 'INTERNAL_SERVER_ERROR',
      message: 'Terjadi kesalahan internal saat memproses webhook Lynk.id.',
    });
  }
}
