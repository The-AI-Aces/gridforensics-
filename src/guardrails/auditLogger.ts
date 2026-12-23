import { createHash, randomUUID } from 'node:crypto';
import type { AuditEntry } from '../types/index.js';

const GENESIS_HASH = '0000000000000000000000000000000000000000000000000000000000000000';

function computeEntryHash(payload: {
  id: string;
  timestamp: string;
  investigationId: string;
  toolName: string;
  targetSystem: string;
  accessMode: 'READ_ONLY';
  queryOrParams: Record<string, unknown>;
  status: 'ALLOWED' | 'BLOCKED_MUTATION';
  prevHash: string;
}): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export class AuditLogger {
  private entries: AuditEntry[] = [];
  private readonly maxEntries: number;
  private headHash: string = GENESIS_HASH;

  constructor(maxEntries = 1000) {
    this.maxEntries = maxEntries;
  }

  record(
    entry: Omit<AuditEntry, 'id' | 'timestamp' | 'accessMode' | 'prevHash' | 'entryHash'>,
  ): AuditEntry {
    const id = `aud_${randomUUID().slice(0, 8)}`;
    const timestamp = new Date().toISOString();
    const prevHash = this.headHash;
    const entryHash = computeEntryHash({
      id,
      timestamp,
      investigationId: entry.investigationId,
      toolName: entry.toolName,
      targetSystem: entry.targetSystem,
      accessMode: 'READ_ONLY',
      queryOrParams: entry.queryOrParams,
      status: entry.status,
      prevHash,
    });

    const fullEntry: AuditEntry = {
      id,
      timestamp,
      accessMode: 'READ_ONLY',
      prevHash,
      entryHash,
      ...entry,
    };

    this.headHash = entryHash;
    this.entries.unshift(fullEntry);
    if (this.entries.length > this.maxEntries) {
      this.entries.length = this.maxEntries;
    }
    return fullEntry;
  }

  list(investigationId?: string, limit = 200): AuditEntry[] {
    const filtered = investigationId
      ? this.entries.filter((e) => e.investigationId === investigationId)
      : this.entries;
    return filtered.slice(0, limit);
  }

  verifyChainIntegrity(): { valid: boolean; checkedCount: number; headHash: string } {
    if (this.entries.length === 0) {
      return { valid: true, checkedCount: 0, headHash: this.headHash };
    }

    // Entries are stored newest-first; walk chronologically (oldest -> newest)
    const chronological = [...this.entries].reverse();
    let expectedPrev = chronological[0].prevHash;

    for (const item of chronological) {
      if (item.prevHash !== expectedPrev) {
        return { valid: false, checkedCount: chronological.length, headHash: this.headHash };
      }
      const recomputed = computeEntryHash({
        id: item.id,
        timestamp: item.timestamp,
        investigationId: item.investigationId,
        toolName: item.toolName,
        targetSystem: item.targetSystem,
        accessMode: item.accessMode,
        queryOrParams: item.queryOrParams,
        status: item.status,
        prevHash: item.prevHash,
      });
      if (recomputed !== item.entryHash) {
        return { valid: false, checkedCount: chronological.length, headHash: this.headHash };
      }
      expectedPrev = item.entryHash;
    }

    return { valid: true, checkedCount: chronological.length, headHash: this.headHash };
  }

  getComplianceSummary(investigationId?: string): {
    totalToolCalls: number;
    blockedMutationAttempts: number;
    allSystemsReadOnly: boolean;
    chainIntegrityValid: boolean;
    auditHeadHash: string;
  } {
    const items = investigationId
      ? this.entries.filter((e) => e.investigationId === investigationId)
      : this.entries;

    const blockedMutationAttempts = items.filter((e) => e.status === 'BLOCKED_MUTATION').length;
    const integrity = this.verifyChainIntegrity();

    return {
      totalToolCalls: items.length,
      blockedMutationAttempts,
      allSystemsReadOnly: items.every((e) => e.accessMode === 'READ_ONLY'),
      chainIntegrityValid: integrity.valid,
      auditHeadHash: integrity.headHash,
    };
  }

  clear(): void {
    this.entries = [];
    this.headHash = GENESIS_HASH;
  }
}
