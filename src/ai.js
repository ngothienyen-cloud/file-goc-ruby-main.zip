import { ctx, log, warn } from './env.js';
import { getSettings, persist, sanitizeGenParams } from './config.js';

const REQUEST_TIMEOUT_MS = 600000;
const OPENCODE_GO_MODELS_URL = 'https://opencode.ai/inference/go/v1';

export function normalizeBaseUrl(raw) {
    const base = String(raw || '').trim().replace(/\/+$/, '');
    if (!base) return '';
    const url = base.replace(/\/chat\/completions$/i, '');
    if (/\/(v\d+|beta)$/i.test(url)) return url;
    return url + '/v1';
}

export function isDeepSeekUrl(raw) {
    try { return new URL(raw).hostname.toLowerCase() === 'api.deepseek.com'; } catch { return false; }
}

export function prepareDeepSeekPayload(payload) {
    const isDeepSeek = payload.chat_completion_source === 'deepseek'
        || isDeepSeekUrl(payload.custom_url) || isDeepSeekUrl(payload.reverse_proxy)
        || /deepseek/i.test(String(payload.model || ''));
    if (!isDeepSeek || !Array.isArray(payload.messages)) return payload;
    return {
        ...payload,
        messages: payload.messages.map((message) => {
            if (message?.role !== 'assistant') return message;
            // Preserve returned reasoning verbatim; prefills and non-thinking history have none.
            const reasoning = typeof message.reasoning_content === 'string' ? message.reasoning_content
                : typeof message.reasoning === 'string' ? message.reasoning : '';
            return { ...message, reasoning_content: reasoning };
        }),
        // Merging assistant messages would discard reasoning and tool-call fields.
        custom_prompt_post_processing: '',
    };
}

export function isOpenCodeGoUrl(raw) {
    try {
        const url = new URL(raw);
        return url.hostname.toLowerCase() === 'opencode.ai' && /^\/inference\/go(?:\/|$)/i.test(url.pathname);
    } catch { return false; }
}

export function normalizeOpenCodeGoBaseUrl(raw) {
    const url = new URL(raw);
    if (!isOpenCodeGoUrl(url.toString())) return normalizeBaseUrl(raw);
    let path = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
    if (path === '/inference/go' || path === '/inference/go/v1') path = '/inference/go/openai/v1';
    else if (path === '/inference/go/openai') path += '/v1';
    url.pathname = path;
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/$/, '');
}

function createOpenCodeSessionId() {
    const random = globalThis.crypto?.randomUUID?.().replace(/-/g, '')
        || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 14)}`;
    return `ses_${random}`;
}

export function getOpenCodeSessionId(c = ctx()) {
    const store = getSettings();
    if (!store) return createOpenCodeSessionId();
    let conversationId = '';
    try { conversationId = String(c?.getCurrentChatId?.() || c?.chatId || c?.chatMetadata?.chat_id || c?.chatMetadata?.id || ''); } catch { /* use fallback */ }
    const character = c?.characters?.[c?.characterId]?.avatar || c?.character?.avatar || c?.characterAvatar || (c?.characterId ?? 'none');
    const scope = c?.groupId !== undefined && c?.groupId !== null ? `group:${c.groupId}` : `character:${character}`;
    const key = `chat:${scope}:${conversationId || 'unknown'}`.slice(0, 240);
    const sessions = store.api.openCodeSessions;
    if (Object.hasOwn(sessions, key)) return sessions[key];
    sessions[key] = createOpenCodeSessionId();
    const entries = Object.entries(sessions);
    if (entries.length > 100) store.api.openCodeSessions = Object.fromEntries(entries.slice(-100));
    persist();
    return store.api.openCodeSessions[key] || sessions[key];
}

export function makeOpenCodeHeaders(apiKey, c = ctx()) {
    return {
        Authorization: `Bearer ${apiKey || ''}`,
        'User-Agent': 'RubyAnalyzer/1.0',
        'x-opencode-session': getOpenCodeSessionId(c),
    };
}

function friendlyError(err) {
    const msg = String(err?.message || err || '');
    if (msg.includes('ECONNRESET') || msg.includes('socket hang up')) {
        return 'Kết nối API bị gián đoạn, vui lòng kiểm tra mạng hoặc cấu hình API';
    }
    if (msg.includes('ETIMEDOUT') || msg.includes('timeout') || msg.includes('Timeout')) {
        return 'Yêu cầu API quá thời gian, vui lòng thử lại sau';
    }
    return msg || 'Lỗi không xác định';
}

export function buildGenerationPayload({ apiCfg, genParams, messages }) {
    const isDeepSeek = isDeepSeekUrl(apiCfg.url);
    const isOpenCodeGo = isOpenCodeGoUrl(apiCfg.url);
    const gen = sanitizeGenParams(genParams);
    const customUrl = isOpenCodeGo ? normalizeOpenCodeGoBaseUrl(apiCfg.url) : normalizeBaseUrl(apiCfg.url);
    const payload = {
        messages,
        model: apiCfg.model,
        chat_completion_source: isDeepSeek || isOpenCodeGo ? 'custom' : 'openai',
        ...(isDeepSeek || isOpenCodeGo
            ? {
                custom_url: customUrl,
                custom_include_headers: JSON.stringify(isOpenCodeGo
                    ? makeOpenCodeHeaders(apiCfg.key)
                    : { Authorization: `Bearer ${apiCfg.key || ''}` }),
            }
            : { reverse_proxy: customUrl, proxy_password: apiCfg.key || '' }),
        stream: apiCfg.stream !== false,
    };
    // Chỉ gửi tham số do người chơi bật tường minh và vượt qua làm sạch hợp lệ; phần còn lại không đưa vào thân yêu cầu,
    // để phía thượng nguồn dùng mặc định (tránh các giá trị bất hợp lệ như top_k=0 gửi tới nhà cung cấp)
    for (const key of ['temperature', 'top_p', 'top_k', 'presence_penalty', 'frequency_penalty', 'max_tokens']) {
        if (gen[key] !== undefined) payload[key] = gen[key];
    }
    if (gen.reasoning_effort && (!isDeepSeek || apiCfg.thinkingEnabled === true)) {
        payload.reasoning_effort = gen.reasoning_effort;
    }
    const customBody = {};
    if (isDeepSeek) {
        customBody.thinking = { type: apiCfg.thinkingEnabled === true ? 'enabled' : 'disabled' };
        if (apiCfg.thinkingEnabled === true && gen.reasoning_effort) customBody.reasoning_effort = gen.reasoning_effort;
    } else if (isOpenCodeGo && gen.reasoning_effort) {
        customBody.reasoning_effort = gen.reasoning_effort;
    }
    if (Object.keys(customBody).length) payload.custom_include_body = JSON.stringify(customBody);
    return prepareDeepSeekPayload(payload);
}

/**
 * Dịch vụ yêu cầu chính thức của SillyTavern (ChatCompletionService của ST 1.16 custom-request.js):
 * Dùng chung điểm cuối backend, quy ước lắp ghép tải trọng và trình phân tích SSE với quá trình tạo trò chuyện bình thường
 * (EventSourceStream + getStreamingReply), yêu cầu gửi đi đồng dạng hoàn toàn với tạo sinh SillyTavern thông thường.
 */
async function callViaTavernService({ apiCfg, genParams, messages, signal }) {
    const c = ctx();
    const service = c?.ChatCompletionService;
    if (!service || typeof service.processRequest !== 'function') {
        return null;
    }
    const payload = service.createRequestData
        ? service.createRequestData(buildGenerationPayload({ apiCfg, genParams, messages }))
        : buildGenerationPayload({ apiCfg, genParams, messages });

    const result = await service.processRequest(payload, {}, true, signal);

    if (payload.stream) {
        if (typeof result !== 'function') {
            throw new Error('Định dạng phản hồi luồng (stream) bất thường');
        }
        let text = '';
        let chunkCount = 0;
        let lastChunkDump = '';
        for await (const chunk of result()) {
            chunkCount++;
            text = chunk.text || text;
            lastChunkDump = JSON.stringify(chunk)?.slice(0, 300) || String(chunk);
        }
        if (!text.trim()) {
            // Chẩn đoán: luồng chạy xong nhưng văn bản tích lũy trống — in ra số chunk và hình dạng gốc của chunk cuối,
            // phân biệt ba trường hợp: điểm cuối thực sự không trả văn bản (chặn an toàn/vỏ luồng giả rỗng),
            // chỉ trả reasoning_content (mô hình suy luận không xuất chính văn), hình dạng trường chunk không khớp
            warn(`streaming finished with empty text: ${chunkCount} chunk(s) received, last chunk = ${lastChunkDump || '(no chunks)'}`);
            throw new Error('API trả về nội dung trống');
        }
        return text;
    }

    const content = result?.content;
    if (!content || String(content).trim().length < 1) {
        warn(`non-stream response empty: ${JSON.stringify(result)?.slice(0, 300)}`);
        throw new Error('API trả về nội dung trống');
    }
    return String(content);
}

function extractContentFromResponse(data) {
    const choice = Array.isArray(data?.choices) ? data.choices[0] : null;
    if (choice?.message?.content !== undefined) return String(choice.message.content);
    if (choice?.text !== undefined) return String(choice.text);
    if (typeof data?.content === 'string') return data.content;
    if (typeof data?.text === 'string') return data.text;
    return '';
}

/**
 * Dự phòng tương thích: gọi trực tiếp điểm cuối backend SillyTavern (môi trường không có ChatCompletionService).
 * Vẫn do máy chủ SillyTavern chuyển tiếp ra ngoài, không phát sinh kết nối trực tiếp từ trình duyệt.
 * forceNonStream: ép không dùng luồng. Lỗi thượng nguồn của yêu cầu không luồng sẽ trả về nguyên JSON {error:{message}}
 * (thay vì chỉ truyền mã trạng thái như luồng), lấy được thông báo lỗi thật từ nhà cung cấp.
 */
async function callViaBackendEndpoint({ apiCfg, genParams, messages, forceNonStream = false }) {
    const c = ctx();
    if (!c || typeof c.getRequestHeaders !== 'function') throw new Error('SillyTavern context unavailable');
    const payload = buildGenerationPayload({ apiCfg, genParams, messages });
    if (forceNonStream) payload.stream = false;
    if (!payload.reverse_proxy && !payload.custom_url) throw new Error('Chưa cấu hình địa chỉ API');
    if (!payload.model) throw new Error('Chưa cấu hình tên mô hình');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort('timeout'), REQUEST_TIMEOUT_MS);

    try {
        const response = await fetch('/api/backends/chat-completions/generate', {
            method: 'POST',
            headers: { ...c.getRequestHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: controller.signal,
        });

        if (!response.ok) {
            const errText = await response.text().catch(() => '');
            throw new Error(`HTTP ${response.status}: ${errText.slice(0, 300)}`);
        }

        if (payload.stream && response.body) {
            return await readSseStream(response);
        }

        const data = await response.json();
        if (data?.error) throw new Error(String(data.message || data.error?.message || 'API returned error'));
        const text = extractContentFromResponse(data);
        if (!text) throw new Error('API trả về nội dung trống');
        return text;
    } catch (e) {
        if (e?.name === 'AbortError' || String(e?.message || e) === 'timeout') {
            throw new Error('Yêu cầu API quá thời gian, vui lòng thử lại sau');
        }
        throw new Error(friendlyError(e));
    } finally {
        clearTimeout(timer);
    }
}

async function readSseStream(response) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let result = '';

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const payload = trimmed.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;
            try {
                const chunk = JSON.parse(payload);
                if (chunk.error) throw new Error(String(chunk.message || 'stream error'));
                const delta = chunk.choices?.[0]?.delta?.content;
                if (typeof delta === 'string') result += delta;
                const messageContent = chunk.choices?.[0]?.message?.content;
                if (!delta && typeof messageContent === 'string') result += messageContent;
            } catch (e) {
                if (e instanceof SyntaxError) continue;
                throw e;
            }
        }
    }
    if (!result.trim()) throw new Error('API trả về nội dung trống');
    return result;
}

/**
 * Đường dẫn API chính: đi qua lệnh gọi quiet của generateRaw gốc của SillyTavern.
 * - Lời nhắc vượt qua tiêm preset: lệnh gọi quiet không đi qua prepareOpenAIMessages (main prompt/jailbreak/thẻ nhân vật/lịch sử trò chuyện
 *   đều không bị tiêm), thứ gửi đi chỉ có mảng tin nhắn do phá giới hạn RUBY lắp ghép, cùng cơ chế với lời nhắc im lặng của SillyTavern;
 * - Tham số lấy mẫu: lệnh gọi quiet mặc định kế thừa cài đặt lấy mẫu của preset hiện tại, ở đây dùng móc sự kiện chính thức CHAT_COMPLETION_SETTINGS_READY
 *   để ghi đè theo cấu hình RUBY (so sánh tham chiếu xác nhận chỉ áp dụng cho yêu cầu này, nhận xong gỡ ngay).
 */
async function callMainApi({ genParams, messages }) {
    const c = ctx();
    if (!c || typeof c.generateRaw !== 'function') throw new Error('generateRaw unavailable');

    const options = { prompt: messages };
    const maxLength = Number(genParams.max_tokens);
    if (Number.isFinite(maxLength) && maxLength > 0) {
        options.responseLength = maxLength;
    }

    const sanitized = sanitizeGenParams(genParams);
    const patchable = {};
    for (const key of ['temperature', 'top_p', 'top_k', 'presence_penalty', 'frequency_penalty']) {
        if (sanitized[key] !== undefined) patchable[key] = sanitized[key];
    }
    if (sanitized.reasoning_effort) patchable.reasoning_effort = sanitized.reasoning_effort;

    let hook = null;
    const detach = () => {
        if (hook) {
            c.eventSource.removeListener(c.eventTypes.CHAT_COMPLETION_SETTINGS_READY, hook);
            hook = null;
        }
    };

    const isChatCompletion = c.mainApi === 'openai';
    if (isChatCompletion && c.eventSource && c.eventTypes?.CHAT_COMPLETION_SETTINGS_READY) {
        const marker = messages[0];
        hook = (generateData) => {
            // So sánh tham chiếu: createRawPrompt/createGenerationParameters đều không thay thế đối tượng tin nhắn, tham chiếu giữ nguyên
            if (!Array.isArray(generateData?.messages) || !generateData.messages.includes(marker)) return;
            Object.assign(generateData, patchable);
            Object.assign(generateData, prepareDeepSeekPayload(generateData));
            detach();
        };
        c.eventSource.on(c.eventTypes.CHAT_COMPLETION_SETTINGS_READY, hook);
    } else if (Object.keys(patchable).length > 0 && !isChatCompletion) {
        warn('API chính hiện tại là kênh Text Completion, tham số tạo sinh RUBY không ghi đè (dùng theo cài đặt lấy mẫu kết nối hiện tại của SillyTavern)');
    }

    try {
        const text = await c.generateRaw(options);
        if (!text || String(text).trim().length < 1) throw new Error('API trả về nội dung trống');
        return String(text);
    } finally {
        detach();
    }
}

let providerNonStreamOnly = false;

export async function callModel({ apiCfg, genParams, messages, taskLabel }) {
    const viaMain = apiCfg.provider !== 'custom';
    // Tóm tắt tải trọng: mỗi lần gọi đều in số tin nhắn/chuỗi vai trò/tổng ký tự — đối chiếu song song nhiệm vụ và đạo diễn cùng kênh,
    // khi trả về trống thì so trực tiếp chênh lệch tải trọng hai bên, không cần đoán mò
    const payloadSummary = Array.isArray(messages)
        ? `${messages.length} mục [${messages.map((m) => m?.role || '?').join(',')}] ${messages.reduce((sum, m) => sum + String(m?.content ?? '').length, 0)} ký tự`
        : `Tải trọng không phải mảng: ${typeof messages}`;
    log(`AI call: ${taskLabel || 'task'} | channel=${viaMain ? 'tavern generateRaw quiet (kênh chính, bỏ qua tiêm preset)' : 'tavern ChatCompletionService (điểm cuối tùy chỉnh)'} | url=${viaMain ? '-' : (apiCfg.url || 'Chưa cấu hình')} | model=${viaMain ? 'Kết nối SillyTavern hiện tại' : (apiCfg.model || 'Chưa đặt')} | stream=${viaMain ? '(tự kênh chính)' : (apiCfg.stream !== false)} | payload=${payloadSummary}`);

    if (viaMain) {
        return callMainApi({ genParams, messages });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort('timeout'), REQUEST_TIMEOUT_MS);
    try {
        const effectiveStream = !providerNonStreamOnly && apiCfg.stream !== false;
        try {
            const text = await callViaTavernService({ apiCfg: { ...apiCfg, stream: effectiveStream }, genParams, messages, signal: controller.signal });
            if (text !== null) return text;
            warn('ChatCompletionService unavailable, falling back to backend endpoint request');
            return await callViaBackendEndpoint({ apiCfg: { ...apiCfg, stream: effectiveStream }, genParams, messages });
        } catch (e) {
            const msg = String(e?.message || e || '');
            // Hai loại "khởi tạo luồng thất bại" tự động hạ xuống không luồng thử lại một lần:
            // ① Thượng nguồn từ chối luồng ("Got response status NNN") — luồng dịch vụ chính thức sẽ vứt bỏ thân lỗi thượng nguồn
            //   (throw của tryParseStreamingError bị catch của chính nó nuốt), lỗi thượng nguồn không luồng trả về nguyên JSON
            //    nên lấy được lỗi thật từ nhà cung cấp; nếu nhà cung cấp chỉ không hỗ trợ luồng thì thử lại sẽ thành công ngay;
            // ② Tiếp quản ống luồng thất bại ("Cannot pipe a locked stream") — luồng thân phản hồi bị tiện ích bên thứ ba
            //   (móc luồng của loại tóm tắt/ký ức gọi getReader() sớm mà không nhả) khóa lại, EventSourceStream của ST
            //    không tiếp quản được; không luồng đi qua response.json() hoàn toàn né pipeThrough, thử lại là xong.
            // Chú ý: khởi tạo luồng thành công nhưng nội dung trống không thuộc diện này — phương thức truyền tải bắt buộc theo đúng cài đặt API cơ bản RUBY,
            // không thiết kế hạ cấp/chuyển đổi độc lập nào (lần thử lại này là ngoại lệ khi "luồng căn bản chưa thiết lập được").
            if (/^Got response status/.test(msg) || msg.includes('Cannot pipe a locked stream')) {
                warn(`streaming setup rejected (${msg}); retrying without stream`);
                const text = await callViaBackendEndpoint({ apiCfg, genParams, messages, forceNonStream: true });
                if (apiCfg.stream !== false && !providerNonStreamOnly) {
                    providerNonStreamOnly = true;
                    warn('streaming unavailable this session (provider rejected or stream locked by another extension); remaining calls will skip streaming');
                }
                return text;
            }
            throw e instanceof Error ? e : new Error(msg);
        }
    } catch (e) {
        if (e?.name === 'AbortError' || String(e?.message || e) === 'timeout') {
            throw new Error('Yêu cầu API quá thời gian, vui lòng thử lại sau');
        }
        throw new Error(friendlyError(e));
    } finally {
        clearTimeout(timer);
    }
}

export async function fetchModelList(baseUrl, apiKey) {
    const c = ctx();
    if (isOpenCodeGoUrl(baseUrl)) {
        if (typeof c?.getRequestHeaders !== 'function') throw new Error('SillyTavern context unavailable');
        const headers = { Authorization: `Bearer ${apiKey || ''}`, 'User-Agent': 'RubyAnalyzer/1.0' };
        const res = await fetch('/api/backends/chat-completions/status', {
            method: 'POST',
            headers: c.getRequestHeaders(),
            body: JSON.stringify({
                chat_completion_source: 'custom',
                custom_url: OPENCODE_GO_MODELS_URL,
                custom_include_headers: JSON.stringify(headers),
            }),
        });
        const data = await res.json().catch(() => null);
        const models = Array.isArray(data?.data)
            ? data.data.filter((m) => !m?.type || m.type === 'chat').map((m) => m?.id).filter(Boolean)
            : [];
        if (res.ok && models.length) return [...new Set(models)];
        const message = data?.message || data?.error?.message || `${res.status} ${res.statusText || ''}`.trim();
        throw new Error(`Lấy danh sách mô hình OpenCode Go thất bại (${message})`);
    }
    const cleanBase = String(baseUrl || '').trim()
        .replace(/\/+$/, '')
        .replace(/\/(?:v\d+|beta)\/chat\/completions$/i, '')
        .replace(/\/chat\/completions$/i, '')
        .replace(/\/models$/i, '');

    if (!cleanBase) throw new Error('Vui lòng điền địa chỉ API');

    if (typeof c?.getRequestHeaders === 'function') {
        try {
            const res = await fetch('/api/backends/chat-completions/status', {
                method: 'POST',
                headers: c.getRequestHeaders(),
                body: JSON.stringify({
                    chat_completion_source: 'openai',
                    reverse_proxy: cleanBase,
                    proxy_password: apiKey || '',
                }),
            });
            if (res.ok) {
                const data = await res.json();
                const items = Array.isArray(data?.data) ? data.data.map((m) => m?.id).filter(Boolean) : [];
                if (items.length > 0) return [...new Set(items)];
            }
        } catch { /* fall through to direct fetch */ }
    }

    const candidates = [...new Set([
        `${cleanBase}/models`,
        `${cleanBase}/v1/models`,
        /\/(v\d+|beta)$/i.test(cleanBase) ? `${cleanBase.replace(/\/(v\d+|beta)$/i, '')}/v1/models` : '',
    ].filter(Boolean))];

    let lastError = '';
    for (const url of candidates) {
        try {
            const res = await fetch(url, {
                headers: { 'Authorization': `Bearer ${apiKey || ''}`, 'Accept': 'application/json' },
            });
            if (res.ok) {
                const data = await res.json();
                const items = Array.isArray(data?.data) ? data.data.map((m) => m?.id).filter(Boolean) : [];
                if (items.length > 0) return [...new Set(items)];
            }
            lastError = `${res.status} ${res.statusText || ''}`.trim();
        } catch (e) {
            lastError = e?.message || '';
        }
    }
    throw new Error(`Kết nối thất bại, vui lòng kiểm tra URL và KEY${lastError ? ` (${lastError})` : ''}`);
}
