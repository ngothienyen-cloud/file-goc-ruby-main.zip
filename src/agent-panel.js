import { h } from './env.js';
import * as config from './config.js';
import { getKnowledgeIndex } from './agent-knowledge.js';

const DEFAULT_SETTINGS = {
    connection: 'ruby',
    url: '',
    key: '',
    model: '',
    rpm: 10,
    minIntervalMs: 1000,
    maxRequests: 30,
    maxMinutes: 15,
    maxTokens: 100000,
    contextChars: 240000,
    temperature: 0.6,
    retries: 2,
};

const SETTINGS_FIELDS = [
    { key: 'url', label: 'Địa chỉ API', type: 'url', placeholder: 'https://...' },
    { key: 'key', label: 'Khóa API', type: 'password', autocomplete: 'new-password' },
    { key: 'model', label: 'Mô hình', type: 'text', placeholder: 'Tên mô hình' },
    { key: 'rpm', label: 'Số yêu cầu mỗi phút', type: 'number', min: 1, step: 1 },
    { key: 'minIntervalMs', label: 'Khoảng cách yêu cầu tối thiểu (ms)', type: 'number', min: 0, step: 100 },
    { key: 'maxRequests', label: 'Số yêu cầu tối đa', type: 'number', min: 1, step: 1 },
    { key: 'maxMinutes', label: 'Thời gian chạy tối đa (phút)', type: 'number', min: 1, step: 1 },
    { key: 'maxTokens', label: 'Tokens đầu ra tối đa', type: 'number', min: 256, max: 100000, step: 1 },
    { key: 'contextChars', label: 'Ngưỡng tự sắp xếp (ký tự, 0 = tắt chủ động sắp xếp)', type: 'number', min: 0, step: 10000 },
    { key: 'temperature', label: 'Temperature', type: 'number', min: 0, max: 2, step: 0.1 },
    { key: 'retries', label: 'Số lần thử lại', type: 'number', min: 0, step: 1 },
];

const mountedRoots = new WeakMap();

function asText(value) {
    if (value == null) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    try { return JSON.stringify(value); } catch { return String(value); }
}

function redact(value, secrets) {
    let text = asText(value);
    for (const secret of secrets) {
        if (secret) text = text.split(secret).join('[Đã ẩn]');
    }
    return text;
}

function currentSecrets(root, settings) {
    const inputKey = root.querySelector('[data-agent-setting="key"]')?.value;
    return [settings?.key, inputKey].filter((value) => typeof value === 'string' && value.length > 0);
}

function formatTime(value) {
    if (!value) return '-';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? asText(value) : date.toLocaleTimeString();
}

function settingsMarkup(settings) {
    const values = { ...DEFAULT_SETTINGS, ...(settings || {}) };
    const connection = ['ruby', 'main', 'custom'].includes(values.connection) ? values.connection : 'ruby';
    const connectionOptions = [
        ['ruby', 'Cấu hình RUBY'],
        ['main', 'Cấu hình API chính'],
        ['custom', 'Tùy chỉnh'],
    ].map(([value, label]) => `<option value="${value}"${connection === value ? ' selected' : ''}>${label}</option>`).join('');
    const fields = SETTINGS_FIELDS.map((field) => {
        const attributes = [
            `type="${field.type}"`,
            `data-agent-setting="${field.key}"`,
            `value="${h(values[field.key])}"`,
            field.min != null ? `min="${field.min}"` : '',
            field.max != null ? `max="${field.max}"` : '',
            field.step != null ? `step="${field.step}"` : '',
            field.placeholder ? `placeholder="${h(field.placeholder)}"` : '',
            field.autocomplete ? `autocomplete="${field.autocomplete}"` : '',
            field.key === 'key' ? 'spellcheck="false"' : '',
        ].filter(Boolean).join(' ');
        return `<label class="agent-field"><span>${h(field.label)}</span><input ${attributes}></label>`;
    }).join('');

    const profileOptions = config.getApiProfiles().map((profile) => `<option value="${h(profile.id)}">${h(profile.name)}${profile.model ? ` · ${h(profile.model)}` : ''}</option>`).join('');
    const profileSelect = `<div class="agent-field"><span>Chuyển nhanh phương án API</span><span class="agent-profile-control"><select data-agent-profile><option value="">— Chọn phương án đã lưu —</option>${profileOptions}</select></span><span class="agent-profile-save"><input type="text" data-agent-profile-name maxlength="80" placeholder="Tên phương án mới"><button type="button" class="agent-button" data-agent-profile-save>Lưu hiện tại</button></span></div>`;

    return `
        <details class="agent-settings">
            <summary>Cài đặt API & giới hạn tốc độ <span class="agent-save-status" data-agent-save-status aria-live="polite"></span></summary>
            <div class="agent-settings-grid">
                <label class="agent-field"><span>Nguồn cấu hình</span><select data-agent-setting="connection">${connectionOptions}</select></label>
                ${profileSelect}
                ${fields}
            </div>
            <p class="agent-settings-note">Ngưỡng tự sắp xếp tính theo số ký tự JSON của tin nhắn yêu cầu, không phải số token, cũng không phải giới hạn cứng đầu vào; có thể tự nâng lên hoặc đặt 0. Khi đặt 0 sẽ không chủ động sắp xếp, chỉ thử sắp xếp khôi phục khi API báo rõ ngữ cảnh quá dài. Nó độc lập với "Tokens đầu ra tối đa" và không thể mở rộng cửa sổ ngữ cảnh thực tế của mô hình.</p>
            <p class="agent-settings-note">Địa chỉ, khóa và mô hình chỉ dùng khi kết nối "Tùy chỉnh"; các tùy chọn khác kế thừa kết nối đã cấu hình. Khi Google Gemini 4 dùng địa chỉ tương thích OpenAI chính thức, Agent tự động đặt suy luận medium và giữ ít nhất 16k không gian đầu ra, tránh token suy nghĩ chiếm mất lệnh gọi công cụ. Phiên dài sẽ tự động tóm tắt công việc và tiếp tục, văn bản gốc cũ lưu trong siêu dữ liệu trò chuyện hiện tại để Agent tra lại theo trang; yêu cầu sắp xếp cũng tính vào RPM và ngân sách yêu cầu. Xóa ngữ cảnh sẽ xóa luôn các bản lưu lịch sử này, không thay đổi sổ thế giới. Khóa chỉ lưu trong cài đặt tiện ích cục bộ, không ghi vào thẻ nhân vật hay hội thoại Agent. Cài đặt tự động lưu sau khi sửa.</p>
        </details>`;
}

function shellMarkup(settings) {
    return `
    <section class="ra-agent-panel" data-agent-controls aria-label="Bảng điều khiển Agent">
        <header class="agent-heading">
            <div>
                <div class="agent-eyebrow">Chế độ thực thi</div>
                <h2>Agent</h2>
            </div>
            <span class="agent-status" data-agent-status aria-live="polite">Đang chờ</span>
        </header>

        <div class="agent-mode-switch" role="group" aria-label="Chế độ thực thi Agent">
            <button type="button" data-agent-mode="steps" aria-pressed="false">Viết thẻ theo bước</button>
            <button type="button" data-agent-mode="agent" aria-pressed="false">Agent viết thẻ</button>
        </div>

        <p class="agent-run-note">Nhập và gửi nhiệm vụ trong khung trò chuyện SillyTavern; chuyển chế độ là bật ngay. Agent có thể sửa sổ thế giới chính hiện tại, sổ toàn cục đã chọn, sổ thế giới trò chuyện, cùng regex cục bộ và cấu hình RUBY của nhân vật hiện tại. Mọi thay đổi được lưu trực tiếp, xem quá trình thực thi và khác biệt ở nhật ký bên dưới. Quá trình tự tạo của tiện ích ngoài không do khung trò chuyện tiếp quản, vui lòng không chạy đồng thời.</p>

        <div class="agent-actions">
            <button type="button" class="agent-button agent-button-stop" data-agent-action="stop">Dừng</button>
            <button type="button" class="agent-button" data-agent-action="reset">Xóa ngữ cảnh Agent</button>
            <button type="button" class="agent-button" data-agent-action="refresh">Làm mới phạm vi</button>
        </div>

        <div class="agent-metrics" aria-label="Thống kê chạy Agent">
            <div><span>Giai đoạn</span><strong data-agent-phase>Đang chờ</strong></div>
            <div><span>Yêu cầu</span><strong data-agent-requests>0</strong></div>
            <div><span>Gọi công cụ</span><strong data-agent-tools>0</strong></div>
            <div><span>Lượng Token</span><strong data-agent-usage>0 / 0</strong></div>
            <div><span>Chờ đến</span><strong data-agent-wait>—</strong></div>
        </div>

        <div class="agent-error" data-agent-error role="alert" hidden></div>
        <div class="agent-feedback" data-agent-feedback aria-live="polite"></div>
        <div class="agent-feedback" data-agent-artifacts></div>

        <section class="agent-scope-section" aria-labelledby="agent-scope-title">
            <div class="agent-section-heading">
                <h3 id="agent-scope-title">Phạm vi hiện tại</h3>
                <span>Chính / Toàn cục / Trò chuyện & Nhân vật hiện tại</span>
            </div>
            <ul class="agent-scope-list" data-agent-scope></ul>
        </section>

        ${settingsMarkup(settings)}
        <details class="agent-settings"><summary>Kiến thức & Quy trình viết</summary>
            <p class="agent-settings-note">Viết theo từng đoạn: P0 đối chiếu → P1–P5 viết từng đoạn, kiểm tra từng mục → F tổng kiểm tra → phụ kiện & đóng gói thẻ. Agent đọc kiến thức theo nhu cầu; thanh trạng thái cung cấp 3 cách kết nối: bắt chính văn, dữ liệu sống RUBY và khung nhìn kịch bản tích hợp. Tư liệu làm việc được lưu trong các mục đang tắt của sổ thế giới được cấp phép.</p>
            <ul class="agent-scope-list">${getKnowledgeIndex().map((item) => `<li><strong>${h(item.title)}</strong><span>${h(item.summary)}</span></li>`).join('')}</ul>
        </details>

        <section class="agent-log-section" aria-labelledby="agent-log-title">
            <div class="agent-section-heading">
                <h3 id="agent-log-title">Nhật ký thao tác</h3>
                <span data-agent-log-count>0 / 80</span>
            </div>
            <ol class="agent-log-list" data-agent-logs></ol>
        </section>
    </section>`;
}

function getControls(root) {
    return root.matches?.('[data-agent-controls]') ? root : root.querySelector('[data-agent-controls]');
}

function setText(root, selector, value) {
    const element = root.querySelector(selector);
    if (element) element.textContent = value;
}

function renderScope(root, scope, secrets) {
    const list = root.querySelector('[data-agent-scope]');
    if (!list) return;
    const entries = Array.isArray(scope) ? scope : [];
    if (entries.length === 0) {
        list.innerHTML = '<li class="agent-scope-empty">Chưa phát hiện phạm vi khả dụng</li>';
        return;
    }
    list.innerHTML = entries.map((entry) => {
        const sources = Array.isArray(entry?.sources) ? entry.sources.map((source) => redact(source, secrets)).join(' · ') : redact(entry?.sources, secrets);
        return `<li><strong>${h(redact(entry?.name || entry?.id || 'Phạm vi chưa đặt tên', secrets))}</strong>${sources ? `<span>${h(sources)}</span>` : ''}</li>`;
    }).join('');
}

function renderLogs(root, logs, secrets) {
    const list = root.querySelector('[data-agent-logs]');
    const count = root.querySelector('[data-agent-log-count]');
    if (!list) return;
    const entries = Array.isArray(logs) ? logs.slice(-80) : [];
    if (count) count.textContent = `${entries.length} / 80`;
    if (entries.length === 0) {
        list.innerHTML = '<li class="agent-log-empty">Chưa có bản ghi thao tác</li>';
        return;
    }
    list.innerHTML = entries.map((entry) => {
        const details = entry?.data == null ? '' : (() => {
            let json;
            try { json = JSON.stringify(entry.data, null, 2); } catch { json = asText(entry.data); }
            return `<details><summary>Chi tiết</summary><pre>${h(redact(json, secrets))}</pre></details>`;
        })();
        return `<li class="agent-log-entry"><div class="agent-log-meta"><time>${h(formatTime(entry?.at))}</time><span>${h(redact(entry?.kind || 'event', secrets))}</span></div><div class="agent-log-text">${h(redact(entry?.text, secrets))}</div>${details}</li>`;
    }).join('');
}

export function updateAgentControls(root, state = {}) {
    const controls = getControls(root);
    if (!controls) return;
    const settings = { ...DEFAULT_SETTINGS, ...((root.__agentSettings) || {}) };
    const secrets = currentSecrets(controls, settings);
    const mode = state.mode === 'agent' ? 'agent' : 'steps';

    controls.querySelectorAll('[data-agent-mode]').forEach((button) => {
        const selected = button.dataset.agentMode === mode;
        button.classList.toggle('active', selected);
        button.setAttribute('aria-pressed', String(selected));
        button.disabled = Boolean(state.running || state.switching);
    });
    controls.querySelectorAll('[data-agent-setting]').forEach((input) => {
        input.disabled = Boolean(state.running || state.switching || (['url', 'key', 'model'].includes(input.dataset.agentSetting) && settings.connection !== 'custom'));
    });
    controls.querySelectorAll('[data-agent-action]').forEach((button) => {
        button.disabled = button.dataset.agentAction === 'stop' ? !state.running : Boolean(state.running || state.switching);
    });
    const status = state.error ? 'Bất thường' : state.running ? 'Đang chạy' : 'Đang chờ';
    const statusElement = controls.querySelector('[data-agent-status]');
    if (statusElement) {
        statusElement.textContent = status;
        statusElement.dataset.state = state.error ? 'error' : state.running ? 'running' : 'idle';
    }
    setText(controls, '[data-agent-phase]', redact(state.phase || 'Đang chờ', secrets));
    setText(controls, '[data-agent-requests]', asText(state.requestCount ?? 0));
    setText(controls, '[data-agent-tools]', asText(state.toolCount ?? 0));
    setText(controls, '[data-agent-usage]', `${asText(state.usage?.prompt_tokens ?? 0)} / ${asText(state.usage?.completion_tokens ?? 0)}`);
    setText(controls, '[data-agent-wait]', formatTime(state.waitUntil));

    const error = controls.querySelector('[data-agent-error]');
    if (error) {
        error.textContent = redact(state.error || '', secrets);
        error.hidden = !state.error;
    }
    renderScope(controls, state.scope, secrets);
    renderLogs(controls, state.logs, secrets);
    const artifacts = controls.querySelector('[data-agent-artifacts]');
    if (artifacts) artifacts.innerHTML = (state.artifacts || []).filter((item) => typeof item.url === 'string' && item.url.startsWith('blob:'))
        .map((item) => `<a href="${h(item.url)}" download="${h(item.fileName)}">Tải xuống ${h(item.fileName)}</a>`).join('<br>');
}

function feedback(root, message, kind = '') {
    const element = root.querySelector('[data-agent-feedback]');
    if (!element) return;
    element.textContent = message;
    element.dataset.kind = kind;
}

function settingValue(input) {
    if (input.type !== 'number') return input.value;
    const value = input.valueAsNumber;
    return Number.isFinite(value) ? value : null;
}

function refreshAgentProfileOptions(root) {
    const select = root.querySelector('[data-agent-profile]');
    if (!select) return;
    const previous = select.value;
    const options = ['<option value="">— Chọn phương án đã lưu —</option>', ...config.getApiProfiles().map((profile) => `<option value="${h(profile.id)}">${h(profile.name)}${profile.model ? ` · ${h(profile.model)}` : ''}</option>`)];
    select.innerHTML = options.join('');
    select.value = config.getApiProfiles().some((profile) => profile.id === previous) ? previous : '';
}

async function applyAgentProfile(root, controller, profile) {
    const connection = profile.provider === 'main' ? 'main' : 'custom';
    const patch = { connection, url: profile.url, key: profile.key, model: profile.model };
    const saved = await controller.saveSettings(patch);
    Object.assign(root.__agentSettings || {}, saved || patch);
    root.__agentSettings = { ...(root.__agentSettings || {}), ...(saved || patch) };
    updateAgentControls(root, controller.getState());
    const status = root.querySelector('[data-agent-save-status]');
    if (status) status.textContent = `Đã áp dụng: ${profile.name}`;
}

function saveAgentCurrentProfile(root, controller) {
    const settings = controller.getSettings?.() || {};
    const ruby = config.getApiConfig();
    const provider = settings.connection === 'custom' ? 'custom' : settings.connection === 'main' ? 'main' : ruby.provider;
    const source = settings.connection === 'custom' ? settings : ruby;
    const nameInput = root.querySelector('[data-agent-profile-name]');
    const name = String(nameInput?.value || '').trim();
    if (!name) {
        const status = root.querySelector('[data-agent-save-status]');
        if (status) status.textContent = 'Vui lòng điền tên phương án';
        nameInput?.focus();
        return;
    }
    const existing = config.getApiProfiles().find((profile) => profile.name === name);
    config.saveApiProfile({ ...(existing || {}), name, provider, url: source.url || '', key: source.key || '', model: source.model || '', stream: source.stream !== false });
    if (nameInput) nameInput.value = '';
    refreshAgentProfileOptions(root);
    globalThis.window?.dispatchEvent?.(new CustomEvent('ruby:api-profiles-changed'));
    const status = root.querySelector('[data-agent-save-status]');
    if (status) status.textContent = `Đã lưu: ${name}`;
}

function bindControls(root, controller, settings) {
    let actionPending = false;

    const onClick = async (event) => {
        const profileSave = event.target.closest?.('[data-agent-profile-save]');
        if (profileSave && root.contains(profileSave)) {
            saveAgentCurrentProfile(root, controller);
            return;
        }
        const modeButton = event.target.closest?.('[data-agent-mode]');
        if (modeButton && root.contains(modeButton)) {
            const nextMode = modeButton.dataset.agentMode;
            if (nextMode !== 'steps' && nextMode !== 'agent') return;
            feedback(root, 'Đang chuyển chế độ…');
            try {
                await controller.setMode(nextMode);
                updateAgentControls(root, controller.getState());
                feedback(root, nextMode === 'agent' ? 'Chế độ Agent đã bật' : 'Chế độ viết thẻ theo bước đã bật', 'success');
            } catch (error) {
                feedback(root, `Chuyển chế độ thất bại: ${asText(error?.message || error)}`, 'error');
            }
            return;
        }

        const button = event.target.closest?.('[data-agent-action]');
        if (!button || !root.contains(button) || actionPending) return;
        const action = button.dataset.agentAction;
        const actions = {
            stop: ['Đang dừng…', () => controller.stop(), 'Đã yêu cầu dừng, các sửa đổi đã hoàn tất sẽ được giữ lại'],
            reset: ['Đang xóa ngữ cảnh Agent…', () => controller.resetConversation(), 'Đã xóa ngữ cảnh Agent'],
            refresh: ['Đang làm mới phạm vi…', () => controller.refreshScope(), 'Đã làm mới phạm vi'],
        };
        const selected = actions[action];
        if (!selected) return;
        actionPending = true;
        button.disabled = true;
        feedback(root, selected[0]);
        try {
            await selected[1]();
            updateAgentControls(root, controller.getState());
            feedback(root, selected[2], 'success');
        } catch (error) {
            feedback(root, `Thao tác thất bại: ${asText(error?.message || error)}`, 'error');
        } finally {
            actionPending = false;
            if (button.isConnected) button.disabled = false;
        }
    };

    const onChange = async (event) => {
        const profileSelect = event.target.closest?.('[data-agent-profile]');
        if (profileSelect && root.contains(profileSelect)) {
            const profile = config.getApiProfiles().find((item) => item.id === profileSelect.value);
            if (!profile) return;
            const status = root.querySelector('[data-agent-save-status]');
            if (status) status.textContent = 'Đang áp dụng…';
            try {
                await applyAgentProfile(root, controller, profile);
            } catch (error) {
                if (status) status.textContent = `Áp dụng thất bại: ${asText(error?.message || error)}`;
            } finally {
                profileSelect.value = '';
            }
            return;
        }
        const input = event.target.closest?.('[data-agent-setting]');
        if (!input || !root.contains(input)) return;
        const key = input.dataset.agentSetting;
        const value = settingValue(input);
        if (value == null || (key === 'connection' && !['ruby', 'main', 'custom'].includes(value))) {
            const status = root.querySelector('[data-agent-save-status]');
            if (status) status.textContent = 'Vui lòng nhập giá trị hợp lệ';
            return;
        }
        const status = root.querySelector('[data-agent-save-status]');
        if (status) status.textContent = 'Đang lưu…';
        try {
            const saved = await controller.saveSettings({ [key]: value });
            Object.assign(settings, saved || { [key]: value });
            input.value = String(settings[key]);
            root.__agentSettings = { ...settings };
            updateAgentControls(root, controller.getState());
            if (status) status.textContent = 'Đã lưu';
        } catch (error) {
            input.value = String(settings[key] ?? '');
            updateAgentControls(root, controller.getState());
            if (status) status.textContent = `Lưu thất bại: ${asText(error?.message || error)}`;
        }
    };

    root.addEventListener('click', onClick);
    root.addEventListener('change', onChange);
    const onProfilesChanged = () => refreshAgentProfileOptions(root);
    globalThis.window?.addEventListener?.('ruby:api-profiles-changed', onProfilesChanged);
    return () => {
        root.removeEventListener('click', onClick);
        root.removeEventListener('change', onChange);
        globalThis.window?.removeEventListener?.('ruby:api-profiles-changed', onProfilesChanged);
    };
}

export function renderAgentControls(root, controller) {
    if (!root || !controller) throw new TypeError('renderAgentControls requires a root element and controller');
    const existing = mountedRoots.get(root);
    if (existing?.controller === controller) return existing.cleanup;
    if (existing) existing.cleanup();

    const settings = { ...DEFAULT_SETTINGS, ...(controller.getSettings?.() || {}) };
    root.__agentSettings = settings;
    root.innerHTML = shellMarkup(settings);
    const unbind = bindControls(root, controller, settings);
    let unsubscribe = () => {};
    if (typeof controller.onStateChange === 'function') {
        unsubscribe = controller.onStateChange((state) => updateAgentControls(root, state)) || (() => {});
    }
    const cleanup = () => {
        unbind();
        unsubscribe();
        mountedRoots.delete(root);
    };
    mountedRoots.set(root, { controller, cleanup });
    updateAgentControls(root, controller.getState?.() || {});
    return cleanup;
}
