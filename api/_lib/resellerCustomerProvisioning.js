import crypto from 'node:crypto';
import {
  getRedisCredentials,
  assertRedisConfiguredForProduction,
  getSeatRecordFromRedis,
  saveSeatRecordToRedis,
  deleteSeatRecordFromRedis,
  revokeLicenseInRedis,
  isLicenseRevokedInRedis,
  localLicenseRegistryStore,
  generateStagingLicenseCode,
  generateOrderLicenseCodeServer,
  isStagingLicenseCode,
  withDistributedLock,
} from '../activate-license.js';
import { deriveCustomerIdFromLicenseCode } from './workspaceRetention.js';
import { getRegistryEntryByCodeFromRedis } from './licenseRegistryStore.js';
import {
  normalizeLynkRefId,
  normalizeLynkMessageId,
  normalizeEmailAddress,
  hashNormalizedEmail,
  maskEmailAddress,
  getLynkOrderRecord,
  saveLynkOrderRecord,
  saveLynkMessageRecord,
} from './lynkidWebhook.js';
import {
  validateProvisioningEnvironmentContext,
  upsertAdminRegistryEntryForWebhook,
} from './licenseProvisioning.js';
import { addPartnerOrderToIndex } from './partnerWebhookStore.js';
import { sendLicenseActivationEmail } from './emailDelivery.js';
import { emitStructuredLog } from './structuredLogger.js';

function normalizeCode(raw) {
  return String(raw || '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[^A-Za-z0-9-]/g, '')
    .toUpperCase();
}

export async function resolvePartnerStatusFromRedis(rawResellerCode) {
  const cleanCode = normalizeCode(rawResellerCode);
  if (!cleanCode) {
    return { ok: false, isPartner: false, isRevoked: false, isSuspended: false, reason: 'EMPTY_CODE' };
  }

  const creds = assertRedisConfiguredForProduction(getRedisCredentials());
  const [seatRecord, registryEntry, revokedFlag] = await Promise.all([
    getSeatRecordFromRedis(cleanCode),
    getRegistryEntryByCodeFromRedis({
      creds,
      code: cleanCode,
      localStore: localLicenseRegistryStore,
    }),
    isLicenseRevokedInRedis(cleanCode),
  ]);

  if (!seatRecord && !registryEntry) {
    return {
      ok: false,
      isPartner: false,
      isRevoked: Boolean(revokedFlag),
      isSuspended: false,
      reason: 'PARTNER_NOT_FOUND',
    };
  }

  const isDeleted = Boolean(registryEntry?.deleted);
  const isRevoked =
    Boolean(revokedFlag) ||
    isDeleted ||
    Boolean(seatRecord?.revoked) ||
    seatRecord?.lifecycleState === 'revoked' ||
    registryEntry?.lifecycleState === 'revoked';

  const entitlementType = seatRecord?.entitlementType || registryEntry?.entitlementType || '';
  const planType = seatRecord?.planType || registryEntry?.planType || '';
  const hasResellerRights = Boolean(
    seatRecord?.resellerRights ||
      registryEntry?.resellerRights ||
      entitlementType === 'reseller_entitlement' ||
      planType === 'reseller'
  );

  if (!hasResellerRights) {
    return {
      ok: false,
      isPartner: false,
      isRevoked,
      isSuspended: false,
      reason: 'NOT_A_PARTNER_LICENSE',
    };
  }

  const resellerId = String(
    seatRecord?.resellerId || registryEntry?.resellerId || `RSL-${cleanCode.slice(-6)}`
  )
    .trim()
    .toUpperCase();

  const rawStatus = String(seatRecord?.resellerStatus || registryEntry?.resellerStatus || 'active')
    .trim()
    .toLowerCase();
  const isSuspended =
    rawStatus === 'suspended' ||
    Boolean(seatRecord?.suspended) ||
    seatRecord?.lifecycleState === 'suspended' ||
    registryEntry?.lifecycleState === 'suspended';

  const environment = isStagingLicenseCode(cleanCode)
    ? 'staging'
    : String(seatRecord?.environment || registryEntry?.environment || 'production')
        .trim()
        .toLowerCase();

  return {
    ok: !isRevoked,
    isPartner: true,
    isRevoked,
    isSuspended,
    resellerCode: cleanCode,
    resellerId,
    resellerStatus: isRevoked ? 'revoked' : isSuspended ? 'suspended' : 'active',
    environment,
    label: String(registryEntry?.label || seatRecord?.label || '').trim(),
    seatRecord,
    registryEntry,
  };
}

export async function provisionResellerCustomerForLynkOrder({
  resellerId,
  resellerCode,
  refId,
  messageId,
  customerName = '',
  customerEmail = '',
  customerPhone = '',
  grandTotal = 0,
  customerPay = 0,
  itemTitle = '',
  itemUuid = '',
  partnerDisplayName = '',
  openApiVerification = null,
  emailConfig = {},
}) {
  const cleanRefId = normalizeLynkRefId(refId);
  const cleanMessageId = normalizeLynkMessageId(messageId);
  const cleanResellerCode = normalizeCode(resellerCode);
  const cleanResellerId = String(resellerId || '').trim().toUpperCase();

  if (!cleanRefId) {
    return {
      ok: false,
      status: 400,
      reason: 'INVALID_REF_ID',
      message: 'Nomor pesanan (refId) Lynk.id tidak valid.',
    };
  }
  if (!cleanResellerCode || !cleanResellerId) {
    return {
      ok: false,
      status: 400,
      reason: 'INVALID_PARTNER_CONTEXT',
      message: 'Identitas mitra tidak lengkap.',
    };
  }

  return await withDistributedLock(
    [`lynk_order:${cleanRefId}`],
    async ({ lockKeys, ownerToken, fenceToken }) => {
      const primaryLockKey = Array.isArray(lockKeys) ? lockKeys[0] : undefined;
      const existingOrder = await getLynkOrderRecord(cleanRefId);

      if (existingOrder?.status === 'quarantined') {
        if (cleanMessageId) {
          await saveLynkMessageRecord(cleanMessageId, {
            messageId: cleanMessageId,
            refId: cleanRefId,
            status: 'quarantined',
            quarantineReason: existingOrder.quarantineReason || 'QUARANTINED',
            processedAt: new Date().toISOString(),
          });
        }
        return {
          ok: true,
          status: 200,
          idempotentReplay: true,
          orderStatus: 'quarantined',
          quarantineReason: existingOrder.quarantineReason || 'QUARANTINED',
        };
      }

      if (existingOrder?.status === 'revoked') {
        return {
          ok: true,
          status: 200,
          idempotentReplay: true,
          orderStatus: 'revoked',
          licenseIssued: false,
        };
      }

      if (existingOrder?.status === 'issued' && existingOrder.licenseCode) {
        let deliveryProof = existingOrder.deliveryProof || null;
        let emailRetried = false;
        const canRetryEmail =
          (!deliveryProof || deliveryProof.status !== 'sent') &&
          Boolean(existingOrder.customerEmail);

        if (canRetryEmail) {
          try {
            const retried = await sendLicenseActivationEmail({
              toEmail: existingOrder.customerEmail,
              customerName: existingOrder.customerName || customerName,
              planId: 'reseller_customer',
              licenseCode: existingOrder.licenseCode,
              refId: cleanRefId,
              environment: existingOrder.environment || 'production',
              partnerDisplayName: existingOrder.partnerDisplayName || partnerDisplayName,
              config: emailConfig,
            });
            deliveryProof = {
              ...retried,
              attempts: Number(existingOrder.deliveryProof?.attempts || 0) + (retried.attempts || 0),
            };
            emailRetried = true;
            await saveLynkOrderRecord(cleanRefId, {
              ...existingOrder,
              deliveryProof,
              updatedAt: new Date().toISOString(),
            });
          } catch {
            emailRetried = true;
          }
        }

        if (cleanMessageId) {
          await saveLynkMessageRecord(cleanMessageId, {
            messageId: cleanMessageId,
            refId: cleanRefId,
            status: 'issued',
            idempotentReplay: true,
            processedAt: new Date().toISOString(),
          });
        }

        return {
          ok: true,
          status: 200,
          idempotentReplay: true,
          orderStatus: 'issued',
          planId: 'reseller_customer',
          environment: existingOrder.environment || 'production',
          licenseCode: existingOrder.licenseCode,
          emailRetried,
          deliveryProof,
        };
      }

      // Live partner status guard (does NOT touch any existing issued RC26 customer!)
      const partnerStatus = await resolvePartnerStatusFromRedis(cleanResellerCode);
      const nowIso = new Date().toISOString();
      const nowMs = Date.now();
      const cleanEmail = normalizeEmailAddress(customerEmail);
      const emailHash = cleanEmail ? hashNormalizedEmail(cleanEmail) : '';
      const emailMasked = cleanEmail ? maskEmailAddress(cleanEmail) : '';
      const cleanName = String(customerName || '').trim().slice(0, 160);
      const cleanPhone = String(customerPhone || '').replace(/[^\d+]/g, '').slice(0, 32);

      if (!partnerStatus.isPartner || partnerStatus.isRevoked || partnerStatus.isSuspended) {
        const quarantineRecord = {
          refId: cleanRefId,
          provider: 'lynkid',
          channel: 'partner_webhook',
          messageId: cleanMessageId || null,
          planId: 'reseller_customer',
          resellerOwnerId: cleanResellerId,
          resellerOwnerCode: cleanResellerCode,
          partnerDisplayName: String(partnerDisplayName || partnerStatus.label || '').trim(),
          status: 'quarantined',
          quarantineReason: 'QUARANTINED_SUSPENDED_PARTNER',
          customerName: cleanName,
          customerEmailMasked: emailMasked,
          itemTitle: String(itemTitle || '').trim(),
          itemUuid: String(itemUuid || '').trim(),
          grandTotal: Number(grandTotal) || 0,
          customerPay: Number(customerPay) || 0,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        await saveLynkOrderRecord(cleanRefId, quarantineRecord);
        await addPartnerOrderToIndex(cleanResellerId, cleanRefId, nowMs);
        if (cleanMessageId) {
          await saveLynkMessageRecord(cleanMessageId, {
            messageId: cleanMessageId,
            refId: cleanRefId,
            status: 'quarantined',
            reason: 'QUARANTINED_SUSPENDED_PARTNER',
            processedAt: nowIso,
          });
        }
        emitStructuredLog('warn', 'partner_webhook', 'partner_order_quarantined_suspended', {
          resellerId: cleanResellerId,
          refId: cleanRefId,
          reason: 'QUARANTINED_SUSPENDED_PARTNER',
        });
        return {
          ok: true,
          status: 200,
          idempotentReplay: false,
          quarantined: true,
          orderStatus: 'quarantined',
          quarantineReason: 'QUARANTINED_SUSPENDED_PARTNER',
        };
      }

      const envCheck = validateProvisioningEnvironmentContext();
      if (!envCheck.ok) {
        return envCheck;
      }

      const seed = `RC_${cleanRefId.slice(-8).toUpperCase()}_${crypto
        .randomBytes(6)
        .toString('hex')
        .toUpperCase()}`;
      const licenseCode = envCheck.useStagingFormat
        ? generateStagingLicenseCode('RC26', seed)
        : generateOrderLicenseCodeServer('reseller_customer', seed);
      const licenseEnv = isStagingLicenseCode(licenseCode) ? 'staging' : 'production';
      const customerId = deriveCustomerIdFromLicenseCode(licenseCode);
      const resolvedPartnerName = String(
        partnerDisplayName || partnerStatus.label || cleanResellerId
      ).trim();
      const buyerLabel = cleanName
        ? `${cleanName} (Mitra ${cleanResellerId} • ${cleanRefId.slice(-6)})`
        : `Pelanggan Mitra ${cleanResellerId} (${cleanRefId.slice(-6)})`;

      const seatRecord = {
        licenseCode,
        customerId,
        workspaceGeneration: 1,
        workspaceCleanupState: 'active_or_retained',
        planType: 'reseller_customer',
        tier: 'guru',
        environment: licenseEnv,
        entitlementType: 'reseller_customer',
        resellerRights: false,
        resellerOwnerId: cleanResellerId,
        resellerOwnerCode: cleanResellerCode,
        maxSeats: 2,
        devices: [],
        lifecycleState: 'paid',
        activatedAt: null,
        expiresAt: null,
        explicitExpiresAt: false,
        validityDays: 365,
        renewalRequired: true,
        renewalHistory: [],
        perCustomerFee: 0,
        renewalFeeToReseller: 0,
        wholesalePrice: 0,
        platformCommissionRate: 0,
        revenueDeductionRate: 0,
        creditDeducted: 0,
        billedToReseller: false,
        pricingAuthority: 'RESELLER',
        paymentRef: `LYNK-${cleanRefId}`,
        paymentVerifiedAt: nowIso,
        fenceToken: fenceToken || 0,
        updatedAt: nowIso,
      };

      const registryEntry = {
        code: licenseCode,
        label: buyerLabel,
        planType: 'reseller_customer',
        tier: 'guru',
        environment: licenseEnv,
        entitlementType: 'reseller_customer',
        resellerRights: false,
        resellerOwnerId: cleanResellerId,
        resellerOwnerCode: cleanResellerCode,
        maxSeats: 2,
        createdAt: nowIso,
        updatedAt: nowIso,
        usedSeats: 0,
        devices: [],
        status: 'belum_aktif',
        lifecycleState: 'paid',
        activatedAt: null,
        expiresAt: null,
        explicitExpiresAt: false,
        validityDays: 365,
        renewalRequired: true,
        renewalHistory: [],
        perCustomerFee: 0,
        renewalFeeToReseller: 0,
        wholesalePrice: 0,
        platformCommissionRate: 0,
        revenueDeductionRate: 0,
        creditDeducted: 0,
        billedToReseller: false,
        pricingAuthority: 'RESELLER',
        paymentRef: `LYNK-${cleanRefId}`,
        paymentVerifiedAt: nowIso,
      };

      await saveSeatRecordToRedis(licenseCode, seatRecord, {
        lockKey: primaryLockKey,
        ownerToken,
        expectedFenceToken: fenceToken,
      });
      await upsertAdminRegistryEntryForWebhook(registryEntry);

      const initialDeliveryProof = {
        provider: 'resend',
        status: 'pending',
        emailSentAt: null,
        providerMessageId: null,
        recipientMasked: emailMasked || null,
        errorCode: null,
        attempts: 0,
      };

      const orderRecord = {
        refId: cleanRefId,
        provider: 'lynkid',
        channel: 'partner_webhook',
        messageId: cleanMessageId || null,
        planId: 'reseller_customer',
        environment: licenseEnv,
        resellerOwnerId: cleanResellerId,
        resellerOwnerCode: cleanResellerCode,
        partnerDisplayName: resolvedPartnerName,
        status: 'issued',
        licenseCode,
        customerId,
        customerName: cleanName,
        customerEmail: cleanEmail,
        customerEmailHash: emailHash,
        customerEmailMasked: emailMasked,
        customerPhone: cleanPhone,
        itemTitle: String(itemTitle || '').trim(),
        itemUuid: String(itemUuid || '').trim(),
        grandTotal: Number(grandTotal) || 0,
        customerPay: Number(customerPay) || 0,
        openApiVerification: openApiVerification
          ? {
              performed: Boolean(openApiVerification.performed),
              status: openApiVerification.status || null,
              blockId: openApiVerification.blockId || null,
            }
          : null,
        deliveryProof: initialDeliveryProof,
        emailCorrectionHistory: [],
        issuedAt: nowIso,
        updatedAt: nowIso,
      };

      // Save order & index BEFORE email delivery so failures never lose the issued license.
      await saveLynkOrderRecord(cleanRefId, orderRecord);
      await addPartnerOrderToIndex(cleanResellerId, cleanRefId, nowMs);

      let finalDeliveryProof = initialDeliveryProof;
      try {
        finalDeliveryProof = await sendLicenseActivationEmail({
          toEmail: cleanEmail,
          customerName: cleanName,
          planId: 'reseller_customer',
          licenseCode,
          refId: cleanRefId,
          environment: licenseEnv,
          partnerDisplayName: resolvedPartnerName,
          config: emailConfig,
        });
      } catch {
        finalDeliveryProof = {
          provider: 'resend',
          status: 'failed',
          emailSentAt: null,
          providerMessageId: null,
          recipientMasked: emailMasked || null,
          errorCode: 'EMAIL_SEND_EXCEPTION',
          attempts: 1,
        };
      }

      await saveLynkOrderRecord(cleanRefId, {
        ...orderRecord,
        deliveryProof: finalDeliveryProof,
        updatedAt: new Date().toISOString(),
      });

      if (cleanMessageId) {
        await saveLynkMessageRecord(cleanMessageId, {
          messageId: cleanMessageId,
          refId: cleanRefId,
          status: 'issued',
          processedAt: new Date().toISOString(),
        });
      }

      emitStructuredLog('info', 'partner_webhook', 'partner_customer_issued', {
        resellerId: cleanResellerId,
        refId: cleanRefId,
        environment: licenseEnv,
        licenseCode,
        deliveryStatus: finalDeliveryProof.status,
      });

      return {
        ok: true,
        status: 200,
        idempotentReplay: false,
        orderStatus: 'issued',
        planId: 'reseller_customer',
        environment: licenseEnv,
        licenseCode,
        emailRetried: false,
        deliveryProof: finalDeliveryProof,
      };
    }
  );
}

export async function revokePartnerCustomerOrderAudited({
  resellerId,
  resellerCode,
  refId,
  reason,
  actor = 'partner_portal',
}) {
  const cleanRefId = normalizeLynkRefId(refId);
  const cleanResellerId = String(resellerId || '').trim().toUpperCase();
  const cleanResellerCode = normalizeCode(resellerCode);
  const cleanReason = String(reason || '').trim().slice(0, 300);

  if (!cleanRefId) {
    return {
      ok: false,
      status: 400,
      reason: 'INVALID_REF_ID',
      message: 'Nomor pesanan (refId) tidak valid.',
    };
  }
  if (cleanReason.length < 5) {
    return {
      ok: false,
      status: 400,
      reason: 'REVOKE_REASON_REQUIRED',
      message: 'Alasan pencabutan lisensi wajib diisi (minimal 5 karakter).',
    };
  }

  const order = await getLynkOrderRecord(cleanRefId);
  if (!order) {
    return {
      ok: false,
      status: 404,
      reason: 'ORDER_NOT_FOUND',
      message: 'Pesanan tidak ditemukan.',
    };
  }
  if (String(order.resellerOwnerId || '').trim().toUpperCase() !== cleanResellerId) {
    return {
      ok: false,
      status: 403,
      reason: 'FORBIDDEN_TENANT',
      message: 'Anda tidak memiliki izin atas pesanan mitra lain.',
    };
  }
  if (order.status === 'revoked') {
    return {
      ok: true,
      status: 200,
      idempotentReplay: true,
      refId: cleanRefId,
      orderStatus: 'revoked',
      message: 'Lisensi pesanan ini sudah dicabut sebelumnya.',
    };
  }
  if (order.status !== 'issued' || !order.licenseCode) {
    return {
      ok: false,
      status: 409,
      reason: 'ORDER_NOT_REVOCABLE',
      message: 'Hanya pesanan berstatus terbit (issued) yang dapat dicabut.',
    };
  }

  const nowIso = new Date().toISOString();
  const cleanLicenseCode = normalizeCode(order.licenseCode);
  const licenseEnv = isStagingLicenseCode(cleanLicenseCode)
    ? 'staging'
    : String(order.environment || 'production').toLowerCase();

  await deleteSeatRecordFromRedis(cleanLicenseCode);
  await revokeLicenseInRedis(cleanLicenseCode);
  await upsertAdminRegistryEntryForWebhook({
    code: cleanLicenseCode,
    deleted: true,
    lifecycleState: 'revoked',
    environment: licenseEnv,
    resellerOwnerId: cleanResellerId,
    resellerOwnerCode: cleanResellerCode,
    updatedAt: nowIso,
  });

  await saveLynkOrderRecord(cleanRefId, {
    ...order,
    status: 'revoked',
    revokedAt: nowIso,
    revokedReason: cleanReason,
    revokedBy: String(actor || 'partner_portal'),
    updatedAt: nowIso,
  });

  emitStructuredLog('warn', 'partner_webhook', 'partner_customer_revoked', {
    resellerId: cleanResellerId,
    refId: cleanRefId,
    licenseCode: cleanLicenseCode,
    actor: String(actor || 'partner_portal'),
  });

  return {
    ok: true,
    status: 200,
    idempotentReplay: false,
    refId: cleanRefId,
    orderStatus: 'revoked',
    revokedAt: nowIso,
    message: `Lisensi pelanggan untuk pesanan ${cleanRefId} berhasil dicabut.`,
  };
}
