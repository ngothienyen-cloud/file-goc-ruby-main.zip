import { registerCardScript } from '../script-registry.js';
import { ctx, h } from '../env.js';
import { buildSexCombatDocument } from './sex-combat-view.js';

const SCRIPT_ID = 'sex-combat';
const PROMPT_REGEX_ID = 'ruby-sex-combat-v1';
const RENDER_REGEX_ID = 'ruby-sex-combat-render-v1';
const TAG = /^[A-Za-z][\w:-]{0,63}$/;
const DEFAULTS = {
    enabled: false,
    defaultJudgment: true,
    preSceneProtocol: false,
    trigger: { tag: 'SceneInfo', field: '场景类型', value: 'NSFWH' },
    roster: { tag: 'SceneInfo', field: '在场角色' },
    rosterFormat: 'yaml-list',
    actionTag: 'report',
    marker: 'xingdou',
    markerAnchor: 'report',
    markerPlacement: 'after-anchor-end',
    defaultExperience: 10,
    characters: [],
};

function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeName(value) {
    return String(value ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase();
}

function experience(value, fallback = 10) {
    return (typeof value === 'number' || (typeof value === 'string' && value.trim()))
        && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : fallback;
}

function tag(value, fallback) {
    return typeof value === 'string' && TAG.test(value.trim()) ? value.trim() : fallback;
}

function text(value, fallback) {
    return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

/** Detached, JSON-safe script settings. Runtime and UI share these defaults. */
export function normalizeSexCombatConfig(input = {}) {
    const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const trigger = {
        tag: tag(source.trigger?.tag, DEFAULTS.trigger.tag),
        field: text(source.trigger?.field, DEFAULTS.trigger.field),
        value: text(source.trigger?.value, DEFAULTS.trigger.value),
    };
    const roster = { tag: tag(source.roster?.tag, DEFAULTS.roster.tag), field: text(source.roster?.field, DEFAULTS.roster.field) };
    const actionTag = tag(source.actionTag, DEFAULTS.actionTag);
    let marker = tag(source.marker, DEFAULTS.marker);
    const reserved = [trigger.tag, actionTag, roster.tag].map((name) => name.toLowerCase());
    if (reserved.includes(marker.toLowerCase())) marker = ['xingdou', 'ruby-sex-combat-marker', 'ruby-sex-combat-marker-2', 'ruby-sex-combat-marker-3'].find((name) => !reserved.includes(name));
    const defaultExperience = experience(source.defaultExperience);
    const seen = new Set();
    const characters = [];
    for (const entry of Array.isArray(source.characters) ? source.characters : []) {
        const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
        const key = normalizeName(name);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        characters.push({ name, experience: experience(entry.experience, defaultExperience) });
    }
    return {
        enabled: source.enabled === true,
        defaultJudgment: typeof source.defaultJudgment === 'boolean' ? source.defaultJudgment : true,
        preSceneProtocol: source.preSceneProtocol === true,
        trigger,
        roster,
        rosterFormat: ['yaml-list', 'json', 'loose'].includes(source.rosterFormat) ? source.rosterFormat : DEFAULTS.rosterFormat,
        actionTag,
        marker,
        markerAnchor: source.markerAnchor === 'trigger' || source.markerAnchor === trigger.tag ? 'trigger' : 'report',
        markerPlacement: 'after-anchor-end',
        defaultExperience,
        characters,
    };
}

function validate(config) {
    const errors = [];
    for (const [label, name] of [['Kích hoạt', config.trigger?.tag], ['Danh sách nhân vật', config.roster?.tag], ['Hành động', config.actionTag], ['Đánh dấu', config.marker]]) {
        if (!TAG.test(String(name || ''))) errors.push(`Định dạng tên thẻ XML ${label} không hợp lệ`);
    }
    if (!String(config.trigger?.field || '').trim()) errors.push('Trường kích hoạt không được để trống');
    if (!String(config.trigger?.value || '').trim()) errors.push('Giá trị kích hoạt không được để trống');
    if (!String(config.roster?.field || '').trim()) errors.push('Trường nhân vật không được để trống');
    if (!['yaml-list', 'json', 'loose'].includes(config.rosterFormat)) errors.push('Định dạng danh sách nhân vật không hợp lệ');
    if (!['trigger', 'report'].includes(config.markerAnchor)) errors.push('Vui lòng chọn chèn sau khi đóng khối kích hoạt hoặc báo cáo hành động');
    if ([config.trigger?.tag, config.roster?.tag, config.actionTag].some((name) => String(name).toLowerCase() === String(config.marker).toLowerCase())) {
        errors.push('Tên đánh dấu không được trùng với thẻ phân tích');
    }
    if (experience(config.defaultExperience, -1) < 0) errors.push('Kinh nghiệm mặc định phải là số hữu hạn không âm');
    const seen = new Set();
    for (const entry of config.characters || []) {
        const key = normalizeName(entry.name);
        if (!key) errors.push('Tên nhân vật không được để trống');
        else if (seen.has(key)) errors.push(`Nhân vật bị trùng: ${entry.name}`);
        seen.add(key);
        if (experience(entry.experience, -1) < 0) errors.push(`Kinh nghiệm không hợp lệ: ${entry.name || '(tên trống)'}`);
    }
    return errors;
}

// Preserve offsets while excluding examples and comments from structural matching.
function maskExamples(source) {
    return source.replace(/^[ \t]*(`{3,}|~{3,})[^\r\n]*(?:\r?\n|$)[\s\S]*?(?:^[ \t]*\1[ \t]*(?=\r?$)|(?![\s\S]))/gm,
        (match) => match.replace(/[^\r\n]/g, ' '))
        .replace(/<(think|thinking|analysis|reasoning)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, (match) => match.replace(/[^\r\n]/g, ' '))
        .replace(/<!--[^]*?-->|(`+)[^\r\n]*?\1/g, (match) => match.replace(/[^\r\n]/g, ' '));
}

export function extractSexCombatBlocks(source, name) {
    const pattern = escapeRegex(name);
    const view = maskExamples(source);
    const token = new RegExp(`<(${pattern})(?=[\\s>])[^>]*>|<\\/${pattern}\\s*>`, 'gi');
    const result = [];
    let start = null;
    for (const match of view.matchAll(token)) {
        if (match[1]) start = match.index + match[0].length;
        else if (start !== null) {
            result.push({ content: source.slice(start, match.index), end: match.index + match[0].length });
            start = null;
        }
    }
    return result;
}

function blocks(source, name, accept = (block) => Boolean(block.content.trim())) {
    return extractSexCombatBlocks(source, name).reverse().find(accept) || null;
}

function scalar(value) {
    const raw = String(value).trim();
    if (raw.startsWith('"') && raw.endsWith('"')) {
        try { return JSON.parse(raw); } catch { return raw; }
    }
    if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1).replace(/''/g, "'");
    return raw.replace(/[ \t]+#.*$/, '').trim();
}

function field(block, name) {
    if (!block) return { found: false, value: null };
    const body = maskExamples(block.content).trim();
    if (body.startsWith('{')) {
        try {
            const data = JSON.parse(body);
            // Duplicate keys are ambiguous even though JSON.parse accepts the last value.
            const key = escapeRegex(JSON.stringify(name));
            const count = [...body.matchAll(new RegExp(`${key}\\s*:`, 'g'))].length;
            return { found: Object.hasOwn(data, name) && count === 1, value: data[name] };
        } catch { return { found: false, value: null }; }
    }
    const key = escapeRegex(name);
    const rows = body.split(/\r?\n/);
    const re = new RegExp(`^([\\t ]*)(?:${key}|"${key}"|'${key}')[\\t ]*[:：][\\t ]*(.*)$`);
    const matches = rows.map((row, index) => ({ match: row.match(re), index })).filter((item) => item.match);
    if (matches.length !== 1) return { found: false, value: null };
    const { match, index } = matches[0];
    const lines = [match[2]];
    for (let i = index + 1; i < rows.length; i++) {
        const row = rows[i];
        if (!row.trim()) { lines.push(''); continue; }
        const indent = row.match(/^[\t ]*/)[0].length;
        if (indent <= match[1].length && /^\s*[^:：]+[:：]/.test(row) && !/^\s*-\s/.test(row)) break;
        lines.push(row);
    }
    return { found: true, value: lines.join('\n').trim() };
}

function rosterNames(value, format) {
    let values;
    if (Array.isArray(value)) values = value;
    else if (format === 'json') {
        try { values = JSON.parse(String(value)); } catch { return null; }
    } else if (format === 'yaml-list') {
        const raw = String(value ?? '').trim();
        if (!raw || raw === '[]') return [];
        if (raw.startsWith('[')) {
            try { values = JSON.parse(raw); } catch {
                if (!raw.endsWith(']')) return null;
                const items = raw.slice(1, -1).match(/'(?:''|[^'])*'|"(?:\\.|[^"\\])*"|[^,]+/g) || [];
                values = items.map((item) => scalar(item));
            }
        } else {
            const rows = raw.split(/\r?\n/).map((row) => row.trim()).filter((row) => row && !row.startsWith('#'));
            values = rows.map((row) => scalar(row.replace(/^-\s+/, '')));
        }
    } else values = String(value ?? '').split(/[,，;；\r\n]+/);
    if (!Array.isArray(values) || values.some((entry) => typeof entry !== 'string')) return null;
    const seen = new Set();
    return values.map((entry) => String(scalar(entry)).split('|', 1)[0].trim()).filter((name) => {
        const key = normalizeName(name);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

/** Read data only: never evaluate character-supplied JS, YAML constructors or HTML. */
export function parseSexCombatScene(text, input = {}) {
    const config = normalizeSexCombatConfig(input);
    const source = String(text ?? '');
    const triggerBlock = blocks(source, config.trigger.tag, (block) => {
        const trigger = field(block, config.trigger.field);
        if (!trigger.found || typeof trigger.value !== 'string') return false;
        if (config.roster.tag.toLowerCase() !== config.trigger.tag.toLowerCase()) return true;
        const roster = field(block, config.roster.field);
        return roster.found && rosterNames(roster.value, config.rosterFormat) !== null;
    });
    const trigger = field(triggerBlock, config.trigger.field);
    const roster = field(config.roster.tag.toLowerCase() === config.trigger.tag.toLowerCase() ? triggerBlock : blocks(source, config.roster.tag, (block) => {
        const value = field(block, config.roster.field);
        return value.found && rosterNames(value.value, config.rosterFormat) !== null;
    }), config.roster.field);
    const names = roster.found ? rosterNames(roster.value, config.rosterFormat) : null;
    const report = blocks(source, config.actionTag);
    const errors = [];
    if (!triggerBlock || !trigger.found || typeof trigger.value !== 'string') errors.push('Khối kích hoạt hoặc trường kích hoạt bị thiếu, trùng lặp hoặc không hợp lệ');
    if (names === null) errors.push('Trường nhân vật bị thiếu, trùng lặp hoặc định dạng danh sách không hợp lệ');
    const value = trigger.found && typeof trigger.value === 'string' ? String(scalar(trigger.value)).trim() : null;
    const triggered = value === config.trigger.value;
    return {
        valid: errors.length === 0,
        active: config.enabled && triggered && errors.length === 0,
        triggered,
        value,
        roster: names || [],
        characters: names ? [...names] : [],
        report: report ? report.content.trim() : null,
        actionBlock: report ? report.content.trim() : null,
        errors,
    };
}

/** One owned closing marker after one complete anchor; no tail fallback. */
export function syncSexCombatMarkers(text, input = {}) {
    const config = normalizeSexCombatConfig(input);
    const source = String(text ?? '');
    const re = new RegExp(`<\\/${escapeRegex(config.marker)}\\s*>`, 'gi');
    const matches = [...maskExamples(source).matchAll(re)];
    let clean = source;
    for (const match of matches.reverse()) clean = clean.slice(0, match.index) + clean.slice(match.index + match[0].length);
    if (!parseSexCombatScene(clean, config).active) return clean;
    const anchor = blocks(clean, config.markerAnchor === 'trigger' ? config.trigger.tag : config.actionTag);
    if (!anchor) return clean;
    const before = clean.slice(0, anchor.end).replace(/[ \t\r\n]*$/, '');
    const after = clean.slice(anchor.end).replace(/^[ \t\r\n]*/, '');
    return before + '\n' + `</${config.marker}>` + (after ? '\n' + after : '');
}

export function sexCombatLevelName(value) {
    if (value >= 100) return 'Mị ma';
    if (value >= 50) return 'Lão luyện';
    if (value >= 25) return 'Có kinh nghiệm';
    if (value >= 10) return 'Tân thủ';
    return 'Thuần khiết';
}

/** Stable IDs replace only owned entries; unrelated card Regex are untouched. */
export function buildSexCombatRegexScripts(existing, input = {}) {
    const config = normalizeSexCombatConfig(input);
    const common = {
        findRegex: `/<\\/${escapeRegex(config.marker)}\\s*>/gi`,
        trimStrings: [], placement: [2], disabled: !config.enabled,
        runOnEdit: true, substituteRegex: 0, minDepth: null, maxDepth: null,
    };
    const panel = buildSexCombatDocument(config);
    const owned = new Map([
        [PROMPT_REGEX_ID, { ...common, id: PROMPT_REGEX_ID, scriptName: 'RUBY 性斗标记（prompt 剥除）', replaceString: '', markdownOnly: false, promptOnly: true }],
        [RENDER_REGEX_ID, { ...common, id: RENDER_REGEX_ID, scriptName: 'RUBY Bảng tình triều (HTML iframe đầy đủ)', replaceString: '```html\n' + panel.replace(/\$/g, '\\$') + '\n```', markdownOnly: true, promptOnly: false }],
    ]);
    const hiddenTags = [...new Set([config.trigger.tag, config.roster.tag, config.actionTag].map((name) => escapeRegex(name)))];
    owned.set('ruby-sex-combat-blocks-display-v1', {
        ...common,
        id: 'ruby-sex-combat-blocks-display-v1',
        scriptName: 'RUBY Khối cảnh & hành động đấu tình (chỉ ẩn hiển thị)',
        findRegex: `/<(${hiddenTags.join('|')})(?=[\\s>])[^>]*>[\\s\\S]*?<\\/\\1\\s*>/gi`,
        replaceString: '', markdownOnly: true, promptOnly: false,
    });
    const result = [];
    for (const entry of Array.isArray(existing) ? existing : []) {
        if (owned.has(entry?.id) || [PROMPT_REGEX_ID, RENDER_REGEX_ID, 'ruby-sex-combat-blocks-display-v1'].includes(entry?.id)) {
            if (owned.has(entry.id)) { result.push(owned.get(entry.id)); owned.delete(entry.id); }
        } else result.push(structuredClone(entry));
    }
    return result.concat([...owned.values()]);
}

export function isSexCombatRegexReady(character, settings, input = {}) {
    const config = normalizeSexCombatConfig(input);
    if (!config.enabled || !character?.avatar || settings?.disabledExtensions?.includes('regex')) return false;
    if (!settings?.character_allowed_regex?.includes(character.avatar)) return false;
    const enabled = new Set((character.data?.extensions?.regex_scripts || []).filter((entry) => !entry?.disabled).map((entry) => entry?.id));
    return enabled.has(PROMPT_REGEX_ID) && enabled.has(RENDER_REGEX_ID);
}

export function isSexCombatRegexMetadataReady(character, settings, input = {}) {
    const config = normalizeSexCombatConfig(input);
    if (!character?.avatar || settings?.disabledExtensions?.includes('regex')) return false;
    if (!settings?.character_allowed_regex?.includes(character.avatar)) return false;
    const enabled = new Set((character.data?.extensions?.regex_scripts || []).filter((entry) => !entry?.disabled).map((entry) => entry?.id));
    return enabled.has(PROMPT_REGEX_ID) && enabled.has(RENDER_REGEX_ID);
}

async function installRegex(input, target) {
    const c = ctx();
    const characterId = c?.characterId;
    const character = c?.characters?.[characterId];
    if (characterId === undefined || characterId === null || !character || typeof c?.writeExtensionField !== 'function') {
        throw new Error('Vui lòng cài đặt Regex trong cuộc trò chuyện của thẻ nhân vật hỗ trợ ghi ngược.');
    }
    if (!target?.avatar || target.avatar !== character.avatar) {
        throw new Error('Thẻ nhân vật đã bị chuyển đổi, vui lòng cài đặt lại Regex trên thẻ nhân vật đích.');
    }
    const settings = c.extensionSettings;
    if (!settings) throw new Error('Không thể đọc thiết lập cấp quyền Scoped Regex; vui lòng bật thủ công cho nhân vật này trong cài đặt tiện ích Regex.');
    if (settings.disabledExtensions?.includes('regex')) throw new Error('Tiện ích Regex hiện đang bị tắt toàn cục, vui lòng bật Regex trong cài đặt tiện ích ST trước.');
    const scripts = buildSexCombatRegexScripts(character.data?.extensions?.regex_scripts, input);
    await c.writeExtensionField(characterId, 'regex_scripts', scripts);
    const current = ctx();
    if (current?.characters?.[current?.characterId]?.avatar !== target.avatar) {
        throw new Error('Thẻ nhân vật bị chuyển đổi trong lúc ghi, Regex đã được ghi vào thẻ nhân vật gốc; nhân vật hiện tại chưa được cấp quyền, vui lòng quay lại thẻ gốc để kiểm tra.');
    }
    character.data ||= {};
    character.data.extensions ||= {};
    character.data.extensions.regex_scripts = scripts;
    settings.character_allowed_regex ||= [];
    if (!settings.character_allowed_regex.includes(character.avatar)) {
        settings.character_allowed_regex.push(character.avatar);
        c.saveSettingsDebounced?.();
    }
}

function buildConfigPanel(root, context, current, message = '') {
    const config = normalizeSexCombatConfig(current ?? context.data?.cardScripts?.[SCRIPT_ID]);
    const currentContext = ctx();
    const regexReady = isSexCombatRegexReady(currentContext?.characters?.[currentContext?.characterId], currentContext?.extensionSettings, config);
    const input = (id, label, value, type = 'text') => `<label class="form-row"><span class="form-label">${label}</span><input id="${id}" class="w200" type="${type}" ${type === 'number' ? 'min="0" step="any"' : ''} value="${h(value)}"></label>`;
    root.innerHTML = `<div class="form-section"><div class="form-header blue">Đấu tình đa dụng</div><div class="form-body">
        <p class="tip">Máy trạng thái Ruby phụ trách kết toán; Scoped Regex phụ trách hiển thị UI nhỏ trong tin nhắn và tước bỏ dấu kết thúc khỏi prompt của mô hình. Khi cài đặt chỉ cấp quyền scoped Regex cho nhân vật hiện tại, không bật lại tiện ích Regex đang bị tắt toàn cục.</p>
        <div id="sc-regex-status" class="status-box ${regexReady ? '' : 'error'}">UI nhỏ trong tin nhắn & lọc dấu: ${regexReady ? 'Đã bật' : 'Chưa bật; nhấn Lưu và cài đặt Regex để có hiệu lực'}</div>
        <label class="form-row"><span class="form-label">Bật kịch bản</span><input id="sc-enabled" type="checkbox" ${config.enabled ? 'checked' : ''}></label>
        <div class="form-header blue">Phán định kích hoạt</div>
        ${input('sc-trigger-tag', 'Thẻ XML', config.trigger.tag)}${input('sc-trigger-field', 'Trường', config.trigger.field)}${input('sc-trigger-value', 'Giá trị kích hoạt', config.trigger.value)}
        <label class="form-row"><span class="form-label">Đèn xanh dương phán định mặc định</span><input id="sc-default-judgment" type="checkbox" ${config.defaultJudgment ? 'checked' : ''}></label>
        <button type="button" id="sc-judgment" class="btn outline small">${config.defaultJudgment ? 'Tắt' : 'Bật'} đèn xanh dương phán định mặc định và lưu</button>
        <p class="tip">Mục đèn xanh dương do runtime RUBY cài đặt và bật/tắt; tại đây lưu cấu hình defaultJudgment.</p>
        <div class="form-header blue">Phân tích nhân vật hiện tại</div>
        ${input('sc-roster-tag', 'Thẻ XML', config.roster.tag)}${input('sc-roster-field', 'Trường nhân vật', config.roster.field)}
        <label class="form-row"><span class="form-label">Định dạng danh sách</span><select id="sc-roster-format">${[['yaml-list', 'Danh sách YAML'], ['json', 'Mảng JSON'], ['loose', 'Dấu phẩy / chấm phẩy / xuống dòng']].map(([value, label]) => `<option value="${value}" ${config.rosterFormat === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
        <p class="tip">YAML hỗ trợ tên xuống dòng có hoặc không có dấu gạch nối, có thể thêm |trang phục; JSON hỗ trợ mảng chuỗi. Khối XML bị trùng lặp hoặc chưa đóng sẽ không kích hoạt.</p>
        <div class="form-header blue">Báo cáo hành động & dấu hiển thị</div>
        ${input('sc-action-tag', 'XML hành động', config.actionTag)}${input('sc-marker', 'Tên dấu', config.marker)}
        <label class="form-row"><span class="form-label">Giao thức điều kiện tầng đầu thường trực</span><input id="sc-pre-scene-protocol" type="checkbox" ${config.preSceneProtocol ? 'checked' : ''}></label>
        <p class="tip">Mặc định tắt. Khi bật, ngay cả khi chưa vào cảnh cũng tiêm nhắc nhở khai báo có điều kiện để hỗ trợ tầng đầu xuất báo cáo hành động; khi tắt chỉ tiêm giao thức khai báo trong lúc ván đang diễn ra. Độc lập với đèn xanh dương phán định mặc định, sửa xong lưu cấu hình kịch bản sẽ có hiệu lực.</p>
        <label class="form-row"><span class="form-label">Điểm neo chèn</span><select id="sc-marker-anchor"><option value="report" ${config.markerAnchor === 'report' ? 'selected' : ''}>Sau khi đóng báo cáo hành động</option><option value="trigger" ${config.markerAnchor === 'trigger' ? 'selected' : ''}>Sau khi đóng XML kích hoạt</option></select></label>
        <p class="tip">Dấu chiếm riêng một dòng, chỉ chèn sau điểm neo đầy đủ đã chọn; không có điểm neo thì không chèn, không dự phòng. Khi cài đặt sẽ đồng bộ ẩn hiển thị trò chuyện của XML cảnh, nhân vật và hành động, văn bản gốc và prompt vẫn giữ nguyên. Sau khi đổi tên vui lòng cập nhật Regex.</p>
        <div class="form-header blue">Kinh nghiệm mặc định & sổ gốc nhân vật</div>
        ${input('sc-default-exp', 'Kinh nghiệm chưa đăng ký', config.defaultExperience, 'number')}<span id="sc-default-level">${sexCombatLevelName(config.defaultExperience)}</span>
        <div id="sc-character-list">${config.characters.map((entry, index) => `<div class="form-row" data-character="${index}"><input class="sc-name w200" aria-label="Tên nhân vật" value="${h(entry.name)}"><input class="sc-exp w120" aria-label="Số lần kinh nghiệm" type="number" min="0" step="any" value="${entry.experience}"><span class="sc-level">${sexCombatLevelName(entry.experience)}</span><button type="button" class="sc-del btn red small" data-index="${index}">Xóa</button></div>`).join('') || '<p class="tip">Nhân vật chưa đăng ký mặc định kinh nghiệm là 10, có thể điều chỉnh.</p>'}</div>
        <div class="form-row sc-character-add-row"><input id="sc-character-name" class="w200" aria-label="Tên nhân vật mới" placeholder="Tên nhân vật"><input id="sc-character-exp" class="w120" aria-label="Kinh nghiệm mới" type="number" min="0" step="any" value="${config.defaultExperience}"><span id="sc-new-level">${sexCombatLevelName(config.defaultExperience)}</span><button type="button" id="sc-character-add" class="btn outline small">Thêm nhân vật</button></div>
        <div class="btn-row sc-save-row"><button type="button" id="sc-save" class="btn blue">Lưu cấu hình kịch bản</button><button type="button" id="sc-install-regex" class="btn outline">Lưu và cài đặt / cập nhật Regex thẻ</button></div>
        <div id="sc-feedback" class="status-box" role="status">${h(message || 'Có thể thêm, sửa hoặc xóa liên tục nhân vật không giới hạn số lượng; hoàn tất nhấn Lưu. Cấp bậc hiển thị theo thời gian thực dựa trên kinh nghiệm.')}</div>
    </div></div>`;

    const value = (id) => root.querySelector(`#${id}`).value.trim();
    const checked = (id) => root.querySelector(`#${id}`).checked;
    const feedback = (message, failed = false) => {
        const node = root.querySelector('#sc-feedback');
        node.textContent = message;
        node.classList.toggle('error', failed);
    };
    function readForm() {
        return {
            ...config, enabled: checked('sc-enabled'), defaultJudgment: checked('sc-default-judgment'),
            preSceneProtocol: checked('sc-pre-scene-protocol'),
            trigger: { tag: value('sc-trigger-tag'), field: value('sc-trigger-field'), value: value('sc-trigger-value') },
            roster: { tag: value('sc-roster-tag'), field: value('sc-roster-field') },
            rosterFormat: value('sc-roster-format'), actionTag: value('sc-action-tag'), marker: value('sc-marker'),
            markerAnchor: value('sc-marker-anchor'), defaultExperience: value('sc-default-exp'),
            characters: [...root.querySelectorAll('[data-character]')].map((row) => ({ name: row.querySelector('.sc-name').value.trim(), experience: row.querySelector('.sc-exp').value })),
        };
    }
    let saving = false;
    async function saveDraft(draft, withRegex = false) {
        if (saving) return;
        const errors = validate(draft);
        if (errors.length) { feedback(errors.join('；'), true); return; }
        saving = true;
        try {
            const c = withRegex ? ctx() : null;
            const target = { avatar: c?.characters?.[c?.characterId]?.avatar };
            const next = normalizeSexCombatConfig(draft);
            const result = await context.save((scriptConfig) => { Object.assign(scriptConfig, next); });
            if (result === false || result?.ok === false) throw new Error(result?.errors?.join('; ') || result?.message || 'Lưu cấu hình thất bại');
            if (withRegex) await installRegex(next, target);
            buildConfigPanel(root, context, next, withRegex ? 'Đã lưu cấu hình, Regex hiển thị bảng và tước prompt đã được cập nhật.' : 'Đã lưu cấu hình kịch bản.');
        } catch (error) { feedback(`${withRegex ? 'Lưu / Cài đặt' : 'Lưu'} thất bại: ${error?.message || error}`, true); }
        finally { saving = false; }
    }
    root.querySelector('#sc-save').addEventListener('click', () => saveDraft(readForm()));
    root.querySelector('#sc-install-regex').addEventListener('click', () => saveDraft(readForm(), true));
    root.querySelector('#sc-judgment').addEventListener('click', () => {
        const draft = readForm();
        draft.defaultJudgment = !draft.defaultJudgment;
        return saveDraft(draft);
    });
    root.querySelector('#sc-default-judgment').addEventListener('change', () => {
        root.querySelector('#sc-judgment').textContent = `${checked('sc-default-judgment') ? 'Tắt' : 'Bật'} đèn xanh dương phán định mặc định và lưu`;
    });
    root.querySelector('#sc-character-add').addEventListener('click', () => {
        const draft = readForm();
        draft.characters.push({ name: value('sc-character-name'), experience: value('sc-character-exp') });
        const errors = validate(draft);
        if (errors.length) { feedback(errors.join('；'), true); return; }
        buildConfigPanel(root, context, draft, `Đã thêm nhân vật, tổng cộng ${draft.characters.length} người; chưa lưu, vui lòng chỉnh sửa xong rồi nhấn Lưu.`);
    });
    root.querySelectorAll('.sc-del').forEach((button) => button.addEventListener('click', () => {
        const draft = readForm();
        draft.characters.splice(Number(button.dataset.index), 1);
        buildConfigPanel(root, context, draft, `Đã xóa nhân vật, còn lại ${draft.characters.length} người; chưa lưu.`);
    }));
    root.querySelectorAll('[data-character]').forEach((row) => row.querySelector('.sc-exp').addEventListener('input', (event) => {
        row.querySelector('.sc-level').textContent = experience(event.target.value, -1) < 0 ? 'Kinh nghiệm không hợp lệ' : sexCombatLevelName(Number(event.target.value));
    }));
    for (const [id, label] of [['sc-default-exp', 'sc-default-level'], ['sc-character-exp', 'sc-new-level']]) {
        root.querySelector(`#${id}`).addEventListener('input', () => {
            root.querySelector(`#${label}`).textContent = experience(value(id), -1) < 0 ? 'Kinh nghiệm không hợp lệ' : sexCombatLevelName(Number(value(id)));
        });
    }
}

registerCardScript({
    id: SCRIPT_ID,
    name: 'Đấu tình đa dụng',
    description: 'Kích hoạt cảnh, danh sách nhân vật, dấu bảng tình triều, đèn xanh dương phán định mặc định và sổ gốc kinh nghiệm.',
    render(root, context) { buildConfigPanel(root, context); },
});
