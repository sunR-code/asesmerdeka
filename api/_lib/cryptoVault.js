import crypto from 'node:crypto';

const GCM_ALGORITHM = 'aes-256-gcm';
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const MIN_PASSPHRASE_LENGTH = 32;
const HEX_64_PATTERN = /^[0-9a-f]{64}$/i;

export class VaultConfigError extends Error {
  constructor(message = 'Kunci enkripsi vault mitra belum dikonfigurasi pada server.') {
    super(message);
    this.name = 'VaultConfigError';
    this.statusCode = 503;
    this.reason = 'PARTNER_VAULT_NOT_CONFIGURED';
  }
}

export class VaultDecryptError extends Error {
  constructor(message = 'Gagal mendekripsi kredensial terenkripsi milik mitra.') {
    super(message);
    this.name = 'VaultDecryptError';
    this.statusCode = 500;
    this.reason = 'PARTNER_VAULT_DECRYPT_FAILED';
  }
}

function parseMasterKeyBuffer(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return null;

  if (HEX_64_PATTERN.test(clean)) {
    return Buffer.from(clean, 'hex');
  }

  // Accept canonical base64 encoding that decodes strictly to 32 bytes.
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(clean) && clean.length >= 43 && clean.length <= 44) {
    try {
      const buf = Buffer.from(clean, 'base64');
      if (buf.length === 32) {
        return buf;
      }
    } catch {
      // fall through to passphrase length check
    }
  }

  if (clean.length < MIN_PASSPHRASE_LENGTH) {
    return null;
  }

  return crypto.createHash('sha256').update(clean, 'utf8').digest();
}

function computeKeyId(keyBuf) {
  return crypto.createHash('sha256').update(keyBuf).digest('hex').slice(0, 8);
}

export function resolveVaultKeys(config = {}) {
  const rawActive =
    config.activeKey !== undefined
      ? config.activeKey
      : process.env.PARTNER_VAULT_ENCRYPTION_KEY || '';
  const rawPrevious =
    config.previousKey !== undefined
      ? config.previousKey
      : process.env.PARTNER_VAULT_ENCRYPTION_KEY_PREVIOUS || '';

  const activeBuf = parseMasterKeyBuffer(rawActive);
  const previousBuf = parseMasterKeyBuffer(rawPrevious);

  return {
    active: activeBuf ? { key: activeBuf, kid: computeKeyId(activeBuf) } : null,
    previous: previousBuf ? { key: previousBuf, kid: computeKeyId(previousBuf) } : null,
  };
}

export function isVaultConfigured(config = {}) {
  return Boolean(resolveVaultKeys(config).active);
}

export function encryptVaultSecret(plaintext, options = {}) {
  const { aad = '', activeKey } = options;
  const value = String(plaintext ?? '');
  if (!value) {
    throw new Error('Nilai rahasia tidak boleh kosong saat dienkripsi.');
  }

  const keys = resolveVaultKeys(activeKey !== undefined ? { activeKey } : {});
  if (!keys.active) {
    throw new VaultConfigError();
  }

  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv(GCM_ALGORITHM, keys.active.key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  const aadBuf = Buffer.from(String(aad || ''), 'utf8');
  if (aadBuf.length > 0) {
    cipher.setAAD(aadBuf);
  }
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    v: 1,
    alg: GCM_ALGORITHM,
    kid: keys.active.kid,
    iv: iv.toString('base64'),
    tag: authTag.toString('base64'),
    ct: ciphertext.toString('base64'),
  };
}

function tryDecryptWithKey(envelope, keyBuf, aadBuf) {
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const ct = Buffer.from(envelope.ct, 'base64');
  if (iv.length !== IV_LENGTH_BYTES || tag.length !== AUTH_TAG_LENGTH_BYTES) {
    throw new Error('INVALID_ENVELOPE_BYTES');
  }
  const decipher = crypto.createDecipheriv(GCM_ALGORITHM, keyBuf, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  if (aadBuf.length > 0) {
    decipher.setAAD(aadBuf);
  }
  decipher.setAuthTag(tag);
  const plainBuf = Buffer.concat([decipher.update(ct), decipher.final()]);
  return plainBuf.toString('utf8');
}

export function decryptVaultSecret(envelope, options = {}) {
  const { aad = '', activeKey, previousKey } = options;
  if (
    !envelope ||
    typeof envelope !== 'object' ||
    envelope.v !== 1 ||
    envelope.alg !== GCM_ALGORITHM ||
    typeof envelope.iv !== 'string' ||
    typeof envelope.tag !== 'string' ||
    typeof envelope.ct !== 'string'
  ) {
    throw new VaultDecryptError('Format envelope kredensial terenkripsi tidak valid.');
  }

  const keyOpts = {};
  if (activeKey !== undefined) keyOpts.activeKey = activeKey;
  if (previousKey !== undefined) keyOpts.previousKey = previousKey;
  const keys = resolveVaultKeys(keyOpts);
  if (!keys.active && !keys.previous) {
    throw new VaultConfigError();
  }

  const aadBuf = Buffer.from(String(aad || ''), 'utf8');

  if (keys.active) {
    try {
      const plaintext = tryDecryptWithKey(envelope, keys.active.key, aadBuf);
      return { plaintext, rotatedFromPrevious: false, kid: keys.active.kid };
    } catch {
      // fall through to previousKey when available
    }
  }

  if (keys.previous) {
    try {
      const plaintext = tryDecryptWithKey(envelope, keys.previous.key, aadBuf);
      return { plaintext, rotatedFromPrevious: true, kid: keys.previous.kid };
    } catch {
      // fall through to fail-closed error
    }
  }

  throw new VaultDecryptError();
}

export function maskSecretPreview(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return null;
  if (clean.length >= 8) {
    return `••••${clean.slice(-4)}`;
  }
  return '••••';
}
