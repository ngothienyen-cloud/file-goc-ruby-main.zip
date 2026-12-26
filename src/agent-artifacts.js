import { ctx } from './env.js';
import { normalizeConfigData } from './config.js';

export function cardEntryFromWorld(entry, id) {
    const extensions = { ...(entry.extensions || {}) };
    for (const [key, value] of Object.entries(entry)) {
        if (['uid', 'key', 'keysecondary', 'content', 'comment', 'constant', 'disable', 'selective', 'order', 'beforeHash', 'extensions'].includes(key)) continue;
        extensions[key.replace(/[A-Z]/g, (letter) => '_' + letter.toLowerCase())] = value;
    }
    // ST uses these two extension field names without snake_case in character books.
    extensions.selectiveLogic = entry.selectiveLogic ?? 0;
    if (entry.useProbability !== undefined) extensions.useProbability = entry.useProbability;
    extensions.position = entry.position ?? 0;
    return { id, keys: entry.key || [], secondary_keys: entry.keysecondary || [], comment: entry.comment || '',
        content: entry.content || '', constant: entry.constant === true, selective: entry.selective === true,
        insertion_order: entry.order ?? 100, enabled: !entry.disable, use_regex: true,
        position: entry.position === 1 ? 'after_char' : entry.position === 4 ? 'at_depth' : 'before_char', extensions };
}

export function extendAgentArtifacts(tools, { getContext = ctx, signal, onArtifact = () => {}, download = downloadJson } = {}) {
    const origin = getContext();
    const id = origin?.getCurrentChatId?.();
    const avatar = origin?.characters?.[origin.characterId]?.avatar;
    const guard = () => {
        const c = getContext();
        if (signal?.aborted) throw new Error('Agent đã dừng');
        if (c?.chatMetadata !== origin?.chatMetadata || c?.characterId !== origin?.characterId
            || c?.groupId !== origin?.groupId || c?.getCurrentChatId?.() !== id
            || c?.characters?.[c.characterId]?.avatar !== avatar) throw new Error('Cuộc trò chuyện hoặc nhân vật đã thay đổi, chưa xuất');
    };
    return {
        ...tools,
        definitions: [...tools.definitions, { type: 'function', function: {
            name: 'export_character_card', description: 'Chọn các mục thành phẩm từ sổ thế giới được cấp phép để xuất thẻ nhân vật v3 JSON, giữ nguyên trường nguồn, không sắp xếp hay xóa sổ gốc. Bắt buộc xác nhận bàn giao với tác giả trước; không đưa bản ghi làm việc như brief/draft/progress vào. Có thể đính kèm regex cục bộ và cấu hình RUBY của nhân vật hiện tại, không đọc trường của thẻ nhân vật khác.',
            parameters: { type: 'object', properties: {
                name: { type: 'string' }, description: { type: 'string' }, firstMessage: { type: 'string' },
                entries: { type: 'array', minItems: 1, maxItems: 500, items: { type: 'object', properties: { bookId: { type: 'string' }, uid: { type: 'integer', minimum: 0 } }, required: ['bookId', 'uid'], additionalProperties: false } },
                includeRegex: { type: 'boolean' }, includeRubyConfig: { type: 'boolean' },
            }, required: ['name', 'entries'], additionalProperties: false },
        } }],
        async execute(name, args) {
            if (name !== 'export_character_card') return tools.execute(name, args);
            guard();
            if (typeof args.name !== 'string' || !args.name.trim() || !Array.isArray(args.entries) || !args.entries.length || args.entries.length > 500) throw new Error('Vui lòng chỉ định tên thẻ và từ 1–500 tham chiếu mục thành phẩm');
            for (const field of ['description', 'firstMessage']) if (args[field] !== undefined && typeof args[field] !== 'string') throw new Error(`${field} phải là chuỗi`);
            const entries = [], seen = new Set();
            for (const reference of args.entries) {
                if (!reference || typeof reference.bookId !== 'string' || !Number.isSafeInteger(reference.uid) || reference.uid < 0) throw new Error('Tham chiếu mục phải chứa bookId và uid hợp lệ');
                const key = JSON.stringify([reference.bookId, reference.uid]);
                if (seen.has(key)) throw new Error('Tham chiếu mục thành phẩm bị trùng lặp, vui lòng sắp xếp lại danh sách trước');
                seen.add(key);
                const entry = await tools.readFullEntry(reference.bookId, reference.uid);
                guard();
                entries.push(cardEntryFromWorld(entry, entries.length));
            }
            const character = getContext().characters?.[origin.characterId];
            const extensions = {};
            if (args.includeRegex === true) extensions.regex_scripts = structuredClone(character?.data?.extensions?.regex_scripts || []);
            if (args.includeRubyConfig === true) {
                extensions.RubyAnalyzer = normalizeConfigData(await tools.execute('get_ruby_config', {}));
                guard();
            }
            const card = { spec: 'chara_card_v3', spec_version: '3.0', data: {
                name: args.name.trim(), description: args.description || '', first_mes: args.firstMessage || '',
                personality: '', scenario: '', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '',
                alternate_greetings: [], tags: [], creator: 'RUBY Agent', character_version: '1.0', extensions,
                character_book: { name: args.name.trim(), entries },
            } };
            guard();
            const fileName = args.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 80) + '.json';
            const artifact = await download(card, fileName);
            guard();
            onArtifact({ fileName, ...artifact });
            return { ok: true, fileName, entryCount: entries.length, regexCount: extensions.regex_scripts?.length || 0, sourceBooksUnchanged: true };
        },
    };
}

function downloadJson(card, fileName) {
    const blob = new Blob([JSON.stringify(card, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url; link.download = fileName;
    document.body.appendChild(link); link.click(); link.remove();
    return { url };
}
