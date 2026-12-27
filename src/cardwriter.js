// RUBY Chế độ viết thẻ v2: engine cơ chế bản ghi.
// Lắng nghe kênh hội thoại gốc, bắt dấu <ruby新条目>/<ruby更新条目 编号="X"> để lưu kho;
// <ruby合成> kích hoạt tổng hợp thẻ nhân vật: sắp xếp mục sạch + sinh bộ cấu hình RubyAnalyzer + tải v3 JSON.
// Hoàn toàn không can thiệp tạo sinh — tác giả trò chuyện bằng preset/API của riêng mình, RUBY chỉ lắng nghe và thao tác sổ thế giới.
import { ctx, st, q, log, warn } from './env.js';
import { isAgentMode } from './agent-mode.js';
import * as config from './config.js';
import { CARDWRITER_DATA } from './cardwriter-data.js';
import { namesSimilar, normName } from './text-match.js';

const DRAFT_BOOK = CARDWRITER_DATA.draftBook;
const DEEP_DEPTH = 0;
const DEEP_ORDER = 999;
const GUIDE_ORDER = 500;
const REGISTRY_ORDER = 460;

const RULES_KEY = 'RUBY写卡规则';
const PERSONA_KEY = 'Ruby写卡助手';
const APPENDIX_KEY = 'RUBY分析器原理附录';
const STEP_PREFIX = 'RUBY写卡';
const ROADMAP_KEY = 'RUBY写卡_路线图';
const REGISTRY_KEY = 'RUBY写卡_编号知识';
const INVENTORY_KEY = 'RUBY写卡_世界书现状';
const HOLD_KEY = 'RUBY写卡_继续聊聊';
const RECORD_PREFIX = 'ruby记录_';
const LEGACY_DRAFT_PREFIX = 'ruby草稿_';
const LEGACY_STEP_IDS = ['Step6.5', 'Step8'];

const state = {
    enabled: false,
    active: false,
    stepId: null,
    lastStepId: null,
    lastHandledMessage: -1,
    busy: false,
    lastError: null,
    lastAction: '',
    draftCount: 0,
    startedAt: null,
};

const listeners = new Set();
let initialized = false;
let captureTimer = null;
let capturePending = false;
let cancelBuildConfirm = null;
const capturedRecords = new WeakMap();

function sessionGuard() {
    const initial = ctx();
    const chatId = initial?.getCurrentChatId?.();
    const current = () => {
        const c = ctx();
        return c?.chat === initial?.chat && c?.chatMetadata === initial?.chatMetadata
            && c?.characterId === initial?.characterId && c?.groupId === initial?.groupId
            && c?.getCurrentChatId?.() === chatId;
    };
    const guard = () => { if (!current()) throw new Error('Cuộc trò chuyện hoặc nhân vật viết thẻ đã chuyển, đã hủy thao tác cũ'); };
    guard.isCurrent = current;
    return guard;
}

export function onStateChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

function emitState() {
    for (const fn of listeners) {
        try { fn(getState()); } catch { /* ignore */ }
    }
}

export function getState() {
    return { ...state, stepName: getStep(state.stepId)?.name || '' };
}

export function getStep(stepId) {
    return CARDWRITER_DATA.steps.find((s) => s.id === stepId) || null;
}

export function getSteps() {
    return CARDWRITER_DATA.steps.map(({ id, name, optional, tool, special }) => ({ id, name, optional, tool, special: !!special }));
}

function isScanStep(stepId) {
    return stepId === 'ScanChar' || stepId === 'ScanChat';
}

function notify(kind, message) {
    if (!config.getUi().notify) return;
    const fn = window.toastr?.[kind];
    if (typeof fn === 'function') fn(message, '', { timeOut: 4500 });
}

// ---------- Cấu hình (công tắc viết thẻ lưu trong tùy chọn UI, tiến độ bước lưu theo metadata trò chuyện) ----------

function uiKey() {
    return 'cardwriter';
}

export function getSettings() {
    const ui = config.getUi() || {};
    return {
        enabled: !!ui[uiKey()]?.enabled,
        draftToBook: ui[uiKey()]?.draftToBook !== false,
        showGuide: ui[uiKey()]?.showGuide !== false,
    };
}

export function saveSettings(patch) {
    const ui = config.getUi() || {};
    const cur = { enabled: false, draftToBook: true, showGuide: true, ...(ui[uiKey()] || {}) };
    const next = { ...cur, ...patch };
    config.saveUi({ [uiKey()]: next });
    window.dispatchEvent(new CustomEvent('ruby:cardwriter-changed'));
    return next;
}

function chatMetaKey() { return 'ruby_cardwriter'; }

function readProgress() {
    const c = ctx();
    const raw = c?.chatMetadata?.[chatMetaKey()];
    return (raw && typeof raw === 'object') ? raw : null;
}

async function writeProgress(patch) {
    const c = ctx();
    if (!c?.chatMetadata) return;
    const cur = readProgress() || {};
    c.chatMetadata[chatMetaKey()] = { ...cur, ...patch, updatedAt: Date.now() };
    try {
        if (typeof c.saveMetadata === 'function') await c.saveMetadata();
    } catch (e) {
        warn(`saveMetadata failed: ${e.message}`);
    }
}

function clearProgress() {
    const c = ctx();
    if (!c?.chatMetadata) return;
    delete c.chatMetadata[chatMetaKey()];
    try { if (typeof c.saveMetadata === 'function') c.saveMetadata(); } catch { /* ignore */ }
}

// ---------- Thao tác mục sổ thế giới (API trực tiếp, bỏ qua trình phân tích lệnh slash) ----------

const ROLE_SYSTEM = 0;
const POS_AT_DEPTH = 4;

function stepKey(step) {
    return `${STEP_PREFIX}_${step.id.replace('.', '_')}`;
}

async function ensureDraftBook() {
    const c = ctx();
    const mainBook = String(c?.characters?.[c.characterId]?.data?.extensions?.world || '').trim();
    let book = '';
    try {
        book = String(await st(`/getchatbook create=true name=${q(DRAFT_BOOK)}`)).trim();
    } catch (e) {
        warn(`[cardwriter] named chat book unavailable (${e.message}), falling back to auto name`);
    }
    if (!book) book = String(await st('/getchatbook create=true')).trim();
    if (!book) throw new Error('Không thể lấy sổ thế giới bản nháp trò chuyện');
    if (mainBook && book === mainBook) throw new Error('Sổ thế giới chính và sổ thế giới trò chuyện là cùng một cuốn, vui lòng gắn sổ nháp trò chuyện riêng để tránh viết thẻ làm sửa sổ chính của nhân vật');
    return book;
}

function findEntryIn(entries, key) {
    for (const e of Object.values(entries)) {
        if (Array.isArray(e?.key) && e.key[0] === key) return e;
    }
    return null;
}

async function ensureEntryIn(book, entries, key) {
    const found = findEntryIn(entries, key);
    if (found) return found;
    const uidRaw = await st(`/createentry file=${q(book)} key=${q(key)} ""`);
    const uid = parseInt(uidRaw, 10);
    if (isNaN(uid)) throw new Error(`create entry failed: ${key}`);
    const c = ctx();
    const fresh = await c.loadWorldInfo(book);
    const e = fresh?.entries?.[uid];
    if (!e) throw new Error(`entry missing after create: ${key}`);
    if (!entries[uid]) entries[uid] = e;
    return e;
}

function normalizeManagedEntries(entries) {
    for (const entry of Object.values(entries)) {
        const key = entry?.key?.[0];
        if (!isRubyProcessEntry(String(key || ''))) continue;
        Object.assign(entry, { role: ROLE_SYSTEM, useProbability: false, probability: 100, ignoreBudget: key !== INVENTORY_KEY,
            keysecondary: [], selective: false, triggers: [], excludeRecursion: true, preventRecursion: true,
            delayUntilRecursion: 0, group: '', groupOverride: false, vectorized: false, sticky: null, cooldown: null, delay: null });
        delete entry.characterFilter;
    }
}

async function saveBook(book, data) {
    const c = ctx();
    normalizeManagedEntries(data.entries);
    await c.saveWorldInfo(book, data, true);
    if (typeof c.getRequestHeaders === 'function') {
        const response = await fetch('/api/worldinfo/get', { method: 'POST', headers: c.getRequestHeaders(), body: JSON.stringify({ name: book }) });
        if (!response.ok) throw new Error(`Đọc kiểm tra sau khi lưu sổ thế giới thất bại: HTTP ${response.status}`);
        const saved = await response.json();
        if (JSON.stringify(saved?.entries) !== JSON.stringify(data.entries)) {
            const cached = await c.loadWorldInfo(book);
            if (cached && saved?.entries) Object.assign(cached, saved);
            throw new Error('Kiểm tra lưu sổ thế giới thất bại, nội dung máy chủ không khớp nội dung cần lưu');
        }
    }
}

async function loadBookData(book) {
    const c = ctx();
    const data = await c.loadWorldInfo(book);
    if (!data?.entries) throw new Error(`world book not found: ${book}`);
    return data;
}

async function setupBaseEntries(book) {
    const data = await loadBookData(book);
    const entries = data.entries;

    const rules = await ensureEntryIn(book, entries, RULES_KEY);
    Object.assign(rules, {
        content: CARDWRITER_DATA.rules,
        comment: 'RUBY Viết thẻ · Quy tắc bước (Thường trực)',
        position: POS_AT_DEPTH, depth: DEEP_DEPTH, order: DEEP_ORDER,
        role: ROLE_SYSTEM, constant: true, disable: false,
    });

    const persona = await ensureEntryIn(book, entries, PERSONA_KEY);
    Object.assign(persona, {
        content: CARDWRITER_DATA.persona,
        comment: 'RUBY Viết thẻ · Thiết lập nhân vật (Thường trực)',
        position: POS_AT_DEPTH, depth: DEEP_DEPTH, order: DEEP_ORDER - 1,
        role: ROLE_SYSTEM, constant: true, disable: false,
    });

    const appendix = await ensureEntryIn(book, entries, APPENDIX_KEY);
    Object.assign(appendix, {
        content: CARDWRITER_DATA.appendix,
        comment: 'RUBY Viết thẻ · Phụ lục nguyên lý bộ phân tích (Theo nhu cầu)',
        position: POS_AT_DEPTH, depth: 4, order: 100,
        role: ROLE_SYSTEM, constant: true, disable: true,
    });

    await saveBook(book, data);
    log('[cardwriter] base entries ready');
}

// ---------- Hệ thống bản ghi ----------

/** Hình thái mục mặc định của bản ghi từng bước (trong sổ nháp) */
function recordDefaults(stepId) {
    switch (stepId) {
        case 'StepW': return { position: 0, order: 10, constant: false, disable: false };
        case 'Step0': return { position: 0, order: 11, constant: false, disable: false };
        case 'Step1': return { position: 0, order: 12, constant: false, disable: false };
        case 'StepL': return { position: 0, order: 13, constant: false, disable: false };
        case 'Step2': return { position: 0, order: 14, constant: false, disable: false };
        case 'Step3': return { position: 0, order: 105, constant: false, disable: false };
        case 'Step4': return { position: 0, order: 15, constant: false, disable: false };
        case 'Step5': return { position: 0, order: 50, constant: false, disable: false };
        case 'Step6': return { position: 0, order: 40, constant: true, disable: false };
        case 'Step7': return { position: 0, order: 200, constant: false, disable: true };
        default: return { position: 0, order: 90, constant: false, disable: false };
    }
}

function recordKey(stepId, num) {
    const safe = String(num || '').replace(/[^\w-]/g, '').slice(0, 12) || '000';
    return `${RECORD_PREFIX}${stepId}_${safe}`;
}

// Tên tiếng Việt dài hơn tên Hán, giới hạn 24 ký tự của bản gốc sẽ cắt cụt hoặc loại bỏ chúng
const NAME_MAX = 48;
const TASK_NAME_RE = /^\s*(?:任务名|Tên tác vụ|Tên nhiệm vụ):\s*(.+)$/m;
// Khóa thuộc khuôn mẫu, bản ghi nào cũng có — không bao giờ được dùng làm danh tính
const SCHEMA_KEY_RE = /^(?:任务名|任务|分析对象|捕捉关键词|参考条目|Tên tác vụ|Tên nhiệm vụ|Tác vụ|Nhiệm vụ|Đối tượng phân tích|Từ khóa bắt|Mục tham khảo)$/i;

const cleanName = (value) => String(value || '').trim().replace(/^["'\[]+|["'\]]+$/g, '').trim();

/** Khóa tầng trên cùng đầu tiên không thuộc khuôn mẫu */
function firstContentKey(yamlText) {
    for (const m of yamlText.matchAll(/^[^\s#:'"][^:\n]{0,60}?:(?=[ \t\r]|$)/gm)) {
        const key = m[0].replace(/:$/, '').trim();
        if (!SCHEMA_KEY_RE.test(key)) return key;
    }
    return '';
}

/** Trích tên hiển thị từ yaml bản ghi: dòng character: → dòng 任务名: → khóa đầu tầng trên cùng → dự phòng */
function extractRecordLabel(yamlText) {
    const s = String(yamlText || '');
    let m = s.match(/^\s*character:\s*(.+)$/m);
    if (m) return cleanName(m[1]).slice(0, NAME_MAX);
    m = s.match(TASK_NAME_RE);
    if (m) return cleanName(m[1]).slice(0, NAME_MAX);
    m = s.match(/^\s*(?:任务|Tác vụ|Nhiệm vụ):\s*(.+)$/m);
    if (m) return m[1].trim().replace(/^(?:生成|Tạo\s+)/i, '').slice(0, NAME_MAX);
    return firstContentKey(s);
}

/** Tên danh tính của bản ghi (dùng cho gộp theo độ tương đồng) */
function extractRecordNames(yamlText) {
    const s = String(yamlText || '');
    const names = [];
    let m = s.match(/^\s*character:\s*(.+)$/m);
    if (m) names.push(cleanName(m[1]));
    // Một nhân vật có thể có nhiều nhiệm vụ phân tích: tên nhiệm vụ mới phân biệt được, tên nhân vật chỉ là dự phòng
    m = s.match(TASK_NAME_RE);
    if (m) names.push(cleanName(m[1]));
    if (names.length === 0) {
        m = s.match(/生成(.+?)的【/) || s.match(/Tạo\s*【.+】\s*của\s+(.+)$/mi) || s.match(/^\s*(?:分析对象|Đối tượng phân tích):\s*(.+)$/m);
        if (m) names.push(cleanName(m[1]));
    }
    if (names.length === 0) names.push(firstContentKey(s));
    return names.filter((n) => n && n.length <= NAME_MAX);
}

/** Trích toàn bộ dấu bản ghi trong tin nhắn. Trả về [{action:'new'|'update', num, yaml}] */
export function extractRecords(text) {
    const out = [];
    for (const m of String(text || '').matchAll(/<ruby(新条目|更新条目)([^>]*)>\s*((?:`{3,}|~{3,})[ \t]*(?:yaml|yml)[ \t]*\r?\n[\s\S]*?)<\/ruby\1\s*>/gi)) {
        const yaml = fencedBody(m[3], /^(yaml|yml)$/i);
        if (!yaml) continue;
        const attr = m[2].match(/编号\s*=\s*(?:"([\w-]+)"|'([\w-]+)'|([\w-]+))/);
        out.push({ action: m[1] === '新条目' ? 'new' : 'update', num: attr ? attr[1] || attr[2] || attr[3] : '', yaml });
    }
    return out;
}

function fencedBody(text, language) {
    const m = String(text || '').trim().match(/^(`{3,}|~{3,})[ \t]*([a-z]+)[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\1[ \t]*$/i);
    return m && language.test(m[2]) ? m[3].trim() : '';
}

// Nhãn tiếng Việt AI có thể chép lại từ mục kiểm kê → mã giao thức mà khâu tổng hợp chấp nhận
const LIGHT_ALIASES = { 'đèn xanh dương': '蓝灯', 'xanh dương': '蓝灯', 'đèn xanh lam': '蓝灯', 'đèn xanh lá': '绿灯', 'xanh lá': '绿灯', 'tắt': '关闭' };
const POSITION_ALIASES = { 'trước nhân vật': '角色前', 'sau nhân vật': '角色后', 'd0': 'D0', '@d0': 'D0' };
const aliasOf = (table, value) => {
    if (typeof value !== 'string') return value;
    const key = value.normalize('NFC').trim().toLowerCase();
    return Object.hasOwn(table, key) ? table[key] : value;
};

function normalizeManifestTokens(manifest) {
    for (const entry of manifest.条目) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.灯位 != null) entry.灯位 = aliasOf(LIGHT_ALIASES, entry.灯位);
        if (entry.位置 != null) entry.位置 = aliasOf(POSITION_ALIASES, entry.位置);
    }
    return manifest;
}

/** Dấu tổng hợp: trích xuất JSON manifest bên trong <ruby合成> */
export function extractManifest(text) {
    const m = String(text || '').match(/<ruby合成\s*>\s*((?:`{3,}|~{3,})[ \t]*json[ \t]*\r?\n[\s\S]*?)<\/ruby合成\s*>/i);
    if (!m) return null;
    try {
        const parsed = JSON.parse(fencedBody(m[1], /^json$/i));
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.条目)) return null;
        return normalizeManifestTokens(parsed);
    } catch {
        return null;
    }
}

/** Dấu chuyển bước: khi tác giả báo có thể sang bước tiếp theo, AI xuất <ruby切换/> (có thể kèm 步骤="StepX"). Trả về {target} hoặc null */
export function extractSwitch(text) {
    const s = String(text || '');
    let m = s.match(/<ruby切换(?:\s+步骤\s*=\s*["']([^"']+)["'])?\s*\/>/);
    if (!m) m = s.match(/<ruby切换(?:\s+步骤\s*=\s*["']([^"']+)["'])?\s*>\s*<\/ruby切换>/);
    if (!m) return null;
    return { target: m[1] || '' };
}

/** Bước tiếp theo trên chuỗi chính (bỏ qua bước công cụ / đặc biệt: StepX, Overview, ScanChar, ScanChat) */
function nextStepOf(stepId) {
    const main = CARDWRITER_DATA.steps.filter((s) => !s.tool);
    const i = main.findIndex((s) => s.id === stepId);
    if (i < 0 || i === main.length - 1) return null;
    return main[i + 1].id;
}

/** Gom danh sách bản ghi từ entries sổ thế giới: [{stepId, num, label, key}] */
function collectRecords(entries) {
    const out = [];
    for (const e of Object.values(entries)) {
        const primary = String(Array.isArray(e?.key) ? e.key[0] : '');
        if (!primary.startsWith(RECORD_PREFIX)) continue;
        const rest = primary.slice(RECORD_PREFIX.length); // StepId_num
        const m = rest.match(/^([^_]+)_(.+)$/);
        if (!m) continue;
        const comment = String(e.comment || '');
        const cm = comment.match(/·([^·]+)·([^·]*)$/);
        out.push({
            stepId: m[1],
            num: m[2],
            label: cm ? (cm[2] || cm[1]) : (extractRecordLabel(String(e.content || '')) || m[2]),
            key: primary,
        });
    }
    return out.sort((a, b) => a.stepId.localeCompare(b.stepId) || a.num.localeCompare(b.num));
}

/** Chèn kiến thức mã số: danh sách bản ghi của bước hiện tại (Overview = tất cả bước), báo AI biết cần cập nhật mục nào */
function buildRegistryContent(stepId, records) {
    const allSteps = ['Overview', 'Step3', 'ScanChar', 'ScanChat'].includes(stepId);
    const list = allSteps ? records : records.filter((r) => r.stepId === stepId);
    const lines = ['【RUBY Viết thẻ · Kiến thức mã số】 (Mục này do RUBY tự động duy trì, cấm nhắc lại trong phản hồi)'];
    if (list.length === 0) {
        lines.push(stepId === 'Overview' ? 'Chưa có bản ghi nào được lưu ở tất cả các bước.' : `Bước hiện tại (${stepId}) chưa có bản ghi nào — lần xuất đầu dùng <ruby新条目>.`);
    } else {
        const scope = allSteps ? 'Bản ghi có thể tham chiếu của tất cả các bước' : `Bản ghi của bước hiện tại (${stepId})`;
        lines.push(`${scope}:`);
        for (const r of list) lines.push(`  ${r.stepId}_${r.num} · ${r.label || '(Chưa đặt tên)'}`);
        lines.push('');
        lines.push(allSteps ? 'Cập nhật xuyên bước phải dùng mã đầy đủ, VD: <ruby更新条目 编号="Step1_001">; chỉ viết 001 sẽ cập nhật bước hiện tại.' : 'Cập nhật nội dung đã có → <ruby更新条目 编号="mã số"> (mã số lấy phần sau dấu gạch dưới, VD: 001)');
        lines.push('Sản phẩm hoàn toàn mới → <ruby新条目> (không chắc thuộc mục nào thì mở mục mới)');
        if (stepId === 'Overview') {
            lines.push('Trường "记录" trong danh sách tổng hợp tham chiếu theo dạng Bước_MãSố ở trên (VD: Step3_001).');
        }
    }
    lines.push('Dấu bản ghi chỉ xuất khi tác giả đồng ý chốt; tuyệt đối cấm dùng khi đang thảo luận thông thường.');
    return lines.join('\n');
}

async function refreshRegistryEntry(book, entries, stepId) {
    const records = collectRecords(entries);
    const entry = await ensureEntryIn(book, entries, REGISTRY_KEY);
    const sources = stepId === 'Step3' ? records.filter((r) => ['Step1', 'StepL', 'Step2'].includes(r.stepId)).map((r) => `${r.stepId}_${r.num}:\n${String(findEntryIn(entries, r.key)?.content || '')}`).join('\n\n') : '';
    const sourceText = sources ? '\n\n【Chính văn nguồn tổng hợp】\n' + sources.slice(0, 24000) + (sources.length > 24000 ? '\n【Nguồn quá dài đã bị cắt ngắn, phần thiếu cần đọc theo mã số, không được đoán】' : '') : '';
    Object.assign(entry, {
        content: buildRegistryContent(stepId, records) + sourceText,
        comment: 'RUBY Viết thẻ · Kiến thức mã số (Tự động duy trì)',
        position: POS_AT_DEPTH, depth: 1, order: REGISTRY_ORDER,
        role: ROLE_SYSTEM, constant: true, disable: false,
    });
    return records;
}

/** Ghi một bản ghi (mới / cập nhật). Trả về {key, label, action} */
async function writeRecord(record, stepId, guard = sessionGuard()) {
    if (!getSettings().draftToBook) return null;
    guard();
    const qualified = record.num.match(/^([^_]+)_(.+)$/);
    if (qualified && getStep(qualified[1])) {
        stepId = qualified[1];
        record = { ...record, num: qualified[2] };
    }
    const book = await ensureDraftBook();
    guard();
    const data = await loadBookData(book);
    guard();
    const entries = data.entries;
    const step = getStep(stepId);
    const label = extractRecordLabel(record.yaml) || 'Chưa đặt tên';
    const names = extractRecordNames(record.yaml);
    const defaults = recordDefaults(stepId);

    let target = null;
    let action = record.action;

    if (record.action === 'update') {
        // Ưu tiên khớp chính xác theo mã số; mã số trống hoặc không khớp thì dự phòng theo độ tương đồng danh tính
        const exact = record.num ? findEntryIn(entries, recordKey(stepId, record.num)) : null;
        if (exact) {
            target = exact;
        } else {
            const sameStep = collectRecords(entries).filter((r) => r.stepId === stepId).map((r) => {
                const e = findEntryIn(entries, r.key);
                return { e, key: r.key, stored: Array.isArray(e?.key) ? e.key.slice(1) : [] };
            });
            // Bản ghi trùng nhiều tên nhất; nhiều bản ghi ngang nhau thì tạo mới, không đoán để khỏi ghi đè nhầm người
            const bestBy = (same) => {
                const score = (r) => names.filter((n) => r.stored.some((s) => same(s, n))).length;
                const top = Math.max(0, ...sameStep.map(score));
                const best = top ? sameStep.filter((r) => score(r) === top) : [];
                return { found: top > 0, hit: best.length === 1 ? best[0] : null };
            };
            // Trùng khít trước ("An" không được rơi vào "Anh Thư"), không có mới xét gần giống
            const exactName = bestBy((s, n) => normName(s) === normName(n));
            const hit = exactName.found ? exactName.hit : bestBy(namesSimilar).hit;
            if (hit) {
                target = hit.e;
                log(`[cardwriter] record update: matched ${hit.key} by name similarity (mã số ${record.num || '(trống)'} không khớp)`);
            }
            if (!target) {
                const num = record.num || nextRecordNum(entries, stepId);
                target = await ensureEntryIn(book, entries, recordKey(stepId, num));
                action = 'new';
            }
        }
    } else {
        // Mục mới: nếu mã số trùng bản ghi đã có thì xử lý như cập nhật (AI dùng lại mã số)
        const num = record.num || nextRecordNum(entries, stepId);
        const exists = findEntryIn(entries, recordKey(stepId, num));
        if (exists) {
            target = exists;
            action = 'update';
            log(`[cardwriter] record new: mã số ${num} đã tồn tại, xử lý như cập nhật`);
        } else {
            target = await ensureEntryIn(book, entries, recordKey(stepId, num));
        }
    }

    const primary = String(target.key?.[0] || '');
    if (!record.num) record.num = primary.slice(RECORD_PREFIX.length + stepId.length + 1);
    const oldExtras = Array.isArray(target.key) ? target.key.slice(1) : [];
    target.key = [...new Set([primary, ...oldExtras, ...names])];
    target.comment = `RUBY Bản ghi viết thẻ · ${stepId} · ${primary.slice(RECORD_PREFIX.length + stepId.length + 1)} · ${label}`;
    target.content = record.yaml;
    target.position = defaults.position;
    target.order = defaults.order;
    target.constant = defaults.constant;
    target.disable = defaults.disable;
    target.excludeRecursion = true;
    target.preventRecursion = true;

    await refreshRegistryEntry(book, entries, state.stepId || stepId);
    // Lưu kho trong bước kiểm kê: làm mới đồng bộ danh sách sổ trò chuyện để uid Ruby thấy luôn mới nhất
    if (isScanStep(stepId)) {
        await refreshInventoryEntry(book, entries, stepId === 'ScanChar' ? 'char' : 'chat');
    }
    guard();
    await saveBook(book, data);
    guard();
    state.draftCount += 1;
    log(`[cardwriter] record ${action === 'new' ? 'created' : 'updated'}: ${primary} (${label}) -> ${book}`);
    return { key: primary, label, action };
}

/** Cấp mã số khả dụng tiếp theo cho bước hiện tại (3 chữ số tăng dần) */
function nextRecordNum(entries, stepId) {
    const nums = collectRecords(entries)
        .filter((r) => r.stepId === stepId)
        .map((r) => parseInt(r.num, 10))
        .filter((n) => !isNaN(n));
    const next = (nums.length ? Math.max(...nums) : 0) + 1;
    return String(next).padStart(3, '0');
}

// ---------- Quản lý mục bước ----------

/** Nếu trình sửa sổ thế giới đang hiển thị cuốn sách này thì vẽ lại theo trạng thái mới nhất trên đĩa. */
function reloadEditorIfShowing(book) {
    try {
        const sel = $('#world_editor_select');
        if (!sel?.length) return;
        const selected = sel.find('option:selected')?.[0];
        if (!selected || selected.textContent !== book) return;
        sel.trigger('change');
    } catch { /* Trình sửa chưa mở hoặc không khả dụng */ }
}

function deleteEntriesByKeys(entries, keys) {
    const keySet = new Set(keys);
    let removed = 0;
    for (const [uid, e] of Object.entries(entries)) {
        if (Array.isArray(e?.key) && keySet.has(e.key[0])) {
            delete entries[uid];
            removed++;
        }
    }
    return removed;
}

async function setStepEntries(book, stepId) {
    const data = await loadBookData(book);
    const entries = data.entries;

    // Dọn tàn dư: mục chèn tạm phiên cũ, sản phẩm của bước đã gỡ (Step6.5/Step8), mục nháp v1
    const legacyKeys = [
        HOLD_KEY,
        ...LEGACY_STEP_IDS.flatMap((id) => {
            const sk = `RUBY写卡_${id.replace('.', '_')}`;
            return [sk, `${sk}_说明`, `${RECORD_PREFIX}${id}_`, `${LEGACY_DRAFT_PREFIX}${id}`];
        }),
    ];
    deleteEntriesByKeys(entries, legacyKeys);
    let legacyDraftRemoved = 0;
    for (const [uid, e] of Object.entries(entries)) {
        const primary = String(Array.isArray(e?.key) ? e.key[0] : '');
        if (primary.startsWith(LEGACY_DRAFT_PREFIX)) {
            delete entries[uid];
            legacyDraftRemoved++;
        }
    }

    // Tắt toàn bộ mục bước (gồm cả mục hướng dẫn)
    for (const s of CARDWRITER_DATA.steps) {
        const key = stepKey(s);
        for (const k of [key, `${key}_说明`]) {
            const e = findEntryIn(entries, k);
            if (e) e.disable = true;
        }
    }

    if (stepId) {
        const step = getStep(stepId);
        if (step) {
            const key = stepKey(step);
            const entry = await ensureEntryIn(book, entries, key);
            Object.assign(entry, {
                content: step.instruction,
                comment: `RUBY Viết thẻ · ${step.id} ${step.name}`,
                position: POS_AT_DEPTH, depth: 1, order: 600,
                role: ROLE_SYSTEM, constant: true, disable: false,
            });

            if (getSettings().showGuide && step.guide) {
                const gEntry = await ensureEntryIn(book, entries, `${key}_说明`);
                Object.assign(gEntry, {
                    content: step.guide,
                    comment: `RUBY Viết thẻ · ${step.id} Hướng dẫn (Đồng bộ bong bóng)`,
                    position: POS_AT_DEPTH, depth: 1, order: GUIDE_ORDER,
                    role: ROLE_SYSTEM, constant: true, disable: false,
                });
            }
        }
    }

    // Lộ trình quy trình + Kiến thức mã số: chèn thường trực, làm mới theo trạng thái hiện tại
    await refreshRoadmapEntry(book, entries, stepId);
    await refreshRegistryEntry(book, entries, stepId);

    // Bước đặc biệt (ScanChar/ScanChat): dùng code kiểm kê sổ thế giới tương ứng → kiến thức thường trực 【Hiện trạng sổ thế giới】
    if (isScanStep(stepId)) {
        await refreshInventoryEntry(book, entries, stepId === 'ScanChar' ? 'char' : 'chat');
    } else {
        const inventory = findEntryIn(entries, INVENTORY_KEY);
        if (inventory) inventory.disable = true;
    }

    // ★ Cam kết nguyên tử đợt hai: bật trạng thái cuối của bước mục tiêu
    await saveBook(book, data);
    reloadEditorIfShowing(book);

    if (legacyDraftRemoved) {
        log(`[cardwriter] removed ${legacyDraftRemoved} legacy v1 draft entries`);
    }

    // Nhật ký kiểm chứng
    const verify = [];
    for (const e of Object.values(data.entries)) {
        if (Array.isArray(e?.key) && e.key.some((k) => String(k).startsWith(STEP_PREFIX) || k === RULES_KEY || k === PERSONA_KEY || k === REGISTRY_KEY || k === ROADMAP_KEY || k === INVENTORY_KEY)) {
            if (!e.disable) verify.push(`${e.key[0]}(${String(e.content || '').length}ch)`);
        }
    }
    log(`[cardwriter] step entries active: ${stepId || 'none'} | injecting: ${verify.join(' | ') || 'nothing'}`);
}

// ---------- Lộ trình ----------

function buildRoadmapContent(stepId) {
    const mainSteps = CARDWRITER_DATA.steps.filter((s) => !s.tool);
    const overview = CARDWRITER_DATA.steps.find((s) => s.id === 'Overview');
    const lines = ['【RUBY Viết thẻ · Lộ trình quy trình】 (Mục này do RUBY tự động duy trì, cấm nhắc lại toàn bộ lộ trình trong phản hồi)', 'Quy trình viết thẻ đầy đủ:'];
    mainSteps.forEach((s, i) => {
        lines.push(`${i + 1}. ${s.id} ${s.name}——${s.brief}`);
    });
    lines.push(`Cuối. ${overview.id} ${overview.name} — ${overview.brief} (Tác giả vào thủ công)`, '');
    const cur = getStep(stepId);
    if (!cur) {
        lines.push('Hiện tại: Không có bước đang hoạt động.');
    } else {
        const idx = mainSteps.findIndex((s) => s.id === stepId);
        const total = mainSteps.length;
        if (cur.id === 'Overview') {
            lines.push(`Hiện tại: Giai đoạn tổng hợp (${overview.name}). ${overview.brief}.`);
        } else if (idx >= 0) {
            lines.push(`Hiện tại: Bước ${idx + 1}/${total} — ${cur.id} ${cur.name}, ${cur.brief}.`);
            lines.push('Mỗi bước đều có thể làm lặp lại: sản phẩm lưu kho theo bản ghi, RUBY không tự động chuyển tiếp. Khi tác giả nói chuyển thì xuất <ruby切换/>; khi nhảy bước rõ ràng hãy dùng mục tiêu thật, VD: <ruby切换 步骤="Step3"/>. StepX là công cụ tự kiểm, không phải phần giữ chỗ; chỉ hai bước Scan bắt buộc vào thủ công.');
        } else {
            lines.push(`Hiện tại: ${cur.id} ${cur.name} — ${cur.brief} (${cur.special ? 'Bước đặc biệt, chỉ vào thủ công; bấm lại thẻ bước để làm mới kiểm kê' : 'Bước công cụ, không nằm trong chuỗi chính'}).`);
        }
    }
    return lines.join('\n');
}

async function refreshRoadmapEntry(book, entries, stepId) {
    const entry = await ensureEntryIn(book, entries, ROADMAP_KEY);
    Object.assign(entry, {
        content: buildRoadmapContent(stepId),
        comment: 'RUBY Viết thẻ · Lộ trình quy trình (Tự động duy trì)',
        position: POS_AT_DEPTH, depth: 1, order: 450,
        role: ROLE_SYSTEM, constant: true, disable: false,
    });
}

// ---------- Kiểm kê hiện trạng sổ thế giới (Bước đặc biệt ScanChar / ScanChat) ----------

const POS_LABELS = { 0: '角色前', 1: '角色后', 4: 'D0' };
const ROLE_NAMES = ['system', 'user', 'assistant'];

function posLabelOf(entry) {
    const pos = entry?.position;
    const name = pos === 4 ? `@D${entry.depth ?? 4}` : (POS_LABELS[pos] ?? `Vị trí ${pos ?? '?'}`);
    if (pos === 4 && typeof entry?.role === 'number' && entry.role > 0) {
        return `${name}·${ROLE_NAMES[entry.role] || entry.role}`;
    }
    return name;
}

function isRubyProcessEntry(primary) {
    return primary === RULES_KEY || primary === PERSONA_KEY || primary === APPENDIX_KEY || primary === HOLD_KEY ||
        primary === ROADMAP_KEY || primary === REGISTRY_KEY || primary === INVENTORY_KEY ||
        primary.startsWith(STEP_PREFIX);
}

/** Kiểm kê entries của một cuốn sách thành danh sách dễ đọc (uid / tên mục / từ khóa / vị trí / đèn / xác suất / xem trước) */
function buildInventoryContent(scope, bookName, entries) {
    const scopeName = scope === 'char' ? 'Sổ thế giới chính, mã 主世界书' : 'Sổ thế giới trò chuyện, mã 聊天世界书';
    const lines = [
        '【RUBY Viết thẻ · Hiện trạng sổ thế giới】 (Mục này do code RUBY tự động duy trì, cấm nhắc lại nguyên đoạn trong phản hồi)',
        `Phạm vi kiểm kê: 《${bookName}》 (${scopeName}) · Tổng ${Object.keys(entries).length} mục`,
        '',
    ];
    const sorted = Object.entries(entries)
        .map(([uid, e]) => ({ uid: parseInt(uid, 10), e }))
        .sort((a, b) => a.uid - b.uid);
    for (const { uid, e } of sorted) {
        const keys = (Array.isArray(e?.key) ? e.key : []).map(String).filter(Boolean);
        const sec = (Array.isArray(e?.keysecondary) ? e.keysecondary : []).map(String).filter(Boolean);
        const comment = String(e?.comment || '').trim();
        const primary = keys[0] || '';
        const content = String(e?.content || '');
        const preview = content.replace(/\s+/g, ' ').trim().slice(0, 60);
        const light = e?.disable ? 'Tắt (关闭)' : (e?.constant ? 'Đèn xanh dương (蓝灯)' : (e?.vectorized ? 'Đèn vector' : 'Đèn xanh lá (绿灯)'));
        const prob = e?.useProbability && typeof e?.probability === 'number' && e.probability < 100 ? ` · Xác suất ${e.probability}%` : '';
        const sel = sec.length ? ` · Từ phụ ${e?.selective ? ['AND ANY', 'NOT ALL', 'NOT ANY', 'AND ALL'][e.selectiveLogic ?? 0] || 'Logic không rõ' : 'Chưa hiệu lực'}` : '';
        lines.push(`uid=${uid} · ${comment || primary || '(Chưa đặt tên)'}${isRubyProcessEntry(primary) ? ' · (Mục quy trình RUBY, cấm tham chiếu trong danh sách tổng hợp)' : ''}`);
        lines.push(`  Từ khóa [${keys.join(', ')}]${sec.length ? ` · Từ khóa phụ [${sec.join(', ')}]` : ''} · ${posLabelOf(e)} · Thứ tự ${e?.order ?? '?'} · ${light}${sel}${prob}${content.length ? ` · Nội dung ${content.length} chữ` : ' · Không có nội dung'}`);
        if (preview) lines.push(`  Xem trước: ${preview}…`);
    }
    lines.push('');
    lines.push('Đèn chỉ là trạng thái cấu hình, không có nghĩa chắc chắn kích hoạt trong lời nhắc lần này. Mục trong danh sách tổng hợp phải là đối tượng: {"书":"主世界书","uid":5} hoặc {"记录":"主世界书:N"}/{"记录":"聊天世界书:N"}; bỏ trống trường sẽ giữ nguyên theo nguồn.');
    const content = lines.join('\n');
    return content.length > 24000 ? content.slice(0, 24000) + '\n【Kiểm kê quá dài, đã cắt ngắn; mục bị thiếu vui lòng tra cứu đúng tên sách và uid, không được đoán】' : content;
}

/**
 * Kiểm kê và ghi mục kiến thức thường trực 【Hiện trạng sổ thế giới】.
 * scope='char' quét sổ thế giới chính của thẻ hiện tại; scope='chat' quét sổ thế giới trò chuyện hiện tại (phiên viết thẻ chính là sổ nháp).
 * Mục sau khi tạo được chèn thường trực (không tắt khi rời bước), vào lại bước quét sẽ làm mới.
 */
async function refreshInventoryEntry(book, entries, scope) {
    let scanName = '';
    let scanEntries = null;
    let error = '';
    if (scope === 'char') {
        try { scanName = String(await st('/getcharbook')).trim(); } catch { /* Không có sổ thế giới chính */ }
        if (!scanName) {
            error = 'Thẻ nhân vật hiện tại chưa gắn sổ thế giới chính (hoặc không đọc được) — không có mục sẵn có để kiểm kê; nếu tác giả có tệp thiết lập, hãy dùng bước thông thường để lưu bản ghi.';
        } else {
            try {
                const d = await loadBookData(scanName);
                scanEntries = d.entries;
            } catch (e) {
                error = `Đọc sổ thế giới chính thất bại: ${e.message}`;
            }
        }
    } else {
        scanName = book;
        scanEntries = entries;
    }
    const content = error || buildInventoryContent(scope, scanName || '(Không có)', scanEntries || {});
    const entry = await ensureEntryIn(book, entries, INVENTORY_KEY);
    Object.assign(entry, {
        content,
        comment: `RUBY Viết thẻ · Hiện trạng sổ thế giới (Kiểm kê ${scope === 'char' ? 'Sổ thế giới chính' : 'Sổ thế giới trò chuyện'}, tự động duy trì)`,
        position: POS_AT_DEPTH, depth: 1, order: 470,
        role: ROLE_SYSTEM, constant: true, disable: false,
    });
    log(`[cardwriter] inventory refreshed: ${scope === 'char' ? 'char' : 'chat'} book "${scanName}" (${error ? 'error' : Object.keys(scanEntries || {}).length + ' entries'})`);
    return entry;
}

// ---------- Chuyển bước & Phiên ----------

/** Lõi chuyển bước nội bộ (không có khóa busy): dùng cho handleGenerationEnded thực thi dấu chuyển bước sau khi lưu bản ghi */
async function applyStepSwitch(stepId) {
    const guard = sessionGuard();
    const book = await ensureDraftBook();
    guard();
    await setStepEntries(book, stepId);
    guard();
    state.stepId = stepId;
    state.lastStepId = stepId;
    state.lastAction = `Dấu chuyển bước → ${stepId} ${getStep(stepId)?.name || ''}`;
    await writeProgress({ stepId, stepName: getStep(stepId)?.name || '' });
    notify('info', `RUBY Viết thẻ: Đã tự động chuyển sang ${stepId} ${getStep(stepId)?.name || ''}`);
}

export async function switchStep(stepId, { manual = false } = {}) {
    if (state.busy) return false;
    if (!state.active) {
        state.lastError = 'Phiên viết thẻ chưa kích hoạt';
        emitState();
        return false;
    }
    const step = getStep(stepId);
    if (stepId && !step) {
        state.lastError = `Bước không xác định: ${stepId}`;
        emitState();
        return false;
    }
    const guard = sessionGuard();
    state.busy = true;
    try {
        const book = await ensureDraftBook();
        guard();
        await setStepEntries(book, stepId);
        guard();
        state.stepId = stepId;
        state.lastStepId = stepId;
        state.lastAction = `Chuyển ${manual ? 'thủ công' : 'tự động'} → ${stepId || 'Kết thúc'}`;
        await writeProgress({ stepId, stepName: step?.name || '' });
        emitState();
        notify('info', `RUBY Viết thẻ: Đã chuyển sang ${stepId ? `${stepId} ${step?.name}` : 'Chờ'}`);
        return true;
    } catch (e) {
        if (!guard.isCurrent()) return false;
        state.lastError = e.message;
        warn(`[cardwriter] switchStep failed: ${e.message}`);
        emitState();
        return false;
    } finally {
        state.busy = false;
        if (capturePending && state.active) scheduleCapture();
    }
}

export async function startSession(stepId = 'StepW') {
    if (isAgentMode()) { state.lastError = 'Vui lòng chuyển sang chế độ viết thẻ theo bước trước'; emitState(); return false; }
    if (state.busy) return false;
    if (!getStep(stepId)) { state.lastError = `Bước không xác định: ${stepId}`; emitState(); return false; }
    if (!ctx()?.chat) {
        state.lastError = 'Vui lòng mở một cuộc trò chuyện trước';
        emitState();
        return false;
    }
    const guard = sessionGuard();
    state.busy = true;
    try {
        const book = await ensureDraftBook();
        guard();
        await setupBaseEntries(book);
        guard();
        await setStepEntries(book, stepId);
        guard();
        const c = ctx();
        Object.assign(state, {
            active: true,
            stepId,
            lastStepId: stepId,
            // Con trỏ tầng tính từ cuối cuộc trò chuyện hiện tại: chỉ bắt các tầng mới sau khi bắt đầu phiên, không chạy lại tầng lịch sử
            // (danh sách tổng hợp trong lịch sử được scanAndPromptManifest quét bù theo mực nước manifestPrompted)
            lastHandledMessage: Array.isArray(c?.chat) ? c.chat.length - 1 : -1,
            lastError: null,
            lastAction: `Bắt đầu phiên → ${stepId}`,
            draftCount: 0,
            startedAt: Date.now(),
        });
        await writeProgress({ stepId, stepName: getStep(stepId)?.name || '', book });
        emitState();
        notify('success', `Phiên viết thẻ RUBY đã bắt đầu (${stepId} ${getStep(stepId)?.name || ''}), đã chèn quy tắc và lộ trình`);
        setTimeout(() => { scanAndPromptManifest().catch(() => { }); }, 0);
        return true;
    } catch (e) {
        if (!guard.isCurrent()) return false;
        state.lastError = e.message;
        warn(`[cardwriter] startSession failed: ${e.message}`);
        emitState();
        return false;
    } finally {
        state.busy = false;
        if (capturePending && state.active) scheduleCapture();
    }
}

export async function endSession({ keepDrafts = true } = {}) {
    if (state.busy) return false;
    const guard = sessionGuard();
    state.busy = true;
    try {
        const book = await ensureDraftBook();
        const data = await loadBookData(book);
        guard();
        if (!keepDrafts) {
            for (const [uid, e] of Object.entries(data.entries)) {
                const k = Array.isArray(e?.key) ? e.key[0] : '';
                if (k === RULES_KEY || k === PERSONA_KEY || k === APPENDIX_KEY || k === HOLD_KEY || k === ROADMAP_KEY || k === REGISTRY_KEY || k === INVENTORY_KEY ||
                    k.startsWith(STEP_PREFIX) || k.startsWith(RECORD_PREFIX) || k.startsWith(LEGACY_DRAFT_PREFIX)) {
                    delete data.entries[uid];
                }
            }
        } else {
            const offKeys = new Set([RULES_KEY, PERSONA_KEY, APPENDIX_KEY, ROADMAP_KEY, REGISTRY_KEY, INVENTORY_KEY]);
            for (const s of CARDWRITER_DATA.steps) {
                offKeys.add(stepKey(s));
                offKeys.add(`${stepKey(s)}_说明`);
            }
            for (const e of Object.values(data.entries)) {
                if (Array.isArray(e?.key) && offKeys.has(e.key[0])) e.disable = true;
            }
        }
        await saveBook(book, data);
        guard();
        reloadEditorIfShowing(book);
        Object.assign(state, {
            active: false,
            stepId: null,
            lastStepId: null,
            lastHandledMessage: -1,
            lastAction: keepDrafts ? 'Kết thúc phiên (giữ lại bản ghi)' : 'Kết thúc phiên (đã xóa sạch mục)',
        });
        clearProgress();
        emitState();
        notify('info', keepDrafts ? 'Phiên viết thẻ RUBY đã kết thúc, bản ghi được giữ lại trong sổ thế giới trò chuyện' : 'Phiên viết thẻ RUBY đã kết thúc, đã xóa sạch các mục viết thẻ');
        return true;
    } catch (e) {
        if (!guard.isCurrent()) return false;
        state.lastError = e.message;
        warn(`[cardwriter] endSession failed: ${e.message}`);
        emitState();
        return false;
    } finally {
        state.busy = false;
        if (capturePending && state.active) scheduleCapture();
    }
}

// ---------- Tổng hợp thẻ nhân vật ----------

const POS_MAP = { '角色前': 0, '角色后': 1, 'D0': 4 };
const positionOf = (entry) => Number.isInteger(entry.位置) ? entry.位置 : (POS_MAP[entry.位置 || '角色前'] ?? 0);

function sanitizeDownloadName(name) {
    return String(name || 'TheNhanVat').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
}

function validateManifest(manifest) {
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || !Array.isArray(manifest.条目)) throw new Error('Danh sách tổng hợp phải chứa mảng mục (条目)');
    if (manifest.卡名 != null && typeof manifest.卡名 !== 'string') throw new Error('Tên thẻ (卡名) phải là chuỗi');
    if (manifest.分析任务 != null && !Array.isArray(manifest.分析任务)) throw new Error('Tác vụ phân tích (分析任务) phải là mảng');
    const stringList = (value, label) => {
        if (value != null && (!Array.isArray(value) || value.some((s) => typeof s !== 'string'))) throw new Error(`${label} phải là mảng chuỗi`);
    };
    for (const entry of manifest.条目) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Mỗi phần tử trong mảng mục phải là đối tượng, hãy dùng {书, uid} hoặc {记录:"TênSách:uid"}');
        if (entry.条目名 != null && typeof entry.条目名 !== 'string') throw new Error('Tên mục (条目名) phải là chuỗi');
        if (entry.启用 != null && typeof entry.启用 !== 'boolean') throw new Error('Bật (启用) phải là giá trị boolean');
        stringList(entry.关键词, '关键词'); stringList(entry.副关键词, '副关键词');
        if (entry.位置 != null && !Object.hasOwn(POS_MAP, entry.位置) && !(Number.isInteger(entry.位置) && entry.位置 >= 0 && entry.位置 <= 8)) throw new Error(`Vị trí mục không được hỗ trợ: ${entry.位置}`);
        if (entry.灯位 != null && !['蓝灯', '绿灯', '关闭'].includes(entry.灯位)) throw new Error(`Trạng thái đèn không được hỗ trợ: ${entry.灯位}`);
        for (const key of ['顺序', '深度']) if (entry[key] != null && (!Number.isInteger(entry[key]) || entry[key] < 0)) throw new Error(`${key} phải là số nguyên không âm`);
    }
    for (const task of manifest.分析任务 || []) {
        if (!task || typeof task !== 'object' || typeof task.任务名 !== 'string' || !task.任务名.trim() || typeof task.提示词条目名 !== 'string' || !task.提示词条目名.trim()) throw new Error('Tác vụ phân tích phải điền chuỗi tên tác vụ và tên mục lời nhắc');
        if (task.输出条目名 != null && typeof task.输出条目名 !== 'string') throw new Error('Tên mục đầu ra (输出条目名) phải là chuỗi');
        stringList(task.参考条目, '参考条目'); stringList(task.捕捉关键词, '捕捉关键词');
        if (task.周期位置 != null && (!Number.isInteger(task.周期位置) || task.周期位置 < 1)) throw new Error('Vị trí chu kỳ (周期位置) phải là số nguyên dương');
    }
    if (!manifest.条目.length && !manifest.分析任务?.length) throw new Error('Danh sách tổng hợp không có mục hay tác vụ phân tích nào');
}

function manifestSummary(manifest) {
    const entries = manifest.条目 || [];
    const tasks = manifest.分析任务 || [];
    const nameOf = (e) => e.条目名 || (e.uid != null ? `${e.书 || 'Sách'}:${e.uid}` : (e.记录 || 'Chưa đặt tên'));
    return [
        `Tên thẻ: ${manifest.卡名 || '(Chưa đặt tên)'}`,
        `Mục (${entries.length}): ${entries.map((e) => `${nameOf(e)}[${(e.关键词 || []).join('/')}]·${e.位置 || '角色前'}${e.顺序 != null ? '#' + e.顺序 : ''}·${e.灯位 || '蓝灯'}`).join('; ') || '(Không có)'}`,
        `Tác vụ phân tích (${tasks.length}): ${tasks.map((t) => `${t.任务名} (Bắt: ${(t.捕捉关键词 || []).join('/')})`).join('; ') || '(Không có)'}`,
    ].join('\n');
}

/** Hộp xác nhận tổng hợp: phát hiện danh sách tổng hợp → Tải ngay / Sửa thêm. Trả về Promise<'build'|'chat'> */
function showBuildConfirm(manifest) {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.id = 'ruby_cw_confirm';
        overlay.innerHTML = `
            <div class="cw-confirm-card">
                <div class="cw-confirm-title">📦 Thẻ đã viết xong: ${sanitizeDownloadName(manifest.卡名)}</div>
                <div class="cw-confirm-body"><pre style="white-space:pre-wrap;font-size:12px;margin:0;">${String(manifestSummary(manifest)).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))}</pre></div>
                <div class="cw-confirm-body">Phát hiện danh sách tổng hợp — có tổng hợp và tải xuống ngay bây giờ không?<br>Sau khi xác nhận: sắp xếp sổ thế giới trò chuyện thành mục sạch · ghi bộ cấu hình RubyAnalyzer · tải xuống thẻ nhân vật v3 JSON.</div>
                <div class="cw-confirm-actions">
                    <button class="cw-btn cw-btn-green" data-choice="build">📦 Tải ngay</button>
                    <button class="cw-btn cw-btn-outline" data-choice="chat">💬 Sửa thêm</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);
        const done = (choice) => {
            cancelBuildConfirm = null;
            overlay.remove();
            document.removeEventListener('keydown', onKey);
            resolve(choice);
        };
        cancelBuildConfirm = () => done('chat');
        const onKey = (e) => {
            if (e.key === 'Escape') done('chat');
        };
        document.addEventListener('keydown', onKey);
        overlay.querySelector('[data-choice="build"]')?.addEventListener('click', () => done('build'));
        overlay.querySelector('[data-choice="chat"]')?.addEventListener('click', () => done('chat'));
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) done('chat');
        });
    });
}

/** Dựng mục thẻ v3 từ mục bản ghi (đồng dạng v3 với build-card.js); khi tham chiếu mục sẵn có, các trường không ghi đè giữ nguyên theo nguồn */
function buildCardEntry(index, mEntry) {
    const position = positionOf(mEntry);
    const positionStr = position === 4 ? 'at_depth' : (position === 1 ? 'after_char' : 'before_char');
    const light = mEntry.灯位 === '蓝灯';
    const disabled = mEntry.灯位 === '关闭' || mEntry.启用 === false;
    const keys = [...new Set(mEntry._source ? (mEntry.关键词 || []) : [mEntry.条目名, ...(mEntry.关键词 || [])])].filter(Boolean);
    const depth = typeof mEntry.深度 === 'number' ? mEntry.深度 : (mEntry.位置 === 'D0' ? 0 : 4);
    const src = mEntry._source || null;
    const ROLE_MAP = { system: 0, user: 1, assistant: 2 };
    const role = typeof mEntry.角色 === 'number' ? mEntry.角色
        : (ROLE_MAP[mEntry.角色] ?? (src && typeof src.role === 'number' ? src.role : 0));
    const selective = src ? (mEntry._hasExplicitSec || !!src.selective) : true;
    const result = {
        id: index,
        keys,
        secondary_keys: (mEntry.副关键词 || []).filter(Boolean),
        comment: mEntry.条目名,
        content: mEntry._content,
        constant: light,
        selective,
        use_regex: true,
        enabled: !disabled,
        position: positionStr,
        insertion_order: typeof mEntry.顺序 === 'number' ? mEntry.顺序 : 100,
        extensions: {
            ...src?.extensions,
            position,
            exclude_recursion: src ? !!src.excludeRecursion : true,
            display_index: index,
            probability: src && typeof src.probability === 'number' ? src.probability : 100,
            useProbability: src ? !!src.useProbability : true,
            depth,
            selectiveLogic: src && typeof src.selectiveLogic === 'number' ? src.selectiveLogic : 0,
            prevent_recursion: src ? !!src.preventRecursion : true,
            delay_until_recursion: src?.delayUntilRecursion ?? false,
            role,
            vectorized: src ? !!src.vectorized : false,
        },
    };
    if (src) for (const field of ['outletName', 'group', 'groupOverride', 'groupWeight', 'scanDepth', 'caseSensitive', 'matchWholeWords', 'useGroupScoring', 'automationId', 'sticky', 'cooldown', 'delay', 'triggers', 'ignoreBudget', 'matchPersonaDescription', 'matchCharacterDescription', 'matchCharacterPersonality', 'matchCharacterDepthPrompt', 'matchScenario', 'matchCreatorNotes']) {
        if (src[field] !== undefined) result.extensions[field.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase())] = src[field];
    }
    return result;
}

/** Dựng preset RubyAnalyzer từ manifest.分析任务 */
function buildRubyAnalyzer(manifest) {
    const tasksSrc = manifest.分析任务 || [];
    const pool = [];
    const poolVarOf = new Map();
    for (const t of tasksSrc) {
        for (const ref of (t.参考条目 || [])) {
            if (!poolVarOf.has(ref)) {
                poolVarOf.set(ref, `ref_item_${pool.length}${Math.random().toString(36).slice(2, 5)}`);
                pool.push({ entryKey: ref, varName: poolVarOf.get(ref), label: ref });
            }
        }
    }
    const tasks = tasksSrc.map((t, i) => {
        const id = i + 1;
        const refs = [...(t.参考条目 || []).map((r) => poolVarOf.get(r)).filter(Boolean), 'constraintLibrary'];
        return {
            id,
            displayName: String(t.任务名 || `Tác vụ ${id}`),
            triggerFloors: [],
            cyclePositions: [typeof t.周期位置 === 'number' ? t.周期位置 : (i + 1) * 2],
            promptKey: String(t.提示词条目名 || ''),
            outputKey: String(t.输出条目名 || `${t.任务名}_ĐầuRa`),
            extraKeys: String((t.捕捉关键词 || [])[0] || ''),
            outputVarName: `task_${id}_Output`,
            enableJailbreak: true,
            outputConstant: false,
            outputDisable: 0,
            selective: false,
            selectiveKeysEnabled: false,
            selectiveKeys: [],
            noRecursion: false,
            position: 1,
            depth: 4,
            order: 9 + id,
            useReferences: refs,
            useOutputs: [`task_${id}_Output`],
            keywordScanEnabled: (t.捕捉关键词 || []).length > 0,
            keywordScanKeywords: (t.捕捉关键词 || []).map(String),
            characters: [],
            enabled: true,
        };
    });
    return {
        charName: String(manifest.卡名 || ''),
        summaryProvider: null,
        yuzukiIncludePlot: false,
        activePresetId: 'preset_generated_1',
        jailbreak: null,
        gen: null,
        customContentTags: null,
        presets: [{
            id: 'preset_generated_1',
            name: 'Bộ 1',
            tasks,
            referencePool: pool,
            startupTask: {
                enabled: false,
                displayName: 'Phân tích mở đầu',
                triggerFloors: [1, 2],
                cyclePositions: [1, 2],
                promptKey: '',
                outputKey: '',
                extraKeys: '',
                outputVarName: 'startupOutput',
                enableJailbreak: true,
                outputConstant: false,
                outputDisable: 0,
                selective: false,
                selectiveKeysEnabled: false,
                selectiveKeys: [],
                noRecursion: false,
                position: 0,
                depth: 4,
                order: 100,
                useReferences: [],
                useOutputs: [],
                keywordScanEnabled: false,
                keywordScanKeywords: [],
                characters: [],
            },
            director: {
                enabled: false,
                displayName: 'Chế độ đạo diễn',
                cycleLength: 2,
                aggressive: true,
                minSpacing: 0,
                retryLimit: 2,
                planKey: 'ruby导演计划',
                useReferences: [],
            },
        }],
    };
}

/** Tải xuống tệp văn bản */
function downloadJson(fileName, text) {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/**
 * Khung kết quả tổng hợp: tải tự động có thể bị môi trường chặn (trình duyệt di động / iframe sandbox / không có ngữ cảnh thao tác),
 * bật khung kết quả kèm liên kết tải thật để dự phòng — người dùng nhấn liên kết để lưu thủ công.
 * Đồng thời giải thích việc sắp xếp sổ thế giới là một phần của tổng hợp (hành vi thiết kế), tránh hiểu nhầm "sách bị đổi mà không nhận được thẻ".
 */
function showComposeResult(fileName, text, stats) {
    try {
        const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
        const overlay = document.createElement('div');
        overlay.id = 'ruby_cw_confirm';
        const safe = sanitizeDownloadName(fileName).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        overlay.innerHTML = `
            <div class="cw-confirm-card">
                <div class="cw-confirm-title">✅ Đã tổng hợp thẻ nhân vật: ${safe}</div>
                <div class="cw-confirm-body">Tổng hợp hoàn tất: ${stats.entryCount} mục · ${stats.taskCount} tác vụ phân tích.<br>Sổ thế giới trò chuyện đã được đồng bộ sắp xếp thành mục sạch (hành vi thiết kế khi tổng hợp).<br>Tệp JSON đáng lẽ đã tự động tải xuống — nếu trình duyệt không phản hồi (thường gặp trên di động), hãy bấm nút bên dưới để lưu thủ công.</div>
                <div class="cw-confirm-actions">
                    <a class="cw-btn cw-btn-green" href="${url}" download="${safe}.json" style="text-decoration:none;text-align:center;display:flex;align-items:center;justify-content:center;">💾 Lưu ${safe}.json</a>
                    <button class="cw-btn cw-btn-outline" data-choice="close">Đóng</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);
        const close = () => {
            overlay.remove();
            setTimeout(() => URL.revokeObjectURL(url), 60 * 1000);
        };
        overlay.querySelector('[data-choice="close"]')?.addEventListener('click', close);
        setTimeout(close, 10 * 60 * 1000);
    } catch { /* Lỗi khung kết quả không ảnh hưởng luồng chính */ }
}

/**
 * Tổng hợp thẻ nhân vật: sắp xếp bản ghi thành thành phẩm theo manifest.
 * ① Sổ thế giới trò chuyện → mục sạch (tên chuẩn / từ khóa / vị trí / đèn), xóa các bản ghi không tham chiếu và mục quy trình
 * ② Sinh preset RubyAnalyzer theo tác vụ phân tích
 * ③ Tải xuống nhân vật v3 JSON
 */
async function buildCharacterCardFromManifest(manifest, guard = sessionGuard()) {
    guard();
    validateManifest(manifest);
    manifest = JSON.parse(JSON.stringify(manifest));
    const book = await ensureDraftBook();
    const data = await loadBookData(book);
    const records = collectRecords(data.entries);
    const recordOf = (ref) => {
        const m = String(ref || '').match(/^([^_]+)_(.+)$/);
        if (!m) return null;
        const key = `${RECORD_PREFIX}${m[1]}_${m[2]}`;
        const rec = records.find((r) => r.key === key);
        return rec ? findEntryIn(data.entries, key) : null;
    };
    const contentOf = (entry) => String(entry?.content ?? '');

    // ---- Tham chiếu mục sẵn có: "Sách:uid" của Sổ thế giới chính / Sổ thế giới trò chuyện / tên sách bất kỳ (sách nhập toàn cục) ----
    let charBookName = '';
    try { charBookName = String(await st('/getcharbook')).trim(); } catch { /* Không có sổ thế giới chính */ }
    const bookDataCache = new Map([['聊天世界书', data]]);
    const getBookData = async (scope) => {
        guard();
        if (bookDataCache.has(scope)) return bookDataCache.get(scope);
        let d = null;
        try {
            if (scope === '主世界书') {
                if (charBookName) d = await loadBookData(charBookName);
            } else {
                d = await loadBookData(scope); // Tên sách bất kỳ: sổ thế giới nhập toàn cục, không cần gắn kết
            }
            if (d && (!d.entries || Object.keys(d.entries).length === 0)) d = null; // Không tồn tại / sách rỗng đều coi là không có sách này
        } catch { guard(); d = null; }
        guard();
        bookDataCache.set(scope, d);
        return d;
    };
    const normalizeScope = (raw) => {
        if (raw === book || raw === '聊天世界书' || /^(chat\s*book|sổ thế giới trò chuyện)$/i.test(raw)) return '聊天世界书';
        if (raw === charBookName || raw === '主世界书' || /^((char|character)\s*book|sổ thế giới chính)$/i.test(raw)) return '主世界书';
        return raw;
    };
    const parseBookRef = (ref) => {
        if (ref && typeof ref === 'object' && ref.uid != null) {
            const raw = String(ref.书 || ref.book || ref.source || '').trim();
            const uid = Number(ref.uid);
            if (!raw || !/^\d+$/.test(String(ref.uid)) || !Number.isSafeInteger(uid)) return null;
            return { scope: normalizeScope(raw), uid };
        }
        const m = String(ref || '').match(/^(.+?)\s*[:：]\s*#?(\d+)\s*$/);
        if (!m || !m[1].trim()) return null;
        return { scope: normalizeScope(m[1].trim()), uid: Number(m[2]) };
    };
    /** Phân giải thống nhất (bất đồng bộ): tham chiếu bản ghi → nội dung bản ghi nháp; tham chiếu Sách:uid → nội dung mục sẵn có + dữ liệu nguồn (để kế thừa mặc định) */
    const resolveRef = async (ref) => {
        const pr = parseBookRef(ref);
        if (pr) {
            const d = await getBookData(pr.scope);
            if (!d) return { notFoundBook: pr };
            const hit = d.entries[pr.uid];
            if (!hit) return { notFoundUid: pr };
            return { content: String(hit.content ?? ''), source: hit, bookRef: pr };
        }
        const rec = recordOf(ref);
        if (!rec) return null;
        return { content: contentOf(rec), source: null, bookRef: null, recordUid: rec.uid };
    };
    const refDisplay = (ref) => {
        if (ref && typeof ref === 'object') return `${ref.书 || 'Sách'}:${ref.uid}`;
        return String(ref ?? '');
    };
    const resolveInto = async (holder, refField, required = false) => {
        const ref = refField ? holder[refField] : (holder.uid != null ? { 书: holder.书, uid: holder.uid } : holder.记录);
        if (ref == null || ref === '') {
            if (required) missing.push(`${refField || 'Mục'} chưa chỉ định nguồn`);
            return !required;
        }
        const r = await resolveRef(ref);
        guard();
        if (!r) { missing.push(refDisplay(ref)); return false; }
        if (r.notFoundBook) { missing.push(`${r.notFoundBook.scope}:${r.notFoundBook.uid} (Sổ thế giới 《${r.notFoundBook.scope}》 không tồn tại hoặc trống)`); return false; }
        if (r.notFoundUid) { missing.push(`${r.notFoundUid.scope}:${r.notFoundUid.uid} (Cuốn sách này không có uid này)`); return false; }
        // Tham chiếu sổ trò chuyện trúng mục quy trình RUBY (quy tắc/nhân vật/lộ trình...) → từ chối, tránh tổng hợp nhầm thẻ rác khi gắn nhầm sách
        if (r.bookRef?.scope === '聊天世界书') {
            const primary = String(Array.isArray(r.source?.key) ? r.source.key[0] : '');
            if (isRubyProcessEntry(primary)) {
                missing.push(`聊天世界书:${r.bookRef.uid} (Mục quy trình RUBY, cấm tham chiếu)`);
                return false;
            }
        }
        holder._content = r.content;
        holder._source = r.source;
        holder._bookRef = r.bookRef;
        holder._recordUid = r.recordUid;
        return true;
    };

    // Phân giải tham chiếu + kiểm tra thiếu (mục / tác vụ phân tích / nguồn mô tả nhân vật / nguồn lời mở đầu)
    const missing = [];
    for (const mEntry of (manifest.条目 || [])) await resolveInto(mEntry, null, true);
    for (const t of (manifest.分析任务 || [])) await resolveInto(t, '记录', true);
    await resolveInto(manifest, '角色描述来源');
    const description = manifest._content || '';
    manifest._content = undefined;
    await resolveInto(manifest, '开场白来源');
    const first_mes = manifest._content || '';
    manifest._content = undefined;
    if (missing.length) {
        const chatCount = Object.keys(data.entries).length;
        const charData = await getBookData('主世界书');
        const charCount = charData ? Object.keys(charData.entries).length : 0;
        throw new Error(`Danh sách tham chiếu mục không hợp lệ hoặc không tồn tại: ${[...new Set(missing)].join(', ')}. Sổ thế giới trò chuyện hiện tại 《${book}》 có ${chatCount} mục${charBookName ? `, sổ thế giới chính 《${charBookName}》 có ${charCount} mục` : ', chưa gắn sổ thế giới chính'} — tham chiếu uid hỗ trợ "主世界书:N" / "聊天世界书:N" / "TênSách:N" (sách nhập toàn cục không cần gắn kết), tra uid thực tế bằng /ruby read all=true json=true book=TênSách`);
    }

    // Mặc định mục sẵn có: các trường bỏ trống trong danh sách giữ nguyên theo hiện trạng mục nguồn (vị trí/thứ tự/độ sâu/đèn/từ khóa...)
    const keysOf = (src) => (Array.isArray(src?.key) ? src.key.map(String).filter(Boolean) : []);
    for (const mEntry of (manifest.条目 || [])) {
        const src = mEntry._source;
        if (!src) continue;
        const hasLight = mEntry.灯位 != null;
        mEntry._hasExplicitSec = Array.isArray(mEntry.副关键词) && mEntry.副关键词.length > 0;
        if (mEntry.条目名 == null) mEntry.条目名 = String(src.comment || '').trim() || keysOf(src)[0] || 'Mục chưa đặt tên';
        if (!Array.isArray(mEntry.关键词) || mEntry.关键词.length === 0) mEntry.关键词 = keysOf(src);
        if (!Array.isArray(mEntry.副关键词)) mEntry.副关键词 = (Array.isArray(src.keysecondary) ? src.keysecondary.map(String).filter(Boolean) : []);
        if (mEntry.位置 == null) mEntry.位置 = POS_LABELS[src.position] ?? src.position ?? 0;
        if (mEntry.顺序 == null) mEntry.顺序 = typeof src.order === 'number' ? src.order : 100;
        if (mEntry.深度 == null) mEntry.深度 = typeof src.depth === 'number' ? src.depth : (mEntry.位置 === 'D0' ? 0 : 4);
        if (mEntry.灯位 == null) mEntry.灯位 = src.disable ? '关闭' : (src.constant ? '蓝灯' : '绿灯');
        if (mEntry.启用 == null) mEntry.启用 = hasLight ? mEntry.灯位 !== '关闭' : !src.disable;
    }

    // Tự động bổ sung mục lời nhắc nếu tác vụ phân tích thiếu (mục tắt, trước nhân vật 999)
    const entryNames = new Set((manifest.条目 || []).flatMap((e) => e._source ? (e.关键词 || []) : [e.条目名, ...(e.关键词 || [])]));
    for (const t of (manifest.分析任务 || [])) {
        if (t.提示词条目名 && !entryNames.has(t.提示词条目名)) {
            manifest.条目.push({
                记录: t.记录,
                条目名: t.提示词条目名,
                关键词: [t.提示词条目名],
                位置: '角色前',
                顺序: 999,
                灯位: '关闭',
                深度: 4,
                副关键词: [],
                启用: false,
                _content: t._content,
                _recordUid: t._recordUid,
                _bookRef: t._bookRef,
                _source: t._source,
            });
            entryNames.add(t.提示词条目名);
            log(`[cardwriter] manifest: auto-appended prompt entry ${t.提示词条目名}`);
        }
    }

    for (const task of manifest.分析任务 || []) for (const reference of task.参考条目 || []) {
        if (!entryNames.has(reference)) throw new Error(`Mục tham khảo của tác vụ phân tích "${task.任务名}" không có trong thẻ: ${reference}`);
    }

    // ---- Dựng thẻ JSON (v3, đồng dạng với build-card.js) ----
    const cardEntries = (manifest.条目 || []).map((e, i) => buildCardEntry(i, e));
    const cardName = String(manifest.卡名 || 'Thẻ nhân vật');
    const extensions = {
        talkativeness: '0.5',
        fav: false,
        world: cardName,
        depth_prompt: { prompt: '', depth: 4, role: 'system' },
        regex_scripts: [],
        RubyAnalyzer: buildRubyAnalyzer(manifest),
    };
    const cardData = {
        name: cardName,
        description,
        personality: '',
        scenario: '',
        first_mes,
        mes_example: '',
        creator_notes: '',
        system_prompt: '',
        post_history_instructions: '',
        tags: [],
        creator: '',
        character_version: '1.0',
        alternate_greetings: [],
        extensions,
        group_only_greetings: [],
        character_book: { entries: cardEntries, name: cardName },
    };
    const card = {
        name: cardName,
        description,
        personality: '',
        scenario: '',
        first_mes,
        mes_example: '',
        creatorcomment: '',
        avatar: 'none',
        talkativeness: '0.5',
        fav: false,
        tags: [],
        spec: 'chara_card_v3',
        spec_version: '3.0',
        data: cardData,
        create_date: new Date().toISOString(),
    };

    // ---- Ghi lại sổ thế giới trò chuyện: chuyển bản ghi/mục sổ trò chuyện được tham chiếu thành mục sạch, xóa các mục RUBY còn lại ----
    const referencedKeys = new Set();
    const chatRefByUid = new Map();
    for (const mEntry of (manifest.条目 || [])) {
        if (mEntry._bookRef) {
            if (mEntry._bookRef.scope === '聊天世界书') chatRefByUid.set(mEntry._bookRef.uid, mEntry);
        } else if (mEntry.记录) {
            referencedKeys.add(`${RECORD_PREFIX}${mEntry.记录}`);
        }
    }
    for (const [uid, e] of Object.entries(data.entries)) {
        const primary = String(Array.isArray(e?.key) ? e.key[0] : '');
        const isRuby = primary === RULES_KEY || primary === PERSONA_KEY || primary === APPENDIX_KEY || primary === HOLD_KEY ||
            primary === ROADMAP_KEY || primary === REGISTRY_KEY || primary === INVENTORY_KEY ||
            primary.startsWith(STEP_PREFIX) || primary.startsWith(RECORD_PREFIX) || primary.startsWith(LEGACY_DRAFT_PREFIX);
        if (!isRuby) continue;
        if (!referencedKeys.has(primary) && !chatRefByUid.has(parseInt(uid, 10))) {
            delete data.entries[uid];
        }
    }
    const rewritten = new Set();
    (manifest.条目 || []).forEach((mEntry, index) => {
        let e = null;
        let sourceUid;
        if (mEntry._bookRef) {
            if (mEntry._bookRef.scope !== '聊天世界书') return; // Mục sổ thế giới chính không sửa sách gốc, chỉ đưa vào thẻ JSON
            sourceUid = mEntry._bookRef.uid;
        } else if (mEntry.记录) {
            sourceUid = mEntry._recordUid;
        }
        e = data.entries[sourceUid];
        if (!e) return;
        if (rewritten.has(sourceUid)) {
            const uid = Math.max(-1, ...Object.keys(data.entries).map(Number)) + 1;
            e = data.entries[uid] = { ...e, uid };
        }
        rewritten.add(sourceUid);
        const disabled = mEntry.灯位 === '关闭' || mEntry.启用 === false;
        Object.assign(e, {
            key: cardEntries[index].keys,
            comment: mEntry.条目名,
            content: mEntry._content,
            position: positionOf(mEntry),
            depth: typeof mEntry.深度 === 'number' ? mEntry.深度 : (mEntry.位置 === 'D0' ? 0 : 4),
            order: typeof mEntry.顺序 === 'number' ? mEntry.顺序 : 100,
            constant: mEntry.灯位 === '蓝灯',
            disable: disabled,
            excludeRecursion: mEntry._source ? !!mEntry._source.excludeRecursion : true,
            preventRecursion: mEntry._source ? !!mEntry._source.preventRecursion : true,
            keysecondary: cardEntries[index].secondary_keys,
            selective: cardEntries[index].selective,
            selectiveLogic: cardEntries[index].extensions.selectiveLogic,
            role: cardEntries[index].extensions.role,
        });
        if (mEntry.位置 === 'D0' && typeof mEntry.角色 === 'number') e.role = mEntry.角色;
    });
    guard();
    await saveBook(book, data);
    reloadEditorIfShowing(book);

    guard();
    // ---- Tải xuống JSON ----
    const entryCount = (manifest.条目 || []).length;
    const taskCount = (manifest.分析任务 || []).length;
    const jsonText = JSON.stringify(card, null, 4);
    downloadJson(`${sanitizeDownloadName(cardName)}.json`, jsonText);
    showComposeResult(cardName, jsonText, { entryCount, taskCount });
    log(`[cardwriter] card composed: ${cardName} | entries=${entryCount} | tasks=${taskCount}`);
    return { cardName, entryCount, taskCount };
}

// ---------- Quét bù danh sách tổng hợp (tầng lịch sử) ----------

function manifestWatermark() {
    const v = readProgress()?.manifestPrompted;
    return typeof v === 'number' ? v : -1;
}

function findLatestManifestInChat(chat, fromIndex = 0, { includeUser = false } = {}) {
    for (let i = chat.length - 1; i >= fromIndex; i--) {
        const m = chat[i];
        if (m?.is_user !== false && !(includeUser && m?.is_user === true)) continue;
        const manifest = extractManifest(String(m.mes || ''));
        if (manifest) return { manifest, index: i };
    }
    return null;
}

async function promptManifestChoice(manifest, stepId, messageIndex) {
    const guard = sessionGuard();
    try { await writeProgress({ manifestPrompted: messageIndex }); } catch { /* ignore */ }
    try {
        guard();
        validateManifest(manifest);
        const choice = await showBuildConfirm(manifest);
        guard();
        if (choice !== 'build') {
            state.lastAction = `${stepId} phát hiện danh sách tổng hợp → Tác giả chọn sửa thêm`;
            return null;
        }
        const result = await buildCharacterCardFromManifest(manifest, guard);
        guard();
        Object.assign(state, {
            active: false,
            stepId: null,
            lastStepId: null,
            lastHandledMessage: -1,
            lastAction: `Tổng hợp hoàn tất → ${result.cardName} (Mục ${result.entryCount} · Tác vụ ${result.taskCount})`,
        });
        clearProgress();
        // Giữ mực nước danh sách: khi mở lại phiên / tải lại trong cùng cuộc trò chuyện, danh sách đã tổng hợp sẽ không bị quét bù bật lại
        try { await writeProgress({ manifestPrompted: messageIndex }); } catch { /* ignore */ }
        notify('success', `RUBY Viết thẻ: ${result.cardName} tổng hợp hoàn tất! Đã bắt đầu tải thẻ nhân vật JSON, sổ thế giới trò chuyện đã sắp xếp thành mục sạch`, { timeOut: 8000 });
        return result;
    } catch (e) {
        if (!guard.isCurrent()) return null;
        state.lastError = e.message;
        warn(`[cardwriter] build failed: ${e.message}`);
        notify('error', `RUBY Viết thẻ: Tổng hợp thất bại (danh sách ở tầng ${messageIndex + 1}: ${e.message})`, { timeOut: 10000 });
        try { await writeProgress({ manifestPrompted: -1 }); } catch { /* Thất bại có thể thử lại cùng tầng */ }
        return null;
    }
}

async function scanAndPromptManifest({ ignoreWatermark = false, includeUser = false } = {}) {
    if (!state.active || state.busy || !state.stepId) return null;
    const c = ctx();
    if (!Array.isArray(c?.chat)) return null;
    const from = ignoreWatermark ? 0 : manifestWatermark() + 1;
    const scanChat = ignoreWatermark ? c.chat : c.chat.slice(0, state.lastHandledMessage + 1);
    const hit = findLatestManifestInChat(scanChat, from, { includeUser });
    if (!hit) return null;
    state.busy = true;
    try {
        const result = await promptManifestChoice(hit.manifest, state.stepId, hit.index);
        return result ? 'built' : state.lastError ? 'failed' : 'declined';
    } finally {
        state.busy = false;
        emitState();
        if (capturePending && state.active) scheduleCapture();
    }
}

export async function composeFromChat() {
    if (!state.active) return 'Phiên viết thẻ chưa kích hoạt: vui lòng bắt đầu phiên viết thẻ trước (/ruby cw action=start), hoặc để Ruby xuất lại danh sách <ruby合成>';
    // Tổng hợp thủ công chấp nhận danh sách ở bất kỳ tầng nào: cả tầng AI (Ruby xuất) lẫn tầng người dùng (tác giả dán thủ công kiểm thử)
    const res = await scanAndPromptManifest({ ignoreWatermark: true, includeUser: true });
    if (!res) return 'Không tìm thấy danh sách <ruby合成> khả dụng trong cuộc trò chuyện (cần JSON hợp lệ đầy đủ trong khối ```json — chú ý dấu phẩy và dấu ngoặc kép)';
    if (res === 'failed') return `Tổng hợp thất bại: ${state.lastError}`;
    return res === 'built' ? `Tổng hợp hoàn tất: ${state.lastAction}` : 'Đã bật hộp xác nhận, tác giả chọn sửa thêm';
}

// ---------- Lắng nghe tin nhắn ----------

async function handleGenerationEnded() {
    if (isAgentMode()) return;
    if (!state.active) return;
    if (state.busy) { capturePending = true; return; }
    const c = ctx();
    const chat = c?.chat;
    if (!Array.isArray(chat)) return;
    const guard = sessionGuard();
    state.busy = true;
    try {
        for (let index = Math.max(state.lastHandledMessage + 1, 0); index < chat.length && state.active; index++) {
            guard();
            state.lastError = null;
            const message = chat[index];
            if (message?.is_user !== false || message.is_system || message.extra?.ruby_agent || !String(message.mes || '').trim()) continue;
            const text = String(message.mes);
            let receipt = capturedRecords.get(message);
            if (!receipt || receipt.text !== text) {
                const previous = receipt;
                receipt = { text, stepId: previous?.stepId || state.stepId, records: extractRecords(text), completed: new Set() };
                const reused = new Set();
                for (let i = 0; i < receipt.records.length; i++) {
                    const record = receipt.records[i];
                    const oldIndex = previous?.records.findIndex((old, j) => !reused.has(j) && old.action === record.action && old.yaml === record.yaml && (!record.num || old.num === record.num)) ?? -1;
                    const old = previous?.records[oldIndex >= 0 ? oldIndex : i];
                    if (oldIndex >= 0) reused.add(oldIndex);
                    if (!record.num && old?.action === record.action && (oldIndex >= 0 || !previous.completed.has(i))) record.num = old.num;
                    if (oldIndex >= 0 && previous.completed.has(oldIndex)) receipt.completed.add(i);
                }
                capturedRecords.set(message, receipt);
            }
            const stepId = receipt.stepId;
            const records = receipt.records;
            const attempts = text.match(/<ruby(?:新条目|更新条目)[^>]*>\s*(?:`{3,}|~{3,})/gi)?.length || 0;
            if (attempts !== records.length) throw new Error('Dấu bản ghi hoặc khối YAML không hoàn chỉnh, vui lòng dùng cặp thẻ ruby mục và khối yaml/yml đầy đủ rồi thử lại');
            const limit = stepId === 'Step7' ? 1 : 3;
            if (records.length > limit) throw new Error(`${stepId} mỗi tầng tối đa ghi ${limit} mục, tầng này có ${records.length} mục, vui lòng tách ra rồi thử lại; tầng này chưa được xử lý`);
            const parsedManifest = extractManifest(text);
            if (!parsedManifest && /<ruby合成\s*>\s*(?:`{3,}|~{3,})/i.test(text)) throw new Error('JSON danh sách tổng hợp, khối mã hoặc thẻ đóng ruby合成 không hoàn chỉnh, vui lòng sửa lại rồi thử lại');
            const manifest = index > manifestWatermark() ? parsedManifest : null;
            const switchMark = manifest ? null : extractSwitch(text);
            const results = [];
            for (let i = 0; i < records.length; i++) {
                if (receipt.completed.has(i)) continue;
                const r = await writeRecord(records[i], stepId, guard);
                guard();
                if (r) { receipt.completed.add(i); results.push(r); }
            }
            if (results.length) {
                state.lastAction = `${stepId} đã lưu kho ${results.length} bản ghi`;
                await writeProgress({ stepId, stepName: getStep(stepId)?.name || '' });
                guard();
                for (const r of results) window.dispatchEvent(new CustomEvent('ruby:cardwriter-draft', { detail: { stepId, key: r.key, action: r.action } }));
            } else if (!switchMark && !manifest) {
                state.lastAction = `Nhận phản hồi (${stepId} không có dấu bản ghi mới, coi là thảo luận)`;
            }
            if (manifest) {
                await promptManifestChoice(manifest, stepId, index);
                guard();
                if (state.active) state.lastHandledMessage = index;
                if (state.lastError) continue;
            } else if (switchMark) {
                const target = switchMark.target || nextStepOf(stepId);
                if (getStep(target)?.manualOnly || !getStep(target)) {
                    state.lastAction = `${stepId} mục tiêu chuyển không hợp lệ (bước đặc biệt chỉ vào thủ công): ${target || 'Chuỗi chính đã kết thúc'}`;
                    notify('warning', state.lastAction);
                } else {
                    await applyStepSwitch(target);
                    guard();
                }
            }
            if (state.active) state.lastHandledMessage = index;
            state.lastError = null;
        }
    } catch (e) {
        if (guard.isCurrent()) {
            state.lastError = e.message;
            warn(`[cardwriter] handleGenerationEnded failed: ${e.message}`);
            notify('error', `RUBY Viết thẻ: Xử lý bản ghi thất bại (${e.message})`);
        }
    } finally {
        state.busy = false;
        emitState();
        if (capturePending && state.active) scheduleCapture();
    }
}

function scheduleCapture() {
    capturePending = true;
    if (captureTimer !== null) return;
    captureTimer = setTimeout(() => {
        captureTimer = null;
        capturePending = false;
        return handleGenerationEnded().catch((e) => warn(`[cardwriter] ${e.message}`));
    }, 800);
}

// ---------- Khởi tạo ----------

export function initCardWriter() {
    if (initialized) return;

    const c = ctx();
    if (!c?.eventSource || !c?.eventTypes) {
        warn('[cardwriter] event system unavailable');
        return;
    }
    initialized = true;

    c.eventSource.on(c.eventTypes.CHAT_CHANGED, () => {
            cancelBuildConfirm?.();
            if (captureTimer !== null) clearTimeout(captureTimer);
            captureTimer = null;
            capturePending = false;
            state.active = false;
            state.stepId = null;
            state.lastStepId = null;
            state.lastHandledMessage = -1;
            state.lastError = null;
            state.draftCount = 0;
            const progress = readProgress();
            if (progress?.stepId && getStep(progress.stepId)) {
                state.active = true;
                state.stepId = progress.stepId;
                state.lastStepId = progress.stepId;
                // Con trỏ nhảy tới cuối cuộc trò chuyện hiện tại: nạp lại / đổi chat không chạy lại tầng lịch sử (danh sách tổng hợp vẫn quét bù theo mực nước)
                const cur = ctx();
                state.lastHandledMessage = Array.isArray(cur?.chat) ? cur.chat.length - 1 : -1;
                state.lastAction = `Khôi phục từ tiến độ trò chuyện (${progress.stepId})`;
                notify('info', `RUBY Viết thẻ: Phát hiện tiến độ viết thẻ của cuộc trò chuyện này (${progress.stepId}), đã khôi phục`);
            }
            emitState();
            if (state.active) scanAndPromptManifest().catch(() => { });
    });

    for (const name of ['GENERATION_ENDED', 'MESSAGE_RECEIVED', 'CHARACTER_MESSAGE_RENDERED']) {
        if (c.eventTypes[name]) c.eventSource.on(c.eventTypes[name], scheduleCapture);
    }
    for (const name of ['MESSAGE_UPDATED', 'MESSAGE_SWIPED']) {
        if (c.eventTypes[name]) c.eventSource.on(c.eventTypes[name], (messageId) => {
            const chat = ctx()?.chat;
            const index = Number(messageId);
            const receipt = capturedRecords.get(chat?.[index]);
            if (index === chat?.length - 1 && receipt && !receipt.completed.size && !extractSwitch(receipt.text) && !extractManifest(receipt.text)) {
                state.lastHandledMessage = Math.min(state.lastHandledMessage, index - 1);
            }
            scheduleCapture();
        });
    }
    if (c.eventTypes.MESSAGE_DELETED) c.eventSource.on(c.eventTypes.MESSAGE_DELETED, () => {
        state.lastHandledMessage = Math.min(state.lastHandledMessage, (ctx()?.chat?.length || 0) - 1);
    });

    log('[cardwriter] v2 record engine initialized, listening to generation events');
}

export function openDraftBook() {
    try {
        $('#WIDrawerIcon')?.trigger?.('click');
        const sel = $('#world_editor_select');
        if (sel?.length) {
            const opt = sel.find('option').toArray().find((o) => o.textContent === DRAFT_BOOK);
            if (opt) {
                sel.val(opt.value).trigger('change');
                return true;
            }
            warn('[cardwriter] draft book not found in world list (is a chat open?)');
            return false;
        }
        warn('[cardwriter] world editor select not found');
        return false;
    } catch (e) {
        warn(`[cardwriter] open draft book failed: ${e.message}`);
        return false;
    }
}
