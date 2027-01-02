/**
 * Shared lightweight Upstash REST simulator helper for Fase 5 tests & legacy mock upgrades.
 * Supports:
 * - HASH: HGET, HSET, HMGET, HGETALL
 * - SET: SADD, SREM, SMEMBERS
 * - ZSET: ZADD, ZREM, ZREVRANGE, ZRANGEBYSCORE, ZCARD
 * - Batch & Scan: MGET, UNLINK, SCAN, /pipeline, PEXPIRE
 * - Lua scripts:
 *   - ASESMERDEKA_UPSERT_PARTITIONED_REGISTRY_V2
 *   - ASESMERDEKA_ACQUIRE_MULTI_LOCK_V1
 *   - ASESMERDEKA_RENEW_MULTI_LOCK_V1
 *   - ASESMERDEKA_RELEASE_MULTI_LOCK_V1
 */

export interface PartitionedMockState {
  kv: Map<string, string>;
  hashes: Map<string, Map<string, string>>;
  sets: Map<string, Set<string>>;
  zsets: Map<string, Map<string, number>>;
  counters: Map<string, number>;
  ttlMs?: Map<string, number>;
  commands?: Array<{ op: string; args: unknown[] }>;
}

export function createPartitionedMockState(
  existingKv?: Map<string, string>,
  existingZsets?: Map<string, Map<string, number>>,
  existingCounters?: Map<string, number>
): PartitionedMockState {
  return {
    kv: existingKv ?? new Map<string, string>(),
    hashes: new Map<string, Map<string, string>>(),
    sets: new Map<string, Set<string>>(),
    zsets: existingZsets ?? new Map<string, Map<string, number>>(),
    counters: existingCounters ?? new Map<string, number>(),
    ttlMs: new Map<string, number>(),
    commands: [],
  };
}

function getHash(state: PartitionedMockState, key: string): Map<string, string> {
  let h = state.hashes.get(key);
  if (!h) {
    h = new Map<string, string>();
    state.hashes.set(key, h);
  }
  return h;
}

function getSet(state: PartitionedMockState, key: string): Set<string> {
  let s = state.sets.get(key);
  if (!s) {
    s = new Set<string>();
    state.sets.set(key, s);
  }
  return s;
}

function getZset(state: PartitionedMockState, key: string): Map<string, number> {
  let z = state.zsets.get(key);
  if (!z) {
    z = new Map<string, number>();
    state.zsets.set(key, z);
  }
  return z;
}

function matchGlob(pattern: string, value: string): boolean {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`).test(value);
}

/**
 * Executes a single Upstash REST array command against `state`.
 * Returns `{ handled: false }` if the command is not handled by this helper.
 */
export function executePartitionedMockCommand(
  state: PartitionedMockState,
  cmd: unknown[]
): { handled: boolean; result?: unknown } {
  if (!Array.isArray(cmd) || cmd.length === 0) return { handled: false };
  const op = String(cmd[0] || '').toUpperCase();
  state.commands?.push({ op, args: cmd.slice(1) });

  if (op === 'HGET') {
    const h = state.hashes.get(String(cmd[1] || ''));
    const val = h?.get(String(cmd[2] || ''));
    return { handled: true, result: val ?? null };
  }

  if (op === 'HSET') {
    const h = getHash(state, String(cmd[1] || ''));
    let added = 0;
    for (let i = 2; i < cmd.length; i += 2) {
      const f = String(cmd[i] || '');
      const v = String(cmd[i + 1] ?? '');
      if (!h.has(f)) added += 1;
      h.set(f, v);
    }
    return { handled: true, result: added };
  }

  if (op === 'HMGET') {
    const h = state.hashes.get(String(cmd[1] || ''));
    const fields = cmd.slice(2).map((x) => String(x || ''));
    return { handled: true, result: fields.map((f) => h?.get(f) ?? null) };
  }

  if (op === 'HGETALL') {
    const h = state.hashes.get(String(cmd[1] || ''));
    const flat: string[] = [];
    if (h) {
      for (const [f, v] of h.entries()) {
        flat.push(f, v);
      }
    }
    return { handled: true, result: flat };
  }

  if (op === 'SADD') {
    const s = getSet(state, String(cmd[1] || ''));
    let added = 0;
    for (const m of cmd.slice(2)) {
      const str = String(m || '');
      if (str && !s.has(str)) {
        s.add(str);
        added += 1;
      }
    }
    return { handled: true, result: added };
  }

  if (op === 'SREM') {
    const s = state.sets.get(String(cmd[1] || ''));
    let removed = 0;
    if (s) {
      for (const m of cmd.slice(2)) {
        if (s.delete(String(m || ''))) removed += 1;
      }
    }
    return { handled: true, result: removed };
  }

  if (op === 'SMEMBERS') {
    const s = state.sets.get(String(cmd[1] || ''));
    return { handled: true, result: s ? Array.from(s) : [] };
  }

  if (op === 'ZADD') {
    const z = getZset(state, String(cmd[1] || ''));
    let added = 0;
    for (let i = 2; i < cmd.length; i += 2) {
      const score = Number(cmd[i]);
      const member = String(cmd[i + 1] || '');
      if (member && Number.isFinite(score)) {
        if (!z.has(member)) added += 1;
        z.set(member, score);
      }
    }
    return { handled: true, result: added };
  }

  if (op === 'ZREM') {
    const z = state.zsets.get(String(cmd[1] || ''));
    let removed = 0;
    if (z) {
      for (const m of cmd.slice(2)) {
        if (z.delete(String(m || ''))) removed += 1;
      }
    }
    return { handled: true, result: removed };
  }

  if (op === 'ZCARD') {
    const z = state.zsets.get(String(cmd[1] || ''));
    return { handled: true, result: z ? z.size : 0 };
  }

  if (op === 'ZREVRANGE') {
    const z = state.zsets.get(String(cmd[1] || ''));
    if (!z) return { handled: true, result: [] };
    const start = Number(cmd[2] ?? 0);
    const stop = Number(cmd[3] ?? -1);
    const sorted = Array.from(z.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const end = stop < 0 ? sorted.length + stop + 1 : stop + 1;
    return { handled: true, result: sorted.slice(start, end).map(([m]) => m) };
  }

  if (op === 'ZRANGEBYSCORE') {
    const z = state.zsets.get(String(cmd[1] || ''));
    if (!z) return { handled: true, result: [] };
    const minRaw = String(cmd[2] ?? '-inf');
    const maxRaw = String(cmd[3] ?? '+inf');
    const min = minRaw === '-inf' ? -Infinity : Number(minRaw);
    const max = maxRaw === '+inf' ? Infinity : Number(maxRaw);
    const withScores = cmd.slice(4).some((a) => String(a).toUpperCase() === 'WITHSCORES');
    const limitIdx = cmd.findIndex((a) => String(a).toUpperCase() === 'LIMIT');
    const offset = limitIdx >= 0 ? Number(cmd[limitIdx + 1] ?? 0) : 0;
    const count = limitIdx >= 0 ? Number(cmd[limitIdx + 2] ?? 100) : z.size;
    const filtered = Array.from(z.entries())
      .filter(([, s]) => s >= min && s <= max)
      .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
      .slice(offset, offset + count);
    if (withScores) {
      const flat: string[] = [];
      for (const [m, s] of filtered) flat.push(m, String(s));
      return { handled: true, result: flat };
    }
    return { handled: true, result: filtered.map(([m]) => m) };
  }

  if (op === 'SET') {
    const key = String(cmd[1] || '');
    const val = String(cmd[2] ?? '');
    const opts = cmd.slice(3).map((x) => String(x).toUpperCase());
    if (opts.includes('NX') && state.kv.has(key)) {
      return { handled: true, result: null };
    }
    state.kv.set(key, val);
    const exIdx = opts.indexOf('EX');
    if (exIdx >= 0 && state.ttlMs) {
      state.ttlMs.set(key, Number(cmd[3 + exIdx + 1] || 0) * 1000);
    }
    const pxIdx = opts.indexOf('PX');
    if (pxIdx >= 0 && state.ttlMs) {
      state.ttlMs.set(key, Number(cmd[3 + pxIdx + 1] || 0));
    }
    return { handled: true, result: 'OK' };
  }

  if (op === 'GET') {
    const key = String(cmd[1] || '');
    return { handled: true, result: state.kv.get(key) ?? null };
  }

  if (op === 'MGET') {
    const keys = cmd.slice(1).map((k) => String(k || ''));
    return { handled: true, result: keys.map((k) => state.kv.get(k) ?? null) };
  }

  if (op === 'UNLINK' || op === 'DEL') {
    let deleted = 0;
    for (const k of cmd.slice(1)) {
      const str = String(k || '');
      if (state.kv.delete(str)) deleted += 1;
      state.ttlMs?.delete(str);
    }
    return { handled: true, result: deleted };
  }

  if (op === 'PEXPIRE') {
    const key = String(cmd[1] || '');
    if (!state.kv.has(key)) return { handled: true, result: 0 };
    state.ttlMs?.set(key, Number(cmd[2] || 0));
    return { handled: true, result: 1 };
  }

  if (op === 'SCAN') {
    const matchIdx = cmd.findIndex((x) => String(x).toUpperCase() === 'MATCH');
    const pattern = matchIdx >= 0 ? String(cmd[matchIdx + 1] || '*') : '*';
    const matchedKeys = Array.from(state.kv.keys()).filter((k) => matchGlob(pattern, k));
    return { handled: true, result: ['0', matchedKeys] };
  }

  if (op === 'EVAL') {
    const script = String(cmd[1] || '');
    const numKeys = Number(cmd[2] || 0);
    const keys = cmd.slice(3, 3 + numKeys).map((k) => String(k || ''));
    const args = cmd.slice(3 + numKeys).map((a) => String(a ?? ''));

    if (script.includes('ASESMERDEKA_UPSERT_PARTITIONED_REGISTRY_V2')) {
      const [hashKey, idxKey, envSetKey, resellerIdxKey] = keys;
      const [patchJson, updatedScoreStr, createdScoreStr] = args;
      const patch = JSON.parse(patchJson || '{}') as Record<string, unknown>;
      const cleanCode = String(patch.code || '');
      if (!cleanCode) return { handled: true, result: ['INVALID_PATCH', ''] };

      const h = getHash(state, hashKey);
      const existingRaw = h.get(cleanCode);
      const existing = existingRaw ? (JSON.parse(existingRaw) as Record<string, unknown>) : null;
      let target: Record<string, unknown>;

      if (patch.replaceEntry && typeof patch.replaceEntry === 'object') {
        target = { ...(patch.replaceEntry as Record<string, unknown>) };
      } else if (existing) {
        target = { ...existing };
        if (patch.updatedAt) target.updatedAt = patch.updatedAt;
        if (patch.label) target.label = patch.label;
        if (patch.planType) target.planType = patch.planType;
        if (patch.tier) target.tier = patch.tier;
        if (patch.activatedAt && !target.activatedAt) target.activatedAt = patch.activatedAt;
        if (patch.hasExpiresAt) target.expiresAt = patch.expiresAt;
        if (patch.transactionId) target.transactionId = patch.transactionId;
        if (patch.teacherSeats) target.teacherSeats = patch.teacherSeats;
        if (patch.resellerOwnerId) target.resellerOwnerId = patch.resellerOwnerId;
        if (Array.isArray(patch.devices)) {
          const curDevs = Array.isArray(target.devices) ? [...(target.devices as string[])] : [];
          for (const d of patch.devices as string[]) {
            if (!curDevs.includes(d)) curDevs.push(d);
          }
          target.devices = curDevs;
        }
        if (patch.usedSeats !== undefined) target.usedSeats = patch.usedSeats;
        if (patch.status !== undefined) target.status = patch.status;
        if (patch.lifecycleState !== undefined) target.lifecycleState = patch.lifecycleState;
        if (patch.workspaceCleanupState !== undefined) {
          target.workspaceCleanupState = patch.workspaceCleanupState;
        }
        if (patch.lastCleanedGeneration !== undefined) {
          target.lastCleanedGeneration = patch.lastCleanedGeneration;
        }
        if (patch.lastCleanedAt !== undefined) target.lastCleanedAt = patch.lastCleanedAt;
        if (patch.deleted !== undefined) target.deleted = patch.deleted;
      } else if (patch.newEntry && typeof patch.newEntry === 'object') {
        target = { ...(patch.newEntry as Record<string, unknown>) };
      } else {
        target = { ...patch };
      }

      h.set(cleanCode, JSON.stringify(target));
      getZset(state, idxKey).set(cleanCode, Number(updatedScoreStr) || 0);
      if (envSetKey) getSet(state, envSetKey).add(cleanCode);
      if (resellerIdxKey) {
        const rz = getZset(state, resellerIdxKey);
        if (target.deleted) rz.delete(cleanCode);
        else rz.set(cleanCode, Number(createdScoreStr) || Number(updatedScoreStr) || 0);
      }
      return { handled: true, result: ['OK', cleanCode] };
    }

    if (script.includes('ASESMERDEKA_ACQUIRE_MULTI_LOCK_V1')) {
      const nLocks = Number(args[0] || 0);
      const owner = args[1] || '';
      const ttl = Number(args[2] || 15000);
      const fenceKey = keys[nLocks];
      for (let i = 0; i < nLocks; i += 1) {
        if (state.kv.has(keys[i])) {
          return { handled: true, result: ['BUSY', keys[i]] };
        }
      }
      for (let i = 0; i < nLocks; i += 1) {
        state.kv.set(keys[i], owner);
        state.ttlMs?.set(keys[i], ttl);
      }
      const nextFence = (state.counters.get(fenceKey) || 0) + 1;
      state.counters.set(fenceKey, nextFence);
      return { handled: true, result: ['ACQUIRED', String(nextFence)] };
    }

    if (script.includes('ASESMERDEKA_RENEW_MULTI_LOCK_V1')) {
      const owner = args[0] || '';
      const ttl = Number(args[1] || 15000);
      for (const k of keys) {
        if (state.kv.get(k) !== owner) {
          return { handled: true, result: ['LOCK_LOST', k] };
        }
      }
      for (const k of keys) {
        state.ttlMs?.set(k, ttl);
      }
      return { handled: true, result: ['RENEWED', String(ttl)] };
    }

    if (script.includes('ASESMERDEKA_RELEASE_MULTI_LOCK_V1')) {
      const owner = args[0] || '';
      let released = 0;
      for (const k of keys) {
        if (state.kv.get(k) === owner) {
          state.kv.delete(k);
          state.ttlMs?.delete(k);
          released += 1;
        }
      }
      return { handled: true, result: released };
    }

    if (script.includes('ASESMERDEKA_SYNC_RETENTION_ZSET_V1')) {
      const [zOp, member, scoreStr] = args;
      const z = getZset(state, keys[0]);
      if (zOp === 'ZADD' && member) {
        z.set(member, Number(scoreStr));
        return { handled: true, result: ['ZADDED', member] };
      }
      if (zOp === 'ZREM' && member) {
        z.delete(member);
        return { handled: true, result: ['ZREMOVED', member] };
      }
      return { handled: true, result: ['NOOP', ''] };
    }

    if (script.includes('ASESMERDEKA_FENCED_RECORD_WRITE_V1')) {
      const [recordKey, lockKey] = keys;
      const [owner, expectedFenceStr, nextJson] = args;
      if (owner && lockKey && lockKey !== 'asesmerdeka:noop:lock') {
        if (state.kv.get(lockKey) !== owner) {
          return { handled: true, result: ['LOCK_LOST', ''] };
        }
      }
      const curRaw = state.kv.get(recordKey);
      if (curRaw && Number(expectedFenceStr) > 0) {
        const curObj = JSON.parse(curRaw) as { fenceToken?: number };
        if ((Number(curObj.fenceToken) || 0) > Number(expectedFenceStr)) {
          return { handled: true, result: ['STALE_FENCE', String(curObj.fenceToken)] };
        }
      }
      state.kv.set(recordKey, nextJson);
      return { handled: true, result: ['OK', ''] };
    }
  }

  return { handled: false };
}

/**
 * Helper to apply partitioned mock commands inside an existing fetch-mock handler,
 * supporting both single array commands and `/pipeline`.
 */
export function tryHandlePartitionedFetchRequest(
  state: PartitionedMockState,
  url: string,
  bodyRaw: unknown
): Response | null {
  if (!bodyRaw) return null;
  let parsed: unknown;
  try {
    parsed = typeof bodyRaw === 'string' ? JSON.parse(bodyRaw) : bodyRaw;
  } catch {
    return null;
  }
  if (url.endsWith('/pipeline') && Array.isArray(parsed)) {
    const out = parsed.map((subCmd) => {
      if (!Array.isArray(subCmd)) return { result: null };
      const r = executePartitionedMockCommand(state, subCmd);
      return { result: r.handled ? r.result : null };
    });
    return new Response(JSON.stringify(out), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (Array.isArray(parsed)) {
    const res = executePartitionedMockCommand(state, parsed);
    if (res.handled) {
      return new Response(JSON.stringify({ result: res.result }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }
  return null;
}
