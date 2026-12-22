'use strict';

/**
 * Pencocokan baris file dengan baris ledger yang sudah tersimpan (murni, tanpa database).
 *
 * Dasar: HITUNGAN kemunculan, bukan keberadaan hash. Untuk setiap identitas baris (identityHash):
 *   - n = jumlah baris di file, s = jumlah baris tersimpan.
 *   - Baris file yang Status dan Exp Date-nya sama dengan baris tersimpan dipasangkan lebih dulu: "sama persis".
 *   - Sisa baris file dipasangkan dengan sisa baris tersimpan: Status atau Exp Date berbeda -> "berubah" (timpa).
 *   - Sisa baris file tanpa pasangan -> "baru", dengan dup_seq lanjutan dari yang tertinggi.
 *   - Sisa baris tersimpan tanpa pasangan di file hanya dihitung (ledgerSurplus), tidak pernah dihapus.
 * Urutan baris di file tidak dipakai di mana pun. Baris identik adalah transaksi terpisah dan tidak digabung.
 */

const { FIELD_CHANGE } = require('./ledgerRules');
const crypto = require('crypto');

const ATTR_SEPARATOR = '\u001f';
const attrKey = (status, expDate) => `${status || ''}${ATTR_SEPARATOR}${expDate || ''}`;

/**
 * @param {object[]} fileRows hasil parseLedgerRows (punya identityHash, status, expDate)
 * @param {Map<string, Array<{ id, dupSeq, status, expDate }>>} storedByHash baris tersimpan per identityHash
 */
const planLedgerChanges = (fileRows, storedByHash) => {
    const groups = new Map();
    for (const row of fileRows) {
        if (!groups.has(row.identityHash)) groups.set(row.identityHash, []);
        groups.get(row.identityHash).push(row);
    }

    const newRows = [];
    const changes = [];
    let sameCount = 0;
    let ledgerSurplus = 0;

    for (const [hash, group] of groups) {
        const stored = [...(storedByHash.get(hash) || [])].sort((a, b) => a.dupSeq - b.dupSeq);
        let nextDupSeq = stored.reduce((max, s) => Math.max(max, s.dupSeq), 0) + 1;

        // 1. Pasangkan atribut yang sama persis
        const storedByAttr = new Map();
        for (const s of stored) {
            const key = attrKey(s.status, s.expDate);
            if (!storedByAttr.has(key)) storedByAttr.set(key, []);
            storedByAttr.get(key).push(s);
        }
        const unmatchedFile = [];
        const usedStoredIds = new Set();
        for (const row of group) {
            const candidates = storedByAttr.get(attrKey(row.status, row.expDate));
            if (candidates && candidates.length > 0) {
                usedStoredIds.add(candidates.shift().id);
                sameCount += 1;
            } else {
                unmatchedFile.push(row);
            }
        }

        // 2. Sisa file dipasangkan dengan sisa tersimpan (berubah), selebihnya baru
        const unmatchedStored = stored.filter((s) => !usedStoredIds.has(s.id));
        for (const row of unmatchedFile) {
            const target = unmatchedStored.shift();
            if (target) {
                if ((target.status || '') !== (row.status || '')) {
                    changes.push({ ledgerId: target.id, field: FIELD_CHANGE.STATUS, oldValue: target.status || '', newValue: row.status || '' });
                }
                if ((target.expDate || '') !== (row.expDate || '')) {
                    changes.push({ ledgerId: target.id, field: FIELD_CHANGE.EXP_DATE, oldValue: target.expDate || '', newValue: row.expDate || '' });
                }
            } else {
                newRows.push({ ...row, dupSeq: nextDupSeq });
                nextDupSeq += 1;
            }
        }
        ledgerSurplus += unmatchedStored.length;
    }

    return { newRows, changes, sameCount, ledgerSurplus };
};

/** Sidik rencana: dikirim saat preview dan dicocokkan lagi saat commit. */
const computeLedgerFingerprint = (plan) => {
    const parts = [
        ...plan.newRows.map((r) => `N:${r.identityHash}:${r.dupSeq}`).sort(),
        ...plan.changes.map((c) => `C:${c.ledgerId}:${c.field}:${c.newValue}`).sort()
    ];
    return crypto.createHash('sha256').update(parts.join('\n')).digest('hex');
};

module.exports = { planLedgerChanges, computeLedgerFingerprint };
