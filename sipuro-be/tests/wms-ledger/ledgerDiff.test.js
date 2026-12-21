'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { planLedgerChanges, computeLedgerFingerprint } = require('../../services/wms-ledger/ledgerDiff');

// Baris file minimal: hanya properti yang dipakai pencocokan
const fileRow = (hash, status = 'GOOD', expDate = '2027-01-01', extra = {}) => ({ identityHash: hash, status, expDate, ...extra });
const stored = (id, dupSeq, status = 'GOOD', expDate = '2027-01-01') => ({ id, dupSeq, status, expDate });
const store = (entries) => new Map(Object.entries(entries));

test('ledger kosong: semua baris baru, baris identik mendapat dup_seq 1, 2, 3', () => {
    const plan = planLedgerChanges([fileRow('A'), fileRow('A'), fileRow('A'), fileRow('B')], new Map());
    assert.equal(plan.newRows.length, 4);
    assert.deepEqual(plan.newRows.filter((r) => r.identityHash === 'A').map((r) => r.dupSeq), [1, 2, 3]);
    assert.deepEqual(plan.newRows.filter((r) => r.identityHash === 'B').map((r) => r.dupSeq), [1]);
    assert.equal(plan.sameCount, 0);
    assert.equal(plan.changes.length, 0);
});

test('file yang sama diunggah dua kali: semuanya sama persis, tidak ada yang baru', () => {
    const rows = [fileRow('A'), fileRow('A'), fileRow('B')];
    const plan = planLedgerChanges(rows, store({ A: [stored(1, 1), stored(2, 2)], B: [stored(3, 1)] }));
    assert.equal(plan.newRows.length, 0);
    assert.equal(plan.sameCount, 3);
    assert.equal(plan.changes.length, 0);
    assert.equal(plan.ledgerSurplus, 0);
});

test('skenario tarikan susulan: tersimpan 1, file berikutnya memuat 2 -> hanya selisih 1 yang masuk', () => {
    const plan = planLedgerChanges([fileRow('A'), fileRow('A')], store({ A: [stored(10, 1)] }));
    assert.equal(plan.sameCount, 1);
    assert.equal(plan.newRows.length, 1);
    assert.equal(plan.newRows[0].dupSeq, 2);
});

test('dup_seq baru melanjutkan dari nomor tertinggi yang tersimpan', () => {
    const plan = planLedgerChanges([fileRow('A'), fileRow('A'), fileRow('A')], store({ A: [stored(1, 1), stored(2, 5)] }));
    assert.deepEqual(plan.newRows.map((r) => r.dupSeq), [6]);
});

test('file lama yang memuat lebih sedikit dari ledger: tidak ada yang dihapus, selisih dihitung', () => {
    const plan = planLedgerChanges([fileRow('A')], store({ A: [stored(1, 1), stored(2, 2), stored(3, 3)] }));
    assert.equal(plan.sameCount, 1);
    assert.equal(plan.newRows.length, 0);
    assert.equal(plan.changes.length, 0);
    assert.equal(plan.ledgerSurplus, 2);
});

test('urutan baris di file tidak memengaruhi hasil', () => {
    const rows = [fileRow('A', 'GOOD'), fileRow('A', 'HOLD'), fileRow('B'), fileRow('A', 'GOOD')];
    const storedMap = store({ A: [stored(1, 1, 'GOOD'), stored(2, 2, 'GOOD')] });
    const reversed = [...rows].reverse();
    const p1 = planLedgerChanges(rows, storedMap);
    const p2 = planLedgerChanges(reversed, storedMap);
    assert.equal(p1.sameCount, p2.sameCount);
    assert.equal(p1.newRows.length, p2.newRows.length);
    assert.equal(computeLedgerFingerprint(p1), computeLedgerFingerprint(p2));
});

test('perubahan Status pada baris yang sama menimpa baris lama, bukan menambah baris', () => {
    const plan = planLedgerChanges([fileRow('A', 'GOOD')], store({ A: [stored(7, 1, 'INSPECT')] }));
    assert.equal(plan.newRows.length, 0);
    assert.equal(plan.sameCount, 0);
    assert.deepEqual(plan.changes, [{ ledgerId: 7, field: 'STATUS', oldValue: 'INSPECT', newValue: 'GOOD' }]);
});

test('perubahan Exp Date dicatat terpisah dari Status', () => {
    const plan = planLedgerChanges([fileRow('A', 'GOOD', '2028-01-01')], store({ A: [stored(7, 1, 'GOOD', '2027-01-01')] }));
    assert.deepEqual(plan.changes, [{ ledgerId: 7, field: 'EXP_DATE', oldValue: '2027-01-01', newValue: '2028-01-01' }]);
});

test('Status dan Exp Date berubah bersamaan menghasilkan dua catatan untuk satu baris', () => {
    const plan = planLedgerChanges([fileRow('A', 'GOOD', '2028-01-01')], store({ A: [stored(7, 1, 'INSPECT', '2027-01-01')] }));
    assert.equal(plan.changes.length, 2);
    assert.deepEqual(plan.changes.map((c) => c.field).sort(), ['EXP_DATE', 'STATUS']);
});

test('tiga baris identik berubah status bersamaan: tiga penimpaan, tidak ada baris baru', () => {
    const plan = planLedgerChanges(
        [fileRow('A', 'GOOD'), fileRow('A', 'GOOD'), fileRow('A', 'GOOD')],
        store({ A: [stored(1, 1, 'INSPECT'), stored(2, 2, 'INSPECT'), stored(3, 3, 'INSPECT')] })
    );
    assert.equal(plan.newRows.length, 0);
    assert.equal(plan.changes.length, 3);
    assert.deepEqual(plan.changes.map((c) => c.ledgerId).sort(), [1, 2, 3]);
});

test('kelompok identik sebagian berubah: yang sama dipertahankan, yang berbeda ditimpa', () => {
    const plan = planLedgerChanges(
        [fileRow('A', 'GOOD'), fileRow('A', 'GOOD')],
        store({ A: [stored(1, 1, 'GOOD'), stored(2, 2, 'INSPECT')] })
    );
    assert.equal(plan.sameCount, 1);
    assert.equal(plan.newRows.length, 0);
    assert.deepEqual(plan.changes, [{ ledgerId: 2, field: 'STATUS', oldValue: 'INSPECT', newValue: 'GOOD' }]);
});

test('berubah sekaligus bertambah: baris tersimpan ditimpa, kelebihan di file menjadi baru', () => {
    const plan = planLedgerChanges(
        [fileRow('A', 'GOOD'), fileRow('A', 'GOOD')],
        store({ A: [stored(1, 1, 'INSPECT')] })
    );
    assert.equal(plan.changes.length, 1);
    assert.equal(plan.changes[0].ledgerId, 1);
    assert.equal(plan.newRows.length, 1);
    assert.equal(plan.newRows[0].status, 'GOOD');
    assert.equal(plan.newRows[0].dupSeq, 2);
});

test('kelompok berbeda tidak saling memengaruhi', () => {
    const plan = planLedgerChanges(
        [fileRow('A'), fileRow('B', 'HOLD'), fileRow('C')],
        store({ A: [stored(1, 1)], B: [stored(2, 1, 'GOOD')] })
    );
    assert.equal(plan.sameCount, 1);
    assert.equal(plan.changes.length, 1);
    assert.equal(plan.newRows.length, 1);
    assert.equal(plan.newRows[0].identityHash, 'C');
});

test('baris baru membawa seluruh isi baris file ditambah dup_seq', () => {
    const plan = planLedgerChanges([fileRow('A', 'GOOD', '2027-01-01', { lotNum: 'L1', qtyIn: 5 })], new Map());
    assert.equal(plan.newRows[0].lotNum, 'L1');
    assert.equal(plan.newRows[0].qtyIn, 5);
});

test('fingerprint berubah bila rencana berubah dan sama bila rencana sama', () => {
    const p1 = planLedgerChanges([fileRow('A')], new Map());
    const p2 = planLedgerChanges([fileRow('A')], new Map());
    const p3 = planLedgerChanges([fileRow('A'), fileRow('A')], new Map());
    assert.equal(computeLedgerFingerprint(p1), computeLedgerFingerprint(p2));
    assert.notEqual(computeLedgerFingerprint(p1), computeLedgerFingerprint(p3));
});
