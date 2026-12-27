import { ctx, warn } from '../env.js';
import { isAgentMode } from '../agent-mode.js';
import { resolveConfig } from '../config.js';
import { readVerifiedEntries, writeVerifiedEntry } from '../worldbook.js';
import { extractSexCombatBlocks, isSexCombatRegexMetadataReady, normalizeSexCombatConfig, parseSexCombatScene, syncSexCombatMarkers } from './sex-combat.js';
import { renderSexCombatContent } from './sex-combat-view.js';

const PREFIX = 'RUBY_UniversalSexCombat_';
const KEYS = { state: PREFIX + '当局', exp: PREFIX + '经验总档', level: PREFIX + '等级_', judgment: PREFIX + '默认判断', report: PREFIX + '战况', protocol: PREFIX + 'report协议', guidance: PREFIX + '扮演约束', open: PREFIX + '开局', stage: PREFIX + '阶段状态', end: PREFIX + '收场_' };
const ENDINGS = ['user高潮', '女方反应指南', '对手高潮', '疲软收场', 'user胜利终局', '不应期指南'];
const PLACEMENTS = new Map([
    [KEYS.judgment, { position: 4, depth: 0, order: 991 }],
    [KEYS.report, { position: 4, depth: 1, order: 899 }],
    [KEYS.protocol, { position: 4, depth: 0, order: 990 }],
    [KEYS.guidance, { position: 4, depth: 0, order: 989 }],
    [KEYS.open, { position: 4, depth: 1, order: 900 }],
    [KEYS.stage, { position: 4, depth: 1, order: 898 }],
    ...ENDINGS.map((name, i) => [KEYS.end + name, { position: 4, depth: 1, order: [894, 890, 895, 893, 892, 891][i] }]),
]);
export const SEX_COMBAT_LEVELS = [
    { name: 'Thuần khiết', floor: 0, min: 0, charge: 5 },
    { name: 'Tân thủ', floor: 10, min: 12, charge: 4 },
    { name: 'Có kinh nghiệm', floor: 25, min: 25, charge: 3 },
    { name: 'Lão luyện', floor: 50, min: 37, charge: 2 },
    { name: 'Mị ma', floor: 100, min: 50, charge: 1 },
];
const levelIndex = (count) => SEX_COMBAT_LEVELS.reduce((index, level, i) => count >= level.floor ? i : index, 0);
const stageOf = (ex) => Math.max(1, Math.min(5, 1 + Math.floor(ex / 20)));
const nameKey = (name) => String(name || '').normalize('NFKC').trim().replace(/^(['"])([\s\S]*)\1$/, '$2').replace(/[\s（）()·・.。－-]/g, '').toLocaleLowerCase();
const nameEq = (a, b) => nameKey(a) === nameKey(b);
const isPlayerName = (name, aliases = []) => ['user', '{{user}}', ...aliases].some((alias) => nameKey(alias) && nameEq(name, alias));
const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = (value) => JSON.parse(JSON.stringify(value));

/** Emitter của ST sẽ await listener, còn Generate lại await emit; đặt giới hạn thời gian chờ trong emit,
 *  quá thời gian sẽ không chờ nữa (tác vụ hàng đợi vẫn tiếp tục chạy nền, kết toán và lưu trữ không mất), tuyệt đối không làm gián đoạn quá trình tạo phản hồi của máy chủ. */
const EMIT_TIMEOUT_MS = 10000;
function withTimeout(task, ms, label) {
    let timer;
    const bounded = new Promise((resolve) => {
        timer = setTimeout(() => {
            warn(`script runtime: ${label} vượt quá ${ms}ms, ngừng chờ (không chặn gửi tin, tiếp tục chạy nền)`);
            Promise.resolve(task).catch((e) => warn(`script runtime: ${label} hoàn tất nền thất bại (không ảnh hưởng máy chủ):`, e?.message || e));
            resolve(null);
        }, ms);
    });
    return Promise.race([Promise.resolve(task).finally(() => clearTimeout(timer)), bounded]);
}

/** Same bounded YAML action grammar as the repaired county implementation. */
export function parseSexCombatReport(text, tag = 'report', playerNames = []) {
    for (const block of extractSexCombatBlocks(String(text || ''), tag).reverse()) {
        const report = parseReportBody(block.content, playerNames);
        if (report) return report;
    }
    return null;
}

function parseReportBody(body, playerNames) {
    const out = Object.create(null);
    let current, seen;
    let actions = 0;
    for (const raw of body.split(/\r?\n/)) {
        if (!raw.trim() || /^\s*#/.test(raw)) continue;
        const indent = raw.length - raw.trimStart().length;
        const pair = raw.trim().match(/^([^:：]+)[:：]\s*(.*)$/);
        if (!pair) return null;
        if (indent === 0) {
            current = pair[1].trim();
            if (isPlayerName(current, playerNames)) current = 'user';
            if (pair[2].trim() || Object.keys(out).some((name) => nameEq(name, current))) return null;
            out[current] = { 单向: 0, 双向: 0, targets: [] };
            seen = new Set();
        } else {
            if (!current || indent < 2 || !/^\d+$/.test(pair[2])) return null;
            const action = pair[1].trim().match(/^(单向|双向)(?:\s*->\s*(.+))?$/);
            if (!action) return null;
            actions++;
            const target = isPlayerName(action[2], playerNames) ? 'user' : action[2]?.trim();
            const key = action[1] + ':' + nameKey(target);
            if (seen.has(key)) return null;
            seen.add(key);
            const count = Math.min(Number(pair[2]), action[1] === '单向' ? 3 : 2);
            if (target) out[current].targets.push({ kind: action[1], name: target, count });
            else out[current][action[1]] = count;
        }
    }
    return actions && Object.keys(out).length ? out : null;
}

/** Dependency injection keeps the real host lifecycle testable without iframe/UI. */
export function createScriptRuntime(dependencies = {}) {
    const getContext = dependencies.getContext || ctx;
    const getConfig = dependencies.getConfig || resolveConfig;
    const read = dependencies.read || readVerifiedEntries;
    const write = dependencies.write || writeVerifiedEntry;
    const host = dependencies.host || globalThis.window;
    const random = dependencies.random || Math.random;
    const sessions = new Map();
    let queue = Promise.resolve(), initialized = false, timer, activeSession;
    const bindings = [];
    const subscribedEvents = new Set();
    const enqueue = (fn) => { const task = queue.then(fn); queue = task.catch(() => {}); return task; };
    const die = (faces) => 1 + Math.floor(random() * faces);
    const dice = (count, faces) => { let total = 0; for (let i = 0; i < count; i++) total += die(faces); return total; };
    function playerNames() {
        const c = getContext(), names = [c?.name1];
        try { names.push(c?.substituteParams?.('{{user}}')); } catch { /* name1 remains available if macro expansion fails. */ }
        return names.filter((name) => typeof name === 'string' && name.trim());
    }
    function identity(c) { return c?.chatId == null || c.chatId === '' ? null : JSON.stringify([c.characterId, c.groupId, String(c.chatId)]); }
    function reportError(error) { (dependencies.onError || warn)('script runtime:', error?.message || String(error)); }
    function configForCard() {
        const result = getConfig();
        const raw = result?.data?.cardScripts?.['sex-combat'];
        return { exists: result?.layer === 'character' && raw != null, config: normalizeSexCombatConfig(raw) };
    }
    function hasInstalledRegex(c, config) {
        const character = c?.characters?.[c.characterId];
        const scripts = character?.data?.extensions?.regex_scripts;
        if (!character?.avatar || !Array.isArray(scripts) || !isSexCombatRegexMetadataReady(character, c.extensionSettings, config)) return false;
        const escapedMarker = String(config.marker).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const pattern = `/<\\/${escapedMarker}\\s*>/gi`;
        const prompt = scripts.find((entry) => entry?.id === 'ruby-sex-combat-v1');
        const render = scripts.find((entry) => entry?.id === 'ruby-sex-combat-render-v1');
        return prompt?.scriptName === 'RUBY 性斗标记（prompt 剥除）'
            && prompt.findRegex === pattern && prompt.replaceString === ''
            && prompt.markdownOnly === false && prompt.promptOnly === true
            && JSON.stringify(prompt.placement) === '[2]'
            && render?.id === 'ruby-sex-combat-render-v1'
            && render.findRegex === pattern && render.markdownOnly === true
            && render.promptOnly === false
            && typeof render.replaceString === 'string'
            && render.replaceString.startsWith('```html\n<!doctype html>')
            && render.replaceString.includes('data-ruby-sex-combat="true"')
            && render.replaceString.includes('sc-board')
            && render.replaceString.includes('sc-pairs')
            && render.replaceString.includes('sc-gauges')
            && render.replaceString.includes('sc-fatigue')
            && render.replaceString.includes('ruby-sex-combat-view-request')
            && render.replaceString.includes('</html>\n```')
            && JSON.stringify(render.placement) === '[2]';
    }
    function canRun(c, card = configForCard()) {
        return Boolean(c && card.exists && hasInstalledRegex(c, card.config));
    }
    function sessionFor(c) {
        const key = identity(c);
        if (!key) return null;
        let session = sessions.get(key);
        if (!session || session.origin.chatMetadata !== c.chatMetadata) {
            session = makeSession(c, key);
            sessions.set(key, session);
        }
        activeSession = session;
        return session;
    }
    function makeSession(origin, key) {
        const s = { origin, state: null, levels: Object.create(null), ready: false, dirty: false, known: new Set(), published: new Map(), receipts: {}, lockedThrough: -1, scan: 0, config: null, error: '', generating: false, epoch: 0 };
        const guard = () => {
            const current = getContext();
            if (identity(current) !== key || current.chatMetadata !== origin.chatMetadata || current.characterId !== origin.characterId || current.groupId !== origin.groupId) throw new Error('chat or character changed');
        };
        const io = { origin, guard };
        async function records(exactKey, all = false) {
            guard();
            const found = await read('chat', exactKey, { all, primaryOnly: !all }, io);
            guard();
            if (!Array.isArray(found)) throw new Error('invalid worldbook read');
            return all ? found : found.filter((record) => record.keys?.[0] === exactKey);
        }
        async function put(entryKey, content, placement = {}, constant = false) {
            guard();
            const result = await write('chat', { key: entryKey, content, constant, disable: !constant, position: 1, depth: 1, order: 100, ...placement, primaryOnly: true, syncPlacement: true, normalizeActivation: true }, io);
            guard();
            if (!result || !Number.isInteger(result.uid) || !result.book) throw new Error('worldbook write failed: ' + entryKey);
            if (PLACEMENTS.has(entryKey) || entryKey.startsWith(KEYS.end + '对手高潮_')) s.known.add(entryKey);
        }
        function count(name) {
            if (Object.hasOwn(s.levels, name)) return s.levels[name];
            const configured = s.config.characters.find((entry) => nameEq(entry.name, name));
            return configured?.experience ?? (name === 'user' ? 0 : s.config.defaultExperience);
        }
        async function hydrate(names) {
            for (const name of new Set(['user', ...names])) {
                if (Object.hasOwn(s.levels, name)) continue;
                const [record] = await records(KEYS.level + name);
                const match = record?.content?.match(/(?:Kinh nghiệm|经验|次数)[:：]\s*(\d+)/);
                s.levels[name] = match ? Math.min(100, Number(match[1])) : count(name);
            }
        }
        async function restore() {
            const all = await records(PREFIX, true);
            for (const record of all) {
                const primary = record.keys?.[0];
                if (PLACEMENTS.has(primary) || primary?.startsWith(KEYS.end + '对手高潮_')) s.known.add(primary);
            }
            const [exp] = await records(KEYS.exp);
            for (const line of String(exp?.content || '').split(/\r?\n/)) {
                const match = line.trim().match(/^([^:：]+)[:：]\s*(\d+)\s*$/);
                if (match) s.levels[match[1].trim()] = Math.min(100, Number(match[2]));
            }
            const [record] = await records(KEYS.state);
            let saved;
            try { saved = record?.content?.trim() ? JSON.parse(record.content) : null; } catch { /* XP snapshot remains recoverable. */ }
            if (saved?.version === 2 || saved?.version === 3) {
                const st = saved.state;
                if (!st || (st.user && Array.isArray(st.opps) && st.opps.length <= 6 && Number.isFinite(st.p))) {
                    s.state = st;
                    for (const [name, value] of Object.entries(saved.levels || {})) if (Number.isFinite(value) && value >= 0) s.levels[name] = Math.min(100, Math.floor(value));
                    s.lockedThrough = saved.lockedThrough ?? st?.lastSettledFloor ?? -1;
                    s.receipts = saved.receipts || {};
                    s.scan = saved.scan ?? Math.max(0, st?.scanFloor ?? st?.startFloor ?? 0);
                }
            } else if (saved?.user && Array.isArray(saved.opps) && Number.isFinite(saved.p) && !saved.cleared) {
                s.state = saved;
                if (saved.ended) saved.xpApplied = true;
                s.lockedThrough = saved.lastSettledFloor ?? -1;
                s.scan = saved.scanFloor ?? saved.startFloor ?? 0;
            }
            if (s.state) {
                s.state.nsfwhFloors ??= Object.keys(s.state.participation || {}).map(Number);
                for (const opponent of s.state.opps) opponent.p ??= s.state.p;
            }
            s.ready = true;
            s.dirty = Boolean(s.state || s.known.size);
        }
        function rollP(user, opponent) {
            const low = SEX_COMBAT_LEVELS[user].min, high = 100 - SEX_COMBAT_LEVELS[opponent].min;
            return high <= low ? low : Math.round(low + (high - low) * ((die(100) + die(100)) / 2) / 100);
        }
        function begin(floor, names) {
            const userLevel = levelIndex(count('user'));
            const strongest = Math.max(0, ...names.map((name) => levelIndex(count(name))));
            const p = rollP(userLevel, strongest);
            s.state = { active: true, battleId: key + ':' + floor, startFloor: floor, lastSettledFloor: floor - 1, scanFloor: floor, round: 0, p, nsfwhFloors: [], user: { pos: 0, ex: 0, lv: userLevel }, opps: names.map((name) => { const lv = levelIndex(count(name)); return { name, lv, p: names.length === 1 ? p : rollP(userLevel, lv), pos: 100, ex: 0, exited: false, present: true }; }), ended: null };
        }
        function rollHit(actor, defender) {
            const raw = die(100), stage = stageOf(actor.ex);
            const total = raw + 40 + actor.lv * 10 + (stageOf(defender.ex) >= 3 ? 15 : 0) + (stage === 3 ? 10 : stage >= 4 ? -10 : 0);
            return raw >= 96 ? 'Tuyệt chiêu' : total < 50 ? 'Thất bại nặng' : total < 100 ? 'Thất bại một phần' : 'Thành công';
        }
        function netPush(actor, defender, verdict, single, actorStage, defenderStage) {
            let n = actor.lv + 1 + (single ? Number(actorStage >= 2) + Number(actorStage >= 4) + Number(actorStage >= 5) : 0);
            if (verdict === 'Thất bại một phần') n = Math.ceil(n / 2);
            return Math.max(0, dice(n, 6) - dice(defender.lv + 1 + Number(defenderStage >= 4), 4)) + (verdict === 'Tuyệt chiêu' ? 10 : 0);
        }
        function d1(name) { return '<情潮指南 类型="不应期" 角色="' + name + '">\nHướng dẫn nhập vai: ' + name + ' đã bước vào giai đoạn trơ — trạng thái sinh lý: độ nhạy giảm mạnh, kích thích tình dục không còn gây phản ứng, thậm chí gây khó chịu; thể lực và độ bôi trơn cùng rút xuống.\nNên viết: thực tế cơ thể trong giai đoạn trơ, cảm xúc dư âm, quá trình từ từ hồi phục lại trạng thái bình thường.\nKhông viết: bất kỳ phản ứng nào do kích thích tình dục gây ra — trong giai đoạn trơ thì cương cứng, ẩm ướt hay đạt cực khoái lần nữa đều không hợp lệ.\n</情潮指南>'; }
        function bOpp(name) { return '<情潮收场 类型="对手高潮" 角色="' + name + '">\nHướng dẫn viết: ' + name + ' đã đạt cực khoái và bước vào giai đoạn trơ — viết trạng thái sau cực khoái cùng dư âm của nhân vật, biểu hiện cụ thể tùy theo tính cách và thiết lập nhân vật. Cấm viết nhân vật tiếp tục bất kỳ hành vi tình dục chủ động nào; sau đó chỉ viết phản ứng dư âm.\n</情潮收场>'; }
        function finish(type) {
            const st = s.state;
            if (!st?.active) return;
            st.active = false;
            st.ended = { type, names: type === 'opp' ? st.opps.map((o) => o.name) : [] };
            st.endedFloor = st.lastSettledFloor;
            if (!st.xpApplied) {
                for (const name of new Set(['user', ...st.opps.map((o) => o.name)])) s.levels[name] = Math.min(100, count(name) + st.nsfwhFloors.length);
                st.xpApplied = true;
            }
            st.endEntries = [];
            const add = (suffix, text) => st.endEntries.push({ key: KEYS.end + suffix, text });
            const rivals = st.opps.filter((o) => !o.exited && o.present !== false).map((o) => o.name).join(', ') || 'đối phương';
            if (type === 'opp') add('对手高潮', st.opps.map((o) => bOpp(o.name)).join('\n'));
            if (type === 'user') {
                add('user高潮', '<情潮收场 类型="user高潮" 角色="user">\nHướng dẫn viết: user đã đạt cực khoái và bước vào giai đoạn trơ — viết trạng thái giai đoạn trơ của user, cấm viết tiếp bất kỳ tiếp xúc cơ quan sinh dục hoặc hành vi tình dục nào.\n' + rivals + ' vẫn còn dư sức, chọn phản ứng phù hợp theo tính cách và thiết lập nhân vật: giả vờ lên đỉnh để trêu chọc / mở lời châm chọc / ôm an ủi / miệng nhận thua cho qua / phản ứng điềm tĩnh khác phù hợp thiết lập.\n</情潮收场>');
                add('女方反应指南', '<情潮指南 类型="user高潮后反应" 角色="' + rivals + '">\nHướng dẫn nhập vai: user đã đạt cực khoái và bước vào giai đoạn trơ — ' + rivals + ' vẫn chưa lên đỉnh, cơ thể còn lơ lửng giữa chừng, nhưng cô ấy phải xử lý người trước mắt trước.\nPhản ứng của cô ấy do tính cách và thiết lập nhân vật quyết định, cũng có thể pha trộn vài kiểu: có thể là giả vờ lên đỉnh, hùa theo rên rỉ làm như mình cũng tới rồi, nhưng phải để lộ sơ hở — nhịp điệu không khớp, ánh mắt tỉnh táo, sau đó tự bóc trần hoặc bị nhận ra; có thể là châm chọc, đứng từ trên nhìn xuống chỉ thẳng sự nhanh và ít của đối phương, lời lẽ vừa có gai vừa pha cười; có thể là thất vọng, không giấu vẻ chưa thỏa mãn, cũng lười diễn thêm; có thể là an ủi, ôm lấy bảo không sao, chuyện này bình thường thôi, lời mềm mỏng nhiều hơn trêu chọc; cũng có thể chỉ đơn giản là chăm sóc, thu dọn, đưa nước, lau mồ hôi, không nói nhiều.\nSự thúc giục không xảy ra sau khi xong — nó diễn ra vào vài giây cuối khi đối phương còn đang động: sao không động nữa, khó chịu quá, mau động đi. Đợi đến lúc đối phương thực sự xuất rồi, mới nối tiếp câu "Ồ ồ anh ra rồi à, thoải mái lắm", hoặc "Hả? Sao anh đã ra rồi" — đủ hay chưa đủ, đều thể hiện trọn vẹn ngay khoảnh khắc cô ấy tiếp lời.\nTrước tiên hãy xác định từ thiết lập nhân vật một hoặc vài kiểu cô ấy có khả năng thể hiện nhất lúc này, rồi mới đặt bút; đừng diễn dàn trải đều nhau.\n</情潮指南>');
            }
            if (type === 'flaccid') add('疲软收场', '<情潮收场 类型="疲软收场">\nHướng dẫn viết: Cả hai bên đều bước vào giai đoạn trơ — cương cứng xẹp xuống, độ bôi trơn giảm đi, hành vi tình dục không thể tiếp tục về mặt sinh lý. Viết trạng thái giai đoạn trơ của cả hai bên và cách khép lại cuộc ân ái này (dừng lại, nghỉ ngơi, vệ sinh). Không ai đạt cực khoái. Cấm viết tiếp tục hành vi tình dục.\n</情潮收场>');
            if (type === 'userWin') add('user胜利终局', '<情潮收场 类型="user胜利终局">\nHướng dẫn viết: Toàn bộ đối thủ có mặt đều đã đạt cực khoái và bước vào giai đoạn trơ — viết trạng thái cùng sự điềm tĩnh của user. Sau đó tùy theo tính cách của user quyết định cách đối xử với những người đang trong giai đoạn trơ; mỗi đối thủ chỉ viết phản ứng dư âm, không có hành vi chủ động.\n</情潮收场>');
            add('不应期指南', [...(type === 'opp' ? [] : ['user']), ...st.opps.map((o) => o.name)].map(d1).join('\n'));
        }
        function settle(rep, floor) {
            const st = s.state, user = st.user;
            if (!st.active || !rep || floor <= st.lastSettledFloor) return;
            const roster = [{ name: 'user', actor: user }, ...st.opps.filter((o) => !o.exited && o.present !== false).map((o) => ({ name: o.name, actor: o }))];
            const actionFor = (name) => rep[Object.keys(rep).find((other) => nameEq(name, other))];
            if (!roster.some(({ name }) => { const a = actionFor(name); return a && (a.单向 + a.双向 > 0 || a.targets.some((t) => t.count > 0)); })) return;
            st.round++;
            st.lastSettledFloor = floor;
            const distance = (actor) => actor === user ? st.p - actor.pos : actor.pos - actor.p;
            const charged = new Set(), fallen = [], results = [];
            let userClimax = distance(user) <= 0;
            const push = (actor, amount) => { actor.pos = actor === user ? Math.min(st.p, actor.pos + amount) : Math.max(actor.p, actor.pos - amount); };
            const gain = (actor, base, verdict) => { const amount = base + (distance(actor) <= 15 ? 3 : 0); actor.ex = Math.min(100, actor.ex + (verdict === 'Thất bại một phần' ? Math.ceil(amount / 2) : amount)); charged.add(actor); };
            for (const { name, actor } of roster) {
                const action = actionFor(name);
                if (!action || actor.exited) continue;
                for (const kind of ['单向', '双向']) {
                    let remaining = kind === '单向' ? 3 : 2;
                    const choices = action.targets.filter((t) => t.kind === kind);
                    if (action[kind]) choices.push({ count: action[kind] });
                    for (const choice of choices) {
                        const n = Math.min(remaining, choice.count); remaining -= n;
                        const target = choice.name ? roster.find((r) => r.actor !== actor && !r.actor.exited && nameEq(r.name, choice.name)) : actor === user ? roster.find((r) => r.actor !== user && !r.actor.exited) : roster.find((r) => r.actor === user);
                        if (!target) continue;
                        const defender = target.actor;
                        for (let i = 0; i < n; i++) {
                            if (actor.exited || defender.exited || userClimax) break;
                            const aStage = stageOf(actor.ex), dStage = stageOf(defender.ex), single = kind === '单向';
                            const peer = actor !== user && defender !== user;
                            const verdict = peer ? 'Thành công' : rollHit(actor, defender);
                            results.push(`${name} → ${target.name} ${kind === '单向' ? 'một chiều' : 'hai chiều'}: ${peer ? 'Đã kết toán' : verdict}`);
                            if (verdict === 'Thất bại nặng') continue;
                            push(defender, netPush(actor, defender, verdict, single, aStage, dStage));
                            if (single) gain(defender, SEX_COMBAT_LEVELS[defender.lv].charge + die(4), verdict);
                            else {
                                push(actor, netPush(defender, actor, verdict, false, dStage, aStage));
                                gain(defender, 2, verdict); gain(actor, 2, verdict);
                            }
                            for (const participant of [actor, defender]) if (participant !== user && distance(participant) === 0) { participant.exited = true; fallen.push(participant.name); }
                            if (distance(user) === 0) userClimax = true;
                        }
                    }
                }
            }
            for (const { actor } of roster) if (!actor.exited && !charged.has(actor) && actor.ex < 80) actor.ex = Math.max(0, actor.ex - 2);
            st.results = results;
            if (userClimax) finish('user');
            else if (st.opps.every((o) => o.exited)) finish(st.opps.length === 1 ? 'opp' : 'userWin');
            else if (st.round >= 10) finish('flaccid');
            else if (fallen.length) {
                const previous = new Map((st.endEntries || []).map((e) => [e.key, e.text]));
                st.endEntries = [{ key: KEYS.end + '对手高潮', text: fallen.map(bOpp).join('\n') }, { key: KEYS.end + '不应期指南', text: fallen.map(d1).join('\n') }].map((e) => ({ ...e, text: [previous.get(e.key), e.text].filter(Boolean).join('\n') }));
            }
        }
        function protocol() {
            const { actionTag: tag, trigger, roster } = s.config;
            const active = s.state?.active;
            const names = active ? s.state.opps.filter((o) => !o.exited && o.present !== false).map((o) => o.name) : ['Tên đối thủ'];
            const examples = ['user', ...names].flatMap((name) => [name + ':', '  单向: 0', '  双向: 0']);
            return [
                '<report协议>',
                `Khi <${trigger.tag}> xuất ra ở lượt này có trường "${trigger.field}" là "${trigger.value}" và có đối thủ thực tế tham gia, bắt buộc phải xuất đúng một khối <${tag}> ở cuối cùng của phản hồi, sau chính văn và khối cảnh; phản hồi đầu tiên bước vào cảnh này cũng bắt buộc phải khai báo. Cảnh không kích hoạt thì không xuất khối này.`,
                active ? 'Danh sách khai báo hiện tại: user, ' + names.join(', ') + '. Cập nhật theo tình hình có mặt thực tế ở lượt này, không thêm người đã rời đi hoặc đã thoát.' : `Tên mục đối thủ lấy từ tên thực tế trong trường "${roster.field}" của <${roster.tag}> lượt này; "Tên đối thủ" chỉ là chữ giữ chỗ, không được chép nguyên văn.`,
                'Mẫu định dạng như sau: tên mục của người chơi cố định viết là user, không thay bằng tên người chơi; mỗi người tham gia thực tế là một mục riêng, tên khóa cố định là 单向 (một chiều) và 双向 (hai chiều), dùng dấu hai chấm nửa rộng và thụt lề 2 khoảng trắng.',
                '<' + tag + '>', examples.join('\n'), '</' + tag + '>',
                'Số 0 trong mẫu biểu thị không có hành động. Điền theo hành động mới thực sự xảy ra trong chính văn tầng này: 单向 từ 0-3, 双向 từ 0-2, phải là số nguyên; người tham gia không hành động điền 0 cho cả hai mục. Toàn bộ không hành động cũng bắt buộc giữ nguyên khai báo toàn số 0, cấm bỏ qua, viết "không hành động" hoặc để khối trống.',
                '单向 biểu thị hành động chỉ tác động lên đối phương; 双向 biểu thị tương tác mà cả hai bên cùng chịu tác động. Một lần tương tác hai chiều chỉ do bên chủ động khai báo một lần, không đếm lặp ở cả hai mục.',
                'Khi có nhiều người có thể dùng "单向 -> Tên nhân vật: 1" hoặc "双向 -> Tên nhân vật: 1" để chỉ định mục tiêu hợp lệ hiện tại. Số lần cùng loại tính tổng trên mọi mục tiêu, 单向 tối đa 3, 双向 tối đa 2; khi không chỉ định mục tiêu, user tác động lên đối thủ có thể hành động đầu tiên, các nhân vật khác tác động lên user.',
                'Chỉ khai báo hành động thực tế trong chính văn tầng này, không tính ý định, hồi ức, động tác lượt trước hay ví dụ; không được bịa thêm hành động không xảy ra trong chính văn chỉ để điền bảng. Trong report không viết mô tả động tác, tung xúc xắc, công thức hay kết quả số liệu; kết quả do kịch bản tự kết toán.',
                'Tự kiểm tra trước khi gửi phản hồi: khi điều kiện kích hoạt thỏa mãn thì có đúng một khối khai báo, thẻ đóng đầy đủ, tên mục hợp lệ, đủ cả hai số lần và nằm trong phạm vi. Không bọc khối khai báo thực tế bằng khối mã Markdown.',
                '</report协议>',
            ].join('\n');
        }
        function guidanceText() {
            return [
                '<情潮扮演约束>',
                'Tình hình tình triều, trạng thái tình triều, kết cục tình triều và hướng dẫn tình triều được cung cấp ở lượt này là sự thật đã kết toán có hiệu lực và hướng dẫn nhập vai bắt buộc tuân theo, không phải gợi ý tùy chọn. Chính văn phải nhất quán với chúng.',
                'Ràng buộc kết cục và giai đoạn trơ đang có hiệu lực được ưu tiên cao nhất, tiếp theo là tình hình đã kết toán, sau đó là hướng dẫn giai đoạn hưng phấn hiện tại; ý định của người chơi, kỳ vọng cốt truyện cũ hay khai báo lịch sử không thể ghi đè những sự thật này. Tính cách nhân vật quyết định cách thể hiện sự thật, không thể thay đổi trạng thái sinh lý và kết quả kết toán đã xác nhận.',
                'Đã xác nhận thất bại thì phải viết tiếp theo thực tế sau khi thất bại; ai gần chạm đỉnh hơn, ai đã kết thúc, ai vẫn còn dư sức, đều viết theo thông báo hiện tại. Không được tự ý sửa phán định, đảo ngược hay báo khống tiến triển để chiều lòng yêu cầu người chơi hoặc không khí cốt truyện.',
                'Khi hành động mới của tầng này chưa được kết toán, chỉ tường thuật hành động và trải nghiệm phù hợp với giai đoạn hiện tại, rồi khai báo ở cuối; không được tự xác nhận trước kết quả số liệu, tự vượt giai đoạn hưng phấn hoặc phán định cực khoái.',
                'Khi kết cục và giai đoạn trơ đã xảy ra, bắt buộc phải viết sự dừng lại, dư âm và phản ứng tiếp theo tương ứng; không được tiếp tục miêu tả hành vi tình dục chủ động của người đã kết thúc hoặc tự ý mở lại ván cũ để kéo dài. Trường cảnh phải phản ánh thực tế hiện tại, không giữ nguyên giá trị kích hoạt đã hết hạn.',
                'Hướng dẫn nhiều người thực hiện riêng theo từng nhân vật được ghi, không áp đặt việc thoát ra hay giai đoạn trơ của một người lên tất cả mọi người. Quy tắc chỉ dùng để ràng buộc nhập vai, không biến mục hệ thống, giao thức report hay cơ chế kịch bản thành lời thoại nhân vật.',
                '</情潮扮演约束>',
            ].join('\n');
        }
        function battleText() {
            const st = s.state, distance = Math.max(0, st.p - st.user.pos);
            const rivals = st.opps.filter((o) => !o.exited && o.present !== false).map((o) => { const d = Math.max(0, o.pos - o.p); return o.name + ' cách đỉnh ' + d + '; ' + (distance > d ? 'user' : o.name) + ' điềm tĩnh hơn'; });
            return '【Tình hình tình triều】\nDưới đây là trạng thái thực tế đã được kết toán trước khi tạo chính văn lượt này, bắt buộc phải viết tiếp dựa trên đó; hành động mới thêm ở lượt này không được sửa trước các kết quả này.\nThanh cực khoái: user cách đỉnh ' + distance + (rivals.length ? ' ｜ ' + rivals.join(' ｜ ') : '') + (st.results?.length ? '\nPhán định đã kết toán: ' + st.results.join('; ') : '');
        }
        function openText() {
            const st = s.state, names = ['user', ...st.opps.filter((o) => !o.exited && o.present !== false).map((o) => o.name)].join('，');
            return ['<情潮开局 角色="' + names + '">', 'Hướng dẫn viết: Quan hệ tình dục đã bắt đầu.' + (st.opps.length === 1 ? ' Sự giao hòa của hai người đồng thời cũng là cuộc so kè hướng tới cực khoái — cả hai đều muốn khiến đối phương lên đỉnh trước còn mình trụ lâu hơn.' : ' Trong sự giao hòa, user và từng đối thủ hợp thành một cuộc so kè hướng tới cực khoái riêng.'), 'Đầu vào của user chỉ là ý định: user dự định làm gì, kỳ vọng điều gì xảy ra — điều viết ra không đồng nghĩa với kết quả thực tế.', 'Tiến triển và kết quả thực tế của hành vi tình dục hai bên đều lấy số liệu trong Tình hình tình triều làm chuẩn — chưa tốt đến thế thì là chưa tốt đến thế, đủ sướng là đủ sướng, bị vắt kiệt là bị vắt kiệt; viết đúng theo số liệu, không tô hồng cũng không cố tình đảo ngược, không làm lung lay tương quan điềm tĩnh của hai bên.', 'Bắt buộc tuân thủ hướng dẫn giai đoạn hiện tại và kết cục, không tự ý phán định ai gần chạm đỉnh hơn, không tự miêu tả cực khoái xảy ra, không báo khống bất kỳ tiến triển nào.', 'Trách nhiệm của bạn là bầu không khí và cảm giác cơ thể: động tác, phản ứng, hơi thở, âm thanh, nhịp điệu — phần da thịt ngoài những con số do bạn bồi đắp.', 'Cuối mỗi tầng của cảnh kích hoạt bắt buộc khai báo theo giao thức report, không có hành động cũng phải ghi rõ 0, không được bỏ qua.', '</情潮开局>'].join('\n');
        }
        function stageText() {
            return [{ name: 'user', ...s.state.user }, ...s.state.opps.filter((o) => !o.exited && o.present !== false)].map((o) => {
                const stage = stageOf(o.ex);
                const text = stage === 3 ? o.name + ' bước vào giai đoạn gấp gáp. Trạng thái: hành động một chiều tăng lên, động tác dày và sát hơn, nhịp điệu cũng nhanh hơn.' : stage === 4 ? 'Độ hưng phấn của ' + o.name + ' tăng lên giai đoạn ④. Trạng thái: chuyển sang chủ động, bắt đầu giành quyền dẫn dắt — hành động một chiều tăng rõ rệt, trong tương tác hai chiều cũng không chịu lép vế.' : stage === 5 ? o.name + ' bước vào giai đoạn bùng cháy. Trạng thái: hành động một chiều mạnh nhất, trạng thái cực đại duy trì đến hết ván.' : o.name + (stage === 2 ? ' hiện đang ở giai đoạn ấm dần.' : ' hiện đang ở giai đoạn bình lặng.');
                return '<情潮状态 角色="' + o.name + '" 阶段="' + stage + '" 进度="' + o.ex + '/100">\nBắt buộc nhập vai theo giai đoạn hiện tại: ' + text + ' Phản ứng cụ thể giữ đúng thiết lập nhân vật, không tự ý nhảy sang giai đoạn khác hoặc viết trạng thái giai đoạn thành đã đạt cực khoái.\n</情潮状态>';
            }).filter(Boolean).join('\n');
        }
        function judgmentText() {
            const config = s.config, trigger = config.trigger, roster = config.roster;
            const sameBlock = roster.tag.toLowerCase() === trigger.tag.toLowerCase();
            const format = config.rosterFormat === 'json' ? 'mảng chuỗi JSON' : config.rosterFormat === 'loose' ? 'tên nhân vật phân tách bằng dấu phẩy, chấm phẩy hoặc xuống dòng' : 'danh sách xuống dòng YAML, khuyến nghị mỗi dòng "- Tên nhân vật"; cũng chấp nhận bỏ dấu gạch nối, có thể thêm |trang phục sau tên';
            const example = (value) => {
                const names = ['Nhân vật A', 'Nhân vật B'];
                if (config.rosterFormat === 'json') {
                    const fields = { [trigger.field]: value };
                    if (sameBlock) fields[roster.field] = names;
                    const first = `<${trigger.tag}>\n${JSON.stringify(fields, null, 2)}\n</${trigger.tag}>`;
                    return sameBlock ? first : first + `\n<${roster.tag}>\n${JSON.stringify({ [roster.field]: names }, null, 2)}\n</${roster.tag}>`;
                }
                const rosterLine = config.rosterFormat === 'loose'
                    ? `${roster.field}: Nhân vật A, Nhân vật B`
                    : `${roster.field}:\n- Nhân vật A\n- Nhân vật B`;
                const first = `<${trigger.tag}>\n${trigger.field}: ${value}${sameBlock ? '\n' + rosterLine : ''}\n</${trigger.tag}>`;
                return sameBlock ? first : first + `\n<${roster.tag}>\n${rosterLine}\n</${roster.tag}>`;
            };
            const inactiveValue = trigger.value === 'SFW' ? 'NSFW' : 'SFW';
            return [
                '<场景与角色判断>',
                'Mỗi phản hồi xuất một khối <' + trigger.tag + '> bên ngoài chính văn, trong đó trường "' + trigger.field + '" ghi loại cảnh hiện tại.',
                'Chỉ khi thực sự xảy ra hành vi tình dục, tiếp xúc cơ quan sinh dục thì trường này mới được viết là "' + trigger.value + '"; chỉ mập mờ, khỏa thân, chuẩn bị hoặc nghỉ ngơi sau đó đều không đạt, phải viết là SFW hoặc NSFW hay giá trị không kích hoạt khác.',
                (sameBlock ? 'Trong cùng khối đó, ' : 'Xuất thêm một khối <' + roster.tag + '>, ') + 'dùng trường "' + roster.field + '" liệt kê các nhân vật thực tế đang có mặt, định dạng là ' + format + '.',
                'Danh sách nhân vật chỉ liệt kê đối thủ thực tế đang có mặt, không liệt kê user, {{user}} hoặc tên nhân vật người chơi; người chơi luôn do hệ thống quản lý riêng. Không đưa người trong hồi ức, tưởng tượng hoặc chỉ được nhắc đến nhưng không có mặt vào.',
                'Tuân thủ nghiêm ngặt định dạng đầy đủ dưới đây, thẻ phải đóng mở theo cặp, tên trường giữ nguyên. Không bọc đầu ra thực tế bằng khối mã Markdown.',
                'Tên ví dụ chỉ để minh họa định dạng; đầu ra thực tế vui lòng thay bằng tên thật của nhân vật đang có mặt, không chép lại "Nhân vật A/Nhân vật B". Ở đây chỉ yêu cầu trường cảnh và nhân vật, không sao chép thêm trường địa điểm hay thời gian của thẻ khác.',
                '【Ví dụ đầu ra khi chưa đạt điều kiện kích hoạt】',
                example(inactiveValue),
                '【Ví dụ đầu ra khi thực sự thỏa mãn điều kiện kích hoạt】',
                example(trigger.value),
                'Mỗi lượt chỉ xuất một bộ tương ứng với trạng thái thực tế hiện tại, cấm xuất cùng lúc hai ví dụ; giá trị kích hoạt phải viết từng chữ là "' + trigger.value + '".',
                '</场景与角色判断>',
            ].join('\n');
        }
        async function publish(desired) {
            if (s.config.enabled && s.config.defaultJudgment) desired.set(KEYS.judgment, judgmentText());
            if (s.config.enabled && (s.config.preSceneProtocol || s.state?.active)) desired.set(KEYS.protocol, protocol());
            for (const entryKey of new Set([...s.known, ...desired.keys()])) {
                const text = desired.get(entryKey) || '', placement = PLACEMENTS.get(entryKey) || { position: 4, depth: 1, order: 895 };
                const fingerprint = JSON.stringify([text, placement]);
                if (s.published.get(entryKey) === fingerprint) continue;
                await put(entryKey, text, placement, Boolean(text));
                s.published.set(entryKey, fingerprint);
            }
        }
        function desiredEntries() {
            const desired = new Map();
            if (s.state?.active) { desired.set(KEYS.report, battleText()); desired.set(KEYS.open, openText()); desired.set(KEYS.stage, stageText()); }
            if (s.state && !s.state.endConsumed) for (const entry of s.state.endEntries || []) desired.set(entry.key, entry.text);
            if (s.state?.active || (s.state && !s.state.endConsumed && s.state.endEntries?.length)) desired.set(KEYS.guidance, guidanceText());
            return desired;
        }
        async function persist() {
            await put(KEYS.state, JSON.stringify({ version: 3, state: s.state, levels: s.levels, lockedThrough: s.lockedThrough, receipts: s.receipts, scan: s.scan }));
            await publish(desiredEntries());
            const names = Object.keys(s.levels), exp = names.map((name) => '  ' + name + ': ' + s.levels[name]).join('\n');
            if (names.length && s.savedExp !== exp) {
                await put(KEYS.exp, exp);
                for (const name of names) await put(KEYS.level + name, 'Cấp bậc: ' + SEX_COMBAT_LEVELS[levelIndex(s.levels[name])].name + '\nKinh nghiệm: ' + s.levels[name]);
                s.savedExp = exp;
            }
            s.dirty = false;
        }
        function clear(resetLedger = false) {
            s.state = null; s.scan = 0; s.dirty = true; s.prompt = null; s.signature = null;
            if (resetLedger) { s.receipts = {}; s.lockedThrough = -1; }
        }
        async function tick(config, preparing = false) {
            if (isAgentMode(getContext())) return;
            guard(); s.config = config;
            if (!s.ready) await restore();
            if (!config.enabled) {
                s.scene = null;
                if (s.state) { clear(); await persist(); }
                else await publish(new Map());
                s.signature = null;
                return;
            }
            const aliases = playerNames();
            // Older checkpoints may contain the expanded player name as a second combatant.
            // Repair identities without replaying settled actions or changing genuine opponent stats.
            if (s.state?.opps.some((o) => isPlayerName(o.name, aliases))) {
                s.state.opps = s.state.opps.filter((o) => !isPlayerName(o.name, aliases));
                s.state.results = [];
                s.dirty = true;
                if (!s.state.opps.length) clear();
            }
            if (s.dirty) await persist();
            const c = getContext();
            if (!Array.isArray(c.chat) || (!preparing && (s.generating || (c.streamingProcessor && !c.streamingProcessor.isFinished)))) return;
            let last = c.chat.length - 1;
            while (last >= 0 && (c.chat[last]?.is_user || c.chat[last]?.is_system || c.chat[last]?.extra?.ruby_agent)) last--;
            if (last < 0) { if (s.state || s.lockedThrough >= 0) { clear(true); await persist(); } else await publish(new Map()); return; }
            const sceneFor = (text) => {
                const scene = parseSexCombatScene(text, config);
                const names = scene.characters.filter((name) => !isPlayerName(name, aliases)).slice(0, 6);
                return { ...scene, roster: names, characters: names };
            };
            // Refresh the visible roster even when this floor has already been settled and locked.
            s.scene = sceneFor(c.chat[last].mes);
            const signature = JSON.stringify([last, c.chat[last].swipe_id, c.chat[last].mes, config, aliases]);
            if (s.signature === signature) return;
            if (s.state?.startFloor > last) clear();
            const start = s.state ? Math.min(s.scan, last) : last;
            for (let floor = start; floor <= last; floor++) {
                const message = c.chat[floor];
                if (!message || message.is_user || message.is_system || message.extra?.ruby_agent || floor <= s.lockedThrough) continue;
                const signature = JSON.stringify([floor, message.swipe_id, message.mes]);
                if (signature === s.failedReply) continue;
                const scene = sceneFor(message.mes);
                s.scene = scene;
                if (!scene.active) { if (s.state) clear(); await publish(new Map()); break; }
                const names = scene.characters;
                if (!names.length) { if (s.state) clear(); await publish(new Map()); break; }
                if (s.state?.ended) { if (!s.state.endConsumed) break; s.state = null; }
                if (s.state && !names.some((name) => s.state.opps.some((o) => nameEq(o.name, name)))) s.state = null;
                await hydrate(names);
                if (!s.state) begin(floor, names);
                else {
                    s.state.opps.forEach((o) => { o.present = names.some((name) => nameEq(name, o.name)); });
                    for (const name of names) if (s.state.opps.length < 6 && !s.state.opps.some((o) => nameEq(o.name, name))) { const lv = levelIndex(count(name)); s.state.opps.push({ name, lv, p: rollP(s.state.user.lv, lv), pos: 100, ex: 0, exited: false, present: true }); }
                }
                const st = s.state;
                if (!st.nsfwhFloors.includes(floor)) st.nsfwhFloors.push(floor);
                const rep = parseSexCombatReport(message.mes, config.actionTag, aliases);
                s.dirty = true;
                if (!rep) { s.scan = floor === last ? floor : floor + 1; st.scanFloor = s.scan; continue; }
                settle(rep, floor);
                s.scan = st.lastSettledFloor === floor || floor < last ? floor + 1 : floor;
                st.scanFloor = s.scan;
                if (st.lastSettledFloor === floor) { s.lockedThrough = floor; s.receipts[floor] = JSON.stringify([message.swipe_id, message.mes]); }
                if (st.ended) break;
            }
            if (s.dirty) await persist();
            else await publish(desiredEntries());
            s.signature = signature;
        }
        return Object.assign(s, { guard, tick, persist, clear });
    }
    function render() {
        // The Regex-owned standalone HTML iframe requests state through the message bridge below.
    }
    function viewSnapshot() {
        const c = getContext();
        const card = configForCard();
        const key = identity(c);
        const session = key ? sessions.get(key) : null;
        if (!card.exists || !session || !canRun(c, card)) return null;
        return clone({ configured: true, state: session.state, levels: session.levels, scene: session.scene, defaultExperience: session.config?.defaultExperience ?? card.config.defaultExperience ?? 10, error: session.error });
    }
    function respondToView(event) {
        const data = event?.data;
        if (data?.type !== 'ruby-sex-combat-view-request' || typeof data.nonce !== 'string' || data.nonce.length > 160 || !event.source) return;
        const frames = host?.document?.querySelectorAll?.('#chat .mes .mes_text iframe') || [];
        const frame = [...frames].find((candidate) => candidate.isConnected !== false && candidate.contentWindow === event.source);
        if (!frame) return;
        let owned = String(frame.getAttribute?.('srcdoc') || '').includes('data-ruby-sex-combat="true"');
        try { owned ||= Boolean(frame.contentDocument?.querySelector('[data-ruby-sex-combat="true"]')); } catch { /* Isolated documents use their srcdoc marker. */ }
        if (!owned) return;
        const c = getContext();
        const card = configForCard();
        if (!canRun(c, card) || !identity(c)) return;
        const snapshot = viewSnapshot() || Object.freeze({ configured: true, state: null, levels: {}, scene: null, error: '' });
        event.source.postMessage({ type: 'ruby-sex-combat-view-state', nonce: data.nonce, identity: identity(c), html: renderSexCombatContent(snapshot) }, event.origin && event.origin !== 'null' ? event.origin : '*');
    }
    async function tick(preparing = false) {
        const c = getContext(), card = configForCard();
        if (!c || !identity(c)) return;
        if (!card.exists) {
            const previous = sessions.get(identity(c));
            if (previous?.ready && (previous.state || previous.known.size)) await previous.tick({ ...previous.config, enabled: false });
            activeSession = null; render(); return;
        }
        if (!canRun(c, card)) { activeSession = null; render(); return; }
        const session = sessionFor(c);
        try { await session.tick(card.config, preparing); session.error = ''; }
        catch (error) { session.error = error?.message || String(error); throw error; }
        finally { if (identity(getContext()) === identity(c)) render(); }
    }
    function syncMarkers(messageId) {
        const c = getContext(), card = configForCard();
        if (!canRun(c, card) || !Array.isArray(c?.chat)) return;
        if (c.streamingProcessor && !c.streamingProcessor.isFinished) return;
        const id = Number.isInteger(Number(messageId)) && Number(messageId) >= 0 ? Number(messageId) : c.chat.length - 1;
        const message = c.chat[id];
        if (!message || message.is_user || message.is_system) return;
        let source = message.mes;
        const previousMarker = message.extra?.rubySexCombatMarker;
        if (previousMarker && previousMarker !== card.config.marker) source = syncSexCombatMarkers(source, { ...card.config, enabled: false, marker: previousMarker });
        const next = syncSexCombatMarkers(source, card.config);
        message.extra ||= {};
        message.extra.rubySexCombatMarker = card.config.marker;
        if (next === message.mes) return;
        message.mes = next;
        c.updateMessageBlock?.(id, message);
        Promise.resolve(c.saveChat?.()).catch(reportError);
    }
    function listen(events, type, listener) {
        if (!type || subscribedEvents.has(type)) return;
        subscribedEvents.add(type);
        events.on(type, listener);
        bindings.push(() => events.removeListener?.(type, listener));
    }
    async function before(type, options, dryRun) {
        if (dryRun || type === 'quiet' || type === 'impersonate') return;
        const c = getContext(), card = configForCard();
        if (!canRun(c, card) || !identity(c)) return;
        try {
            await withTimeout(enqueue(async () => {
                if (identity(getContext()) !== identity(c) || getContext()?.chatMetadata !== c.chatMetadata) throw new Error('chat or character changed');
                await tick(true);
                const session = sessionFor(c); session.guard();
                session.epoch++; session.generating = true; session.built = false; session.signal = options?.signal;
                session.prompt = session.state?.endEntries?.length ? { state: session.state, entries: session.state.endEntries } : null;
            }), EMIT_TIMEOUT_MS, 'Đồng bộ trạng thái trước khi tạo');
        } catch (error) {
            // Lưu trữ thất bại chỉ ghi log, không cắt quá trình tạo của máy chủ: emitter sẽ nuốt ngoại lệ, tạo vẫn chạy bình thường, hàng đợi nền tự phục hồi sau.
            reportError(error);
            throw error;
        }
    }
    async function received(id, type) {
        const c = getContext(), session = sessions.get(identity(c));
        if (type === 'quiet' || type === 'impersonate') return;
        const stream = c?.streamingProcessor, message = c?.chat?.[id];
        if (session?.signal?.aborted || (stream && (stream.isStopped || !stream.isFinished || stream.abortController?.signal?.aborted))) return;
        if (session?.generating && session.built && message && !message.is_user && !message.is_system && String(message.mes || '').trim()) {
            const delivery = session.prompt;
            session.generating = false; session.prompt = null; session.built = false; session.failedReply = null;
            await withTimeout(enqueue(async () => {
                session.guard();
                if (delivery && session.state === delivery.state && session.state.endEntries === delivery.entries) { session.state.endConsumed = Boolean(session.state.ended); session.state.endEntries = []; session.dirty = true; await session.persist(); }
            }), EMIT_TIMEOUT_MS, 'Ghi sổ mục kết cục');
        }
        if (identity(getContext()) !== identity(c) || getContext()?.chatMetadata !== c?.chatMetadata) return;
        syncMarkers(id);
        await withTimeout(enqueue(() => tick()), EMIT_TIMEOUT_MS, 'Đồng bộ trạng thái sau chiến đấu');
    }
    function init() {
        if (initialized) return;
        const c = getContext();
        if (!c?.eventSource || !c?.eventTypes) return;
        initialized = true;
        const events = c.eventSource, types = c.eventTypes;
        const safe = (fn) => (...args) => Promise.resolve(fn(...args)).catch(reportError);
        if (host?.addEventListener) {
            host.addEventListener('message', respondToView);
            bindings.push(() => host.removeEventListener('message', respondToView));
        }
        listen(events, types.GENERATION_AFTER_COMMANDS, before);
        listen(events, types.GENERATE_AFTER_DATA, (_data, dryRun) => { const session = sessions.get(identity(getContext())); if (!dryRun && session?.generating) session.built = true; });
        listen(events, types.MESSAGE_RECEIVED, safe(received));
        listen(events, types.GENERATION_ENDED, () => {
            const c = getContext(), session = sessions.get(identity(c));
            if (!session?.generating) return;
            const last = c.chat?.length - 1, message = c.chat?.[last], epoch = session.epoch;
            session.failedReply = message ? JSON.stringify([last, message.swipe_id, message.mes]) : null;
            setTimeout(() => { if (session.epoch === epoch) { session.generating = false; session.built = false; session.prompt = null; } }, 0);
        });
        listen(events, types.GENERATION_STOPPED, () => { const c = getContext(), session = sessions.get(identity(c)); if (session) { const last = c.chat?.length - 1, m = c.chat?.[last]; session.failedReply = m ? JSON.stringify([last, m.swipe_id, m.mes]) : null; session.epoch++; session.generating = false; session.built = false; session.prompt = null; } });
        for (const type of [types.CHAT_CHANGED, types.CHARACTER_SELECTED]) listen(events, type, safe(() => {
            for (const session of sessions.values()) { session.epoch++; session.generating = false; session.built = false; session.prompt = null; }
            activeSession = null;
            syncMarkers(); return enqueue(() => tick());
        }));
        for (const type of [types.MESSAGE_UPDATED, types.MESSAGE_SWIPED, types.MESSAGE_DELETED]) listen(events, type, safe((id) => { syncMarkers(id); return enqueue(() => tick()); }));
        if (host?.addEventListener) { const changed = safe(() => { syncMarkers(); return enqueue(() => tick()); }); host.addEventListener('ruby:config-changed', changed); bindings.push(() => host.removeEventListener('ruby:config-changed', changed)); }
        if (dependencies.poll !== false) {
            let pending = false;
            timer = setInterval(() => {
                if (pending) return;
                pending = true;
                syncMarkers();
                enqueue(() => tick()).catch(reportError).finally(() => { pending = false; });
            }, 1000);
        }
        syncMarkers(); enqueue(() => tick()).catch(reportError);
    }
    return { init, tick: () => enqueue(() => tick()), syncMarkers, before, received, snapshot: () => activeSession ? clone({ state: activeSession.state, levels: activeSession.levels, scene: activeSession.scene, error: activeSession.error }) : null, dispose() { for (const unbind of bindings.splice(0)) unbind(); subscribedEvents.clear(); clearInterval(timer); initialized = false; } };
}

let runtime;
export function initScriptRuntime() { runtime ||= createScriptRuntime(); runtime.init(); return runtime; }
export function syncScriptMarkers(messageId) { runtime?.syncMarkers(messageId); }
export function getScriptRuntimeState() { return runtime?.snapshot() || null; }
