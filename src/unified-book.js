import { ctx, log, warn } from './env.js';

/**
 * Động cơ chuyển nóng một sổ "Sổ thế giới trò chuyện thống nhất" (chuyển thể từ kịch bản RUBY Sổ thế giới thống nhất & Trình xem phân tích gốc).
 *
 * Tác dụng: gom các sổ thế giới trò chuyện RUBY vốn mỗi cuộc trò chuyện chiếm một sổ vào chung một sổ vật lý
 * "RUBY-统一聊天世界书". Mỗi bản lưu trò chuyện giữ ảnh chụp mục riêng trong chatMetadata;
 * khi chuyển trò chuyện sẽ đưa ảnh chụp tương ứng vào sổ vật lý, đạt cách ly độc lập nhiều thẻ nhiều bản lưu.
 *
 * Chế độ này sẽ tiếp quản gắn kết sổ thế giới trò chuyện, do đó mặc định chỉ tắt khi cài mới;
 * nếu máy đã có cấu hình của kịch bản gốc (localStorage / cài đặt tiện ích), sẽ giữ nguyên trạng thái công tắc của nó.
 */

// Giữ cùng bộ khóa lưu trữ với kịch bản cũ để kế thừa trực tiếp dữ liệu cũ khi nâng cấp/chạy song song
const CFG_STORAGE_KEY = 'ruby_unified_chatbook_cfg_v1';
const INDEX_STORAGE_KEY = 'ruby_unified_chatbook_index_v1';
const SERVER_EXT_KEY = 'RubyUnifiedChatBook';
export const SNAPSHOT_KEY = 'rubyUnifiedBookSnapshot';
const META_SNAPSHOT_KEY = SNAPSHOT_KEY;
const RUBY_OLD_BOOK_RE = /^ruby-.*·剧情分析/;

export const DEFAULT_CFG = {
    enabled: false,
    bookName: 'RUBY-统一聊天世界书',
    autoMigrateOldRuby: true,
    deleteOldAfterMigrate: false,
    protectCustomBook: true,
    showQrBar: false,
};

function cloneJson(obj) {
    try {
        return JSON.parse(JSON.stringify(obj ?? {}));
    } catch {
        return {};
    }
}

export function sanitizeCfg(raw) {
    return {
        ...DEFAULT_CFG,
        ...(raw && typeof raw === 'object' ? raw : {}),
        bookName: String(raw?.bookName || DEFAULT_CFG.bookName).trim() || DEFAULT_CFG.bookName,
        showQrBar: raw?.showQrBar !== undefined ? Boolean(raw.showQrBar) : DEFAULT_CFG.showQrBar,
        enabled: raw?.enabled !== undefined ? Boolean(raw.enabled) : DEFAULT_CFG.enabled,
    };
}

export function loadCfg() {
    let localParsed = null;
    try {
        const raw = window.localStorage.getItem(CFG_STORAGE_KEY);
        if (raw) localParsed = JSON.parse(raw);
    } catch { /* storage unavailable */ }
    let serverParsed = null;
    try {
        serverParsed = ctx()?.extensionSettings?.[SERVER_EXT_KEY]?.cfg || null;
    } catch { /* settings unavailable */ }
    // Kịch bản cũ mặc định bật; cài mới tiện ích mặc định tắt. Chỉ cần máy đã có cấu hình từ bất kỳ nguồn nào thì kế thừa trọn vẹn.
    const stored = localParsed || serverParsed;
    return sanitizeCfg(stored || DEFAULT_CFG);
}

let cfg = loadCfg();
let opQueue = Promise.resolve();
let isSwapping = false;
let activeChatKey = '';
let syncTimer = null;
let initialized = false;
let lastStatus = {
    state: 'idle',
    message: 'Đang chờ vào cuộc trò chuyện',
    chatKey: '',
    entryCount: 0,
    updatedAt: 0,
};
const statusListeners = new Set();
const configListeners = new Set();

export function getCfg() { return { ...cfg }; }
export function getLastStatus() { return { ...lastStatus }; }

export function onStatusChange(fn) {
    statusListeners.add(fn);
    return () => statusListeners.delete(fn);
}

export function onConfigChange(fn) {
    configListeners.add(fn);
    return () => configListeners.delete(fn);
}

function notifyConfig() {
    for (const fn of configListeners) {
        try { fn(getCfg()); } catch { /* listener errors are isolated */ }
    }
}

function setStatus(patch) {
    lastStatus = { ...lastStatus, ...patch };
    for (const fn of statusListeners) {
        try { fn(getLastStatus()); } catch { /* listener errors are isolated */ }
    }
}

/** Chờ hàng đợi chuyển sổ thống nhất rảnh (gọi trước khi trình xem/bảng quản lý đọc, tránh đọc nhầm ảnh chụp trò chuyện trước) */
export async function waitForIdle() {
    try { await opQueue; } catch { /* queue failures are logged by runSerialized */ }
}

export function getChatInfo(c) {
    const info = c || ctx();
    if (!info) return { chatKey: '', charName: '', chatId: '', avatar: '', isGroup: false, groupId: '' };
    if (info.groupId) {
        const grp = Array.isArray(info.groups) ? info.groups.find((g) => g?.id === info.groupId) : null;
        return {
            chatKey: `group:${info.groupId}:${info.chatId || ''}`,
            charName: grp?.name || 'Trò chuyện nhóm',
            chatId: String(info.chatId || info.groupId || ''),
            avatar: '',
            isGroup: true,
            groupId: String(info.groupId),
        };
    }
    if (info.characterId !== undefined && info.characterId !== null && info.chatId) {
        const ch = info.characters?.[info.characterId];
        const avatar = ch?.avatar || String(info.characterId);
        const charName = info.name2 || ch?.name || 'Nhân vật chưa đặt tên';
        return {
            chatKey: `char:${avatar}:${info.chatId}`,
            charName: String(charName),
            chatId: String(info.chatId),
            avatar: String(avatar),
            isGroup: false,
            groupId: '',
        };
    }
    if (info.chatId) {
        return {
            chatKey: `chat:${info.chatId}`,
            charName: String(info.name2 || 'Trò chuyện hiện tại'),
            chatId: String(info.chatId),
            avatar: '',
            isGroup: false,
            groupId: '',
        };
    }
    return { chatKey: '', charName: '', chatId: '', avatar: '', isGroup: false, groupId: '' };
}

export function isRubyOldBook(name) {
    const s = String(name || '').trim();
    if (!s || s === cfg.bookName) return false;
    return RUBY_OLD_BOOK_RE.test(s);
}

function mergeIndexMaps(a, b) {
    const out = {};
    const apply = (src) => {
        if (!src || typeof src !== 'object') return;
        for (const [k, v] of Object.entries(src)) {
            if (!v || typeof v !== 'object') continue;
            const cur = out[k];
            if (!cur || (Number(v.updatedAt) || 0) >= (Number(cur.updatedAt) || 0)) {
                out[k] = cloneJson(v);
            }
        }
    };
    apply(a);
    apply(b);
    return out;
}

export function loadIndex() {
    let localIdx = {};
    try {
        const raw = window.localStorage.getItem(INDEX_STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') localIdx = parsed;
        }
    } catch { /* storage unavailable */ }
    let serverIdx = {};
    try {
        const s = ctx()?.extensionSettings?.[SERVER_EXT_KEY]?.index;
        if (s && typeof s === 'object') serverIdx = s;
    } catch { /* settings unavailable */ }
    return mergeIndexMaps(serverIdx, localIdx);
}

export function saveIndex(idx) {
    const clean = idx && typeof idx === 'object' ? idx : {};
    try {
        window.localStorage.setItem(INDEX_STORAGE_KEY, JSON.stringify(clean));
    } catch { /* storage unavailable */ }
    mirrorToServerSettings(null, clean);
}

function mirrorToServerSettings(nextCfg, nextIndex) {
    try {
        const c = ctx();
        if (!c?.extensionSettings) return;
        const prev = c.extensionSettings[SERVER_EXT_KEY] || {};
        c.extensionSettings[SERVER_EXT_KEY] = {
            version: 2,
            updatedAt: Date.now(),
            cfg: nextCfg ? cloneJson(nextCfg) : (prev.cfg || cloneJson(cfg)),
            index: nextIndex ? cloneJson(nextIndex) : (prev.index || {}),
        };
        if (typeof c.saveSettingsDebounced === 'function') c.saveSettingsDebounced();
    } catch (e) {
        warn('unified book: mirror settings failed', e);
    }
}

export function saveCfg(next) {
    cfg = sanitizeCfg({ ...cfg, ...next });
    try {
        window.localStorage.setItem(CFG_STORAGE_KEY, JSON.stringify(cfg));
    } catch (e) {
        warn('unified book: save local cfg failed', e);
    }
    mirrorToServerSettings(cfg, null);
    notifyConfig();
    return { ...cfg };
}

export function hydrateFromServerSettings() {
    cfg = loadCfg();
    const mergedIdx = loadIndex();
    try {
        window.localStorage.setItem(CFG_STORAGE_KEY, JSON.stringify(cfg));
        window.localStorage.setItem(INDEX_STORAGE_KEY, JSON.stringify(mergedIdx));
    } catch { /* storage unavailable */ }
    mirrorToServerSettings(cfg, mergedIdx);
    notifyConfig();
}

export function normalizeEntriesList(entries) {
    if (!entries || typeof entries !== 'object') return [];
    return Object.entries(entries)
        .filter(([, v]) => v && typeof v === 'object')
        .map(([uid, e]) => {
            const keysArr = Array.isArray(e.key)
                ? e.key.map((k) => String(k || '').trim()).filter(Boolean)
                : String(e.key || '').split(',').map((k) => k.trim()).filter(Boolean);
            const comment = String(e.comment || '').trim();
            const title = comment || keysArr[0] || `Mục #${uid}`;
            const content = String(e.content || '');
            const disabled = Boolean(e.disable);
            const constant = Boolean(e.constant);
            const order = Number.isFinite(Number(e.order)) ? Number(e.order) : 100;
            return {
                uid,
                title,
                keys: keysArr,
                content,
                charCount: content.length,
                disabled,
                constant,
                order,
            };
        })
        .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, 'zh-Hans-CN'));
}

export function countEntries(entries) {
    if (!entries || typeof entries !== 'object') return 0;
    return Object.keys(entries).length;
}

export function upsertIntegrationIndex(c, entries, migratedFrom = '', updatedAt = Date.now()) {
    const info = getChatInfo(c);
    if (!info.chatKey) return;
    const idx = loadIndex();
    const list = normalizeEntriesList(entries);
    const prev = idx[info.chatKey] || {};
    idx[info.chatKey] = {
        chatKey: info.chatKey,
        charName: info.charName,
        chatId: info.chatId,
        avatar: info.avatar,
        isGroup: info.isGroup,
        entryCount: list.length,
        entryTitles: list.map((item) => item.title),
        migratedFrom: migratedFrom || prev.migratedFrom || '',
        updatedAt,
    };
    saveIndex(idx);
}

export function removeIndexRecord(chatKey) {
    const idx = loadIndex();
    if (idx[chatKey]) {
        delete idx[chatKey];
        saveIndex(idx);
    }
}

function toast(msg, type = 'info') {
    const t = typeof window !== 'undefined' ? window.toastr : null;
    if (t && typeof t[type] === 'function') t[type](msg, 'RUBY Sổ thế giới thống nhất', { timeOut: 2800 });
    else log(`[unified] ${type}: ${msg}`);
}

async function apiPost(url, body = {}) {
    const c = ctx();
    const headers = typeof c?.getRequestHeaders === 'function'
        ? c.getRequestHeaders()
        : { 'Content-Type': 'application/json' };
    const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} (${url})`);
    const text = await res.text();
    if (!text) return {};
    try {
        return JSON.parse(text);
    } catch {
        return { raw: text };
    }
}

/** Tên mọi sổ thế giới trên máy chủ; null = không tra được (khác với "không có sổ nào") */
async function listAllWorldBooks() {
    // SillyTavern trả mảng { file_id, name }: file_id là tên tệp dùng để đọc/ghi, name chỉ là tên hiển thị
    const toNames = (list) => list.map((b) => String((b && typeof b === 'object' ? b.file_id ?? b.name : b) ?? '')).filter(Boolean);
    try {
        const data = await apiPost('/api/worldinfo/list', {});
        if (Array.isArray(data)) return toNames(data);
        if (Array.isArray(data?.world_names)) return toNames(data.world_names);
    } catch { /* máy chủ cũ hoặc lỗi mạng: lấy danh sách phía giao diện */ }
    const c = ctx();
    const names = typeof c?.getWorldInfoNames === 'function' ? c.getWorldInfoNames() : c?.worldNames;
    return Array.isArray(names) ? toNames(names) : null;
}

async function readWorldBookEntries(bookName) {
    if (!bookName) return null;
    try {
        const data = await apiPost('/api/worldinfo/get', { name: bookName });
        if (data && typeof data === 'object' && data.entries && typeof data.entries === 'object') {
            return cloneJson(data.entries);
        }
    } catch { /* fall back to in-memory API */ }
    const c = ctx();
    if (typeof c?.loadWorldInfo === 'function') {
        try {
            const data = await c.loadWorldInfo(bookName);
            if (data && typeof data === 'object' && data.entries && typeof data.entries === 'object') {
                return cloneJson(data.entries);
            }
        } catch { /* ignore */ }
    }
    return null;
}

async function writeWorldBookEntries(bookName, entriesObj) {
    const cleanEntries = entriesObj && typeof entriesObj === 'object' ? cloneJson(entriesObj) : {};
    const payload = { entries: cleanEntries };
    const c = ctx();

    let savedByCtx = false;
    if (typeof c?.saveWorldInfo === 'function') {
        try {
            await c.saveWorldInfo(bookName, payload, true);
            savedByCtx = true;
        } catch (e) {
            warn('unified book: saveWorldInfo failed, fallback to API', e);
        }
    }
    if (!savedByCtx) {
        await apiPost('/api/worldinfo/edit', { name: bookName, data: payload });
    }

    try {
        if (window.worldInfoCache && typeof window.worldInfoCache.set === 'function') {
            window.worldInfoCache.set(bookName, cloneJson(payload));
        }
    } catch { /* cache is optional */ }

    try {
        if (typeof c?.reloadWorldInfoEditor === 'function') {
            const selectEl = document.getElementById('world_editor_select');
            const selectedText = selectEl?.options?.[selectEl.selectedIndex]?.text || '';
            if (selectedText === bookName) await c.reloadWorldInfoEditor(bookName, true);
        }
    } catch { /* editor refresh is optional */ }
}

async function ensureWorldBookExists(bookName) {
    const books = await listAllWorldBooks();
    // Không tra được thì tuyệt đối không ghi sổ rỗng: sổ có thể đang chứa dữ liệu. Lần ghi nội dung sau đó tự tạo tệp nếu thiếu
    if (!books || books.includes(bookName)) return;
    await apiPost('/api/worldinfo/edit', { name: bookName, data: { entries: {} } });
    const c = ctx();
    try {
        if (typeof c?.updateWorldInfoList === 'function') await c.updateWorldInfoList();
    } catch { /* ignore */ }
}

function updateChatLorebookIcon(bound) {
    try {
        const btn = document.querySelector('.chat_lorebook_button');
        if (btn) btn.classList.toggle('world_set', Boolean(bound));
    } catch { /* ignore */ }
}

async function persistChatMetadata(c) {
    if (typeof c?.saveMetadata === 'function') await c.saveMetadata();
    else if (typeof c?.saveChat === 'function') await c.saveChat();
}

async function verifyMetadataPersisted(c, expectedBookName, expectedEntryCount) {
    const info = getChatInfo(c);
    if (!info.chatKey) return false;
    try {
        let chatData = null;
        if (info.isGroup && info.groupId) {
            // Máy chủ tìm tệp theo mã cuộc trò chuyện, không theo mã nhóm
            chatData = await apiPost('/api/chats/group/get', { id: info.chatId });
        } else if (info.avatar && info.chatId) {
            const fileName = info.chatId.replace(/\.jsonl$/i, '');
            chatData = await apiPost('/api/chats/get', {
                ch_name: info.charName,
                file_name: fileName,
                avatar_url: info.avatar,
            });
        }
        if (!Array.isArray(chatData) || !chatData.length) return false;
        const meta = chatData[0]?.chat_metadata || chatData[0];
        const snap = meta?.[META_SNAPSHOT_KEY];
        if (!snap || typeof snap.entries !== 'object') return false;
        if (meta?.world_info !== expectedBookName) return false;
        return countEntries(snap.entries) === expectedEntryCount;
    } catch (e) {
        warn('unified book: verify persisted metadata failed', e);
        return false;
    }
}

function cleanupRubyRegistryBook(bookName) {
    try {
        const reg = ctx()?.extensionSettings?.RubyAnalyzer?.generatedChatBooks;
        if (!reg || typeof reg !== 'object') return false;
        let changed = false;
        for (const [k, v] of Object.entries(reg)) {
            if (v && v.chatBookName === bookName) {
                delete reg[k];
                changed = true;
            }
        }
        if (changed && typeof ctx()?.saveSettingsDebounced === 'function') ctx().saveSettingsDebounced();
        return changed;
    } catch {
        return false;
    }
}

export async function deleteWorldBook(bookName) {
    if (!bookName || bookName === cfg.bookName) return false;
    const bound = String(ctx()?.chatMetadata?.world_info || '').trim();
    if (bound === bookName) throw new Error('Cuộc trò chuyện hiện tại đang dùng sổ thế giới này, đã bỏ qua việc xóa');
    await apiPost('/api/worldinfo/delete', { name: bookName });
    cleanupRubyRegistryBook(bookName);
    const c = ctx();
    try {
        if (typeof c?.updateWorldInfoList === 'function') await c.updateWorldInfoList();
    } catch { /* ignore */ }
    return true;
}

export function runSerialized(fn) {
    const next = opQueue.then(fn, fn);
    opQueue = next.catch((e) => {
        warn('unified book: queue task failed', e);
    });
    return next;
}

export async function activateCurrentChat(reason = 'chat_changed') {
    const c0 = ctx();
    const targetKey = getChatInfo(c0).chatKey;

    if (!cfg.enabled) {
        // Khi tắt chuyển nóng, nếu trò chuyện hiện tại vẫn đang gắn sổ thống nhất thì khôi phục thành sổ độc lập trước:
        // nếu không nhiều cuộc trò chuyện sẽ tiếp tục dùng chung một sổ vật lý mà không chuyển nữa — gây rủi ro lẫn dữ liệu bản lưu sau khi tắt.
        if (c0?.chatMetadata && String(c0.chatMetadata.world_info || '').trim() === cfg.bookName) {
            await detachCurrentSaveToStandaloneBook();
        }
        setStatus({ state: 'disabled', message: 'Chuyển nóng một sổ đã tắt (dùng sổ độc lập mỗi trò chuyện)', chatKey: targetKey });
        return;
    }
    if (!c0 || !targetKey || !c0.chatMetadata) {
        activeChatKey = '';
        setStatus({ state: 'idle', message: 'Hiện chưa mở cuộc trò chuyện cụ thể', chatKey: '', entryCount: 0 });
        return;
    }

    const currentBound = String(c0.chatMetadata.world_info || '').trim();
    const isOldRuby = isRubyOldBook(currentBound);
    const isCustom = Boolean(currentBound && currentBound !== cfg.bookName && !isOldRuby);

    if (isCustom && cfg.protectCustomBook) {
        activeChatKey = '';
        setStatus({
            state: 'protected',
            message: `Đã bảo vệ sổ trò chuyện tùy chỉnh: ${currentBound}`,
            chatKey: targetKey,
            entryCount: 0,
        });
        return;
    }

    if (!currentBound) {
        c0.chatMetadata.world_info = cfg.bookName;
    }

    return runSerialized(async () => {
        const c = ctx();
        if (!c || getChatInfo(c).chatKey !== targetKey || !c.chatMetadata) return;

        isSwapping = true;
        try {
            await ensureWorldBookExists(cfg.bookName);

            let targetEntries = {};
            let metaChanged = false;
            let migratedBook = '';

            const existingSnap = c.chatMetadata[META_SNAPSHOT_KEY];
            const now = Date.now();

            if (isOldRuby && cfg.autoMigrateOldRuby) {
                const oldEntries = await readWorldBookEntries(currentBound);
                if (oldEntries !== null) {
                    targetEntries = oldEntries;
                    migratedBook = currentBound;
                } else if (existingSnap && typeof existingSnap.entries === 'object') {
                    targetEntries = cloneJson(existingSnap.entries);
                }
                c.chatMetadata[META_SNAPSHOT_KEY] = {
                    version: 1,
                    updatedAt: now,
                    entries: cloneJson(targetEntries),
                    migratedFrom: migratedBook || existingSnap?.migratedFrom || '',
                };
                c.chatMetadata.world_info = cfg.bookName;
                metaChanged = true;
            } else if (existingSnap && typeof existingSnap.entries === 'object') {
                targetEntries = cloneJson(existingSnap.entries);
                if (reason === 'init' && currentBound === cfg.bookName && countEntries(targetEntries) === 0) {
                    const liveEntries = await readWorldBookEntries(cfg.bookName);
                    if (liveEntries && countEntries(liveEntries) > 0) {
                        targetEntries = liveEntries;
                        c.chatMetadata[META_SNAPSHOT_KEY] = {
                            version: 1,
                            updatedAt: now,
                            entries: cloneJson(liveEntries),
                            migratedFrom: existingSnap.migratedFrom || '',
                        };
                        metaChanged = true;
                    }
                }
                if (c.chatMetadata.world_info !== cfg.bookName) {
                    c.chatMetadata.world_info = cfg.bookName;
                    metaChanged = true;
                }
            } else {
                if (reason === 'init' && currentBound === cfg.bookName) {
                    const liveEntries = await readWorldBookEntries(cfg.bookName);
                    if (liveEntries && countEntries(liveEntries) > 0) targetEntries = liveEntries;
                }
                c.chatMetadata[META_SNAPSHOT_KEY] = {
                    version: 1,
                    updatedAt: now,
                    entries: cloneJson(targetEntries),
                    migratedFrom: '',
                };
                c.chatMetadata.world_info = cfg.bookName;
                metaChanged = true;
            }

            await writeWorldBookEntries(cfg.bookName, targetEntries);

            if (metaChanged) await persistChatMetadata(c);

            updateChatLorebookIcon(true);
            activeChatKey = targetKey;

            const snapUpdatedAt = c.chatMetadata[META_SNAPSHOT_KEY]?.updatedAt || now;
            const snapMigratedFrom = c.chatMetadata[META_SNAPSHOT_KEY]?.migratedFrom || migratedBook || '';
            upsertIntegrationIndex(c, targetEntries, snapMigratedFrom, snapUpdatedAt);

            const n = countEntries(targetEntries);
            let deletedOldOk = false;

            if (migratedBook && cfg.deleteOldAfterMigrate) {
                const verified = await verifyMetadataPersisted(c, cfg.bookName, n);
                if (verified) {
                    try {
                        await deleteWorldBook(migratedBook);
                        deletedOldOk = true;
                    } catch (e) {
                        warn('unified book: delete migrated old book failed', migratedBook, e);
                    }
                } else {
                    toast(`Sổ cũ "${migratedBook}" đã được giữ lại: để tránh mất dữ liệu, không tự xóa khi chưa qua kiểm tra ghi đĩa`, 'warning');
                }
            }

            setStatus({
                state: 'active',
                message: migratedBook
                    ? `Đã di chuyển sổ cũ và gắn vào ô chứa thống nhất (${n} mục${deletedOldOk ? ', sổ cũ đã dọn an toàn' : ''})`
                    : `Đã gắn vào ô chứa thống nhất (${n} mục)`,
                chatKey: targetKey,
                entryCount: n,
                updatedAt: snapUpdatedAt,
            });

            if (migratedBook && reason !== 'silent') {
                toast(`Đã di chuyển ${n} bản ghi từ sổ cũ "${migratedBook}" vào băng lưu trữ hiện tại`, 'success');
            }
        } catch (e) {
            warn('unified book: activate failed', e);
            setStatus({ state: 'error', message: `Chuyển đổi thất bại: ${e.message || e}`, chatKey: targetKey });
        } finally {
            setTimeout(() => { isSwapping = false; }, 220);
        }
    });
}

export async function syncCurrentSlotFromBook(manual = false) {
    if (!cfg.enabled) return;
    if (isSwapping && !manual) return;

    const c0 = ctx();
    const targetKey = getChatInfo(c0).chatKey;
    if (!c0 || !targetKey || !c0.chatMetadata) return;
    if (c0.chatMetadata.world_info !== cfg.bookName) return;
    if (!manual && activeChatKey && targetKey !== activeChatKey) return;

    return runSerialized(async () => {
        const c = ctx();
        if (!c || getChatInfo(c).chatKey !== targetKey || !c.chatMetadata) return;
        if (c.chatMetadata.world_info !== cfg.bookName) return;

        const entries = await readWorldBookEntries(cfg.bookName);
        if (entries === null) return;

        const now = Date.now();
        const prevMigrated = c.chatMetadata[META_SNAPSHOT_KEY]?.migratedFrom || '';
        c.chatMetadata[META_SNAPSHOT_KEY] = {
            version: 1,
            updatedAt: now,
            entries: cloneJson(entries),
            migratedFrom: prevMigrated,
        };
        await persistChatMetadata(c);
        activeChatKey = targetKey;

        upsertIntegrationIndex(c, entries, prevMigrated, now);

        const n = countEntries(entries);
        setStatus({
            state: 'active',
            message: `Đã đồng bộ ô chứa bản lưu hiện tại (${n} mục)`,
            chatKey: targetKey,
            entryCount: n,
            updatedAt: now,
        });

        if (manual) toast(`Đã đồng bộ ${n} bản ghi vào bản lưu trò chuyện hiện tại`, 'success');
    });
}

export function scheduleSync() {
    if (!cfg.enabled || isSwapping) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
        syncTimer = null;
        syncCurrentSlotFromBook(false);
    }, 320);
}

export async function clearCurrentSlot() {
    const c0 = ctx();
    const targetKey = getChatInfo(c0).chatKey;
    if (!c0 || !targetKey || !c0.chatMetadata) {
        toast('Vui lòng mở một bản lưu trò chuyện trước', 'warning');
        return;
    }

    return runSerialized(async () => {
        const c = ctx();
        if (!c || getChatInfo(c).chatKey !== targetKey || !c.chatMetadata) return;
        isSwapping = true;
        try {
            const now = Date.now();
            await ensureWorldBookExists(cfg.bookName);
            await writeWorldBookEntries(cfg.bookName, {});
            c.chatMetadata[META_SNAPSHOT_KEY] = {
                version: 1,
                updatedAt: now,
                entries: {},
                migratedFrom: '',
            };
            c.chatMetadata.world_info = cfg.bookName;
            await persistChatMetadata(c);
            updateChatLorebookIcon(true);
            activeChatKey = targetKey;
            upsertIntegrationIndex(c, {}, '', now);
            setStatus({
                state: 'active',
                message: 'Ô chứa bản lưu hiện tại đã xóa trống (0 mục)',
                chatKey: targetKey,
                entryCount: 0,
                updatedAt: now,
            });
            toast('Ô chứa RUBY của bản lưu hiện tại đã xóa trống, các bản lưu khác không bị ảnh hưởng', 'success');
        } catch (e) {
            warn('unified book: clear slot failed', e);
            toast(`Xóa trống thất bại: ${e.message || e}`, 'error');
        } finally {
            setTimeout(() => { isSwapping = false; }, 220);
        }
    });
}

export async function detachCurrentSaveToStandaloneBook() {
    const c0 = ctx();
    const info = getChatInfo(c0);
    if (!c0 || !info.chatKey || !c0.chatMetadata) {
        toast('Vui lòng mở một bản lưu trò chuyện trước', 'warning');
        return;
    }

    return runSerialized(async () => {
        const c = ctx();
        if (!c || getChatInfo(c).chatKey !== info.chatKey || !c.chatMetadata) return;
        isSwapping = true;
        try {
            let entries = c.chatMetadata[META_SNAPSHOT_KEY]?.entries || {};
            if (c.chatMetadata.world_info === cfg.bookName) {
                const live = await readWorldBookEntries(cfg.bookName);
                if (live !== null) entries = live;
            }
            const safeChar = info.charName.replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 24) || 'Bản lưu';
            const shortId = info.chatId.replace(/[\\/:*?"<>|]/g, '').trim().slice(-16) || String(Date.now()).slice(-6);
            // Giữ nguyên họ tên "ruby-…·剧情分析" của tiện ích để công cụ dọn sổ cũ nhận diện được; thêm hậu tố "还原" tránh ghi đè sổ gốc
            const standaloneName = `ruby-${safeChar}·剧情分析·${shortId}·还原`;

            await ensureWorldBookExists(standaloneName);
            await writeWorldBookEntries(standaloneName, entries);

            c.chatMetadata.world_info = standaloneName;
            await persistChatMetadata(c);
            updateChatLorebookIcon(true);
            activeChatKey = '';

            setStatus({
                state: 'protected',
                message: `Đã khôi phục thành sổ độc lập: ${standaloneName} (${countEntries(entries)} mục)`,
                chatKey: info.chatKey,
                entryCount: countEntries(entries),
            });
            toast(`Đã xuất và gắn sổ thế giới độc lập "${standaloneName}"`, 'success');
        } catch (e) {
            warn('unified book: detach failed', e);
            toast(`Khôi phục thất bại: ${e.message || e}`, 'error');
        } finally {
            setTimeout(() => { isSwapping = false; }, 220);
        }
    });
}

export async function exportBackupJson() {
    const c = ctx();
    const info = getChatInfo(c);
    let currentEntries = c?.chatMetadata?.[META_SNAPSHOT_KEY]?.entries || {};
    if (c && info.chatKey && c.chatMetadata?.world_info === cfg.bookName) {
        const live = await readWorldBookEntries(cfg.bookName);
        if (live !== null) currentEntries = live;
    }
    const payload = {
        schema: 'ruby-unified-chatbook-backup',
        version: 2,
        exportedAt: new Date().toISOString(),
        cfg: cloneJson(cfg),
        index: loadIndex(),
        currentChatSnapshot: info.chatKey
            ? {
                chatKey: info.chatKey,
                charName: info.charName,
                chatId: info.chatId,
                migratedFrom: c?.chatMetadata?.[META_SNAPSHOT_KEY]?.migratedFrom || '',
                entries: cloneJson(currentEntries),
            }
            : null,
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const pad = (n) => String(n).padStart(2, '0');
    const d = new Date();
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
    a.href = url;
    a.download = `RUBY_SaoLuuSoThongNhat_${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Đã tải xuống JSON sao lưu', 'success');
}

export async function importBackupJson(file) {
    if (!file) return;
    try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (!parsed || parsed.schema !== 'ruby-unified-chatbook-backup') {
            toast('Không phải tệp sao lưu sổ thống nhất RUBY hợp lệ', 'error');
            return;
        }
        if (parsed.cfg && typeof parsed.cfg === 'object') saveCfg(parsed.cfg);
        if (parsed.index && typeof parsed.index === 'object') {
            const merged = mergeIndexMaps(loadIndex(), parsed.index);
            saveIndex(merged);
        }

        const snap = parsed.currentChatSnapshot;
        const c = ctx();
        const info = getChatInfo(c);
        // Chỉ ghi ngược ảnh chụp và gắn sổ thống nhất khi chế độ sổ thống nhất đang bật; nếu không sẽ gắn nhầm bản lưu thường vào sổ vật lý thống nhất
        if (snap && snap.entries && typeof snap.entries === 'object' && c && info.chatKey && c.chatMetadata && cfg.enabled) {
            const cnt = countEntries(snap.entries);
            const ok = window.confirm(
                `Bản sao lưu chứa ${cnt} mục phân tích của "${snap.charName || 'Bản lưu'}".\nCó khôi phục các mục này vào bản lưu đang mở hiện tại (${info.charName}) không?`
            );
            if (ok) {
                await runSerialized(async () => {
                    isSwapping = true;
                    try {
                        const now = Date.now();
                        await ensureWorldBookExists(cfg.bookName);
                        await writeWorldBookEntries(cfg.bookName, snap.entries);
                        c.chatMetadata[META_SNAPSHOT_KEY] = {
                            version: 1,
                            updatedAt: now,
                            entries: cloneJson(snap.entries),
                            migratedFrom: snap.migratedFrom || '',
                        };
                        c.chatMetadata.world_info = cfg.bookName;
                        await persistChatMetadata(c);
                        updateChatLorebookIcon(true);
                        activeChatKey = info.chatKey;
                        upsertIntegrationIndex(c, snap.entries, snap.migratedFrom || '', now);
                        setStatus({
                            state: 'active',
                            message: `Đã khôi phục từ sao lưu (${cnt} mục)`,
                            chatKey: info.chatKey,
                            entryCount: cnt,
                            updatedAt: now,
                        });
                    } finally {
                        setTimeout(() => { isSwapping = false; }, 220);
                    }
                });
            }
        }
        toast('Khôi phục sao lưu hoàn tất', 'success');
    } catch (e) {
        warn('unified book: import backup failed', e);
        toast(`Khôi phục thất bại: ${e.message || e}`, 'error');
    }
}

export async function scanOldRubyBooks() {
    const allBooks = await listAllWorldBooks() || [];
    const c = ctx();
    const reg = c?.extensionSettings?.RubyAnalyzer?.generatedChatBooks || {};

    const bookMap = new Map();
    for (const name of allBooks) {
        if (isRubyOldBook(name)) {
            bookMap.set(name, { name, fromRegistry: false, chatId: '', avatar: '', charName: '', orphan: null });
        }
    }
    for (const [k, info] of Object.entries(reg)) {
        const bName = String(info?.chatBookName || '').trim();
        if (!bName || bName === cfg.bookName) continue;
        if (!allBooks.includes(bName)) continue;
        bookMap.set(bName, {
            name: bName,
            fromRegistry: true,
            chatId: String(info?.chatId || k || ''),
            avatar: String(info?.characterAvatar || ''),
            charName: String(info?.characterName || ''),
            orphan: null,
        });
    }

    const avatarCache = new Map();
    for (const item of bookMap.values()) {
        if (!item.avatar || !item.chatId) continue;
        if (!avatarCache.has(item.avatar)) {
            try {
                const chats = await apiPost('/api/characters/chats', { avatar_url: item.avatar });
                const ids = new Set();
                if (Array.isArray(chats)) {
                    for (const ch of chats) {
                        const fn = String(ch?.file_name || ch?.file_id || '');
                        if (fn) {
                            ids.add(fn);
                            ids.add(fn.replace(/\.jsonl$/i, ''));
                        }
                    }
                }
                avatarCache.set(item.avatar, ids);
            } catch {
                avatarCache.set(item.avatar, null);
            }
        }
        const existingIds = avatarCache.get(item.avatar);
        if (existingIds) {
            const cleanId = item.chatId.replace(/\.jsonl$/i, '');
            item.orphan = !existingIds.has(item.chatId) && !existingIds.has(cleanId);
        }
    }

    return Array.from(bookMap.values()).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
}

export function initUnifiedBook() {
    if (initialized) return;
    initialized = true;

    const c = ctx();
    const es = c?.eventSource;
    const et = c?.eventTypes;

    if (es && et?.CHAT_CHANGED) {
        es.on(et.CHAT_CHANGED, () => {
            activeChatKey = '';
            if (syncTimer) {
                clearTimeout(syncTimer);
                syncTimer = null;
            }
            void activateCurrentChat('chat_changed');
        });
    }
    if (es && et?.WORLDINFO_UPDATED) {
        es.on(et.WORLDINFO_UPDATED, (name) => {
            if (!cfg.enabled || isSwapping) return;
            if (!name || name === cfg.bookName) scheduleSync();
        });
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('ruby:chatbooks-changed', () => {
            if (!cfg.enabled || isSwapping) return;
            scheduleSync();
        });
        window.addEventListener('pagehide', () => {
            if (syncTimer) {
                clearTimeout(syncTimer);
                syncTimer = null;
            }
        }, { once: true });
    }

    // Đợi SillyTavern tải xong trò chuyện/sổ thế giới hiện tại rồi mới tiếp quản ô chứa; giữ đúng thứ tự khôi phục như kịch bản gốc
    setTimeout(() => {
        try {
            hydrateFromServerSettings();
            void activateCurrentChat('init');
        } catch (e) {
            warn('unified book: init failed', e);
        }
    }, 400);
}
