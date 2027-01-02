import {
  getRedisCredentials,
  assertRedisConfiguredForProduction,
  resolveLicenseRuntimeEnvironment,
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
import {
  decryptVaultSecret,
  VaultConfigError,
  VaultDecryptError,
} from '../../_lib/cryptoVault.js';
import {
  getPartnerSellerByRouteToken,
  savePartnerSellerRecord,
  evaluatePartnerLynkOrderEligibility,
  addPartnerOrderToIndex,
  forwardLynkWebhookBestEffort,
} from '../../_lib/partnerWebhookStore.js';
import { provisionResellerCustomerForLynkOrder } from '../../_lib/resellerCustomerProvisioning.js';

const MIN_WEBHOOK_TOKEN_LENGTH = 32;

function logWebhookEvent(level, payload, eventName = 'lynkid_direct_webhook') {
  try {
    const line = JSON.stringify({
      event: eventName,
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

async function handlePartnerWebhookRequest({ req, res, seller, rawBody, parsed, startMs }) {
  const eventName = 'lynkid_partner_webhook';
  const runtimeEnv = resolveLicenseRuntimeEnvironment();
  const sellerEnv = String(seller?.environment || 'production').trim().toLowerCase();

  if (
    (runtimeEnv === 'preview' && sellerEnv !== 'staging') ||
    (runtimeEnv === 'production' && sellerEnv !== 'production')
  ) {
    logWebhookEvent('error', { stage: 'env_boundary', reason: 'ENVIRONMENT_MISMATCH', resellerId: seller.resellerId }, eventName);
    return res.status(403).json({
      ok: false,
      reason: 'ENVIRONMENT_MISMATCH',
      message: 'Webhook mitra tidak cocok dengan environment server.',
    });
  }

  // Fast-path: test_event from Partner's Lynk.id Dashboard "Test URL" (sent without signature)
  if (parsed.event === 'test_event') {
    const nowIso = new Date().toISOString();
    await savePartnerSellerRecord(seller.resellerId, {
      ...seller,
      lastTestEventAt: nowIso,
      updatedAt: nowIso,
    });
    logWebhookEvent('info', {
      stage: 'test_event',
      resellerId: seller.resellerId,
      httpStatus: 200,
      elapsedMs: Date.now() - startMs,
    }, eventName);
    return res.status(200).json({
      ok: true,
      event: 'test_event',
      channel: 'partner_webhook',
      received: true,
      licenseIssued: false,
      message: 'Koneksi webhook Lynk.id Mitra AsesMerdeka aktif.',
    });
  }

  if (!seller.merchantKeyEncrypted) {
    logWebhookEvent('error', { stage: 'merchant_key_config', resellerId: seller.resellerId, reason: 'PARTNER_MERCHANT_KEY_NOT_CONFIGURED' }, eventName);
    return res.status(503).json({
      ok: false,
      reason: 'PARTNER_MERCHANT_KEY_NOT_CONFIGURED',
      message: 'Merchant Key Mitra belum disimpan pada halaman Integrasi Mitra AsesMerdeka.',
    });
  }

  const decryptedMerchant = decryptVaultSecret(seller.merchantKeyEncrypted, {
    aad: `${seller.resellerId}:lynk_merchant_key`,
  });
  const sigHeader = getHeaderCaseInsensitive(req.headers, 'x-lynk-signature');
  const isSigValid = verifyLynkWebhookSignature({
    signatureHeader: sigHeader,
    grandTotal: parsed.totals.grandTotalRaw,
    refId: parsed.rawRefId,
    messageId: parsed.rawMessageId,
    merchantKey: decryptedMerchant.plaintext,
  });

  if (!isSigValid) {
    logWebhookEvent('error', {
      stage: 'signature_auth',
      resellerId: seller.resellerId,
      reason: 'INVALID_SIGNATURE',
      receivedEvent: parsed.event || null,
    }, eventName);
    return res.status(401).json({
      ok: false,
      reason: 'INVALID_SIGNATURE',
      message: 'Tanda tangan X-Lynk-Signature Mitra tidak valid.',
    });
  }

  if (parsed.event !== 'payment.received') {
    return res.status(200).json({
      ok: true,
      ignored: true,
      channel: 'partner_webhook',
      reason: 'UNHANDLED_EVENT',
      event: parsed.event,
      licenseIssued: false,
    });
  }

  if (parsed.messageAction !== 'SUCCESS') {
    return res.status(200).json({
      ok: true,
      ignored: true,
      channel: 'partner_webhook',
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

  assertRedisConfiguredForProduction(getRedisCredentials());

  const existingMsg = await getLynkMessageRecord(parsed.messageId);
  const existingOrder = await getLynkOrderRecord(parsed.refId);
  if (existingOrder?.status === 'revoked') {
    return res.status(200).json({
      ok: true,
      idempotentReplay: true,
      channel: 'partner_webhook',
      status: 'revoked',
      refId: parsed.refId,
      licenseIssued: false,
    });
  }

  if (existingOrder?.status === 'issued' || (existingMsg && existingMsg.status === 'issued')) {
    const replayTargetRef = existingOrder?.refId || existingMsg?.refId || parsed.refId;
    if (
      existingOrder?.resellerOwnerId &&
      String(existingOrder.resellerOwnerId).toUpperCase() !== String(seller.resellerId).toUpperCase()
    ) {
      return res.status(403).json({
        ok: false,
        reason: 'FORBIDDEN_TENANT',
        licenseIssued: false,
      });
    }
    const replayRes = await provisionResellerCustomerForLynkOrder({
      resellerId: seller.resellerId,
      resellerCode: seller.resellerCode,
      refId: replayTargetRef,
      messageId: parsed.messageId,
      customerName: parsed.customer.name,
      customerEmail: parsed.customer.email,
      partnerDisplayName: seller.partnerDisplayName || '',
    });
    if (!replayRes.ok) {
      return res.status(replayRes.status || 500).json({
        ok: false,
        reason: replayRes.reason || 'PROVISION_REPLAY_FAILED',
        licenseIssued: false,
      });
    }
    return res.status(200).json({
      ok: true,
      idempotentReplay: true,
      channel: 'partner_webhook',
      status: replayRes.orderStatus || 'issued',
      planId: 'reseller_customer',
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
      channel: 'partner_webhook',
      quarantined: true,
      reason: existingOrder.quarantineReason || 'QUARANTINED',
      refId: parsed.refId,
      licenseIssued: false,
    });
  }

  const eligibility = evaluatePartnerLynkOrderEligibility(parsed, seller);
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
      channel: 'partner_webhook',
      reason: eligibility.reason,
      licenseIssued: false,
    });
  }

  if (eligibility.outcome === 'quarantine') {
    const nowIso = new Date().toISOString();
    await saveLynkOrderRecord(parsed.refId, {
      refId: parsed.refId,
      provider: 'lynkid',
      channel: 'partner_webhook',
      resellerOwnerId: seller.resellerId,
      resellerOwnerCode: seller.resellerCode,
      messageId: parsed.messageId,
      status: 'quarantined',
      quarantineReason: eligibility.reason,
      grandTotal: Number(parsed.totals.grandTotal) || 0,
      customerPay: Number(parsed.totals.customerPay) || 0,
      itemCount: parsed.items.length,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    await addPartnerOrderToIndex(seller.resellerId, parsed.refId, Date.now());
    await saveLynkMessageRecord(parsed.messageId, {
      messageId: parsed.messageId,
      refId: parsed.refId,
      status: 'quarantined',
      reason: eligibility.reason,
      processedAt: nowIso,
    });
    logWebhookEvent('info', {
      stage: 'quarantined',
      resellerId: seller.resellerId,
      refId: parsed.refId,
      reason: eligibility.reason,
      elapsedMs: Date.now() - startMs,
    }, eventName);
    return res.status(200).json({
      ok: true,
      channel: 'partner_webhook',
      quarantined: true,
      reason: eligibility.reason,
      refId: parsed.refId,
      licenseIssued: false,
    });
  }

  // Optional Mode 2 Open API Enrichment when partner stored an encrypted lynk_sk_*
  let openApiCheck = { performed: false, status: 'skipped_webhook_first', ok: true };
  if (seller.openApiKeyEncrypted) {
    const decryptedApiKey = decryptVaultSecret(seller.openApiKeyEncrypted, {
      aad: `${seller.resellerId}:lynk_api_key`,
    });
    openApiCheck = await verifyLynkOrderViaOpenApi(parsed.refId, {
      apiKey: decryptedApiKey.plaintext,
    });
    if (openApiCheck.performed && !openApiCheck.ok) {
      if (openApiCheck.quarantine) {
        const nowIso = new Date().toISOString();
        await saveLynkOrderRecord(parsed.refId, {
          refId: parsed.refId,
          provider: 'lynkid',
          channel: 'partner_webhook',
          resellerOwnerId: seller.resellerId,
          resellerOwnerCode: seller.resellerCode,
          messageId: parsed.messageId,
          status: 'quarantined',
          quarantineReason: openApiCheck.reason,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        await addPartnerOrderToIndex(seller.resellerId, parsed.refId, Date.now());
        return res.status(200).json({
          ok: true,
          channel: 'partner_webhook',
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
          channel: 'partner_webhook',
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
  }

  const provisionRes = await provisionResellerCustomerForLynkOrder({
    resellerId: seller.resellerId,
    resellerCode: seller.resellerCode,
    refId: parsed.refId,
    messageId: parsed.messageId,
    customerName: parsed.customer.name,
    customerEmail: parsed.customer.email,
    customerPhone: parsed.customer.phone,
    grandTotal: eligibility.grandTotal,
    customerPay: eligibility.customerPay,
    itemTitle: eligibility.itemTitle,
    itemUuid: eligibility.itemUuid,
    partnerDisplayName: seller.partnerDisplayName || '',
    openApiVerification: openApiCheck,
  });

  if (!provisionRes.ok) {
    return res.status(provisionRes.status || 500).json({
      ok: false,
      reason: provisionRes.reason || 'PROVISION_FAILED',
      licenseIssued: false,
    });
  }

  const nowIso = new Date().toISOString();
  const nextSeller = {
    ...seller,
    lastOrderAt: nowIso,
    updatedAt: nowIso,
  };
  if (eligibility.shouldCaptureUuid && eligibility.itemUuid && !provisionRes.quarantined) {
    nextSeller.capturedItemUuid = eligibility.itemUuid;
    nextSeller.capturedSnapshot = {
      uuid: eligibility.itemUuid,
      title: eligibility.itemTitle,
      price: Number(parsed.items?.[0]?.price) || eligibility.grandTotal,
      capturedAt: nowIso,
      capturedBy: eligibility.matchedBy,
    };
    nextSeller.captureModeActive = false;
  }
  await savePartnerSellerRecord(seller.resellerId, nextSeller);

  let forwardResult = null;
  if (seller.secondaryForwardEnabled && seller.secondaryForwardUrl) {
    forwardResult = await forwardLynkWebhookBestEffort({
      url: seller.secondaryForwardUrl,
      rawBody,
      signatureHeader: sigHeader,
      timeoutMs: 2500,
    });
  }

  logWebhookEvent('info', {
    stage: provisionRes.quarantined
      ? 'quarantined_suspended'
      : provisionRes.idempotentReplay
      ? 'idempotent_replay'
      : 'issued',
    resellerId: seller.resellerId,
    refId: parsed.refId,
    planId: 'reseller_customer',
    environment: provisionRes.environment || seller.environment,
    deliveryStatus: provisionRes.deliveryProof?.status || null,
    forwarded: forwardResult ? forwardResult.forwarded : undefined,
    elapsedMs: Date.now() - startMs,
  }, eventName);

  // NEVER return raw licenseCode, buyer email, merchantKey, or openApiKey.
  return res.status(200).json({
    ok: true,
    channel: 'partner_webhook',
    idempotentReplay: Boolean(provisionRes.idempotentReplay),
    quarantined: Boolean(provisionRes.quarantined),
    ...(provisionRes.quarantineReason ? { reason: provisionRes.quarantineReason } : {}),
    status: provisionRes.orderStatus || 'issued',
    planId: 'reseller_customer',
    refId: parsed.refId,
    environment: provisionRes.environment || seller.environment,
    licenseIssued: !provisionRes.idempotentReplay && !provisionRes.quarantined,
    deliveryStatus: provisionRes.deliveryProof?.status || 'unknown',
    emailRetried: Boolean(provisionRes.emailRetried),
    ...(forwardResult ? { forwarded: forwardResult.forwarded } : {}),
  });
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
    const hasOfficialToken = configuredToken.length >= MIN_WEBHOOK_TOKEN_LENGTH;
    const receivedToken = extractRouteToken(req);

    const isOfficialMatch =
      hasOfficialToken && timingSafeEqualHexOrString(receivedToken, configuredToken);

    let partnerSeller = null;
    if (!isOfficialMatch && receivedToken.length >= MIN_WEBHOOK_TOKEN_LENGTH) {
      try {
        partnerSeller = await getPartnerSellerByRouteToken(receivedToken);
      } catch (err) {
        if (!hasOfficialToken) {
          logWebhookEvent('error', { stage: 'token_config', reason: 'WEBHOOK_NOT_CONFIGURED' });
          return res.status(503).json({
            ok: false,
            reason: 'WEBHOOK_NOT_CONFIGURED',
            message: 'Token rute webhook Lynk.id belum dikonfigurasi pada server.',
          });
        }
        throw err;
      }
    }

    if (!isOfficialMatch && !partnerSeller) {
      if (!hasOfficialToken) {
        logWebhookEvent('error', { stage: 'token_config', reason: 'WEBHOOK_NOT_CONFIGURED' });
        return res.status(503).json({
          ok: false,
          reason: 'WEBHOOK_NOT_CONFIGURED',
          message: 'Token rute webhook Lynk.id belum dikonfigurasi pada server.',
        });
      }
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

    if (partnerSeller) {
      return await handlePartnerWebhookRequest({
        req,
        res,
        seller: partnerSeller,
        rawBody,
        parsed,
        startMs,
      });
    }

    // --- Direct Official Sales Path (Fase 4B, unchanged contract) ---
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
      error instanceof VaultConfigError ||
      error?.name === 'VaultConfigError'
    ) {
      logWebhookEvent('error', { stage: 'vault_config', reason: error.reason || 'PARTNER_VAULT_NOT_CONFIGURED' }, 'lynkid_partner_webhook');
      return res.status(503).json({
        ok: false,
        reason: error.reason || 'PARTNER_VAULT_NOT_CONFIGURED',
        message: error.message || 'Konfigurasi enkripsi server mitra belum tersedia.',
      });
    }
    if (
      error instanceof VaultDecryptError ||
      error?.name === 'VaultDecryptError'
    ) {
      logWebhookEvent('error', { stage: 'vault_decrypt', reason: error.reason || 'PARTNER_VAULT_DECRYPT_FAILED' }, 'lynkid_partner_webhook');
      return res.status(500).json({
        ok: false,
        reason: error.reason || 'PARTNER_VAULT_DECRYPT_FAILED',
        message: 'Kredensial terenkripsi mitra tidak dapat diverifikasi.',
      });
    }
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
