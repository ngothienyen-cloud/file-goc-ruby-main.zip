import { ctx, log, warn } from './env.js';

const SETTINGS_KEY = 'RubyAnalyzer';

export const DEFAULT_STARTUP = {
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
};

export const DEFAULT_DIRECTOR = {
    enabled: false,
    displayName: 'Chế độ đạo diễn',
    cycleLength: 20,        // Độ dài chu kỳ (số phản hồi AI); đạo diễn luôn nằm ở vị trí chu kỳ 1
    aggressive: false,      // Chế độ cấp tiến: đạo diễn tự quyết thời điểm xuất hiện kế tiếp (xuất "khoảng cách đạo diễn kế tiếp")
    minSpacing: 0,          // Khoảng cách tối thiểu giữa các nhiệm vụ (số phản hồi AI); 0 = hoàn toàn do AI quyết định
    retryLimit: 2,          // Số lần tự thử lại khi định dạng đầu ra của đạo diễn bị lỗi/không đầy đủ
    planKey: 'ruby导演计划', // Mục sổ thế giới trò chuyện ghi kế hoạch điều phối (giữ tắt, chỉ động cơ đọc)
    useReferences: [],      // Kho mục tham khảo mà đạo diễn có thể tích chọn
    // Đọc tập trung của đạo diễn (mặc định bật): xếp lịch chỉ đọc 300 ký tự đầu và cuối mỗi tầng (bản gốc 100 chữ Hán; tiếng Việt cần nhiều ký tự hơn) — đạo diễn đã có danh sách nhiệm vụ/kho tham khảo/tóm tắt đủ dùng,
    // nạp toàn văn ngược lại làm loãng kỷ luật định dạng (nguyên nhân chính khiến đầu ra không bọc yaml/không phân tích được nhiệm vụ theo vị trí)
    focusRead: true,
    skimHead: 300,
    skimTail: 300,
};

const makeDefaultDirectorApi = () => ({
    enabled: false,         // Tích chọn phía người chơi: API đạo diễn độc lập (khuyến nghị mô hình thông minh hơn)
    provider: '',            // Trống = theo kênh RUBY; main/custom có thể chỉ định tường minh từ phương án đã lưu
    url: '',                // Trống = theo địa chỉ API phân tích RUBY
    key: '',                // Trống = theo khóa API phân tích RUBY
    model: '',              // Trống = theo mô hình API phân tích RUBY
    thinkingEnabled: false,
});

export const makeDefaultPreset = () => ({
    id: 'default',
    name: 'Bộ mặc định',
    description: '',
    referencePool: [],
    tasks: [],
    nextTaskId: 1,
    startupTask: JSON.parse(JSON.stringify(DEFAULT_STARTUP)),
    director: JSON.parse(JSON.stringify(DEFAULT_DIRECTOR)),
});

export const makeDefaultConfigData = () => ({
    charName: '',
    customContentTags: [],
    summaryProvider: '',
    // Công tắc giới hạn ký tự toàn cục: false = mặc định tối đa 200 nghìn; true = không giới hạn (chính văn không bao giờ bị cắt)
    unlimitedInputChars: false,
    // Bảo vệ định dạng: danh sách thẻ điểm neo tiêm vào lớp hiển thị tin nhắn (extra.display_text), API không thấy; regex hiển thị khớp với <thẻ> cùng tên
    formatMarks: [],
    cardScripts: {},
    presets: [makeDefaultPreset()],
    activePresetId: 'default',
    jailbreak: null,
    gen: {},
});

const makeDefaultApi = () => ({
    provider: 'main',
    url: '',
    key: '',
    model: '',
    stream: true,
    cache: [],
    reasoningEffort: '',
    thinkingEnabled: false,
    openCodeSessions: {},
});

export function normalizeApiProfile(raw) {
    const p = (raw && typeof raw === 'object') ? raw : {};
    const provider = p.provider === 'main' ? 'main' : 'custom';
    return {
        id: String(p.id || `api_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`),
        name: String(p.name || 'Bộ API chưa đặt tên').trim().slice(0, 80) || 'Bộ API chưa đặt tên',
        provider,
        url: provider === 'custom' ? String(p.url || '').trim().replace(/\/+$/, '') : '',
        // Khóa văn bản thuần chỉ lưu ở extensionSettings cục bộ; không tham gia chuẩn hóa/xuất dữ liệu thẻ ở đây.
        key: provider === 'custom' ? (typeof p.key === 'string' ? p.key : String(p.key || '')) : '',
        model: provider === 'custom' ? String(p.model || '').trim() : '',
        stream: p.stream !== false,
        thinkingEnabled: p.thinkingEnabled === true,
    };
}

function normalizeApiProfiles(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    return raw.map(normalizeApiProfile).filter((p) => {
        if (seen.has(p.id)) return false;
        seen.add(p.id);
        return true;
    });
}

const makeDefaultUi = () => ({
    orbHidden: false,
    // Kiểu lối vào: 'orb' = bóng nổi (mặc định) | 'qrbar' = hàng nút thanh QR (bóng nổi tự động ẩn)
    entryMode: 'orb',
    orbSize: 60,
    orbX: null,
    orbY: null,
    notify: true,
    // Chế độ ban đêm: true/false = người chơi chọn tường minh; null = chưa đặt (theo giao diện hệ thống)
    darkMode: null,
    // Phân tích thuần thủ công: khi bật sẽ tạm dừng toàn bộ cập nhật tự động theo chu kỳ/đạo diễn (phản hồi AI mới không tự kích hoạt phân tích nữa),
    // chạy thủ công đi theo luồng thủ công độc lập (dấu trang độc lập, không tính thống kê đạo diễn); tắt đi sẽ khôi phục điều phối tự động từ hiện tại
    pureManualRun: false,
    // Bỏ qua tầng mới nhất: khi đọc không đọc và không đếm phản hồi AI mới nhất (cùng tin nhắn người chơi sau đó) — tránh tầng hiện tại bị cắt/lỗi vẫn bị tính vào dấu trang
    ignoreLatestFloor: false,
});

/** Phạm vi kích thước bóng nổi: hiện tại 60px là mức tối đa, có thể thu nhỏ dần */
export function clampOrbSize(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return 60;
    return Math.max(32, Math.min(60, Math.round(v)));
}

const clone = (v) => JSON.parse(JSON.stringify(v));

/**
 * Làm sạch tham số tạo sinh: chỉ giữ giá trị hợp lệ, còn lại loại bỏ hết (không gửi, giao cho preset SillyTavern/mặc định nhà cung cấp).
 * Cờ enabled cấp cao nhất mặc định tắt — khi tắt động cơ hoàn toàn không truyền tham số lấy mẫu.
 */
export function sanitizeGenParams(gen) {
    const src = (gen && typeof gen === 'object') ? gen : {};
    const rules = {
        temperature: { min: 0, max: 2 },
        top_p: { min: 0, max: 1, exclusiveMin: true },
        top_k: { min: 1, max: 1000 },
        presence_penalty: { min: -2, max: 2 },
        frequency_penalty: { min: -2, max: 2 },
    };
    const out = {};
    for (const [key, rule] of Object.entries(rules)) {
        const n = Number(src[key]);
        if (!Number.isFinite(n)) continue;
        if (n < rule.min || n > rule.max) continue;
        if (rule.exclusiveMin && n <= rule.min) continue;
        out[key] = n;
    }
    const mt = Number(src.max_tokens);
    if (Number.isFinite(mt) && mt >= 1) out.max_tokens = mt;
    if (['low', 'medium', 'high'].includes(String(src.reasoning_effort))) {
        out.reasoning_effort = String(src.reasoning_effort);
    }
    if (src.enabled === true) out.enabled = true;
    return out;
}

export function getSettings() {
    const c = ctx();
    if (!c) return null;
    const store = (c.extensionSettings[SETTINGS_KEY] ||= {});
    store.api = { ...makeDefaultApi(), ...(store.api || {}) };
    store.api.cache = Array.isArray(store.api.cache) ? store.api.cache : [];
    store.api.thinkingEnabled = store.api.thinkingEnabled === true;
    store.api.openCodeSessions = store.api.openCodeSessions && typeof store.api.openCodeSessions === 'object' && !Array.isArray(store.api.openCodeSessions)
        ? store.api.openCodeSessions
        : {};
    store.apiProfiles = normalizeApiProfiles(store.apiProfiles);
    const rawProvider = String(store.api.provider || '');
    if (rawProvider !== 'main' && rawProvider !== 'custom') {
        store.api.provider = (rawProvider === 'st' || rawProvider === '') && !store.api.url ? 'main' : 'custom';
    }
    store.global = normalizeConfigData(store.global || makeDefaultConfigData());
    store.characterConfigs = (store.characterConfigs && typeof store.characterConfigs === 'object') ? store.characterConfigs : {};
    store.directorApi = { ...makeDefaultDirectorApi(), ...(store.directorApi && typeof store.directorApi === 'object' ? store.directorApi : {}) };
    if (!['', 'main', 'custom'].includes(store.directorApi.provider)) store.directorApi.provider = '';
    store.directorApi.enabled = !!store.directorApi.enabled;
    store.directorApi.thinkingEnabled = store.directorApi.thinkingEnabled === true;
    store.ui = { ...makeDefaultUi(), ...(store.ui || {}) };
    // Sổ đăng ký sổ trò chuyện phân tích nhân vật đã tạo: toàn cục (xuyên nhân vật/xuyên trò chuyện), key là chatId (thiếu thì lùi về tên sổ).
    // Đăng ký ở cấp "sổ thế giới trò chuyện" — chỉ ghi tên sổ và nhân vật sở hữu, tuyệt đối không gắn nhãn mục, không nhận diện qua UID mục.
    store.generatedChatBooks = (store.generatedChatBooks && typeof store.generatedChatBooks === 'object') ? store.generatedChatBooks : {};
    return store;
}

/** API đạo diễn độc lập phía người chơi (cài đặt toàn cục, không đi theo thẻ nhân vật): trường trống sẽ theo API phân tích RUBY */
export function getDirectorApiConfig() {
    const store = getSettings();
    return store ? store.directorApi : makeDefaultDirectorApi();
}

export function saveDirectorApiConfig(patch = {}) {
    const store = getSettings();
    if (!store) return;
    store.directorApi = { ...store.directorApi, ...patch };
    persist();
}

export function persist() {
    const c = ctx();
    if (typeof c?.saveSettingsDebounced === 'function') {
        c.saveSettingsDebounced();
    }
}

export function normalizeConfigData(raw) {
    const data = (raw && typeof raw === 'object') ? raw : {};
    const result = makeDefaultConfigData();
    result.charName = String(data.charName || '');
    result.customContentTags = Array.isArray(data.customContentTags)
        ? data.customContentTags.filter((t) => typeof t === 'string' && t.trim())
        : [];
    // Cổng tóm tắt: '' = tắt; 'littlewhitebox' = Tiểu Bạch X; 'shujuku' = Long Huyết Huyền Hoàng · Cơ sở dữ liệu; 'yuzuki' = Bảng ký ức Yuzuki; 'baibaibook' = Bách Bảo Thư
    result.summaryProvider = ['littlewhitebox', 'shujuku', 'yuzuki', 'baibaibook'].includes(data.summaryProvider) ? data.summaryProvider : '';
    // Công tắc giới hạn ký tự toàn cục: tích chọn (true) = không giới hạn; không tích mặc định 200 nghìn
    result.unlimitedInputChars = data.unlimitedInputChars === true;
    // Bảng ký ức Yuzuki: có tiêm dòng thời gian tóm tắt cốt truyện cùng với tóm tắt ký ức hay không (mặc định bật)
    result.yuzukiIncludePlot = data.yuzukiIncludePlot !== false;
    // Bảo vệ định dạng: danh sách thẻ điểm neo do tác giả cấu hình (xuất theo thẻ; regex hiển thị cần khớp với <thẻ> cùng tên)
    result.formatMarks = normalizeFormatMarks(data.formatMarks);
    result.cardScripts = normalizeCardScripts(data.cardScripts);
    result.presets = Array.isArray(data.presets) && data.presets.length > 0
        ? data.presets.map(normalizePreset)
        : [makeDefaultPreset()];
    result.activePresetId = String(data.activePresetId || result.presets[0].id);
    if (!result.presets.some((p) => p.id === result.activePresetId)) {
        result.activePresetId = result.presets[0].id;
    }
    result.jailbreak = data.jailbreak || null;
    result.gen = sanitizeGenParams(data.gen);
    return result;
}

/** Preserve arbitrary script settings as detached JSON without executing script-specific normalization. */
export function normalizeCardScripts(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    try {
        const value = JSON.parse(JSON.stringify(raw));
        return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch {
        return {};
    }
}

/**
 * Chuẩn hóa điểm neo bảo vệ định dạng: tag loại bỏ ngoặc nhọn, mỗi nhóm head/tail giữ nguyên thứ tự tương đối ban đầu.
 * relBoundary='close' khớp chính xác thẻ đóng; relMissing='skip' thiếu điểm neo thì không chèn.
 */
export function normalizeFormatMarks(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const seen = new Set();
    const cleaned = [];
    for (const item of list) {
        const tag = String(item?.tag || '').replace(/[<>]/g, '').trim().slice(0, 60);
        if (!tag || seen.has(tag)) continue;
        seen.add(tag);
        cleaned.push({
            tag,
            position: item?.position === 'head' ? 'head' : 'tail',
            // Định vị tương đối v3 (tùy chọn): relAnchor = tên thẻ neo (phân tách bằng dấu phẩy cho nhiều ứng viên, lấy dòng khớp đầu tiên trong chính văn); relSide = chèn trước/sau dòng khớp
            relAnchor: String(item?.relAnchor || '').replace(/[<>]/g, '').trim().slice(0, 120),
            relSide: item?.relSide === 'after' ? 'after' : 'before',
            // Ranh giới đóng chính xác và bỏ qua khi thiếu neo đều là tùy chọn tường minh; thẻ cũ tiếp tục định vị theo dòng và lùi về head/tail.
            ...(item?.relBoundary === 'close' ? { relBoundary: 'close' } : {}),
            ...(item?.relMissing === 'skip' ? { relMissing: 'skip' } : {}),
        });
    }
    return [
        ...cleaned.filter((m) => m.position === 'head'),
        ...cleaned.filter((m) => m.position === 'tail'),
    ];
}

export function normalizePreset(raw) {
    const p = (raw && typeof raw === 'object') ? raw : {};
    const preset = makeDefaultPreset();
    preset.id = String(p.id || `preset_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
    preset.name = String(p.name || 'Bộ chưa đặt tên');
    preset.description = String(p.description || '');
    preset.referencePool = Array.isArray(p.referencePool)
        ? p.referencePool.map((r) => ({
            entryKey: String(r?.entryKey || ''),
            varName: String(r?.varName || ''),
            label: String(r?.label || r?.entryKey || r?.varName || ''),
        })).filter((r) => r.entryKey && r.varName)
        : [];
    preset.tasks = Array.isArray(p.tasks) ? p.tasks.map(normalizeTask) : [];
    const maxId = preset.tasks.reduce((m, t) => Math.max(m, t.id || 0), 0);
    preset.nextTaskId = Number(p.nextTaskId) > maxId ? Number(p.nextTaskId) : maxId + 1;
    const rawStartup = (p.startupTask && typeof p.startupTask === 'object') ? p.startupTask : {};
    const mergedStartup = { ...clone(DEFAULT_STARTUP), ...rawStartup };
    // Vị trí chu kỳ lấy theo trường gốc đã nhập (cyclePositions > triggerFloors), tránh giá trị mặc định [1,2] ghi đè dữ liệu định dạng cũ
    mergedStartup.cyclePositions = normalizePositions(
        rawStartup.cyclePositions ?? rawStartup.triggerFloors ?? mergedStartup.cyclePositions,
    );
    preset.startupTask = mergedStartup;
    const rawDirector = (p.director && typeof p.director === 'object') ? p.director : {};
    const mergedDirector = { ...clone(DEFAULT_DIRECTOR), ...rawDirector };
    mergedDirector.cycleLength = Math.max(2, Math.round(Number(rawDirector.cycleLength) || DEFAULT_DIRECTOR.cycleLength));
    mergedDirector.aggressive = !!rawDirector.aggressive;
    mergedDirector.minSpacing = Math.max(0, Math.round(Number(rawDirector.minSpacing) || 0));
    // Number(undefined) = NaN nên "??" không bao giờ rơi về mặc định; null là dấu vết NaN từng lưu vào thẻ JSON
    const rawRetry = rawDirector.retryLimit;
    const retry = rawRetry === null || rawRetry === undefined || rawRetry === '' ? NaN : Number(rawRetry);
    mergedDirector.retryLimit = Number.isFinite(retry) ? Math.min(10, Math.max(0, Math.round(retry))) : DEFAULT_DIRECTOR.retryLimit;
    mergedDirector.useReferences = Array.isArray(rawDirector.useReferences) ? rawDirector.useReferences.map(String) : [];
    // Tuyệt đối không đưa khóa vào thẻ: API đạo diễn là cài đặt toàn cục phía người chơi (store.directorApi), không đi theo thẻ nhân vật;
    // các trường dạng khóa còn sót lại từ bản cũ (apiMode/customApi/api) đều bị loại bỏ
    delete mergedDirector.apiMode;
    delete mergedDirector.customApi;
    delete mergedDirector.api;
    preset.director = mergedDirector;
    return preset;
}

export function normalizeTask(raw) {
    const t = (raw && typeof raw === 'object') ? raw : {};
    const task = {
        id: Number(t.id) || 0,
        enabled: t.enabled !== false,
        displayName: String(t.displayName || `Tác vụ #${t.id || '?'}`),
        cyclePositions: normalizePositions(t.cyclePositions ?? t.cyclePosition ?? t.triggerFloor),
        cyclePosition: 0,
        triggerFloor: 0,
        promptKey: String(t.promptKey || ''),
        outputKey: String(t.outputKey || ''),
        extraKeys: String(t.extraKeys || ''),
        outputVarName: String(t.outputVarName || `task_${t.id || 0}_Output`),
        enableJailbreak: t.enableJailbreak !== false,
        outputConstant: !!t.outputConstant,
        outputDisable: t.outputDisable ? 1 : 0,
        selective: !!t.selective,
        // Từ khóa lọc (keysecondary) là trường hiệu dụng cao: chỉ có hiệu lực khi tích chọn "Dùng từ khóa lọc tùy chọn" và điền nội dung,
        // khi không tích chọn sẽ buộc xóa trống, tuyệt đối không dùng bất kỳ giá trị mặc định dự phòng nào
        selectiveKeysEnabled: !!t.selectiveKeysEnabled,
        selectiveKeys: t.selectiveKeysEnabled && Array.isArray(t.selectiveKeys)
            ? t.selectiveKeys.map((k) => String(k ?? '').trim()).filter(Boolean)
            : [],
        noRecursion: !!t.noRecursion,
        position: Number.isFinite(Number(t.position)) ? Number(t.position) : 0,
        depth: Number.isFinite(Number(t.depth)) ? Number(t.depth) : 4,
        order: Number.isFinite(Number(t.order)) ? Number(t.order) : 100,
        keywordScanEnabled: !!t.keywordScanEnabled,
        keywordScanKeywords: Array.isArray(t.keywordScanKeywords)
            ? t.keywordScanKeywords.map((k) => String(k || '').trim()).filter(Boolean)
            : (typeof t.keywordScanKeywords === 'string'
                ? t.keywordScanKeywords.split(',').map((k) => k.trim()).filter(Boolean)
                : []),
        // Nhiệm vụ chỉ thủ công: tách khỏi điều phối tự động chu kỳ/đạo diễn, chỉ giữ kích hoạt thủ công /ruby task= và quét từ khóa (dùng cho nhiệm vụ thủ công liên kết frontend)
        manualOnly: !!t.manualOnly,
        // Đọc biến mới nhất: khi phân tích sẽ tiêm giá trị hiện tại của biến trò chuyện (gồm cả lớp toàn cục) làm tư liệu vào lời nhắc; chỉ đọc giá trị mới nhất, không kèm lịch sử biến
        readChatVars: !!t.readChatVars,
        // Lọc thẻ cấp nhiệm vụ (v3): readTagMode 'include' = chỉ đọc nội dung thẻ được liệt kê (gỡ bọc) / 'exclude' = tước bỏ khối thẻ được liệt kê; trống = nguyên văn
        readTagMode: ['include', 'exclude'].includes(String(t.readTagMode || '').toLowerCase())
            ? String(t.readTagMode).toLowerCase()
            : '',
        readTags: Array.isArray(t.readTags)
            ? t.readTags.map((k) => String(k || '').trim()).filter(Boolean)
            : (typeof t.readTags === 'string'
                ? t.readTags.split(',').map((s) => s.trim()).filter(Boolean)
                : []),
        useReferences: Array.isArray(t.useReferences) ? t.useReferences.map(String) : [],
        useOutputs: Array.isArray(t.useOutputs) ? t.useOutputs.map(String) : [],
        // Trường chế độ đạo diễn: số ưu tiên (cùng số cùng cấp, số lớn ưu tiên hơn); giới thiệu thủ công (trống thì tự động trích xuất từ mục lời nhắc lúc chạy)
        directorPriority: Number.isFinite(Number(t.directorPriority)) ? Math.round(Number(t.directorPriority)) : 0,
        directorSummary: String(t.directorSummary || ''),
        // characters (gắn nhân vật cấp nhiệm vụ) đã lỗi thời: âm thầm loại bỏ khi đọc để tránh lọc nhầm
    };
    task.cyclePosition = task.cyclePositions[0] || 0;
    task.triggerFloor = task.cyclePosition;
    return task;
}

export function normalizePositions(raw) {
    let list = [];
    if (Array.isArray(raw)) list = raw;
    else if (typeof raw === 'string') list = raw.split(',');
    else if (Number.isFinite(Number(raw))) list = [Number(raw)];
    return [...new Set(list.map((n) => parseInt(n, 10)).filter((n) => Number.isFinite(n) && n > 0))].sort((a, b) => a - b);
}

export function getCharacterIdentity() {
    const c = ctx();
    if (!c || c.characterId === undefined || c.characterId === null || c.characterId < 0) return null;
    const ch = c.characters?.[c.characterId];
    if (!ch) return null;
    return { avatar: String(ch.avatar || ''), name: String(ch.name || '') };
}

/**
 * Cấu hình nhúng trong thẻ nhân vật: lưu ở trường data.extensions.RubyAnalyzer của JSON thẻ nhân vật,
 * xuất/chia sẻ cùng thẻ. Khi đọc đi trực tiếp qua đối tượng nhân vật đã tải hiện tại.
 */
function findCharacterByIdentity(identity) {
    const c = ctx();
    if (!c || !identity?.avatar) return null;
    return (c.characters || []).find((x) => x?.avatar === identity.avatar) || null;
}

function getCardConfigRaw(identity) {
    const ch = findCharacterByIdentity(identity);
    const raw = ch?.data?.extensions?.[SETTINGS_KEY];
    return (raw && typeof raw === 'object') ? raw : null;
}

function setCardConfigInMemory(identity, value) {
    const ch = findCharacterByIdentity(identity);
    if (!ch) return false;
    ch.data ||= {};
    ch.data.extensions ||= {};
    if (value === null) delete ch.data.extensions[SETTINGS_KEY];
    else ch.data.extensions[SETTINGS_KEY] = value;
    return true;
}

function canWriteCard() {
    return typeof ctx()?.writeExtensionField === 'function';
}

let cardPersistTimer = null;
let pendingCardPersist = null;
const CARD_PERSIST_DELAY_MS = 2500;

async function flushCardPersist() {
    const job = pendingCardPersist;
    pendingCardPersist = null;
    cardPersistTimer = null;
    if (!job) return;
    const c = ctx();
    const chid = (c?.characters || []).findIndex((x) => x?.avatar === job.identity.avatar);
    if (chid < 0 || typeof c?.writeExtensionField !== 'function') {
        warn('card persist skipped: character not found or writeExtensionField unavailable');
        return;
    }
    try {
        await c.writeExtensionField(chid, SETTINGS_KEY, job.value);
        log(`card config persisted for ${job.identity.name} (${job.value === null ? 'removed' : 'updated'})`);
    } catch (e) {
        warn(`card persist failed: ${e?.message || e}`);
        window.toastr?.error?.(`RUBY: Ghi cấu hình thẻ nhân vật thất bại (${e?.message || e})`, '', { timeOut: 6000 });
    }
}

function scheduleCardPersist(identity, value) {
    pendingCardPersist = { identity, value };
    if (cardPersistTimer) return;
    cardPersistTimer = setTimeout(flushCardPersist, CARD_PERSIST_DELAY_MS);
}

/** Ghi thẻ ngay lập tức (bỏ qua thời gian chờ debounce); gọi sau thao tác tường minh (gắn/gỡ gắn/nhập) */
export async function flushCardPersistNow() {
    if (cardPersistTimer) {
        clearTimeout(cardPersistTimer);
        cardPersistTimer = null;
    }
    await flushCardPersist();
}

export function resolveConfig() {
    const store = getSettings();
    if (!store) return { data: makeDefaultConfigData(), layer: 'unavailable', source: 'unavailable', identity: null };
    const identity = getCharacterIdentity();
    if (identity) {
        const cardRaw = getCardConfigRaw(identity);
        if (cardRaw) {
            return { data: normalizeConfigData(cardRaw), layer: 'character', source: 'card', identity };
        }
        if (store.characterConfigs[identity.avatar]) {
            return { data: normalizeConfigData(store.characterConfigs[identity.avatar]), layer: 'character', source: 'local', identity };
        }
    }
    return { data: store.global, layer: 'global', source: 'global', identity };
}

export function saveConfigData(data) {
    const store = getSettings();
    if (!store) return;
    const normalized = normalizeConfigData(data);
    const identity = getCharacterIdentity();
    if (identity && canWriteCard()) {
        // Mô hình lấy thẻ làm trung tâm: khi mở nhân vật, mọi thao tác lưu mặc định ghi vào thẻ nhân vật hiện tại
        // (lưu lần đầu tự động gắn, liên kết cục bộ cũ cũng tự động di chuyển thành nhúng trong thẻ)
        setCardConfigInMemory(identity, normalized);
        scheduleCardPersist(identity, normalized);
        delete store.characterConfigs[identity.avatar];
    } else if (identity && store.characterConfigs[identity.avatar]) {
        // Dự phòng cho môi trường không có API ghi thẻ: duy trì liên kết cục bộ cũ
        store.characterConfigs[identity.avatar] = normalized;
    } else {
        // Chưa mở nhân vật: lưu tạm lớp toàn cục (bảng sẽ nhắc mở thẻ nhân vật, không xuất theo thẻ)
        store.global = normalized;
    }
    persist();
}

export function getActivePreset(configData) {
    const data = configData || resolveConfig().data;
    return data.presets.find((p) => p.id === data.activePresetId) || data.presets[0] || makeDefaultPreset();
}

/**
 * Gắn cấu hình đang có hiệu lực vào nhân vật hiện tại: ghi vào trường data.extensions của thẻ nhân vật (xuất theo thẻ).
 * Liên kết cục bộ bản cũ sẽ tự động di chuyển thành nhúng trong thẻ; khi chưa gắn sẽ tương đương sao chép cấu hình toàn cục vào thẻ.
 */
export function bindToCharacter() {
    const store = getSettings();
    const identity = getCharacterIdentity();
    if (!store || !identity) return false;
    const source = resolveConfig();
    const configData = clone(source.data);
    if (canWriteCard()) {
        setCardConfigInMemory(identity, configData);
        scheduleCardPersist(identity, configData);
        delete store.characterConfigs[identity.avatar];
        flushCardPersistNow().catch(() => { /* Bên trong flush đã báo lỗi */ });
        log(`config embedded into character card: ${identity.name}`);
    } else {
        store.characterConfigs[identity.avatar] = configData;
        log(`config bound to local settings (card API unavailable): ${identity.name}`);
    }
    persist();
    return true;
}

export function getBoundCharacters() {
    const store = getSettings();
    const c = ctx();
    const result = [];
    const seen = new Set();
    for (const ch of (c?.characters || [])) {
        const raw = ch?.data?.extensions?.[SETTINGS_KEY];
        if (ch?.avatar && raw && typeof raw === 'object') {
            result.push({ avatar: ch.avatar, name: ch.name || ch.avatar, source: 'card' });
            seen.add(ch.avatar);
        }
    }
    for (const avatar of Object.keys(store?.characterConfigs || {})) {
        if (seen.has(avatar)) continue;
        const ch = (c?.characters || []).find((x) => x?.avatar === avatar);
        result.push({ avatar, name: ch?.name || avatar, source: 'local' });
    }
    return result;
}

// ---------- Sổ đăng ký sổ trò chuyện phân tích nhân vật đã tạo ----------
// Chỉ đăng ký ở cấp "sổ thế giới trò chuyện": ghi tên sổ + thẻ nhân vật sở hữu, không gắn nhãn mục, không nhận diện qua UID mục.
// Khi động cơ ghi đầu ra phân tích vào sổ thế giới trò chuyện sẽ gọi registerGeneratedChatBook để gắn nhãn (đăng ký).

/** Lấy toàn bộ sổ trò chuyện đã tạo được đăng ký (mảng, mỗi mục có key) */
export function getGeneratedChatBooks() {
    const store = getSettings();
    if (!store?.generatedChatBooks) return [];
    return Object.entries(store.generatedChatBooks).map(([key, v]) => ({
        key,
        chatId: String(v?.chatId || ''),
        chatBookName: String(v?.chatBookName || ''),
        characterAvatar: String(v?.characterAvatar || ''),
        characterName: String(v?.characterName || ''),
        createdAt: Number(v?.createdAt) || 0,
        updatedAt: Number(v?.updatedAt) || 0,
    }));
}

/** Đăng ký một sổ trò chuyện đã tạo (gắn nhãn): cùng chatId hoặc cùng tên sổ sẽ cập nhật thay vì thêm mới, đảm bảo lũy đẳng */
export function registerGeneratedChatBook({ chatId, chatBookName, characterAvatar, characterName }) {
    const store = getSettings();
    if (!store) return;
    if (!store.generatedChatBooks || typeof store.generatedChatBooks !== 'object') store.generatedChatBooks = {};
    const map = store.generatedChatBooks;
    const name = String(chatBookName || '').trim();
    if (!name && !chatId) return;

    // Khớp theo chatId trước, sau đó khớp theo tên sổ (tránh đăng ký trùng cùng một cuộc trò chuyện)
    let key = '';
    if (chatId && map[chatId]) {
        key = chatId;
    } else {
        for (const [k, v] of Object.entries(map)) {
            if (String(v?.chatBookName || '') === name) { key = k; break; }
        }
    }
    if (!key) key = String(chatId || name || `book_${Date.now()}`);

    if (map[key]) {
        const ex = map[key];
        ex.chatId = String(chatId || ex.chatId || '');
        ex.chatBookName = name || ex.chatBookName;
        ex.characterAvatar = String(characterAvatar || ex.characterAvatar || '');
        ex.characterName = String(characterName || ex.characterName || '');
        ex.updatedAt = Date.now();
    } else {
        map[key] = {
            chatId: String(chatId || ''),
            chatBookName: name,
            characterAvatar: String(characterAvatar || ''),
            characterName: String(characterName || ''),
            createdAt: Date.now(),
            updatedAt: Date.now(),
        };
    }
    persist();
}

/** Gỡ bỏ một mục đăng ký (chỉ gỡ khỏi danh sách, không xóa bản thân sổ thế giới) */
export function unregisterGeneratedChatBook(key) {
    const store = getSettings();
    if (!store?.generatedChatBooks || !key) return;
    if (store.generatedChatBooks[key]) {
        delete store.generatedChatBooks[key];
        persist();
    }
}

export function getApiConfig() {
    const store = getSettings();
    return store ? store.api : makeDefaultApi();
}

export function saveApiConfig(patch = {}) {
    const store = getSettings();
    if (!store) return;
    store.api = { ...store.api, ...patch };
    persist();
}

/** Phương án chuyển nhanh API: cài đặt cục bộ toàn cục, tuyệt đối không lưu theo thẻ nhân vật hiện tại. */
export function getApiProfiles() {
    const store = getSettings();
    return store ? store.apiProfiles.map((p) => ({ ...p })) : [];
}

export function saveApiProfile(profile = {}) {
    const store = getSettings();
    if (!store) return null;
    const normalized = normalizeApiProfile(profile);
    const index = store.apiProfiles.findIndex((p) => p.id === normalized.id);
    if (index >= 0) store.apiProfiles[index] = normalized;
    else store.apiProfiles.push(normalized);
    persist();
    return { ...normalized };
}

export function deleteApiProfile(id) {
    const store = getSettings();
    if (!store) return false;
    const before = store.apiProfiles.length;
    store.apiProfiles = store.apiProfiles.filter((p) => p.id !== String(id || ''));
    if (store.apiProfiles.length === before) return false;
    persist();
    return true;
}

export function getUi() {
    const store = getSettings();
    return store ? { ...makeDefaultUi(), ...store.ui } : makeDefaultUi();
}

export function saveUi(patch = {}) {
    const store = getSettings();
    if (!store) return;
    store.ui = { ...store.ui, ...patch };
    persist();
}

/**
 * Phân tích mẫu cấu hình nhập vào, tương thích ba thế hệ định dạng:
 * - v3 (tiện ích này): mảng presets + gen + jailbreak
 * - v2.x (bản cũ nhiều phương án): mảng presets + bản sao tương thích cấp cao nhất, nhiệm vụ chỉ có triggerFloor, gồm gen
 * - v1.x (bản cũ một phương án): không có presets, cấp cao nhất là tasks/referencePool/startupTask
 */
export function parseImportTemplate(raw) {
    const data = (raw && typeof raw === 'object') ? raw : null;
    if (!data) throw new Error('Dữ liệu JSON không hợp lệ');

    const metaOk = data._meta?.type === 'RUBY_ANALYZER_PRESET';
    const hasPresets = Array.isArray(data.presets) && data.presets.length > 0;
    const hasLegacy = Array.isArray(data.tasks) || Array.isArray(data.referencePool);
    if (!metaOk && !hasPresets && !hasLegacy) {
        throw new Error('Không phải tệp mẫu cấu hình RUBY hợp lệ');
    }
    if (!hasPresets && !hasLegacy) {
        throw new Error('Nội dung mẫu trống (không tìm thấy dữ liệu bộ cấu hình)');
    }

    let presets;
    let activePresetId;
    if (hasPresets) {
        presets = data.presets.map(normalizePreset);
        activePresetId = String(data.activePresetId || '');
    } else if (hasLegacy) {
        const single = normalizePreset({
            id: String(data.activePresetId || 'default'),
            name: 'Bộ đã nhập',
            description: '',
            referencePool: Array.isArray(data.referencePool) ? data.referencePool : [],
            tasks: Array.isArray(data.tasks) ? data.tasks : [],
            nextTaskId: data.nextTaskId || 1,
            startupTask: (data.startupTask && typeof data.startupTask === 'object') ? data.startupTask : null,
        });
        presets = [single];
        activePresetId = single.id;
    } else {
        presets = [makeDefaultPreset()];
        activePresetId = presets[0].id;
    }
    if (!presets.some((p) => p.id === activePresetId)) {
        activePresetId = presets[0].id;
    }

    return {
        charName: String(data.charName || ''),
        customContentTags: Array.isArray(data.customContentTags)
            ? data.customContentTags.filter((t) => typeof t === 'string' && t.trim())
            : [],
        summaryProvider: ['littlewhitebox', 'shujuku', 'yuzuki', 'baibaibook'].includes(data.summaryProvider) ? data.summaryProvider : '',
        unlimitedInputChars: data.unlimitedInputChars === true,
        formatMarks: normalizeFormatMarks(data.formatMarks),
        cardScripts: normalizeCardScripts(data.cardScripts),
        yuzukiIncludePlot: data.yuzukiIncludePlot !== false,
        jailbreak: data.jailbreak || null,
        gen: (data.gen && typeof data.gen === 'object') ? data.gen : {},
        presets,
        activePresetId,
        sourceVersion: String(data._meta?.version || 'Không rõ'),
        sourceTime: String(data._meta?.exportTime || ''),
        presetCount: presets.length,
        taskCount: presets.reduce((sum, p) => sum + (p.tasks || []).length, 0),
    };
}
