import { ctx, log, warn, st } from './src/env.js';
import { initEngine, reinit, forceRun, getEngineState, syncFormatMark } from './src/engine.js';
import { initCardWriter, startSession, endSession, getState as getCwState, composeFromChat } from './src/cardwriter.js';
import { ensureOrb } from './src/orb.js';
import { ensureQrBar } from './src/qrbar.js';
import { initSettingsDrawer, initTheme } from './src/settings.js';
import { openPanel } from './src/panel.js';
import * as config from './src/config.js';
import * as worldbook from './src/worldbook.js';
import { initScriptRuntime } from './src/scripts/sex-combat-runtime.js';
import './src/scripts/sex-combat.js';
import { initUnifiedBook } from './src/unified-book.js';
import { initArchive } from './src/archive.js';
import { agentController } from './src/agent-controller.js';
import { installAgentChat } from './src/agent-chat.js';

let commandRegistered = false;

function captureWriteReadSession(encodedChatId, requireChat) {
    const expectedChat = encodedChatId === undefined ? undefined : decodeURIComponent(encodedChatId);
    const origin = ctx();
    const chatId = String(origin?.chatId ?? '');
    const guard = () => {
        if (!requireChat && expectedChat === undefined) return;
        const current = ctx();
        if (!chatId || chatId !== (expectedChat ?? chatId)
            || String(current?.chatId ?? '') !== chatId
            || current?.characterId !== origin?.characterId || current?.groupId !== origin?.groupId
            || current?.chatMetadata !== origin?.chatMetadata) throw new Error('chat changed');
    };
    guard();
    return { origin, guard };
}

async function rubyCommandCallback(args, text) {
    const rawText = String(text || args?.subcommand || '').trim();
        // Kênh RPC: /ruby "RPC~<sub>~k=v~k=v" — một tham số không tên duy nhất, không phụ thuộc phân tích tham số có tên
        const _raw = String(text || '').trim();
        if (_raw.startsWith('RPC~')) {
            const parts = _raw.slice(4).split('~').map((x) => x.trim()).filter(Boolean);
            const rpcSub = parts.shift() || '';
            const rpcArgs = {};
            for (const p2 of parts) {
                const eq = p2.indexOf('=');
                if (eq > 0) rpcArgs[p2.slice(0, eq)] = p2.slice(eq + 1);
                else rpcArgs[p2] = 'true';
            }
            args = Object.assign(args || {}, rpcArgs);
            args._rpcSub = rpcSub;
        }
    const sub = (args && args._rpcSub) || rawText.toLowerCase().split(/\s+/)[0] || "panel";
    try {
        if (sub === 'panel' || sub === 'open') {
            openPanel();
            return 'panel opened';
        }
        if (sub === 'cardwriter' || sub === 'cw') {
            const action = String(args?.action || '').trim().toLowerCase();
            if (action === 'start') {
                return await startSession(String(args?.step || 'StepW')) ? 'cardwriter session started' : 'cardwriter session start failed';
            }
            if (action === 'end') {
                return await endSession({ keepDrafts: true }) ? 'cardwriter session ended (drafts kept)' : 'cardwriter session end failed';
            }
            if (action === 'compose' || action === 'build') {
                return await composeFromChat();
            }
            const cw = getCwState();
            if (action === 'status') {
                return `active: ${cw.active} | step: ${cw.stepId || 'none'} | drafts: ${cw.draftCount} | lastAction: ${cw.lastAction || 'none'}${cw.lastError ? ` | error: ${cw.lastError}` : ''}`;
            }
            openPanel('cardwriter');
            return 'cardwriter panel opened';
        }
        if (sub === 'preset') {
            // /ruby preset [tên|id] — HTML chọn mở màn ở frontend gọi qua runSlash
            // Chuyển activePresetId → ghi thẻ (lưu đĩa ngay) → tái nạp động cơ
            const name = rawText.split(/\s+/).slice(1).join(' ').trim();
            const { data } = config.resolveConfig();
            const presets = Array.isArray(data?.presets) ? data.presets : [];
            if (!presets.length) return 'no presets configured';
            if (!name) {
                return 'presets: ' + presets.map((p) => `${p.name || p.id}${p.id === data.activePresetId ? ' [active]' : ''}`).join(' | ');
            }
            const target = presets.find((p) => p.id === name)
                || presets.find((p) => String(p.name || '') === name)
                || presets.find((p) => String(p.name || '').includes(name) || String(p.id).includes(name));
            if (!target) {
                return `preset not found: ${name} (available: ${presets.map((p) => p.name || p.id).join(', ')})`;
            }

            // Chỉnh bị nhóm mục hai phiên bản: khi tên preset chứa hậu tố 老马版/小马版, đồng bộ chuyển nhóm mục sổ thế giới
            // (loadWorldInfo lấy uid thực rồi ghi từng mục bằng /setentryfield, không quét mù uid, không kích hoạt toastr của máy chủ)
            let versionNote = '';
            const presetName = String(target.name || '');
            if (presetName.includes('老马版') || presetName.includes('小马版')) {
                const suffix = presetName.includes('老马版') ? '老马版' : '小马版';
                try {
                    const charBookName = await worldbook.getCharBookName();
                    if (charBookName) {
                        const stats = await worldbook.setVersionEntryGroups(charBookName, suffix);
                        versionNote = ` | entries: đã chuyển sang nhóm mục ${suffix} (${stats.laoCount} cặp mục; số mục đổi bật/tắt: lao=${stats.changedLao} xiao=${stats.changedXiao})`;
                    }
                } catch (e) {
                    warn(`version entry groups toggle failed: ${e?.message || e}`);
                }
            }

            if (target.id === data.activePresetId) {
                reinit();
                return `preset already active: ${target.name || target.id}${versionNote} (engine re-armed)`;
            }
            data.activePresetId = target.id;
            config.saveConfigData(data);
            await config.flushCardPersistNow();
            reinit();
            const enabled = (target.tasks || []).filter((t) => t.enabled).length;
            return `preset switched: ${target.name || target.id} | tasks: ${enabled}/${(target.tasks || []).length} enabled${versionNote} | engine re-armed`;
        }
        if (sub === 'read') {
            // /ruby read <từ khóa> [key=...] [json=true] [all=true] [book=chat|char] [raw=true]
            // Kênh dữ liệu chỉ đọc của frontend HTML trong tin nhắn: tra cứu mục sổ thế giới (đầu ra phân tích RUBY/bản ghi viết thẻ/thiết lập),
            // loadWorldInfo phân tích uid thực, không toastr, không tác dụng phụ (không tạo sổ, không ghi mục).
            // Mặc định: sổ thế giới trò chuyện (nơi chứa đầu ra phân tích RUBY), một mục tốt nhất, content đã thay thế macro.
            // book=char đọc sổ thế giới nhân vật (chính); raw=true giữ nguyên văn macro như {{user}}; json=true trả về bản ghi có cấu trúc.
            const flag = (v) => String(v ?? '').toLowerCase() === 'true' || v === true;
            const positional = rawText.split(/\s+/).slice(1).join(' ').trim();
            const asJson = flag(args?.json);
            const asAll = flag(args?.all);
            const raw = flag(args?.raw);
            const bookRaw = String(args?.book || 'chat').trim();
            const book = bookRaw.toLowerCase();
            try {
                const encodedKey = args?.key64 !== undefined;
                const key = encodedKey ? decodeURIComponent(args.key64) : String(args?.key ?? positional).trim();
                const primaryOnly = (flag(args?.strict) || encodedKey) && Boolean(key);
                let records;
                if (flag(args?.strict) || primaryOnly || args?.chatId !== undefined) {
                    const session = captureWriteReadSession(args?.chatId, book === 'chat');
                    records = await worldbook.readVerifiedEntries(book === 'chat' || book === 'char' ? book : bookRaw,
                        key, { all: asAll, primaryOnly }, session);
                    session.guard();
                } else if (book === 'char') {
                    records = await worldbook.readCharBookEntries(key, { all: asAll });
                } else if (book === 'chat') {
                    records = await worldbook.readChatBookEntries(key, { all: asAll });
                } else {
                    // Tên sổ bất kỳ: sổ thế giới nhập toàn cục (không cần gắn); sổ không tồn tại trả về []
                    records = await worldbook.readBookEntriesByName(bookRaw, key, { all: asAll });
                }
                if (records.length === 0) {
                    return asJson ? '[]' : (key ? `entry not found: ${key}` : 'no worldbook entries');
                }
                if (!raw) {
                    for (const r of records) r.content = worldbook.substitute(r.content);
                }
                if (asJson) {
                    return JSON.stringify(asAll ? records : records[0]);
                }
                return records.map((r) => String(r.content).trim()).filter(Boolean).join('\n\n---\n\n') || '(empty content)';
            } catch (e) {
                return `read failed: ${e?.message || e}`;
            }
        }
        if (sub === 'write') {
            // /ruby write key=<từ khóa> [book=chat|char|<tên sổ>] [var=<tên biến>] [content=...] [keys=...] [comment=...] [constant=true|false] [order=N] [depth=N]
            // Kênh dữ liệu ghi trực tiếp của frontend HTML trong tin nhắn: không qua AI phân tích, ghi thẳng toàn bộ nội dung vào mục sổ thế giới
            // (chưa tồn tại thì tạo, mặc định @D4/order100/cấm đệ quy kép; mục đã tồn tại chỉ cập nhật nội dung và trường trạng thái).
            // Ứng dụng điển hình: kết toán chiến đấu Giáp Phản Khách — sau khi frontend tung xúc xắc sẽ ghi đè toàn bộ YAML tình hình địch mới,
            // cơ giáp địch có độ nguyên vẹn về 0 bị xóa khỏi nội dung là hoàn tất "xóa". Ghi xong phát sự kiện ruby:chatbooks-changed để frontend đọc lại.
            const flag = (v) => String(v ?? '').toLowerCase() === 'true' || v === true;
            const bookRaw = String(args?.book || 'chat').trim();
            const book = bookRaw.toLowerCase();
            try {
                const key = String(args?.key64 === undefined ? (args?.key ?? '') : decodeURIComponent(args.key64));
                if (!key.trim()) {
                    return 'usage: /ruby write key=<từ khóa> [book=chat] [var=<tên biến>] [content=...] [keys=thêm cách nhau dấu phẩy] [comment=...] [constant=true|false] [order=N] [depth=N]';
                }
                const strict = flag(args?.strict);
                const encodedKey = args?.key64 !== undefined;
                const direct = strict || encodedKey || args?.data !== undefined || args?.chatId !== undefined;
                const { origin, guard } = captureWriteReadSession(args?.chatId, direct && book === 'chat');
                let bookName;
                if (!direct) {
                    bookName = book === 'chat' ? await worldbook.getChatBookName()
                        : book === 'char' ? await worldbook.getCharBookName() : bookRaw;
                    if (!bookName) return 'write failed: no world book available';
                }

                // data= chính văn mã hóa phần trăm > var= biến tạm > content= chính văn nội tuyến
                let content = '';
                const varName = String(args?.var || '').trim();
                if (args?.data !== undefined) {
                    content = decodeURIComponent(args.data);
                } else if (varName) {
                    content = String(await st(`/getvar ${varName}`) ?? '').trim();
                    guard();
                    // Dùng xong xóa ngay, tránh tồn đọng biến
                    try { await st(`/setvar key=${varName} ""`); } catch { /* Dọn thất bại không ảnh hưởng việc ghi */ }
                } else {
                    content = String(args?.content ?? '');
                }

                guard();
                const order = parseInt(String(args?.order ?? ''), 10);
                const options = {
                    key: encodedKey ? key : key.trim(),
                    content,
                    keys: String(args?.keys || ''),
                    comment: String(args?.comment || ''),
                    constant: flag(args?.constant),
                    order: Number.isFinite(order) ? order : 100,
                    depth: /^\d+$/.test(String(args?.depth ?? '')) ? Number(args.depth) : 4,
                    position: /^\d+$/.test(String(args?.position ?? '')) ? Number(args.position) : 4,
                    syncPlacement: flag(args?.placement),
                    primaryOnly: strict && Boolean(key),
                    normalizeActivation: strict && flag(args?.placement),
                    disable: args?.disable === undefined ? undefined : flag(args.disable),
                };
                let result;
                if (direct) {
                    result = await worldbook.writeVerifiedEntry(book === 'chat' || book === 'char' ? book : bookRaw,
                        options, { origin, guard });
                    bookName = result.book;
                } else {
                    result = await worldbook.writeEntryByKey(bookName, options);
                }
                guard();

                // Giống đường ống phân tích: ghi xong phát sóng ngay, thanh trạng thái/bảng địch frontend đọc lại tức thì
                try {
                    window.dispatchEvent(new CustomEvent('ruby:chatbooks-changed', {
                        detail: { key: options.key, keys: [options.key], source: 'write', book: bookName, uid: result.uid, created: result.created },
                    }));
                } catch { /* Lỗi sự kiện không ảnh hưởng việc ghi */ }

                return JSON.stringify({ ok: true, book: bookName, uid: result.uid, created: result.created, key: options.key });
            } catch (e) {
                return `write failed: ${e?.message || e}`;
            }
        }
        if (sub === 'status') {
            const es = getEngineState();
            const lines = [
                `armed: ${es.armed}`,
                `running: ${es.running}`,
                `layer: ${es.layer}`,
                `character: ${es.charName || 'none'}`,
                `aiReplies: ${es.aiCount}`,
                `cycle: ${es.cycleLength > 0 ? `${es.position}/${es.cycleLength}` : 'not configured'}`,
                `lastRun: ${es.lastRunSummary || 'never'}`,
                es.director?.enabled
                    ? `director: ON round=${es.director.round} pos=${es.director.position}/${es.director.cycleLength} plan=${es.director.planReady ? `${es.director.planCount} tasks` : 'none'}${es.director.lastRunOk === false ? ` (last failed: ${es.director.lastRunReason})` : ''}`
                    : 'director: off',
                es.lastError ? `lastError: ${es.lastError}` : null,
            ].filter(Boolean);
            return lines.join(' | ');
        }
        if (sub === 'reload' || sub === 'reinit') {
            reinit();
            return 'engine reloaded';
        }
                if (sub === 'resync') {
            syncFormatMark(undefined, args?.phase);
            return JSON.stringify({ ok: true, resynced: true, phase: args?.phase || null });
        }
if (sub === 'run') {
            // /ruby run task=<spec> [json=true] — giao diện chạy thủ công (một trong các kênh dữ liệu của nút HTML trong tin nhắn).
            // spec: id nhiệm vụ (1) / displayName / promptKey / outputKey / từ khóa bắt, phân tách dấu phẩy để chạy hàng loạt:
            //   /ruby run task=NộiTâm_BáiLâm,SinhLý_BáiLâm json=true
            // Mặc định trả về tóm tắt văn bản; json=true trả về {ok, summary, completed, failed, tasks:[{name, ok, outputKey}]} —
            // frontend lấy tasks[].outputKey rồi gọi /ruby read từng cái để làm mới bảng.
            // await đến khi phân tích hoàn tất (AI tạo sinh + ghi sổ thế giới) mới trả về.
            const flag = (v) => String(v ?? '').toLowerCase() === 'true' || v === true;
            const asJson = flag(args?.json);
            const format = (r) => {
                if (r && typeof r === 'object') return asJson ? JSON.stringify(r) : r.summary;
                return String(r);
            };
            if (args?.startup || flag(args?.startup)) {
                return format(await forceRun('startup'));
            }
            if (args?.all) {
                return format(await forceRun('all'));
            }
            if (args?.director || flag(args?.director)) {
                return format(await forceRun('director'));
            }
            const taskSpec = String(args?.task ?? args?.tasks ?? '').trim();
            if (!taskSpec) {
                return 'usage: /ruby run task=<id|tên tác vụ|từ khóa>[,...] [json=true] | /ruby run startup=true | /ruby run all=true | /ruby run director=true';
            }
            return format(await forceRun('task', taskSpec));
        }
        return 'usage: /ruby [panel | status | run | reload | preset <tên> | read <từ khóa> [json=true] [all=true] [book=chat|char|<tên sổ bất kỳ>] [raw=true] | write key=<từ khóa> [book=chat] [var=<tên biến>] [content=...] | cw ...]  (run: task=<id> | startup=true | all=true | director=true)';
    } catch (e) {
        return `RUBY error: ${e.message}`;
    }
}

function registerRubyCommand() {
    if (commandRegistered) return;
    const c = ctx();
    if (!c?.SlashCommandParser || !c?.SlashCommand) return;

    const namedArgs = [];
    if (c.SlashCommandNamedArgument?.fromProps) {
        namedArgs.push(
            c.SlashCommandNamedArgument.fromProps({
                name: 'task',
                description: 'task to force-run: id, displayName, promptKey, outputKey or scan keyword; comma-separated for multiple',
                typeList: [c.ARGUMENT_TYPE.STRING],
                isRequired: false,
            }),
            c.SlashCommandNamedArgument.fromProps({
                name: 'tasks',
                description: 'alias of task',
                typeList: [c.ARGUMENT_TYPE.STRING],
                isRequired: false,
            }),
            c.SlashCommandNamedArgument.fromProps({
                name: 'json',
                description: 'return structured JSON result (for HTML frontends)',
                typeList: [c.ARGUMENT_TYPE.BOOLEAN],
                isRequired: false,
            }),
            c.SlashCommandNamedArgument.fromProps({
                name: 'startup',
                description: 'force-run the startup task',
                typeList: [c.ARGUMENT_TYPE.BOOLEAN],
                isRequired: false,
            }),
            c.SlashCommandNamedArgument.fromProps({
                name: 'all',
                description: 'force-run all enabled tasks',
                typeList: [c.ARGUMENT_TYPE.BOOLEAN],
                isRequired: false,
            }),
            c.SlashCommandNamedArgument.fromProps({
                name: 'key',
                description: 'write: entry keyword to create or update',
                typeList: [c.ARGUMENT_TYPE.STRING],
                isRequired: false,
            }),
            c.SlashCommandNamedArgument.fromProps({
                name: 'book',
                description: 'write: chat (default) | char | any world book name',
                typeList: [c.ARGUMENT_TYPE.STRING],
                isRequired: false,
            }),
            c.SlashCommandNamedArgument.fromProps({
                name: 'var',
                description: 'write: temp variable name holding the content (supports multiline YAML)',
                typeList: [c.ARGUMENT_TYPE.STRING],
                isRequired: false,
            }),
            c.SlashCommandNamedArgument.fromProps({
                name: 'content',
                description: 'write: inline single-line content (prefer var= for multiline)',
                typeList: [c.ARGUMENT_TYPE.STRING],
                isRequired: false,
            }),
            c.SlashCommandNamedArgument.fromProps({
                name: 'keys',
                description: 'write: comma-separated extra keywords',
                typeList: [c.ARGUMENT_TYPE.STRING],
                isRequired: false,
            }),
            c.SlashCommandNamedArgument.fromProps({
                name: 'comment',
                description: 'write: entry comment/title',
                typeList: [c.ARGUMENT_TYPE.STRING],
                isRequired: false,
            }),
            c.SlashCommandNamedArgument.fromProps({
                name: 'constant',
                description: 'write: blue light (constant inject), default false',
                typeList: [c.ARGUMENT_TYPE.BOOLEAN],
                isRequired: false,
            }),
            c.SlashCommandNamedArgument.fromProps({
                name: 'order',
                description: 'write: insertion order for new entries, default 100',
                typeList: [c.ARGUMENT_TYPE.NUMBER],
                isRequired: false,
            }),
            c.SlashCommandNamedArgument.fromProps({
                name: 'depth',
                description: 'write: @D depth for new entries, default 4',
                typeList: [c.ARGUMENT_TYPE.NUMBER],
                isRequired: false,
            }),
        );
    }

    let unnamedArgs = [];
    try {
        unnamedArgs = [c.SlashCommandArgument.fromProps({
            description: 'subcommand: panel, status, run, reload',
            typeList: [c.ARGUMENT_TYPE.STRING],
            isRequired: false,
        })];
    } catch {
        unnamedArgs = [];
    }

    try {
        c.SlashCommandParser.addCommandObject(c.SlashCommand.fromProps({
            name: 'ruby',
            returns: 'status text',
            unnamedArgumentList: unnamedArgs,
            namedArgumentList: namedArgs,
            helpString: 'RUBY analyzer control: open panel, check status, force-run tasks, reload config, switch presets, read/write worldbook entries.<br>Examples: <code>/ruby panel</code>, <code>/ruby status</code>, <code>/ruby run task=NộiTâm_BáiLâm json=true</code>, <code>/ruby read NộiTâm_BáiLâm json=true</code>, <code>/ruby write key=ThiếtGiáp_QuânTình var=_rp_content</code>, <code>/ruby reload</code>',
            aliases: ['rubyanalyzer'],
            callback: rubyCommandCallback,
        }));
        commandRegistered = true;
        log('slash command /ruby registered');
    } catch (e) {
        warn('slash command registration failed:', e);
    }
}

function bootstrap() {
    if (!window.SillyTavern?.getContext) {
        warn('SillyTavern global not available yet');
        setTimeout(bootstrap, 1000);
        return;
    }
    registerRubyCommand();
    agentController.init();
    installAgentChat();
    initEngine();
    initScriptRuntime();
    initCardWriter();
    initUnifiedBook();
    initArchive();
    window.addEventListener('ruby:agent-mode-changed', () => reinit());
    ensureOrb();
    ensureQrBar();
    initSettingsDrawer();
    initTheme();
    log('RUBY Analyzer extension loaded (independent edition)');
}

bootstrap();

window.addEventListener('error', (e) => {
    if (String(e?.filename || '').includes('ruby-analyzer')) {
        warn('uncaught error:', e.message);
    }
});
