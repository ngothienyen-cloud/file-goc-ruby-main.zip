// So khớp từ khóa và tên riêng. Cách chạy: node --test tools/test-text-match.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { containsKeyword, nameContains, namesSimilar, normName } from '../src/text-match.js';

test('tên giống nhau: theo cụm tiếng với chữ Latinh, theo chuỗi con với chữ Hán', () => {
    for (const [a, b] of [['An', 'Nội tâm An'], ['Bái Lâm', 'NộiTâm_BáiLâm'], ['BáiLâm', 'nội tâm bái lâm'], ['bai-lin', 'Bai Lin'],
        ['沛霖', '沛霖内心'], ['An'.normalize('NFD'), 'AN'], ['Nội tâm'.normalize('NFD'), 'Nội tâm Bái Lâm']]) {
        assert.ok(namesSimilar(a, b) && namesSimilar(b, a), `${a} ~ ${b}`);
    }
    for (const [a, b] of [['An', 'Anh Thư'], ['An', 'Lan'], ['An', 'Nội tâm Anh Thư'], ['Ho', 'Hoàng Lan'], ['Tâm An', 'Nội tâm Anh'], ['', 'An'], ['·', '·']]) {
        assert.ok(!namesSimilar(a, b) && !namesSimilar(b, a), `${a} ≠ ${b}`);
    }
    assert.equal(normName(' Bái_Lâm! '), 'báilâm');
    assert.equal(nameContains('Nội tâm An', 'An'), true);
    assert.equal(nameContains('An', 'Nội tâm An'), false);
});

test('từ khóa có ký tự đặc biệt không làm vỡ biểu thức', () => {
    for (const kw of ['C++', '(a|b)', '[x]', '^$', '\\d', 'a.b', '</tag>', '🌸']) assert.equal(containsKeyword(`trước ${kw} sau`, kw), true, kw);
    assert.equal(containsKeyword('axb', 'a.b'), false);
});
