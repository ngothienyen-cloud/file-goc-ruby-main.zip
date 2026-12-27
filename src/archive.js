import { ctx, h, log, warn } from './env.js';
import * as config from './config.js';
import { containsKeyword } from './text-match.js';
import * as engine from './engine.js';
import * as worldbook from './worldbook.js';
import * as unified from './unified-book.js';

/**
 * Tab "Hồ sơ phân tích" trên giao diện người chơi + Trung tâm quản lý sổ thế giới thống nhất.
 *
 * Phần trình xem được chuyển thể từ kịch bản "RUBY Sổ thế giới trò chuyện thống nhất & Trình xem phân tích":
 * Đọc sổ thế giới trò chuyện của cuộc trò chuyện hiện tại, hiển thị các mục phân tích theo nhóm Có mặt / Lịch sử / Cố định,
 * có thể làm mới, kích hoạt tác vụ phân tích tương ứng, chuyển chế độ ngày/đêm. Trình xem được nhúng trong tab bảng người chơi.
 *
 * Trung tâm quản lý giữ nguyên 3 tab của kịch bản: "Tổng quan hợp nhất / Dọn sổ cũ / Cài đặt bảo vệ",
 * động cơ chuyển nóng một sổ nằm trong unified-book.js.
 */

const VIEWER_ROOT_ID = 'ra_archive_view';
const MODE_STORAGE_KEY = 'st_universal_ruby_viewer_mode_v9';
const QUICK_BAR_ID = 'ra_archive_qr_bar';
const MANAGER_MODAL_ID = 'ra_archive_manager_modal';

const state = {
    entries: [],
    bookName: '',
    chatKey: '',
    curPage: 'scene',
    curTaskId: '',
    dirOpen: false,
    busy: false,
    loadedAt: 0,
    dirty: true,
    mode: loadSavedViewerMode(),
};

let initialized = false;
let refreshTimer = null;
let managerRefreshTimer = null;
let managerTab = 'overview';
let quickBarEl = null;
let quickBarObserver = null;
let quickBarRetry = null;

function loadSavedViewerMode() {
    try {
        const m = window.localStorage.getItem(MODE_STORAGE_KEY);
        if (m === 'light' || m === 'dark') return m;
    } catch { /* storage unavailable */ }
    try {
        if (document.body.classList.contains('ruby-dark')) return 'dark';
    } catch { /* document unavailable */ }
    return 'light';
}

function saveViewerMode(m) {
    try { window.localStorage.setItem(MODE_STORAGE_KEY, m); } catch { /* storage unavailable */ }
}

function toast(msg, type = 'info') {
    const t = typeof window !== 'undefined' ? window.toastr : null;
    if (t && typeof t[type] === 'function') t[type](msg, 'RUBY Hồ sơ phân tích', { timeOut: 2800 });
    else log(`[archive] ${type}: ${msg}`);
}

// ---------- Trình xem: Sắp xếp & hiển thị mục ----------

// Tiếng Việt đặt từ loại phía trước ("Nội tâm Bái Lâm"), khác tiếng Trung ("沛霖内心"), nên phải tước cả hai đầu.
// Chỉ tước khi phần còn lại là tên riêng (viết hoa / chữ Hán): "Quan hệ nhân vật" không được rút thành "nhân vật".
const VI_KIND = '(?:trạng thái nội tâm|quan hệ gia đình|nội tâm|quan hệ|hành động|trạng thái|sinh lý|thái độ|cảm xúc|tâm lý|hành vi|phản ứng)';
const VI_PREFIX_RE = new RegExp(`^(?:phân tích(?:\\s+${VI_KIND})?|${VI_KIND})\\s+(?:của\\s+)?(.+)$`, 'iu');
const VI_SUFFIX_RE = new RegExp(`^(.+?)\\s+(?:phân tích\\s+)?${VI_KIND}$`, 'iu');

function stripVietnameseKind(label) {
    const s = label.normalize('NFC').trim();
    for (const re of [VI_PREFIX_RE, VI_SUFFIX_RE]) {
        const rest = s.match(re)?.[1]?.trim();
        if (rest && /^[\p{Lu}\p{Script=Han}]/u.test(rest)) return rest;
    }
    return label;
}

export function makeShortLabel(name) {
    return stripVietnameseKind(String(name || '').replace(/^[【\[]|[】\]]$/g, ''))
        // Tước bỏ thêm các hậu tố nhiệm vụ thường gặp như "nội tâm/hành động/quan hệ/trạng thái/sinh lý..." so với kịch bản gốc:
        // Tên nhiệm vụ của tiện ích độc lập thường có dạng "Bái Lâm nội tâm", "Bái Lâm sinh lý", tước xong mới có thể
        // khớp tên nhân vật vào nhóm "Có mặt" trong chính văn mới nhất (từ khóa mục của kịch bản gốc thường đã kèm tên nhân vật, không phụ thuộc bước này).
        .replace(/(内心状态分析|内心分析|关系分析|关系分享|行动分析|家庭关系分析|分析|内心|行动|关系|状态|生理|态度|情绪|心理|行为|反应)$/, '')
        .trim() || String(name || '');
}

export function isHiddenInternalEntry(name) {
    const s = String(name || '').trim();
    if (!s) return true;
    if (/导演计划|kế hoạch đạo diễn|director[_\-]?plan/i.test(s)) return true;
    if (/^\[?initvar\]?$/i.test(s) || /^mvu[_\-]/i.test(s)) return true;
    return false;
}

function isGlobalEntry(task) {
    if (task.isConstant) return true;
    return /多角|修罗场|总览|全局|观察台账|恋爱物语|全员|后宫态度|关系网|đa nhân vật|tu la trường|tu la tràng|tổng quan|toàn cục|sổ quan sát|toàn viên|mạng (?:lưới )?quan hệ/i.test(task.displayName || '');
}

export function buildKeywords(title, keysArr) {
    const set = new Set();
    const add = (s) => {
        const t = String(s || '').trim();
        if (t.length >= 2) set.add(t);
    };
    const base = makeShortLabel(title);
    if (base && base !== title) add(base);
    (keysArr || []).forEach((k) => {
        add(k);
        const b = makeShortLabel(k);
        if (b && b !== k) add(b);
    });
    return Array.from(set);
}

/**
 * Sắp xếp các mục thô của sổ thế giới thành mục của trình xem.
 * Khóa chính mục lấy từ key[0] (outputKey do động cơ ghi), tên hiển thị ưu tiên dùng comment (tên hiển thị nhiệm vụ) —
 * nhờ vậy nút "Phân tích" và /ruby read đều có thể tra ngược chính xác theo outputKey, không phụ thuộc ghi chú mục có trùng tên từ khóa hay không.
 */
export function buildArchiveEntries(entriesObj) {
    const arr = Array.isArray(entriesObj) ? entriesObj : Object.values(entriesObj || {});
    const list = [];
    const seen = new Set();

    for (const en of arr) {
        if (!en || typeof en !== 'object') continue;
        const content = String(en.content ?? '').trim();
        if (!content) continue;

        const keys = Array.isArray(en.key)
            ? en.key.map((k) => String(k ?? '').trim()).filter(Boolean)
            : (Array.isArray(en.keys) ? en.keys.map((k) => String(k ?? '').trim()).filter(Boolean) : []);
        const comment = String(en.comment || en.name || '').trim();
        const primaryKey = keys[0] || comment;
        const title = comment || keys[0] || primaryKey;
        if (!primaryKey || isHiddenInternalEntry(primaryKey) || isHiddenInternalEntry(title)) continue;
        if (seen.has(primaryKey)) continue;
        seen.add(primaryKey);

        const isConst = !!(en.constant || (en.strategy && en.strategy.type === 'constant'));
        list.push({
            id: primaryKey,
            uid: en.uid,
            displayName: title,
            outputKey: primaryKey,
            label: makeShortLabel(title),
            isConstant: isConst,
            keywords: buildKeywords(title, keys),
            wbContent: content,
        });
    }

    return list;
}

export function splitArchiveBuckets(entries) {
    let latestText = '';
    try {
        const c = ctx();
        const chat = c && Array.isArray(c.chat) ? c.chat : [];
        for (let i = chat.length - 1; i >= 0; i--) {
            if (chat[i] && !chat[i].is_user && typeof chat[i].mes === 'string' && chat[i].mes.trim()) {
                latestText = chat[i].mes;
                break;
            }
        }
    } catch { /* ignore */ }

    const blockMatch = latestText.match(/<(?:SceneInfo|vintage_post|Status_block)>([\s\S]*?)<\/(?:SceneInfo|vintage_post|Status_block)>/i);
    const scope = blockMatch ? blockMatch[1] : latestText;

    const fixed = [];
    const roleEntries = [];
    (entries || []).forEach((t) => {
        if (isGlobalEntry(t)) fixed.push(t);
        else roleEntries.push(t);
    });

    const isInText = (task, str) => {
        if (!str) return false;
        return task.keywords.some((kw) => kw.length >= 2 && containsKeyword(str, kw));
    };

    let scene = roleEntries.filter((t) => isInText(t, scope));
    if (!scene.length && blockMatch) {
        scene = roleEntries.filter((t) => isInText(t, latestText));
    }

    const sceneSet = new Set(scene.map((t) => t.id));
    const history = roleEntries.filter((t) => !sceneSet.has(t.id));

    return { scene, history, fixed };
}

function findItem(id) {
    return state.entries.find((t) => t.id === id) || null;
}

function stripMd(s) {
    return String(s || '').replace(/\*\*/g, '').replace(/^#+\s*/, '').trim();
}

/** Tách "khóa: giá trị"; dấu hai chấm trong giờ (10:30) hoặc URL không phải dấu tách */
function splitKeyValue(line, re) {
    const m = line.match(re);
    if (!m) return null;
    const rest = line.slice(m[1].length + 1);
    return rest.startsWith('//') || (/\d$/.test(m[1]) && /^\d{2}/.test(rest)) ? null : m;
}

export function renderViewerHtml(task, rawText) {
    const cleaned = String(rawText || '')
        .replace(/<\/?[^>\n]*(?:分析|内心|关系|台账|物语|生理|态度|行动|phân tích|nội tâm|quan hệ|sinh lý|thái độ|hành động)[^>\n]*>/gi, '')
        .replace(/^\s*```[a-zA-Z]*\s*/gm, '')
        .replace(/^\s*```\s*$/gm, '')
        .trim();
    if (!cleaned) {
        return `<div class="rv-empty">Chưa có bản ghi phân tích "${h(task.outputKey)}".</div>`;
    }

    const lines = cleaned.split(/\r?\n/);
    const blocks = [];
    let cur = null;

    lines.forEach((raw) => {
        if (!raw.trim() || /^\s*[-=]{3,}\s*$/.test(raw)) return;
        const indent = (raw.match(/^\s*/) || [''])[0].length;
        const t = raw.trim();
        if (/^#{1,4}\s+/.test(t)) {
            cur = { title: stripMd(t), rows: [] };
            blocks.push(cur);
            return;
        }
        const cleanT = stripMd(t);
        const kv = splitKeyValue(cleanT, /^([^:：\-•*][^:：]{0,60})[:：]\s*(.*)$/);
        if (indent === 0 && kv && !/^[-*•]\s+/.test(t)) {
            cur = { title: kv[1].trim(), rows: [] };
            if (kv[2].trim()) cur.rows.push({ type: 'text', val: kv[2].trim() });
            blocks.push(cur);
            return;
        }
        if (!cur) {
            cur = { title: task.displayName || 'Nội dung phân tích', rows: [] };
            blocks.push(cur);
        }
        if (/^[-*•]\s+/.test(t)) {
            const item = stripMd(t.replace(/^[-*•]\s+/, '').trim());
            const ikv = splitKeyValue(item, /^([^:：]{1,48})[:：]\s*(.+)$/);
            if (ikv) cur.rows.push({ type: 'kv', k: ikv[1].trim(), v: ikv[2].trim() });
            else cur.rows.push({ type: 'li', val: item });
        } else if (kv) {
            cur.rows.push({ type: 'kv', k: kv[1].trim(), v: kv[2].trim() });
        } else {
            cur.rows.push({ type: 'text', val: cleanT });
        }
    });

    if (!blocks.length) {
        return `<div class="rv-block"><div class="rv-block-body"><div class="rv-v-line">${h(cleaned)}</div></div></div>`;
    }

    return blocks.map((b) => {
        const inner = b.rows.map((r) => {
            if (r.type === 'kv') return `<div class="rv-kv"><span class="rv-k">${h(r.k)}</span><span class="rv-v">${h(r.v)}</span></div>`;
            if (r.type === 'li') return `<div class="rv-li">${h(r.val)}</div>`;
            return `<div class="rv-v-line">${h(r.val)}</div>`;
        }).join('');
        return `<div class="rv-block"><button type="button" class="rv-block-head"><span class="rv-block-title">${h(b.title)}</span><span class="rv-block-arrow">▾</span></button><div class="rv-block-body">${inner || '<div class="rv-empty">(Chưa có nội dung)</div>'}</div></div>`;
    }).join('');
}

function viewerShellHtml() {
    return `
    <div class="rv-dialog" role="dialog" aria-label="RUBY Hồ sơ phân tích">
      <div class="rv-head">
        <div class="rv-title-wrap">
          <span class="rv-eyebrow">RUBY ARCHIVE</span>
          <span class="rv-title">Hồ sơ phân tích</span>
        </div>
        <button type="button" class="rv-ghost rv-manage" title="Mở tổng quan sổ thế giới thống nhất & cài đặt bảo vệ">Kho sách</button>
        <button type="button" class="rv-ghost rv-icon rv-mode" title="Chuyển chế độ ngày / đêm"></button>
        <button type="button" class="rv-ghost rv-refresh" title="Đọc lại sổ thế giới của cuộc trò chuyện hiện tại">Làm mới</button>
        <button type="button" class="rv-run" title="Chạy thủ công tác vụ phân tích tương ứng với mục hiện tại">Phân tích</button>
      </div>
      <div class="rv-seg-bar">
        <button type="button" class="rv-seg active" data-page="scene">Có mặt <span class="rv-seg-cnt">0</span></button>
        <button type="button" class="rv-seg" data-page="history">Lịch sử <span class="rv-seg-cnt">0</span></button>
        <button type="button" class="rv-seg" data-page="fixed">Cố định <span class="rv-seg-cnt">0</span></button>
      </div>
      <div class="rv-pills-wrap">
        <div class="rv-pills-scroll"></div>
        <button type="button" class="rv-dir-btn" style="display:none;">Danh mục ▾</button>
      </div>
      <div class="rv-grid-panel"></div>
      <div class="rv-body"><div class="rv-empty">Đang đọc sổ thế giới RUBY của cuộc trò chuyện hiện tại...</div></div>
    </div>`;
}

function applyViewerMode(root) {
    root.setAttribute('data-mode', state.mode);
    const modeBtn = root.querySelector('.rv-mode');
    if (modeBtn) {
        modeBtn.textContent = state.mode === 'dark' ? '☀' : '☾';
        modeBtn.title = state.mode === 'dark' ? 'Chuyển sang chế độ ban ngày' : 'Chuyển sang chế độ ban đêm';
    }
}

function ensureShell(root) {
    if (!root.dataset.archiveBuilt) {
        root.innerHTML = viewerShellHtml();
        root.dataset.archiveBuilt = '1';
        root.addEventListener('click', onViewerClick);
    }
    applyViewerMode(root);
}

function onViewerClick(e) {
    const root = e.currentTarget;
    const btn = e.target?.closest?.('button');
    if (!btn) return;

    if (btn.classList.contains('rv-manage')) {
        openManagerModal();
        return;
    }
    if (btn.classList.contains('rv-mode')) {
        state.mode = state.mode === 'dark' ? 'light' : 'dark';
        saveViewerMode(state.mode);
        applyViewerMode(root);
        return;
    }
    if (btn.classList.contains('rv-refresh')) {
        state.dirty = true;
        void refreshArchiveTab();
        return;
    }
    if (btn.classList.contains('rv-run')) {
        void runCurrentEntry(root);
        return;
    }
    if (btn.classList.contains('rv-seg')) {
        const page = btn.getAttribute('data-page');
        if (page) switchPage(root, page);
        return;
    }
    if (btn.classList.contains('rv-dir-btn')) {
        state.dirOpen = !state.dirOpen;
        renderHeader(root);
        return;
    }
    if (btn.classList.contains('rv-tab') || btn.classList.contains('rv-grid-item')) {
        const tid = btn.getAttribute('data-task');
        if (tid) {
            state.dirOpen = false;
            selectEntry(root, tid);
        }
        return;
    }
    if (btn.classList.contains('rv-block-head')) {
        btn.closest('.rv-block')?.classList.toggle('collapsed');
    }
}

function findConfiguredTask(item) {
    try {
        const { data } = config.resolveConfig();
        const preset = config.getActivePreset(data);
        const task = engine.resolveTask(item.outputKey, preset) || engine.resolveTask(item.displayName, preset);
        return task && task.enabled ? task : null;
    } catch {
        return null;
    }
}

function updateRunButton(root) {
    const btn = root.querySelector('.rv-run');
    if (!btn) return;
    if (state.busy) {
        btn.disabled = true;
        btn.textContent = 'Đang phân tích…';
        btn.title = 'Đang thực thi tác vụ phân tích';
        return;
    }
    btn.textContent = 'Phân tích';
    const item = findItem(state.curTaskId);
    const task = item ? findConfiguredTask(item) : null;
    btn.disabled = !task;
    btn.title = task
        ? `Chạy thủ công tác vụ phân tích "${task.displayName}"`
        : (item ? 'Không tìm thấy tác vụ phân tích đang bật tương ứng (có thể cấu hình outputKey / tên tác vụ ở giao diện tác giả)' : 'Hãy chọn một mục phân tích trước');
}

function renderHeader(root) {
    const buckets = splitArchiveBuckets(state.entries);
    const counts = {
        scene: buckets.scene.length,
        history: buckets.history.length,
        fixed: buckets.fixed.length,
    };

    const segBar = root.querySelector('.rv-seg-bar');
    segBar?.querySelectorAll('.rv-seg').forEach((btn) => {
        const p = btn.getAttribute('data-page');
        btn.classList.toggle('active', p === state.curPage);
        const cntEl = btn.querySelector('.rv-seg-cnt');
        if (cntEl) cntEl.textContent = String(counts[p] || 0);
    });

    const titleEl = root.querySelector('.rv-title');
    const current = findItem(state.curTaskId);
    if (titleEl) titleEl.textContent = current ? current.displayName : 'Hồ sơ phân tích';

    const pillsEl = root.querySelector('.rv-pills-scroll');
    const dirBtn = root.querySelector('.rv-dir-btn');
    const gridPanel = root.querySelector('.rv-grid-panel');
    const list = buckets[state.curPage] || [];

    if (!list.length) {
        state.dirOpen = false;
        if (dirBtn) dirBtn.style.display = 'none';
        gridPanel?.classList.remove('open');
        const emptyTip = state.curPage === 'scene'
            ? 'Lượt này tạm chưa nhận diện được nhân vật đang có mặt'
            : (state.curPage === 'history' ? 'Chưa có nhân vật lịch sử nào khác' : 'Chưa có phân tích toàn cục cố định');
        if (pillsEl) pillsEl.innerHTML = `<span class="rv-pills-empty">${emptyTip}</span>`;
        updateRunButton(root);
        return buckets;
    }

    if (pillsEl) {
        pillsEl.innerHTML = list.map((t) => {
            const cls = 'rv-tab' + (t.id === state.curTaskId ? ' active' : '');
            return `<button type="button" class="${cls}" data-task="${h(t.id)}" title="${h(t.displayName)}">${h(t.label)}</button>`;
        }).join('');
    }

    if (list.length > 4) {
        if (dirBtn) {
            dirBtn.style.display = 'inline-flex';
            dirBtn.textContent = state.dirOpen ? 'Thu gọn ▴' : 'Danh mục ▾';
        }
        gridPanel?.classList.toggle('open', state.dirOpen);
        if (state.dirOpen && gridPanel) {
            gridPanel.innerHTML = list.map((t) => {
                const cls = 'rv-grid-item' + (t.id === state.curTaskId ? ' active' : '');
                return `<button type="button" class="${cls}" data-task="${h(t.id)}" title="${h(t.displayName)}">${h(t.label)}</button>`;
            }).join('');
        }
    } else {
        state.dirOpen = false;
        if (dirBtn) dirBtn.style.display = 'none';
        gridPanel?.classList.remove('open');
    }

    const activePill = pillsEl?.querySelector('.rv-tab.active');
    if (activePill && typeof activePill.scrollIntoView === 'function') {
        try { activePill.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' }); } catch { /* ignore */ }
    }

    updateRunButton(root);
    return buckets;
}

function renderBody(root) {
    const body = root.querySelector('.rv-body');
    if (!body) return;
    const item = findItem(state.curTaskId);
    if (!item) {
        body.innerHTML = `<div class="rv-empty">${state.bookName
            ? `Sổ thế giới trò chuyện hiện tại "${h(state.bookName)}" chưa có bản ghi phân tích RUBY nào để hiển thị.`
            : 'Cuộc trò chuyện hiện tại chưa gắn sổ thế giới, chưa có bản ghi phân tích RUBY nào để hiển thị.'}</div>`;
        return;
    }
    body.innerHTML = renderViewerHtml(item, item.wbContent);
}

function selectEntry(root, id) {
    const item = findItem(id);
    if (!item) return;
    state.curTaskId = item.id;
    renderHeader(root);
    renderBody(root);
    const body = root.querySelector('.rv-body');
    if (body) body.scrollTop = 0;
}

function switchPage(root, pageName) {
    state.curPage = pageName;
    state.dirOpen = false;
    const buckets = renderHeader(root);
    const list = buckets[state.curPage] || [];
    if (list.length && !list.some((t) => t.id === state.curTaskId)) {
        selectEntry(root, list[0].id);
    } else if (!list.length) {
        renderBody(root);
    }
}

function applyDefaultSelection(root) {
    const buckets = splitArchiveBuckets(state.entries);
    if (state.curTaskId && findItem(state.curTaskId)) {
        if (buckets.scene.some((t) => t.id === state.curTaskId)) state.curPage = 'scene';
        else if (buckets.fixed.some((t) => t.id === state.curTaskId)) state.curPage = 'fixed';
        else state.curPage = 'history';
        selectEntry(root, state.curTaskId);
        return;
    }
    if (buckets.scene.length) {
        state.curPage = 'scene';
        selectEntry(root, buckets.scene[0].id);
    } else if (buckets.history.length) {
        state.curPage = 'history';
        selectEntry(root, buckets.history[0].id);
    } else if (buckets.fixed.length) {
        state.curPage = 'fixed';
        selectEntry(root, buckets.fixed[0].id);
    } else {
        state.curTaskId = '';
        renderHeader(root);
        renderBody(root);
    }
}

async function runCurrentEntry(root) {
    if (state.busy) return;
    const item = findItem(state.curTaskId);
    if (!item) return;
    const task = findConfiguredTask(item);
    if (!task) {
        toast('Không tìm thấy tác vụ phân tích đang bật tương ứng với mục hiện tại', 'warning');
        return;
    }
    state.busy = true;
    updateRunButton(root);
    try {
        await engine.forceRun('task', task.outputKey || task.displayName, {
            pureManual: !!config.getUi().pureManualRun,
        });
        state.dirty = true;
        await refreshArchiveTab();
    } catch (e) {
        warn('archive: run analysis failed', e);
        toast(e?.message || 'Thực thi phân tích thất bại', 'error');
    } finally {
        state.busy = false;
        const currentRoot = document.getElementById(VIEWER_ROOT_ID);
        if (currentRoot) updateRunButton(currentRoot);
    }
}

// ---------- Đọc sổ thế giới trò chuyện hiện tại ----------

function recordIndex(c, entriesObj) {
    try {
        const info = unified.getChatInfo(c);
        if (!info.chatKey) return;
        const list = unified.normalizeEntriesList(entriesObj);
        const idx = unified.loadIndex();
        const prev = idx[info.chatKey];
        if (!list.length && !prev) return;
        const titles = list.map((item) => item.title);
        if (prev && prev.entryCount === list.length
            && JSON.stringify(prev.entryTitles || []) === JSON.stringify(titles)) return;
        unified.upsertIntegrationIndex(c, entriesObj, '', Date.now());
    } catch (e) {
        warn('archive: record index failed', e);
    }
}

async function readCurrentArchiveBook() {
    await unified.waitForIdle();
    const c = ctx();
    const info = unified.getChatInfo(c);
    let bookName = '';
    try { bookName = await worldbook.getReadableChatBookName(); } catch { /* ignore */ }
    if (!bookName) bookName = String(c?.chatMetadata?.world_info || '').trim();
    let entries = null;
    if (bookName) {
        try { entries = await worldbook.readAllBookEntries(bookName); } catch { /* ignore */ }
    }
    const entriesObj = entries && typeof entries === 'object' ? entries : {};
    if (bookName) recordIndex(c, entriesObj);
    return { c, info, bookName, entries: entriesObj };
}

async function loadCurrentEntries() {
    const { c, bookName, entries } = await readCurrentArchiveBook();
    state.bookName = bookName || '';
    state.chatKey = unified.getChatInfo(c).chatKey;
    state.entries = buildArchiveEntries(entries);
    state.loadedAt = Date.now();
    state.dirty = false;
    return { bookName, entries };
}

// ---------- Vòng đời trình xem ----------

export async function refreshArchiveTab() {
    if (typeof document === 'undefined') return;
    const root = document.getElementById(VIEWER_ROOT_ID);
    if (!root) return;
    ensureShell(root);
    try {
        await loadCurrentEntries();
    } catch (e) {
        warn('archive: load current book failed', e);
        state.entries = [];
        state.dirty = false;
        root.querySelector('.rv-body').innerHTML = `<div class="rv-empty">Đọc sổ thế giới thất bại: ${h(e?.message || e)}</div>`;
        return;
    }
    if (!state.entries.length) {
        state.curTaskId = '';
        renderHeader(root);
        renderBody(root);
        return;
    }
    applyDefaultSelection(root);
}

export async function ensureArchiveTab() {
    if (typeof document === 'undefined') return;
    const root = document.getElementById(VIEWER_ROOT_ID);
    if (!root) return;
    ensureShell(root);
    const info = unified.getChatInfo(ctx());
    const needsLoad = state.dirty || !state.loadedAt || state.chatKey !== info.chatKey;
    if (needsLoad) {
        await refreshArchiveTab();
        return;
    }
    renderHeader(root);
    renderBody(root);
}

function isArchiveVisible() {
    try {
        const root = document.getElementById(VIEWER_ROOT_ID);
        if (!root) return false;
        const panel = document.getElementById('ra_panel');
        if (panel && panel.style.display === 'none') return false;
        const sub = root.closest('.sub-content');
        if (sub && sub.style.display === 'none') return false;
        return true;
    } catch {
        return false;
    }
}

function scheduleArchiveRefresh() {
    state.dirty = true;
    if (!isArchiveVisible()) return;
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
        refreshTimer = null;
        void refreshArchiveTab();
    }, 180);
}

// ---------- Trung tâm quản lý sổ thế giới thống nhất (cửa sổ bật lên) ----------

function formatTime(ts) {
    if (!ts) return 'Chưa đồng bộ';
    try {
        return new Date(ts).toLocaleString('zh-CN', { hour12: false });
    } catch {
        return '';
    }
}

function syncOverlayViewport(el) {
    if (!el) return;
    try {
        const vv = window.visualViewport;
        const height = Math.round(vv ? vv.height : (window.innerHeight || document.documentElement?.clientHeight || 0));
        const width = Math.round(vv ? vv.width : (window.innerWidth || document.documentElement?.clientWidth || 0));
        const top = Math.round(vv ? vv.offsetTop : 0);
        const left = Math.round(vv ? vv.offsetLeft : 0);
        if (height > 120) {
            el.style.setProperty('top', `${top}px`, 'important');
            el.style.setProperty('height', `${height}px`, 'important');
            el.style.setProperty('min-height', `${height}px`, 'important');
            el.style.setProperty('max-height', `${height}px`, 'important');
        }
        if (width > 120) {
            el.style.setProperty('left', `${left}px`, 'important');
            el.style.setProperty('width', `${width}px`, 'important');
        }
    } catch { /* ignore */ }
}

function syncOpenManagerViewport() {
    const modal = document.getElementById(MANAGER_MODAL_ID);
    if (modal) syncOverlayViewport(modal);
}

function managerOpen() {
    return Boolean(document.getElementById(MANAGER_MODAL_ID));
}

/** Cuộc trò chuyện hiện tại có đang do sổ thống nhất quản lý không: chỉ lúc này "Khôi phục/Đồng bộ/Xóa ô chứa" mới có ý nghĩa và không gắn nhầm */
function isUnifiedSlotChat() {
    const cfg = unified.getCfg();
    return cfg.enabled && String(ctx()?.chatMetadata?.world_info || '').trim() === cfg.bookName;
}

function refreshManagerToolAvailability(modal) {
    if (!modal) return;
    const usable = isUnifiedSlotChat();
    for (const key of ['detach-standalone', 'sync-now', 'clear-slot']) {
        const btn = modal.querySelector(`[data-rub="${key}"]`);
        if (!btn) continue;
        btn.disabled = !usable;
        btn.title = usable ? '' : 'Chỉ khả dụng cho bản lưu đã gắn sổ thế giới thống nhất (vui lòng bật chuyển nóng một sổ và mở bản lưu tương ứng trước)';
        btn.style.opacity = usable ? '' : '0.45';
    }
}

function scheduleManagerRefresh() {
    if (!managerOpen() || managerTab !== 'overview') return;
    if (managerRefreshTimer) clearTimeout(managerRefreshTimer);
    managerRefreshTimer = setTimeout(() => {
        managerRefreshTimer = null;
        const modal = document.getElementById(MANAGER_MODAL_ID);
        if (modal && managerTab === 'overview') void renderOverviewTab(modal);
    }, 180);
}

export function closeManagerModal() {
    const modal = document.getElementById(MANAGER_MODAL_ID);
    if (modal) modal.remove();
}

export function openManagerModal() {
    if (typeof document === 'undefined') return;
    closeManagerModal();
    const cfg = unified.getCfg();
    const overlay = document.createElement('div');
    overlay.id = MANAGER_MODAL_ID;
    overlay.innerHTML = `
      <div class="rub-card">
        <div class="rub-header">
          <h3 class="rub-title">RUBY Sổ thế giới thống nhất · Trung tâm quản lý</h3>
          <button type="button" class="rub-close" data-rub="close" aria-label="Đóng">×</button>
        </div>

        <div class="rub-tabs">
          <button type="button" class="rub-tab ${managerTab === 'overview' ? 'active' : ''}" data-rub-tab="overview">Tổng quan hợp nhất</button>
          <button type="button" class="rub-tab ${managerTab === 'cleanup' ? 'active' : ''}" data-rub-tab="cleanup">Dọn sổ cũ</button>
          <button type="button" class="rub-tab ${managerTab === 'settings' ? 'active' : ''}" data-rub-tab="settings">Cài đặt bảo vệ</button>
        </div>

        <div class="rub-body">
          <div class="rub-pane ${managerTab === 'overview' ? 'active' : ''}" data-rub-pane="overview">
            <div class="rub-stats">
              <div class="rub-stat-card">
                <div class="rub-stat-num" data-rub="stat-saves">0</div>
                <div class="rub-stat-label">Bản lưu đã hợp nhất</div>
              </div>
              <div class="rub-stat-card">
                <div class="rub-stat-num" data-rub="stat-entries">0</div>
                <div class="rub-stat-label">Tổng mục phân tích</div>
              </div>
              <div class="rub-stat-card">
                <div class="rub-stat-num" data-rub="stat-migrated">0</div>
                <div class="rub-stat-label">Sổ cũ đã thu nạp</div>
              </div>
            </div>

            <div class="rub-box">
              <div class="rub-section-head">
                <div class="rub-section-label">Phân tích đã hợp nhất của bản lưu hiện tại (nhấn để mở toàn văn)</div>
                <button type="button" class="rub-btn-sm" data-rub="refresh-overview">Làm mới</button>
              </div>
              <div class="rub-status-line" data-rub="cur-head">Đang tải...</div>
              <div class="rub-muted" data-rub="cur-meta"></div>
              <div class="rub-list" data-rub="cur-entries"></div>
            </div>

            <div class="rub-box">
              <div class="rub-section-head">
                <div class="rub-section-label">Danh sách toàn bộ bản lưu đã hợp nhất (đã đồng bộ lên máy chủ SillyTavern)</div>
              </div>
              <div class="rub-scroll-list" data-rub="all-saves"></div>
            </div>
          </div>

          <div class="rub-pane ${managerTab === 'cleanup' ? 'active' : ''}" data-rub-pane="cleanup">
            <div class="rub-box">
              <div class="rub-section-label">Dọn dẹp sổ thế giới trò chuyện RUBY lịch sử</div>
              <div class="rub-btn-row">
                <button type="button" class="rub-btn" data-rub="scan-old">Quét sổ cũ lịch sử</button>
                <button type="button" class="rub-btn rub-btn-danger" data-rub="delete-selected" disabled>Xóa sổ cũ đã chọn</button>
              </div>
              <div class="rub-muted" data-rub="scan-hint">Nhấn "Quét sổ cũ lịch sử" để liệt kê tất cả sổ cũ dạng ruby-xxx·剧情分析, mặc định chỉ tích chọn sổ mồ côi đã xác nhận không có bản lưu tương ứng.</div>
              <div class="rub-scroll-list" data-rub="old-list"></div>
            </div>
          </div>

          <div class="rub-pane ${managerTab === 'settings' ? 'active' : ''}" data-rub-pane="settings">
            <div class="rub-box">
              <div class="rub-section-label">Cài đặt cốt lõi</div>
              <div class="rub-row">
                <label for="rub-enabled">Bật chuyển nóng một sổ (cách ly độc lập nhiều thẻ nhiều bản lưu)</label>
                <input id="rub-enabled" type="checkbox" ${cfg.enabled ? 'checked' : ''} />
              </div>
              <div class="rub-muted">Sau khi tắt, bản lưu hiện tại vẫn đang gắn sổ thống nhất sẽ tự động khôi phục thành một sổ thế giới trò chuyện độc lập; các bản lưu khác mở sau đó cũng sẽ được khôi phục từng cái một khi tải, không tiếp tục dùng chung một sổ vật lý.</div>
              <div class="rub-row">
                <label for="rub-migrate">Tự động di chuyển sổ trò chuyện RUBY cũ khi mở bản lưu cũ</label>
                <input id="rub-migrate" type="checkbox" ${cfg.autoMigrateOldRuby ? 'checked' : ''} />
              </div>
              <div class="rub-row">
                <label for="rub-del-after">Tự động xóa sổ cũ gốc sau khi di chuyển và kiểm tra ghi đĩa thành công</label>
                <input id="rub-del-after" type="checkbox" ${cfg.deleteOldAfterMigrate ? 'checked' : ''} />
              </div>
              <div class="rub-row">
                <label for="rub-protect">Bảo vệ sổ thế giới trò chuyện không phải RUBY được gắn thủ công</label>
                <input id="rub-protect" type="checkbox" ${cfg.protectCustomBook ? 'checked' : ''} />
              </div>
              <div class="rub-row">
                <label for="rub-show-qr">Hiển thị nút nhanh trên thanh QR khu vực nhập</label>
                <input id="rub-show-qr" type="checkbox" ${cfg.showQrBar ? 'checked' : ''} />
              </div>
              <div>
                <div class="rub-muted" style="margin-bottom:4px;">Tên sổ thế giới thống nhất</div>
                <input id="rub-bookname" class="rub-input" type="text" value="${h(cfg.bookName)}" />
              </div>
              <button type="button" class="rub-btn" data-rub="save-cfg">Lưu cài đặt và áp dụng ngay</button>
            </div>

            <div class="rub-box">
              <div class="rub-section-label">Bảo vệ dữ liệu & Công cụ tách sổ</div>
              <div class="rub-muted">Mọi dữ liệu hợp nhất đều được lưu tại từng bản lưu trò chuyện và máy chủ SillyTavern, cập nhật đè tiện ích sẽ không bị mất; cũng có thể xuất bản sao lưu hoặc khôi phục một chạm thành sổ thế giới trò chuyện độc lập bất cứ lúc nào.</div>
              <div class="rub-btn-row">
                <button type="button" class="rub-btn" data-rub="export-backup">Xuất bản sao lưu JSON</button>
                <button type="button" class="rub-btn" data-rub="import-backup">Nhập khôi phục sao lưu</button>
              </div>
              <input type="file" accept=".json" data-rub="backup-file" style="display:none !important;" />
              <button type="button" class="rub-btn" data-rub="detach-standalone">Khôi phục bản lưu hiện tại thành sổ thế giới độc lập</button>
              <div class="rub-btn-row">
                <button type="button" class="rub-btn" data-rub="sync-now">Đồng bộ ô chứa ngay</button>
                <button type="button" class="rub-btn rub-btn-danger" data-rub="clear-slot">Xóa trống ô chứa hiện tại</button>
              </div>
            </div>
          </div>
        </div>
      </div>`;

    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeManagerModal();
    });
    overlay.querySelector('[data-rub="close"]')?.addEventListener('click', closeManagerModal);

    overlay.querySelectorAll('[data-rub-tab]').forEach((tabBtn) => {
        tabBtn.addEventListener('click', () => {
            const nextTab = tabBtn.getAttribute('data-rub-tab');
            if (!nextTab) return;
            managerTab = nextTab;
            overlay.querySelectorAll('[data-rub-tab]').forEach((b) => {
                b.classList.toggle('active', b.getAttribute('data-rub-tab') === managerTab);
            });
            overlay.querySelectorAll('[data-rub-pane]').forEach((p) => {
                p.classList.toggle('active', p.getAttribute('data-rub-pane') === managerTab);
            });
            if (managerTab === 'overview') void renderOverviewTab(overlay);
        });
    });

    overlay.querySelector('[data-rub="refresh-overview"]')?.addEventListener('click', async () => {
        await unified.syncCurrentSlotFromBook(false);
        await renderOverviewTab(overlay);
        toast('Đã làm mới tổng quan hợp nhất', 'info');
    });

    overlay.querySelector('[data-rub="save-cfg"]')?.addEventListener('click', async () => {
        const next = {
            enabled: overlay.querySelector('#rub-enabled').checked,
            autoMigrateOldRuby: overlay.querySelector('#rub-migrate').checked,
            deleteOldAfterMigrate: overlay.querySelector('#rub-del-after').checked,
            protectCustomBook: overlay.querySelector('#rub-protect').checked,
            showQrBar: overlay.querySelector('#rub-show-qr').checked,
            bookName: overlay.querySelector('#rub-bookname').value.trim() || unified.DEFAULT_CFG.bookName,
        };
        unified.saveCfg(next);
        toast('Đã lưu cài đặt và đồng bộ lên máy chủ', 'success');
        await unified.activateCurrentChat('manual_save');
        refreshQuickBar();
        refreshManagerToolAvailability(overlay);
        state.dirty = true;
        if (managerTab === 'overview') void renderOverviewTab(overlay);
    });

    overlay.querySelector('[data-rub="export-backup"]')?.addEventListener('click', async () => {
        await unified.exportBackupJson();
    });

    const fileInput = overlay.querySelector('[data-rub="backup-file"]');
    overlay.querySelector('[data-rub="import-backup"]')?.addEventListener('click', () => {
        if (!fileInput) return;
        fileInput.value = '';
        fileInput.click();
    });
    fileInput?.addEventListener('change', async () => {
        const f = fileInput.files?.[0];
        if (f) await unified.importBackupJson(f);
        state.dirty = true;
        refreshQuickBar();
        refreshManagerToolAvailability(overlay);
        if (managerTab === 'overview') void renderOverviewTab(overlay);
    });

    overlay.querySelector('[data-rub="detach-standalone"]')?.addEventListener('click', async () => {
        if (!isUnifiedSlotChat()) {
            toast('Bản lưu hiện tại chưa gắn sổ thế giới thống nhất, không cần khôi phục sổ độc lập', 'warning');
            return;
        }
        if (!window.confirm('Chắc chắn khôi phục phân tích RUBY của bản lưu hiện tại thành một sổ thế giới trò chuyện độc lập chứ? (Sau khi khôi phục, bản lưu này sẽ tách khỏi quản lý một sổ và không còn chịu ảnh hưởng của công tắc)')) return;
        await unified.detachCurrentSaveToStandaloneBook();
        refreshManagerToolAvailability(overlay);
        state.dirty = true;
    });

    overlay.querySelector('[data-rub="sync-now"]')?.addEventListener('click', async () => {
        if (!isUnifiedSlotChat()) {
            toast('Bản lưu hiện tại chưa gắn sổ thế giới thống nhất, không thể đồng bộ ô chứa', 'warning');
            return;
        }
        await unified.syncCurrentSlotFromBook(true);
        refreshManagerToolAvailability(overlay);
        state.dirty = true;
    });

    overlay.querySelector('[data-rub="clear-slot"]')?.addEventListener('click', async () => {
        if (!isUnifiedSlotChat()) {
            toast('Bản lưu hiện tại chưa gắn sổ thế giới thống nhất, không thể xóa trống ô chứa', 'warning');
            return;
        }
        if (!window.confirm('Chắc chắn xóa trống ô chứa RUBY của bản lưu trò chuyện hiện tại chứ? (Chỉ ảnh hưởng bản lưu hiện tại, các bản lưu khác không bị ảnh hưởng)')) return;
        await unified.clearCurrentSlot();
        refreshManagerToolAvailability(overlay);
        state.dirty = true;
        if (managerTab === 'overview') void renderOverviewTab(overlay);
    });

    const scanBtn = overlay.querySelector('[data-rub="scan-old"]');
    const delBtn = overlay.querySelector('[data-rub="delete-selected"]');
    const hintEl = overlay.querySelector('[data-rub="scan-hint"]');
    const listEl = overlay.querySelector('[data-rub="old-list"]');

    scanBtn?.addEventListener('click', async () => {
        scanBtn.disabled = true;
        hintEl.textContent = 'Đang quét danh sách sổ thế giới...';
        listEl.innerHTML = '';
        try {
            const items = await unified.scanOldRubyBooks();
            if (!items.length) {
                hintEl.textContent = 'Không phát hiện sổ thế giới trò chuyện RUBY lịch sử nào, danh sách rất sạch sẽ.';
                delBtn.disabled = true;
                return;
            }
            const orphanCount = items.filter((i) => i.orphan === true).length;
            hintEl.textContent = `Đã phát hiện tổng cộng ${items.length} sổ cũ (trong đó ${orphanCount} sổ xác nhận không có bản lưu tương ứng, đã mặc định tích chọn sổ mồ côi).`;
            for (const item of items) {
                const row = document.createElement('label');
                row.className = 'rub-item';
                const cb = document.createElement('input');
                cb.type = 'checkbox';
                cb.value = item.name;
                cb.checked = item.orphan === true;
                const span = document.createElement('span');
                span.style.flex = '1';
                span.textContent = item.name;
                row.appendChild(cb);
                row.appendChild(span);
                if (item.orphan === true) {
                    const tag = document.createElement('span');
                    tag.className = 'rub-badge rub-badge-red';
                    tag.textContent = 'Sổ mồ côi';
                    row.appendChild(tag);
                } else if (item.orphan === false) {
                    const tag = document.createElement('span');
                    tag.className = 'rub-badge rub-badge-green';
                    tag.textContent = 'Có bản lưu';
                    row.appendChild(tag);
                }
                listEl.appendChild(row);
            }
            delBtn.disabled = false;
        } catch (e) {
            hintEl.textContent = `Quét thất bại: ${e.message || e}`;
        } finally {
            scanBtn.disabled = false;
        }
    });

    delBtn?.addEventListener('click', async () => {
        const checked = Array.from(listEl.querySelectorAll('input[type="checkbox"]:checked')).map((el) => el.value);
        if (!checked.length) {
            toast('Vui lòng tích chọn sổ cũ cần xóa trước', 'warning');
            return;
        }
        if (!window.confirm(`Chắc chắn xóa vĩnh viễn ${checked.length} sổ thế giới RUBY lịch sử đã chọn chứ?`)) return;
        delBtn.disabled = true;
        let ok = 0;
        let fail = 0;
        for (const name of checked) {
            try {
                await unified.deleteWorldBook(name);
                ok++;
            } catch (e) {
                warn('archive: delete book failed', name, e);
                fail++;
            }
        }
        toast(`Đã xóa ${ok} sổ cũ${fail ? `, thất bại/bỏ qua ${fail} sổ` : ''}`, fail ? 'warning' : 'success');
        state.dirty = true;
        scanBtn.click();
    });

    refreshManagerToolAvailability(overlay);
    document.body.appendChild(overlay);
    syncOverlayViewport(overlay);
    if (managerTab === 'overview') void renderOverviewTab(overlay);
}

async function renderOverviewTab(modal) {
    if (!modal) return;
    const { c, info, bookName, entries } = await readCurrentArchiveBook();
    const currentEntries = unified.normalizeEntriesList(entries);
    const snap = c?.chatMetadata?.[unified.SNAPSHOT_KEY];
    const bound = String(c?.chatMetadata?.world_info || '').trim() || bookName || 'Chưa gắn';

    const idx = unified.loadIndex();
    const saves = Object.values(idx).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const totalSaves = saves.length;
    const totalEntries = saves.reduce((sum, s) => sum + (Number(s.entryCount) || 0), 0);
    const migratedCount = saves.filter((s) => Boolean(s.migratedFrom)).length;

    const elStatSaves = modal.querySelector('[data-rub="stat-saves"]');
    const elStatEntries = modal.querySelector('[data-rub="stat-entries"]');
    const elStatMigrated = modal.querySelector('[data-rub="stat-migrated"]');
    if (elStatSaves) elStatSaves.textContent = String(totalSaves);
    if (elStatEntries) elStatEntries.textContent = String(totalEntries);
    if (elStatMigrated) elStatMigrated.textContent = String(migratedCount);

    const cfg = unified.getCfg();
    const elCurHead = modal.querySelector('[data-rub="cur-head"]');
    const elCurMeta = modal.querySelector('[data-rub="cur-meta"]');
    if (elCurHead) {
        elCurHead.textContent = info.chatKey
            ? `${info.charName} · ${cfg.enabled ? 'Chế độ sổ thống nhất' : 'Sổ độc lập mỗi trò chuyện'} · ${bookName || 'Chưa gắn sổ thế giới'} (${currentEntries.length} mục)`
            : 'Hiện chưa mở bản lưu trò chuyện cụ thể';
    }
    if (elCurMeta) {
        const fromTip = snap?.migratedFrom ? ` ｜ Nguồn sổ cũ: ${snap.migratedFrom}` : '';
        elCurMeta.textContent = `Sổ đã gắn: ${bound}${fromTip} ｜ Đồng bộ: ${formatTime(snap?.updatedAt || unified.getLastStatus().updatedAt)}`;
    }

    const curListEl = modal.querySelector('[data-rub="cur-entries"]');
    if (curListEl) {
        if (!info.chatKey) {
            curListEl.innerHTML = '<div class="rub-muted">Sau khi vào cuộc trò chuyện của bất kỳ thẻ nhân vật nào, tại đây sẽ liệt kê toàn bộ mục phân tích RUBY của bản lưu hiện tại.</div>';
        } else if (!currentEntries.length) {
            curListEl.innerHTML = '<div class="rub-muted">Bản lưu hiện tại chưa có mục phân tích RUBY (sẽ tự động thu nạp vào đây sau khi RUBY chạy xong một lượt phân tích).</div>';
        } else {
            curListEl.innerHTML = currentEntries.map((item) => {
                const badgeClass = item.disabled
                    ? 'rub-badge-off'
                    : (item.constant ? 'rub-badge-blue' : 'rub-badge-green');
                const badgeText = item.disabled
                    ? 'Đã tắt'
                    : (item.constant ? 'Đèn xanh dương thường trực' : 'Đèn xanh lá kích hoạt');
                const keysLine = item.keys.length ? `Từ khóa: ${h(item.keys.join(' / '))}` : 'Không có từ khóa kích hoạt';
                return `
                <div class="rub-entry">
                  <div class="rub-entry-head" data-rub-toggle-entry="1">
                    <div class="rub-entry-title">${h(item.title)}</div>
                    <div class="rub-entry-meta">
                      <span class="rub-muted">${item.charCount} chữ</span>
                      <span class="rub-badge ${badgeClass}">${badgeText}</span>
                    </div>
                  </div>
                  <div class="rub-entry-body">
                    <div class="rub-muted" style="margin-top:6px;">${keysLine} ｜ Thứ tự ${item.order}</div>
                    <div class="rub-entry-content">${h(item.content || '(Nội dung trống)')}</div>
                  </div>
                </div>`;
            }).join('');

            curListEl.querySelectorAll('[data-rub-toggle-entry="1"]').forEach((head) => {
                head.addEventListener('click', () => {
                    head.parentElement?.classList.toggle('open');
                });
            });
        }
    }

    const savesListEl = modal.querySelector('[data-rub="all-saves"]');
    if (savesListEl) {
        if (!saves.length) {
            savesListEl.innerHTML = '<div class="rub-muted">Chưa có bản ghi lưu trữ nào. Sau khi mở bất kỳ cuộc trò chuyện nào và xem hồ sơ phân tích sẽ tự động đăng ký tại đây.</div>';
        } else {
            savesListEl.innerHTML = saves.map((s) => {
                const isCur = Boolean(info.chatKey && s.chatKey === info.chatKey);
                const titles = Array.isArray(s.entryTitles) ? s.entryTitles : [];
                const chipsHtml = titles.length
                    ? titles.map((t) => `<span class="rub-chip">${h(t)}</span>`).join('')
                    : '<span class="rub-muted">Chưa có mục</span>';
                const srcLine = s.migratedFrom
                    ? `<div class="rub-muted">Nguồn hợp nhất: Sổ cũ "${h(s.migratedFrom)}"</div>`
                    : `<div class="rub-muted">Nguồn hợp nhất: ${cfg.enabled ? 'Ghi trực tiếp vào ô chứa thống nhất' : 'Sổ thế giới độc lập mỗi trò chuyện'}</div>`;
                return `
                <div class="rub-save-card ${isCur ? 'is-current' : ''}">
                  <div class="rub-section-head">
                    <div class="rub-entry-title">${h(s.charName || 'Nhân vật chưa đặt tên')}</div>
                    <div class="rub-entry-meta">
                      ${isCur ? '<span class="rub-badge rub-badge-gold">Bản lưu hiện tại</span>' : ''}
                      <span class="rub-badge rub-badge-green">${Number(s.entryCount) || 0} mục</span>
                      ${!isCur ? `<button type="button" class="rub-btn-sm" data-rub-rm-idx="${h(s.chatKey)}">Gỡ</button>` : ''}
                    </div>
                  </div>
                  <div class="rub-muted">Bản lưu: ${h(s.chatId || s.chatKey)} ｜ ${formatTime(s.updatedAt)}</div>
                  ${srcLine}
                  <div class="rub-chips">${chipsHtml}</div>
                </div>`;
            }).join('');

            savesListEl.querySelectorAll('[data-rub-rm-idx]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const key = btn.getAttribute('data-rub-rm-idx');
                    if (!key) return;
                    unified.removeIndexRecord(key);
                    void renderOverviewTab(modal);
                });
            });
        }
    }
}

// ---------- Lối vào nhanh trên thanh QR khu vực nhập ----------

function placeQuickBar() {
    if (!quickBarEl) return;
    const form = document.querySelector('#send_form');
    if (!form) return;
    const pluginBar = form.querySelector('#ruby_qr_bar');
    const stBar = form.querySelector('#qr--bar');
    const anchor = (pluginBar && pluginBar.parentElement === form)
        ? pluginBar
        : ((stBar && stBar.parentElement === form) ? stBar : null);

    if (anchor) {
        if (anchor.nextElementSibling !== quickBarEl) anchor.insertAdjacentElement('afterend', quickBarEl);
    } else if (quickBarEl.parentElement !== form) {
        form.insertBefore(quickBarEl, form.firstChild);
    }
}

function ensureQuickBar() {
    if (quickBarEl) return;
    if (typeof document === 'undefined') return;
    const form = document.querySelector('#send_form');
    if (!form) {
        if (!quickBarRetry) quickBarRetry = setTimeout(() => { quickBarRetry = null; ensureQuickBar(); }, 1000);
        return;
    }

    quickBarEl = document.createElement('div');
    quickBarEl.id = QUICK_BAR_ID;
    quickBarEl.innerHTML = `
        <button type="button" class="ra-qr-btn" data-ra-qr="viewer" title="Mở Hồ sơ phân tích (giao diện người chơi)">
          <span class="ra-qr-dot" data-state="idle"></span>Hồ sơ phân tích
        </button>
        <button type="button" class="ra-qr-btn" data-ra-qr="manager" title="Mở Trung tâm quản lý sổ thế giới thống nhất RUBY">Sổ thống nhất</button>`;
    quickBarEl.querySelector('[data-ra-qr="viewer"]')?.addEventListener('click', () => {
        try { window.dispatchEvent(new CustomEvent('ruby:open-archive-tab')); } catch { /* ignore */ }
    });
    quickBarEl.querySelector('[data-ra-qr="manager"]')?.addEventListener('click', () => openManagerModal());

    placeQuickBar();
    updateQuickBarState();

    if (!quickBarObserver) {
        quickBarObserver = new MutationObserver(() => placeQuickBar());
        quickBarObserver.observe(form, { childList: true });
    }
}

export function refreshQuickBar() {
    if (typeof document === 'undefined') return;
    const cfg = unified.getCfg();
    if (!cfg.showQrBar) {
        if (quickBarEl) quickBarEl.classList.add('hidden');
        return;
    }
    ensureQuickBar();
    if (!quickBarEl) return;
    quickBarEl.classList.remove('hidden');
    placeQuickBar();
    updateQuickBarState();
}

function updateQuickBarState() {
    if (!quickBarEl) return;
    const status = unified.getLastStatus();
    const dot = quickBarEl.querySelector('.ra-qr-dot');
    if (dot) dot.setAttribute('data-state', status.state || 'idle');
    const viewerBtn = quickBarEl.querySelector('[data-ra-qr="viewer"]');
    const managerBtn = quickBarEl.querySelector('[data-ra-qr="manager"]');
    if (viewerBtn) viewerBtn.title = `Mở Hồ sơ phân tích (${status.message || 'Sẵn sàng'})`;
    if (managerBtn) managerBtn.title = `Mở Trung tâm quản lý sổ thế giới thống nhất RUBY (ô chứa hiện tại ${status.entryCount || 0} mục)`;
}

// ---------- Khởi chạy ----------

export function initArchive() {
    if (initialized) return;
    initialized = true;

    state.mode = loadSavedViewerMode();
    state.dirty = true;

    unified.onStatusChange(() => {
        refreshQuickBar();
        scheduleManagerRefresh();
        if (managerOpen()) return;
        scheduleArchiveRefresh();
    });
    unified.onConfigChange(() => {
        refreshQuickBar();
        state.dirty = true;
        scheduleArchiveRefresh();
    });

    const c = ctx();
    const es = c?.eventSource;
    const et = c?.eventTypes;
    if (es && et?.CHAT_CHANGED) {
        es.on(et.CHAT_CHANGED, () => {
            state.chatKey = '';
            state.curTaskId = '';
            state.curPage = 'scene';
            state.dirOpen = false;
            scheduleArchiveRefresh();
            scheduleManagerRefresh();
        });
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('ruby:chatbooks-changed', () => {
            state.dirty = true;
            scheduleArchiveRefresh();
            scheduleManagerRefresh();
        });
        window.addEventListener('resize', syncOpenManagerViewport);
        if (window.visualViewport) {
            window.visualViewport.addEventListener('resize', syncOpenManagerViewport);
            window.visualViewport.addEventListener('scroll', syncOpenManagerViewport);
        }
    }

    refreshQuickBar();
}
