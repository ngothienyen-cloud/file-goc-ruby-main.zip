import { ctx, log, h } from './env.js';
import * as config from './config.js';
import * as scheduler from './scheduler.js';
import * as jailbreak from './jailbreak.js';
import * as engine from './engine.js';
import * as ai from './ai.js';
import * as worldbook from './worldbook.js';
import * as archive from './archive.js';
import * as cardwriter from './cardwriter.js';
import { agentController } from './agent-controller.js';
import { renderAgentControls } from './agent-panel.js';
import { countAiReplies, getLittleWhiteBoxSummary, getShujukuBoundary, getYuzukiStatus, getBaibaibookStatus, ordinalForIndex, getLastOutputSnapshot } from './reader.js';
import { isDarkMode } from './settings.js';
import { BUILTIN_REFERENCES, findShadowingKey } from './builtin-refs.js';
import * as director from './director.js';
import { getCardScripts, getCardScript } from './script-registry.js';

const PANEL_ID = 'ra_panel';
let agentPanelCleanup = null;
let agentModeCleanup = null;
const UI_STATE_KEY = 'ruby_analyzer_ui_state';

const $ = (id) => document.getElementById(id);
const on = (el, ev, cb) => el && el.addEventListener(ev, cb);

const ui = {
    mode: 'player',
    scriptId: '',
    playerSub: 'main',
    creatorSub: 'refs',
    editingPresetId: null,
    refs: [],
    tasks: [],
    nextTaskId: 1,
    tags: [],
    jailbreakItems: [],
    scannedKeys: [],
    scanMode: false,
    refAddedCollapsed: true,
    refFilter: '',
    taskPromptFilters: {},
    expandedTasks: new Set(),
    collapsedJb: new Set(),
    importedTemplateName: '',
    directorViewActive: false,
    director: null,
};

let panelBuilt = false;
let interactionsBound = false;

const hashString = (input) => {
    let hash = 2166136261;
    const str = String(input || '');
    for (let i = 0; i < str.length; i++) {
        hash ^= str.charCodeAt(i);
        hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
    }
    return (hash >>> 0).toString(36);
};

const buildAutoVarName = (entryKey, usedSet = new Set()) => {
    const key = String(entryKey || '').trim();
    let base = key.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (!base) base = 'item';
    const hash = hashString(key).slice(0, 6);
    let candidate = `ref_${base}_${hash}`;
    let idx = 2;
    while (usedSet.has(candidate)) {
        candidate = `ref_${base}_${hash}_${idx++}`;
    }
    usedSet.add(candidate);
    return candidate;
};

const normalizeKeyword = (s) => String(s || '')
    .toLowerCase()
    .replace(/[\s_-]+/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');

const isKeywordSimilar = (a, b) => {
    const na = normalizeKeyword(a);
    const nb = normalizeKeyword(b);
    if (!na || !nb) return false;
    if (na === nb) return true;
    if (na.length >= 2 && nb.length >= 2) {
        return na.includes(nb) || nb.includes(na);
    }
    return false;
};

function saveUIState() {
    const state = {
        mode: ui.mode,
        playerSub: ui.playerSub,
        creatorSub: ui.creatorSub,
    };
    try { localStorage.setItem(UI_STATE_KEY, JSON.stringify(state)); } catch { /* storage unavailable */ }
}

function loadUIState() {
    try {
        const saved = localStorage.getItem(UI_STATE_KEY);
        return saved ? JSON.parse(saved) : null;
    } catch { return null; }
}

function withConfigData(mutator) {
    const { data } = config.resolveConfig();
    mutator(data);
    config.saveConfigData(data);
    config.flushCardPersistNow().catch(() => { /* Bên trong flush đã báo lỗi */ });
    // Phát thông báo thay đổi cấu hình: UI ngoại vi như nút nhanh thanh QR sẽ dựng lại theo đó (thêm/xóa tác vụ, đổi bộ cấu hình, đổi gắn kết)
    try { window.dispatchEvent(new CustomEvent('ruby:config-changed')); } catch { /* Lỗi sự kiện không ảnh hưởng việc lưu */ }
}

/** Nạp phá giới hạn toàn cục: ưu tiên đọc từ cài đặt UI toàn cục (nguồn chuẩn), dự phòng sang dữ liệu tầng cấu hình.
 *  Sau khi lưu phá giới hạn thành cài đặt toàn cục, đổi preset/thẻ nhân vật sẽ không bị mất; đồng bộ sang dữ liệu tầng cấu hình để engine đọc đúng giá trị.
 *  Di chuyển ngầm mặc định bản cũ: nếu phá giới hạn toàn cục khớp hoàn toàn bản mặc định cũ (chưa từng tùy chỉnh) → nâng cấp lên mặc định mới và ghi lại vào lưu trữ toàn cục. */
function loadJailbreakItemsGlobal(data) {
    const uiCfg = config.getUi();
    const globalJb = uiCfg.jailbreak;
    if (globalJb && Array.isArray(globalJb.items) && globalJb.items.length > 0) {
        const { items: migratedItems, migrated } = jailbreak.migrateLegacyItems(globalJb.items);
        if (migrated) {
            config.saveUi({ jailbreak: { items: migratedItems } });
            window.toastr?.info?.('Đã tự động nâng cấp phá giới hạn mặc định bản cũ lên kiến trúc chung ACU (phát hiện chưa từng tùy chỉnh)');
        }
        const items = migrated ? migratedItems : jailbreak.normalizeJailbreakConfig(globalJb).items;
        // Đồng bộ sang dữ liệu tầng cấu hình để engine luôn đọc đúng phá giới hạn trên mọi thẻ nhân vật
        const dataJbStr = JSON.stringify(data.jailbreak?.items || []);
        const globalJbStr = JSON.stringify(items);
        if (dataJbStr !== globalJbStr) {
            data.jailbreak = { items };
            config.saveConfigData(data);
            config.flushCardPersistNow().catch(() => { /* Đồng bộ không trọng yếu */ });
        }
        return items;
    }
    // Khi chưa có phá giới hạn toàn cục thì lùi về dữ liệu tầng cấu hình (có thể là lưu trữ bản cũ trong thẻ nhân vật hoặc giá trị mặc định; mặc định cũ cũng tự di chuyển theo nhánh này)
    return jailbreak.getJailbreakItems(data);
}

function getEditingPreset(data) {
    const cfgData = data || config.resolveConfig().data;
    const preset = cfgData.presets.find((p) => p.id === ui.editingPresetId);
    return preset || config.getActivePreset(cfgData);
}

function activePositionsOf(task) {
    const raw = Array.isArray(task.cyclePositions) && task.cyclePositions.length > 0
        ? task.cyclePositions
        : (task.cyclePosition || task.triggerFloor ? [task.cyclePosition || task.triggerFloor] : []);
    return raw.filter((n) => n > 0);
}

/**
 * Kiểm tra bộ cấu hình đang kích hoạt của thẻ nhân vật hiện tại có tồn tại tác vụ đang bật "sẽ thực sự chạy" hay không
 * (gồm cả tác vụ mở đầu). Không có tác vụ thì không chạm vào sổ thế giới trò chuyện — tránh vừa mở bảng
 * đã tạo ra sổ thế giới trò chuyện RUBY trống.
 */
function hasRunnableTasks(data) {
    const cfgData = data || config.resolveConfig().data;
    const preset = config.getActivePreset(cfgData);
    const identity = config.getCharacterIdentity();
    if (!identity) return false;
    if (preset.startupTask?.enabled && scheduler.taskMatchesCharacter(preset.startupTask, identity)) return true;
    return (preset.tasks || []).some((t) => t.enabled && scheduler.taskMatchesCharacter(t, identity));
}

/** Chỉ dựng lại engine khi có tác vụ đang bật; không có tác vụ thì giữ chờ để tránh tạo sổ thế giới trò chuyện */
function reinitEngineIfNeeded() {
    if (hasRunnableTasks()) {
        engine.reinit();
    } else {
        log('skip engine.reinit: Bộ cấu hình hiện tại không có tác vụ đang bật, giữ chờ (không tạo sổ thế giới trò chuyện)');
    }
}

export function openPanel(mode) {
    buildPanel();
    const root = $(PANEL_ID);
    if (!root) return;
    if (mode) {
        const tab = root.querySelector(`.mode-tab[data-mode="${mode}"]`);
        if (tab) tab.click();
    }
    refreshAll({ refreshScripts: !mode && ui.mode === 'scripts' });
    if (mode === 'cardwriter') renderCardWriterTab();
    root.style.display = 'flex';
}

export function closePanel() {
    const root = $(PANEL_ID);
    if (root) root.style.display = 'none';
}

export function isPanelOpen() {
    const root = $(PANEL_ID);
    return !!root && root.style.display !== 'none';
}

/** Nút chuyển giao diện: 🌙=hiện đang sáng (bấm để sang tối) ☀️=hiện đang tối (bấm để về sáng) */
function updateThemeButton() {
    const btn = $('ra_theme_toggle');
    if (btn) btn.textContent = isDarkMode() ? '☀️' : '🌙';
}

function refreshAll({ refreshScripts = false } = {}) {
    updateThemeButton();
    const { data, layer, source } = config.resolveConfig();
    if (!ui.editingPresetId || !data.presets.some((p) => p.id === ui.editingPresetId)) {
        ui.editingPresetId = data.activePresetId || data.presets[0]?.id;
    }
    renderStatus(layer, source);
    renderPresetDisplay(data, layer);
    renderManualButtons(data, layer);
    renderSchedule(data, layer);
    checkEntryStatus(data);
    renderPresetList(data);
    loadApiTab(data);
    ui.jailbreakItems = loadJailbreakItemsGlobal(data);
    renderJailbreakItems();
    ui.tags = [...(data.customContentTags || [])];
    renderTagsList();
    renderSummaryProviders(data);
    void archive.ensureArchiveTab();
    renderFormatMarks(data);
    const unlimitedEl = $('ra_unlimited_chars');
    if (unlimitedEl) unlimitedEl.checked = data.unlimitedInputChars === true;
    renderSchemeTabs();
    loadSchemeToUI(ui.editingPresetId);
    ui.refs = getEditingPreset(data).referencePool ? [...getEditingPreset(data).referencePool] : [];
    renderRefPool();
    renderBindingTab(layer);
    renderPresetSummary();
    if (refreshScripts && ui.mode === 'scripts') renderScriptPanel();
}

function buildPanel() {
    if (panelBuilt && $(PANEL_ID)) return;
    agentPanelCleanup?.();
    agentModeCleanup?.();
    if ($(PANEL_ID)) $(PANEL_ID).remove();

    const root = document.createElement('div');
    root.id = PANEL_ID;
    root.innerHTML = buildShellHtml();
    document.body.appendChild(root);
    panelBuilt = true;

    wireTabs(root);
    wireGlobalInteractions();
    wirePlayerSections();
    wireJailbreakControls();
    wireTagControls();
    wireRefPoolControls();
    wireTaskControls();
    wireDirectorControls();
    wireBindingControls();
    wireFormatMarks();
    wirePresetIoControls();
    wireCardWriterControls(root);

    on($('ra_close'), 'click', closePanel);
    root.querySelector('.ra-mask')?.addEventListener('click', closePanel);
    on($('ra_theme_toggle'), 'click', () => {
        const next = !isDarkMode();
        config.saveUi({ darkMode: next });
        window.dispatchEvent(new CustomEvent('ruby:ui-changed'));
        updateThemeButton();
    });
    updateThemeButton();
}

function buildShellHtml() {
    return `
    <div class="ra-mask"></div>
    <div class="card">
        <div class="title-bar">
            <div>
                <h1>◆ Hệ thống phân tích nhân vật RUBY ◆</h1>
                <div class="subtitle">Ruby Universal Bot Yield - Extension phân tích độc lập</div>
            </div>
            <div style="display:flex;gap:8px;align-items:center;">
                <button id="ra_theme_toggle" class="close-btn" title="Chuyển chế độ Tối / Sáng">🌙</button>
                <button id="ra_close" class="close-btn">✕ Đóng</button>
            </div>
        </div>

        <div class="mode-tabs">
            <div class="mode-tab player active" data-mode="player">🎮 Giao diện người chơi</div>
            <div class="mode-tab scripts" data-mode="scripts">🧩 Script</div>
            <div class="mode-tab creator active" data-mode="creator">🛠️ Giao diện tác giả</div>
            <div class="mode-tab cardwriter" data-mode="cardwriter">✍️ Viết thẻ</div>
        </div>

        <div class="body">
            <div class="panel-content active" data-panel="player">
                <div class="sub-tabs">
                    <div class="sub-tab active" data-sub="main">📊 Bảng chính</div>
                    <div class="sub-tab" data-sub="presets">🎯 Bộ cấu hình</div>
                    <div class="sub-tab" data-sub="api">⚙️ Cài đặt API</div>
                    <div class="sub-tab" data-sub="jailbreak">🧩 Phá giới hạn tùy chỉnh</div>
                    <div class="sub-tab" data-sub="tags">🏷️ Thẻ chính văn</div>
                    <div class="sub-tab" data-sub="summary">📋 Cổng tóm tắt</div>
                    <div class="sub-tab" data-sub="archive">📖 Hồ sơ phân tích</div>
                </div>

                <div class="sub-content active" data-subcontent="main" style="padding:16px;">
                    <div class="form-section">
                        <div class="form-header red">■ Trạng thái hệ thống</div>
                        <div class="form-body"><div id="ra_status" class="status-box">Đang kiểm tra...</div></div>
                    </div>
                    <div class="form-section">
                        <div class="form-header red">■ Bộ cấu hình hiện tại</div>
                        <div class="form-body">
                            <div id="ra_current_preset" class="status-box" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;"></div>
                        </div>
                    </div>
                    <div class="form-section">
                        <div class="form-header red">■ Chạy phân tích thủ công</div>
                        <div class="form-body">
                            <div style="margin-bottom:6px;display:flex;gap:16px;flex-wrap:wrap;">
                                <label class="inline" style="cursor:pointer;" title="Chỉ phân tích thủ công: khi bật sẽ tạm dừng toàn bộ hai luồng tự động chu kỳ/đạo diễn — phản hồi AI mới không tự động kích hoạt phân tích, chạy thủ công đi theo luồng thủ công độc lập (dấu trang riêng, không tính vào thống kê lặp của đạo diễn); khi tắt, lập lịch tự động tiếp tục từ hiện tại (không chạy bù phần tồn đọng lúc tạm dừng), chạy thủ công quay lại chế độ bổ sung (dùng chung tiến độ đọc với luồng tự động)">
                                    <input type="checkbox" id="ra_pure_manual"> <span style="font-size:12px;color:var(--ra-text-2);">Chỉ phân tích thủ công</span>
                                </label>
                                <label class="inline" style="cursor:pointer;" title="Bỏ qua tầng mới nhất: khi RUBY đọc sẽ không đọc và không đếm phản hồi AI mới nhất (cùng tin nhắn bạn mới gửi sau đó) — nếu tầng mới nhất bị cắt cụt/lỗi sẽ không bị tính là đã phân tích, để dành lần sau đọc, tránh tầng lỗi làm hỏng kết quả">
                                    <input type="checkbox" id="ra_ignore_latest"> <span style="font-size:12px;color:var(--ra-text-2);">Bỏ qua tầng mới nhất</span>
                                </label>
                                <span class="inline" title="Vị trí hiển thị: Bóng nổi = quả cầu nổi trên màn hình (kéo thả được); Thanh QR = hiển thị nút chính RUBY ở khu vực thanh trả lời nhanh phía trên ô nhập (chấm trạng thái + mở bảng, tự ẩn bóng nổi)">
                                    <span style="font-size:12px;color:var(--ra-text-2);">Vị trí hiển thị</span>
                                    <span class="ra-seg" id="ra_entry_mode_seg" role="group" aria-label="Vị trí hiển thị">
                                        <button type="button" class="ra-seg-btn" data-mode="orb">Bóng nổi</button>
                                        <button type="button" class="ra-seg-btn" data-mode="qrbar">Thanh QR</button>
                                    </span>
                                </span>
                            </div>
                            <div id="ra_pure_manual_tip" class="tip" style="margin:0 0 8px;"></div>
                            <div id="ra_manual_buttons" style="display:flex;flex-wrap:wrap;gap:10px;"><span>Đang tải...</span></div>
                            <div style="margin-top:12px;padding:8px 10px;border:1.5px dashed #C41E3A;border-radius:6px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                                <button id="ra_director_reset" class="btn red small">🧹 Xóa kế hoạch đạo diễn và xếp lại</button>
                                <span style="font-size:12px;color:var(--ra-text-2);">Công cụ gỡ lỗi — hủy kế hoạch đạo diễn hiện tại (hủy hết tác vụ chờ kích hoạt) và cho đạo diễn lập lại kế hoạch ngay theo chính văn hiện tại; dùng khi đạo diễn bị kẹt, kế hoạch lỗi hoặc tác vụ không chạy</span>
                            </div>
                            <div style="margin-top:10px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                                <button id="ra_restore_snapshot" class="btn outline small" title="Khôi phục lại nội dung trước khi tác vụ phân tích gần nhất ghi vào mục đầu ra — dùng khi phân tích lỗi ghi đè mất kết quả tốt">⏪ Khôi phục ảnh chụp tầng trước</button>
                                <span id="ra_restore_snapshot_info" style="font-size:12px;color:var(--ra-text-2);"></span>
                            </div>
                            <div class="tip">Nhấn nút để ép chạy tác vụ phân tích tương ứng, không chịu giới hạn tầng; chạy thủ công không làm gián đoạn chu kỳ tự động chạy nền.</div>
                        </div>
                    </div>
                    <div class="form-section">
                        <div class="form-header red">■ Lịch trình kích hoạt tác vụ</div>
                        <div class="form-body">
                            <div id="ra_schedule" class="status-box">Chưa có tác vụ</div>
                            <div class="tip">⚠️ Số tầng chỉ tính tin nhắn AI trả lời, không tính tin nhắn của người dùng</div>
                        </div>
                    </div>
                    <div class="form-section">
                        <div class="form-header red">■ Kiểm tra trạng thái mục</div>
                        <div class="form-body"><div id="ra_entries" class="status-box">Đang kiểm tra...</div></div>
                    </div>
                </div>

                <div class="sub-content" data-subcontent="presets" style="padding:16px;display:none;">
                    <div class="form-section">
                        <div class="form-header red">■ Các bộ cấu hình khả dụng</div>
                        <div class="form-body">
                            <div class="tip" style="margin-top:0;margin-bottom:16px;">
                                🎯 <strong>Bộ cấu hình</strong>: Tác giả có thể thiết lập sẵn nhiều bộ cấu hình tác vụ khác nhau, bạn có thể chuyển đổi tùy nhu cầu.<br>
                                Sau khi chuyển bộ, các tác vụ phân tích sẽ chạy theo thiết lập của bộ mới.
                            </div>
                            <div id="ra_preset_list" style="display:flex;flex-direction:column;gap:12px;"></div>
                        </div>
                    </div>
                    <div class="form-section">
                        <div class="form-header red">■ Chi tiết bộ cấu hình hiện tại</div>
                        <div class="form-body"><div id="ra_preset_detail" class="status-box"></div></div>
                    </div>
                </div>

                <div class="sub-content" data-subcontent="api" style="padding:16px;display:none;">
                    <div class="form-section">
                        <div class="form-header red">■ Kênh API</div>
                        <div class="form-body">
                            <div class="form-row">
                                <span class="form-label">Chọn kênh</span>
                                <select id="ra_api_provider" class="w200">
                                    <option value="main">API chính SillyTavern (dùng kết nối hiện tại)</option>
                                    <option value="deepseek">DeepSeek Official API (chỉ cần điền API Key)</option>
                                    <option value="opencode-go">Gói chính thức OpenCode Go</option>
                                    <option value="custom">Endpoint tùy chỉnh tương thích OpenAI</option>
                                </select>
                            </div>
                            <div class="form-row" id="ra_api_url_wrap">
                                <span class="form-label">Địa chỉ API</span>
                                <input id="ra_api_url" class="w320" placeholder="https://api.openai.com/v1 hoặc https://api.deepseek.com/beta">
                            </div>
                            <div class="form-row" id="ra_api_key_wrap">
                                <span class="form-label">API Key</span>
                                <input id="ra_api_key" class="w320" type="password" placeholder="Chỉ lưu cục bộ, tuyệt đối không xuất theo thẻ nhân vật">
                            </div>
                            <div class="form-row" id="ra_api_model_wrap">
                                <span class="form-label">Tên model</span>
                                <span class="form-value" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                                    <input id="ra_api_model_text" class="w250" placeholder="VD: deepseek-chat / gpt-4o-mini (tự do nhập)">
                                    <select id="ra_api_model_select" class="w250 hidden" title="Chọn nhanh từ danh sách đã tải; nếu không muốn dùng giá trị danh sách hãy nhập tự do ở ô bên trái"></select>
                                    <button id="ra_api_connect" class="btn outline small">Kết nối / Tải model</button>
                                </span>
                            </div>
                            <div class="form-row">
                                <span class="form-label">Tùy chọn</span>
                                <span class="form-value" style="display:flex;gap:16px;flex-wrap:wrap;">
                                    <label class="inline" id="ra_api_stream_label" title="Công tắc này chỉ điều khiển kiểu gửi của endpoint tùy chỉnh; API chính có dùng streaming hay không do cơ chế SillyTavern tự quyết theo backend hiện tại, RUBY không can thiệp"><input type="checkbox" id="ra_api_stream" checked> Truyền streaming</label>
                                    <label class="inline" id="ra_api_thinking_label" title="Chỉ điều khiển chế độ suy luận của DeepSeek Official API, mặc định tắt (thinking.type=disabled), tick để bật (enabled). Khác với việc truyền lại reasoning_content; RUBY tự động giữ và gửi lại trường suy luận của assistant, không cần bật công tắc này để sửa lỗi thiếu trường."><input type="checkbox" id="ra_api_thinking"> Bật chế độ suy luận (DeepSeek)</label>
                                    <label class="inline"><input type="checkbox" id="ra_notify" checked> Thông báo tiến độ phân tích</label>
                                    <label class="inline" title="Bật/tắt hiển thị bóng nổi; nếu trang người chơi đã chọn 'Thanh QR' ở mục vị trí hiển thị thì lối vào do hàng nút Thanh QR tiếp quản, công tắc này không có tác dụng"><input type="checkbox" id="ra_orb_show" checked> Hiện bóng nổi</label>
                                </span>
                            </div>
                            <div class="form-row" id="ra_dir_api_wrap" style="flex-direction:column;align-items:stretch;gap:8px;border:1.5px dashed #bbb;border-radius:6px;padding:10px 12px;">
                                <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                                    <label class="inline" id="ra_dir_api_toggle_label" style="font-weight:700;">
                                        <input type="checkbox" id="ra_dir_api_enabled"> 🎬 API đạo diễn độc lập
                                    </label>
                                    <span class="director-help" data-help="Đạo diễn là mắt xích đòi hỏi trí thông minh cao nhất toàn hệ thống — nó cần hiểu diễn biến cốt truyện, cân nhắc độ ưu tiên tác vụ và lên nhịp kích hoạt. Tác vụ phân tích dùng model rẻ và nhanh hoàn toàn ổn, nhưng đạo diễn nên đổi sang model thông minh hơn (model suy luận mạnh hơn) để chất lượng lập lịch tăng rõ rệt. Khi tick sẽ mặc định chép địa chỉ và key của RUBY API hiện tại, chỉ cần chọn lại model; có thể sửa địa chỉ/key nếu cần. Cách truyền (streaming hay không) hoàn toàn theo cài đặt RUBY API cơ bản.">?</span>
                                    <span id="ra_dir_api_hint" class="hidden" style="font-size:11px;color:#C41E3A;font-weight:700;">⚠ Chế độ đạo diễn đang bật — khuyến nghị cấu hình API đạo diễn độc lập và chọn model mạnh hơn</span>
                                </div>
                                <div id="ra_dir_api_fields" class="hidden" style="display:flex;flex-direction:column;gap:8px;">
                                    <div class="form-row" style="margin:0;">
                                        <span class="form-label">Địa chỉ API</span>
                                        <input id="ra_dir_api_url" class="w320" placeholder="Mặc định = địa chỉ RUBY API hiện tại">
                                    </div>
                                    <div class="form-row" style="margin:0;">
                                        <span class="form-label">API Key</span>
                                        <input id="ra_dir_api_key" class="w320" type="password" placeholder="Mặc định = key RUBY API hiện tại">
                                    </div>
                                    <div class="form-row" style="margin:0;">
                                        <span class="form-label">Tên model</span>
                                        <span class="form-value" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                                            <input id="ra_dir_api_model_text" class="w250" placeholder="Mặc định = model RUBY API hiện tại (tự do nhập)">
                                            <select id="ra_dir_api_model_select" class="w250 hidden" title="Chọn nhanh từ danh sách đã tải; nếu không muốn dùng giá trị danh sách hãy nhập tự do ở ô bên trái"></select>
                                            <button id="ra_dir_api_connect" class="btn outline small">Kết nối / Tải model</button>
                                        </span>
                                    </div>
                                </div>
                            </div>
                            <div class="tip" style="margin-top:8px;">
                                💡 <strong>API chính</strong>: Đi qua <code>generateRaw</code> gốc của SillyTavern theo model đang kết nối, chỉ mượn kênh — <u>không chèn lời nhắc của preset</u> (main prompt/jailbreak/thẻ nhân vật/lịch sử chat đều không vào ngữ cảnh), chỉ gửi tin nhắn phá giới hạn và lời nhắc tác vụ do RUBY tự lắp ráp, cùng cơ chế quiet prompt của SillyTavern; tham số tạo sinh của RUBY được ghi đè vào request qua event hook chính thức.<br>
                                💡 <strong>DeepSeek Official</strong>: Sau khi chọn kênh chính thức chỉ cần điền API Key, mặc định dùng <code>deepseek-flash</code>; <strong>OpenCode Go</strong>: chọn kênh gói và tải model khả dụng, RUBY tự đính kèm mã phiên theo yêu cầu chính thức. Endpoint tùy chỉnh vẫn hỗ trợ giao thức tương thích OpenAI (OpenRouter, GLM...), chỉ cần điền URL tới đoạn phiên bản (như <code>/v1</code>, <code>/beta</code>).<br>
                                🔒 Cả hai kênh đều theo dạng request gốc của SillyTavern, chạy bất đồng bộ ở nền; key chỉ lưu trong cài đặt extension cục bộ, không vào thẻ nhân vật, sổ thế giới hay mẫu cấu hình.
                            </div>
                        </div>
                    </div>

                    <div class="form-section">
                        <div class="form-header red">■ Chuyển nhanh bộ cấu hình API</div>
                         <div class="form-body">
                             <div class="tip" style="margin-top:0;margin-bottom:10px;">
                                 Sau khi lưu một bộ địa chỉ / key / model thường dùng, có thể áp dụng ngay tại trang này, API đạo diễn và Agent API. Bộ cấu hình chỉ lưu cục bộ, không ghi vào thẻ nhân vật; chuyển bộ không làm thay đổi kết nối gốc của SillyTavern.<br>
                                 Nhãn <strong>✔ Đang dùng</strong> trong danh sách chỉ là dấu trạng thái: cho biết kênh / địa chỉ / model của bộ này khớp với cài đặt đang hiệu lực của RUBY API cơ bản, không phải nút bấm; nút thực sự chuyển đổi là "Áp dụng cho RUBY" bên phải.
                             </div>
                             <div class="form-row" style="align-items:center;gap:8px;flex-wrap:wrap;">
                                 <span class="form-label">Tên bộ</span>
                                 <input id="ra_api_profile_name" class="w250" placeholder="Ví dụ: DeepSeek chính / OpenRouter">
                                 <button id="ra_api_profile_save" class="btn red small">💾 Lưu cấu hình hiện tại</button>
                             </div>
                             <div id="ra_api_profiles" class="api-profile-list"></div>
                         </div>
                     </div>

                     <div class="form-section">
                         <div class="form-header red">■ Tham số tạo sinh</div>
                        <div class="form-body">
                            <div class="tip" style="margin-top:0;margin-bottom:10px;">
                                💡 <strong>Mặc định không gửi bất kỳ tham số tạo sinh nào</strong>: API chính dùng thiết lập sampling của preset SillyTavern hiện tại, endpoint tùy chỉnh dùng mặc định nhà cung cấp.<br>
                                Khi cần tùy chỉnh hãy tick công tắc bên dưới; <u>các tham số để trống vẫn không được gửi</u>.
                            </div>
                            <div class="form-row">
                                <span class="form-label">Công tắc tham số</span>
                                <label class="inline"><input type="checkbox" id="ra_gen_enable"> Bật tham số tạo sinh tùy chỉnh</label>
                            </div>
                            <div class="form-row"><span class="form-label">Temperature</span><input id="ra_gen_temp" class="w100" type="number" step="0.01" min="0" max="2" placeholder="Không gửi"></div>
                            <div class="form-row"><span class="form-label">Top P</span><input id="ra_gen_top_p" class="w100" type="number" step="0.01" min="0.01" max="1" placeholder="Không gửi"></div>
                            <div class="form-row"><span class="form-label">Top K</span><input id="ra_gen_top_k" class="w100" type="number" step="1" min="1" placeholder="Không gửi"></div>
                            <div class="form-row"><span class="form-label">Presence Penalty</span><input id="ra_gen_pp" class="w100" type="number" step="0.01" min="-2" max="2" placeholder="Không gửi"></div>
                            <div class="form-row"><span class="form-label">Frequency Penalty</span><input id="ra_gen_fp" class="w100" type="number" step="0.01" min="-2" max="2" placeholder="Không gửi"></div>
                            <div class="form-row">
                                <span class="form-label">Mức độ suy luận</span>
                                <select id="ra_gen_effort" class="w150">
                                    <option value="">Không gửi</option>
                                    <option value="low">low</option>
                                    <option value="medium">medium</option>
                                    <option value="high">high</option>
                                </select>
                            </div>
                            <div class="btn-row" style="border-top:none;padding-top:0;">
                                <button id="ra_gen_reset" class="btn outline small">Xóa trắng tham số (Khôi phục mặc định)</button>
                            </div>
                        </div>
                    </div>

                    <div class="tip">💡 Tham số tạo sinh lưu theo tầng cấu hình hiện tại (nhúng thẻ nhân vật / tạm lưu toàn cục); thông tin xác thực API chỉ lưu cục bộ.</div>
                    <div class="btn-row"><button id="ra_api_save" class="btn red">💾 Lưu cài đặt API</button></div>
                </div>

                <div class="sub-content" data-subcontent="jailbreak" style="padding:16px;display:none;">
                    <div class="form-section">
                        <div class="form-header red">■ Tin nhắn phá giới hạn tùy chỉnh</div>
                        <div class="form-body">
                            <div class="tip" style="margin-top:0;margin-bottom:12px;">
                                💡 Lời nhắc tác vụ luôn được gửi cố định dưới dạng tin nhắn <code>user</code>. Tại đây có thể chỉnh các tin nhắn phá giới hạn trước/sau nó, vai trò tin nhắn và vị trí chèn; <code>{{taskType}}</code> tự động thay bằng tên tác vụ hiện tại.<br>🔒 Cài đặt phá giới hạn được <strong>lưu toàn cục</strong>, chuyển preset/thẻ nhân vật hoặc nhập mẫu cấu hình đều không ghi đè.
                            </div>
                            <div id="ra_jailbreak_items"></div>
                            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">
                                <button id="ra_jb_add" class="btn green small">➕ Thêm văn bản</button>
                                <button id="ra_jb_reset" class="btn outline small">Khôi phục mặc định</button>
                            </div>
                        </div>
                    </div>
                    <div class="btn-row">
                        <button id="ra_jb_export" class="btn green small">📤 Xuất phá giới hạn</button>
                        <button id="ra_jb_import" class="btn blue small">📥 Nhập phá giới hạn</button>
                        <button id="ra_jb_save" class="btn red">💾 Lưu cài đặt phá giới hạn</button>
                        <input type="file" id="ra_jb_file_input" accept=".json" style="display:none;">
                    </div>
                </div>

                <div class="sub-content" data-subcontent="tags" style="padding:16px;display:none;">
                    <div class="form-section">
                        <div class="form-header red">■ Thẻ trích xuất chính văn tùy chỉnh</div>
                        <div class="form-body">
                            <div class="form-row" style="border-bottom:none;">
                                <span class="form-label">Thêm thẻ</span>
                                <span class="form-value" style="display:flex;gap:8px;">
                                    <input id="ra_new_tag_input" class="w200" placeholder="Nhập tên thẻ (VD: story, novel)">
                                    <button id="ra_add_tag_btn" class="btn green small">➕ Thêm</button>
                                </span>
                            </div>
                            <div id="ra_tags_list" style="display:flex;flex-wrap:wrap;gap:8px;min-height:40px;padding:10px;background:var(--ra-surface-2);border:1px solid var(--ra-border-strong);border-radius:3px;margin-top:10px;"></div>
                            <div class="tip">Thẻ chính văn tích hợp sẵn: game, content, maintext, text, body, message. Khi gặp khối &lt;game&gt; hoàn chỉnh sẽ ưu tiên chỉ trích xuất chính văn bên trong khối mà không cần thêm thủ công; các trường hợp còn lại thẻ tùy chỉnh ưu tiên hơn thẻ mặc định khác. Sau khi thêm cần bấm "Lưu cài đặt thẻ" để có hiệu lực.</div>
                        </div>
                    </div>
                    <div class="btn-row"><button id="ra_tags_save" class="btn red">💾 Lưu cài đặt thẻ</button></div>
                </div>

                <div class="sub-content" data-subcontent="summary" style="padding:16px;display:none;">
                    <div class="form-section">
                        <div class="form-header red" style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
                            <span>■ Cổng tóm tắt</span>
                            <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-size:12px;font-weight:400;letter-spacing:0;color:#fff;user-select:none;white-space:nowrap;"
                                   title="Công tắc giới hạn ký tự toàn cục: không tick = mặc định giới hạn 200.000 ký tự (cắt bỏ phần dư cuối); tick = không giới hạn, chèn toàn bộ chính văn. Chỉ áp dụng cho chính văn hội thoại — mục tham khảo và đầu ra phân tích lịch sử luôn giữ nguyên vẹn">
                                <input type="checkbox" id="ra_unlimited_chars"> ♾️ Không giới hạn ký tự
                            </label>
                        </div>
                        <div class="form-body">
                            <div class="tip" style="margin-top:0;margin-bottom:12px;">
                                Sau khi bật, lúc phân tích <strong>các tầng đã được công cụ tóm tắt xử lý</strong> sẽ dùng nội dung tóm tắt thay thế chính văn gốc để chèn vào; các tầng mới sau ranh giới tóm tắt vẫn đọc nguyên văn. Vị trí chu kỳ, đếm tầng và tính dấu trang đã đọc của từng tác vụ <strong>hoàn toàn không bị ảnh hưởng</strong>.
                            </div>
                            <div id="ra_summary_providers"></div>
                        </div>
                    </div>
                    <div class="form-section">
                        <div class="form-header red">■ Nguyên lý hoạt động</div>
                        <div class="form-body">
                            <div class="status-box">
                                ① Đọc bản tóm tắt có cấu trúc do công cụ tóm tắt ghi vào metadata trò chuyện (chỉ đọc, không sửa dữ liệu tóm tắt)<br>
                                ② Các tầng từ dấu trang → ranh giới tóm tắt → thay bằng văn bản tóm tắt (khi bật không còn giới hạn cửa sổ đọc 20 tầng)<br>
                                ③ Từ ranh giới tóm tắt → tầng mới nhất → đọc tăng tiến nguyên văn như thường<br>
                                ④ Tổng "tóm tắt + chính văn mới" mặc định giới hạn 200.000 ký tự (có thể tick "♾️ Không giới hạn ký tự" cạnh tiêu đề "■ Cổng tóm tắt" ở trang này để tắt); mục tham khảo và tham chiếu đầu ra phân tích không bị ảnh hưởng<br>
                                ⑤ Công cụ tóm tắt chưa cài hoặc cuộc trò chuyện này chưa có dữ liệu tóm tắt → tự động quay về chế độ nguyên văn (thông báo trên console)
                            </div>
                        </div>
                    </div>
                </div>

                <div class="sub-content" data-subcontent="archive" style="padding:16px;display:none;">
                    <div class="form-section">
                        <div class="form-header red" style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
                            <span>■ Hồ sơ phân tích</span>
                            <button id="ra_archive_open_manager" class="btn outline small" title="Mở tổng quan sổ thế giới thống nhất, dọn sổ cũ, cài đặt bảo vệ và sao lưu khôi phục">🗂️ Quản lý sách thống nhất</button>
                        </div>
                        <div class="form-body">
                            <div class="tip" style="margin-top:0;margin-bottom:12px;">
                                Đọc sổ thế giới của cuộc trò chuyện hiện tại, hiển thị các bản ghi phân tích RUBY theo nhóm <strong>Có mặt / Lịch sử / Cố định</strong>; sau khi chọn mục có thể bấm "Phân tích" để chạy tác vụ phân tích tương ứng.<br>
                                Bấm "Kho sách" hoặc nút góc trên bên phải để mở trung tâm quản lý sổ thế giới thống nhất (Tổng quan hợp nhất / Dọn sổ cũ / Cài đặt bảo vệ / Sao lưu khôi phục).
                            </div>
                            <div id="ra_archive_view"></div>
                        </div>
                    </div>
                </div>
            </div>

            <div class="panel-content" data-panel="creator">
                <div class="sub-tabs">
                    <div class="sub-tab active" data-sub="refs">📚 Kho mục tham khảo</div>
                    <div class="sub-tab" data-sub="tasks">📋 Cấu hình tác vụ</div>
                    <div class="sub-tab" data-sub="marks">🛡️ Bảo vệ định dạng</div>
                    <div class="sub-tab" data-sub="binding">🔗 Gắn kết nhân vật</div>
                    <div class="sub-tab" data-sub="preset">📦 Xuất / Nhập</div>
                    <div class="sub-tab" data-sub="help">❓ Trợ giúp</div>
                </div>

                <div class="sub-content active" data-subcontent="refs" style="padding:16px;">
                    <div class="form-section">
                        <div class="form-header blue">■ Kho mục tham khảo</div>
                        <div class="form-body">
                            <div class="tip" style="margin-top:0;margin-bottom:12px;">
                                Sau khi bấm "Quét sổ thế giới nhân vật" sẽ liệt kê toàn bộ từ khóa khả dụng, chia 2 nhóm: <strong>Đã thêm vào tham khảo</strong> (thu gọn được) và <strong>Chưa thêm</strong>. Tick chọn mục cần thiết rồi lưu, kho tham khảo chỉ giữ lại các mục đã tick và tự động sinh tên biến.<br><br>
                                <strong>📖 Ưu tiên đọc:</strong> Ưu tiên đọc phiên bản mới nhất từ <u>sổ thế giới trò chuyện</u>, không có mới lùi về đọc bản gốc từ <u>sổ thế giới nhân vật</u>.
                            </div>
                            <div id="ra_ref_pool_list"></div>
                            <div style="display:flex;gap:8px;align-items:center;margin-top:12px;padding-top:12px;border-top:1px dashed #999;">
                                <button id="ra_scan_refs_btn" class="btn green">🔍 Quét sổ thế giới nhân vật</button>
                                <button id="ra_refs_save" class="btn blue">💾 Lưu cấu hình kho tham khảo</button>
                            </div>
                        </div>
                    </div>
                    <div class="form-section">
                        <div class="form-header blue">■ Biến tích hợp hệ thống</div>
                        <div class="form-body">
                            <div class="status-box">
                                <div><code>{{recentMessages}}</code> → Mỗi tác vụ tự ghi nhận tầng đã đọc, lần sau chỉ đọc tầng mới chưa đọc (gồm cả chính văn bị ẩn), tối đa 20 tầng mỗi lần; giới hạn chính văn mặc định <strong>200.000 ký tự</strong> (có thể tick "♾️ Không giới hạn ký tự" cạnh tiêu đề trang "Cổng tóm tắt" để tắt), phần dư cuối bị cắt bỏ</div>
                                <div><code>{{CHAR_NAME}}</code> → Tên nhân vật cấu hình ở trên</div>
                                <div style="margin-top:8px;color:#333;">Biến đầu ra tác vụ: {{task_ID_Tác_Vụ_Output}} (VD: {{task_1_Output}})</div>
                            </div>
                            <div class="tip" style="margin-top:8px;">
                                💡 <strong>Cơ chế đọc tăng tiến</strong>: Mỗi tác vụ phân tích tự quản lý "dấu trang đã đọc" (lưu trong metadata trò chuyện).<br>
                                Mỗi lần kích hoạt chỉ đọc <u>các tầng mới</u> sau lần trước (gồm cả chính văn bị SillyTavern ẩn), không đọc lại phần đã đọc, tối đa 20 tầng gần nhất mỗi lần.<br>
                                ⚠️ Khi chính văn đầu vào một lần vượt <strong>200.000 ký tự</strong> sẽ dừng, phần dư phía sau bỏ qua trực tiếp (giữ phần đầu); tick "♾️ Không giới hạn ký tự" cạnh tiêu đề trang "Cổng tóm tắt" để tắt giới hạn này. Giới hạn chỉ áp dụng cho chính văn hội thoại — mục tham khảo và đầu ra phân tích lịch sử được giữ trọn vẹn, không bao giờ mất do cắt ngắn.<br>
                                Thoát ra vào lại sẽ đọc tiếp từ dấu trang; cuộc trò chuyện mới đọc 20 tầng gần nhất. Dấu trang từng tác vụ độc lập với nhau.
                            </div>
                        </div>
                    </div>
                </div>

                <div class="sub-content" data-subcontent="tasks" style="padding:0;display:none;">
                    <div id="ra_director_flip_bar" style="padding:10px 16px 0;display:flex;gap:8px;align-items:center;">
                        <button id="ra_director_flip" class="btn director-flip-btn director-enter" style="flex:1;padding:10px;font-size:14px;font-weight:700;">🎬 Chế độ đạo diễn</button>
                        <span class="director-help" data-help="Chế độ đạo diễn: khi bật, Ruby với vai trò đạo diễn sẽ chạy một lần ở vị trí 1 chu kỳ này (sau 1 phản hồi AI), dựa trên diễn biến cốt truyện, độ ưu tiên tác vụ và lịch sử 5 chu kỳ gần nhất để xếp vị trí kích hoạt từng tác vụ phân tích cho chu kỳ này. Sau khi đạo diễn lập lịch, vị trí chu kỳ tĩnh của tác vụ thường được tiếp quản; tác vụ được đạo diễn xếp sẽ đến điểm là chạy (bỏ qua quét từ khóa). Bấm nút bên trái để vào trang cấu hình đạo diễn.">?</span>
                    </div>
                    <div id="ra_tasks_view">
                    <div id="ra_scheme_tabs" class="scheme-tabs"></div>
                    <div id="ra_scheme_area" class="tasks-flex" style="padding:16px;">
                        <div class="scheme-header">
                            <span style="font-size:14px;">📋</span>
                            <input id="ra_scheme_name_input" placeholder="Tên bộ cấu hình" value="Bộ mặc định">
                            <div class="scheme-actions">
                                <button id="ra_scheme_activate_btn" title="Đặt làm bộ người chơi đang dùng">🎯 Kích hoạt</button>
                                <button id="ra_scheme_delete_btn" class="danger" title="Xóa bộ cấu hình này">🗑️ Xóa</button>
                            </div>
                        </div>
                        <div class="cycle-sticky">
                            <div class="cycle-title-row">
                                <span class="cycle-icon">🔄</span>
                                <span class="cycle-title">Dòng thời gian phân tích chu kỳ</span>
                                <span class="help-tip" data-tip="Một đường biểu thị một chu kỳ.&#10;Vạch đứng = tác vụ sẽ kích hoạt phân tích,&#10;Vị trí = kích hoạt ở phản hồi AI thứ mấy trong chu kỳ.&#10;Mũi tên chạy hết sẽ quay về vị trí 1 lặp lại">?</span>
                            </div>
                            <div id="ra_cycle_timeline" class="cycle-timeline"><div class="cycle-track"></div></div>
                            <div class="cycle-status-row">
                                <span id="ra_cycle_length_badge" class="cycle-length">Độ dài chu kỳ: - lần AI trả lời</span>
                                <span id="ra_cycle_counter_badge" class="cycle-counter" title="Tầng phản hồi AI hiện tại (tính trực tiếp từ lịch sử trò chuyện)">AI trả lời: -</span>
                            </div>
                        </div>
                        <div class="cycle-fold collapsed">
                            <div class="cycle-fold-header" data-cycle-fold>
                                <span class="fold-arrow">▼</span>
                                <span>📊 Chi tiết chu kỳ và thứ tự thực thi tác vụ</span>
                            </div>
                            <div class="cycle-fold-body">
                                <div class="cycle-info">
                                    <div class="cycle-trigger-info">
                                        💡 <strong>Cơ chế kích hoạt (hướng sự kiện)</strong>: Extension tự động lắng nghe nền sau khi tải hội thoại, được kích hoạt bởi sự kiện gốc SillyTavern sau mỗi phản hồi AI.<br>
                                        Vị trí chu kỳ = ((Tầng phản hồi AI - 1) % Độ dài chu kỳ) + 1, tính trực tiếp bằng hàm thuần không cần biến đếm. Lượt bỏ sót tự động tích lũy chạy bù.
                                    </div>
                                    <div class="cycle-legend">
                                        <div class="cycle-legend-item"><span class="dot task"></span>Tác vụ phân tích</div>
                                        <div class="cycle-legend-item">🔁 Vòng lặp chu kỳ</div>
                                    </div>
                                    <div id="ra_cycle_task_list" class="cycle-task-list"></div>
                                    <div class="cycle-note">
                                        💡 <strong>Giải thích chu kỳ</strong>: Độ dài chu kỳ = vị trí chu kỳ của tác vụ cuối cùng. Hết chu kỳ, bộ đếm tiếp tục tăng nhưng vị trí quay về 1.<br>
                                        📊 Biến đầu ra của mỗi tác vụ có thể được tác vụ sau tham chiếu (phân tích theo chu kỳ).<br>
                                        ⚠️ "Vị trí chu kỳ" của tác vụ cho biết kích hoạt ở phản hồi AI thứ mấy trong mỗi chu kỳ (bắt đầu từ 1).<br>
                                        🔄 <strong>Nhiều tác vụ cùng vị trí</strong>: Khi nhiều tác vụ ở cùng một vị trí chu kỳ, chúng sẽ <u>gửi request API riêng biệt</u> chạy độc lập theo thứ tự, đầu ra tác vụ trước có thể được tác vụ sau tham chiếu.
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div class="task-scroll-area">
                            <div class="form-section">
                                <div class="form-header blue">■ Danh sách tác vụ <span style="font-weight:400;font-size:12px;opacity:0.8;">(thêm động, không giới hạn số lượng)</span></div>
                                <div class="form-body">
                                    <div class="tip" style="margin-top:0;margin-bottom:12px;">
                                        <strong>Vị trí chu kỳ</strong>: Cho biết kích hoạt ở phản hồi AI thứ mấy trong mỗi chu kỳ (hỗ trợ nhiều vị trí, cách nhau bằng dấu phẩy, VD: 5,10,15). Độ dài chu kỳ = số lớn nhất trong tất cả các tác vụ.<br>
                                        💡 <strong>Từ khóa phụ thêm</strong>: Có thể thêm từ khóa kích hoạt phụ cho mục đầu ra (như tên nhân vật), gộp chung với từ khóa mục đầu ra.<br>
                                        📄 <strong>Quyền sở hữu tác vụ</strong>: Toàn bộ cấu hình lưu trong thẻ nhân vật, tác vụ chỉ có hiệu lực theo thẻ này, không cần chỉ định nhân vật riêng.
                                    </div>
                                    <div id="ra_task_slots"></div>
                                    <div id="ra_add_task_area" class="add-task-btn">➕ Thêm tác vụ mới</div>
                                </div>
                            </div>
                        </div>
                        <div class="btn-row" style="margin-top:0;">
                            <button id="ra_tasks_reset" class="btn outline">🗑️ Xóa sạch toàn bộ tác vụ</button>
                            <button id="ra_tasks_save" class="btn blue">💾 Lưu bộ cấu hình hiện tại</button>
                        </div>
                    </div>
                    </div>
                    <div id="ra_director_view" style="display:none;padding:16px;"></div>
                </div>

                <div class="sub-content" data-subcontent="marks" style="padding:16px;display:none;">
                    <div class="form-section">
                        <div class="form-header red">■ Sơ đồ chèn (Định dạng hiện tại)</div>
                        <div class="form-body">
                            <div id="ra_marks_preview" class="status-box" style="font-family:Consolas,monospace;font-size:14px;word-break:break-all;line-height:1.8;white-space:pre-line;"></div>
                            <div class="tip" style="margin-top:8px;">
                                💡 Thẻ được RUBY ghi vào <strong>chính văn</strong> — <u>mỗi thẻ đứng riêng một dòng</u> (nhóm trước chính văn xếp theo thứ tự phía trên chính văn, nhóm sau chính văn xếp theo thứ tự phía dưới chính văn), không bao giờ dính chung dòng với chữ chính văn; cơ chế regex mặc định chạy trên chính văn. <strong>Ẩn với AI</strong> dựa vào một regex bóc <code>promptOnly</code> trong thẻ — "thẻ nằm trong chính văn nhưng không gửi cho AI" (<code>regex_scripts</code> trong thẻ: <code>promptOnly: true</code>, thay bằng rỗng). Bản thân RUBY khi đọc phân tích sẽ tự động bóc các thẻ này.<br>
                                💡 Tích hợp thanh trạng thái cần tổng cộng 2 regex: hiển thị dùng <code>markdownOnly</code> để thay <code>&lt;thẻ&gt;</code> thành HTML tương ứng; ẩn với AI dùng <code>promptOnly</code> để thay <code>&lt;thẻ&gt;</code> thành rỗng. Điểm neo do RUBY đảm bảo tồn tại, không phụ thuộc LLM chính xuất đúng định dạng (Bảo vệ định dạng).
                            </div>
                        </div>
                    </div>
                    <div class="form-section">
                        <div class="form-header red">■ Thẻ định dạng (Danh sách tự động gom nhóm theo Trước chính văn → Sau chính văn)</div>
                        <div class="form-body">
                            <div id="ra_marks_list"></div>
                            <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:10px;">
                                <select id="ra_marks_new_position" class="w150" title="Vị trí chèn">
                                    <option value="head">Trước chính văn</option>
                                    <option value="tail">Sau chính văn</option>
                                </select>
                                <input id="ra_marks_new_tag" class="w250" placeholder="Chỉ cần chữ thuần, VD: ThanhTrạngThái; hỗ trợ giá trị động {{var:tên_biến}} (tự bọc ngoặc nhọn)">
                                <input id="ra_marks_new_anchor" class="w250" placeholder="Tùy chọn: thẻ neo, VD: SceneInfo / report (nhiều ứng viên cách nhau bằng dấu phẩy)" style="max-width:260px;">
                                <select id="ra_marks_new_side" class="w150" title="Vị trí tương đối so với dòng neo">
                                    <option value="before">Trước dòng neo</option>
                                    <option value="after">Sau dòng neo</option>
                                </select>
                                <button id="ra_marks_add" class="btn green small">➕ Thêm định dạng</button>
                            </div>
                            <div class="tip" style="margin-top:6px;">
                                💡 v3: Điểm neo có điền <strong>thẻ neo</strong> sẽ không bọc đầu/cuối nữa mà chèn vào <strong>trước/sau dòng neo</strong> của dòng <code>&lt;thẻ neo&gt;</code> khớp đầu tiên trong chính văn (nhiều ứng viên lấy dòng khớp đầu; không khớp hết sẽ quay về vị trí chèn) — dùng để chèn chính xác thẻ mở/đóng lên trên SceneInfo, report/ledger... <code>{{var:tên_biến}}</code> được thay thế thời gian thực theo biến trò chuyện khi ghi (VD: <code>GamePhase type="{{var:_ruby_phase}}"</code>).
                            </div>
                        </div>
                    </div>
                </div>

                <div class="sub-content" data-subcontent="binding" style="padding:16px;display:none;">
                    <div class="form-section">
                        <div class="form-header blue">■ Gắn kết nhân vật hiện tại</div>
                        <div class="form-body">
                            <div id="ra_binding_status" class="status-box"></div>
                            <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px;">
                                <button id="ra_bind_btn" class="btn green">📇 Gắn cấu hình vào thẻ nhân vật này</button>
                            </div>
                            <div class="tip" style="margin-top:12px;">
                                💡 <strong>Mô hình lấy thẻ làm trung tâm</strong>: Cấu hình tác vụ RUBY chỉ tồn tại theo thẻ nhân vật (ghi vào trường <code>data.extensions</code> trong thẻ). Sau khi mở thẻ nhân vật, nhập mẫu hoặc tạo/sửa tác vụ sẽ <strong>tự động gắn kết và ghi vào thẻ nhân vật hiện tại</strong>, xuất/chia sẻ thẻ là mang theo luôn, nhập ở môi trường khác tự có hiệu lực.<br>
                                💡 <strong>Quyền sở hữu tác vụ</strong>: Toàn bộ cấu hình lưu trong trường <code>data.extensions</code> của thẻ nhân vật, tác vụ chỉ có hiệu lực theo thẻ này, không cần chỉ định riêng nhân vật cho từng tác vụ.<br>
                                ⚠️ Khi chưa mở thẻ nhân vật, cấu hình chỉ có thể tạm lưu ở tầng toàn cục (không xuất theo thẻ), vui lòng mở thẻ nhân vật rồi mới cấu hình; engine chỉ chạy cấu hình của thẻ nhân vật đã gắn kết.<br>
                                🔒 API Key là dữ liệu toàn cục cục bộ, không liên quan đến gắn kết, tuyệt đối không bao giờ bị xuất hay ghi vào thẻ nhân vật.
                            </div>
                        </div>
                    </div>
                    <div class="form-section">
                        <div class="form-header blue">■ Danh sách nhân vật đã gắn kết</div>
                        <div class="form-body"><div id="ra_bound_list" class="status-box"></div></div>
                    </div>
                </div>

                <div class="sub-content" data-subcontent="preset" style="padding:16px;display:none;">
                    <div class="form-section">
                        <div class="form-header blue">■ Xuất / Nhập mẫu cấu hình</div>
                        <div class="form-body">
                            <div class="tip" style="margin-top:0;margin-bottom:16px;background:var(--ra-green-soft);border-left-color:#2C5530;">
                                📦 <strong>Tính năng cắm là chạy</strong>: Xuất <strong>toàn bộ bộ cấu hình</strong> thành tệp mẫu để nhập và tái sử dụng nhanh trên nhân vật hoặc môi trường khác.<br><br>
                                Nội dung xuất bao gồm: toàn bộ bộ cấu hình (gồm kho tham khảo / tác vụ mở đầu / tác vụ phân tích của từng bộ), thẻ chính văn tùy chỉnh, cài đặt phá giới hạn, dấu bộ cấu hình đang kích hoạt.<br>
                                <strong>Không bao gồm</strong>: API Key hay bất kỳ thông tin nhạy cảm nào.
                            </div>
                            <div id="ra_preset_summary" class="status-box" style="margin-bottom:16px;"></div>
                            <div style="display:flex;gap:12px;flex-wrap:wrap;">
                                <button id="ra_preset_export" class="btn green" style="flex:1;min-width:200px;">📤 Xuất mẫu cấu hình</button>
                                <button id="ra_preset_import" class="btn blue" style="flex:1;min-width:200px;">📥 Nhập mẫu cấu hình</button>
                            </div>
                            <input type="file" id="ra_preset_file_input" accept=".json" style="display:none;">
                            <div class="tip" style="margin-top:16px;">
                                ⚠️ Nhập sẽ ghi vào <strong>thẻ nhân vật hiện tại</strong> và ghi đè các bộ cấu hình sẵn có trong thẻ (chưa mở thẻ nhân vật thì không thể nhập); các mục sổ thế giới (lời nhắc, mục đầu ra) cần tồn tại trong sổ thế giới nhân vật.
                            </div>
                        </div>
                    </div>
                    <div class="form-section">
                        <div class="form-header blue">■ Kiểm tra nhanh</div>
                        <div class="form-body">
                            <div class="tip" style="margin-top:0;margin-bottom:12px;">Sau khi nhập cấu hình, bấm nút bên dưới để kiểm tra xem các mục sổ thế giới cần thiết đã tồn tại chưa.</div>
                            <button id="ra_preset_validate" class="btn outline" style="width:100%;">🔍 Kiểm tra phụ thuộc mục</button>
                            <div id="ra_validate_result" class="status-box" style="margin-top:12px;display:none;"></div>
                        </div>
                    </div>
                    <div class="form-section">
                        <div class="form-header blue">■ Thông tin mẫu</div>
                        <div class="form-body"><div id="ra_template_info" class="status-box"><span style="color:var(--ra-text-2);">Chưa nạp mẫu</span></div></div>
                    </div>
                </div>

                <div class="sub-content" data-subcontent="help" style="padding:16px;display:none;">
                    <div class="form-section">
                        <div class="form-header blue">■ Kho mục tham khảo là gì?</div>
                        <div class="form-body">
                            <div class="status-box">
                                Kho mục tham khảo cho phép bạn đăng ký các mục sổ thế giới cần đọc. Mỗi mục được gán một tên biến để tham chiếu trong lời nhắc bằng <code>{{tên_biến}}</code>.<br><br>
                                <strong>Ví dụ:</strong><br>
                                • Từ khóa: NhânVật_core → Tên biến: coreContent<br>
                                • Từ khóa: HướngDẫnThẩmMỹ → Tên biến: aesthetics<br><br>
                                Sau đó viết trong lời nhắc:<br>
                                <code style="display:block;margin-top:8px;padding:8px;">Thiết lập tham khảo: {{coreContent}}<br>Tiêu chuẩn thẩm mỹ: {{aesthetics}}</code>
                            </div>
                        </div>
                    </div>
                    <div class="form-section">
                        <div class="form-header blue">■ "Tham chiếu đầu ra tác vụ khác" là gì?</div>
                        <div class="form-body">
                            <div class="status-box">
                                Các tác vụ có thể tham chiếu kết quả của nhau. Ví dụ:<br><br>
                                • Tác vụ 1 (Phân tích chuỗi tư duy) chạy ở tầng 10, đầu ra lưu vào {{task_1_Output}}<br>
                                • Tác vụ 2 (Cập nhật SFW) chạy ở tầng 20, có thể tick tham chiếu "Đầu ra tác vụ 1"<br>
                                • Trong lời nhắc của tác vụ 2 chỉ cần viết {{task_1_Output}} để lấy kết quả phân tích của tác vụ 1<br><br>
                                <strong>⚠️ Lưu ý:</strong> Tác vụ được tham chiếu phải chạy trước (vị trí chu kỳ nhỏ hơn). Tác vụ cũng có thể tick tham chiếu "Chính mình" (kết quả lần trước) để tích lũy xuyên chu kỳ.
                            </div>
                        </div>
                    </div>
                    <div class="form-section">
                        <div class="form-header blue">■ Quy tắc tính số tầng</div>
                        <div class="form-body">
                            <div class="status-box">
                                <strong>Chỉ tính tin nhắn AI trả lời</strong>, tin nhắn người dùng không tính vào số tầng, chính văn AI bị ẩn vẫn được tính (phân tích cần cốt truyện đầy đủ).<br><br>
                                Ví dụ hội thoại:<br>
                                Người dùng: Xin chào → Không tính<br>
                                AI: Chào bạn nhé → Tầng 1<br>
                                Người dùng: Thời tiết hôm nay → Không tính<br>
                                AI: Hôm nay trời nắng → Tầng 2<br><br>
                                Nếu tác vụ đặt vị trí chu kỳ = 10 thì sẽ kích hoạt ở phản hồi AI thứ 10 của mỗi chu kỳ.
                            </div>
                        </div>
                    </div>
                    <div class="form-section">
                        <div class="form-header blue">■ Hỗ trợ nhiều nhân vật / Nhiều tác vụ cùng vị trí</div>
                        <div class="form-body">
                            <div class="status-box">
                                Không giới hạn số lượng tác vụ, có thể phối hợp thành bất kỳ phương án lập lịch nào:<br><br>
                                • Tác vụ 1: Nhân vật A - Phân tích SFW (vị trí 5)<br>
                                • Tác vụ 2: Nhân vật B - Phân tích SFW (vị trí 5)<br>
                                • Tác vụ 3: Nhân vật A - Phân tích NSFW (vị trí 10)<br>
                                • Tác vụ 4: Nhân vật B - Phân tích NSFW (vị trí 10)<br><br>
                                <strong>🔄 Cơ chế chạy nhiều tác vụ cùng vị trí:</strong><br>
                                1. Theo thứ tự ID tác vụ, <u>gửi request API riêng biệt</u> và chạy độc lập<br>
                                2. Đầu ra tác vụ trước cập nhật ngay lập tức, tác vụ sau tham chiếu trực tiếp được<br>
                                3. Sau khi toàn bộ tác vụ hoàn tất sẽ lưu đồng loạt vào sổ thế giới trò chuyện
                            </div>
                        </div>
                    </div>
                    <div class="form-section">
                        <div class="form-header blue">■ Lưu ý bảo mật</div>
                        <div class="form-body">
                            <div class="status-box">
                                🔒 API Key chỉ lưu trong cài đặt extension cục bộ (settings.json), <u>tuyệt đối không</u> ghi vào thẻ nhân vật, sổ thế giới trò chuyện hay mẫu xuất.<br>
                                🔒 Mọi lệnh gọi phân tích đều đi qua kênh request chính thức của SillyTavern (generateRaw / ChatCompletionService), chuyển tiếp qua máy chủ SillyTavern, đồng dạng với tạo sinh chat thường, không có dấu vết client riêng; toàn bộ chạy nền bất đồng bộ.<br>
                                🔒 Cập nhật đi qua kênh chính thức của trình quản lý extension SillyTavern (manifest đã bật tự động cập nhật).
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <div class="panel-content" data-panel="cardwriter">
                    <div class="sub-tabs">
                        <div class="sub-tab active" data-sub="cw-main">🖊️ Bảng điều khiển viết thẻ</div>
                    </div>
                    <div class="sub-content active" data-subcontent="cw-main" style="padding:16px;">
                        <div id="ra_agent_controls"></div>
                        <div class="form-section">
                            <div class="form-header blue">■ Trạng thái chế độ viết thẻ</div>
                            <div class="form-body"><div id="ra_cw_status" class="status-box">Đang tải...</div></div>
                        </div>
                        <div class="form-section">
                            <div class="form-header blue">■ Điều khiển phiên</div>
                            <div class="form-body">
                                <div style="display:flex;gap:10px;flex-wrap:wrap;">
                                    <button id="ra_cw_start" class="btn green">▶️ Bắt đầu phiên viết thẻ (StepW)</button>
                                    <button id="ra_cw_end" class="btn red">⏹️ Kết thúc phiên</button>
                                    <button id="ra_cw_end_clear" class="btn red">🧹 Kết thúc và xóa sạch mục viết thẻ</button>
                                    <button id="ra_cw_open_book" class="btn outline">📖 Mở 《ruby写卡初稿》</button>
                                    <button id="ra_cw_compose" class="btn green">📦 Tổng hợp thủ công</button>
                                </div>
                                <div class="tip" style="margin-top:10px;">
                                    Sau khi bắt đầu phiên, RUBY sẽ chèn quy tắc/nhân vật, lộ trình quy trình, kiến thức mã số và chỉ dẫn bước hiện tại vào sổ thế giới đính kèm trò chuyện;
                                    bạn trò chuyện bình thường bằng preset và API của riêng mình, RUBY chỉ lắng nghe. Khi phát hiện dấu &lt;ruby新条目&gt;/&lt;ruby更新条目&gt; sẽ lưu kho ghi nhận mà không tự chuyển bước — mỗi bước có thể làm lặp đi lặp lại.<br>
                                    📦 Tổng hợp thủ công: kiểm tra ngay danh sách &lt;ruby合成&gt; ở tầng hiện tại (và lịch sử chat) — áp dụng cho cả tầng AI lẫn tầng bạn dán thủ công, tìm thấy sẽ bật hộp xác nhận tải xuống; khi đã có sổ thế giới, danh sách có thể dùng "主世界书:uid" / "聊天世界书:uid" để tham chiếu mục sẵn có (bỏ trống trường = giữ hiện trạng), không cần mã bản ghi.
                                </div>
                            </div>
                        </div>
                        <div class="form-section">
                            <div class="form-header blue">■ Quản lý bước</div>
                            <div class="form-body">
                                <div id="ra_cw_steps" style="display:flex;flex-wrap:wrap;gap:8px;"></div>
                                <div class="tip" style="margin-top:8px;">
                                    Nhấn vào thẻ bước để chuyển thủ công (nhảy tới / lùi lại). ✦ = bước hiện tại. Bước tùy chọn / công cụ chuyển theo nhu cầu.
                                </div>
                            </div>
                        </div>
                        <div class="form-section">
                            <div class="form-header blue">■ Tùy chọn viết thẻ</div>
                            <div class="form-body">
                                <div style="display:flex;gap:18px;flex-wrap:wrap;margin-bottom:10px;">
                                </div>
                                <label class="checkbox_label"><input id="ra_cw_draft" type="checkbox" checked> Tự động ghi bản ghi vào sổ thế giới 《ruby写卡初稿》</label>
                                <label class="checkbox_label"><input id="ra_cw_guide" type="checkbox" checked> Chèn hướng dẫn bước (tương ứng văn bản bong bóng)</label>
                                <div class="tip" style="margin-top:8px;">
                                    📦 Cơ chế ghi bản ghi: AI xuất &lt;ruby新条目&gt; để lưu mới / &lt;ruby更新条目 编号="X"&gt; để ghi đè cập nhật bản ghi sẵn có (kiến thức mã số được chèn thường trực để AI biết cần cập nhật mục nào).<br>
                                    🔁 Không tự chuyển bước: mỗi bước có thể sản xuất nhiều lần, làm kỹ xong rồi tự tay chuyển sang bước tiếp theo; Step7 (Thiết kế tác vụ động) mỗi lần chỉ chốt một tác vụ.<br>
                                    🏁 Hoàn tất hết thì bấm thủ công "Tổng hợp thẻ nhân vật": Ruby tổng hợp danh sách xác nhận với bạn, sau khi xuất &lt;ruby合成&gt; RUBY sẽ lập tức bật hộp hỏi có tải ngay không — xác nhận xong sẽ sắp xếp sổ thế giới trò chuyện thành các mục sạch sẽ, tự động sinh bộ cấu hình phân tích RubyAnalyzer và tải xuống thẻ nhân vật v3 JSON; dấu này được phát hiện ở bất kỳ bước nào cũng bật hộp xác nhận ngay.
                                </div>
                            </div>
                        </div>
                        <div class="form-section">
                            <div class="form-header blue">■ Nhật ký hoạt động</div>
                            <div class="form-body">
                                <div id="ra_cw_log" class="status-box" style="max-height:180px;overflow-y:auto;font-size:12px;"></div>
                            </div>
                        </div>
                        <div class="form-section">
                            <div class="form-header blue">■ Nguyên lý hoạt động</div>
                            <div class="form-body">
                                <div class="status-box">
                                    ① Chèn: Quy tắc / nhân vật / lộ trình / kiến thức mã số / chỉ dẫn bước được chèn qua sổ thế giới đính kèm trò chuyện, đi theo kênh tạo sinh gốc SillyTavern (preset/API của bạn), RUBY không gửi tin nhắn thay.<br>
                                    ② Lắng nghe: Kiểm tra dấu ghi nhận sau mỗi phản hồi AI — &lt;ruby新条目&gt; ghi mới / &lt;ruby更新条目 编号="X"&gt; cập nhật bản ghi X (khi không khớp mã sẽ dự phòng gộp theo độ tương đồng tên nhân vật).<br>
                                    ③ Ghi chép: Phát hiện dấu → trích xuất yaml → ghi vào 《ruby写卡初稿》: mỗi bước có vị trí và thứ tự mặc định riêng, lời nhắc phân tích đưa vào mục đang tắt; đồng bộ làm mới kiến thức mã số.<br>
                                    ④ Dừng lại: Không tự chuyển bước, mỗi bước xuất nhiều lần được; tiến độ lưu trong metadata trò chuyện (đổi chat không lẫn tiến độ).<br>
                                    ⑤ Tổng hợp: Phát hiện danh sách JSON &lt;ruby合成&gt; (ở bất kỳ bước nào, bản ghi cùng tầng lưu kho trước) → lập tức bật hộp xác nhận → sắp xếp sổ thế giới trò chuyện thành mục sạch + tự động tạo bộ cấu hình RubyAnalyzer + tải xuống nhân vật v3 JSON.
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <div class="panel-content" data-panel="scripts">
                <div class="script-layout">
                    <aside class="script-list-wrap">
                        <div class="form-section">
                            <div class="form-header blue">■ Script thẻ <span id="ra_script_count"></span></div>
                            <div class="form-body">
                                <div id="ra_script_list"></div>
                                <div class="tip">Tính năng script do module tích hợp sẵn của RUBY cung cấp. Thẻ nhân vật chỉ lưu cấu hình và quy tắc Regex của module đó, không thực thi mã tùy ý từ thẻ.</div>
                            </div>
                        </div>
                    </aside>
                    <main id="ra_script_detail" class="script-detail"></main>
                </div>
            </div>
        </div>
    `;
}

function wireTabs(root) {
    const saved = loadUIState();
    if (saved) {
        Object.assign(ui, { mode: saved.mode || 'player', playerSub: saved.playerSub || 'main', creatorSub: saved.creatorSub || 'refs' });
    }

    const applyMode = (mode) => {
        ui.mode = mode;
        root.querySelectorAll('.mode-tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === mode));
        root.querySelectorAll('.panel-content').forEach((p) => p.classList.toggle('active', p.dataset.panel === mode));
        saveUIState();
    };

    const applySub = (panelEl, sub) => {
        if (!panelEl) return;
        panelEl.querySelectorAll('.sub-tab').forEach((t) => {
            const active = t.dataset.sub === sub;
            t.classList.toggle('active', active);
            // Màn hình hẹp: thanh tab vuốt ngang, kéo tab đang chọn vào tầm nhìn
            if (active) t.scrollIntoView?.({ block: 'nearest', inline: 'center' });
        });
        panelEl.querySelectorAll('.sub-content').forEach((c) => {
            c.style.display = c.dataset.subcontent === sub ? 'block' : 'none';
        });
        if (panelEl.dataset.panel === 'creator') {
            const tasksContent = panelEl.querySelector('.sub-content[data-subcontent="tasks"]');
            if (tasksContent) {
                tasksContent.classList.toggle('tasks-fill', sub === 'tasks');
            }
        }
    };

    root.querySelectorAll('.mode-tab').forEach((tab) => {
        on(tab, 'click', () => {
            applyMode(tab.dataset.mode);
            const panelEl = root.querySelector(`.panel-content[data-panel="${tab.dataset.mode}"]`);
            applySub(panelEl, panelEl.querySelector('.sub-tab.active')?.dataset.sub || panelEl.querySelector('.sub-tab')?.dataset.sub);
            if (tab.dataset.mode === 'creator') requestAnimationFrame(() => renderCycleInfo());
            if (tab.dataset.mode === 'scripts') renderScriptPanel(root);
            if (tab.dataset.mode === 'player') {
                const activeSub = root.querySelector('.panel-content[data-panel="player"] .sub-tab.active')?.dataset.sub;
                if (activeSub === 'archive') void archive.refreshArchiveTab();
            }
            saveUIState();
        });
    });

    root.querySelectorAll('.sub-tab').forEach((tab) => {
        on(tab, 'click', () => {
            const panelEl = tab.closest('.panel-content');
            applySub(panelEl, tab.dataset.sub);
            if (panelEl.dataset.panel === 'player') ui.playerSub = tab.dataset.sub;
            else ui.creatorSub = tab.dataset.sub;
            if (tab.dataset.sub === 'tasks') requestAnimationFrame(() => renderCycleInfo());
            if (tab.dataset.sub === 'archive') void archive.refreshArchiveTab();
            saveUIState();
        });
    });

    applyMode(ui.mode);
    applySub(root.querySelector('.panel-content[data-panel="player"]'), ui.playerSub);
    applySub(root.querySelector('.panel-content[data-panel="creator"]'), ui.creatorSub);
    applySub(root.querySelector('.panel-content[data-panel="cardwriter"]'), root.querySelector('.panel-content[data-panel="cardwriter"] .sub-tab')?.dataset.sub);
}

function renderScriptPanel(root = $(PANEL_ID)) {
    if (!root) return;
    const list = root.querySelector('#ra_script_list');
    const detail = root.querySelector('#ra_script_detail');
    const count = root.querySelector('#ra_script_count');
    if (!list || !detail) return;
    const scripts = getCardScripts();
    const cfg = config.resolveConfig();
    const data = cfg.data;
    const renderedIdentity = config.getCharacterIdentity?.();
    const selected = scripts.find((script) => script.id === ui.scriptId) || scripts[0];
    ui.scriptId = selected?.id || '';
    if (count) count.textContent = `(${scripts.length})`;
    list.innerHTML = scripts.length ? scripts.map((script) => `
        <button type="button" class="script-card ${script.id === ui.scriptId ? 'active' : ''}" data-script-id="${h(script.id)}">
            <strong>${h(script.name)}</strong><small>${h(script.description)}</small>
        </button>`).join('') : '<div class="status-box">Hiện chưa có giao diện script nào được đăng ký.</div>';
    list.querySelectorAll('[data-script-id]').forEach((button) => on(button, 'click', () => {
        ui.scriptId = button.dataset.scriptId;
        renderScriptPanel(root);
    }));
    const registration = getCardScript(ui.scriptId);
    if (!registration) { detail.innerHTML = ''; return; }
    registration.render(detail, {
        data,
        layer: cfg.layer,
        save(mutator) {
            const identity = renderedIdentity;
            if (!identity) return Promise.resolve({ ok: false, message: 'Vui lòng chọn thẻ nhân vật trước; cấu hình script sẽ không lưu vào cài đặt toàn cục.' });
            const currentIdentity = config.getCharacterIdentity?.();
            if (!currentIdentity || currentIdentity.avatar !== identity.avatar) {
                return Promise.resolve({ ok: false, message: 'Thẻ nhân vật đã chuyển, vui lòng mở lại bảng script rồi lưu.' });
            }
            const fresh = config.resolveConfig().data;
            const latest = config.getCharacterIdentity?.();
            if (!latest || identity.avatar !== latest.avatar) {
                return Promise.resolve({ ok: false, message: 'Thẻ nhân vật đã chuyển, vui lòng mở lại bảng script rồi lưu.' });
            }
            fresh.cardScripts ||= {};
            const current = fresh.cardScripts[registration.id] && typeof fresh.cardScripts[registration.id] === 'object'
                ? structuredClone(fresh.cardScripts[registration.id])
                : {};
            mutator(current);
            fresh.cardScripts[registration.id] = current;
            config.saveConfigData(fresh);
            return config.flushCardPersistNow().then(() => {
                const afterFlush = config.getCharacterIdentity?.();
                if (!afterFlush || afterFlush.avatar !== identity.avatar) {
                    return { ok: false, message: 'Thẻ nhân vật đã chuyển, vui lòng mở lại bảng script rồi lưu.' };
                }
                return { ok: true };
            }).catch((error) => ({ ok: false, message: error?.message || 'Ghi ngược vào thẻ nhân vật thất bại' }));
        },
    });
}

function wireGlobalInteractions() {
    if (interactionsBound) return;
    interactionsBound = true;

    window.addEventListener('ruby:open-archive-tab', () => {
        openPanel();
        const root = $(PANEL_ID);
        if (!root) return;
        root.querySelector('.mode-tab[data-mode="player"]')?.click();
        root.querySelector('.panel-content[data-panel="player"] .sub-tab[data-sub="archive"]')?.click();
    });

    window.addEventListener('ruby:api-profiles-changed', () => {
        if ($(PANEL_ID)) renderApiProfiles();
    });

    const c = ctx();
    if (c?.eventSource && c?.eventTypes?.CHAT_CHANGED) {
        c.eventSource.on(c.eventTypes.CHAT_CHANGED, () => {
            setTimeout(() => {
                const root = $(PANEL_ID);
                if (root && root.style.display !== 'none' && ui.mode === 'scripts') renderScriptPanel(root);
            }, 0);
        });
    }

    document.addEventListener('click', (e) => {
        const refGroupHeader = e.target?.closest?.('.ref-group-header');
        if (refGroupHeader && !e.target.closest('.help-tip') && !e.target.closest('.ref-scan-cb')) {
            const group = refGroupHeader.closest('.ref-group');
            if (group) {
                e.preventDefault();
                group.classList.toggle('collapsed');
                if (refGroupHeader.dataset.refGroup === 'added') {
                    ui.refAddedCollapsed = group.classList.contains('collapsed');
                }
            }
            return;
        }
        const foldHeader = e.target?.closest?.('.cycle-fold-header');
        if (foldHeader) {
            e.preventDefault();
            foldHeader.closest('.cycle-fold')?.classList.toggle('collapsed');
            return;
        }
        const toggleBtn = e.target?.closest?.('.task-toggle-btn');
        if (toggleBtn) {
            e.preventDefault();
            const card = toggleBtn.closest('.task-card');
            if (!card) return;
            const id = parseInt(toggleBtn.dataset.id, 10);
            if (card.classList.contains('collapsed')) {
                card.classList.remove('collapsed');
                if (Number.isFinite(id)) ui.expandedTasks.add(id);
                toggleBtn.textContent = '▾ Cấu hình';
            } else {
                card.classList.add('collapsed');
                if (Number.isFinite(id)) ui.expandedTasks.delete(id);
                toggleBtn.textContent = '▸ Cấu hình';
            }
        }
    });

    const tipEl = document.createElement('div');
    tipEl.id = 'ra_help_tooltip';
    Object.assign(tipEl.style, {
        position: 'fixed', display: 'none', zIndex: '100000',
        background: '#333', color: '#fff', padding: '8px 12px', borderRadius: '6px',
        fontSize: '12px', lineHeight: '1.6', maxWidth: '260px', whiteSpace: 'pre-wrap',
        boxShadow: '0 4px 14px rgba(0,0,0,.4)', pointerEvents: 'none',
    });
    document.body.appendChild(tipEl);

    const showTip = (el) => {
        const txt = el.getAttribute('data-tip');
        if (!txt) return;
        tipEl.textContent = txt;
        tipEl.style.display = 'block';
        const r = el.getBoundingClientRect();
        let x = Math.round(r.left + r.width / 2 - tipEl.offsetWidth / 2);
        x = Math.max(8, Math.min(x, window.innerWidth - tipEl.offsetWidth - 8));
        let y = Math.round(r.top - tipEl.offsetHeight - 8);
        if (y < 8) y = Math.round(r.bottom + 8);
        tipEl.style.left = `${x}px`;
        tipEl.style.top = `${y}px`;
    };
    const hideTip = () => { tipEl.style.display = 'none'; };

    document.addEventListener('mouseover', (e) => {
        const el = e.target?.closest?.('.help-tip');
        if (el) showTip(el);
    });
    document.addEventListener('mouseout', (e) => {
        if (e.target?.closest?.('.help-tip')) hideTip();
    });
    document.addEventListener('touchstart', (e) => {
        const el = e.target?.closest?.('.help-tip');
        if (el) { e.preventDefault(); showTip(el); } else { hideTip(); }
    }, { passive: false });
}

async function renderStatus(layer, source) {
    const el = $('ra_status');
    if (!el) return;
    const identity = config.getCharacterIdentity();
    const layerText = layer === 'character'
        ? (source === 'card' ? 'Cấu hình nhúng trong thẻ nhân vật 📇' : 'Gắn kết nhân vật (lưu trữ cục bộ bản cũ)')
        : 'Toàn cục (Chưa gắn thẻ nhân vật ⚠️)';

    if (!identity) {
        el.innerHTML = `
            <span class="status-warn">⚠ Chưa mở cuộc trò chuyện nhân vật (hoặc đang là nhóm chat), engine đang chờ</span><br>
            <span class="status-warn">Cấu hình RUBY lưu trong thẻ nhân vật — vui lòng mở thẻ nhân vật rồi mới cấu hình tác vụ, lưu sẽ tự động gắn vào thẻ hiện tại</span>`;
        return;
    }

    // Không có tác vụ đang bật thì không truy vấn sổ thế giới trò chuyện để tránh mở bảng đã tạo sách trống
    const runnable = hasRunnableTasks();
    let chatBook = '';
    if (runnable) {
        try { chatBook = await worldbook.getChatBookName(); } catch (e) { chatBook = ''; }
    }

    const es = engine.getEngineState();
    const engineLine = es.armed
        ? `<span class="status-ok">🟢 Đang lắng nghe chạy nền</span>`
        : (layer === 'character'
            ? '<span class="status-warn">🟡 Đang chờ: tầng cấu hình hiện tại không có tác vụ đang bật</span>'
            : '<span class="status-warn">🟡 Đang chờ: cấu hình chưa gắn thẻ nhân vật — lưu thay đổi sẽ tự động ghi vào thẻ hiện tại, hoặc sang trang "Gắn kết nhân vật" để gắn ngay</span>');

    const bookLine = chatBook
        ? `<span style="font-size:12px;color:var(--ra-text-2);">📚 Sổ thế giới trò chuyện RUBY gắn kết: </span><a class="status-ok ra-chat-book-link" style="font-size:12px;cursor:pointer;text-decoration:underline;">${h(chatBook)}</a>`
        : (runnable
            ? `<span style="font-size:12px;color:var(--ra-text-2);">📚 Sổ thế giới trò chuyện RUBY gắn kết: </span><span class="status-warn" style="font-size:12px;">Chưa gắn kết</span>`
            : `<span style="font-size:12px;color:#999;">📚 Sổ thế giới trò chuyện RUBY gắn kết: </span><span style="font-size:12px;color:#999;">Không có tác vụ đang bật, sẽ không tạo</span>`);

    el.innerHTML = `
        <span class="status-ok">✓ Hệ thống sẵn sàng</span> (Tầng cấu hình: ${layerText} · ${h(identity.name)})<br>
        ${engineLine}${es.running ? ' · <span style="color:#1E4B8E;">⚙️ Đang thực thi phân tích…</span>' : ''}<br>
        <span id="ra_status_counter" style="font-size:12px;color:var(--ra-text-2);"></span><br>
        ${bookLine}
        ${es.lastError ? `<br><span class="status-err">Lỗi gần nhất: ${h(es.lastError)}</span>` : ''}`;

    renderStatusCounter(es);
    const bookLink = el.querySelector('.ra-chat-book-link');
    if (bookLink) on(bookLink, 'click', () => openChatBook(chatBook));
}

function renderStatusCounter(es) {
    const counter = $('ra_status_counter');
    if (!counter) return;
    counter.textContent = `AI trả lời: ${es.aiCount} tầng · Vị trí chu kỳ: ${es.position}/${es.cycleLength || '-'}${es.lastRunSummary ? ` · Lần chạy trước: ${es.lastRunSummary}` : ''}`;
}

/** Nhấn vào sổ thế giới trò chuyện: đóng bảng RUBY → mở ngăn kéo sổ thế giới/kiến thức → tự động chọn sổ thế giới trò chuyện đang gắn.
 *  Mô phỏng lại triển khai openWorldInfoEditor chính thức của ST (getContext không mở hàm này,
 *  nhưng nút "Chat Lore" của ST bên trong gọi đúng nó). */
function openChatBook(bookName) {
    if (!bookName) return;
    closePanel();
    const jq = window.jQuery || window.$;
    if (!jq) return;
    try {
        // 1. Mở ngăn kéo WI (nếu hiện chưa hiển thị)
        if (!jq('#WorldInfo').is(':visible')) {
            jq('#WIDrawerIcon').trigger('click');
        }
        // 2. Chọn sổ thế giới cùng tên theo chỉ số trong world_names
        const names = ctx()?.getWorldInfoNames?.() || [];
        const index = names.indexOf(bookName);
        if (index >= 0) {
            jq('#world_editor_select').val(index).trigger('change');
        }
    } catch (e) {
        console.warn('[RUBY] open chat book failed:', bookName, e?.message || e);
    }
}

function renderPresetDisplay(data, layer) {
    const el = $('ra_current_preset');
    if (!el) return;
    const preset = config.getActivePreset(data);
    const taskCount = (preset.tasks || []).filter((t) => t.enabled).length;
    el.innerHTML = `
        <div style="flex:1;">
            <div style="font-weight:700;font-size:16px;color:#1E4B8E;">📌 ${h(preset.name || 'Bộ mặc định')}</div>
            <div style="font-size:12px;color:var(--ra-text-2);margin-top:4px;">${taskCount > 0 ? `${taskCount} tác vụ phân tích` : 'Chưa có cấu hình tác vụ'}${layer !== 'character' ? ' · <span style="color:#8B4513;">⚠️ Chưa gắn thẻ nhân vật</span>' : ''}</div>
        </div>
        <button class="btn outline small ra-switch-btn">🔄 Chuyển bộ</button>`;
    on(el.querySelector('.ra-switch-btn'), 'click', () => {
        const panelEl = document.querySelector('.panel-content[data-panel="player"]');
        panelEl?.querySelectorAll('.sub-tab').forEach((t) => t.classList.toggle('active', t.dataset.sub === 'presets'));
        panelEl?.querySelectorAll('.sub-content').forEach((c) => {
            c.style.display = c.dataset.subcontent === 'presets' ? 'block' : 'none';
        });
    });
}

/** Công tắc Chỉ phân tích thủ công: trạng thái tick và dòng mô tả theo tùy chọn UI cục bộ */
function syncPureManualUi() {
    const box = $('ra_pure_manual');
    if (box) box.checked = !!config.getUi().pureManualRun;
    const tip = $('ra_pure_manual_tip');
    if (tip) {
        tip.textContent = box?.checked
            ? 'Đang bật: tự động cập nhật chu kỳ/đạo diễn đã tạm dừng — phân tích chỉ chạy khi bạn bấm nút bên dưới (dấu trang riêng, không tính thống kê đạo diễn); tắt công tắc sẽ khôi phục lập lịch tự động từ hiện tại'
            : 'Đang tắt: tự động cập nhật chu kỳ/đạo diễn hoạt động bình thường, chạy thủ công ở chế độ bổ sung (dùng chung tiến độ đọc với luồng tự động)';
    }
}

/** Công tắc Bỏ qua tầng mới nhất: trạng thái tick theo tùy chọn UI cục bộ */
function syncIgnoreLatestUi() {
    const box = $('ra_ignore_latest');
    if (box) box.checked = !!config.getUi().ignoreLatestFloor;
}

/** Công tắc phân đoạn vị trí hiển thị: Bóng nổi / Thanh QR */
function syncEntryModeUi() {
    const seg = $('ra_entry_mode_seg');
    if (!seg) return;
    const mode = String(config.getUi().entryMode || 'orb').toLowerCase() === 'qrbar' ? 'qrbar' : 'orb';
    seg.querySelectorAll('.ra-seg-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.mode === mode);
    });
}

/** Khu vực khôi phục ảnh chụp: hiển thị trạng thái ảnh chụp đầu ra trước lần ghi phân tích gần nhất */
function syncSnapshotUi() {
    const btn = $('ra_restore_snapshot');
    const info = $('ra_restore_snapshot_info');
    if (!btn || !info) return;
    const snap = getLastOutputSnapshot();
    if (!snap) {
        btn.disabled = true;
        info.textContent = 'Chưa có ảnh chụp — trước mỗi lần ghi đầu ra phân tích sẽ tự động lưu bản kết quả trước đó';
        return;
    }
    btn.disabled = false;
    const time = snap.at ? new Date(snap.at).toLocaleString() : 'Không rõ thời gian';
    info.textContent = `Có thể khôi phục: kết quả trước của "${snap.taskName}" ghi lúc ${time} (${snap.content.length} ký tự)`;
}

function renderManualButtons(data, layer) {
    const el = $('ra_manual_buttons');
    if (!el) return;
    syncPureManualUi();
    syncIgnoreLatestUi();
    syncEntryModeUi();
    syncSnapshotUi();
    const preset = config.getActivePreset(data);
    const identity = config.getCharacterIdentity();

    if (!identity) {
        el.innerHTML = '<span style="color:var(--ra-text);font-size:14px;">Vui lòng mở cuộc trò chuyện nhân vật trước</span>';
        return;
    }
    if (layer !== 'character') {
        el.innerHTML = '<span class="status-warn">⚠ Cấu hình chưa gắn thẻ nhân vật — sang trang "Gắn kết nhân vật" ở Giao diện tác giả để gắn rồi chạy (lưu thay đổi cũng tự gắn vào thẻ hiện tại)</span>';
        return;
    }

    const buttons = [];
    if (preset.startupTask?.enabled && scheduler.taskMatchesCharacter(preset.startupTask, identity)) {
        buttons.push(`<button class="btn green" data-run="startup">${h(preset.startupTask.displayName || 'Phân tích mở đầu')}</button>`);
    }
    for (const task of preset.tasks || []) {
        if (task.enabled && scheduler.taskMatchesCharacter(task, identity)) {
            buttons.push(`<button class="btn green" data-run="task" data-id="${task.id}">${h(task.displayName || `Tác vụ #${task.id}`)}</button>`);
        }
    }
    if (buttons.length > 1) {
        buttons.push(`<button class="btn blue" data-run="all">▶ Chạy tất cả</button>`);
    }
    // Chạy thủ công lập lịch đạo diễn: cùng lối vào trang đạo diễn tác giả (engine.forceRun('director')), lập lại kế hoạch chu kỳ này ngay
    const dirEnabled = !!preset.director?.enabled;
    buttons.push(`<button class="btn red" data-run="director"${dirEnabled ? '' : ' disabled title="Chế độ đạo diễn chưa bật — vào bảng đạo diễn ở Giao diện tác giả để bật rồi dùng"'}>🎬 Lập lịch đạo diễn</button>`);

    el.innerHTML = buttons.join('') || '<span style="color:var(--ra-text);font-size:14px;">Chưa có tác vụ nào đang bật</span>';
    el.querySelectorAll('[data-run]').forEach((btn) => {
        on(btn, 'click', async () => {
            const kind = btn.dataset.run;
            const id = parseInt(btn.dataset.id, 10);
            closePanel();
            try {
                await engine.forceRun(kind, id, { pureManual: !!config.getUi().pureManualRun });
            } catch (e) {
                window.toastr?.error?.(e.message || 'Thực thi thất bại', '', { timeOut: 6000 });
            }
        });
    });
}

function renderSchedule(data, layer) {
    const el = $('ra_schedule');
    if (!el) return;
    const preset = config.getActivePreset(data);
    const identity = config.getCharacterIdentity();
    const lines = [];

    if (!identity) {
        el.innerHTML = '<span style="color:var(--ra-text);">Vui lòng mở cuộc trò chuyện nhân vật trước</span>';
        return;
    }
    if (layer !== 'character') {
        el.innerHTML = '<span class="status-warn">⚠ Cấu hình chưa gắn thẻ nhân vật, tác vụ sẽ không tự động chạy — lưu thay đổi sẽ tự động gắn vào thẻ nhân vật hiện tại</span>';
        return;
    }

    // Khi bật Chỉ phân tích thủ công: tạm dừng lập lịch tự động, lịch trình không còn hiệu lực — nhắc rõ tránh chờ kích hoạt theo bảng
    if (config.getUi().pureManualRun) {
        el.innerHTML = '<span class="status-warn">⏸ Chỉ phân tích thủ công đang bật: tự động cập nhật chu kỳ/đạo diễn đã tạm dừng — lịch trình tác vụ tạm không hiệu lực, phân tích chỉ chạy khi bấm nút "Chạy phân tích thủ công"</span>';
        return;
    }

    // Chế độ đạo diễn: lịch trình kích hoạt tác vụ theo sát kế hoạch đạo diễn (dạng biểu đồ, đồng nguồn với dòng thời gian bảng tác giả)
    const ds = engine.getEngineState()?.director;
    if (ds?.enabled) {
        const c = ctx();
        const parts = buildDirectorCycleParts(ds, c ? countAiReplies(c.chat) : 0);
        el.innerHTML = parts.waiting
            ? `<div style="text-align:center;padding:10px;color:var(--ra-text-2);">${h(parts.waitNote)}</div>`
            : `<div style="font-size:12px;font-weight:600;color:var(--ra-text-2);margin-bottom:6px;">${h(parts.badge)}｜${h(parts.counter)}</div>${parts.track}${parts.list}`;
        return;
    }

    if (preset.startupTask?.enabled && scheduler.taskMatchesCharacter(preset.startupTask, identity)) {
        const positions = scheduler.startupPositions(preset.startupTask).join(',');
        lines.push(`<div>📌 Vị trí <strong>${positions}</strong> → ${h(preset.startupTask.displayName || 'Phân tích mở đầu')}</div>`);
    }
    const enabled = (preset.tasks || []).filter((t) => t.enabled && scheduler.taskMatchesCharacter(t, identity));
    enabled.sort((a, b) => (activePositionsOf(a)[0] || 0) - (activePositionsOf(b)[0] || 0));
    for (const task of enabled) {
        lines.push(`<div>📌 Vị trí <strong>${activePositionsOf(task).join(',') || '?'}</strong> → ${h(task.displayName || `Tác vụ #${task.id}`)}</div>`);
    }
    el.innerHTML = lines.length ? lines.join('') : '<span style="color:var(--ra-text);">Chưa có cấu hình tác vụ</span>';
}

async function checkEntryStatus(data) {
    const el = $('ra_entries');
    if (!el) return;
    const preset = config.getActivePreset(data);
    const entries = [];
    for (const ref of preset.referencePool || []) {
        if (ref.entryKey) entries.push({ key: ref.entryKey, label: ref.label || ref.varName, type: 'Tham khảo' });
    }
    for (const task of preset.tasks || []) {
        if (task.promptKey) entries.push({ key: task.promptKey, label: `Lời nhắc ${task.displayName || `Tác vụ #${task.id}`}`, type: 'Lời nhắc' });
    }

    if (entries.length === 0) {
        el.innerHTML = '<span style="color:var(--ra-text);">Chưa có mục cấu hình</span>';
        return;
    }

    try {
        const charBook = await worldbook.getCharBookName();
        if (!charBook) {
            el.innerHTML = '<span class="status-warn">⚠ Không tìm thấy sổ thế giới nhân vật</span>';
            return;
        }
        const results = [];
        for (const e of entries.slice(0, 12)) {
            const found = await worldbook.entryExists(charBook, e.key);
            results.push(`<span class="${found ? 'status-ok' : 'status-warn'}">${found ? '✓' : '⚠'} [${e.type}] ${h(e.label)}</span>`);
        }
        el.innerHTML = results.join('<br>')
            + (entries.length > 12 ? `<br><span style="color:var(--ra-text);">...còn ${entries.length - 12} mục nữa</span>` : '')
            + '<div style="margin-top:8px;font-size:12px;color:var(--ra-text-2);">💡 Chỉ kiểm tra mục tham khảo và lời nhắc. Mục đầu ra sẽ tự động tạo vào sổ thế giới trò chuyện khi phân tích chạy, không cần có sẵn trước.</div>';
    } catch (e) {
        el.innerHTML = `<span class="status-err">Kiểm tra thất bại: ${h(e.message)}</span>`;
    }
}

function renderPresetList(data) {
    const el = $('ra_preset_list');
    if (!el) return;
    const presets = data.presets || [];
    const activeId = data.activePresetId;

    if (presets.length === 0) {
        el.innerHTML = '<span style="color:var(--ra-text-2);">Chưa có bộ cấu hình</span>';
        return;
    }

    el.innerHTML = presets.map((preset) => {
        const isActive = preset.id === activeId;
        const taskCount = (preset.tasks || []).filter((t) => t.enabled).length;
        return `
        <div class="preset-card ${isActive ? 'active' : ''}" data-id="${h(preset.id)}">
            <div style="display:flex;align-items:center;gap:10px;">
                <span style="font-size:20px;">${isActive ? '✅' : '⭕'}</span>
                <div style="flex:1;">
                    <div class="preset-name ${isActive ? 'active' : ''}">${h(preset.name || 'Bộ chưa đặt tên')}</div>
                    <div class="preset-desc">${preset.description ? h(preset.description) : ''}</div>
                    <div class="preset-meta">${taskCount > 0 ? `📋 ${taskCount} tác vụ phân tích` : '⚠️ Chưa có tác vụ'}</div>
                </div>
                ${isActive ? '<span class="ra-badge" style="background:#2C5530;color:#fff;padding:4px 10px;border-radius:12px;font-size:11px;font-weight:600;">Đang dùng</span>' : '<span class="preset-switch-hint">Nhấn để chuyển →</span>'}
            </div>
        </div>`;
    }).join('');

    el.querySelectorAll('.preset-card').forEach((card) => {
        on(card, 'click', async () => {
            const presetId = card.dataset.id;
            if (presetId === data.activePresetId) return;
            const target = presets.find((p) => p.id === presetId);
            if (!window.confirm(`Xác nhận chuyển sang bộ cấu hình "${target?.name || presetId}"?`)) return;
            withConfigData((d) => { d.activePresetId = presetId; });
            window.toastr?.success?.('Đã chuyển bộ cấu hình');
            reinitEngineIfNeeded();
            refreshAll();
        });
    });

    renderPresetDetail(data, activeId);
}

function renderPresetDetail(data, presetId) {
    const el = $('ra_preset_detail');
    if (!el) return;
    const preset = data.presets.find((p) => p.id === presetId);
    if (!preset) {
        el.innerHTML = '<span style="color:var(--ra-text-2);">Không tìm thấy bộ cấu hình</span>';
        return;
    }
    const enabled = (preset.tasks || []).filter((t) => t.enabled)
        .sort((a, b) => (activePositionsOf(a)[0] || 0) - (activePositionsOf(b)[0] || 0));
    let html = `<div style="font-weight:700;font-size:15px;margin-bottom:10px;">📋 ${h(preset.name)}</div>`;
    for (const task of enabled) {
        html += `<div style="padding:6px 0;border-bottom:1px dashed #ddd;">📌 Vị trí ${activePositionsOf(task).join(',') || '?'} → ${h(task.displayName || `Tác vụ #${task.id}`)}</div>`;
    }
    if (enabled.length === 0) html += '<div style="color:var(--ra-text-2);padding:10px 0;">Chưa có cấu hình tác vụ</div>';
    el.innerHTML = html;
}

function apiPresetForConfig(apiCfg) {
    if (apiCfg.provider !== 'custom') return 'main';
    if (ai.isDeepSeekUrl(apiCfg.url)) return 'deepseek';
    if (ai.isOpenCodeGoUrl(apiCfg.url)) return 'opencode-go';
    return 'custom';
}

function storedApiProvider(selection) {
    return selection === 'main' ? 'main' : 'custom';
}

function apiProfileSummary(profile) {
    if (profile.provider === 'main') return 'API chính SillyTavern (theo kết nối hiện tại)';
    if (ai.isDeepSeekUrl(profile.url)) return `DeepSeek Official · ${profile.model || 'deepseek-flash'}`;
    if (ai.isOpenCodeGoUrl(profile.url)) return `OpenCode Go · ${profile.model || 'Chưa chọn model'}`;
    const endpoint = profile.url || 'Chưa điền địa chỉ';
    return `${endpoint}${profile.model ? ` · ${profile.model}` : ''}`;
}

function renderApiProfiles() {
    const el = $('ra_api_profiles');
    if (!el) return;
    const profiles = config.getApiProfiles();
    if (!profiles.length) {
        el.innerHTML = '<div class="api-profile-empty">Chưa có bộ cấu hình API nào được lưu. Hãy điền thông tin kết nối ở trên rồi bấm "Lưu cấu hình hiện tại".</div>';
        return;
    }
    const current = config.getApiConfig();
    const same = (p, target) => p.provider === target.provider
        && p.url === String(target.url || '').trim().replace(/\/+$/, '')
        && p.model === String(target.model || '').trim()
        && p.thinkingEnabled === (target.thinkingEnabled === true);
    el.innerHTML = profiles.map((p) => `
        <div class="api-profile-row" data-api-profile-id="${h(p.id)}">
            <div class="api-profile-main">
                <strong>${h(p.name)}</strong>
                <span>${h(apiProfileSummary(p))}</span>
            </div>
            <div class="api-profile-actions">
                ${same(p, current) ? '<span class="api-profile-active" title="Kênh, địa chỉ và model của bộ này khớp hoàn toàn với cài đặt đang hiệu lực của RUBY API cơ bản">✔ Đang dùng</span>' : ''}
                <button type="button" class="btn outline small" data-api-profile-action="base" data-api-profile-id="${h(p.id)}">Áp dụng cho RUBY</button>
                <button type="button" class="btn outline small" data-api-profile-action="director" data-api-profile-id="${h(p.id)}">Áp dụng cho Đạo diễn</button>
                <button type="button" class="btn red small" data-api-profile-action="delete" data-api-profile-id="${h(p.id)}">Xóa</button>
            </div>
        </div>`).join('');
}

export function applyApiProfile(profile, target) {
    if (!profile) return;
    if (profile.provider === 'custom' && !profile.url) {
        window.toastr?.warning?.(`Bộ "${profile.name}" thiếu địa chỉ API, chưa áp dụng`);
        return;
    }
    if (target === 'director') {
        config.saveDirectorApiConfig({ enabled: true, provider: profile.provider, url: profile.provider === 'custom' ? profile.url : '', key: profile.provider === 'custom' ? profile.key : '', model: profile.provider === 'custom' ? profile.model : '', thinkingEnabled: profile.thinkingEnabled === true });
        loadApiTab(config.resolveConfig().data);
        window.toastr?.success?.(`Đã áp dụng "${profile.name}" cho API đạo diễn`);
        return;
    }
    config.saveApiConfig({
        provider: profile.provider,
        url: profile.url,
        key: profile.key,
        model: profile.model,
        stream: profile.stream !== false,
        thinkingEnabled: profile.thinkingEnabled === true,
        cache: [],
    });
    loadApiTab(config.resolveConfig().data);
    window.dispatchEvent(new CustomEvent('ruby:ui-changed'));
    window.dispatchEvent(new CustomEvent('ruby:qrbar-refresh'));
    window.toastr?.success?.(`Đã chuyển sang bộ API "${profile.name}"`);
}

export function saveCurrentApiProfile() {
    const nameInput = $('ra_api_profile_name');
    const name = String(nameInput?.value || '').trim();
    if (!name) {
        window.toastr?.warning?.('Vui lòng nhập tên bộ cấu hình trước');
        nameInput?.focus();
        return;
    }
    const current = {
        provider: storedApiProvider($('ra_api_provider')?.value || 'main'),
        url: $('ra_api_url')?.value.trim() || '',
        key: $('ra_api_key')?.value.trim() || '',
        model: $('ra_api_model_text')?.value.trim() || '',
        stream: !!$('ra_api_stream')?.checked,
        thinkingEnabled: !!$('ra_api_thinking')?.checked,
    };
    if (current.provider === 'custom' && !current.url) {
        window.toastr?.warning?.('Vui lòng điền địa chỉ API trước khi lưu bộ cấu hình');
        $('ra_api_url')?.focus();
        return;
    }
    const existing = config.getApiProfiles().find((p) => p.name === name);
    config.saveApiProfile({
        ...(existing || {}),
        name,
        ...current,
    });
    nameInput.value = '';
    renderApiProfiles();
    window.dispatchEvent(new CustomEvent('ruby:api-profiles-changed'));
    window.toastr?.success?.(`Đã lưu bộ API "${name}"`);
}

/** Tùy chọn thả xuống model: mục đầu nhắc có thể tự do nhập, thân là danh sách model đã tải */
function buildModelOptions(models) {
    const header = '<option value="">— Chọn từ danh sách / Tự nhập ở ô nhập —</option>';
    return header + models.map((id) => `<option value="${h(id)}">${h(id)}</option>`).join('');
}

/** Đồng bộ trạng thái chọn của danh sách thả xuống với giá trị model hiện tại: có trong danh sách thì chọn, không có thì dừng ở mục đầu (giữ giá trị tùy chỉnh trong ô nhập) */
function syncModelSelectValue(select, models, value) {
    select.value = models.includes(value) ? value : '';
}

function loadApiTab(data) {
    renderApiProfiles();
    const apiCfg = config.getApiConfig();
    const uiCfg = config.getUi();
    const providerSel = $('ra_api_provider');
    if (!providerSel) return;

    providerSel.value = apiPresetForConfig(apiCfg);
    $('ra_api_url').value = apiCfg.url || '';
    $('ra_api_key').value = apiCfg.key || '';
    $('ra_api_stream').checked = apiCfg.stream !== false;
    $('ra_api_thinking').checked = apiCfg.thinkingEnabled === true;
    $('ra_notify').checked = uiCfg.notify !== false;
    $('ra_orb_show').checked = !uiCfg.orbHidden;

    // API đạo diễn độc lập (cài đặt toàn cục phía người chơi): nhắc nổi bật khi tick + nạp trường
    const dirApi = config.getDirectorApiConfig();
    $('ra_dir_api_enabled').checked = !!dirApi.enabled;
    $('ra_dir_api_url').value = dirApi.url || '';
    $('ra_dir_api_key').value = dirApi.key || '';
    $('ra_dir_api_model_text').value = dirApi.model || '';
    const dirModelSelect = $('ra_dir_api_model_select');
    if (Array.isArray(apiCfg.cache) && apiCfg.cache.length > 0 && dirApi.enabled) {
        dirModelSelect.innerHTML = buildModelOptions(apiCfg.cache);
        syncModelSelectValue(dirModelSelect, apiCfg.cache, dirApi.model || apiCfg.model || '');
    } else if (!Array.isArray(apiCfg.cache) || apiCfg.cache.length === 0) {
        dirModelSelect.innerHTML = '';
    }
    syncDirectorApiUi();
    updateDirectorApiHighlight();

    const modelSelect = $('ra_api_model_select');
    const modelText = $('ra_api_model_text');
    if (Array.isArray(apiCfg.cache) && apiCfg.cache.length > 0) {
        modelSelect.innerHTML = buildModelOptions(apiCfg.cache);
        syncModelSelectValue(modelSelect, apiCfg.cache, apiCfg.model || '');
    }
    modelText.value = apiCfg.model || '';
    if (providerSel.value === 'deepseek' && !modelText.value) {
        modelText.value = 'deepseek-flash';
        config.saveApiConfig({ model: modelText.value });
    }

    const gen = data.gen || {};
    $('ra_gen_temp').value = gen.temperature ?? '';
    $('ra_gen_top_p').value = gen.top_p ?? '';
    $('ra_gen_top_k').value = gen.top_k ?? '';
    $('ra_gen_pp').value = gen.presence_penalty ?? '';
    $('ra_gen_fp').value = gen.frequency_penalty ?? '';
    $('ra_gen_effort').value = gen.reasoning_effort || '';

    const genInputs = ['ra_gen_temp', 'ra_gen_top_p', 'ra_gen_top_k', 'ra_gen_pp', 'ra_gen_fp', 'ra_gen_effort'];
    const syncGenEnabled = () => {
        const enabled = !!$('ra_gen_enable').checked;
        genInputs.forEach((id) => { $(id).disabled = !enabled; });
    };
    $('ra_gen_enable').checked = gen.enabled === true;
    syncGenEnabled();
    $('ra_gen_enable').onchange = syncGenEnabled;

    const syncProviderUi = () => {
        const isCustom = providerSel.value !== 'main';
        const hasFixedUrl = providerSel.value === 'deepseek' || providerSel.value === 'opencode-go';
        $('ra_api_url_wrap').classList.toggle('hidden', !isCustom || hasFixedUrl);
        $('ra_api_key_wrap').classList.toggle('hidden', !isCustom);
        $('ra_api_connect').classList.toggle('hidden', !isCustom);
        $('ra_api_stream_label')?.classList.toggle('hidden', !isCustom);
        $('ra_api_thinking_label')?.classList.toggle('hidden', !isCustom);
        // Ô nhập luôn hiện (nguồn chuẩn tên model, tự do nhập); danh sách thả xuống chỉ hiện làm chọn nhanh khi đã tải danh sách
        modelText.classList.toggle('hidden', !isCustom);
        modelSelect.classList.toggle('hidden', !isCustom || !modelSelect.options.length);
    };
    let activeApiPreset = providerSel.value;
    syncProviderUi();
    providerSel.onchange = () => {
        const previous = activeApiPreset;
        const selection = providerSel.value;
        if (selection === 'deepseek') {
            $('ra_api_url').value = 'https://api.deepseek.com/v1';
            modelText.value = 'deepseek-flash';
            modelSelect.innerHTML = '';
            if (previous !== 'deepseek') $('ra_api_key').value = '';
        } else if (selection === 'opencode-go') {
            $('ra_api_url').value = 'https://opencode.ai/inference/go/openai/v1';
            if (previous !== 'opencode-go') {
                modelText.value = '';
                $('ra_api_key').value = '';
            }
            modelSelect.innerHTML = '';
        } else if (selection === 'custom' && (previous === 'deepseek' || previous === 'opencode-go')) {
            $('ra_api_url').value = 'https://api.openai.com/v1';
            modelText.value = '';
            $('ra_api_key').value = '';
            modelSelect.innerHTML = '';
        }
        activeApiPreset = selection;
        syncProviderUi();
        if (selection === 'custom' && !$('ra_api_url').value.trim()) {
            $('ra_api_url').value = 'https://api.openai.com/v1';
        }
        config.saveApiConfig({
            provider: storedApiProvider(selection),
            ...(selection !== 'main' ? { url: $('ra_api_url').value.trim(), key: $('ra_api_key').value, model: modelText.value.trim(), cache: [] } : {}),
        });
    };
    $('ra_api_url').onchange = () => {
        providerSel.value = 'custom';
        activeApiPreset = 'custom';
        syncProviderUi();
        config.saveApiConfig({ provider: 'custom', url: $('ra_api_url').value.trim() });
    };
    $('ra_api_thinking').onchange = () => {
        config.saveApiConfig({ thinkingEnabled: $('ra_api_thinking').checked });
        renderApiProfiles();
    };
    modelSelect.onchange = () => {
        const chosen = modelSelect.value || '';
        if (!chosen) return; // Mục giữ chỗ đầu: không đụng giá trị tùy chỉnh trong ô nhập
        modelText.value = chosen;
        config.saveApiConfig({ provider: storedApiProvider(providerSel.value), model: chosen });
        window.toastr?.success?.('Đã chọn model');
    };
    modelText.onchange = () => {
        // Tự do nhập: rời ô / nhấn Enter là lưu; nếu khớp trong danh sách đã tải thì đồng bộ trạng thái chọn
        const value = modelText.value.trim();
        config.saveApiConfig({ provider: storedApiProvider(providerSel.value), model: value });
        if (Array.isArray(config.getApiConfig().cache)) {
            syncModelSelectValue(modelSelect, config.getApiConfig().cache, value);
        }
    };
}

/** Mở rộng / thu gọn trường API đạo diễn độc lập */
function syncDirectorApiUi() {
    const enabled = !!$('ra_dir_api_enabled')?.checked;
    $('ra_dir_api_fields')?.classList.toggle('hidden', !enabled);
}

/** Nhắc nổi bật: khi chế độ đạo diễn đang bật nhưng chưa cấu hình API đạo diễn độc lập, làm nổi khu vực ô tick (khuyến nghị đổi model thông minh hơn) */
function updateDirectorApiHighlight() {
    const wrap = $('ra_dir_api_wrap');
    if (!wrap) return;
    const directorEnabled = !!engine.getEngineState()?.director?.enabled;
    const configured = !!config.getDirectorApiConfig().enabled;
    const needed = directorEnabled && !configured;
    wrap.classList.toggle('director-needed', needed);
    $('ra_dir_api_hint')?.classList.toggle('hidden', !needed);
}

function wirePlayerSections() {
    on($('ra_archive_open_manager'), 'click', () => archive.openManagerModal());
    on($('ra_api_profile_save'), 'click', saveCurrentApiProfile);
    on($('ra_api_profiles'), 'click', (event) => {
        const button = event.target.closest?.('[data-api-profile-action]');
        if (!button) return;
        const id = button.dataset.apiProfileId;
        const profile = config.getApiProfiles().find((item) => item.id === id);
        if (!profile) return;
        const action = button.dataset.apiProfileAction;
        if (action === 'delete') {
            if (!window.confirm(`Xóa bộ API "${profile.name}"?`)) return;
            config.deleteApiProfile(id);
            renderApiProfiles();
            window.dispatchEvent(new CustomEvent('ruby:api-profiles-changed'));
            window.toastr?.success?.(`Đã xóa bộ API "${profile.name}"`);
        } else {
            applyApiProfile(profile, action);
        }
    });
    on($('ra_api_profile_name'), 'keydown', (event) => {
        if (event.key === 'Enter') saveCurrentApiProfile();
    });
    on($('ra_pure_manual'), 'change', (e) => {
        config.saveUi({ pureManualRun: e.target.checked });
        syncPureManualUi();
        window.toastr?.success?.(e.target.checked
            ? 'Đã bật Chỉ phân tích thủ công: tự động cập nhật chu kỳ/đạo diễn đã tạm dừng, phân tích chỉ do bạn chạy thủ công; tắt sẽ khôi phục lập lịch tự động từ hiện tại'
            : 'Đã tắt Chỉ phân tích thủ công: tự động cập nhật chu kỳ/đạo diễn đã khôi phục, chạy thủ công quay lại chế độ bổ sung (dùng chung tiến độ đọc với luồng tự động)');
    });
    on($('ra_ignore_latest'), 'change', (e) => {
        config.saveUi({ ignoreLatestFloor: e.target.checked });
        window.toastr?.success?.(e.target.checked
            ? 'Đã bật Bỏ qua tầng mới nhất: RUBY đọc không tính phản hồi AI mới nhất (tránh tầng cắt cụt/lỗi bị tính vào dấu trang)'
            : 'Đã tắt Bỏ qua tầng mới nhất: khôi phục đọc bình thường');
    });
    const seg = $('ra_entry_mode_seg');
    if (seg) {
        seg.querySelectorAll('.ra-seg-btn').forEach((btn) => {
            on(btn, 'click', () => {
                const mode = btn.dataset.mode === 'qrbar' ? 'qrbar' : 'orb';
                if (config.getUi().entryMode === mode) return;
                config.saveUi({ entryMode: mode });
                syncEntryModeUi();
                // Cả bóng nổi lẫn nút chính thanh QR đều lắng nghe sự kiện này: mỗi bên tự chuyển trạng thái ẩn/hiện tương ứng
                window.dispatchEvent(new CustomEvent('ruby:ui-changed'));
                window.dispatchEvent(new CustomEvent('ruby:qrbar-refresh'));
                window.toastr?.success?.(mode === 'qrbar'
                    ? 'Vị trí hiển thị RUBY đã chuyển sang Thanh QR — bóng nổi đã ẩn, nút chính nằm phía trên ô nhập'
                    : 'Vị trí hiển thị RUBY đã chuyển sang Bóng nổi');
            });
        });
    }
    on($('ra_unlimited_chars'), 'change', (e) => {
        withConfigData((d) => { d.unlimitedInputChars = e.target.checked; });
        window.toastr?.success?.(e.target.checked
            ? 'Đã bật Không giới hạn ký tự: chính văn không còn bị cắt ngắn, chèn đầy đủ toàn bộ'
            : 'Đã tắt Không giới hạn ký tự: khôi phục giới hạn mặc định 200.000 ký tự (cắt bỏ phần dư cuối)');
    });
    on($('ra_director_reset'), 'click', async () => {
        if (!window.confirm('Xóa kế hoạch đạo diễn hiện tại và lập lịch lại ngay?\nCác tác vụ chờ kích hoạt trong kế hoạch cũ sẽ bị hủy hết, đạo diễn sẽ quy hoạch lại theo chính văn hiện tại.')) return;
        try {
            engine.clearDirectorPlan();
            await engine.forceRun('director');
            window.toastr?.success?.('Đã xóa kế hoạch đạo diễn, lập lịch lại hoàn tất');
        } catch (e) {
            window.toastr?.error?.(e.message || 'Lập lịch lại thất bại', '', { timeOut: 6000 });
        }
    });
    on($('ra_restore_snapshot'), 'click', async () => {
        const snap = getLastOutputSnapshot();
        if (!snap) return;
        if (!window.confirm(`Khôi phục mục đầu ra (${snap.outputKey}) của "${snap.taskName}" về nội dung trước lần ghi phân tích này?\n(Ghi đè nội dung hiện tại của mục, các trường khác giữ nguyên)`)) return;
        try {
            const chatBook = await worldbook.getChatBookName();
            await worldbook.writeEntryContent(chatBook, snap.outputKey, snap.content);
            window.toastr?.success?.(`Đã khôi phục kết quả phân tích trước đó của "${snap.taskName}"`);
            syncSnapshotUi();
        } catch (e) {
            window.toastr?.error?.(e.message || 'Khôi phục thất bại', '', { timeOut: 6000 });
        }
    });
    on($('ra_dir_api_enabled'), 'change', (e) => {
        const enabled = e.target.checked;
        if (enabled) {
            // Mặc định sao chép địa chỉ và key của RUBY API hiện tại (ngữ nghĩa copy-paste); để trống model = theo RUBY API
            const apiCfg = config.getApiConfig();
            if (!$('ra_dir_api_url').value.trim()) $('ra_dir_api_url').value = apiCfg.url || '';
            if (!$('ra_dir_api_key').value) $('ra_dir_api_key').value = apiCfg.key || '';
            if (!config.getDirectorApiConfig().enabled) config.saveDirectorApiConfig({ thinkingEnabled: apiCfg.thinkingEnabled === true });
            if (!$('ra_dir_api_model_text').value.trim() && !$('ra_dir_api_model_select').value) {
                $('ra_dir_api_model_text').value = apiCfg.model || '';
            }
        }
        // Lưu bền toàn bộ trường ngay khi tick (nếu không giá trị chép chỉ nằm trong DOM, nạp lại sẽ mất)
        config.saveDirectorApiConfig({
            enabled,
            url: $('ra_dir_api_url').value.trim(),
            key: $('ra_dir_api_key').value,
            model: $('ra_dir_api_model_text').value.trim(),
            thinkingEnabled: config.getDirectorApiConfig().thinkingEnabled === true,
        });
        syncDirectorApiUi();
        updateDirectorApiHighlight();
        window.toastr?.success?.(enabled ? 'Đã bật API đạo diễn độc lập (mặc định dùng theo RUBY API hiện tại, có thể chọn lại model)' : 'Đã tắt API đạo diễn độc lập, đạo diễn dùng theo API phân tích RUBY');
    });
    on($('ra_dir_api_url'), 'change', () => {
        config.saveDirectorApiConfig({ url: $('ra_dir_api_url').value.trim() });
    });
    on($('ra_dir_api_key'), 'change', () => {
        config.saveDirectorApiConfig({ key: $('ra_dir_api_key').value });
    });
    on($('ra_dir_api_model_text'), 'change', () => {
        // Tự do nhập: rời ô / nhấn Enter là lưu; nếu khớp trong danh sách đã tải thì đồng bộ trạng thái chọn
        const value = $('ra_dir_api_model_text').value.trim();
        config.saveDirectorApiConfig({ model: value });
        const dirSelect = $('ra_dir_api_model_select');
        const apiCfg = config.getApiConfig();
        if (Array.isArray(apiCfg.cache) && apiCfg.cache.length) {
            syncModelSelectValue(dirSelect, apiCfg.cache, value);
        }
    });
    on($('ra_dir_api_model_select'), 'change', () => {
        const chosen = $('ra_dir_api_model_select').value || '';
        if (chosen) {
            $('ra_dir_api_model_text').value = chosen;
            config.saveDirectorApiConfig({ model: chosen });
            window.toastr?.success?.('Đã chọn model đạo diễn');
        }
    });
    on($('ra_dir_api_connect'), 'click', async () => {
        const btn = $('ra_dir_api_connect');
        try {
            const apiCfg = config.getApiConfig();
            const base = $('ra_dir_api_url').value.trim() || apiCfg.url || '';
            const key = $('ra_dir_api_key').value.trim() || apiCfg.key || '';
            if (!base) { window.toastr?.warning?.('Vui lòng điền địa chỉ API trước'); return; }
            if (!key) { window.toastr?.warning?.('Vui lòng điền KEY trước'); return; }
            btn.disabled = true;
            btn.textContent = 'Đang kết nối...';
            const models = await ai.fetchModelList(base, key);
            if (!models.length) { window.toastr?.warning?.('Không lấy được danh sách model'); return; }
            const modelSelect = $('ra_dir_api_model_select');
            const modelText = $('ra_dir_api_model_text');
            modelSelect.innerHTML = buildModelOptions(models);
            // Giữ tên model đã nhập (ưu tiên tự do nhập), chưa nhập thì mặc định mục đầu danh sách
            const current = modelText.value.trim();
            const model = current || models[0];
            modelText.value = model;
            syncModelSelectValue(modelSelect, models, model);
            modelSelect.classList.remove('hidden');
            modelText.classList.remove('hidden');
            config.saveDirectorApiConfig({ model });
            window.toastr?.success?.(`Lấy thành công: ${models.length} model${current && !models.includes(current) ? ' (giá trị đang nhập không nằm trong danh sách, đã giữ nguyên)' : ''}`);
        } catch (e) {
            window.toastr?.error?.(e.message || 'Kết nối thất bại');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Kết nối / Tải model';
        }
    });
    on($('ra_api_connect'), 'click', async () => {
        const btn = $('ra_api_connect');
        try {
            const base = $('ra_api_url').value.trim();
            const key = $('ra_api_key').value.trim();
            if (!base) { window.toastr?.warning?.('Vui lòng điền địa chỉ API trước'); return; }
            if (!key) { window.toastr?.warning?.('Vui lòng điền KEY trước'); return; }
            btn.disabled = true;
            btn.textContent = 'Đang kết nối...';
            const models = await ai.fetchModelList(base, key);
            if (!models.length) { window.toastr?.warning?.('Không lấy được danh sách model'); return; }
            const modelSelect = $('ra_api_model_select');
            const modelText = $('ra_api_model_text');
            modelSelect.innerHTML = buildModelOptions(models);
            // Giữ tên model đã nhập (ưu tiên tự do nhập), chưa nhập thì mặc định mục đầu danh sách
            const current = modelText.value.trim();
            const model = current || models[0];
            modelText.value = model;
            syncModelSelectValue(modelSelect, models, model);
            modelSelect.classList.remove('hidden');
            modelText.classList.remove('hidden');
            config.saveApiConfig({ provider: 'custom', url: base, key, cache: models, model });
            window.toastr?.success?.(`Lấy thành công: ${models.length} model${current && !models.includes(current) ? ' (giá trị đang nhập không nằm trong danh sách, đã giữ nguyên)' : ''}`);
        } catch (e) {
            window.toastr?.error?.(e.message || 'Kết nối thất bại');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Kết nối / Tải model';
        }
    });

    on($('ra_gen_reset'), 'click', () => {
        ['ra_gen_temp', 'ra_gen_top_p', 'ra_gen_top_k', 'ra_gen_pp', 'ra_gen_fp'].forEach((id) => {
            const el = $(id);
            if (el) el.value = '';
        });
        $('ra_gen_effort').value = '';
        $('ra_gen_enable').checked = false;
        $('ra_gen_enable').onchange?.();
        window.toastr?.success?.('Đã xóa trắng, khôi phục mặc định (không gửi tham số tạo sinh, theo cài đặt SillyTavern / nhà cung cấp)');
    });

    on($('ra_api_save'), 'click', () => {
        try {
            const providerSel = $('ra_api_provider');
            const isCustom = providerSel.value !== 'main';
            // Tên model luôn lấy theo ô nhập (danh sách thả xuống chỉ để chọn nhanh, chọn sẽ ghi lại vào ô nhập)
            const modelValue = isCustom ? $('ra_api_model_text').value.trim() : '';

            config.saveApiConfig({
                provider: storedApiProvider(providerSel.value),
                url: isCustom ? $('ra_api_url').value.trim() : '',
                key: isCustom ? $('ra_api_key').value.trim() : '',
                model: modelValue,
                stream: !!$('ra_api_stream').checked,
                thinkingEnabled: !!$('ra_api_thinking').checked,
            });
            config.saveUi({
                notify: !!$('ra_notify').checked,
                orbHidden: !$('ra_orb_show').checked,
            });
            window.dispatchEvent(new CustomEvent('ruby:ui-changed'));
            window.dispatchEvent(new CustomEvent('ruby:qrbar-refresh'));

            const num = (id) => {
                const v = parseFloat($(id)?.value);
                return Number.isFinite(v) ? v : undefined;
            };
            withConfigData((d) => {
                d.gen = {
                    enabled: !!$('ra_gen_enable').checked,
                    temperature: num('ra_gen_temp'),
                    top_p: num('ra_gen_top_p'),
                    top_k: num('ra_gen_top_k'),
                    presence_penalty: num('ra_gen_pp'),
                    frequency_penalty: num('ra_gen_fp'),
                    reasoning_effort: $('ra_gen_effort').value || undefined,
                };
            });
            renderApiProfiles();
            window.toastr?.success?.('Đã lưu cài đặt API');
        } catch (e) {
            window.toastr?.error?.('Lưu thất bại: ' + e.message);
        }
    });
}

function collectJailbreakFromUI() {
    const container = $('ra_jailbreak_items');
    if (!container) return [];
    return [...container.querySelectorAll('.jailbreak-item[data-id]')].map((card, idx) => jailbreak.normalizeJailbreakItem({
        id: card.dataset.id,
        enabled: !!card.querySelector('.jb-enabled')?.checked,
        position: card.querySelector('.jb-position')?.value || 'beforeUser',
        role: card.querySelector('.jb-role')?.value || 'system',
        content: card.querySelector('.jb-content')?.value || '',
    }, idx));
}

function renderJailbreakItems() {
    const container = $('ra_jailbreak_items');
    if (!container) return;
    if (ui.jailbreakItems.length === 0) ui.jailbreakItems = jailbreak.cloneDefaultItems();

    const positionLabel = (pos) => (pos === 'beforeUser' ? 'Trước lời nhắc tác vụ' : pos === 'afterUser' ? 'Sau lời nhắc tác vụ' : 'Nối vào cuối');
    container.innerHTML = ui.jailbreakItems.map((item, idx) => {
        const collapsed = ui.collapsedJb.has(item.id);
        const summary = item.content.trim()
            ? item.content.trim().replace(/\s+/g, ' ').slice(0, 36)
            : 'Văn bản trống';
        return `
        <div class="jailbreak-item ${collapsed ? 'collapsed' : ''}" data-id="${h(item.id)}">
            <div class="jailbreak-head" title="Nhấn để mở rộng hoặc thu gọn">
                <button type="button" class="btn outline small jb-toggle">${collapsed ? 'Mở rộng' : 'Thu gọn'}</button>
                <label class="inline"><input type="checkbox" class="jb-enabled" ${item.enabled ? 'checked' : ''}> Bật</label>
                <span class="jb-title">Đoạn ${idx + 1}</span>
                <select class="jb-position w150">
                    <option value="beforeUser" ${item.position === 'beforeUser' ? 'selected' : ''}>Trước lời nhắc tác vụ</option>
                    <option value="afterUser" ${item.position === 'afterUser' ? 'selected' : ''}>Sau lời nhắc tác vụ</option>
                    <option value="tail" ${item.position === 'tail' ? 'selected' : ''}>Nối vào cuối</option>
                </select>
                <select class="jb-role w120">
                    <option value="system" ${item.role === 'system' ? 'selected' : ''}>system</option>
                    <option value="assistant" ${item.role === 'assistant' ? 'selected' : ''}>assistant</option>
                    <option value="user" ${item.role === 'user' ? 'selected' : ''}>user</option>
                </select>
                <span class="jailbreak-summary">${positionLabel(item.position)} / ${h(item.role)} / ${h(summary)}</span>
                <span class="jailbreak-actions">
                    <button type="button" class="btn outline small jb-up" ${idx === 0 ? 'disabled' : ''}>Lên</button>
                    <button type="button" class="btn outline small jb-down" ${idx === ui.jailbreakItems.length - 1 ? 'disabled' : ''}>Xuống</button>
                    <button type="button" class="btn red small jb-delete">Xóa</button>
                </span>
            </div>
            <div class="jailbreak-body">
                <textarea class="jb-content" placeholder="Nhập nội dung phá giới hạn; có thể dùng {{taskType}} để biểu thị tên tác vụ hiện tại">${h(item.content)}</textarea>
            </div>
        </div>`;
    }).join('');

    const syncFromDom = () => { ui.jailbreakItems = collectJailbreakFromUI(); };
    container.querySelectorAll('.jb-enabled,.jb-position,.jb-role,.jb-content').forEach((el) => {
        on(el, 'change', syncFromDom);
        on(el, 'input', syncFromDom);
    });

    const toggleCard = (card) => {
        const id = card.dataset.id;
        const willCollapse = !card.classList.contains('collapsed');
        card.classList.toggle('collapsed', willCollapse);
        if (willCollapse) ui.collapsedJb.add(id);
        else ui.collapsedJb.delete(id);
        card.querySelector('.jb-toggle').textContent = willCollapse ? 'Mở rộng' : 'Thu gọn';
    };

    container.querySelectorAll('.jailbreak-head').forEach((head) => {
        on(head, 'click', (e) => {
            if (e.target?.closest?.('select,input,button,label,.inline,.jailbreak-actions')) return;
            toggleCard(head.closest('.jailbreak-item'));
        });
    });
    container.querySelectorAll('.jb-toggle').forEach((btn) => {
        on(btn, 'click', (e) => {
            e.stopPropagation();
            toggleCard(btn.closest('.jailbreak-item'));
        });
    });
    container.querySelectorAll('.jb-up').forEach((btn) => {
        on(btn, 'click', () => {
            ui.jailbreakItems = collectJailbreakFromUI();
            const idx = [...container.querySelectorAll('.jailbreak-item')].indexOf(btn.closest('.jailbreak-item'));
            if (idx > 0) {
                [ui.jailbreakItems[idx - 1], ui.jailbreakItems[idx]] = [ui.jailbreakItems[idx], ui.jailbreakItems[idx - 1]];
                renderJailbreakItems();
            }
        });
    });
    container.querySelectorAll('.jb-down').forEach((btn) => {
        on(btn, 'click', () => {
            ui.jailbreakItems = collectJailbreakFromUI();
            const idx = [...container.querySelectorAll('.jailbreak-item')].indexOf(btn.closest('.jailbreak-item'));
            if (idx >= 0 && idx < ui.jailbreakItems.length - 1) {
                [ui.jailbreakItems[idx], ui.jailbreakItems[idx + 1]] = [ui.jailbreakItems[idx + 1], ui.jailbreakItems[idx]];
                renderJailbreakItems();
            }
        });
    });
    container.querySelectorAll('.jb-delete').forEach((btn) => {
        on(btn, 'click', () => {
            ui.jailbreakItems = collectJailbreakFromUI();
            const idx = [...container.querySelectorAll('.jailbreak-item')].indexOf(btn.closest('.jailbreak-item'));
            if (idx >= 0) {
                ui.jailbreakItems.splice(idx, 1);
                renderJailbreakItems();
            }
        });
    });
}

/** Trang Bảo vệ định dạng: hiển thị danh sách (tự động gom nhóm) + sơ đồ chèn */
function renderFormatMarks(data) {
    const listEl = $('ra_marks_list');
    const previewEl = $('ra_marks_preview');
    if (!listEl || !previewEl) return;
    const marks = Array.isArray(data?.formatMarks) ? data.formatMarks : [];

    const head = marks.filter((m) => m.position === 'head').map((m) => `&lt;${h(m.tag)}&gt;`).join('\n');
    const tail = marks.filter((m) => m.position === 'tail').map((m) => `&lt;${h(m.tag)}&gt;`).join('\n');
    previewEl.innerHTML = marks.length === 0
        ? '<span style="color:var(--ra-text-2);">(Chưa cấu hình thẻ định dạng — chính văn hiển thị nguyên trạng, API và RUBY đọc đều không bị ảnh hưởng)</span>'
        : `${head}\n<span style="color:#C41E3A;font-weight:700;">【Nội dung chính văn】</span>\n${tail}`;

    if (marks.length === 0) {
        listEl.innerHTML = '<div style="font-size:13px;color:var(--ra-text-2);padding:6px 0;">Chưa thêm thẻ định dạng: chọn vị trí, nhập chữ rồi bấm "Thêm định dạng". Mỗi lần lưu tự động gom nhóm theo Trước chính văn → Sau chính văn.</div>';
        return;
    }

    const rows = [];
    let lastPos = '';
    marks.forEach((m, idx) => {
        if (m.position !== lastPos) {
            rows.push(`<div style="font-size:12px;font-weight:700;color:#1E4B8E;margin:10px 0 2px;">${m.position === 'head' ? '▲ Trước chính văn (chèn theo thứ tự vào đầu chính văn)' : '▼ Sau chính văn (chèn theo thứ tự vào cuối chính văn)'}</div>`);
            lastPos = m.position;
        }
        const no = marks.filter((x, i) => i <= idx && x.position === m.position).length;
        const firstInGroup = idx === 0 || marks[idx - 1].position !== m.position;
        const lastInGroup = idx === marks.length - 1 || marks[idx + 1].position !== m.position;
        rows.push(`<div class="form-row" style="margin:0;">
            <span class="form-label">${m.position === 'head' ? 'Trước chính văn' : 'Sau chính văn'} #${no}</span>
            <span class="form-value" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                <code style="padding:2px 6px;border-radius:4px;">&lt;${h(m.tag)}&gt;</code>
                ${m.relAnchor ? `<code style="background:var(--ra-amber-soft);padding:2px 6px;border-radius:4px;color:#8a6d1a;">⚓ ${h(m.relAnchor)} ${m.relSide === 'after' ? 'sau dòng' : 'trước dòng'}</code>` : ''}
                <span style="flex:1;"></span>
                <button type="button" class="btn outline small mark-up" data-idx="${idx}" ${firstInGroup ? 'disabled' : ''}>Lên</button>
                <button type="button" class="btn outline small mark-down" data-idx="${idx}" ${lastInGroup ? 'disabled' : ''}>Xuống</button>
                <button type="button" class="btn red small mark-del" data-idx="${idx}">Xóa</button>
            </span>
        </div>`);
    });
    listEl.innerHTML = rows.join('');
}

/** Cổng thống nhất khi đổi thẻ định dạng: sửa → lưu (tự gom nhóm khi saveConfigData chuẩn hóa) → vẽ lại danh sách và sơ đồ */
function saveFormatMarks(mutator) {
    withConfigData((d) => {
        const marks = JSON.parse(JSON.stringify(d.formatMarks || []));
        mutator(marks);
        d.formatMarks = marks;
    });
    renderFormatMarks(config.resolveConfig().data);
}

function wireFormatMarks() {
    on($('ra_marks_add'), 'click', () => {
        const input = $('ra_marks_new_tag');
        const tag = String(input.value || '').replace(/[<>]/g, '').trim().slice(0, 60);
        if (!tag) { window.toastr?.warning?.('Vui lòng nhập chữ thẻ (chỉ cần chữ thuần, ngoặc nhọn tự động bọc)'); return; }
        const position = $('ra_marks_new_position').value === 'head' ? 'head' : 'tail';
        const relAnchor = String($('ra_marks_new_anchor')?.value || '').replace(/[<>]/g, '').trim().slice(0, 120);
        const relSide = $('ra_marks_new_side')?.value === 'after' ? 'after' : 'before';
        if (config.resolveConfig().data.formatMarks.some((m) => m.tag === tag)) {
            window.toastr?.warning?.(`Thẻ <${tag}> đã tồn tại (thẻ trùng tên tự động loại trùng)`);
            return;
        }
        saveFormatMarks((marks) => marks.push(relAnchor ? { tag, position, relAnchor, relSide } : { tag, position }));
        input.value = '';
        const anchorEl = $('ra_marks_new_anchor');
        if (anchorEl) anchorEl.value = '';
        window.toastr?.success?.(`Đã thêm định dạng ${relAnchor ? `neo (${relSide === 'before' ? 'trước' : 'sau'} dòng ${relAnchor})` : position === 'head' ? 'trước chính văn' : 'sau chính văn'}: &lt;${tag}&gt;`.replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
    });
    on($('ra_marks_new_tag'), 'keydown', (e) => {
        if (e.key === 'Enter') $('ra_marks_add')?.click();
    });
    on($('ra_marks_list'), 'click', (e) => {
        const btn = e.target.closest('button[data-idx]');
        if (!btn || btn.disabled) return;
        const idx = parseInt(btn.dataset.idx, 10);
        if (btn.classList.contains('mark-del')) {
            saveFormatMarks((marks) => marks.splice(idx, 1));
        } else if (btn.classList.contains('mark-up')) {
            saveFormatMarks((marks) => { const [it] = marks.splice(idx, 1); marks.splice(idx - 1, 0, it); });
        } else if (btn.classList.contains('mark-down')) {
            saveFormatMarks((marks) => { const [it] = marks.splice(idx, 1); marks.splice(idx + 1, 0, it); });
        }
    });
}

function wireJailbreakControls() {
    on($('ra_jb_add'), 'click', () => {
        ui.jailbreakItems = collectJailbreakFromUI();
        const id = `custom_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        ui.jailbreakItems.push(jailbreak.normalizeJailbreakItem({ id, enabled: true, position: 'beforeUser', role: 'system', content: '' }, ui.jailbreakItems.length));
        ui.collapsedJb.delete(id);
        renderJailbreakItems();
    });

    on($('ra_jb_reset'), 'click', () => {
        if (!window.confirm('Xác nhận khôi phục cấu hình phá giới hạn mặc định? Các thay đổi chưa lưu hiện tại sẽ bị ghi đè.')) return;
        ui.jailbreakItems = jailbreak.cloneDefaultItems();
        ui.collapsedJb.clear();
        renderJailbreakItems();
        window.toastr?.success?.('Đã khôi phục cấu hình phá giới hạn mặc định, vui lòng bấm lưu để có hiệu lực');
    });

    on($('ra_jb_save'), 'click', () => {
        ui.jailbreakItems = collectJailbreakFromUI();
        config.saveUi({ jailbreak: { items: ui.jailbreakItems } });
        ui.jailbreakItems = collectJailbreakFromUI();
        withConfigData((d) => {
            d.jailbreak = { items: ui.jailbreakItems };
        });
        window.toastr?.success?.('Đã lưu cài đặt phá giới hạn (hiệu lực toàn cục)');
    });

    on($('ra_jb_export'), 'click', () => {
        try {
            ui.jailbreakItems = collectJailbreakFromUI();
            const exportData = {
                _meta: {
                    type: 'RUBY_JAILBREAK',
                    version: '1.0.0',
                    exportTime: new Date().toISOString(),
                    description: 'Cấu hình phá giới hạn xuất từ Hệ thống phân tích RUBY (chỉ gồm tin nhắn phá giới hạn tùy chỉnh)',
                    itemCount: ui.jailbreakItems.length,
                },
                jailbreak: jailbreak.normalizeJailbreakConfig({ items: ui.jailbreakItems }),
            };
            const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `ruby_jailbreak_${new Date().toISOString().slice(0, 10)}.json`;
            a.click();
            URL.revokeObjectURL(url);
            window.toastr?.success?.(`Đã xuất cấu hình phá giới hạn (${ui.jailbreakItems.length} mục)`);
        } catch (e) {
            window.toastr?.error?.('Xuất thất bại: ' + e.message);
        }
    });

    on($('ra_jb_import'), 'click', () => {
        $('ra_jb_file_input')?.click();
    });

    on($('ra_jb_file_input'), 'change', async (e) => {
        const file = e.target?.files?.[0];
        if (!file) return;
        try {
            const text = await file.text();
            const raw = JSON.parse(text);
            // Tương thích nhiều nguồn: xuất riêng phá giới hạn / mẫu cấu hình đầy đủ / đối tượng trần {items} / mảng trần
            let jbRaw;
            if (raw && raw._meta?.type === 'RUBY_JAILBREAK') {
                jbRaw = raw.jailbreak;
            } else if (raw && raw._meta?.type === 'RUBY_ANALYZER_PRESET') {
                jbRaw = raw.jailbreak;
            } else if (raw && Array.isArray(raw.items)) {
                jbRaw = raw;
            } else if (Array.isArray(raw)) {
                jbRaw = { items: raw };
            } else {
                throw new Error('Không nhận diện được định dạng cấu hình phá giới hạn');
            }
            const normalized = jailbreak.normalizeJailbreakConfig(jbRaw);
            const count = normalized.items.length;
            if (!window.confirm(`Xác nhận nhập cấu hình phá giới hạn từ "${file.name}"? (Tổng ${count} tin nhắn) Sau khi nhập sẽ lập tức ghi đè danh sách phá giới hạn hiện tại và lưu lại.`)) return;

            ui.jailbreakItems = normalized.items;
            config.saveUi({ jailbreak: { items: ui.jailbreakItems } });
            ui.collapsedJb.clear();
            renderJailbreakItems();
            withConfigData((d) => {
                d.jailbreak = { items: ui.jailbreakItems };
            });
            window.toastr?.success?.(`Đã nhập cấu hình phá giới hạn (${count} mục, hiệu lực toàn cục)`);
        } catch (err) {
            window.toastr?.error?.('Nhập thất bại: ' + err.message);
        } finally {
            e.target.value = '';
        }
    });
}

function renderTagsList() {
    const el = $('ra_tags_list');
    if (!el) return;
    if (ui.tags.length === 0) {
        el.innerHTML = '<span style="color:var(--ra-text);font-size:14px;">Chưa có thẻ tùy chỉnh</span>';
        return;
    }
    el.innerHTML = ui.tags.map((tag, idx) => `
        <span class="custom-tag">&lt;${h(tag)}&gt;<button data-idx="${idx}" title="Xóa">✕</button></span>
    `).join('');
    el.querySelectorAll('.custom-tag button').forEach((btn) => {
        on(btn, 'click', () => {
            const idx = parseInt(btn.dataset.idx, 10);
            if (!isNaN(idx) && idx >= 0 && idx < ui.tags.length) {
                const removed = ui.tags.splice(idx, 1)[0];
                renderTagsList();
                window.toastr?.info?.(`Đã gỡ thẻ: <${removed}>`);
            }
        });
    });
}

function wireTagControls() {
    const addTag = () => {
        const tag = $('ra_new_tag_input')?.value.trim().toLowerCase();
        if (!tag) { window.toastr?.warning?.('Vui lòng nhập tên thẻ'); return; }
        if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(tag)) {
            window.toastr?.warning?.('Tên thẻ chỉ được chứa chữ cái, chữ số, dấu gạch dưới và gạch ngang');
            return;
        }
        if (ui.tags.includes(tag)) { window.toastr?.warning?.('Thẻ đã tồn tại'); return; }
        ui.tags.push(tag);
        $('ra_new_tag_input').value = '';
        renderTagsList();
        window.toastr?.success?.(`Đã thêm thẻ: <${tag}>`);
    };
    on($('ra_add_tag_btn'), 'click', addTag);
    on($('ra_new_tag_input'), 'keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); addTag(); }
    });
    on($('ra_tags_save'), 'click', () => {
        withConfigData((d) => { d.customContentTags = [...ui.tags]; });
        window.toastr?.success?.('Đã lưu cài đặt thẻ');
    });
}

// ---------- Cổng tóm tắt (Giao diện người chơi) ----------

const SUMMARY_PROVIDERS = [
    {
        id: 'littlewhitebox',
        name: 'Tóm tắt cốt truyện Tiểu Bạch x (LittleWhiteBox)',
        description: 'Đọc bản tóm tắt có cấu trúc do module tóm tắt truyện Tiểu Bạch x ghi vào metadata trò chuyện (sự kiện / nhân vật / dữ kiện / giai đoạn cốt truyện), tầng đã tóm tắt thay bằng bản tóm tắt.',
    },
    {
        id: 'shujuku',
        name: 'Tóm tắt bảng Long Huyết Huyền Hoàng · Cơ sở dữ liệu',
        description: 'Đọc các mục dễ đọc do Long Huyết Huyền Hoàng · Cơ sở dữ liệu ghi vào sổ thế giới (bảng tóm tắt / biên bản / nhân vật quan trọng / đại cương cốt truyện / xuất bảng tùy chỉnh), tầng bảng đã xử lý thay bằng nội dung cơ sở dữ liệu.',
    },
    {
        id: 'yuzuki',
        name: 'Tóm tắt Bảng ký ức Yuzuki (yuzuki-Memory)',
        description: 'Đọc bảng tóm tắt ký ức do yuzuki-Memory ghi vào metadata trò chuyện (tiêu đề tóm tắt / nhân vật cốt lõi / số tầng / nội dung tóm tắt / vấn đề chưa giải quyết), tầng đã tóm tắt thay bằng bản tóm tắt; có thể chèn kèm dòng thời gian tóm tắt cốt truyện.',
    },
    {
        id: 'baibaibook',
        name: 'Ảnh chụp ký ức Sổ Bách Bảo (BaiBaiBook)',
        description: 'Đọc ảnh chụp có cấu trúc của engine ký ức Sổ Bách Bảo (trạng thái / nhân vật chính / NPC kèm độ hảo cảm / vật phẩm / kế hoạch / bối cảnh / hồ sơ đời sống...), tầng đã tóm tắt thay bằng nội dung ảnh chụp.',
    },
];

function renderSummaryProviders(data) {
    const el = $('ra_summary_providers');
    if (!el) return;
    const enabled = data.summaryProvider || '';

    el.innerHTML = SUMMARY_PROVIDERS.map((p) => {
        const isOn = enabled === p.id;
        let statusHtml = '';
        if (p.id === 'littlewhitebox') {
            const lwb = getLittleWhiteBoxSummary();
            if (lwb) {
                const c = ctx();
                const boundaryOrdinal = ordinalForIndex(c?.chat || [], lwb.boundary);
                const totalFloors = countAiReplies(c?.chat || []);
                statusHtml = `<div style="font-size:12px;color:var(--ra-text-2);margin-top:8px;">
                    ✅ Phát hiện dữ liệu tóm tắt: đã tóm tắt tới tầng <strong>${boundaryOrdinal}</strong> (tổng ${totalFloors} tầng) · ${lwb.facts.length} dữ kiện nhân vật · ${lwb.events.length} sự kiện · ${lwb.characters.length} nhân vật chính
                </div>`;
            } else {
                statusHtml = `<div style="font-size:12px;color:#8B4513;margin-top:8px;">
                    ⚠️ Chưa phát hiện dữ liệu tóm tắt Tiểu Bạch x trong cuộc trò chuyện hiện tại (chưa cài Tiểu Bạch x, hoặc cuộc trò chuyện này chưa chạy tóm tắt). Khi bật sẽ tạm quay về chế độ nguyên văn, tự động có hiệu lực khi phát hiện dữ liệu.
                </div>`;
            }
        } else if (p.id === 'shujuku') {
            const boundaryIdx = getShujukuBoundary();
            if (boundaryIdx >= 0) {
                const c = ctx();
                const boundaryOrdinal = ordinalForIndex(c?.chat || [], boundaryIdx);
                const totalFloors = countAiReplies(c?.chat || []);
                statusHtml = `<div style="font-size:12px;color:var(--ra-text-2);margin-top:8px;">
                    ✅ Phát hiện hoạt động Long Huyết Huyền Hoàng · Cơ sở dữ liệu: bảng đã cập nhật tới tầng <strong>${boundaryOrdinal}</strong> (tổng ${totalFloors} tầng). Các mục tóm tắt / biên bản / nhân vật / đại cương / xuất bảng sẽ được đọc từ sổ thế giới nhân vật và trò chuyện khi phân tích.
                </div>`;
            } else {
                statusHtml = `<div style="font-size:12px;color:#8B4513;margin-top:8px;">
                    ⚠️ Chưa phát hiện bản ghi cập nhật bảng của Long Huyết Huyền Hoàng · Cơ sở dữ liệu trong cuộc trò chuyện hiện tại (chưa cài, hoặc cuộc trò chuyện này chưa chạy điền bảng). Khi bật sẽ tạm quay về chế độ nguyên văn, tự động có hiệu lực khi phát hiện dữ liệu.
                </div>`;
            }
        } else if (p.id === 'yuzuki') {
            const yz = getYuzukiStatus();
            if (yz) {
                const c = ctx();
                const boundaryOrdinal = ordinalForIndex(c?.chat || [], yz.boundary);
                const totalFloors = countAiReplies(c?.chat || []);
                statusHtml = `<div style="font-size:12px;color:var(--ra-text-2);margin-top:8px;">
                    ✅ Phát hiện tóm tắt ký ức: ${yz.records} bản ghi tóm tắt, phủ tới tầng <strong>${boundaryOrdinal}</strong> (tổng ${totalFloors} tầng). Nội dung tóm tắt sẽ được đọc từ metadata trò chuyện khi phân tích.
                </div>`;
            } else {
                statusHtml = `<div style="font-size:12px;color:#8B4513;margin-top:8px;">
                    ⚠️ Chưa phát hiện dữ liệu Bảng ký ức Yuzuki trong cuộc trò chuyện hiện tại (chưa cài yuzuki-Memory, hoặc cuộc trò chuyện này chưa tạo tóm tắt ký ức). Khi bật sẽ tạm quay về chế độ nguyên văn, tự động có hiệu lực khi phát hiện dữ liệu.
                </div>`;
            }
        } else if (p.id === 'baibaibook') {
            const bbb = getBaibaibookStatus();
            if (bbb) {
                const c = ctx();
                const boundaryOrdinal = ordinalForIndex(c?.chat || [], bbb.boundary);
                const totalFloors = countAiReplies(c?.chat || []);
                statusHtml = `<div style="font-size:12px;color:var(--ra-text-2);margin-top:8px;">
                    ✅ Phát hiện ảnh chụp ký ức: bản sửa đổi ${bbb.revision}, phủ tới tầng <strong>${boundaryOrdinal}</strong> (tổng ${totalFloors} tầng). Nội dung ảnh chụp sẽ được đọc từ API toàn cục của Sổ Bách Bảo khi phân tích.
                </div>`;
            } else {
                statusHtml = `<div style="font-size:12px;color:#8B4513;margin-top:8px;">
                    ⚠️ Chưa phát hiện dữ liệu ký ức Sổ Bách Bảo trong cuộc trò chuyện hiện tại (chưa cài Sổ Bách Bảo, hoặc cuộc trò chuyện này chưa tạo tóm tắt ký ức). Khi bật sẽ tạm quay về chế độ nguyên văn, tự động có hiệu lực khi phát hiện dữ liệu.
                </div>`;
            }
        }
        let extraHtml = '';
        if (p.id === 'yuzuki' && isOn) {
            extraHtml = `<label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--ra-text-2);margin-top:8px;cursor:pointer;">
                <input type="checkbox" id="ra_yuzuki_plot" ${data.yuzukiIncludePlot !== false ? 'checked' : ''}>
                Chèn kèm dòng thời gian tóm tắt cốt truyện (khi tắt, tư liệu tóm tắt chỉ dùng bảng tóm tắt ký ức)
            </label>`;
        }
        return `
        <div class="summary-provider-card ${isOn ? 'on' : ''}">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                <div style="flex:1;min-width:200px;">
                    <div style="font-weight:700;font-size:14px;">${isOn ? '🟢' : '⚪'} ${h(p.name)}</div>
                    <div style="font-size:12px;color:var(--ra-text-2);margin-top:4px;">${h(p.description)}</div>
                    ${statusHtml}
                    ${extraHtml}
                </div>
                <button class="btn ${isOn ? 'red' : 'green'}" id="ra_summary_toggle_${h(p.id)}">${isOn ? '✕ Tắt' : '✓ Bật cổng'}</button>
            </div>
        </div>`;
    }).join('');

    const yuzukiPlotToggle = $('ra_yuzuki_plot');
    if (yuzukiPlotToggle) {
        on(yuzukiPlotToggle, 'change', (e) => {
            withConfigData((d) => { d.yuzukiIncludePlot = e.target.checked; });
            window.toastr?.success?.(e.target.checked ? 'Đã gộp dòng thời gian tóm tắt cốt truyện vào tư liệu tóm tắt' : 'Tư liệu tóm tắt chỉ dùng bảng tóm tắt ký ức');
        });
    }

    for (const p of SUMMARY_PROVIDERS) {
        on($(`ra_summary_toggle_${p.id}`), 'click', () => {
            const cur = config.resolveConfig().data.summaryProvider || '';
            const next = cur === p.id ? '' : p.id;
            withConfigData((d) => { d.summaryProvider = next; });
            reinitEngineIfNeeded();
            refreshAll();
            window.toastr?.success?.(next ? `Đã bật cổng tóm tắt: ${p.name} (cách tính chu kỳ và dấu trang không bị ảnh hưởng)` : 'Đã tắt cổng tóm tắt, khôi phục chế độ nguyên văn');
        });
    }
}

async function scanRefEntries() {
    const charBook = await worldbook.getCharBookName();
    if (!charBook) throw new Error('Không tìm thấy sổ thế giới nhân vật');
    return worldbook.scanBookKeys(charBook);
}

async function ensureScannedKeys() {
    if (!Array.isArray(ui.scannedKeys) || ui.scannedKeys.length === 0) {
        ui.scannedKeys = await scanRefEntries();
    }
    return ui.scannedKeys;
}

function promptSelectableKeys(allKeys) {
    const refNormSet = new Set((ui.refs || []).map((ref) => normalizeKeyword(ref?.entryKey || '')).filter(Boolean));
    return (Array.isArray(allKeys) ? allKeys : []).filter((key) => !refNormSet.has(normalizeKeyword(key)));
}

function renderRefPool() {
    const container = $('ra_ref_pool_list');
    if (!container) return;

    if (!ui.scanMode) {
        if (!ui.refs.length) {
            const builtinHint = activeBuiltinRefs().length > 0
                ? `<div style="font-size:12px;color:#1E4B8E;background:var(--ra-blue-soft);border:1px solid #c5d5ec;border-radius:4px;padding:6px 10px;margin-bottom:8px;">📌 Tham khảo tích hợp sẵn: ${h(activeBuiltinRefs().map((b) => b.label).join(', '))} (không cần quét, có sẵn trong danh sách tick tham khảo của mọi tác vụ, mặc định tick cho tác vụ mới; nếu sổ thế giới có mục cùng tên sẽ tự chuyển sang dùng mục của bạn)</div>`
                : '';
            container.innerHTML = `${builtinHint}<div style="color:var(--ra-text);font-size:14px;padding:12px;background:var(--ra-surface-2);border:1px dashed var(--ra-border-strong);">Chưa có mục tham khảo, bấm "Quét sổ thế giới nhân vật" bên dưới để thêm</div>`;
            return;
        }
        container.innerHTML = `
        ${activeBuiltinRefs().length > 0 ? `<div style="font-size:12px;color:#1E4B8E;background:var(--ra-blue-soft);border:1px solid #c5d5ec;border-radius:4px;padding:6px 10px;margin-bottom:8px;">📌 Tham khảo tích hợp sẵn: ${h(activeBuiltinRefs().map((b) => b.label).join(', '))} (không cần quét, có sẵn trong danh sách tick tham khảo của mọi tác vụ, mặc định tick cho tác vụ mới; nếu sổ thế giới có mục cùng tên sẽ tự chuyển sang dùng mục của bạn)</div>` : ''}
        <div class="ref-group ${ui.refAddedCollapsed ? 'collapsed' : ''}">
            <div class="ref-group-header" data-ref-group="added">
                <span class="fold-arrow">▼</span>
                <span>✅ Đã thêm vào tham khảo</span>
                <span class="ref-group-count">${ui.refs.length}</span>
                <span class="help-tip" data-tip="Các mục đã được chọn vào kho tham khảo.&#10;Nhấn dòng này để mở rộng/thu gọn.&#10;Muốn thêm/xóa hãy bấm Quét rồi tick trong danh sách quét">?</span>
            </div>
            <div class="ref-group-body">
                ${ui.refs.map((ref) => `<div class="ref-item"><span style="color:var(--ra-text);font-size:14px;font-weight:600;">${h(ref.entryKey || '')}</span></div>`).join('')}
            </div>
        </div>`;
        return;
    }

    if (!Array.isArray(ui.scannedKeys) || ui.scannedKeys.length === 0) {
        container.innerHTML = '<div style="color:var(--ra-text);font-size:14px;padding:12px;background:var(--ra-surface-2);border:1px dashed var(--ra-border-strong);">Chưa có kết quả quét, vui lòng bấm "Quét sổ thế giới nhân vật"</div>';
        return;
    }

    const addedList = ui.refs.map((ref) => ({
        key: String(ref.entryKey || ''),
        inScan: ui.scannedKeys.includes(ref.entryKey),
    }));
    const addedKeySet = new Set(addedList.map((x) => x.key));
    const newKeys = ui.scannedKeys.filter((k) => !addedKeySet.has(k));

    const renderItem = (entryKey, checked, extra = '') => `
        <label class="ref-item" style="cursor:pointer;">
            <input type="checkbox" class="ref-scan-cb" data-key="${h(entryKey)}" ${checked ? 'checked' : ''}>
            <span style="color:var(--ra-text);font-size:14px;font-weight:600;">${h(entryKey)}</span>
            ${extra}
        </label>`;

    container.innerHTML = `
        <div style="margin-bottom:8px;">
            <input type="text" class="ref-scan-filter" placeholder="🔍 Nhập từ khóa lọc mục..." value="${h(ui.refFilter || '')}" style="width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid #999;border-radius:4px;font-size:13px;">
        </div>
        <div class="ref-group ${ui.refAddedCollapsed ? 'collapsed' : ''}">
            <div class="ref-group-header" data-ref-group="added">
                <span class="fold-arrow">▼</span>
                <span>✅ Đã thêm vào tham khảo</span>
                <span class="ref-group-count">${addedList.length}</span>
            </div>
            <div class="ref-group-body">
                ${addedList.length > 0
                    ? addedList.map((x) => renderItem(x.key, true, x.inScan ? '' : '<span style="font-size:11px;color:#8B4513;background:var(--ra-amber-soft);border:1px solid #ffc107;border-radius:3px;padding:0 5px;margin-left:6px;">⚠ Quét không thấy</span>')).join('')
                    : '<div class="ref-group-empty">Chưa có mục nào được thêm</div>'}
            </div>
        </div>
        <div class="ref-group">
            <div class="ref-group-header" data-ref-group="new">
                <span class="fold-arrow">▼</span>
                <span>🆕 Chưa thêm (Kết quả quét)</span>
                <span class="ref-group-count new">${newKeys.length}</span>
            </div>
            <div class="ref-group-body">
                ${newKeys.length > 0
                    ? newKeys.map((k) => renderItem(k, false)).join('')
                    : '<div class="ref-group-empty">Toàn bộ mục quét được đều đã thêm vào kho tham khảo</div>'}
            </div>
        </div>`;

    const scanFilter = container.querySelector('.ref-scan-filter');
    if (scanFilter) {
        on(scanFilter, 'input', () => {
            ui.refFilter = scanFilter.value;
            applyRefFilter(container, scanFilter.value);
        });
        applyRefFilter(container, ui.refFilter);
    }
}

function applyRefFilter(container, text) {
    const kw = String(text || '').trim().toLowerCase();
    container.querySelectorAll('.ref-item').forEach((label) => {
        label.style.display = kw ? (label.textContent.toLowerCase().includes(kw) ? '' : 'none') : '';
    });
}

function applyPromptFilter(select, text) {
    const kw = String(text || '').trim().toLowerCase();
    select.querySelectorAll('option').forEach((opt) => {
        if (opt.value === '' || opt.selected) { opt.hidden = false; return; }
        opt.hidden = kw ? !opt.textContent.toLowerCase().includes(kw) : false;
    });
}

function wireRefPoolControls() {
    on($('ra_scan_refs_btn'), 'click', async () => {
        try {
            window.toastr?.info?.('🔍 Đang quét các mục sổ thế giới nhân vật...');
            ui.scannedKeys = await scanRefEntries();
            ui.scanMode = true;
            renderRefPool();
            window.toastr?.success?.(`✅ Quét hoàn tất, tổng ${ui.scannedKeys.length} từ khóa`);
        } catch (e) {
            window.toastr?.error?.(`Quét thất bại: ${e.message}`);
        }
    });

    on($('ra_refs_save'), 'click', async () => {
        try {
            if (ui.scanMode) {
                const checkedKeys = [...document.querySelectorAll('.ref-scan-cb:checked')]
                    .map((cb) => String(cb.dataset.key || '').trim())
                    .filter(Boolean);

                const usedVarNames = new Set();
                const oldByKey = new Map((ui.refs || []).map((ref) => [String(ref.entryKey || ''), ref]));

                const nextRefs = checkedKeys.map((entryKey) => {
                    const old = oldByKey.get(entryKey);
                    const varName = (old?.varName && /^[a-zA-Z][a-zA-Z0-9_]*$/.test(old.varName))
                        ? (usedVarNames.add(old.varName), old.varName)
                        : buildAutoVarName(entryKey, usedVarNames);
                    return {
                        entryKey,
                        varName,
                        label: (old?.label && String(old.label).trim()) ? String(old.label).trim() : entryKey,
                    };
                });

                ui.tasks = collectTasksFromUI();
                ui.refs = nextRefs;
                ui.scanMode = false;
                renderRefPool();
                renderTaskSlots();
            }
            await saveCurrentSchemeFromUI();
            config.flushCardPersistNow().catch(() => { /* Bên trong flush đã báo lỗi */ });
            window.toastr?.success?.(`✅ Đã lưu ${ui.refs.length} mục tham khảo (chỉ giữ các mục đã tick)`);
        } catch (e) {
            window.toastr?.error?.('Lưu thất bại: ' + e.message);
        }
    });
}

function collectTasksFromUI() {
    const tasks = [];
    document.querySelectorAll('.task-card[data-id]').forEach((card) => {
        const id = parseInt(card.dataset.id, 10);
        if (isNaN(id)) return;

        const useRefs = [...card.querySelectorAll(`.ref-cb[data-id="${id}"]:checked`)].map((cb) => cb.dataset.var);
        const useOutputs = [...card.querySelectorAll(`.output-cb[data-id="${id}"]:checked`)].map((cb) => cb.dataset.var);

        const insertPosition = parseInt(card.querySelector(`.task-position[data-id="${id}"]`)?.value, 10) || 0;
        const depth = parseInt(card.querySelector(`.task-depth[data-id="${id}"]`)?.value, 10) || 4;
        const order = parseInt(card.querySelector(`.task-order[data-id="${id}"]`)?.value, 10) || 100;

        const cyclePosRaw = (card.querySelector(`.task-floor[data-id="${id}"]`)?.value || '')
            .split(',').map((s) => parseInt(s.trim(), 10)).filter((n) => !isNaN(n) && n > 0);
        const firstPos = cyclePosRaw.length > 0 ? cyclePosRaw[0] : 0;

        tasks.push(config.normalizeTask({
            id,
            enabled: !!card.querySelector(`.task-enabled[data-id="${id}"]`)?.checked,
            displayName: card.querySelector(`.task-name[data-id="${id}"]`)?.value || '',
            cyclePositions: cyclePosRaw,
            cyclePosition: firstPos,
            triggerFloor: firstPos,
            promptKey: card.querySelector(`.task-prompt-select[data-id="${id}"]`)?.value || '',
            outputKey: card.querySelector(`.task-output[data-id="${id}"]`)?.value || '',
            extraKeys: card.querySelector(`.task-extrakeys[data-id="${id}"]`)?.value || '',
            outputVarName: `task_${id}_Output`,
            outputConstant: !!card.querySelector(`.task-const[data-id="${id}"]`)?.checked,
            outputDisable: card.querySelector(`.task-hide[data-id="${id}"]`)?.checked ? 1 : 0,
            selective: !!card.querySelector(`.task-sel[data-id="${id}"]`)?.checked,
            selectiveKeysEnabled: !!card.querySelector(`.task-selkeys-enabled[data-id="${id}"]`)?.checked,
            selectiveKeys: (card.querySelector(`.task-selkeys-enabled[data-id="${id}"]`)?.checked
                ? (card.querySelector(`.task-selkeys-input[data-id="${id}"]`)?.value || '').split(',').map((s) => s.trim()).filter(Boolean)
                : []),
            keywordScanEnabled: !!card.querySelector(`.task-keyword-scan-enabled[data-id="${id}"]`)?.checked,
            keywordScanKeywords: [...card.querySelectorAll(`.task-keyword-scan-input[data-id="${id}"]`)].map((input) => input.value.trim()).filter(Boolean),
            manualOnly: !!card.querySelector(`.task-manual-only[data-id="${id}"]`)?.checked,
            readChatVars: !!card.querySelector(`.task-read-chat-vars[data-id="${id}"]`)?.checked,
            readTagMode: card.querySelector(`.task-readtag-mode[data-id="${id}"]`)?.value || '',
            readTags: (card.querySelector(`.task-readtags[data-id="${id}"]`)?.value || '').split(',').map((s) => s.trim()).filter(Boolean),
            noRecursion: !!card.querySelector(`.task-no-recursion[data-id="${id}"]`)?.checked,
            position: insertPosition,
            depth,
            order,
            useReferences: useRefs,
            useOutputs: useOutputs,
        }));
    });

    // Các trường chế độ đạo diễn (độ ưu tiên / mô tả ngắn chỉnh ở trang đạo diễn, thẻ tác vụ không render) gộp từ ui.tasks để không mất khi dựng lại đối tượng tác vụ
    for (const t of tasks) {
        const prev = (ui.tasks || []).find((pt) => pt.id === t.id);
        if (prev) {
            t.directorPriority = Number.isFinite(Number(prev.directorPriority)) ? Math.round(Number(prev.directorPriority)) : 0;
            t.directorSummary = String(prev.directorSummary || '');
        }
    }

    const refKeyByVar = new Map((ui.refs || []).map((r) => [String(r.varName || ''), String(r.entryKey || '').trim()]));
    const outputKeyByVar = new Map(tasks.map((t) => [String(t.outputVarName || `task_${t.id}_Output`), String(t.outputKey || '').trim()]));

    for (const t of tasks) {
        const selectedRefKeys = (Array.isArray(t.useReferences) ? t.useReferences : [])
            .map((varName) => refKeyByVar.get(String(varName || '')) || '')
            .filter(Boolean);
        const selfOutputVar = String(t.outputVarName || `task_${t.id}_Output`);
        t.useOutputs = (Array.isArray(t.useOutputs) ? t.useOutputs : []).filter((varName) => {
            if (String(varName || '') === selfOutputVar) return true;
            const outKey = outputKeyByVar.get(String(varName || ''));
            if (!outKey) return true;
            return !selectedRefKeys.some((refKey) => isKeywordSimilar(refKey, outKey));
        });
    }
    return tasks;
}

function renderKeywordScanRows(task) {
    const keywords = Array.isArray(task.keywordScanKeywords) ? task.keywordScanKeywords.map(String) : [];
    if (keywords.length === 0) {
        return '<div style="font-size:12px;color:var(--ra-text-2);padding:6px 0;">Chưa điền từ khóa: đến chu kỳ mặc định gửi phân tích</div>';
    }
    return keywords.map((keyword, idx) => `
        <div style="display:flex;gap:8px;align-items:center;margin-bottom:6px;">
            <input class="task-keyword-scan-input w250" data-id="${task.id}" value="${h(keyword)}" placeholder="Nhập từ khóa chính văn">
            <button type="button" class="btn outline small task-keyword-remove" data-id="${task.id}" data-index="${idx}">Xóa</button>
        </div>
    `).join('');
}

function renderTaskSlots() {
    const container = $('ra_task_slots');
    if (!container) return;

    if (ui.tasks.length === 0) {
        container.innerHTML = '<div class="empty-tasks">Chưa có tác vụ, nhấn nút "Thêm tác vụ mới" bên dưới để tạo</div>';
        return;
    }

    const promptOptions = promptSelectableKeys(ui.scannedKeys || []);
    const promptOptionSet = new Set(promptOptions.map((k) => String(k)));
    const refNormSet = new Set((ui.refs || []).map((ref) => normalizeKeyword(ref?.entryKey || '')).filter(Boolean));

    container.innerHTML = ui.tasks.map((task) => {
        const positions = activePositionsOf(task);
        const positionsStr = positions.join(',') || '';
        const currentPrompt = String(task.promptKey || '').trim();
        const currentAllowed = !!currentPrompt && !refNormSet.has(normalizeKeyword(currentPrompt));
        let promptOptionsHtml = '<option value="">Vui lòng chọn từ khóa (quét trước)</option>';
        if (currentAllowed && !promptOptionSet.has(currentPrompt)) {
            promptOptionsHtml += `<option value="${h(currentPrompt)}" selected>${h(currentPrompt)} (Hiện tại)</option>`;
        }
        promptOptionsHtml += promptOptions.map((k) => `<option value="${h(k)}" ${currentPrompt === k ? 'selected' : ''}>${h(k)}</option>`).join('');

        return `
        <div class="task-card ${task.enabled ? '' : 'disabled'} ${ui.expandedTasks.has(task.id) ? '' : 'collapsed'}" data-id="${task.id}">
            <div class="task-card-header">
                <button type="button" class="task-toggle-btn" data-id="${task.id}" title="Mở rộng/thu gọn cấu hình chi tiết của tác vụ này">${ui.expandedTasks.has(task.id) ? '▾' : '▸'} Cấu hình</button>
                <label class="inline"><input type="checkbox" class="task-enabled" data-id="${task.id}" ${task.enabled ? 'checked' : ''}> Bật</label>
                <span class="task-card-title">#${task.id}</span>
                <input class="task-name w120" data-id="${task.id}" value="${h(task.displayName || '')}" placeholder="Tên tác vụ">
                <label class="inline" title="Kích hoạt ở phản hồi AI thứ mấy trong chu kỳ (hỗ trợ nhiều vị trí, cách nhau bằng dấu phẩy, VD: 5,10,15)">Vị trí chu kỳ<input class="task-floor w120" data-id="${task.id}" value="${h(positionsStr)}" placeholder="5,10,15"></label>
                <button type="button" class="task-delete-btn" data-id="${task.id}">✕ Xóa</button>
            </div>
            <div class="task-card-body">
                <div class="form-row">
                    <span class="form-label">Mục lời nhắc</span>
                    <span class="form-value" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                        <input type="text" class="task-prompt-filter w250" data-id="${task.id}" value="${h(ui.taskPromptFilters[task.id] || '')}" placeholder="🔍 Nhập để lọc mục...">
                        <select class="task-prompt-select w250" data-id="${task.id}">${promptOptionsHtml}</select>
                        <button type="button" class="btn outline small task-scan-prompt" data-id="${task.id}">🔍 Quét từ khóa</button>
                    </span>
                </div>
                <div class="form-row">
                    <span class="form-label">Mục đầu ra</span>
                    <input class="task-output w250" data-id="${task.id}" value="${h(task.outputKey || '')}" placeholder="Từ khóa sổ thế giới">
                </div>
                <div class="tip" style="margin-top:0;padding:6px 8px;font-size:11px;">
                    Đây là tên mục sổ thế giới trò chuyện dùng để ghi kết quả phân tích, không đặt trùng với "Mục lời nhắc".
                </div>
                <div class="form-row" style="background:var(--ra-green-soft);padding:8px 10px;border-radius:3px;">
                    <span class="form-label">📤 Biến đầu ra</span>
                    <code style="font-size:14px;font-weight:700;color:#1E4B8E;">{{task_${task.id}_Output}}</code>
                    <span style="font-size:12px;color:var(--ra-text-2);margin-left:8px;">← Các tác vụ khác có thể dùng biến này để tham chiếu đầu ra tác vụ này</span>
                </div>
                <div class="form-row">
                    <span class="form-label">Từ khóa phụ thêm</span>
                    <input class="task-extrakeys w250" data-id="${task.id}" value="${h(task.extraKeys || '')}" placeholder="Tên nhân vật..., cách nhau bằng dấu phẩy">
                </div>
                <div class="form-row">
                    <span class="form-label">Lọc thẻ</span>
                    <span class="form-value" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                        <select class="task-readtag-mode w150" data-id="${task.id}" title="Cách xử lý thẻ chính văn khi đọc">
                            <option value="">Không lọc (Nguyên văn)</option>
                            <option value="include" ${task.readTagMode === 'include' ? 'selected' : ''}>Chỉ đọc thẻ liệt kê (giải bọc nội dung)</option>
                            <option value="exclude" ${task.readTagMode === 'exclude' ? 'selected' : ''}>Bóc bỏ thẻ liệt kê</option>
                        </select>
                        <input class="task-readtags w250" data-id="${task.id}" value="${h((task.readTags || []).join(','))}" placeholder="Tên thẻ, cách nhau bằng dấu phẩy, VD: maintext">
                    </span>
                </div>
                <div class="form-row">
                    <span class="form-label">Cách kích hoạt</span>
                    <span class="form-value" style="display:flex;flex-direction:column;gap:8px;align-items:flex-start;">
                        <label class="inline"><input type="checkbox" class="task-manual-only" data-id="${task.id}" ${task.manualOnly ? 'checked' : ''}> Chỉ kích hoạt thủ công (tách khỏi chu kỳ và lập lịch đạo diễn, chỉ giữ chạy thủ công qua lệnh/frontend và quét từ khóa)</label>
                        <span style="font-size:11px;color:var(--ra-text-2);">Phù hợp tác vụ liên kết frontend (dò địch / cửa hàng / hợp đồng...): chỉ chạy khi mở giao diện hoặc bấm nút, AI không tự chạy</span>
                    </span>
                </div>
                <div class="form-row">
                    <span class="form-label">Quét chính văn</span>
                    <span class="form-value" style="display:flex;flex-direction:column;gap:8px;align-items:flex-start;">
                        <label class="inline"><input type="checkbox" class="task-keyword-scan-enabled" data-id="${task.id}" ${task.keywordScanEnabled ? 'checked' : ''}> Dùng cơ chế quét từ khóa</label>
                        <div class="task-keyword-scan-wrap ${task.keywordScanEnabled ? '' : 'hidden'}" data-id="${task.id}" style="width:100%;">
                            <div class="task-keyword-scan-list" data-id="${task.id}">${renderKeywordScanRows(task)}</div>
                            <button type="button" class="btn outline small task-keyword-add" data-id="${task.id}">Thêm từ khóa</button>
                            <div class="tip" style="margin-top:6px;padding:6px 8px;font-size:11px;">
                                Khi tick sẽ quét chính văn trước khi gửi API; không điền từ khóa thì đến chu kỳ vẫn phân tích như thường; điền nhiều từ khóa thì trúng bất kỳ từ nào mới gửi.
                            </div>
                        </div>
                    </span>
                </div>
                <div class="form-row">
                    <span class="form-label">Đọc biến</span>
                    <span class="form-value" style="display:flex;flex-direction:column;gap:6px;align-items:flex-start;">
                        <label class="inline"><input type="checkbox" class="task-read-chat-vars" data-id="${task.id}" ${task.readChatVars ? 'checked' : ''}> Đọc biến mới nhất</label>
                        <span class="tip" style="padding:4px 8px;font-size:11px;">Khi tick, lúc phân tích sẽ chèn giá trị mới nhất hiện tại của biến trò chuyện (gồm biến toàn cục) vào lời nhắc làm tư liệu; chỉ đọc bản thân biến, không đọc lịch sử biến.</span>
                    </span>
                </div>
                <div class="form-row">
                    <span class="form-label">Thuộc tính đầu ra</span>
                    <span class="form-value" style="display:flex;gap:12px;flex-wrap:wrap;">
                        <label class="inline"><input type="checkbox" class="task-const output-mode-radio" data-id="${task.id}" data-group="task_${task.id}" ${task.outputConstant ? 'checked' : ''}> 🔵 Đèn xanh dương</label>
                        <label class="inline"><input type="checkbox" class="task-sel output-mode-radio" data-id="${task.id}" data-group="task_${task.id}" ${task.selective ? 'checked' : ''}> 🟢 Đèn xanh lá</label>
                        <label class="inline"><input type="checkbox" class="task-hide output-mode-radio" data-id="${task.id}" data-group="task_${task.id}" ${task.outputDisable ? 'checked' : ''}> ⚫ Tắt mục</label>
                        <span style="border-left:1px solid #999;padding-left:12px;margin-left:4px;">
                            <label class="inline"><input type="checkbox" class="task-no-recursion" data-id="${task.id}" ${task.noRecursion ? 'checked' : ''}> 🚫 Không đệ quy</label>
                        </span>
                    </span>
                </div>
                <div class="tip" style="margin-top:4px;margin-bottom:8px;padding:6px 8px;font-size:11px;">
                    🔵 Đèn xanh dương = luôn kích hoạt | 🟢 Đèn xanh lá = kích hoạt theo từ khóa | ⚫ Tắt mục = không chèn vào truyện | 🚫 Không đệ quy = cấm kích hoạt đệ quy
                </div>
                <div class="form-row">
                    <span class="form-label">Từ khóa lọc</span>
                    <span class="form-value" style="display:flex;flex-direction:column;gap:6px;align-items:flex-start;">
                        <label class="inline"><input type="checkbox" class="task-selkeys-enabled" data-id="${task.id}" ${task.selectiveKeysEnabled ? 'checked' : ''}> Dùng từ khóa lọc tùy chọn</label>
                        <input class="task-selkeys-input w250" data-id="${task.id}" value="${h((Array.isArray(task.selectiveKeys) ? task.selectiveKeys : []).join(', '))}" placeholder="Cách nhau bằng dấu phẩy, VD: nsfw" ${task.selectiveKeysEnabled ? '' : 'hidden'}>
                        <span class="tip" style="padding:4px 8px;font-size:11px;">Chỉ có hiệu lực với mục đầu ra 🟢 Đèn xanh lá: khi tick và điền nội dung, mục cần trúng đồng thời "từ khóa chính + từ khóa lọc" mới kích hoạt; không tick thì mục đầu ra tuyệt đối không mang từ khóa lọc nào (tàn dư lịch sử sẽ được tự động dọn).</span>
                    </span>
                </div>
                <div class="form-row">
                    <span class="form-label">📍 Vị trí chèn</span>
                    <span class="form-value" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                        <select class="task-position w150" data-id="${task.id}">
                            <option value="0" ${(task.position ?? 0) === 0 ? 'selected' : ''}>Trước thiết lập nhân vật</option>
                            <option value="1" ${task.position === 1 ? 'selected' : ''}>Sau thiết lập nhân vật</option>
                            <option value="4" ${task.position === 4 ? 'selected' : ''}>Định vị độ sâu @D</option>
                        </select>
                        <span class="task-depth-wrap ${task.position === 4 ? '' : 'hidden'}" data-id="${task.id}">
                            <label class="inline">Độ sâu<input class="task-depth w100" data-id="${task.id}" type="number" min="0" max="999" value="${task.depth ?? 4}" placeholder="4"></label>
                        </span>
                        <label class="inline">Thứ tự<input class="task-order w100" data-id="${task.id}" type="number" min="0" max="9999" value="${task.order ?? 100}" placeholder="100"></label>
                    </span>
                </div>
                <div class="form-row">
                    <span class="form-label">Tham chiếu kho tham khảo</span>
                    <div class="checkbox-group task-refs" data-id="${task.id}"></div>
                </div>
                <div class="form-row">
                    <span class="form-label">Tham chiếu đầu ra tác vụ</span>
                    <div class="checkbox-group task-outputs" data-id="${task.id}"></div>
                </div>
            </div>
        </div>`;
    }).join('');

    container.querySelectorAll('.task-enabled').forEach((cb) => {
        on(cb, 'change', () => {
            const id = parseInt(cb.dataset.id, 10);
            const card = container.querySelector(`.task-card[data-id="${id}"]`);
            if (card) card.classList.toggle('disabled', !cb.checked);
            renderCycleInfo();
        });
    });

    container.querySelectorAll('.task-delete-btn').forEach((btn) => {
        on(btn, 'click', () => {
            const id = parseInt(btn.dataset.id, 10);
            const idx = ui.tasks.findIndex((t) => t.id === id);
            if (idx >= 0) {
                const name = ui.tasks[idx].displayName || `Tác vụ #${id}`;
                if (window.confirm(`Xác nhận xóa "${name}"?`)) {
                    ui.tasks = collectTasksFromUI();
                    const delIdx = ui.tasks.findIndex((t) => t.id === id);
                    if (delIdx >= 0) ui.tasks.splice(delIdx, 1);
                    renderTaskSlots();
                    renderCycleInfo();
                    window.toastr?.info?.(`Đã xóa ${name}`);
                }
            }
        });
    });

    container.querySelectorAll('.task-scan-prompt').forEach((btn) => {
        on(btn, 'click', async () => {
            const id = parseInt(btn.dataset.id, 10);
            if (isNaN(id)) return;
            const sel = container.querySelector(`.task-prompt-select[data-id="${id}"]`);
            if (!sel) return;
            try {
                const oldText = btn.textContent;
                btn.disabled = true;
                btn.textContent = 'Đang quét...';
                const keys = await ensureScannedKeys();
                const availableKeys = promptSelectableKeys(keys);
                const task = ui.tasks.find((t) => t.id === id);
                const current = String(task?.promptKey || sel.value || '').trim();
                sel.innerHTML = '<option value="">Vui lòng chọn từ khóa...</option>' + availableKeys.map((k) => `<option value="${h(k)}">${h(k)}</option>`).join('');
                sel.value = (current && availableKeys.includes(current)) ? current : '';
                sel.disabled = availableKeys.length === 0;
                btn.textContent = oldText;
            } catch (e) {
                window.toastr?.error?.(`Quét thất bại: ${e.message}`);
                btn.textContent = '🔍 Quét từ khóa';
            } finally {
                btn.disabled = false;
            }
        });
    });

    container.querySelectorAll('.task-floor').forEach((input) => {
        on(input, 'input', renderCycleInfo);
    });
    container.querySelectorAll('.task-name').forEach((input) => {
        on(input, 'input', renderCycleInfo);
    });
    container.querySelectorAll('.task-position').forEach((sel) => {
        on(sel, 'change', () => {
            const depthWrap = container.querySelector(`.task-depth-wrap[data-id="${sel.dataset.id}"]`);
            if (depthWrap) depthWrap.classList.toggle('hidden', sel.value !== '4');
        });
    });
    container.querySelectorAll('.output-mode-radio').forEach((cb) => {
        on(cb, 'change', () => {
            if (!cb.checked) return;
            const group = cb.dataset.group;
            if (!group) return;
            container.querySelectorAll(`.output-mode-radio[data-group="${group}"]`).forEach((other) => {
                if (other !== cb) other.checked = false;
            });
        });
    });
    container.querySelectorAll('.task-selkeys-enabled').forEach((cb) => {
        on(cb, 'change', () => {
            const input = container.querySelector(`.task-selkeys-input[data-id="${cb.dataset.id}"]`);
            if (input) input.hidden = !cb.checked;
        });
    });
    container.querySelectorAll('.task-keyword-scan-enabled').forEach((cb) => {
        on(cb, 'change', () => {
            const id = parseInt(cb.dataset.id, 10);
            const task = ui.tasks.find((t) => t.id === id);
            if (task) task.keywordScanEnabled = cb.checked;
            const wrap = container.querySelector(`.task-keyword-scan-wrap[data-id="${id}"]`);
            if (wrap) wrap.classList.toggle('hidden', !cb.checked);
        });
    });
    container.querySelectorAll('.task-keyword-add').forEach((btn) => {
        on(btn, 'click', () => {
            const id = parseInt(btn.dataset.id, 10);
            ui.tasks = collectTasksFromUI();
            const task = ui.tasks.find((t) => t.id === id);
            if (!task) return;
            task.keywordScanEnabled = true;
            task.keywordScanKeywords = [...(task.keywordScanKeywords || []).map(String), ''];
            renderTaskSlots();
        });
    });
    container.querySelectorAll('.task-keyword-remove').forEach((btn) => {
        on(btn, 'click', () => {
            const id = parseInt(btn.dataset.id, 10);
            const index = parseInt(btn.dataset.index, 10);
            ui.tasks = collectTasksFromUI();
            const task = ui.tasks.find((t) => t.id === id);
            if (!task || isNaN(index)) return;
            task.keywordScanKeywords = (task.keywordScanKeywords || []).filter((_, i) => i !== index);
            renderTaskSlots();
        });
    });
    container.querySelectorAll('.task-keyword-scan-input').forEach((input) => {
        on(input, 'input', () => {
            const id = parseInt(input.dataset.id, 10);
            const task = ui.tasks.find((t) => t.id === id);
            if (!task) return;
            task.keywordScanKeywords = [...container.querySelectorAll(`.task-keyword-scan-input[data-id="${id}"]`)].map((el) => el.value);
        });
    });

    container.querySelectorAll('.task-prompt-filter').forEach((input) => {
        const id = parseInt(input.dataset.id, 10);
        on(input, 'input', () => {
            ui.taskPromptFilters[id] = input.value;
            const select = container.querySelector(`.task-prompt-select[data-id="${id}"]`);
            if (select) applyPromptFilter(select, input.value);
        });
        const select = container.querySelector(`.task-prompt-select[data-id="${id}"]`);
        if (select) applyPromptFilter(select, ui.taskPromptFilters[id] || '');
    });

    updateRefCheckboxes();
}

/**
 * Mục tham khảo tích hợp sẵn hiện có thể tick: nếu kho tham khảo có mục cùng từ khóa thì mục tích hợp sẵn sẽ bị che khuất (ẩn),
 * lúc này tick "Kho ràng buộc" là tick mục tác giả tự thêm vào kho; phía engine luôn ưu tiên sổ thế giới,
 * bất kể trạng thái bảng thế nào đều phân giải đúng (sổ thế giới có mục cùng tên thì dùng mục người dùng, không đọc được mới dùng nội dung tích hợp sẵn).
 * Lưu ý: chỉ xét mục đã thêm vào kho tham khảo — mục cùng từ khóa quét thấy nhưng chưa thêm vào kho không che khuất
 * (đó không phải "mục tham khảo đã tạo", nếu ẩn sẽ làm mất ô tick mặc định).
 */
function activeBuiltinRefs() {
    const candidates = (ui.refs || []).map((r) => r.entryKey);
    return BUILTIN_REFERENCES.filter((b) => !findShadowingKey(b, candidates));
}

function updateRefCheckboxes() {
    const activeBuiltins = activeBuiltinRefs();
    document.querySelectorAll('.task-refs').forEach((el) => {
        const id = parseInt(el.dataset.id, 10);
        const task = ui.tasks.find((t) => t.id === id);
        const used = task?.useReferences || [];
        const items = [
            ...ui.refs.map((ref) => {
                const checked = used.includes(ref.varName) ? 'checked' : '';
                return `<label><input type="checkbox" class="ref-cb" data-id="${id}" data-var="${h(ref.varName)}" ${checked}> ${h(ref.label || ref.varName)}</label>`;
            }),
            ...activeBuiltins.map((b) => {
                const checked = used.includes(b.varName) ? 'checked' : '';
                return `<label title="Nội dung Kho ràng buộc tích hợp sẵn của plugin (tiêu chuẩn kiểm tra chống sáo ngữ). Nếu sổ thế giới có mục cùng tên thì mục này tự ẩn, khi phân tích sẽ dùng mục của bạn."><input type="checkbox" class="ref-cb" data-id="${id}" data-var="${h(b.varName)}" ${checked}> ${h(b.label)} (Tích hợp sẵn)</label>`;
            }),
        ];
        el.innerHTML = items.join('') || '<span style="color:var(--ra-text-2);font-size:13px;">Không có</span>';
    });

    const outputVars = ui.tasks.map((t) => ({ varName: t.outputVarName || `task_${t.id}_Output`, label: t.displayName || `Tác vụ #${t.id}`, id: t.id }));
    document.querySelectorAll('.task-outputs').forEach((el) => {
        const currentId = parseInt(el.dataset.id, 10);
        const task = ui.tasks.find((t) => t.id === currentId);
        const used = task?.useOutputs || [];
        el.innerHTML = outputVars.map((o) => {
            const isSelf = o.id === currentId;
            const checked = used.includes(o.varName) ? 'checked' : '';
            const label = isSelf ? `${h(o.label)} (Kết quả lần trước)` : h(o.label);
            const style = isSelf ? 'background:var(--ra-green-soft);border-color:#4caf50;' : '';
            return `<label style="${style}"><input type="checkbox" class="output-cb" data-id="${currentId}" data-var="${h(o.varName)}" ${checked}> ${label}</label>`;
        }).join('') || '<span style="color:var(--ra-text-2);font-size:13px;">Không có</span>';
    });
}

function renderCycleInfo() {
    const lengthBadge = $('ra_cycle_length_badge');
    const counterBadge = $('ra_cycle_counter_badge');
    const timeline = $('ra_cycle_timeline');
    const taskList = $('ra_cycle_task_list');
    if (!lengthBadge || !timeline || !taskList) return;

    const c = ctx();
    const currentCounter = c ? countAiReplies(c.chat) : 0;

    // Chế độ đạo diễn: dòng thời gian theo sát kế hoạch đạo diễn (tầng tuyệt đối), không đọc vị trí chu kỳ tĩnh nữa
    const ds = engine.getEngineState()?.director;
    if (ds?.enabled) {
        renderDirectorCycle(ds, { lengthBadge, counterBadge, timeline, taskList, currentCounter });
        return;
    }

    const tasksFromUI = [];
    document.querySelectorAll('.task-card[data-id]').forEach((card) => {
        const taskId = parseInt(card.dataset.id, 10);
        if (isNaN(taskId)) return;
        const enabled = !!card.querySelector(`.task-enabled[data-id="${taskId}"]`)?.checked;
        const name = card.querySelector(`.task-name[data-id="${taskId}"]`)?.value || `Tác vụ #${taskId}`;
        const positionsRaw = (card.querySelector(`.task-floor[data-id="${taskId}"]`)?.value || '')
            .split(',').map((s) => parseInt(s.trim(), 10)).filter((n) => !isNaN(n) && n > 0);
        if (enabled && positionsRaw.length > 0) {
            tasksFromUI.push({ id: taskId, name, positions: positionsRaw });
        }
    });

    if (tasksFromUI.length === 0) {
        lengthBadge.textContent = 'Độ dài chu kỳ: Chưa cấu hình tác vụ';
        counterBadge.textContent = `AI trả lời: ${currentCounter}`;
        timeline.innerHTML = `
            <div class="cycle-track"><div class="cycle-axis"></div></div>
            <div style="text-align:center;padding:16px;color:var(--ra-text-2);position:relative;z-index:1;">Vui lòng thêm tác vụ phân tích</div>`;
        taskList.innerHTML = '';
        return;
    }

    let maxPosition = 0;
    for (const task of tasksFromUI) {
        const taskMax = Math.max(...task.positions);
        if (taskMax > maxPosition) maxPosition = taskMax;
    }
    const currentPosition = maxPosition > 0 ? ((currentCounter % maxPosition) || maxPosition) : 0;

    lengthBadge.textContent = `Độ dài chu kỳ: ${maxPosition} lần AI trả lời`;
    counterBadge.textContent = `AI trả lời: ${currentCounter} (Vị trí ${currentPosition})`;
    counterBadge.title = 'Số tầng phản hồi AI hiện tại (tính trực tiếp từ lịch sử chat, không cần đặt lại)';

    const allEvents = tasksFromUI
        .map((task) => ({
            position: Math.min(...task.positions),
            positionsDisplay: task.positions.join(','),
            name: task.name,
            allPositions: task.positions,
        }))
        .sort((a, b) => a.position - b.position);

    let prevLeftPercent = -100;
    allEvents.forEach((event) => {
        const leftPercent = 10 + (event.position / maxPosition) * 80;
        const gap = leftPercent - prevLeftPercent;
        if (gap >= 20) event._level = 'l1';
        else if (gap >= 11) event._level = 'l2';
        else event._level = 'l3';
        prevLeftPercent = leftPercent;
    });
    for (let i = 1; i < allEvents.length; i++) {
        if (allEvents[i]._level === 'l3' && allEvents[i - 1]._level === 'l3' && i % 2 === 0) {
            allEvents[i]._level = 'l2';
        }
    }

    let trackHtml = '<div class="cycle-track"><div class="cycle-axis"></div>';
    allEvents.forEach((event) => {
        const leftPercent = 10 + (event.position / maxPosition) * 80;
        trackHtml += `
            <div class="cycle-marker ${event._level || 'l1'}" style="left:${leftPercent}%;">
                <span class="marker-line task"></span>
                <span class="marker-dot task"></span>
                <span class="marker-floor">Vị trí ${event.positionsDisplay}</span>
                <span class="marker-label">${h(event.name)}</span>
            </div>`;
    });
    trackHtml += `
        <div class="cycle-marker l1" style="left:96%;opacity:0.65;">
            <span class="marker-line" style="background:#8a8a8a;box-shadow:none;"></span>
            <span class="marker-dot end"></span>
            <span class="marker-floor">Hết chu kỳ</span>
            <span class="marker-label" style="font-size:10px;color:var(--ra-text-2);">🔁 Về vị trí 1</span>
        </div>`;
    trackHtml += '</div>';
    timeline.innerHTML = trackHtml;

    let listHtml = '<div style="font-size:12px;font-weight:600;color:var(--ra-text-2);margin-bottom:8px;">📋 Thứ tự thực thi tác vụ (theo vị trí chu kỳ):</div>';
    allEvents.forEach((event, i) => {
        const isCurrent = event.allPositions.includes(currentPosition);
        listHtml += `
            <div class="cycle-task-item" style="${isCurrent ? 'background:var(--ra-blue-soft);border-color:#2196f3;' : ''}">
                <span class="floor-badge" style="${isCurrent ? 'box-shadow:0 0 0 2px #2196f3;' : ''}">Vị trí ${event.positionsDisplay}</span>
                <span class="task-name">${i + 1}. ${h(event.name)}${isCurrent ? ' 👈 Hiện tại' : ''}</span>
                <span class="output-var">{{task_${event.id}_Output}}</span>
            </div>`;
    });
    listHtml += `
        <div class="cycle-task-item" style="background:var(--ra-surface-2);border-style:dashed;">
            <span class="floor-badge" style="background:#666;">Sau vị trí ${maxPosition}</span>
            <span class="task-name" style="color:var(--ra-text-2);">🔄 Bắt đầu chu kỳ mới, quay về vị trí 1</span>
            <span class="output-var" style="color:var(--ra-text-2);">Vòng lặp chu kỳ</span>
        </div>`;
    taskList.innerHTML = listHtml;
}

/** Dựng biểu đồ kế hoạch đạo diễn (dùng chung cho dòng thời gian tác giả và lịch trình tác vụ người chơi): 🎬 Điểm bắt đầu → Điểm tác vụ (đã kích hoạt ✅) → ▶ Hiện tại → 🎬 Đạo diễn kế tiếp */
function buildDirectorCycleParts(ds, currentCounter) {
    const anchor = ds.anchor || 0;
    const nextFloor = ds.nextDirectorFloor || (anchor + ds.cycleLength);
    const span = Math.max(1, nextFloor - anchor);
    const nameOf = (taskId) => {
        const t = ui.tasks.find((x) => x.id === taskId);
        return t ? (t.displayName || `Tác vụ #${t.id}`) : `Tác vụ #${taskId}`;
    };
    const badge = ds.aggressive ? `Khoảng cách đạo diễn: do đạo diễn tự quyết (lượt kế tầng ${nextFloor})` : `Độ dài chu kỳ: ${ds.cycleLength} lần AI trả lời`;
    const counter = `AI trả lời: ${currentCounter} (Độ lệch ${ds.offset})`;

    if (!ds.planReady) {
        return { waiting: true, waitNote: `Đang chờ đạo diễn lập lịch (lượt kế: tầng ${nextFloor})`, badge, counter };
    }

    const events = (ds.planAssignments || [])
        .map((a) => ({ floor: a.floor, taskId: a.taskId, name: nameOf(a.taskId) }))
        .sort((a, b) => a.floor - b.floor);

    // So le tầng nhãn (cùng quy tắc với dòng thời gian tĩnh)
    let prevLeft = -100;
    events.forEach((ev) => {
        const left = 10 + ((ev.floor - anchor) / span) * 80;
        const gap = left - prevLeft;
        ev._level = gap >= 20 ? 'l1' : gap >= 11 ? 'l2' : 'l3';
        prevLeft = left;
    });
    for (let i = 1; i < events.length; i++) {
        if (events[i]._level === 'l3' && events[i - 1]._level === 'l3' && i % 2 === 0) events[i]._level = 'l2';
    }

    let trackHtml = '<div class="cycle-track"><div class="cycle-axis"></div>';
    trackHtml += `
        <div class="cycle-marker l1" style="left:10%;">
            <span class="marker-line" style="background:#C41E3A;"></span>
            <span class="marker-dot director"></span>
            <span class="marker-floor">Tầng ${anchor}</span>
            <span class="marker-label" style="color:#C41E3A;font-weight:600;">🎬 Đạo diễn</span>
        </div>`;
    events.forEach((ev) => {
        const left = 10 + ((ev.floor - anchor) / span) * 80;
        const done = ev.floor <= currentCounter;
        trackHtml += `
            <div class="cycle-marker ${ev._level}" style="left:${left}%;${done ? 'opacity:0.75;' : ''}">
                <span class="marker-line task"></span>
                <span class="marker-dot task"></span>
                <span class="marker-floor">Tầng ${ev.floor}${done ? ' ✅' : ''}</span>
                <span class="marker-label">${h(ev.name)}</span>
            </div>`;
    });
    if (currentCounter > anchor && currentCounter < nextFloor) {
        const left = 10 + ((currentCounter - anchor) / span) * 80;
        trackHtml += `
        <div class="cycle-marker l1" style="left:${left}%;">
            <span class="marker-line" style="background:#2196f3;"></span>
            <span class="marker-dot" style="background:#2196f3;"></span>
            <span class="marker-floor" style="color:#2196f3;">Hiện tại</span>
            <span class="marker-label" style="font-size:10px;color:#2196f3;">▶ Tầng ${currentCounter}</span>
        </div>`;
    }
    trackHtml += `
        <div class="cycle-marker l1" style="left:96%;opacity:0.85;">
            <span class="marker-line" style="background:#C41E3A;box-shadow:none;"></span>
            <span class="marker-dot director"></span>
            <span class="marker-floor">Tầng ${nextFloor}</span>
            <span class="marker-label" style="font-size:10px;color:#C41E3A;">🎬 Đạo diễn kế${ds.aggressive ? ' (Đạo diễn tự quyết)' : ''}</span>
        </div>`;
    trackHtml += '</div>';

    let listHtml = `<div style="font-size:12px;font-weight:600;color:var(--ra-text-2);margin-bottom:8px;">📋 Kế hoạch đạo diễn (Lần đạo diễn thứ ${ds.runSeq}${ds.aggressive ? ' · Chủ động' : ''}, theo tầng):</div>`;
    events.forEach((ev, i) => {
        const done = ev.floor <= currentCounter;
        listHtml += `
            <div class="cycle-task-item" style="${done ? 'background:var(--ra-green-soft);' : ''}">
                <span class="floor-badge" style="${done ? 'background:#2C5530;' : ''}">Tầng ${ev.floor}</span>
                <span class="task-name">${i + 1}. ${h(ev.name)}${done ? ' ✅ Đã kích hoạt' : ''}</span>
                <span class="output-var">{{task_${ev.taskId}_Output}}</span>
            </div>`;
    });
    listHtml += `
        <div class="cycle-task-item" style="background:var(--ra-brand-soft);border-style:dashed;">
            <span class="floor-badge" style="background:#C41E3A;">Tầng ${nextFloor}</span>
            <span class="task-name" style="color:#C41E3A;">🎬 Đạo diễn kế${ds.aggressive ? ' (Khoảng cách do đạo diễn tự quyết)' : ` (Chu kỳ ${ds.cycleLength})`}</span>
            <span class="output-var" style="color:var(--ra-text-2);">Lập lịch đạo diễn</span>
        </div>`;

    return { waiting: false, badge, counter, track: trackHtml, list: listHtml };
}

/** Dòng thời gian chế độ đạo diễn (trang tác vụ bảng tác giả): huy hiệu + biểu đồ + danh sách tác vụ vẽ theo vùng */
function renderDirectorCycle(ds, els) {
    const { lengthBadge, counterBadge, timeline, taskList, currentCounter } = els;
    const parts = buildDirectorCycleParts(ds, currentCounter);
    lengthBadge.textContent = parts.badge;
    counterBadge.textContent = parts.counter;
    counterBadge.title = 'Số tầng phản hồi AI hiện tại; ở chế độ đạo diễn hiển thị theo "độ lệch kể từ lần đạo diễn gần nhất"';
    if (parts.waiting) {
        timeline.innerHTML = `
            <div class="cycle-track"><div class="cycle-axis"></div></div>
            <div style="text-align:center;padding:16px;color:var(--ra-text-2);position:relative;z-index:1;">${parts.waitNote}</div>`;
        taskList.innerHTML = '<div style="font-size:12px;color:var(--ra-text-2);padding:8px;">Đạo diễn chưa tạo kế hoạch lần này — có thể chạy lập lịch thủ công một lần ở trang đạo diễn</div>';
        return;
    }
    timeline.innerHTML = parts.track;
    taskList.innerHTML = parts.list;
}

async function saveCurrentSchemeFromUI() {
    const { data } = config.resolveConfig();
    const presets = data.presets;
    const idx = presets.findIndex((p) => p.id === ui.editingPresetId);
    if (idx < 0) return;

    const schemeName = $('ra_scheme_name_input')?.value.trim() || presets[idx].name || 'Chưa đặt tên';
    presets[idx] = {
        ...presets[idx],
        name: schemeName,
        referencePool: ui.refs,
        tasks: collectTasksFromUI(),
        nextTaskId: ui.nextTaskId,
        director: config.normalizePreset({ director: collectDirectorFromUI() }).director,
    };
    config.saveConfigData(data);
}

function loadSchemeToUI(presetId) {
    const { data } = config.resolveConfig();
    const preset = data.presets.find((p) => p.id === presetId);
    if (!preset) return;

    ui.editingPresetId = preset.id;
    $('ra_scheme_name_input').value = preset.name || 'Chưa đặt tên';

    const activateBtn = $('ra_scheme_activate_btn');
    if (activateBtn) {
        const isActive = preset.id === data.activePresetId;
        activateBtn.textContent = isActive ? '✅ Đã kích hoạt' : '🎯 Kích hoạt';
        activateBtn.disabled = isActive;
    }
    const deleteBtn = $('ra_scheme_delete_btn');
    if (deleteBtn) deleteBtn.disabled = data.presets.length <= 1;

    ui.refs = preset.referencePool ? [...preset.referencePool] : [];
    renderRefPool();

    ui.tasks = preset.tasks ? preset.tasks.map((t) => ({ ...t })) : [];
    ui.nextTaskId = preset.nextTaskId || (ui.tasks.length > 0 ? Math.max(...ui.tasks.map((t) => t.id || 0)) + 1 : 1);
    ui.director = preset.director ? config.normalizePreset({ director: preset.director }).director : config.normalizePreset({}).director;
    renderTaskSlots();
    renderCycleInfo();
    if (ui.directorViewActive) renderDirectorView();
}

// ---------- Giao diện chế độ đạo diễn ----------

function renderDirectorRefs(dir) {
    const refs = ui.refs || [];
    if (refs.length === 0) {
        return '<span style="color:var(--ra-text-2);font-size:13px;">Kho mục tham khảo đang trống — hãy quét và thêm mục ở trang "Kho mục tham khảo" trước, rồi quay lại đây tick chọn cho đạo diễn đọc.</span>';
    }
    const selected = new Set(dir.useReferences || []);
    return refs.map((ref) => `
        <label><input type="checkbox" class="director-ref-cb" data-var="${h(ref.varName)}" ${selected.has(ref.varName) ? 'checked' : ''}> ${h(ref.label || ref.entryKey)}</label>
    `).join('');
}

function renderDirectorTasks(tasks) {
    return tasks.map((t) => `
        <div class="director-task-row" style="display:flex;gap:8px;align-items:center;margin-bottom:8px;flex-wrap:wrap;">
            <span style="min-width:110px;font-weight:600;font-size:13px;">#${t.id} ${h(t.displayName || '')}</span>
            <label style="font-size:12px;color:var(--ra-text-2);display:flex;align-items:center;gap:4px;">Ưu tiên
                <input type="number" class="director-priority w80" data-id="${t.id}" value="${Number(t.directorPriority) || 0}" min="0" max="99">
            </label>
            <input type="text" class="director-summary w250" data-id="${t.id}" value="${h(t.directorSummary || '')}" placeholder="Mô tả ngắn tác vụ (để trống tự trích từ mục lời nhắc)">
            <button type="button" class="btn outline small director-brief-preview" data-id="${t.id}" title="Xem trước mô tả ngắn đạo diễn sẽ nhận">👁 Xem mô tả</button>
        </div>
    `).join('');
}

function updateDirectorStatus() {
    const el = $('ra_director_status');
    if (!el) return;
    const ds = engine.getEngineState()?.director;
    if (!ds?.enabled) {
        el.innerHTML = '⚪ Chu kỳ đạo diễn chưa bật. Tick "Bật chu kỳ đạo diễn" và lưu lại, đạo diễn sẽ tự động lập lịch ở phản hồi AI kế tiếp (vị trí chu kỳ 1).';
        return;
    }
    const lines = [];
    if (ds.planReady) {
        const planText = (ds.planAssignments || []).map((a) => `Tầng ${a.floor}→task${a.taskId}`).join(', ');
        lines.push(`✅ Kế hoạch lần đạo diễn thứ ${ds.runSeq} đã sẵn sàng (${ds.planCount} tác vụ)${planText ? `: ${planText}` : ''}`);
    } else {
        lines.push(`⚠️ Lần đạo diễn thứ ${ds.runSeq} chưa có kế hoạch — đang chờ đạo diễn chạy${ds.lastRunOk === false ? ' (lần chạy trước thất bại, có thể chạy lại thủ công)' : ''}`);
    }
    lines.push(`Hiện tại: độ lệch ${ds.offset} (số phản hồi AI từ lần đạo diễn gần nhất)｜Đạo diễn kế: Tầng ${ds.nextDirectorFloor}${ds.aggressive ? ' (Chế độ chủ động, khoảng cách do đạo diễn tự quyết)' : ` (Chu kỳ ${ds.cycleLength})`}｜Đã kích hoạt ${ds.wokenCount || 0}｜Thủ công chu kỳ này ${ds.manualRuns || 0} lần`);
    lines.push(ds.apiOverride
        ? `API đạo diễn: Độc lập (model=${ds.apiOverride.model || 'Theo model chung'}｜url ${ds.apiOverride.urlSet ? 'Đã ghi đè' : 'Theo chung'}｜key ${ds.apiOverride.keySet ? 'Đã ghi đè' : 'Theo chung'})`
        : 'API đạo diễn: Theo RUBY API cơ bản (chưa tick API đạo diễn độc lập)');
    if (ds.lastRunOk === false && ds.lastRunReason) lines.push(`Nguyên nhân thất bại lần trước: ${h(ds.lastRunReason)}`);
    el.innerHTML = lines.join('<br>');
}

function renderDirectorView() {
    const container = $('ra_director_view');
    if (!container) return;
    const dir = ui.director || config.normalizePreset({}).director;
    ui.director = dir;
    const enabledTasks = ui.tasks.filter((t) => t.enabled);

    container.innerHTML = `
        <div class="form-section">
            <div class="form-header blue">■ Trạng thái đạo diễn <span class="director-help" data-help="Đạo diễn chạy một lần ở vị trí 1 mỗi chu kỳ để tạo bảng lịch trình; sau đó mỗi khi đến vị trí kế hoạch sẽ tự động đánh thức tác vụ tương ứng. Khung trạng thái hiển thị trực tiếp chu kỳ hiện tại, vị trí và độ phủ kế hoạch.">?</span></div>
            <div class="form-body">
                <div id="ra_director_status" class="status-box">Đang tải...</div>
                <div style="display:flex;gap:10px;margin-top:10px;flex-wrap:wrap;">
                    <button id="ra_director_run" class="btn red">🎬 Chạy lập lịch đạo diễn ngay</button>
                </div>
                <div class="tip" style="margin-top:8px;">Chạy thủ công sẽ khiến đạo diễn lập lại kế hoạch chu kỳ này ngay (đọc lại chính văn để tạo lịch trình mới), không ảnh hưởng tham số chu kỳ đã lưu.</div>
            </div>
        </div>
        <div class="form-section">
            <div class="form-header blue">■ Tham số chu kỳ</div>
            <div class="form-body">
                <div class="form-row">
                    <span class="form-label">Bật chu kỳ đạo diễn <span class="director-help" data-help="Sau khi tick và lưu, đạo diễn sẽ tiếp quản việc lập lịch: mọi vị trí chu kỳ tĩnh của tác vụ thường bị bỏ qua, đạo diễn tự xếp vị trí kích hoạt từng tác vụ tại vị trí 1 mỗi chu kỳ; tác vụ không được xếp sẽ không chạy trong chu kỳ này. Tắt đi sẽ khôi phục lập lịch vị trí tĩnh (giữ nguyên dấu trang, không mất dữ liệu).">?</span></span>
                    <input type="checkbox" id="ra_director_enabled" class="director-enabled" ${dir.enabled ? 'checked' : ''}>
                </div>
                <div class="form-row">
                    <span class="form-label">Độ dài chu kỳ <span class="director-help" data-help="Một chu kỳ gồm bao nhiêu phản hồi AI. Đạo diễn cố định ở vị trí chu kỳ 1 (chạy lần đầu sau 1–2 phản hồi AI kể từ khi bật), tác vụ được đạo diễn xếp vào khoảng vị trí 2~độ dài chu kỳ. Thay đổi độ dài chu kỳ có hiệu lực từ chu kỳ tiếp theo.">?</span></span>
                    <input type="number" id="ra_director_cycle" class="director-cycle w120" min="2" max="200" value="${dir.cycleLength}">
                    <span style="font-size:12px;color:var(--ra-text-2);">lần AI trả lời</span>
                </div>
                <div class="form-row">
                    <span class="form-label">Đọc tập trung cho đạo diễn <span class="director-help" data-help="Mặc định tick: khi lập lịch chỉ đọc 300 ký tự đầu và 300 ký tự cuối mỗi tầng chính văn (danh sách tác vụ / mục tham khảo / tóm tắt giữ nguyên). Nạp toàn văn dễ làm loãng kỷ luật định dạng đầu ra, là nguyên nhân chính khiến đạo diễn 'xuất không bọc yaml / không phân tích ra vị trí tác vụ'; chất lượng lập lịch chủ yếu dựa vào danh sách tác vụ và tham khảo, không cần toàn văn.">?</span></span>
                    <input type="checkbox" id="ra_director_focus_read" class="director-focus-read" ${dir.focusRead !== false ? 'checked' : ''}>
                    <span style="font-size:12px;color:var(--ra-text-2);">Đầu</span>
                    <input type="number" class="director-skim-head w120" min="0" max="2000" value="${Number.isFinite(Number(dir.skimHead)) ? Number(dir.skimHead) : config.DEFAULT_DIRECTOR.skimHead}">
                    <span style="font-size:12px;color:var(--ra-text-2);">ký tự + Cuối</span>
                    <input type="number" class="director-skim-tail w120" min="0" max="2000" value="${Number.isFinite(Number(dir.skimTail)) ? Number(dir.skimTail) : config.DEFAULT_DIRECTOR.skimTail}">
                    <span style="font-size:12px;color:var(--ra-text-2);">ký tự</span>
                </div>
                <div class="form-row">
                    <span class="form-label">Chế độ chủ động <span class="director-help" data-help="Khi tick, đạo diễn tự quyết thời điểm xuất hiện tiếp theo của chính mình: mỗi lần lập lịch sẽ xuất thêm 'Khoảng cách đạo diễn kế tiếp' (sau bao nhiêu phản hồi AI sẽ đạo diễn lại), không bị ràng buộc bởi độ dài chu kỳ cố định — đoạn cốt truyện dày đặc có thể đạo diễn dày hơn, đoạn dẫn nhập có thể giãn cách dài hơn. Đồng thời đạo diễn nhận hiệu quả thực tế chu kỳ trước (số kế hoạch / số kích hoạt / số thủ công) làm tham khảo (chế độ thường cũng nhận).">?</span></span>
                    <input type="checkbox" id="ra_director_aggressive" class="director-aggressive" ${dir.aggressive ? 'checked' : ''}>
                </div>
                <div class="form-row">
                    <span class="form-label">Khoảng cách tác vụ tối thiểu <span class="director-help" data-help="Hai lần kích hoạt liền kề (gồm cả vị trí 1 của đạo diễn) cách nhau ít nhất bao nhiêu phản hồi AI. Điền 0 = hoàn toàn do AI tự quyết theo nhịp cốt truyện; điền N = ghi ràng buộc cứng vào lời nhắc đạo diễn, vi phạm chỉ ghi cảnh báo chứ không chặn.">?</span></span>
                    <input type="number" id="ra_director_spacing" class="director-spacing w120" min="0" max="50" value="${dir.minSpacing}">
                    <span style="font-size:12px;color:var(--ra-text-2);">0 = do AI quyết định</span>
                </div>
                <div class="form-row">
                    <span class="form-label">Tự thử lại khi lỗi <span class="director-help" data-help="Số lần tự động thử lại khi đạo diễn xuất sai định dạng hoặc thiếu nội dung (chỉ thử lại với loại lỗi này; lỗi bản thân API không thử lại). Hết lượt sẽ bật cảnh báo đỏ, chu kỳ này chạy không tải chờ chu kỳ sau, hoặc bấm nút phía trên để chạy lại thủ công bất cứ lúc nào.">?</span></span>
                    <input type="number" id="ra_director_retry" class="director-retry w120" min="0" max="10" value="${dir.retryLimit}">
                    <span style="font-size:12px;color:var(--ra-text-2);">lần</span>
                </div>
                <div class="form-row">
                    <span class="form-label">Mục kế hoạch <span class="director-help" data-help="Bảng lịch trình do đạo diễn xếp sẽ ghi vào mục sổ thế giới trò chuyện này, mục luôn giữ trạng thái tắt và không chèn vào hội thoại, chỉ để engine đọc và gỡ lỗi. Để trống sẽ không ghi mục (lịch trình vẫn lưu trong metadata trò chuyện, tính năng không bị ảnh hưởng).">?</span></span>
                    <input type="text" id="ra_director_plankey" class="director-plankey w250" value="${h(dir.planKey || '')}" placeholder="ruby导演计划">
                </div>
            </div>
        </div>
        <div class="form-section">
            <div class="form-header blue">■ Mục tham khảo <span class="director-help" data-help="Tick chọn mục sổ thế giới cho đạo diễn đọc — nội dung tác giả thấy quan trọng với việc lập lịch (thế giới quan, quan hệ nhân vật...) sẽ được gửi kèm lời nhắc lập lịch cho đạo diễn. Dùng chung danh sách với kho mục tham khảo của tác vụ phân tích, tick tại đây chỉ ảnh hưởng đạo diễn. API đạo diễn cấu hình tại tab con API ở Giao diện người chơi.">?</span></div>
            <div class="form-body">
                <div id="ra_director_refs" class="checkbox-group">${renderDirectorRefs(dir)}</div>
            </div>
        </div>
        <div class="form-section">
            <div class="form-header blue">■ Độ ưu tiên & Mô tả tác vụ <span class="director-help" data-help="Ưu tiên: số càng lớn càng ưu tiên (cùng số ngang hàng, 0 là bình thường), đạo diễn ưu tiên xếp tác vụ số lớn hơn trong điều kiện tương đương. Mô tả ngắn: một câu giải thích tác vụ cho đạo diễn, để trống sẽ tự động trích khoảng 200 ký tự quanh các dấu như 'Mô tả tác vụ / Mục tiêu tác vụ' trong mục lời nhắc (không có dấu thì lấy đoạn đầu). Bấm nút xem trước để xem nội dung thực tế trích được.">?</span></div>
            <div class="form-body">
                <div id="ra_director_tasks">${renderDirectorTasks(enabledTasks)}</div>
                ${enabledTasks.length === 0 ? '<div class="tip" style="margin-top:8px;">Chưa có tác vụ nào đang bật — vui lòng thêm và bật tác vụ ở trang cấu hình tác vụ trước để đạo diễn có đối tượng lập lịch.</div>' : ''}
            </div>
        </div>
        <div class="btn-row" style="margin-top:12px;">
            <button id="ra_director_save" class="btn blue">💾 Lưu cấu hình đạo diễn</button>
        </div>`;
    updateDirectorStatus();
    wireDirectorViewInputs(container);
}

function collectDirectorFromUI() {
    const base = ui.director || config.normalizePreset({}).director;
    const container = $('ra_director_view');
    // Giữ nguyên giá trị hiện có khi giao diện chưa render (hoặc đã quay lại trang tác vụ và nội dung bị dựng lại)
    if (!container || !container.innerHTML.trim()) return base;
    const num = (sel, def, min) => {
        const v = parseInt(container.querySelector(sel)?.value, 10);
        return Number.isFinite(v) ? Math.max(min, v) : def;
    };
    return {
        ...base,
        enabled: !!container.querySelector('.director-enabled')?.checked,
        cycleLength: num('.director-cycle', base.cycleLength, 2),
        aggressive: !!container.querySelector('.director-aggressive')?.checked,
        minSpacing: num('.director-spacing', base.minSpacing, 0),
        retryLimit: num('.director-retry', base.retryLimit, 0),
        focusRead: !!container.querySelector('.director-focus-read')?.checked,
        skimHead: num('.director-skim-head', config.DEFAULT_DIRECTOR.skimHead, 0),
        skimTail: num('.director-skim-tail', config.DEFAULT_DIRECTOR.skimTail, 0),
        planKey: container.querySelector('.director-plankey')?.value.trim() || '',
        useReferences: [...container.querySelectorAll('.director-ref-cb:checked')].map((el) => el.dataset.var),
    };
}

function wireDirectorViewInputs(container) {
    on(container.querySelector('.director-enabled'), 'change', (e) => {
        ui.director.enabled = e.target.checked;
        triggerAutoSave();
        engine.reinit();
        updateDirectorStatus();
    });
    on(container.querySelector('.director-cycle'), 'change', (e) => {
        ui.director.cycleLength = Math.max(2, parseInt(e.target.value, 10) || 20);
        e.target.value = ui.director.cycleLength;
        triggerAutoSave();
        engine.reinit();
    });
    on(container.querySelector('.director-aggressive'), 'change', (e) => {
        ui.director.aggressive = e.target.checked;
        triggerAutoSave();
    });
    on(container.querySelector('.director-spacing'), 'change', (e) => {
        ui.director.minSpacing = Math.max(0, parseInt(e.target.value, 10) || 0);
        e.target.value = ui.director.minSpacing;
        triggerAutoSave();
    });
    on(container.querySelector('.director-retry'), 'change', (e) => {
        ui.director.retryLimit = Math.max(0, parseInt(e.target.value, 10) || 0);
        e.target.value = ui.director.retryLimit;
        triggerAutoSave();
    });
    on(container.querySelector('.director-plankey'), 'change', (e) => {
        ui.director.planKey = e.target.value.trim();
        triggerAutoSave();
    });
    container.querySelectorAll('.director-ref-cb').forEach((cb) => on(cb, 'change', () => {
        ui.director.useReferences = [...container.querySelectorAll('.director-ref-cb:checked')].map((el) => el.dataset.var);
        triggerAutoSave();
    }));
    container.querySelectorAll('.director-priority').forEach((input) => on(input, 'change', () => {
        const t = ui.tasks.find((x) => x.id === parseInt(input.dataset.id, 10));
        if (t) t.directorPriority = Math.max(0, Math.round(Number(input.value) || 0));
        triggerAutoSave();
    }));
    container.querySelectorAll('.director-summary').forEach((input) => on(input, 'change', () => {
        const t = ui.tasks.find((x) => x.id === parseInt(input.dataset.id, 10));
        if (t) t.directorSummary = input.value;
        triggerAutoSave();
    }));
    on($('ra_director_run'), 'click', async () => {
        try {
            ui.director = collectDirectorFromUI();
            await saveCurrentSchemeFromUI();
            await engine.forceRun('director');
        } catch (e) {
            window.toastr?.error?.(e.message);
        }
        updateDirectorStatus();
    });
    on($('ra_director_save'), 'click', async () => {
        try {
            if (!config.getCharacterIdentity()) {
                window.toastr?.warning?.('⚠️ Chưa mở thẻ nhân vật: cấu hình đạo diễn lưu ở tầng toàn cục, sẽ không xuất theo thẻ nhân vật');
            }
            ui.director = collectDirectorFromUI();
            await saveCurrentSchemeFromUI();
            config.flushCardPersistNow().catch(() => { /* Bên trong flush đã báo lỗi */ });
            engine.reinit();
            window.toastr?.success?.('Đã lưu cấu hình đạo diễn');
        } catch (e) {
            window.toastr?.error?.('Lưu thất bại: ' + e.message);
        }
        updateDirectorStatus();
    });
    container.querySelectorAll('.director-brief-preview').forEach((btn) => on(btn, 'click', async (e) => {
        e.stopPropagation();
        const task = ui.tasks.find((x) => x.id === parseInt(btn.dataset.id, 10));
        if (!task) return;
        let title = '';
        let text = '';
        if (String(task.directorSummary || '').trim()) {
            title = '✍️ Mô tả thủ công (Ưu tiên dùng)';
            text = task.directorSummary;
        } else {
            try {
                const charBook = await worldbook.getCharBookName();
                const chatBook = await worldbook.getChatBookName();
                const content = task.promptKey ? await worldbook.readEntry(charBook, chatBook, task.promptKey, true) : '';
                const brief = director.extractTaskBrief(content);
                if (brief) {
                    title = '🔍 Mô tả tự động trích xuất';
                    text = brief;
                } else {
                    title = '⚠️ Không trích được mô tả';
                    text = task.promptKey
                        ? 'Mục lời nhắc trống hoặc không đọc được — đạo diễn sẽ chỉ nhận tên tác vụ.'
                        : 'Tác vụ này chưa cấu hình mục lời nhắc — đạo diễn sẽ chỉ nhận tên tác vụ.';
                }
            } catch (err) {
                title = '⚠️ Trích xuất thất bại';
                text = String(err?.message || err);
            }
        }
        showBriefPopup(btn, `#${task.id} ${task.displayName || ''}`, title, text);
    }));
}

/** Cửa sổ nhỏ xem trước mô tả ngắn: hiển thị nội dung mô tả đạo diễn thực tế sẽ nhận, bấm chỗ khác để đóng */
function showBriefPopup(anchor, taskLabel, title, text) {
    document.getElementById('ra_director_brief_pop')?.remove();
    const pop = document.createElement('div');
    pop.id = 'ra_director_brief_pop';
    pop.innerHTML = `
        <div class="brief-pop-title">${h(taskLabel)} · Xem trước mô tả</div>
        <div class="brief-pop-sub">${h(title)}</div>
        <div class="brief-pop-body"></div>`;
    pop.querySelector('.brief-pop-body').textContent = text;
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect();
    pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 340))}px`;
    pop.style.top = `${Math.min(r.bottom + 6, Math.max(8, window.innerHeight - 260))}px`;
    const close = (e) => {
        if (pop.contains(e.target)) return;
        pop.remove();
        document.removeEventListener('click', close);
    };
    setTimeout(() => document.addEventListener('click', close), 0);
}

function setDirectorView(active) {
    ui.directorViewActive = active;
    const tasksView = $('ra_tasks_view');
    const dirView = $('ra_director_view');
    const flipBtn = $('ra_director_flip');
    if (!tasksView || !dirView) return;
    tasksView.style.display = active ? 'none' : '';
    dirView.style.display = active ? '' : 'none';
    if (flipBtn) {
        flipBtn.textContent = active ? '⬅ Quay lại cấu hình tác vụ' : '🎬 Chế độ đạo diễn';
        // Hiệu ứng nhấp nháy chỉ chạy ở trạng thái "vào chế độ đạo diễn", nút quay lại giữ yên
        flipBtn.classList.toggle('director-enter', !active);
    }
    if (active) renderDirectorView();
}

/** Nối dây một lần cho chế độ đạo diễn: nút lật, hộp trợ giúp ? (bấm mở / bấm chỗ khác đóng), làm mới đồng bộ theo trạng thái engine */
function wireDirectorControls() {
    on($('ra_director_flip'), 'click', () => setDirectorView(!ui.directorViewActive));
    document.addEventListener('click', (e) => {
        const tip = e.target?.closest?.('.director-help');
        const existing = $('ra_director_help_pop');
        if (!tip) {
            if (existing) existing.remove();
            return;
        }
        e.stopPropagation();
        if (existing) existing.remove();
        const pop = document.createElement('div');
        pop.id = 'ra_director_help_pop';
        pop.textContent = tip.dataset.help || '';
        document.body.appendChild(pop);
        const r = tip.getBoundingClientRect();
        pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 300))}px`;
        pop.style.top = `${Math.min(r.bottom + 6, window.innerHeight - 140)}px`;
    });
    engine.onStateChange((es) => {
        renderStatusCounter(es);
        if (ui.directorViewActive) updateDirectorStatus();
        // Dòng thời gian tác giả + lịch trình tác vụ người chơi đều bám động theo kế hoạch đạo diễn
        renderCycleInfo();
        renderScheduleFromState();
        updateDirectorApiHighlight();
    });
}

/** Vẽ lại lịch trình kích hoạt tác vụ ở bảng chính người chơi theo trạng thái cấu hình hiện tại (đồng bộ khi trạng thái engine đổi) */
function renderScheduleFromState() {
    const { data, layer } = config.resolveConfig();
    renderSchedule(data, layer);
}

function renderSchemeTabs() {
    const container = $('ra_scheme_tabs');
    if (!container) return;
    const { data } = config.resolveConfig();
    const presets = data.presets || [];
    const activeId = data.activePresetId;

    let html = '';
    for (const preset of presets) {
        const isEditing = preset.id === ui.editingPresetId;
        const isActive = preset.id === activeId;
        html += `
            <div class="scheme-tab ${isEditing ? 'active' : ''}" data-id="${h(preset.id)}">
                <span class="scheme-name">${h(preset.name || 'Chưa đặt tên')}</span>
                ${isActive ? '<span class="scheme-badge">Hiện tại</span>' : ''}
            </div>`;
    }
    html += '<button class="scheme-tab-add" id="ra_add_scheme_tab_btn" title="Thêm bộ cấu hình mới">➕</button>';
    container.innerHTML = html;

    container.querySelectorAll('.scheme-tab').forEach((tab) => {
        on(tab, 'click', async () => {
            const presetId = tab.dataset.id;
            if (presetId === ui.editingPresetId) return;
            await saveCurrentSchemeFromUI();
            loadSchemeToUI(presetId);
            renderSchemeTabs();
        });
    });

    on($('ra_add_scheme_tab_btn'), 'click', async () => {
        await saveCurrentSchemeFromUI();
        const { data: currentData } = config.resolveConfig();
        const existingCount = currentData.presets?.length || 0;
        const chineseNumbers = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'];
        const newName = existingCount < 10 ? `Bộ ${chineseNumbers[existingCount]}` : `Bộ ${existingCount + 1}`;
        const newId = `preset_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const newPreset = config.makeDefaultPreset();
        newPreset.id = newId;
        newPreset.name = newName;

        currentData.presets = [...currentData.presets, newPreset];
        config.saveConfigData(currentData);

        ui.editingPresetId = newId;
        loadSchemeToUI(newId);
        renderSchemeTabs();
        window.toastr?.success?.(`Đã tạo bộ cấu hình mới: ${newName}`);
    });
}

let autoSaveTimer = null;
let lastSaveTime = 0;
let uiFullyInitialized = false;
const AUTO_SAVE_DELAY = 800;
const MIN_SAVE_INTERVAL = 3000;

function triggerAutoSave() {
    if (!uiFullyInitialized) return;
    const now = Date.now();
    if (now - lastSaveTime < MIN_SAVE_INTERVAL) return;
    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(async () => {
        try {
            if (!uiFullyInitialized) return;
            const taskCards = document.querySelectorAll('.task-card[data-id]');
            if (ui.tasks.length > 0 && taskCards.length === 0) return;
            await saveCurrentSchemeFromUI();
            lastSaveTime = Date.now();
        } catch (e) {
            log('auto save failed:', e);
        }
    }, AUTO_SAVE_DELAY);
}

function wireTaskControls() {
    on($('ra_add_task_area'), 'click', () => {
        if (!config.getCharacterIdentity()) {
            window.toastr?.warning?.('⚠️ Chưa mở thẻ nhân vật: tác vụ sẽ tạm lưu ở tầng toàn cục, không xuất theo thẻ nhân vật. Khuyến nghị mở thẻ nhân vật trước khi cấu hình');
        }
        ui.tasks = collectTasksFromUI();
        // Tác vụ mới mặc định tick Kho ràng buộc tích hợp sẵn; nếu có mục người dùng cùng từ khóa (mục tích hợp bị che) thì mặc định tick mục người dùng
        const defaultRefVars = [];
        for (const b of BUILTIN_REFERENCES) {
            const shadowKey = findShadowingKey(b, (ui.refs || []).map((r) => r.entryKey));
            const shadowRef = shadowKey ? (ui.refs || []).find((r) => String(r.entryKey || '') === shadowKey) : null;
            const varName = shadowRef?.varName || b.varName;
            if (varName && !defaultRefVars.includes(varName)) defaultRefVars.push(varName);
        }
        const newTask = config.normalizeTask({
            id: ui.nextTaskId++,
            enabled: true,
            displayName: `Tác vụ ${ui.tasks.length + 1}`,
            cyclePositions: [10],
            outputVarName: `task_${ui.nextTaskId - 1}_Output`,
            useReferences: defaultRefVars,
        });
        ui.tasks.push(newTask);
        ui.expandedTasks.add(newTask.id);
        renderTaskSlots();
        renderCycleInfo();
        requestAnimationFrame(() => {
            const card = $('ra_task_slots')?.querySelector(`.task-card[data-id="${newTask.id}"]`);
            if (card) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
        window.toastr?.success?.(`Đã thêm tác vụ #${newTask.id} (nội dung các tác vụ khác đã điền được giữ nguyên)`);
    });

    on($('ra_tasks_save'), 'click', async () => {
        try {
            if (!config.getCharacterIdentity()) {
                window.toastr?.warning?.('⚠️ Chưa mở thẻ nhân vật: cấu hình lưu ở tầng toàn cục, sẽ không xuất theo thẻ nhân vật');
            }
            await saveCurrentSchemeFromUI();
            config.flushCardPersistNow().catch(() => { /* Bên trong flush đã báo lỗi */ });
            window.toastr?.success?.('Đã lưu cấu hình bộ hiện tại');
            reinitEngineIfNeeded();
            refreshAll();
        } catch (e) {
            window.toastr?.error?.('Lưu thất bại: ' + e.message);
        }
    });

    on($('ra_tasks_reset'), 'click', () => {
        if (!window.confirm('Xác nhận xóa sạch toàn bộ tác vụ? Thao tác này không thể hoàn tác.')) return;
        ui.tasks = [];
        ui.nextTaskId = 1;
        renderTaskSlots();
        renderCycleInfo();
        window.toastr?.info?.('Đã xóa sạch toàn bộ tác vụ');
    });

    on($('ra_scheme_name_input'), 'change', async () => {
        const newName = $('ra_scheme_name_input')?.value.trim();
        if (!newName) return;
        await saveCurrentSchemeFromUI();
        renderSchemeTabs();
    });

    on($('ra_scheme_activate_btn'), 'click', async () => {
        const { data } = config.resolveConfig();
        if (ui.editingPresetId === data.activePresetId) {
            window.toastr?.info?.('Bộ cấu hình này hiện đã được kích hoạt');
            return;
        }
        const preset = data.presets.find((p) => p.id === ui.editingPresetId);
        if (!window.confirm(`Xác nhận đặt "${preset?.name || ui.editingPresetId}" làm bộ cấu hình đang sử dụng?`)) return;
        withConfigData((d) => { d.activePresetId = ui.editingPresetId; });
        window.toastr?.success?.('Đã kích hoạt bộ cấu hình này');
        reinitEngineIfNeeded();
        renderSchemeTabs();
        loadSchemeToUI(ui.editingPresetId);
        refreshAll();
    });

    on($('ra_scheme_delete_btn'), 'click', async () => {
        const { data } = config.resolveConfig();
        if (data.presets.length <= 1) {
            window.toastr?.warning?.('Cần giữ lại ít nhất một bộ cấu hình');
            return;
        }
        const preset = data.presets.find((p) => p.id === ui.editingPresetId);
        if (!window.confirm(`Xác nhận xóa bộ cấu hình "${preset?.name || ui.editingPresetId}"? Thao tác này không thể hoàn tác.`)) return;
        await saveCurrentSchemeFromUI();
        const { data: fresh } = config.resolveConfig();
        const newPresets = fresh.presets.filter((p) => p.id !== ui.editingPresetId);
        let newActiveId = fresh.activePresetId;
        if (ui.editingPresetId === fresh.activePresetId) {
            newActiveId = newPresets[0]?.id || 'default';
        }
        fresh.presets = newPresets;
        fresh.activePresetId = newActiveId;
        config.saveConfigData(fresh);

        ui.editingPresetId = newPresets[0]?.id || 'default';
        loadSchemeToUI(ui.editingPresetId);
        renderSchemeTabs();
        window.toastr?.info?.('Đã xóa bộ cấu hình');
        reinitEngineIfNeeded();
        refreshAll();
    });

    const schemeArea = $('ra_scheme_area');
    if (schemeArea) {
        schemeArea.addEventListener('focusout', () => triggerAutoSave());
        schemeArea.addEventListener('change', (e) => {
            if (e.target.type === 'checkbox' || e.target.tagName === 'SELECT') {
                triggerAutoSave();
            }
        });
    }
    setTimeout(() => { uiFullyInitialized = true; }, 1200);
}

function renderBindingTab(layer) {
    const statusEl = $('ra_binding_status');
    const listEl = $('ra_bound_list');
    if (!statusEl) return;

    const identity = config.getCharacterIdentity();
    if (!identity) {
        statusEl.innerHTML = '<span class="status-warn">⚠ Vui lòng mở một cuộc trò chuyện nhân vật (thẻ nhân vật) trước — cấu hình RUBY lưu trong thẻ nhân vật, chưa mở thẻ thì không thể gắn kết</span>';
    } else {
        const { source } = config.resolveConfig();
        const bound = layer === 'character';
        const layerLabel = !bound
            ? '<span class="status-warn">Toàn cục (Chưa gắn thẻ nhân vật ⚠️) — lưu thay đổi sẽ tự động gắn vào thẻ nhân vật hiện tại, hoặc bấm nút bên dưới để gắn ngay</span>'
            : (source === 'card'
                ? '<span class="status-ok">Nhúng trong thẻ nhân vật ✓ (cấu hình đã ghi vào data.extensions của thẻ, đi theo khi xuất/chia sẻ thẻ)</span>'
                : '<span class="status-warn">Lưu trữ cục bộ bản cũ (chỉ lưu trong settings.json máy này) — lưu thay đổi sẽ tự động di chuyển ghi vào thẻ nhân vật</span>');
        statusEl.innerHTML = `
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                <span style="font-size:22px;">${bound ? (source === 'card' ? '📇' : '🔗') : '🌍'}</span>
                <div>
                    <div style="font-weight:700;font-size:15px;">Nhân vật hiện tại: ${h(identity.name)}</div>
                    <div style="font-size:13px;margin-top:4px;">
                        Tầng cấu hình: <strong>${layerLabel}</strong>
                    </div>
                </div>
            </div>`;
    }

    if (listEl) {
        const boundChars = config.getBoundCharacters();
        listEl.innerHTML = boundChars.length > 0
            ? boundChars.map((c) => `<div style="padding:6px 0;border-bottom:1px dashed #ddd;">${c.source === 'card' ? '📇' : '💾'} ${h(c.name)} <span style="color:#999;font-size:12px;">(${c.source === 'card' ? 'Nhúng trong thẻ' : 'Cục bộ bản cũ'})</span></div>`).join('')
            : '<span style="color:var(--ra-text-2);">Chưa có nhân vật nào gắn kết, mọi nhân vật dùng cấu hình toàn cục</span>';
    }
}

function wireBindingControls() {
    on($('ra_bind_btn'), 'click', () => {
        if (!config.getCharacterIdentity()) {
            window.toastr?.warning?.('Vui lòng mở một cuộc trò chuyện nhân vật (thẻ nhân vật) trước');
            return;
        }
        if (config.bindToCharacter()) {
            window.toastr?.success?.('Đã ghi cấu hình hiện tại vào thẻ nhân vật và gắn kết (xuất theo thẻ)');
            reinitEngineIfNeeded();
            refreshAll();
        }
    });
}

function renderPresetSummary() {
    const el = $('ra_preset_summary');
    if (!el) return;
    const { data } = config.resolveConfig();
    const presets = data.presets || [];
    const tagCount = (data.customContentTags || []).length;

    let totalTasks = 0;
    let totalRefs = 0;
    for (const preset of presets) {
        totalTasks += (preset.tasks || []).length;
        totalRefs += (preset.referencePool || []).length;
    }

    let html = `
        <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin-bottom:12px;">
            <div>📦 Bộ cấu hình: <strong>${presets.length}</strong> bộ</div>
            <div>🏷️ Thẻ tùy chỉnh: <strong>${tagCount}</strong> thẻ</div>
            <div>📋 Tổng số tác vụ: <strong>${totalTasks}</strong> tác vụ</div>
            <div>📚 Tổng số mục tham khảo: <strong>${totalRefs}</strong> mục</div>
        </div>
        <div style="border-top:1px dashed #999;padding-top:12px;">
        <div style="font-weight:700;margin-bottom:8px;">📋 Danh sách bộ cấu hình:</div>`;

    for (const preset of presets) {
        const isActive = preset.id === data.activePresetId;
        const taskCount = (preset.tasks || []).length;
        const enabledTasks = (preset.tasks || []).filter((t) => t.enabled).length;
        const refCount = (preset.referencePool || []).length;
        html += `
            <div class="preset-summary-card ${isActive ? 'active' : ''}">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
                    <span style="font-weight:700;font-size:14px;">${h(preset.name || 'Chưa đặt tên')}</span>
                    ${isActive ? '<span class="ra-badge" style="background:#2C5530;color:#fff;padding:2px 8px;border-radius:10px;font-size:10px;">Đang kích hoạt</span>' : ''}
                </div>
                <div class="preset-summary-meta">📋 ${taskCount} tác vụ (${enabledTasks} đang bật) · 📚 ${refCount} mục tham khảo</div>
            </div>`;
    }
    html += '</div>';
    el.innerHTML = html;
}

/** Xóa key trước khi xuất (phòng thủ chiều sâu): đệ quy loại bỏ mọi trường dạng key, dù sau này cấu hình lỡ chứa key cũng tuyệt đối không xuất theo mẫu */
function scrubSecretsForExport(value, keyName = '') {
    if (Array.isArray(value)) return value.map((v) => scrubSecretsForExport(v));
    if (value && typeof value === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            if (/^(key|apikey|api_key|proxy_password|password|token|secret)$/i.test(k)) continue;
            out[k] = scrubSecretsForExport(v, k);
        }
        return out;
    }
    return value;
}

function generateExportData() {
    const { data } = config.resolveConfig();
    return {
        _meta: {
            type: 'RUBY_ANALYZER_PRESET',
            version: '3.0.0',
            exportTime: new Date().toISOString(),
            description: 'Mẫu cấu hình xuất từ Hệ thống phân tích RUBY (gồm nhiều bộ; các trường dạng key đã được xóa trước khi xuất)',
            presetCount: (data.presets || []).length,
        },
        charName: data.charName || '',
        customContentTags: data.customContentTags || [],
        summaryProvider: data.summaryProvider || '',
        unlimitedInputChars: data.unlimitedInputChars === true,
        formatMarks: data.formatMarks || [],
        yuzukiIncludePlot: data.yuzukiIncludePlot !== false,
        jailbreak: jailbreak.normalizeJailbreakConfig(config.getUi().jailbreak || data.jailbreak),
        gen: data.gen || {},
        activePresetId: data.activePresetId,
        presets: scrubSecretsForExport(data.presets),
    };
}

function wirePresetIoControls() {
    on($('ra_preset_export'), 'click', () => {
        try {
            const exportData = generateExportData();
            const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `ruby_analyzer_config_${new Date().toISOString().slice(0, 10)}.json`;
            a.click();
            URL.revokeObjectURL(url);
            window.toastr?.success?.('Đã xuất mẫu cấu hình');
        } catch (e) {
            window.toastr?.error?.('Xuất thất bại: ' + e.message);
        }
    });

    on($('ra_preset_import'), 'click', () => {
        $('ra_preset_file_input')?.click();
    });

    on($('ra_preset_file_input'), 'change', async (e) => {
        const file = e.target?.files?.[0];
        if (!file) return;
        if (!config.getCharacterIdentity()) {
            window.toastr?.warning?.('Vui lòng mở thẻ nhân vật trước: cấu hình nhập vào sẽ tự động gắn với thẻ nhân vật hiện tại');
            e.target.value = '';
            return;
        }
        try {
            const text = await file.text();
            const raw = JSON.parse(text);
            const parsed = config.parseImportTemplate(raw);
            if (!window.confirm(`Xác nhận nhập "${file.name}"? (Phiên bản nguồn ${parsed.sourceVersion}, gồm ${parsed.presetCount} bộ, ${parsed.taskCount} tác vụ) Sau khi nhập cấu hình sẽ tự động gắn vào thẻ nhân vật hiện tại, các bộ sẵn có trong thẻ sẽ bị ghi đè.`)) return;

            withConfigData((d) => {
                d.charName = parsed.charName;
                d.customContentTags = parsed.customContentTags;
                d.summaryProvider = parsed.summaryProvider;
                d.unlimitedInputChars = parsed.unlimitedInputChars === true;
                d.formatMarks = parsed.formatMarks || [];
                d.yuzukiIncludePlot = parsed.yuzukiIncludePlot !== false;
                // Phá giới hạn là cài đặt toàn cục, không ghi đè khi nhập mẫu — giữ nguyên phá giới hạn toàn cục người dùng đã lưu
                d.gen = parsed.gen;
                d.presets = parsed.presets;
                d.activePresetId = parsed.activePresetId;
            });
            config.flushCardPersistNow().catch(() => { /* Bên trong flush đã báo lỗi */ });

            ui.importedTemplateName = file.name;
            $('ra_template_info').innerHTML = `
                <div style="font-weight:700;margin-bottom:6px;">📄 ${h(file.name)}</div>
                <div style="font-size:12px;color:var(--ra-text-2);">
                    Phiên bản nguồn: ${h(parsed.sourceVersion)} · Thời gian xuất: ${h(parsed.sourceTime || 'Không rõ')}<br>
                    Đã nhập: ${parsed.presetCount} bộ · ${parsed.taskCount} tác vụ
                </div>`;
            window.toastr?.success?.(`Đã nhập mẫu cấu hình (${parsed.presetCount} bộ, ${parsed.taskCount} tác vụ)`);
            reinitEngineIfNeeded();
            refreshAll();
        } catch (err) {
            window.toastr?.error?.('Nhập thất bại: ' + err.message);
        } finally {
            e.target.value = '';
        }
    });

    on($('ra_preset_validate'), 'click', async () => {
        const resultEl = $('ra_validate_result');
        if (!resultEl) return;
        try {
            const { data } = config.resolveConfig();
            const preset = config.getActivePreset(data);
            const entries = [];
            for (const ref of preset.referencePool || []) {
                if (ref.entryKey) entries.push({ key: ref.entryKey, label: ref.label || ref.varName, type: 'Tham khảo' });
            }
            for (const task of preset.tasks || []) {
                if (task.promptKey) entries.push({ key: task.promptKey, label: `Lời nhắc ${task.displayName || `Tác vụ #${task.id}`}`, type: 'Lời nhắc' });
                if (task.outputKey) entries.push({ key: task.outputKey, label: `Đầu ra ${task.displayName || `Tác vụ #${task.id}`}`, type: 'Đầu ra' });
            }

            if (entries.length === 0) {
                resultEl.style.display = 'block';
                resultEl.innerHTML = '<span class="status-warn">Bộ cấu hình hiện tại chưa cấu hình mục phụ thuộc nào</span>';
                return;
            }

            const charBook = await worldbook.getCharBookName();
            const chatBook = await worldbook.getChatBookName();
            if (!charBook) {
                resultEl.style.display = 'block';
                resultEl.innerHTML = '<span class="status-err">Không tìm thấy sổ thế giới nhân vật</span>';
                return;
            }

            const lines = [];
            for (const e of entries) {
                let found = false;
                try {
                    found = await worldbook.entryExists(charBook, e.key);
                    if (!found && chatBook) found = await worldbook.entryExists(chatBook, e.key);
                } catch { /* treat as missing */ }
                const isOutput = e.type === 'Đầu ra';
                const cls = found ? 'status-ok' : (isOutput ? 'status-warn' : 'status-err');
                const mark = found ? '✓' : (isOutput ? '⚠ (Sẽ tự động tạo khi phân tích)' : '✕ Thiếu');
                lines.push(`<span class="${cls}">${mark} [${e.type}] ${h(e.label)}</span>`);
            }
            resultEl.style.display = 'block';
            resultEl.innerHTML = lines.join('<br>');
        } catch (err) {
            resultEl.style.display = 'block';
            resultEl.innerHTML = `<span class="status-err">Kiểm tra thất bại: ${h(err.message)}</span>`;
        }
    });
}

// ---------- Tab chế độ viết thẻ ----------

const cwLogLines = [];

function cwPushLog(text) {
    const time = new Date().toTimeString().slice(0, 8);
    cwLogLines.unshift(`[${time}] ${text}`);
    if (cwLogLines.length > 60) cwLogLines.pop();
    const el = $('ra_cw_log');
    if (el) el.innerHTML = cwLogLines.map((l) => h(l)).join('<br>');
}

function renderCardWriterTab() {
    const s = cardwriter.getState();
    const statusEl = $('ra_cw_status');
    if (statusEl) {
        const stepLine = s.active
            ? `Bước hiện tại: <strong>${h(s.stepId || '—')}</strong> ${s.stepId ? `(${h(s.stepName)})` : ''}`
            : 'Chưa kích hoạt';
        statusEl.innerHTML = `
            <div>${s.active ? '<span class="status-ok">🟢 Phiên viết thẻ đang diễn ra</span>' : '<span class="status-warn">⚪ Chưa kích hoạt</span>'} · 📦 Chế độ bản ghi</div>
            <div style="margin-top:6px;">${stepLine}</div>
            <div style="margin-top:6px;font-size:12px;color:var(--ra-text-2);">
                Số bản ghi: ${s.draftCount} · Thao tác gần nhất: ${h(s.lastAction || 'Không có')}${s.lastError ? `<br><span class="status-err">Lỗi: ${h(s.lastError)}</span>` : ''}
            </div>`;
    }

    const stepsEl = $('ra_cw_steps');
    if (stepsEl) {
        const steps = cardwriter.getSteps();
        const main = steps.filter((st) => !st.special);
        const special = steps.filter((st) => st.special);
        const stepBtn = (st) => {
            const isCur = s.active && s.stepId === st.id;
            const cls = isCur ? 'cw-step cur' : 'cw-step';
            const tag = st.id === 'Overview' ? '🏁 Chốt' : (st.special ? '📦 Chỉ thủ công' : (st.tool ? '🔧 Công cụ' : (st.optional ? '◇ Tùy chọn' : '')));
            return `<button class="${cls}" data-step="${h(st.id)}" title="Chuyển sang ${h(st.id)} ${h(st.name)}${st.special ? ' (Chỉ vào thủ công; bấm lại để làm mới kiểm kê)' : ''}">${isCur ? '✦ ' : ''}${h(st.id === 'Overview' ? '' : st.id + ' ')}${h(st.name)}${tag ? ` <span class="cw-tag">${tag}</span>` : ''}</button>`;
        };
        stepsEl.innerHTML = main.map(stepBtn).join('')
            + (special.length ? `<div class="cw-steps-divider">Bước đặc biệt (Chỉ vào thủ công · Bấm lại để làm mới kiểm kê)</div>` + special.map(stepBtn).join('') : '');
        stepsEl.querySelectorAll('.cw-step').forEach((btn) => {
            btn.addEventListener('click', async () => {
                if (!cardwriter.getState().active) {
                    window.toastr?.warning?.('Vui lòng bắt đầu phiên viết thẻ trước');
                    return;
                }
                const ok = await cardwriter.switchStep(btn.dataset.step, { manual: true });
                if (ok) {
                    cwPushLog(`Chuyển bước thủ công → ${btn.dataset.step}`);
                    renderCardWriterTab();
                }
            });
        });
    }
}

function wireCardWriterControls() {
    const agentRoot = $('ra_agent_controls');
    agentPanelCleanup = renderAgentControls(agentRoot, agentController);
    const toggleStepControls = (state) => {
        for (const section of agentRoot?.parentElement?.children || []) {
            if (section !== agentRoot && section.classList.contains('form-section')) section.hidden = state.mode === 'agent';
        }
    };
    toggleStepControls(agentController.getState());
    agentModeCleanup = agentController.onStateChange(toggleStepControls);
    const settings = cardwriter.getSettings();
    const draftEl = $('ra_cw_draft');
    const guideEl = $('ra_cw_guide');
    if (draftEl) draftEl.checked = settings.draftToBook;
    if (guideEl) guideEl.checked = settings.showGuide;

    on($('ra_cw_start'), 'click', async () => {
        if (await cardwriter.startSession('StepW')) {
            cwPushLog('Bắt đầu phiên viết thẻ → StepW Thảo luận thế giới quan');
            renderCardWriterTab();
        }
    });
    on($('ra_cw_end'), 'click', async () => {
        if (await cardwriter.endSession({ keepDrafts: true })) {
            cwPushLog('Kết thúc phiên (giữ lại bản nháp)');
            renderCardWriterTab();
        }
    });
    on($('ra_cw_end_clear'), 'click', async () => {
        if (!window.confirm('Xác nhận xóa sạch mục viết thẻ? Sẽ xóa các mục bước và bản nháp do RUBY tạo trong sổ thế giới trò chuyện (các mục khác giữ nguyên).')) return;
        if (await cardwriter.endSession({ keepDrafts: false })) {
            cwPushLog('Kết thúc phiên (đã xóa sạch mục)');
            renderCardWriterTab();
        }
    });
    on($('ra_cw_open_book'), 'click', async () => {
        await cardwriter.openDraftBook();
        cwPushLog('Mở sổ thế giới 《ruby写卡初稿》');
    });
    on($('ra_cw_compose'), 'click', async () => {
        cwPushLog('Tổng hợp thủ công: đang quét danh sách <ruby合成> trong cuộc trò chuyện…');
        const res = await cardwriter.composeFromChat();
        cwPushLog(`Tổng hợp thủ công → ${res}`);
        window.toastr?.[String(res).includes('Tổng hợp hoàn tất') ? 'success' : 'warning']?.(String(res));
        renderCardWriterTab();
    });
    on(draftEl, 'change', () => {
        cardwriter.saveSettings({ draftToBook: !!draftEl.checked });
        cwPushLog(`Ghi bản ghi: ${draftEl.checked ? 'Bật' : 'Tắt'}`);
    });
    on(guideEl, 'change', () => {
        cardwriter.saveSettings({ showGuide: !!guideEl.checked });
        cwPushLog(`Chèn hướng dẫn bước: ${guideEl.checked ? 'Bật' : 'Tắt'}`);
    });

    cardwriter.onStateChange((s) => {
        cwPushLog(s.lastAction || s.stepId || 'Cập nhật trạng thái');
        renderCardWriterTab();
    });
    window.addEventListener('ruby:cardwriter-draft', (e) => {
        cwPushLog(`Bản ghi ${e.detail?.action === 'update' ? 'cập nhật' : 'đã ghi'}: ${e.detail?.stepId} → ${e.detail?.key}`);
    });

    renderCardWriterTab();
}
