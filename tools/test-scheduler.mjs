// Quét từ khóa và khoảng tầng với văn bản tiếng Việt
// Cách chạy: node --test tools/test-scheduler.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

const ctx = { chat: [], chatMetadata: {} };
globalThis.window = { SillyTavern: { getContext: () => ctx } };
const { shouldRunByKeywordScan } = await import('../src/scheduler.js');
const { splitArchiveBuckets } = await import('../src/archive.js');
const { getYuzukiStatus } = await import('../src/reader.js');

const hit = (keyword, text) => shouldRunByKeywordScan({ keywordScanEnabled: true, keywordScanKeywords: [keyword] }, text).run;

test('từ khóa tiếng Việt khớp trọn từ, không khớp giữa từ khác', () => {
    for (const [keyword, text] of [['ôm', 'Hôm nay trời mưa.'], ['Lan', 'Cô đi lang thang.'], ['An', 'Anh về rồi.'], ['ho', 'Cho tôi xin.'], ['Tầng 3', 'Tầng 30']]) {
        assert.equal(hit(keyword, text), false, `${keyword} | ${text}`);
    }
    for (const [keyword, text] of [['ôm', 'Cô ÔM anh.'], ['Lan', '"Lan!" anh gọi.'], ['Bái Lâm', 'Gặp bái lâm.'], ['an', 'an'], ['C++', 'Học C++ nhé'], ['Lan', 'Lan说了什么'], ['ôm', 'Hôm nay cô ôm anh.']]) {
        assert.equal(hit(keyword, text), true, `${keyword} | ${text}`);
    }
});

test('từ khóa chữ Hán vẫn khớp chuỗi con như bản gốc', () => {
    assert.equal(hit('拥抱', '她拥抱了他'), true);
    assert.equal(hit('沛霖', '是沛霖吗'), true);
});

test('từ khóa và chính văn khác dạng Unicode (NFC / NFD) vẫn khớp', () => {
    assert.equal(hit('hôn', 'Cô hôn anh.'.normalize('NFD')), true);
    assert.equal(hit('hôn'.normalize('NFD'), 'Cô hôn anh.'), true);
});

test('hồ sơ phân tích: nhân vật chỉ "có mặt" khi tên đứng thành từ riêng', () => {
    const entry = (id, name) => ({ id, displayName: id, keywords: [name] });
    ctx.chat = [{ is_user: false, mes: 'Anh về rồi. Mai chào anh.' }];
    const { scene, history } = splitArchiveBuckets([entry('Nội tâm An', 'An'), entry('Nội tâm Mai', 'Mai')]);
    assert.deepEqual([scene.map((t) => t.id), history.map((t) => t.id)], [['Nội tâm Mai'], ['Nội tâm An']]);
});

test('Bảng ký ức Yuzuki: nhận khoảng tầng viết kiểu Việt và gạch nối ngắn', () => {
    for (const [floors, boundary] of [['0-10', 10], ['0 đến 10', 10], ['Tầng 0 tới 10', 10], ['0–10', 10], ['0至10', 10], ['0-4\n5 đến 9', 9]]) {
        ctx.chatMetadata = { yuzukiMemory: { records: { memory_summary: [{ values: { 楼层数: floors, 总结内容: 'x' } }] } } };
        assert.equal(getYuzukiStatus()?.boundary, boundary, floors);
    }
});

test('đọc mục theo tên một phần: mục khớp trọn từ được ưu tiên', async () => {
    const { readBookEntriesByName } = await import('../src/worldbook.js');
    ctx.loadWorldInfo = async () => ({ entries: { 0: { key: ['Nội tâm Anh Thư'], content: 'sai' }, 1: { key: ['Nội tâm An'], content: 'đúng' }, 2: { key: ['沛霖内心'], content: 'Hán' } } });
    const read = async (key) => (await readBookEntriesByName('sách', key)).map((r) => r.content);
    assert.deepEqual(await read('An'), ['đúng']);
    assert.deepEqual(await read('tâm Anh T'), ['sai']);
    assert.deepEqual(await read('沛霖'), ['Hán']);
    assert.deepEqual(await read('Không có'), []);
});
