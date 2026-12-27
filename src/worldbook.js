import { ctx, st, q, log, warn } from './env.js';
import { containsKeyword } from './text-match.js';

export async function getCharBookName() {
    return String(await st('/getcharbook')).trim();
}

/**
 * Đặt tên sổ thế giới trò chuyện: ruby-<tên thẻ nhân vật hoặc tên sổ thế giới chính>·剧情分析·<ID trò chuyện>.
 * Tên mặc định /getchatbook của ST là "Chat Book <ID trò chuyện>", làm sạch ASCII sẽ biến tên nhân vật tiếng Trung thành dấu gạch dưới,
 * ra những cái tên khó đọc như "Chat Book _ - 2026-..."; ở đây chủ động tạo bằng tên dễ đọc khi trò chuyện chưa gắn sổ.
 * v3.0.18 sửa lỗi "mở lại trò chuyện bị gắn ngược về sổ trước":
 * - Kiểm tra trước sổ đã gắn của trò chuyện hiện tại (/getchatbook create=false), có thì dùng thẳng, tuyệt đối không gắn lại;
 * - Khi chưa gắn thì tạo bằng tên duy nhất kèm ID trò chuyện — ứng viên tên nhân vật cũ (hậu tố trùng tên) khi kiểm thử trên ST sẽ
 *   gắn sổ trùng tên đã tồn tại vào trò chuyện mới khiến trò chuyện mới đọc ghi sổ trước đó, đã bãi bỏ;
 * - Tên sổ đã gắn của trò chuyện cũ giữ nguyên (tương thích ngược, không đổi tên).
 */
export async function getChatBookName() {
    // Sổ trò chuyện đã gắn trả về trực tiếp (tuyệt đối không gắn lại; trò chuyện cũ giữ nguyên tên sổ)
    const existing = await getExistingChatBookName();
    if (existing) return existing;
    const c = ctx();
    let charName = c?.name2 || c?.characters?.[c?.characterId]?.name || '';
    if (!charName) {
        try { charName = String(await st('/getcharbook')).trim(); } catch { /* Dự phòng tên sổ thế giới chính thất bại, dùng tên mặc định */ }
    }
    const sanitize = (s) => String(s || '').replace(/[\\/:*?"<>|]/g, '').trim();
    const chatId = sanitize(String(c?.chatId ?? c?.chat?.chatId ?? '')).slice(-40);
    const base = sanitize(`ruby-${sanitize(charName).slice(0, 40) || '聊天'}·剧情分析${chatId ? `·${chatId}` : ''}`);
    if (base) {
        try {
            const created = String(await st(`/getchatbook create=true name=${q(base)}`)).trim();
            if (created) return created;
        } catch { /* Trùng tên (tạo lại cùng ID trò chuyện, rất hiếm) lùi về tên mặc định */ }
    }
    // Dự phòng: tên mặc định ST (Chat Book <ID trò chuyện>), đảm bảo luôn lấy được sổ
    return String(await st('/getchatbook create=true')).trim();
}

async function loadBookData(bookName) {
    const c = ctx();
    if (!bookName || typeof c?.loadWorldInfo !== 'function') return null;
    try {
        return await c.loadWorldInfo(bookName);
    } catch (e) {
        warn(`loadWorldInfo failed: ${bookName} - ${e?.message || e}`);
        return null;
    }
}

function entryKeys(entry) {
    const raw = entry?.key;
    const list = Array.isArray(raw) ? raw : (raw !== undefined && raw !== null ? [raw] : []);
    const keys = [];
    for (const item of list) {
        const s = String(item ?? '').trim();
        if (!s) continue;
        keys.push(s);
        if (s.includes(',')) {
            for (const part of s.split(',')) {
                const p = part.trim();
                if (p) keys.push(p);
            }
        }
    }
    return keys;
}

/**
 * Tìm chính xác mục: duyệt trực tiếp dữ liệu sổ thế giới, so sánh từng phần tử trong mảng key.
 * Không qua lệnh gạch chéo (giá trị trả về của /getentryfield là chuỗi tuần tự hóa JSON,
 * dùng String() trực tiếp sẽ dính dấu ngoặc vuông làm khớp thất bại), kết quả đọc nhất quán với dữ liệu UI.
 */
export async function findEntry(book, exactKey) {
    if (!book || !exactKey) return null;
    const data = await loadBookData(book);
    if (!data?.entries || typeof data.entries !== 'object') return null;
    const target = String(exactKey).trim();
    if (!target) return null;
    for (const [uid, entry] of Object.entries(data.entries)) {
        if (entryKeys(entry).includes(target)) {
            return { uid: parseInt(uid, 10), entry, data };
        }
    }
    return null;
}

/**
 * Tra cứu chỉ đọc đa dụng: tìm mục theo từ khóa trong một sổ thế giới đã biết tên.
 * Thứ tự khớp: khớp chính xác (mảng key gồm tách dấu phẩy) ưu tiên trước, tiếp theo là khớp mờ dạng chứa.
 * all=true trả về toàn bộ kết quả khớp (không có từ khóa thì trả về cả sổ); mặc định trả về một mục tốt nhất.
 * Chỉ đọc: không tạo sổ, không ghi mục, không đổi trạng thái.
 */
async function readEntriesFromBook(book, key, { all = false } = {}) {
    const wanted = String(key || '').trim();
    const data = await loadBookData(book);
    if (!data?.entries || typeof data.entries !== 'object') return [];

    const recordOf = (uid, entry) => ({
        uid: parseInt(uid, 10),
        book,
        keys: entryKeys(entry),
        comment: String(entry?.comment || ''),
        content: String(entry?.content ?? ''),
        disabled: !!entry?.disable,
        constant: !!entry?.constant,
    });

    const exact = [];
    const fuzzy = [];
    for (const [uid, entry] of Object.entries(data.entries)) {
        const keys = entryKeys(entry);
        if (keys.length === 0 && !wanted) continue; // Khi không có từ khóa thì bỏ qua mục không khóa
        if (!wanted) {
            fuzzy.push(recordOf(uid, entry));
        } else if (keys.includes(wanted)) {
            exact.push(recordOf(uid, entry));
        } else if (keys.some((k) => k.includes(wanted))) {
            fuzzy.push(recordOf(uid, entry));
        }
    }

    if (all) {
        const exactUids = new Set(exact.map((r) => r.uid));
        return [...exact, ...fuzzy.filter((r) => !exactUids.has(r.uid))];
    }
    if (exact.length) return [exact[0]];
    const whole = fuzzy.find((r) => r.keys.some((k) => containsKeyword(k, wanted)));
    return whole ? [whole] : fuzzy.slice(0, 1);
}

/**
 * Giao diện chỉ đọc (cho /ruby read và frontend HTML trong tin nhắn): tra cứu mục sổ thế giới trò chuyện.
 * Sổ trò chuyện đã gắn dùng trực tiếp; khi chưa gắn chỉ dò tìm sổ đầu ra RUBY ứng với ID trò chuyện này (không tạo, không dò sổ trò chuyện khác,
 * tránh đọc nhầm nội dung sổ trước — v3.0.18 đồng bộ với cách đặt tên duy nhất theo trò chuyện của getChatBookName).
 */
export async function readChatBookEntries(key, { all = false } = {}) {
    const book = await getReadableChatBookName();
    if (!book) return [];
    return readEntriesFromBook(book, String(key || '').trim(), { all });
}

/**
 * Đọc tên sổ thế giới trò chuyện có thể đọc của cuộc trò chuyện hiện tại (chỉ đọc, tuyệt đối không tạo/gắn lại):
 * Ưu tiên sổ đã gắn; khi chưa gắn thì dò tìm sổ đầu ra RUBY theo ID trò chuyện hiện tại (đồng bộ với đặt tên của getChatBookName).
 * Dùng chung cho trình xem hồ sơ, bảng quản lý sổ thống nhất và /ruby read, tránh mỗi nơi duy trì một logic dò tìm riêng.
 */
export async function getReadableChatBookName() {
    const c = ctx();
    let book = '';
    try { book = String(await st('/getchatbook create=false')).trim(); } catch { /* Không có sổ trò chuyện */ }
    if (book) return book;
    const bound = String(c?.chatMetadata?.world_info || '').trim();
    if (bound) return bound;
    let charName = c?.name2 || c?.characters?.[c?.characterId]?.name || '';
    if (!charName) {
        try { charName = String(await st('/getcharbook')).trim(); } catch { /* ignore */ }
    }
    const sanitize = (s) => String(s || '').replace(/[\\/:*?"<>|]/g, '').trim();
    const chatId = sanitize(String(c?.chatId ?? c?.chat?.chatId ?? '')).slice(-40);
    const base = sanitize(`ruby-${sanitize(charName).slice(0, 40) || '聊天'}·剧情分析${chatId ? `·${chatId}` : ''}`);
    if (base) {
        const probe = await loadBookData(base);
        if (probe?.entries && Object.keys(probe.entries).length > 0) return base;
    }
    return '';
}

/** Đọc đối tượng mục thô của một sổ (gồm mục không có từ khóa); sổ không tồn tại/không có mục trả về null. Chỉ đọc. */
export async function readAllBookEntries(bookName) {
    if (!bookName) return null;
    const data = await loadBookData(bookName);
    if (!data?.entries || typeof data.entries !== 'object') return null;
    return data.entries;
}

/** Giao diện chỉ đọc: tra cứu mục sổ thế giới nhân vật (chính) — nơi chứa mục thiết lập/tham khảo. */
export async function readCharBookEntries(key, { all = false } = {}) {
    let book = '';
    try { book = String(await st('/getcharbook')).trim(); } catch { /* Không có sổ thế giới chính */ }
    if (!book) return [];
    return readEntriesFromBook(book, String(key || '').trim(), { all });
}

/** Giao diện chỉ đọc: tra cứu theo tên bất kỳ sổ thế giới đã tồn tại nào (sổ nhập toàn cục..., không cần gắn trò chuyện/nhân vật). */
export async function readBookEntriesByName(bookName, key, { all = false } = {}) {
    const name = String(bookName || '').trim();
    if (!name) return [];
    const probe = await loadBookData(name);
    if (!probe?.entries || typeof probe.entries !== 'object') return [];
    return readEntriesFromBook(name, String(key || '').trim(), { all });
}

export const substitute = (text) => {
    const c = ctx();
    const s = String(text ?? '');
    if (typeof c?.substituteParams !== 'function') return s;
    try {
        return String(c.substituteParams(s));
    } catch {
        return s;
    }
};

async function readEntryFrom(book, key) {
    const found = await findEntry(book, key);
    if (!found) return '';
    const content = found.entry?.content;
    if (content === undefined || content === null) return '';
    return substitute(content).trim();
}

export async function readEntry(charBook, chatBook, key, preferChat = false) {
    if (!key) return '';
    try {
        if (preferChat && chatBook) {
            const chat = await readEntryFrom(chatBook, key);
            if (chat) return chat;
        }
        const char = await readEntryFrom(charBook, key);
        if (char) return char;
        if (chatBook && !preferChat) {
            return await readEntryFrom(chatBook, key);
        }
        return '';
    } catch (e) {
        warn(`readEntry failed: ${key} - ${e.message}`);
        return '';
    }
}

export async function entryExists(book, key) {
    return (await findEntry(book, key)) !== null;
}

/** Tìm chính xác mục theo key (giao diện công khai: truyền tên sổ hoặc đối tượng dữ liệu), trả về { uid, entry } hoặc null */
export async function findEntryPublic(book, key) {
    return findEntry(book, key);
}

export async function disableCharEntry(charBook, entryKey) {
    if (!charBook || !entryKey) return;
    try {
        const found = await findEntry(charBook, entryKey);
        if (found) {
            await st(`/setentryfield file=${q(charBook)} uid=${found.uid} field=disable 1`);
            log(`char book entry disabled: ${entryKey}`);
        }
    } catch (e) {
        warn(`disableCharEntry failed: ${entryKey}`);
    }
}

/** Truy vấn tên sổ thế giới đã gắn của cuộc trò chuyện hiện tại; chưa gắn trả về '' (không tạo sổ) */
export async function getExistingChatBookName() {
    try {
        return String(await st('/getchatbook create=false')).trim();
    } catch {
        return '';
    }
}

let sanitizingFilters = false;

/**
 * Tự động dọn tàn dư lỗi lịch sử: phiên bản trước đây của writeOutputEntry khi nhiệm vụ chưa cấu hình từ khóa lọc
 * đã ghi nhầm từ khóa phụ "nsfw" (keysecondary) vào mục đầu ra đèn xanh lá. Tại đây tự động dọn dẹp
 * các mục đầu ra phân tích trong sổ trò chuyện theo cấu hình nhiệm vụ hiện tại (chỉ khớp chính xác theo outputKey của nhiệm vụ, tuyệt đối không chạm vào
 * các mục khác do tác giả tự viết):
 * - Nhiệm vụ tích chọn "Dùng từ khóa lọc tùy chọn" và điền nội dung → lấy từ khóa phụ theo cấu hình;
 * - Không tích chọn → xóa trống từ khóa phụ (đèn xanh lá chỉ kích hoạt theo từ khóa chính);
 * - Nhiệm vụ không phải đèn xanh lá → tiện tay đặt lại selective=0 và xóa trống từ khóa phụ.
 * Trả về số mục đã dọn (0 = không cần dọn hoặc chưa gắn sổ trò chuyện).
 */
export async function sanitizeOutputFilters(chatBook, tasks) {
    if (sanitizingFilters) return 0;
    if (!chatBook || !Array.isArray(tasks) || tasks.length === 0) return 0;
    sanitizingFilters = true;
    try {
        const data = await loadBookData(chatBook);
        if (!data?.entries || typeof data.entries !== 'object') return 0;

        const fixes = [];
        for (const task of tasks) {
            const outputKey = String(task?.outputKey || '').trim();
            if (!outputKey) continue;
            const found = Object.entries(data.entries).find(([, entry]) => entryKeys(entry).includes(outputKey));
            if (!found) continue;
            const uid = parseInt(found[0], 10);
            if (isNaN(uid)) continue;
            const entry = found[1];
            const wantSelective = !!task?.selective;
            const wantKeys = wantSelective && task?.selectiveKeysEnabled && Array.isArray(task?.selectiveKeys)
                ? task.selectiveKeys.map((k) => String(k ?? '').trim()).filter(Boolean)
                : [];
            const currentKeys = Array.isArray(entry?.keysecondary)
                ? entry.keysecondary.map((k) => String(k ?? '').trim()).filter(Boolean)
                : [];
            const keysDiffer = currentKeys.join('\u0001') !== wantKeys.join('\u0001');
            const selectiveDiffers = !!entry?.selective !== wantSelective;
            if (!keysDiffer && !selectiveDiffers) continue;
            fixes.push({ uid, outputKey, keysDiffer, selectiveDiffers, wantKeys, wantSelective, currentKeys });
        }
        if (fixes.length === 0) return 0;

        for (const fix of fixes) {
            if (fix.keysDiffer) {
                if (fix.wantKeys.length > 0) {
                    const selVar = `_ruby_sel_${Date.now()}_${fix.uid}`;
                    await st(`/setvar key=${selVar} ${q(fix.wantKeys.join(', '))}`);
                    await st(`/getvar ${selVar} | /setentryfield file=${q(chatBook)} uid=${fix.uid} field=keysecondary`);
                } else {
                    await st(`/setentryfield file=${q(chatBook)} uid=${fix.uid} field=keysecondary ""`);
                }
            }
            if (fix.selectiveDiffers) {
                await st(`/setentryfield file=${q(chatBook)} uid=${fix.uid} field=selective ${fix.wantSelective ? 1 : 0}`);
            }
            log(`output filter sanitized: ${fix.outputKey} (uid ${fix.uid}) keysecondary [${fix.currentKeys.join(', ')}] -> [${fix.wantKeys.join(', ')}]`);
        }
        await persistBook(chatBook);
        return fixes.length;
    } finally {
        sanitizingFilters = false;
    }
}

export async function writeOutputEntry(chatBook, options) {
    const {
        key, extraKeys = '', content, comment = '', constant = false, disable = false,
        noRecursion = false, position = 0, depth = 4, order = 100,
        selective = false, selectiveKeys = [],
    } = options;
    if (!chatBook || !key) throw new Error('chat book or output key missing');

    let uid;
    const found = await findEntry(chatBook, key);
    if (found) {
        uid = found.uid;
        log(`output entry found, updating: ${key} (uid ${uid})`);
    } else {
        const uidRaw = await st(`/createentry file=${q(chatBook)} key=${q(key)} ""`);
        uid = parseInt(uidRaw, 10);
        if (isNaN(uid)) throw new Error(`create entry failed: ${key}`);
        log(`output entry created: ${key}`);
    }

    if (comment) {
        await st(`/setentryfield file=${q(chatBook)} uid=${uid} field=comment ${q(String(comment).trim())}`);
    }

    const extraKeysList = String(extraKeys || '').split(',').map((k) => k.trim()).filter(Boolean);
    const allKeys = [key, ...extraKeysList].join(', ');

    if (extraKeysList.length > 0) {
        const varName = `_ruby_key_${Date.now()}`;
        await st(`/setvar key=${varName} ${q(allKeys)}`);
        await st(`/getvar ${varName} | /setentryfield file=${q(chatBook)} uid=${uid} field=key`);
    }

    const contentVar = `_ruby_tmp_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
    await st(`/setvar key=${contentVar} ${q(String(content || '').trim())}`);
    await st(`/getvar ${contentVar} | /setentryfield file=${q(chatBook)} uid=${uid} field=content`);

    await st(`/setentryfield file=${q(chatBook)} uid=${uid} field=constant ${constant ? 1 : 0}`);
    await st(`/setentryfield file=${q(chatBook)} uid=${uid} field=disable ${disable ? 1 : 0}`);

    if (noRecursion) {
        await st(`/setentryfield file=${q(chatBook)} uid=${uid} field=excludeRecursion 1`);
        await st(`/setentryfield file=${q(chatBook)} uid=${uid} field=preventRecursion 1`);
    }

    await st(`/setentryfield file=${q(chatBook)} uid=${uid} field=position ${position}`);
    await st(`/setentryfield file=${q(chatBook)} uid=${uid} field=order ${order}`);

    if (position === 4) {
        await st(`/setentryfield file=${q(chatBook)} uid=${uid} field=depth ${depth}`);
    }

    // Từ khóa phụ (từ khóa lọc) là trường hiệu dụng cao, nghiêm cấm mọi giá trị mặc định dự phòng:
    // Chỉ ghi khi bên gọi truyền tường minh selectiveKeys không rỗng, ngược lại đều xóa trống;
    // Mục không phải đèn xanh lá đều đặt lại selective=0 và xóa trống từ khóa phụ, tránh trạng thái cũ còn sót lại.
    const filterKeys = (Array.isArray(selectiveKeys) ? selectiveKeys : [])
        .map((k) => String(k ?? '').trim()).filter(Boolean);
    if (filterKeys.length > 0) {
        const selVar = `_ruby_sel_${Date.now()}`;
        await st(`/setvar key=${selVar} ${q(filterKeys.join(', '))}`);
        await st(`/getvar ${selVar} | /setentryfield file=${q(chatBook)} uid=${uid} field=keysecondary`);
    } else {
        await st(`/setentryfield file=${q(chatBook)} uid=${uid} field=keysecondary ""`);
    }
    await st(`/setentryfield file=${q(chatBook)} uid=${uid} field=selective ${selective ? 1 : 0}`);
    if (selective) {
        await st(`/setentryfield file=${q(chatBook)} uid=${uid} field=selectiveLogic 0`);
    }
    log(`output written: ${key}${extraKeysList.length ? ` (keys: ${allKeys})` : ''}`);
}

/** Đọc nội dung hiện tại của một mục (dùng cho ảnh chụp); mục không tồn tại trả về chuỗi rỗng */
export async function readEntryContent(book, key) {
    const found = await findEntry(book, key);
    return String(found?.entry?.content || '');
}

/**
 * Giao diện ghi trực tiếp (cho /ruby write và frontend HTML trong tin nhắn):
 * Không qua AI phân tích, frontend ghi thẳng toàn bộ nội dung vào mục sổ thế giới (chưa tồn tại thì tạo).
 * Ứng dụng điển hình: kết toán chiến đấu Giáp Phản Khách — sau khi frontend tính xong xúc xắc sẽ ghi đè toàn bộ YAML tình hình địch mới,
 * cơ giáp địch có độ nguyên vẹn về 0 bị xóa thẳng khỏi nội dung là hoàn tất "xóa".
 * Mục tạo mới mặc định @D4, order 100, cấm đệ quy kép, có thể tiêm (constant theo tham số).
 * Trả về { uid, created }.
 */
export async function writeEntryByKey(bookName, options) {
    const {
        key, content = '', comment = '', keys = [],
        constant = false, order = 100, depth = 4, position = 4,
        syncPlacement = false, disable,
    } = options;
    if (!bookName || !key) throw new Error('writeEntryByKey: book or key missing');

    const primaryKey = String(key).trim();
    const extraKeys = (Array.isArray(keys) ? keys : String(keys || '').split(','))
        .map((k) => String(k ?? '').trim()).filter(Boolean);
    const allKeys = [primaryKey, ...extraKeys];

    let uid;
    const found = await findEntry(bookName, primaryKey);
    if (found) {
        uid = found.uid;
        log(`write: entry found, updating: ${primaryKey} (uid ${uid})`);
    } else {
        const uidRaw = await st(`/createentry file=${q(bookName)} key=${q(allKeys.join(', '))} ""`);
        uid = parseInt(uidRaw, 10);
        if (isNaN(uid)) throw new Error(`create entry failed: ${primaryKey}`);
        await st(`/setentryfield file=${q(bookName)} uid=${uid} field=excludeRecursion 1`);
        await st(`/setentryfield file=${q(bookName)} uid=${uid} field=preventRecursion 1`);
        log(`write: entry created: ${primaryKey}`);
    }
    if (!found || syncPlacement) {
        await st(`/setentryfield file=${q(bookName)} uid=${uid} field=position ${position}`);
        await st(`/setentryfield file=${q(bookName)} uid=${uid} field=order ${order}`);
        if (position === 4) {
            await st(`/setentryfield file=${q(bookName)} uid=${uid} field=depth ${depth}`);
            if (syncPlacement) await st(`/setentryfield file=${q(bookName)} uid=${uid} field=role 0`);
        }
    }

    if (comment) {
        await st(`/setentryfield file=${q(bookName)} uid=${uid} field=comment ${q(String(comment).trim())}`);
    }
    if (found && extraKeys.length > 0) {
        // Đã có mục và yêu cầu thêm từ khóa phụ: ghi đè toàn bộ mảng key
        const keyVar = `_ruby_wk_${Date.now()}`;
        await st(`/setvar key=${keyVar} ${q(allKeys.join(', '))}`);
        await st(`/getvar ${keyVar} | /setentryfield file=${q(bookName)} uid=${uid} field=key`);
    }

    // Nội dung được ghi qua biến tạm (nội dung có thể chứa dấu gạch đứng/ngoặc kép/xuống dòng, cùng kênh với writeOutputEntry)
    const contentVar = `_ruby_wc_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
    await st(`/setvar key=${contentVar} ${q(String(content ?? ''))}`);
    await st(`/getvar ${contentVar} | /setentryfield file=${q(bookName)} uid=${uid} field=content`);

    await st(`/setentryfield file=${q(bookName)} uid=${uid} field=constant ${constant ? 1 : 0}`);
    if (disable !== undefined) await st(`/setentryfield file=${q(bookName)} uid=${uid} field=disable ${disable ? 1 : 0}`);
    await persistBook(bookName);
    return { uid, created: !found };
}

let verifiedWriteQueue = Promise.resolve();

async function fetchWorldBook(name, guard) {
    guard();
    const response = await fetch('/api/worldinfo/get', {
        method: 'POST',
        headers: ctx()?.getRequestHeaders?.(),
        body: JSON.stringify({ name }),
        cache: 'no-store',
    });
    guard();
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`worldinfo/get failed (HTTP ${response.status})`);
    let data;
    try { data = await response.json(); } catch { throw new Error('worldinfo/get returned invalid JSON'); }
    guard();
    if (!data || !data.entries || typeof data.entries !== 'object') throw new Error('worldinfo/get returned invalid data');
    if (Object.keys(data.entries).length === 0) {
        const listResponse = await fetch('/api/worldinfo/list', {
            method: 'POST', headers: ctx()?.getRequestHeaders?.(), body: JSON.stringify({}), cache: 'no-store',
        });
        guard();
        if (!listResponse.ok) throw new Error(`worldinfo/list failed (HTTP ${listResponse.status})`);
        let books;
        try { books = await listResponse.json(); } catch { throw new Error('worldinfo/list returned invalid JSON'); }
        if (!Array.isArray(books)) throw new Error('worldinfo/list returned invalid data');
        if (!books.some((book) => book?.file_id === name || book?.name === name)) return null;
    }
    return data;
}

export async function readVerifiedEntries(book, key, { all = false, primaryOnly = false } = {}, { origin, guard }) {
    guard();
    if (typeof origin?.getRequestHeaders !== 'function') throw new Error('World info read unavailable');
    const host = await import('/scripts/world-info.js');
    guard();
    const name = book === 'chat' ? origin.chatMetadata?.[host.METADATA_KEY]
        : book === 'char' ? await getCharBookName() : book;
    guard();
    if (!name) return [];
    const data = await fetchWorldBook(name, guard);
    if (!data) return [];
    const target = primaryOnly ? String(key ?? '') : String(key ?? '').trim();
    const records = Object.entries(data.entries).flatMap(([uid, entry]) => {
        const keys = primaryOnly
            ? Array.isArray(entry?.key) ? entry.key.map((item) => String(item ?? ''))
                : entry?.key === undefined || entry?.key === null ? [] : [String(entry.key)]
            : entryKeys(entry);
        const match = primaryOnly && target
            ? String(Array.isArray(entry?.key) ? entry.key[0] ?? '' : entry?.key ?? '') === target
            : !target || keys.includes(target) || keys.some((item) => item.includes(target));
        return match ? [{
            uid: parseInt(uid, 10), book: name, keys, comment: String(entry?.comment || ''),
            content: String(entry?.content ?? ''), disabled: !!entry?.disable, constant: !!entry?.constant,
        }] : [];
    });
    return all ? records : records.slice(0, 1);
}

export function writeVerifiedEntry(book, options, session) {
    // A world-info edit writes the entire book; serialize these read/modify/write calls.
    const write = verifiedWriteQueue.then(() => writeVerifiedEntryNow(book, options, session));
    verifiedWriteQueue = write.catch(() => {});
    return write;
}

async function writeVerifiedEntryNow(book, options, { origin, guard }) {
    guard();
    if (typeof origin?.getRequestHeaders !== 'function') throw new Error('World info persistence unavailable');
    const host = await import('/scripts/world-info.js');
    guard();

    const metadata = book === 'chat' ? origin.chatMetadata : null;
    if (book === 'chat' && !metadata) throw new Error('Chat metadata unavailable');
    const binding = metadata?.[host.METADATA_KEY];
    const guardBook = () => {
        guard();
        if (metadata && metadata[host.METADATA_KEY] !== binding) throw new Error('chat world book changed');
    };
    async function post(path, payload, check = guardBook) {
        check();
        const response = await fetch(`/api/${path}`, {
            method: 'POST',
            headers: origin.getRequestHeaders(),
            body: JSON.stringify(payload),
            cache: 'no-store',
        });
        check();
        if (!response.ok) throw new Error(`${path} failed (HTTP ${response.status})`);
        const data = await response.json();
        check();
        return data;
    }

    const boundBookData = book === 'chat' && binding ? await fetchWorldBook(binding, guardBook) : undefined;
    guardBook();
    const createBook = book === 'chat' && !boundBookData;
    let name = book;
    if (createBook) {
        const sanitize = (s) => Array.from(String(s ?? '').replace(/[\\/:*?"<>|\x00-\x1F]/g, '').trim()).slice(-24).join('');
        const character = sanitize(origin.name2) || '聊天';
        const chatId = sanitize(origin.chatId);
        // Create without /getchatbook create=true: that command binds whichever chat is active after its await.
        const suffix = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('');
        name = `ruby-${character}·剧情分析·${chatId}·${suffix}`;
        if (typeof origin.saveMetadata !== 'function' || (!origin.groupId && !origin.characters?.[origin.characterId]?.avatar)) {
            throw new Error('Chat metadata persistence unavailable');
        }
    } else if (book === 'chat') {
        name = binding;
    } else if (book === 'char') {
        name = await getCharBookName();
        guardBook();
    }
    if (!name) throw new Error('no world book available');

    const base = createBook ? { entries: {} } : boundBookData ?? await fetchWorldBook(name, guardBook);
    guardBook();
    if (!base?.entries || typeof base.entries !== 'object') throw new Error(`world book not found: ${name}`);
    const data = structuredClone(base);
    const { key, content, keys, comment, constant, order, depth, position, syncPlacement, disable,
        primaryOnly = false, normalizeActivation = false } = options;
    const entries = Object.values(data.entries);
    // A comma or whitespace in an encoded key is literal. Prefer it before the legacy comma-separated lookup.
    const rawKeys = (entry) => Array.isArray(entry?.key) ? entry.key : [entry?.key];
    const found = entries.find((entry) => primaryOnly
        ? String(rawKeys(entry)[0] ?? '') === key
        : rawKeys(entry).includes(key))
        ?? (primaryOnly ? undefined : entries.find((entry) => entryKeys(entry).includes(key)));
    const entry = found ?? host.createWorldInfoEntry(name, data);
    if (!Number.isInteger(entry?.uid)) throw new Error(`invalid entry UID: ${key}`);
    const extraKeys = String(keys ?? '').split(',').map((k) => k.trim()).filter(Boolean);
    const fields = { content: String(content ?? ''), constant };
    if (!found || extraKeys.length || !rawKeys(entry).includes(key)) {
        const otherKeys = found && !extraKeys.length ? rawKeys(entry).filter((k) => typeof k === 'string') : extraKeys;
        fields.key = [key, ...otherKeys];
    }
    if (!found) Object.assign(fields, { excludeRecursion: true, preventRecursion: true });
    if (comment) fields.comment = comment.trim();
    if (disable !== undefined) fields.disable = disable;
    if (!found || syncPlacement) {
        Object.assign(fields, { position, order });
        if (position === 4 || syncPlacement) fields.depth = depth;
        if (syncPlacement) fields.role = 0;
    }
    const clearCharacterFilter = normalizeActivation && constant && syncPlacement;
    if (clearCharacterFilter) {
        Object.assign(fields, {
            keysecondary: [],
            selective: false,
            triggers: [],
            excludeRecursion: false,
            delayUntilRecursion: 0,
            probability: 100,
            useProbability: false,
            vectorized: false,
            group: '',
            groupOverride: false,
            ignoreBudget: true,
            matchPersonaDescription: false,
            matchCharacterDescription: false,
            matchCharacterPersonality: false,
            matchCharacterDepthPrompt: false,
            matchScenario: false,
            matchCreatorNotes: false,
            sticky: null,
            cooldown: null,
            delay: null,
        });
    }
    Object.assign(entry, fields);
    if (clearCharacterFilter) delete entry.characterFilter;
    for (const [field, value] of Object.entries(fields)) {
        const originalKey = host.originalWIDataKeyMap[field];
        if (originalKey) host.setWIOriginalDataValue(data, entry.uid, originalKey, value);
    }
    if (Object.hasOwn(fields, 'useProbability')) {
        host.setWIOriginalDataValue(data, entry.uid, 'extensions.useProbability', fields.useProbability);
    }
    if (clearCharacterFilter && Array.isArray(data.originalData?.entries)) {
        const source = data.originalData.entries.find((item) => item.uid === entry.uid);
        if (source) delete source.character_filter;
    }
    if (disable !== undefined) host.setWIOriginalDataValue(data, entry.uid, 'enabled', !disable);

    // Refresh from disk before merge; the endpoint has no compare-and-swap, so external writes
    // racing between this read and the whole-book PUT can still be lost.
    // ST's saveWorldInfo updates its cache before saving and does not check the HTTP status.
    // Read back from the server before updating the cache or announcing success.
    let saved;
    try {
        const result = await post('worldinfo/edit', { name, data });
        if (result?.ok !== true) throw new Error('worldinfo/edit did not acknowledge save');
        saved = await post('worldinfo/get', { name });
        const stored = saved?.entries?.[entry.uid];
        for (const [field, value] of Object.entries(fields)) {
            const actual = stored?.[field];
            const matches = Array.isArray(value)
                ? Array.isArray(actual) && value.length === actual.length && value.every((item, i) => item === actual[i])
                : value && typeof value === 'object'
                    ? JSON.stringify(actual) === JSON.stringify(value)
                : actual === value;
            if (!matches) throw new Error(`saved entry verification failed: ${field}`);
        }
        if (clearCharacterFilter) {
            const filter = stored?.characterFilter;
            const names = Array.isArray(filter?.names) ? filter.names : [];
            const tags = Array.isArray(filter?.tags) ? filter.tags : [];
            if (names.length || tags.length || filter?.isExclude === true) {
                throw new Error('saved entry verification failed: characterFilter');
            }
            const source = saved?.originalData?.entries?.find((item) => item.uid === entry.uid);
            if (source && Object.hasOwn(source, 'character_filter')) {
                throw new Error('saved entry verification failed: originalData.character_filter');
            }
        }
    } catch (e) {
        host.worldInfoCache.delete(name);
        throw e;
    }
    host.worldInfoCache.set(name, saved);

    if (createBook) {
        await origin.updateWorldInfoList();
        guardBook();
        if (!host.world_names?.includes(name)) throw new Error('new world book missing from list');
        const metadataKey = host.METADATA_KEY;
        const guardBinding = () => {
            guard();
            if (metadata[metadataKey] !== name) throw new Error('chat world book changed');
        };
        metadata[metadataKey] = name;
        try {
            await origin.saveMetadata();
            const storedChat = origin.groupId
                ? await post('chats/group/get', { id: origin.chatId }, guardBinding)
                : await post('chats/get', { avatar_url: origin.characters[origin.characterId].avatar, file_name: origin.chatId }, guardBinding);
            if (storedChat?.[0]?.chat_metadata?.[metadataKey] !== name) throw new Error('chat world book binding was not saved');
        } catch (e) {
            if (metadata[metadataKey] === name) {
                if (binding === undefined) delete metadata[metadataKey];
                else metadata[metadataKey] = binding;
            }
            throw e;
        }
        document.querySelector('.chat_lorebook_button')?.classList.add('world_set');
    }

    try {
        await origin.eventSource?.emit(origin.eventTypes.WORLDINFO_UPDATED, name, saved);
        guard();
        origin.reloadWorldInfoEditor?.(name);
    } catch (e) {
        warn(`world book editor refresh failed: ${e.message}`);
    }
    guard();
    if (metadata && metadata[host.METADATA_KEY] !== name) throw new Error('chat world book changed');
    return { book: name, uid: entry.uid, created: !found };
}

/** Chỉ khôi phục nội dung mục (dùng cho hoàn tác ảnh chụp): không đụng đến key/vị trí/trạng thái và các trường khác */
export async function writeEntryContent(book, key, content) {
    if (!book || !key) throw new Error('chat book or entry key missing');
    const found = await findEntry(book, key);
    if (!found) throw new Error(`Không tìm thấy mục đầu ra: ${key}`);
    const contentVar = `_ruby_restore_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
    await st(`/setvar key=${contentVar} ${q(String(content ?? ''))}`);
    await st(`/getvar ${contentVar} | /setentryfield file=${q(book)} uid=${found.uid} field=content`);
    log(`entry content restored: ${key} (uid ${found.uid})`);
}

export async function persistBook(bookName) {
    const c = ctx();
    if (!bookName || typeof c?.loadWorldInfo !== 'function' || typeof c?.saveWorldInfo !== 'function') {
        if (typeof c?.saveChat === 'function') {
            try { await c.saveChat(); } catch (e) { warn(`saveChat fallback failed: ${e.message}`); }
        }
        return;
    }
    try {
        const worldData = await c.loadWorldInfo(bookName);
        await c.saveWorldInfo(bookName, worldData, true);
        log(`world book persisted: ${bookName}`);
    } catch (e) {
        warn(`saveWorldInfo failed: ${e.message}`);
        if (typeof c?.saveChat === 'function') {
            try { await c.saveChat(); } catch (e2) { warn(`saveChat fallback failed: ${e2.message}`); }
        }
    }
}

export function extractEntryKeywords(entry) {
    const out = [];
    const pushKeywords = (v) => {
        if (!v) return;
        if (Array.isArray(v)) {
            v.forEach(pushKeywords);
            return;
        }
        const s = String(v).trim();
        if (!s) return;
        s.split(',').map((x) => x.trim()).filter(Boolean).forEach((k) => out.push(k));
    };
    pushKeywords(entry?.key);
    pushKeywords(entry?.keys);
    return [...new Set(out)];
}

export async function scanBookKeys(bookName) {
    const c = ctx();
    if (!bookName || typeof c?.loadWorldInfo !== 'function') throw new Error('world info API unavailable');
    const worldData = await c.loadWorldInfo(bookName);
    const entries = Object.values(worldData?.entries || {});
    const allKeys = [];
    for (const entry of entries) {
        for (const key of extractEntryKeywords(entry)) {
            allKeys.push(key);
        }
    }
    return [...new Set(allKeys)].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
}

/**
 * Chỉnh bị nhóm mục hai phiên bản (cho lệnh /ruby preset, hiện thực hóa HTML chọn mở màn ở frontend).
 *
 * Quy ước: tên mục song sinh kết thúc bằng "老马版" (ví dụ 沛霖老马版), tên mục bản gốc là tên đã bỏ hậu tố (沛霖).
 * - activeSuffix = '老马版': bật nhóm song sinh, tắt nhóm bản gốc
 * - activeSuffix = '小马版': bật nhóm bản gốc, tắt nhóm song sinh
 * - Các mục dùng chung không thuộc bên nào giữ nguyên không đụng tới
 *
 * Lấy uid thực trực tiếp qua loadWorldInfo rồi ghi disable bằng /setentryfield — không quét mù uid,
 * không kích hoạt cảnh báo toastr của máy chủ đối với uid không hợp lệ. Trả về thống kê {laoCount, changedLao, changedXiao}.
 */
export async function setVersionEntryGroups(bookName, activeSuffix) {
    const suffix = String(activeSuffix || '').trim();
    if (suffix !== '老马版' && suffix !== '小马版') {
        throw new Error(`unknown version suffix: ${activeSuffix}`);
    }
    if (!bookName) throw new Error('world book name missing');
    const data = await loadBookData(bookName);
    if (!data?.entries || typeof data.entries !== 'object') {
        throw new Error(`world book not found: ${bookName}`);
    }

    const wantLao = suffix === '老马版';
    const byUid = new Map();
    const laoBases = new Set();
    const groups = [];
    for (const [uidRaw, entry] of Object.entries(data.entries)) {
        const uid = parseInt(uidRaw, 10);
        byUid.set(uid, entry);
        const comment = String(entry?.comment ?? '').trim();
        if (comment.endsWith('老马版')) {
            laoBases.add(comment.slice(0, -3));
            groups.push({ uid, group: 'lao' });
        } else {
            groups.push({ uid, comment });
        }
    }
    for (const g of groups) {
        if (g.group === undefined) {
            g.group = laoBases.has(g.comment) ? 'xiao' : 'shared';
        }
    }

    let changedLao = 0;
    let changedXiao = 0;
    for (const g of groups) {
        if (g.group === 'shared' || isNaN(g.uid)) continue;
        const targetDisabled = (g.group === 'lao') !== wantLao ? 1 : 0;
        const entry = byUid.get(g.uid);
        const currentDisabled = !!entry?.disable;
        if (currentDisabled === !!targetDisabled) continue;
        await st(`/setentryfield file=${q(bookName)} uid=${g.uid} field=disable ${targetDisabled}`);
        if (g.group === 'lao') changedLao++;
        else changedXiao++;
    }
    await persistBook(bookName);
    return { laoCount: laoBases.size, changedLao, changedXiao };
}
