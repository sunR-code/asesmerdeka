import crypto from 'node:crypto';
import {
  getRedisCredentials,
  assertRedisConfiguredForProduction,
  RedisUnavailableError,
  evalRedisScript,
  LUA_UPSERT_ADMIN_REGISTRY_SCRIPT,
  saveSeatRecordToRedis,
  saveResellerPaymentRefRecord,
  localLicenseRegistryStore,
  resolveLicenseRuntimeEnvironment,
  validateStagingBranchContext,
  getStagingSigningSecretConfig,
  generateStagingLicenseCode,
  generateOrderLicenseCodeServer,
  isStagingLicenseCode,
  buildResellerPolicyFieldsServer,
  withDistributedLock,
} from '../activate-license.js';
import { deriveCustomerIdFromLicenseCode } from './workspaceRetention.js';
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
import { sendLicenseActivationEmail } from './emailDelivery.js';

const REGISTRY_REDIS_KEY = 'asesmerdeka:admin:license_registry:v1';

export function validateProvisioningEnvironmentContext() {
  const runtimeEnv = resolveLicenseRuntimeEnvironment();
  if (
    runtimeEnv === 'preview' ||
    (runtimeEnv !== 'production' && runtimeEnv !== 'local' && runtimeEnv !== 'development')
  ) {
    const branchCheck = validateStagingBranchContext({ runtimeEnv });
    if (!branchCheck.allowed) {
      return {
        ok: false,
        status: branchCheck.status || 403,
        reason: branchCheck.reason || 'BRANCH_NOT_ALLOWED',
        message: branchCheck.message || 'Environment Preview tidak diizinkan mencetak lisensi.',
      };
    }
  }

  const useStagingFormat = runtimeEnv === 'preview';
  if (useStagingFormat) {
    const stagingSecret = getStagingSigningSecretConfig();
    if (!stagingSecret.configured) {
      return {
        ok: false,
        status: 503,
        reason: 'STAGING_SIGNING_SECRET_UNAVAILABLE',
        message:
          stagingSecret.error ||
          'ASESMERDEKA_STAGING_LICENSE_SIGNING_SECRET belum dikonfigurasi pada Preview (minimal 32 karakter).',
      };
    }
  }

  return { ok: true, runtimeEnv, useStagingFormat };
}

export async function upsertAdminRegistryEntryForWebhook(entry) {
  if (!entry || !entry.code) return;
  const runtimeEnv = resolveLicenseRuntimeEnvironment();
  if (
    runtimeEnv !== 'production' &&
    runtimeEnv !== 'preview' &&
    runtimeEnv !== 'local' &&
    runtimeEnv !== 'development'
  ) {
    return;
  }

  const itemIsStaging =
    isStagingLicenseCode(entry.code) ||
    String(entry.environment || '').trim().toLowerCase() === 'staging';
  if (runtimeEnv === 'preview' && !itemIsStaging) return;
  if (runtimeEnv === 'production' && itemIsStaging) return;

  const { configured } = assertRedisConfiguredForProduction(getRedisCredentials());
  const normalizedEntry = { ...entry, updatedAt: entry.updatedAt || new Date().toISOString() };
  if (!configured) {
    const idx = localLicenseRegistryStore.findIndex(
      (item) => item && item.code === normalizedEntry.code
    );
    if (idx >= 0) {
      localLicenseRegistryStore[idx] = normalizedEntry;
    } else {
      localLicenseRegistryStore.unshift(normalizedEntry);
    }
    return;
  }

  const evalRes = await evalRedisScript(
    LUA_UPSERT_ADMIN_REGISTRY_SCRIPT,
    [REGISTRY_REDIS_KEY],
    [
      JSON.stringify({
        code: normalizedEntry.code,
        updatedAt: normalizedEntry.updatedAt,
        replaceEntry: normalizedEntry,
      }),
    ]
  );
  const tag = Array.isArray(evalRes.result) ? evalRes.result[0] : '';
  if (tag !== 'OK') {
    throw new RedisUnavailableError(
      'Gagal memperbarui registri lisensi secara atomik di Redis.',
      'REDIS_REGISTRY_WRITE_FAILED'
    );
  }
}

export async function provisionDirectLicenseForLynkOrder({
  refId,
  messageId,
  planId,
  customerName = '',
  customerEmail = '',
  customerPhone = '',
  grandTotal = 0,
  customerPay = 0,
  itemTitle = '',
  itemUuid = '',
  openApiVerification = null,
  emailConfig = {},
}) {
  const cleanRefId = normalizeLynkRefId(refId);
  const cleanMessageId = normalizeLynkMessageId(messageId);
  if (!cleanRefId) {
    return {
      ok: false,
      status: 400,
      reason: 'INVALID_REF_ID',
      message: 'Nomor pesanan (refId) Lynk.id tidak valid.',
    };
  }
  if (planId !== 'regular_annual' && planId !== 'reseller_one_time') {
    return {
      ok: false,
      status: 400,
      reason: 'UNSUPPORTED_DIRECT_PLAN',
      message: 'Paket direct sales Lynk.id tidak didukung.',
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
              planId: existingOrder.planId || planId,
              licenseCode: existingOrder.licenseCode,
              refId: cleanRefId,
              environment: existingOrder.environment || 'production',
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
          planId: existingOrder.planId || planId,
          environment: existingOrder.environment || 'production',
          licenseCode: existingOrder.licenseCode,
          emailRetried,
          deliveryProof,
        };
      }

      const envCheck = validateProvisioningEnvironmentContext();
      if (!envCheck.ok) {
        return envCheck;
      }

      const nowIso = new Date().toISOString();
      const seed = `LYNK_${cleanRefId.slice(-8).toUpperCase()}_${crypto
        .randomBytes(6)
        .toString('hex')
        .toUpperCase()}`;
      const isMitra = planId === 'reseller_one_time';
      const prefix = isMitra ? 'RS26' : 'RG26';
      const licenseCode = envCheck.useStagingFormat
        ? generateStagingLicenseCode(prefix, seed)
        : generateOrderLicenseCodeServer(planId, seed);
      const licenseEnv = isStagingLicenseCode(licenseCode) ? 'staging' : 'production';
      const cleanEmail = normalizeEmailAddress(customerEmail);
      const emailHash = cleanEmail ? hashNormalizedEmail(cleanEmail) : '';
      const emailMasked = cleanEmail ? maskEmailAddress(cleanEmail) : '';
      const cleanName = String(customerName || '').trim().slice(0, 160);
      const cleanPhone = String(customerPhone || '').replace(/[^\d+]/g, '').slice(0, 32);
      const buyerLabel = cleanName
        ? `${cleanName} (Lynk ${cleanRefId.slice(-8)})`
        : `Pembeli Lynk ${cleanRefId.slice(-8)}`;
      const paymentRef = `LYNK-${cleanRefId}`;
      const customerId = deriveCustomerIdFromLicenseCode(licenseCode);

      if (isMitra) {
        const resellerId = `RSL-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
        const policyFields = buildResellerPolicyFieldsServer(true);
        const initialAudit = [
          {
            at: nowIso,
            action: 'reseller_activated',
            previousStatus: null,
            nextStatus: 'active',
            reason: `Pembayaran AsesMerdeka Mitra via Lynk.id terverifikasi (Ref ${cleanRefId}).`,
            paymentRef,
            actor: 'lynk_webhook',
          },
        ];

        const seatRecord = {
          licenseCode,
          customerId,
          workspaceGeneration: 1,
          workspaceCleanupState: 'active_or_retained',
          planType: 'reseller',
          tier: 'reseller',
          environment: licenseEnv,
          ...policyFields,
          resellerId,
          resellerStatus: 'active',
          expiresAt: null,
          maxSeats: 2,
          devices: [],
          lifecycleState: 'paid',
          paymentRef,
          paymentVerifiedAt: nowIso,
          paymentAmount: Number(grandTotal) || 0,
          statusAuditLog: initialAudit,
          fenceToken: fenceToken || 0,
          updatedAt: nowIso,
        };

        const registryEntry = {
          code: licenseCode,
          label: buyerLabel,
          planType: 'reseller',
          tier: 'reseller',
          environment: licenseEnv,
          ...policyFields,
          resellerId,
          resellerStatus: 'active',
          expiresAt: null,
          maxSeats: 2,
          usedSeats: 0,
          devices: [],
          status: 'belum_aktif',
          lifecycleState: 'paid',
          paymentRef,
          paymentVerifiedAt: nowIso,
          paymentAmount: Number(grandTotal) || 0,
          statusAuditLog: initialAudit,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        await saveSeatRecordToRedis(licenseCode, seatRecord, {
          lockKey: primaryLockKey,
          ownerToken,
          expectedFenceToken: fenceToken,
        });
        await upsertAdminRegistryEntryForWebhook(registryEntry);
        await saveResellerPaymentRefRecord(paymentRef, {
          paymentRef,
          licenseCode,
          resellerId,
          activatedAt: nowIso,
          source: 'lynk_webhook',
        });
      } else {
        const seatRecord = {
          licenseCode,
          customerId,
          workspaceGeneration: 1,
          workspaceCleanupState: 'active_or_retained',
          planType: 'regular_annual',
          tier: 'guru',
          environment: licenseEnv,
          entitlementType: 'regular_annual',
          resellerRights: false,
          renewalRequired: true,
          maxSeats: 2,
          devices: [],
          lifecycleState: 'paid',
          activatedAt: null,
          expiresAt: null,
          explicitExpiresAt: false,
          paymentRef,
          paymentVerifiedAt: nowIso,
          paymentAmount: Number(grandTotal) || 0,
          fenceToken: fenceToken || 0,
          updatedAt: nowIso,
        };

        const registryEntry = {
          code: licenseCode,
          label: buyerLabel,
          planType: 'regular_annual',
          tier: 'guru',
          environment: licenseEnv,
          entitlementType: 'regular_annual',
          resellerRights: false,
          renewalRequired: true,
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
          paymentRef,
          paymentVerifiedAt: nowIso,
          paymentAmount: Number(grandTotal) || 0,
        };

        await saveSeatRecordToRedis(licenseCode, seatRecord, {
          lockKey: primaryLockKey,
          ownerToken,
          expectedFenceToken: fenceToken,
        });
        await upsertAdminRegistryEntryForWebhook(registryEntry);
      }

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
        channel: 'direct_webhook',
        messageId: cleanMessageId || null,
        planId,
        environment: licenseEnv,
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
        issuedAt: nowIso,
        updatedAt: nowIso,
      };

      // Save issued order BEFORE sending email so an email failure never loses the issued license.
      await saveLynkOrderRecord(cleanRefId, orderRecord);

      let finalDeliveryProof = initialDeliveryProof;
      try {
        finalDeliveryProof = await sendLicenseActivationEmail({
          toEmail: cleanEmail,
          customerName: cleanName,
          planId,
          licenseCode,
          refId: cleanRefId,
          environment: licenseEnv,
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

      return {
        ok: true,
        status: 200,
        idempotentReplay: false,
        orderStatus: 'issued',
        planId,
        environment: licenseEnv,
        licenseCode,
        emailRetried: false,
        deliveryProof: finalDeliveryProof,
      };
    }
  );
}
