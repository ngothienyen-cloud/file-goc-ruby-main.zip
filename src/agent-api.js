import { ctx } from './env.js';
import { getApiConfig } from './config.js';
import { isDeepSeekUrl, isOpenCodeGoUrl, makeOpenCodeHeaders, normalizeBaseUrl, normalizeOpenCodeGoBaseUrl, prepareDeepSeekPayload } from './ai.js';

function normalizeAgentBaseUrl(raw) {
    const url = new URL(raw);
    if (url.hostname.toLowerCase() !== 'generativelanguage.googleapis.com') {
        const path = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
        if (/\/v\d+(?:beta\d*)?\/openai$/i.test(path) || /\/chat\/completions\/?$/i.test(url.pathname)) {
            url.pathname = path;
            url.search = ''; url.hash = '';
            return url.toString().replace(/\/$/, '');
        }
        if (/\/models\/[^/]+:(?:streamGenerateContent|generateContent)/i.test(path)) {
            throw new Error('Kết nối tùy chỉnh Agent dùng giao thức tương thích OpenAI, không thể điền địa chỉ generateContent gốc của Gemini; vui lòng chọn API chính của SillyTavern hoặc địa chỉ tương thích OpenAI của cổng');
        }
        return normalizeBaseUrl(raw);
    }
    let path = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
    if (!path || path === '/') path = '/v1beta/openai';
    else if (path === '/v1beta' || path === '/v1') path += '/openai';
    else if (/^\/v1beta\/openai(?:\/v1)?$/i.test(path)) path = '/v1beta/openai';
    else throw new Error('Địa chỉ Google Gemini OpenAI-compatible API phải kết thúc bằng /v1beta/openai');
    url.pathname = path;
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/$/, '');
}

/** Payload generation uses local connection settings; no role card/history/other tools are included. */
export async function buildAgentPayload(settings, messages, definitions, { getContext = ctx, getRubyApi = getApiConfig, loadMain = () => import('/scripts/openai.js'), routerUnicodeInput } = {}) {
    const c = getContext();
    const ruby = settings.connection === 'ruby' ? getRubyApi() : null;
    const viaMain = settings.connection === 'main' || (ruby && ruby.provider !== 'custom');
    let payload;
    let modelName = '';
    if (viaMain) {
        if (c?.mainApi !== 'openai') throw new Error('Agent cần kết nối Chat Completion hỗ trợ gọi công cụ; vui lòng dùng Chat Completion của SillyTavern hoặc cấu hình API chuyên dụng cho Agent');
        const main = await loadMain();
        const model = main.getChatCompletionModel?.(main.oai_settings);
        if (!model) throw new Error('Kết nối Chat Completion hiện tại của SillyTavern chưa chọn mô hình');
        modelName = model;
        const result = await main.createGenerationParameters(main.oai_settings, model, 'quiet', structuredClone(messages));
        payload = { ...result.generate_data };
        // User custom bodies can replace messages or invoke provider features outside the contract.
        delete payload.custom_include_body;
        delete payload.custom_exclude_body;
        delete payload.custom_include_headers;
        for (const field of ['assistant_prefill', 'assistant_impersonation', 'stop', 'logit_bias', 'user_name', 'char_name', 'group_names']) delete payload[field];
        payload.custom_prompt_post_processing = '';
        payload.enable_web_search = false;
        payload.request_images = false;
    } else {
        const url = ruby ? ruby.url : settings.url;
        const key = ruby ? ruby.key : settings.key;
        const model = ruby ? ruby.model : settings.model;
        if (!url?.trim() || !model?.trim()) throw new Error('Vui lòng điền địa chỉ API Agent và tên mô hình, hoặc chọn kết nối đã cấu hình');
        modelName = model;
        const parsed = new URL(url);
        if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('Địa chỉ API phải là địa chỉ HTTP(S) không nhúng thông tin xác thực');
        const isDeepSeek = isDeepSeekUrl(url);
        const isOpenCodeGo = isOpenCodeGoUrl(url);
        if (isDeepSeek || isOpenCodeGo) {
            payload = {
                chat_completion_source: 'custom',
                custom_url: isOpenCodeGo ? normalizeOpenCodeGoBaseUrl(url) : normalizeAgentBaseUrl(url),
                custom_include_headers: JSON.stringify(isOpenCodeGo
                    ? makeOpenCodeHeaders(key, c)
                    : { Authorization: `Bearer ${key || ''}` }),
                ...(isDeepSeek ? {
                    custom_include_body: JSON.stringify({ thinking: { type: (ruby?.thinkingEnabled ?? settings.thinkingEnabled) === true ? 'enabled' : 'disabled' } }),
                } : {}),
                model,
            };
        } else {
            payload = { chat_completion_source: 'openai', reverse_proxy: normalizeAgentBaseUrl(url), proxy_password: key || '', model };
        }
    }
    const isGemini4 = /gemini-4-/i.test(modelName);
    return prepareDeepSeekPayload({ ...payload, messages: structuredClone(messages), tools: structuredClone(definitions), tool_choice: 'auto',
        stream: false, n: 1, max_tokens: isGemini4 ? Math.max(settings.maxTokens, 16384) : settings.maxTokens,
        temperature: settings.temperature, ...(isGemini4 ? { reasoning_effort: 'medium' } : {}),
        ...(/gemini/i.test(modelName) && Number.isSafeInteger(routerUnicodeInput?.user_floor) && routerUnicodeInput.user_floor >= 0
            ? { router_unicode_input: routerUnicodeInput } : {}) });
}

export async function requestAgent({ settings, messages, definitions, signal, getContext = ctx, payloadDependencies, routerUnicodeInput, onConnection = () => {} }) {
    let payload;
    try {
        payload = await buildAgentPayload(settings, messages, definitions, { getContext, routerUnicodeInput, ...payloadDependencies });
    } catch (error) {
        throw new Error(`Chuẩn bị yêu cầu Agent thất bại (nguồn: ${settings.connection}, chưa gửi tới backend SillyTavern): ${error.message}`);
    }
    if (signal?.aborted) throw Object.assign(new Error('Agent đã dừng'), { name: 'AbortError' });
    let endpoint = '';
    try { const parsed = new URL(payload.reverse_proxy || payload.custom_url); endpoint = parsed.origin + parsed.pathname; } catch { endpoint = 'Điểm cuối mặc định nhà cung cấp SillyTavern'; }
    onConnection({ selection: settings.connection, source: payload.chat_completion_source, model: payload.model, endpoint });
    const c = getContext();
    const response = await fetch('/api/backends/chat-completions/generate', {
        method: 'POST', headers: { ...c.getRequestHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(payload), signal,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || data?.error) {
        const detail = typeof data?.error === 'string' ? data.error : data?.error?.message || data?.message || 'Yêu cầu thất bại';
        const error = new Error(`Yêu cầu SillyTavern trả về HTTP ${response.status} (nguồn: ${payload.chat_completion_source}, mô hình: ${payload.model}; thượng nguồn có nhận được hay không cần xem nhật ký SillyTavern): ${String(detail)}`);
        const retryAfter = response.headers.get('Retry-After');
        if (retryAfter) error.retryAfterMs = /^\d+(?:\.\d+)?$/.test(retryAfter) ? Number(retryAfter) * 1000 : Math.max(0, Date.parse(retryAfter) - Date.now());
        throw error;
    }
    return data;
}
