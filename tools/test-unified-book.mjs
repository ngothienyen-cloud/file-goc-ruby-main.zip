// Sổ thế giới thống nhất với hình dạng phản hồi thật của máy chủ SillyTavern (/api/worldinfo/list trả mảng đối tượng)
// Cách chạy: node --test tools/test-unified-book.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

const clone = (v) => JSON.parse(JSON.stringify(v));
const store = new Map();
const files = new Map(); // tên tệp → nội dung sách trên "đĩa"
let listMode = 'objects';
let context;

globalThis.window = {
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    SillyTavern: { getContext: () => context },
};
globalThis.document = { querySelector: () => null, getElementById: () => null };
globalThis.fetch = async (url, { body }) => {
    const req = JSON.parse(body);
    const reply = (data, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(data) });
    switch (url) {
        case '/api/worldinfo/list':
            if (listMode === 'error') return reply('', 500);
            return reply([...files.keys()].map((name) => (listMode === 'strings' ? name : { file_id: name, name: `Tên hiển thị ${name}`, extensions: {} })));
        case '/api/worldinfo/get': return reply(clone(files.get(req.name) ?? { entries: {} }));
        case '/api/worldinfo/edit': files.set(req.name, clone(req.data)); return reply({ ok: true });
        case '/api/characters/chats': return reply([{ file_name: 'còn.jsonl' }]);
        case '/api/worldinfo/delete': files.delete(req.name); return reply('');
        case '/api/chats/group/get': return reply(req.id === context.chatId ? [{ chat_metadata: clone(context.chatMetadata) }] : []);
        default: throw new Error(`gọi lạ: ${url}`);
    }
};

const unified = await import('../src/unified-book.js');
const BOOK = unified.getCfg().bookName;
const live = { 0: { uid: 0, key: ['Nội tâm Bái Lâm'], comment: 'Nội tâm Bái Lâm', content: 'quý giá' } };

const snapshot = () => Object.values(context.chatMetadata).find((v) => v?.entries);

function openChat(metadata) {
    store.clear();
    files.clear();
    files.set(BOOK, { entries: clone(live) });
    context = {
        characterId: 0, characters: [{ name: 'Bái Lâm', avatar: 'bl.png' }], name2: 'Bái Lâm', chatId: 'c1',
        chatMetadata: metadata, extensionSettings: {}, saveMetadata: async () => {}, saveSettingsDebounced() {},
    };
    unified.saveCfg({ enabled: true });
}

for (const mode of ['objects', 'strings', 'error']) {
    test(`khởi động khi ảnh chụp còn trống: mục trong sổ được cứu, không bị ghi rỗng (danh sách sách: ${mode})`, async () => {
        listMode = mode;
        openChat({ world_info: BOOK });
        await unified.activateCurrentChat('init');
        assert.equal(files.get(BOOK).entries[0]?.content, 'quý giá');
        assert.equal(snapshot().entries[0]?.content, 'quý giá');
    });
}

test('sổ chưa tồn tại vẫn được tạo', async () => {
    listMode = 'objects';
    openChat({});
    files.clear();
    await unified.activateCurrentChat('chat_changed');
    assert.deepEqual(files.get(BOOK), { entries: {} });
});

test('dọn sổ cũ: tìm thấy sách cũ theo tên tệp và nhận ra sách mồ côi', async () => {
    listMode = 'objects';
    openChat({});
    files.set('ruby-Bái Lâm·剧情分析·c0', { entries: {} });
    files.set('Sổ riêng', { entries: {} });
    context.extensionSettings.RubyAnalyzer = { generatedChatBooks: {
        còn: { chatBookName: 'Sổ riêng', chatId: 'còn', characterAvatar: 'bl.png' },
        mất: { chatBookName: 'ruby-Bái Lâm·剧情分析·c0', chatId: 'mất', characterAvatar: 'bl.png' },
        lạ: { chatBookName: 'Không còn trên đĩa', chatId: 'lạ' },
    } };
    const found = await unified.scanOldRubyBooks();
    assert.deepEqual(Object.fromEntries(found.map((b) => [b.name, b.orphan])), { 'ruby-Bái Lâm·剧情分析·c0': true, 'Sổ riêng': false });
});

test('trò chuyện nhóm: di chuyển xong, kiểm tra được bản đã lưu thì mới xóa sổ cũ', async () => {
    listMode = 'objects';
    const old = 'ruby-Nhóm·剧情分析·g';
    openChat({ world_info: old });
    files.set(old, { entries: clone(live) });
    Object.assign(context, { groupId: 'g1', groups: [{ id: 'g1', name: 'Nhóm' }], chatId: 'nhóm-2026' });
    unified.saveCfg({ enabled: true, autoMigrateOldRuby: true, deleteOldAfterMigrate: true });
    await unified.activateCurrentChat('silent');
    assert.equal(files.get(BOOK).entries[0].content, 'quý giá');
    assert.equal(files.has(old), false);
});
