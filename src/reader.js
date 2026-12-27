import { ctx, log } from './env.js';
import { resolveConfig } from './config.js';

const BOOKMARK_NS = 'RubyAnalyzer';
export const MAX_READ_FLOORS = 20;
export const MAX_INPUT_CHARS = 200000;

/**
 * Bóc điểm neo bảo vệ định dạng (<thẻ> trước/sau chính văn): điểm neo được ghi trong chính văn (xem engine.syncFormatMark),
 * đường dẫn đọc bóc thống nhất tại đây — lời nhắc phân tích, chính văn đạo diễn không bị điểm neo làm nhiễu (việc bóc với AI do regex promptOnly của thẻ phụ trách).
 * Sau khi bóc sẽ thu gọn biên (cùng quy tắc engine): xóa dòng trống đầu/cuối do gỡ điểm neo để lại, gom các dòng trống liên tiếp thừa ở giữa thành dòng trống đoạn.
 */
function stripFormatMarks(text) {
    let out = String(text || '');
    try {
        const marks = resolveConfig().data?.formatMarks;
        if (Array.isArray(marks)) {
            for (const m of marks) {
                if (m?.tag) out = out.split(`<${m.tag}>`).join('');
            }
            out = out
                .replace(/^[ \t]*(?:\r?\n)+/, '')
                .replace(/(?:\r?\n)+[ \t]*$/, '')
                .replace(/\n{3,}/g, '\n\n');
        }
    } catch { /* Khi cấu hình không khả dụng thì trả về nguyên trạng */ }
    return out;
}

// Giới hạn ký tự toàn cục: mặc định 200.000; sau khi người chơi tick "Không giới hạn ký tự" trên bảng, engine truyền Infinity (không bao giờ cắt ngắn)
export function capText(text, limit = MAX_INPUT_CHARS) {
    const s = String(text || '');
    if (s.length <= limit) return { text: s, truncated: 0 };
    return { text: s.slice(0, limit), truncated: s.length - limit };
}

export function isSystemHiddenMsg(m) {
    if (!m) return false;
    if (!m.is_system) return false;
    if (m.is_user) return false;
    return !!(m.name && m.mes && String(m.mes).trim().length > 0);
}

export function isAiReplyMsg(m) {
    if (!m) return false;
    if (m.extra?.ruby_agent) return false;
    if (m.is_user) return false;
    if (!m.is_system) return true;
    return isSystemHiddenMsg(m);
}

export function isUserMsg(m) {
    if (m?.extra?.ruby_agent) return false;
    if (!m) return false;
    return !!m.is_user;
}

export function isReadableMsg(m) {
    return isAiReplyMsg(m) || isUserMsg(m);
}

export function countAiReplies(chatArr) {
    let n = 0;
    for (const m of chatArr || []) {
        if (isAiReplyMsg(m)) n++;
    }
    return n;
}

export function findAiReplyIndexByOrdinal(chatArr, ord) {
    let n = 0;
    for (let i = 0; i < (chatArr || []).length; i++) {
        if (isAiReplyMsg(chatArr[i])) {
            if (++n === ord) return i;
        }
    }
    return -1;
}

export function extractContent(mes, customTags = []) {
    if (!mes) return '';
    const defaultTags = ['content', 'maintext', 'text', 'body', 'message'];
    const contentTags = ['game', ...customTags, ...defaultTags];
    for (const tag of contentTags) {
        const escaped = String(tag).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(`<${escaped}(?=[\\s>])[^>]*>([\\s\\S]*?)<\\/${escaped}\\s*>`, 'i');
        const match = String(mes).match(regex);
        if (match) return stripFormatMarks(match[1].trim());
    }
    return stripFormatMarks(mes);
}

export function cleanText(text) {
    if (!text) return '';
    let s = String(text);
    const blockTags = ['statusblock', 'options', 'other', 'thinking'];
    for (const tag of blockTags) {
        const re = new RegExp(`<\\s*${tag}\\b[\\s\\S]*?<\\s*\\/\\s*${tag}\\s*>`, 'ig');
        s = s.replace(re, '');
    }
    s = s.replace(/<!--[\s\S]*?-->/g, '');
    return s.trim();
}

function bookmarkStore() {
    const c = ctx();
    const meta = c?.chatMetadata;
    if (!meta) return null;
    meta.extensions ||= {};
    meta.extensions[BOOKMARK_NS] ||= {};
    meta.extensions[BOOKMARK_NS].lastReadFloor ||= {};
    return meta.extensions[BOOKMARK_NS].lastReadFloor;
}

export function getBookmark(taskKey) {
    const store = bookmarkStore();
    if (!store) return 0;
    const v = Number(store[taskKey]);
    return Number.isFinite(v) && v > 0 ? v : 0;
}

export function saveBookmark(taskKey, ordinal) {
    const store = bookmarkStore();
    if (!store || !Number.isFinite(ordinal) || ordinal <= 0) return;
    store[taskKey] = ordinal;
    const c = ctx();
    if (typeof c?.saveMetadataDebounced === 'function') {
        c.saveMetadataDebounced();
    }
}

export function resetBookmark(taskKey) {
    const store = bookmarkStore();
    if (store) delete store[taskKey];
}

// ---------- Ảnh chụp đầu ra phân tích ----------
// Trước mỗi lần tác vụ phân tích ghi vào mục đầu ra, lưu nội dung hiện tại của mục (= kết quả phân tích lần trước) vào metadata trò chuyện;
// khi phân tích lỗi ghi đè mất kết quả tốt, người chơi có thể khôi phục một chạm từ giao diện người chơi.

function snapshotStore() {
    const c = ctx();
    const meta = c?.chatMetadata;
    if (!meta) return null;
    meta.extensions ||= {};
    meta.extensions[BOOKMARK_NS] ||= {};
    return meta.extensions[BOOKMARK_NS];
}

/** Ảnh chụp đầu ra trước lần ghi phân tích gần nhất: { outputKey, taskName, content, at } hoặc null */
export function getLastOutputSnapshot() {
    const store = snapshotStore();
    const rec = store?.lastOutputSnapshot;
    if (!rec || !String(rec.outputKey || '') || typeof rec.content !== 'string') return null;
    return {
        outputKey: String(rec.outputKey),
        taskName: String(rec.taskName || rec.outputKey),
        content: String(rec.content),
        at: Number(rec.at) || 0,
    };
}

export function saveLastOutputSnapshot(record) {
    const store = snapshotStore();
    if (!store || !record?.outputKey || typeof record.content !== 'string') return;
    store.lastOutputSnapshot = {
        outputKey: String(record.outputKey),
        taskName: String(record.taskName || record.outputKey),
        content: record.content,
        at: Date.now(),
    };
    const c = ctx();
    if (typeof c?.saveMetadataDebounced === 'function') {
        c.saveMetadataDebounced();
    }
}

/**
 * Đồng bộ lại dấu trang sau khi xóa tin nhắn: deletedOldOrdinals là số thứ tự tầng AI trước khi xóa của các tin nhắn bị xóa.
 * Xóa làm số thứ tự các tầng sau dịch chuyển lên trước, dấu trang phải trừ đi số tầng bị xóa nằm trước (hoặc bằng) vị trí dấu trang,
 * nếu không nội dung chưa đọc sau dấu trang sẽ vượt qua dấu trang và bị bỏ sót vĩnh viễn, xóa nhiều làm dấu trang vượt biên, tác vụ kẹt vĩnh viễn.
 * Trả về danh sách mô tả các dấu trang thay đổi (dùng cho nhật ký).
 */
export function resyncBookmarksAfterDeletion(deletedOldOrdinals, currentAiCount) {
    const store = bookmarkStore();
    if (!store || deletedOldOrdinals.length === 0) return [];
    const changed = [];
    for (const [taskKey, raw] of Object.entries(store)) {
        const b = Number(raw);
        if (!Number.isFinite(b) || b <= 0) continue;
        let next = b - deletedOldOrdinals.filter((d) => d <= b).length;
        let note = '';
        if (next > currentAiCount) {
            next = 0;
            note = ' (out of range, reset to rescan)';
        }
        if (next !== b) {
            store[taskKey] = next;
            changed.push(`${taskKey} ${b}→${next}${note}`);
        }
    }
    if (changed.length > 0) {
        const c = ctx();
        if (typeof c?.saveMetadataDebounced === 'function') c.saveMetadataDebounced();
    }
    return changed;
}

export function incrementalRead(taskKey, customTags = [], options = {}) {
    const c = ctx();
    const liveChat = c?.chat || [];
    const charName = c?.name2 || c?.characters?.[c?.characterId]?.name || 'Nhân vật';
    const totalOrd = countAiReplies(liveChat);
    if (totalOrd <= 0) return { text: '', startFloor: 0, endFloor: 0, count: 0 };

    // Bỏ qua tầng mới nhất: không đọc và không đếm phản hồi AI mới nhất (cùng tin nhắn người dùng sau đó) —
    // tránh tầng bị cắt cụt/lỗi vẫn bị tính vào dấu trang, chờ lần phân tích sau đọc gộp
    const endOrd = options.ignoreLatest ? totalOrd - 1 : totalOrd;
    if (endOrd <= 0) return { text: '', startFloor: 0, endFloor: 0, count: 0 };

    const bookmark = getBookmark(taskKey);
    // Khi bật cổng tóm tắt sẽ bỏ giới hạn cửa sổ 20 tầng: các tầng đầu trong cửa sổ sẽ được thay bằng tóm tắt, chi phí token thực tế rất nhỏ
    const startFloor = (options.noWindowLimit && bookmark > 0)
        ? bookmark + 1
        : Math.max(
            bookmark > 0 ? bookmark + 1 : 1,
            endOrd - MAX_READ_FLOORS + 1,
        );
    if (startFloor > endOrd) {
        return { text: '', startFloor, endFloor: endOrd, count: 0 };
    }

    const startIdx = startFloor > 1
        ? findAiReplyIndexByOrdinal(liveChat, startFloor - 1) + 1
        : 0;
    // Khi bỏ qua tầng mới nhất chỉ đọc tới phản hồi AI endOrd (loại bỏ cả tin nhắn người dùng phía sau thuộc tầng kế tiếp)
    const endIdx = options.ignoreLatest
        ? findAiReplyIndexByOrdinal(liveChat, endOrd)
        : liveChat.length - 1;

    const lines = [];
    for (let i = startIdx; i <= endIdx; i++) {
        const m = liveChat[i];
        if (!isReadableMsg(m)) continue;
        const role = isUserMsg(m) ? '{{user}}' : (m.name || charName);
        let text = extractContent(m.mes || '', customTags);
        text = cleanText(text);
        // Đọc tập trung (skim): mỗi tầng chỉ giữ head chữ đầu + tail chữ cuối — lập lịch đạo diễn không cần toàn văn, các tham khảo khác giữ nguyên
        if (options.skim && Number.isFinite(options.skim.head) && options.skim.head >= 0 && text.length > (options.skim.head || 0) + (options.skim.tail || 0)) {
            const headPart = text.slice(0, options.skim.head);
            const tailPart = (options.skim.tail || 0) > 0 ? `…${text.slice(-options.skim.tail)}` : '…';
            text = `${headPart}${tailPart}`;
        }
        if (text) lines.push(`【${role}】${text}`);
    }
    return {
        text: lines.join('\n\n'),
        startFloor,
        endFloor: endOrd,
        count: endOrd - startFloor + 1,
    };
}

/** Đọc chính văn gốc trong khoảng số thứ tự tầng [fromOrdinal, toOrdinal] (cùng định dạng với đọc tăng tiến) */
export function readFloorsRange(fromOrdinal, toOrdinal, customTags = []) {
    const c = ctx();
    const liveChat = c?.chat || [];
    const charName = c?.name2 || c?.characters?.[c?.characterId]?.name || 'Nhân vật';
    if (!Number.isFinite(fromOrdinal) || !Number.isFinite(toOrdinal) || fromOrdinal > toOrdinal || fromOrdinal < 1) {
        return { text: '', count: 0 };
    }
    const startIdx = fromOrdinal > 1
        ? findAiReplyIndexByOrdinal(liveChat, fromOrdinal - 1) + 1
        : 0;
    const lines = [];
    let ord = fromOrdinal - 1;
    for (let i = startIdx; i < liveChat.length; i++) {
        const m = liveChat[i];
        if (isAiReplyMsg(m)) ord++;
        if (ord > toOrdinal) break;
        if (!isReadableMsg(m)) continue;
        const role = isUserMsg(m) ? '{{user}}' : (m.name || charName);
        let text = extractContent(m.mes || '', customTags);
        text = cleanText(text);
        if (text) lines.push(`【${role}】${text}`);
    }
    return { text: lines.join('\n\n'), count: toOrdinal - fromOrdinal + 1 };
}

/** Chỉ số mảng tin nhắn → số thứ tự tầng phản hồi AI (dùng quy đổi ranh giới Tiểu Bạch x) */
export function ordinalForIndex(chatArr, idx) {
    if (!Number.isFinite(idx) || idx < 0) return 0;
    let n = 0;
    for (let i = 0; i <= Math.min(idx, (chatArr || []).length - 1); i++) {
        if (isAiReplyMsg(chatArr[i])) n++;
    }
    return n;
}

// ---------- Cổng tóm tắt Tiểu Bạch x (LittleWhiteBox) ----------
// Chỉ đọc chat_metadata.extensions.LittleWhiteBox.storySummary, không import module Tiểu Bạch x, không phụ thuộc.

export function getLittleWhiteBoxSummary() {
    const c = ctx();
    const store = c?.chatMetadata?.extensions?.LittleWhiteBox?.storySummary;
    if (!store || !store.json) return null;
    const boundary = Number(store.lastSummarizedMesId);
    if (!Number.isFinite(boundary) || boundary < 0) return null;
    const json = store.json;
    const facts = (Array.isArray(json.facts) ? json.facts : []).filter((f) => f && !f.retracted);
    const events = Array.isArray(json.events) ? json.events : [];
    if (facts.length === 0 && events.length === 0) return null;
    const chars = (json.characters?.main || []).map((m) => (typeof m === 'string' ? m : m?.name)).filter(Boolean);
    const arcs = Array.isArray(json.arcs) ? json.arcs : [];
    return { boundary, facts, events, characters: chars, arcs };
}

/** Render bản tóm tắt có cấu trúc của Tiểu Bạch x thành văn bản gọn để phân tích */
export function renderLittleWhiteBoxSummary(s) {
    if (!s) return '';
    const lines = [];

    if (s.characters.length > 0) {
        lines.push(`Nhân vật chính: ${s.characters.join(', ')}`);
    }

    if (s.arcs.length > 0) {
        lines.push('Giai đoạn cốt truyện:');
        for (const arc of s.arcs.slice(0, 12)) {
            const name = arc?.name || arc?.title || arc?.label || '';
            const desc = arc?.description || arc?.summary || arc?.progress || '';
            if (name || desc) lines.push(`  - ${name}${desc ? `: ${desc}` : ''}`);
        }
    }

    if (s.events.length > 0) {
        lines.push('Sự kiện chính:');
        for (const ev of s.events.slice(0, 40)) {
            const people = Array.isArray(ev?.participants) && ev.participants.length > 0 ? `[${ev.participants.join('/')}] ` : '';
            const summary = String(ev?.summary || '').trim();
            const moments = Array.isArray(ev?.moments) ? ev.moments.map((m) => String(m?.text || '').trim()).filter(Boolean) : [];
            if (!summary && moments.length === 0) continue;
            if (summary) lines.push(`  - ${people}${summary}`);
            for (const mo of moments.slice(0, 4)) lines.push(`    · Diễn biến: ${mo}`);
        }
    }

    if (s.facts.length > 0) {
        // Nhóm theo s (chủ thể): Tên nhân vật → Vị ngữ: Tân ngữ
        const bySubject = new Map();
        for (const f of s.facts) {
            const subj = String(f?.s || '').trim() || 'Không rõ';
            if (!bySubject.has(subj)) bySubject.set(subj, []);
            const p = String(f?.p || '').trim();
            const o = String(f?.o || '').trim();
            if (p || o) bySubject.get(subj).push(`${p ? `${p}: ` : ''}${o}`);
        }
        lines.push('Dữ kiện trạng thái nhân vật:');
        for (const [subj, items] of bySubject) {
            lines.push(`  ${subj}:`);
            for (const item of items.slice(0, 15)) lines.push(`    - ${item}`);
        }
    }

    return lines.join('\n');
}

// ---------- Cổng tóm tắt Long Huyết Huyền Hoàng · Cơ sở dữ liệu (shujuku) ----------
// Plugin cơ sở dữ liệu (Long Huyết Huyền Hoàng · Cơ sở dữ liệu) gắn ảnh chụp bảng lên tin nhắn chat (trường TavernDB_ACU_*) và ghi dữ liệu
// dễ đọc vào mục sổ thế giới. Tên mục thay đổi theo template/phiên bản (khớp shujuku 1.3.x):
//  - Bảng cố định template cũ: 总结条目N / 小总结条目N (tương thích bản cũ) / 重要人物条目N / TavernDB-ACU-OutlineTable;
//    tiêu đề cột ghi lần lượt trong TavernDB-ACU-MemoryStart (bảng tóm tắt) và TavernDB-ACU-PersonsHeader (bảng nhân vật),
//    ảnh chụp bảng chuẩn ghi toàn phần vào TavernDB-ACU-ReadableDataTable.
//  - Template mặc định 1.3.x: bảng qua "xuất tùy chỉnh" được tách thành TavernDB-ACU-CustomExport-{TênMục}-表头 /
//    -包裹-上 / -包裹-下 / -{SốDòng}, xuất toàn bảng và chỉ mục phụ là TavernDB-ACU-CustomExport-{TênMục}[-索引];
//    template mặc định xuất "Biên bản" (ghi theo từng lượt) và "Bảng nhân vật quan trọng", không còn tạo mục 总结条目/剧情大纲.
// Chỉ khớp các mục mặc định (không có tiền tố cách ly ACU-[code]-, không có tiền tố 外部导入-): nhóm cách ly là tính năng nâng cao của plugin,
// RUBY không biết mã cách ly đang bật, gộp vào sẽ gây lẫn dữ liệu nhóm. RUBY chỉ đọc, không phụ thuộc.

const SHUJUKU_SUMMARY_RE = /^总结条目(\d+)$/;
const SHUJUKU_SMALL_SUMMARY_RE = /^小总结条目(\d+)$/;
const SHUJUKU_PERSON_RE = /^重要人物条目(\d+)$/;
const SHUJUKU_OUTLINE_RE = /^TavernDB-ACU-OutlineTable$/;
const SHUJUKU_READABLE_RE = /^TavernDB-ACU-ReadableDataTable$/;
const SHUJUKU_PERSONS_HEADER_RE = /^TavernDB-ACU-PersonsHeader$/;
const SHUJUKU_MEMORY_START_RE = /^TavernDB-ACU-MemoryStart$/;
const SHUJUKU_CUSTOM_EXPORT_RE = /^TavernDB-ACU-CustomExport-(.+)$/;
const SHUJUKU_ROW_TAIL_RE = /-(\d+)$/;
const SHUJUKU_ISOLATION_RE = /^ACU-\[[^\]]+\]-/;
const SHUJUKU_IMPORT_PREFIX = '外部导入-';
// Mục bọc thuần / nhắc nhở: không mang thông tin cho phân tích, không đưa vào (MemoryStart/PersonsHeader chỉ dùng trích tiêu đề cột)
const SHUJUKU_SKIP_COMMENTS = new Set([
    'TavernDB-ACU-WrapperStart',
    'TavernDB-ACU-WrapperEnd',
    'TavernDB-ACU-MemoryEnd',
    'TavernDB-ACU-ImportantPersonsIndex',
]);
const SHUJUKU_MAX_TOTAL_CHARS = 60000;

/** Chỉ số tin nhắn cuối cùng cơ sở dữ liệu đã xử lý (tin nhắn xuất hiện trường TavernDB_ACU_* là đã được xử lý) */
export function getShujukuBoundary() {
    const c = ctx();
    const chat = c?.chat || [];
    for (let i = chat.length - 1; i >= 0; i--) {
        const m = chat[i];
        if (m && typeof m === 'object' && Object.keys(m).some((k) => k.startsWith('TavernDB_ACU_'))) {
            return i;
        }
    }
    return -1;
}

/** Trích dòng tiêu đề bảng markdown từ nội dung mục (dòng | ô | đầu tiên đứng ngay trước dòng phân cách) */
function shujukuExtractHeaderLine(content) {
    const lines = String(content || '').split('\n');
    for (let i = 0; i < lines.length - 1; i++) {
        const line = lines[i].trim();
        if (/^\|.+\|$/.test(line) && /^\|[\s:|-]+$/.test(lines[i + 1].trim())) return line;
    }
    return '';
}

/**
 * Đọc các mục dễ đọc trong sổ thế giới của Long Huyết Huyền Hoàng · Cơ sở dữ liệu và lắp ráp văn bản tóm tắt.
 * @param {string[]} books Danh sách tên sổ thế giới (sổ thế giới nhân vật + sổ thế giới trò chuyện)
 * @returns {Promise<{boundary: number, text: string}|null>} Trả về null khi không có tin nhắn đã xử lý hoặc không có mục
 */
export async function getShujukuSummary(books) {
    const boundary = getShujukuBoundary();
    if (boundary < 0) return null;

    const c = ctx();
    const booksToScan = (Array.isArray(books) ? books : []).filter(Boolean);
    const summaryRows = []; // 总结条目N: { idx, content }
    const smallSummaryRows = []; // 小总结条目N (tương thích bản cũ): { idx, content }
    const personRows = []; // 重要人物条目N: { idx, content }
    const exportGroups = new Map(); // Xuất tùy chỉnh: TênMục -> { header, wrapperHeader, rows: [{idx, content}], wholes: [content] }
    let outline = '';
    let readableData = '';
    let personsHeader = '';
    let memoryStart = '';

    for (const bookName of booksToScan) {
        let data = null;
        try {
            data = await c?.loadWorldInfo?.(bookName);
        } catch { /* book unreadable */ }
        if (!data?.entries) continue;
        for (const e of Object.values(data.entries)) {
            const comment = String(e?.comment || '').trim();
            if (!comment) continue;
            // Nhóm cách ly (tiền tố ACU-[code]-) và đợt nhập ngoài không thuộc góc nhìn dữ liệu mặc định, bỏ qua để tránh lẫn nhóm
            if (SHUJUKU_ISOLATION_RE.test(comment) || comment.startsWith(SHUJUKU_IMPORT_PREFIX)) continue;
            let m = comment.match(SHUJUKU_SUMMARY_RE);
            if (m) {
                const content = String(e.content || '').trim();
                if (content) summaryRows.push({ idx: parseInt(m[1], 10), content });
                continue;
            }
            m = comment.match(SHUJUKU_SMALL_SUMMARY_RE);
            if (m) {
                const content = String(e.content || '').trim();
                if (content) smallSummaryRows.push({ idx: parseInt(m[1], 10), content });
                continue;
            }
            m = comment.match(SHUJUKU_PERSON_RE);
            if (m) {
                const content = String(e.content || '').trim();
                if (content) personRows.push({ idx: parseInt(m[1], 10), content });
                continue;
            }
            if (SHUJUKU_OUTLINE_RE.test(comment)) {
                outline = String(e.content || '').trim();
                continue;
            }
            if (SHUJUKU_READABLE_RE.test(comment)) {
                readableData = String(e.content || '').trim();
                continue;
            }
            if (SHUJUKU_PERSONS_HEADER_RE.test(comment)) {
                personsHeader = String(e.content || '').trim();
                continue;
            }
            if (SHUJUKU_MEMORY_START_RE.test(comment)) {
                memoryStart = String(e.content || '').trim();
                continue;
            }
            if (SHUJUKU_SKIP_COMMENTS.has(comment)) continue;
            m = comment.match(SHUJUKU_CUSTOM_EXPORT_RE);
            if (m) {
                const rest = m[1];
                let base = rest;
                let kind = 'whole';
                let idx = 0;
                if (rest.endsWith('-表头')) {
                    base = rest.slice(0, -3);
                    kind = 'header';
                } else if (rest.endsWith('-包裹-上')) {
                    base = rest.slice(0, -5);
                    kind = 'wrapperBefore';
                } else if (rest.endsWith('-包裹-下')) {
                    continue; // Văn bản bọc kết thúc thuần, không mang thông tin
                } else {
                    const rm = rest.match(SHUJUKU_ROW_TAIL_RE);
                    if (rm) {
                        base = rest.slice(0, -rm[0].length);
                        kind = 'row';
                        idx = parseInt(rm[1], 10);
                    }
                }
                let group = exportGroups.get(base);
                if (!group) {
                    group = { header: '', wrapperHeader: '', rows: [], wholes: [] };
                    exportGroups.set(base, group);
                }
                const content = String(e.content || '').trim();
                if (kind === 'header') group.header ||= content;
                else if (kind === 'wrapperBefore') group.wrapperHeader ||= content;
                else if (kind === 'row') {
                    if (content) group.rows.push({ idx, content });
                } else if (content) group.wholes.push(content);
            }
            // Các mục TavernDB-ACU-* chưa rõ khác không đưa vào: plugin sẽ ghi mục bọc/nhắc nhở, tránh lẫn nhiễu lời nhắc vào tư liệu phân tích
        }
    }

    // Dòng tóm tắt: không gian đánh số mục mới/cũ có thể trùng nhau, ưu tiên dùng "总结条目" hiện hành, không có mới lùi về "小总结条目" cũ
    const activeSummaryRows = summaryRows.length > 0 ? summaryRows : smallSummaryRows;
    if (activeSummaryRows.length === 0 && personRows.length === 0 && exportGroups.size === 0 && !outline && !readableData) {
        return null;
    }

    const byIdx = (a, b) => a.idx - b.idx;
    activeSummaryRows.sort(byIdx);
    personRows.sort(byIdx);
    for (const group of exportGroups.values()) group.rows.sort(byIdx);

    const assemble = () => {
        const sections = [];
        const push = (title, lines) => {
            const body = lines.filter(Boolean).join('\n').trim();
            if (body) sections.push(`【${title}】\n${body}`);
        };
        if (outline) push('Long Huyết Huyền Hoàng · Cơ sở dữ liệu · Đại cương cốt truyện', [outline]);
        if (activeSummaryRows.length > 0) {
            push('Long Huyết Huyền Hoàng · Cơ sở dữ liệu · Bảng tóm tắt', [shujukuExtractHeaderLine(memoryStart), ...activeSummaryRows.map((r) => r.content)]);
        }
        if (personRows.length > 0) {
            push('Long Huyết Huyền Hoàng · Cơ sở dữ liệu · Nhân vật quan trọng', [shujukuExtractHeaderLine(personsHeader), ...personRows.map((r) => r.content)]);
        }
        for (const [name, group] of exportGroups) {
            if (group.rows.length > 0) {
                const header = shujukuExtractHeaderLine(group.header) || shujukuExtractHeaderLine(group.wrapperHeader);
                push(`Long Huyết Huyền Hoàng · Cơ sở dữ liệu · ${name}`, [header, ...group.rows.map((r) => r.content)]);
            }
            for (const w of group.wholes) push(`Long Huyết Huyền Hoàng · Cơ sở dữ liệu · ${name}`, [w]);
        }
        if (readableData) push('Long Huyết Huyền Hoàng · Cơ sở dữ liệu · Bảng dữ liệu hiện tại', [readableData]);
        return sections;
    };

    // Chống phình to: dòng tóm tắt/biên bản tăng tuyến tính theo số tầng chat, khi vượt giới hạn sẽ bỏ dần từ dòng cũ nhất của nhóm dòng chiếm dung lượng lớn nhất,
    // giữ lại nội dung mới nhất (cùng chiến lược với cổng Yuzuki: hy sinh bản ghi cũ nhất để giữ cốt truyện và trạng thái hiện tại)
    const pools = [activeSummaryRows, ...[...exportGroups.values()].map((g) => g.rows), personRows]
        .filter((p) => p.length > 0);
    const poolChars = (pool) => pool.reduce((s, r) => s + r.content.length + 1, 0);
    let sections = assemble();
    let total = sections.reduce((s, sec) => s + sec.length + 2, 0);
    while (total > SHUJUKU_MAX_TOTAL_CHARS) {
        let best = null;
        let bestLen = 0;
        for (const pool of pools) {
            if (pool.length === 0) continue;
            const len = poolChars(pool);
            if (len > bestLen) { bestLen = len; best = pool; }
        }
        if (!best) break;
        const excess = total - SHUJUKU_MAX_TOTAL_CHARS;
        const avg = Math.max(1, Math.ceil(bestLen / best.length));
        best.splice(0, Math.min(best.length, Math.max(1, Math.ceil(excess / avg))));
        sections = assemble();
        total = sections.reduce((s, sec) => s + sec.length + 2, 0);
    }

    if (sections.length === 0) return null;
    return { boundary, text: sections.join('\n\n') };
}

// ---------- Cổng tóm tắt Bảng ký ức Yuzuki (yuzuki-Memory) ----------
// Chỉ đọc bảng memory_summary (tóm tắt ký ức) trong chat_metadata.yuzukiMemory, không import module Yuzuki, không phụ thuộc.
// Bản ghi tóm tắt phủ khoảng chỉ số tin nhắn chat (bắt đầu từ 0, gồm cả tầng người dùng): máy đọc meta.yzmMemoryTask.range (end là khoảng mở),
// số tầng dạng văn bản là khoảng đóng 'start-end' (nhiều đoạn cách bằng xuống dòng, dấu nối - ~ － – — 至 到 đến tới).
// Ranh giới = đầu cuối chuỗi liên tục tính từ tầng phủ nhỏ nhất của hợp nhất mọi khoảng bản ghi (gồm chỉ số tin nhắn đầu cuối),
// cùng ngữ nghĩa với lastSummarizedMesId của Tiểu Bạch x, đưa thẳng vào ordinalForIndex của engine để quy đổi.

const YUZUKI_SUMMARY_TABLE_ID = 'memory_summary';
const YUZUKI_PLOT_TABLE_ID = 'plot_summary';
const YUZUKI_MAX_RECORD_CHARS = 600;
const YUZUKI_MAX_TOTAL_CHARS = 30000;
const YUZUKI_MAX_PLOT_LINES = 60;

function yuzukiState() {
    const c = ctx();
    const state = c?.chatMetadata?.yuzukiMemory;
    return (state && typeof state === 'object') ? state : null;
}

function yuzukiRecords(state, tableId) {
    const list = state?.records?.[tableId];
    return Array.isArray(list) ? list : [];
}

/** Danh sách khoảng đóng chỉ số tin nhắn mà một bản ghi tóm tắt phủ; ưu tiên meta.yzmMemoryTask.range, dự phòng văn bản số tầng */
function yuzukiRecordIntervals(record) {
    const metaRange = record?.meta?.yzmMemoryTask?.range;
    if (metaRange && Number.isFinite(Number(metaRange.start)) && Number.isFinite(Number(metaRange.end))) {
        const start = Math.max(0, Math.round(Number(metaRange.start)));
        const end = Math.max(start, Math.round(Number(metaRange.end)) - 1);
        return start <= end ? [[start, end]] : [];
    }
    const raw = String(record?.values?.['楼层数'] || record?.values?.range || record?.values?.['楼层范围'] || record?.values?.['楼层'] || '');
    const intervals = [];
    for (const m of raw.matchAll(/(\d+)\s*(?:-|~|－|–|—|至|到|đến|tới)\s*(\d+)/g)) {
        let start = Math.max(0, Math.round(Number(m[1])));
        let end = Math.max(0, Math.round(Number(m[2])));
        if (start > end) [start, end] = [end, start];
        intervals.push([start, end]);
    }
    return intervals;
}

/** Ranh giới đã tóm tắt: đầu cuối chuỗi liên tục từ tầng phủ nhỏ nhất của hợp nhất khoảng (gồm chỉ số tin nhắn đầu cuối); trả về -1 nếu không có bản ghi hoặc không parse được */
function yuzukiBoundary(records) {
    const intervals = [];
    for (const record of records) intervals.push(...yuzukiRecordIntervals(record));
    if (intervals.length === 0) return -1;
    intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let end = intervals[0][1];
    for (let i = 1; i < intervals.length; i++) {
        const [s, e] = intervals[i];
        // Dừng ngay khi vùng phủ có khoảng trống: khoảng cô lập chỉ tham gia render chứ không đẩy ranh giới, tránh thay nhầm các tầng chưa tóm tắt
        if (s > end + 1) break;
        if (e > end) end = e;
    }
    return end;
}

const yuzukiCut = (s, max) => (s.length > max ? `${s.slice(0, max)}… (Đã cắt ngắn)` : s);

function yuzukiRenderRecord(record, index) {
    const v = record?.values || {};
    const title = String(v['总结标题'] || '').trim();
    const floors = String(v['楼层数'] || '').trim();
    const chars = String(v['核心角色'] || '').trim();
    const content = String(v['总结内容'] || '').trim();
    const unresolved = String(v['未解决问题'] || '').trim();
    const note = String(v['备注'] || '').trim();
    if (!title && !content && !floors) return '';
    const label = title || `Tóm tắt #${index + 1}`;
    const head = floors ? `【${label} (Phủ tầng ${floors.split(/\n+/).join(', ')})】` : `【${label}】`;
    const lines = [head];
    if (chars) lines.push(`Nhân vật cốt lõi: ${chars}`);
    if (content) lines.push(`Nội dung: ${yuzukiCut(content, YUZUKI_MAX_RECORD_CHARS)}`);
    if (unresolved) lines.push(`Vấn đề chưa giải quyết: ${unresolved}`);
    if (note) lines.push(`Ghi chú: ${note}`);
    return lines.join('\n');
}

function yuzukiPlotLines(state) {
    const lines = [];
    for (const record of yuzukiRecords(state, YUZUKI_PLOT_TABLE_ID)) {
        for (const col of ['主线', '支线']) {
            for (const line of String(record?.values?.[col] || '').split(/\n+/)) {
                const t = line.trim();
                if (t) lines.push(t);
            }
        }
    }
    return lines;
}

/**
 * Đọc tóm tắt Bảng ký ức Yuzuki và lắp ráp thành văn bản gọn để phân tích.
 * @returns {{boundary: number, text: string}|null} Trả về null khi không có dữ liệu plugin / không có bản ghi / không parse được khoảng (quay về nguyên văn)
 */
export function getYuzukiSummary(includePlot = true) {
    const state = yuzukiState();
    if (!state) return null;
    const records = yuzukiRecords(state, YUZUKI_SUMMARY_TABLE_ID);
    const boundary = yuzukiBoundary(records);
    if (boundary < 0) return null;

    const sections = records.map(yuzukiRenderRecord).filter(Boolean);
    // Chống phình to: khi tổng văn bản vượt giới hạn sẽ bỏ từ bản cũ nhất, giữ lại bản tóm tắt mới nhất
    let total = sections.reduce((sum, s) => sum + s.length, 0);
    while (sections.length > 0 && total > YUZUKI_MAX_TOTAL_CHARS) {
        total -= sections[0].length;
        sections.shift();
    }

    const parts = [...sections];
    if (includePlot) {
        const plotLines = yuzukiPlotLines(state);
        if (plotLines.length > 0) {
            const kept = plotLines.slice(-YUZUKI_MAX_PLOT_LINES);
            parts.push(`【Dòng thời gian tóm tắt cốt truyện (${kept.length} mục gần nhất)】\n${kept.join('\n')}`);
        }
    }
    if (parts.length === 0) return null;
    return { boundary, text: parts.join('\n\n') };
}

/** Dò trạng thái bảng: trả về { records, boundary } khi có dữ liệu tóm tắt, ngược lại null */
export function getYuzukiStatus() {
    const state = yuzukiState();
    if (!state) return null;
    const records = yuzukiRecords(state, YUZUKI_SUMMARY_TABLE_ID);
    const boundary = yuzukiBoundary(records);
    if (boundary < 0) return null;
    return { records: records.length, boundary };
}

// ---------- Cổng ảnh chụp ký ức Sổ Bách Bảo (BaiBaiBook) ----------
// Chỉ đọc globalThis.STBaiBaiBook.getSnapshot(), không import module Sổ Bách Bảo, không phụ thuộc.
// point.floor của ảnh chụp (mesid bắt đầu từ 0) cùng ngữ nghĩa với lastSummarizedMesId của Tiểu Bạch x,
// đưa thẳng vào ordinalForIndex của engine để quy đổi sang số thứ tự tầng AI.

const BAIBAIBOOK_MAX_TOTAL_CHARS = 40000;

const AFFINITY_INNER_LABELS = {
    '-2': 'Rất phản cảm', '-1': 'Không thích', '0': 'Không rõ yêu ghét', '1': 'Có thiện cảm', '2': 'Tình cảm sâu đậm',
};
const AFFINITY_OUTER_LABELS = {
    '-2': 'Thù địch rõ rệt', '-1': 'Lạnh nhạt xa cách', '0': 'Không rõ thân thiết hay bài xích', '1': 'Thân thiện gần gũi', '2': 'Rất thân thiết, bày tỏ tích cực',
};

function baibaibookAffinityLabel(value, labels) {
    if (value === null || value === undefined) return '';
    const key = String(value);
    return labels[key] || key;
}

/** Đọc an toàn ảnh chụp API toàn cục của Sổ Bách Bảo, trả về null khi không khả dụng */
function baibaibookSnapshot() {
    const api = globalThis.STBaiBaiBook;
    if (!api || typeof api.getSnapshot !== 'function') return null;
    try {
        return api.getSnapshot();
    } catch {
        return null;
    }
}

/** Render ảnh chụp Sổ Bách Bảo thành văn bản gọn để phân tích (toàn bộ các mục) */
function renderBaibaibookSummary(s) {
    if (!s) return '';
    const lines = [];

    // Độ đầy đủ vùng phủ
    if (s.coverage && s.coverage.complete === false) {
        const missing = Array.isArray(s.coverage.missingAiFloors) ? s.coverage.missingAiFloors : [];
        if (missing.length > 0) {
            lines.push(`⚠️ Ký ức không đầy đủ: thiếu tầng AI ${missing.join(', ')}`);
        }
    }

    // Trạng thái hiện tại
    if (s.state) {
        const parts = [];
        if (s.state.time) parts.push(`Thời gian: ${s.state.time}`);
        if (s.state.location) parts.push(`Địa điểm: ${s.state.location}`);
        if (Array.isArray(s.state.locationPath) && s.state.locationPath.length > 0) {
            parts.push(`Vị trí: ${s.state.locationPath.join(' > ')}`);
        }
        if (parts.length > 0) lines.push(`【Trạng thái hiện tại】\n${parts.join('; ')}`);
    }

    // Nhân vật chính
    if (s.protagonist) {
        const p = s.protagonist;
        const parts = [];
        if (p.gender) parts.push(`Giới tính: ${p.gender}`);
        if (p.identity) parts.push(`Thân phận: ${p.identity}`);
        if (p.appearance) parts.push(`Ngoại hình: ${p.appearance}`);
        if (p.outfit) parts.push(`Trang phục: ${p.outfit}`);
        if (p.condition) parts.push(`Trạng thái: ${p.condition}`);
        if (parts.length > 0) lines.push(`【Nhân vật chính】\n${parts.join('; ')}`);
    }

    // NPC (kèm thiện cảm và thái độ bên ngoài)
    if (Array.isArray(s.npcs) && s.npcs.length > 0) {
        lines.push('【Nhân vật xuất hiện】');
        for (const npc of s.npcs) {
            const parts = [];
            if (npc.name) parts.push(npc.name);
            if (npc.identity) parts.push(`Thân phận: ${npc.identity}`);
            if (npc.appearance) parts.push(`Ngoại hình: ${npc.appearance}`);
            if (npc.outfit) parts.push(`Trang phục: ${npc.outfit}`);
            if (npc.condition) parts.push(`Trạng thái: ${npc.condition}`);
            if (npc.personality) parts.push(`Tính cách: ${npc.personality}`);
            if (npc.tier) parts.push(`Phân cấp: ${npc.tier}`);
            const inner = baibaibookAffinityLabel(npc.affinityInner, AFFINITY_INNER_LABELS);
            const outer = baibaibookAffinityLabel(npc.affinityOuter, AFFINITY_OUTER_LABELS);
            if (inner) parts.push(`Thiện cảm nội tâm: ${inner}`);
            if (outer) parts.push(`Thái độ bên ngoài: ${outer}`);
            if (npc.affinityNote) parts.push(`Ghi chú thiện cảm: ${npc.affinityNote}`);
            if (parts.length > 1) lines.push(`  - ${parts.join('; ')}`);
        }
    }

    // Danh sách vật phẩm
    if (Array.isArray(s.items) && s.items.length > 0) {
        lines.push('【Danh sách vật phẩm】');
        for (const item of s.items) {
            const parts = [];
            if (item.name) parts.push(item.name);
            if (item.description) parts.push(`Mô tả: ${item.description}`);
            if (item.location) parts.push(`Vị trí: ${item.location}`);
            if (item.quantity !== undefined && item.quantity !== null) parts.push(`Số lượng: ${item.quantity}`);
            if (item.status) parts.push(`Trạng thái: ${item.status}`);
            if (parts.length > 1) lines.push(`  - ${parts.join('; ')}`);
        }
    }

    // Nhật ký biến động vật phẩm (lấy 20 mục gần nhất)
    if (Array.isArray(s.itemLog) && s.itemLog.length > 0) {
        lines.push('【Nhật ký biến động vật phẩm】');
        for (const log of s.itemLog.slice(-20)) {
            const parts = [];
            if (log.action) parts.push(log.action);
            if (log.item) parts.push(log.item);
            if (log.detail) parts.push(log.detail);
            if (log.floor !== undefined && log.floor !== null) parts.push(`Tầng: ${log.floor}`);
            if (parts.length > 0) lines.push(`  - ${parts.join('; ')}`);
        }
    }

    // Kế hoạch và điểm treo
    if (Array.isArray(s.plans) && s.plans.length > 0) {
        lines.push('【Kế hoạch & Điểm treo】');
        for (const plan of s.plans) {
            const parts = [];
            if (plan.title) parts.push(plan.title);
            if (plan.description) parts.push(plan.description);
            if (plan.status) parts.push(`Trạng thái: ${plan.status}`);
            if (parts.length > 0) lines.push(`  - ${parts.join('; ')}`);
        }
    }

    // Bối cảnh
    if (Array.isArray(s.scenes) && s.scenes.length > 0) {
        lines.push('【Bối cảnh】');
        for (const scene of s.scenes) {
            const parts = [];
            if (scene.name) parts.push(scene.name);
            if (scene.path) parts.push(`Đường dẫn: ${scene.path}`);
            if (scene.description) parts.push(scene.description);
            if (parts.length > 0) lines.push(`  - ${parts.join('; ')}`);
        }
    }

    // Hồ sơ đời sống
    if (Array.isArray(s.lifeDetails) && s.lifeDetails.length > 0) {
        lines.push('【Hồ sơ đời sống】');
        for (const detail of s.lifeDetails) {
            const parts = [];
            if (detail.subject) parts.push(detail.subject);
            if (detail.text) parts.push(detail.text);
            if (Array.isArray(detail.topics) && detail.topics.length > 0) parts.push(`Chủ đề: ${detail.topics.join(', ')}`);
            if (detail.tier) parts.push(`Tầng bậc: ${detail.tier}`);
            if (parts.length > 0) lines.push(`  - ${parts.join('; ')}`);
        }
    }

    // Biến tùy chỉnh
    if (s.vars && typeof s.vars === 'object' && Object.keys(s.vars).length > 0) {
        lines.push('【Biến tùy chỉnh】');
        for (const [key, value] of Object.entries(s.vars)) {
            const v = typeof value === 'object' ? JSON.stringify(value) : String(value);
            lines.push(`  ${key}: ${v}`);
        }
    }

    let text = lines.join('\n');
    // Chống phình to: vượt giới hạn thì cắt ngắn (giữ phần đầu)
    if (text.length > BAIBAIBOOK_MAX_TOTAL_CHARS) {
        text = text.slice(0, BAIBAIBOOK_MAX_TOTAL_CHARS) + '… (Đã cắt ngắn)';
    }
    return text;
}

/**
 * Đọc ảnh chụp ký ức Sổ Bách Bảo và lắp ráp thành văn bản gọn để phân tích (toàn bộ các mục).
 * @returns {{boundary: number, text: string}|null} Trả về null khi không có plugin / không có ảnh chụp / không có tầng phủ (quay về nguyên văn)
 */
export function getBaibaibookSummary() {
    const snapshot = baibaibookSnapshot();
    if (!snapshot) return null;
    const floor = Number(snapshot.point?.floor);
    if (!Number.isFinite(floor) || floor < 0) return null;
    // Khi at: "before", trạng thái không gồm tầng mục tiêu nên lùi ranh giới 1 bậc; at: "after" (mặc định) bao gồm tầng mục tiêu
    const at = String(snapshot.point?.at || 'after');
    const boundary = at === 'before' ? Math.max(0, floor - 1) : floor;
    if (boundary < 0) return null;
    const text = renderBaibaibookSummary(snapshot);
    if (!text) return null;
    return { boundary, text };
}

/** Dò trạng thái bảng: trả về { revision, boundary } khi có dữ liệu ảnh chụp, ngược lại null */
export function getBaibaibookStatus() {
    const snapshot = baibaibookSnapshot();
    if (!snapshot) return null;
    const floor = Number(snapshot.point?.floor);
    if (!Number.isFinite(floor) || floor < 0) return null;
    const at = String(snapshot.point?.at || 'after');
    const boundary = at === 'before' ? Math.max(0, floor - 1) : floor;
    if (boundary < 0) return null;
    return { revision: Number(snapshot.revision) || 0, boundary };
}

/**
 * Lọc thẻ cấp tác vụ (v3): hiệu lực theo cấu hình tác vụ readTagMode/readTags.
 * - include: chỉ giữ nội dung các thẻ liệt kê (giải bọc bản thân thẻ), ghép theo thứ tự xuất hiện; không trúng hết thì quay về nguyên văn
 * - exclude: bóc toàn bộ khối của các thẻ liệt kê (gồm cả dòng thẻ)
 * Không cấu hình thì giữ nguyên văn — áp dụng cả cho văn bản sau khi thay thế bởi cổng tóm tắt (gọi sau applySummaryReplacement).
 */
export function applyTaskTagFilter(text, taskConfig) {
    const mode = String(taskConfig?.readTagMode || '').toLowerCase();
    const tags = Array.isArray(taskConfig?.readTags)
        ? taskConfig.readTags.map((t) => String(t || '').trim()).filter(Boolean)
        : (typeof taskConfig?.readTags === 'string'
            ? taskConfig.readTags.split(',').map((s) => s.trim()).filter(Boolean)
            : []);
    if (!text || tags.length === 0 || (mode !== 'include' && mode !== 'exclude')) return text;
    const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (mode === 'exclude') {
        let out = text;
        for (const t of tags) {
            const re = new RegExp(`[ \\t]*<${esc(t)}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${esc(t)}>[ \\t]*\\n?`, 'gi');
            out = out.replace(re, '\n');
        }
        return out.replace(/\n{3,}/g, '\n\n').trim();
    }
    // include: gom toàn bộ kết quả khớp (sắp xếp theo vị trí rồi ghép lại)
    const found = [];
    for (const t of tags) {
        const re = new RegExp(`<${esc(t)}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${esc(t)}>`, 'gi');
        let m;
        while ((m = re.exec(text)) !== null) {
            found.push({ start: m.index, content: (m[1] || '').trim() });
            if (m.index === re.lastIndex) re.lastIndex++;
        }
    }
    found.sort((a, b) => a.start - b.start);
    if (found.length === 0) return text;
    return found.map((f) => f.content).join('\n\n');
}
