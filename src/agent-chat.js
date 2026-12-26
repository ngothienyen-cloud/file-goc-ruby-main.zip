import { ctx } from './env.js';
import { agentController } from './agent-controller.js';
import { isAgentMode } from './agent-mode.js';

export function getAgentComposerStatus(state = {}) {
    if (state.mode !== 'agent') return { tone: 'off', text: '' };
    if (state.switching) return { tone: 'busy', text: 'RUBY Agent: Đang chuyển chế độ, vui lòng đợi' };
    if (state.running) {
        const phase = state.phase || 'Đang xử lý';
        const waiting = ['Đang yêu cầu mô hình', 'Chờ giới hạn tốc độ'].includes(phase) || phase.startsWith('Chờ');
        return { tone: 'busy', text: `RUBY Agent: ${waiting ? 'Đang chờ phản hồi' : phase} · Đang làm việc, nội dung nhập mới sẽ được giữ lại` };
    }
    return { tone: 'idle', text: 'RUBY Agent: Đang rảnh, có thể nhập và gửi tại đây' };
}

export function agentKeyAction(event, { composer = false, inputFocus = composer, popup = false, editing = false, sendOnEnter = false, hasText = false } = {}) {
    if (popup) return null;
    if (['ArrowLeft', 'ArrowRight'].includes(event.key) && !inputFocus && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey && !hasText) return 'blocked';
    if (event.key !== 'Enter') return null;
    if (event.isComposing || event.keyCode === 229) return event.ctrlKey || event.altKey ? 'composition' : null;
    if (event.ctrlKey && editing) return null;
    if (event.altKey) return 'blocked';
    if (event.ctrlKey) return composer && hasText && sendOnEnter ? 'send' : 'blocked';
    if (composer && !event.shiftKey && sendOnEnter) return 'send';
    return null;
}

export function installAgentChat({ document: doc = globalThis.document, getContext = ctx, controller = agentController, notify = (text) => globalThis.window?.toastr?.warning?.(text) } = {}) {
    if (!doc) return () => {};
    const submitDraft = () => {
        const textarea = doc.querySelector('#send_textarea');
        if (!textarea) return;
        const c = getContext();
        const text = textarea.value;
        if (controller.getState().running) { notify('Agent đang làm việc, nội dung đã nhập hiện tại được giữ lại; vui lòng dừng hoặc đợi hoàn tất trước'); return; }
        if (c?.is_send_press || c?.isGenerating?.() || c?.streamingProcessor && !c.streamingProcessor.isFinished) {
            notify('SillyTavern vẫn đang tạo phản hồi, vui lòng dừng lượt tạo gốc trước khi gửi nhiệm vụ Agent'); return;
        }
        if (!text.trim()) { notify('Chế độ Agent không tự động viết tiếp, vui lòng nhập yêu cầu'); return; }
        // Slash text is intentionally treated as an Agent instruction, never evaluated by STscript.
        textarea.value = '';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        controller.submit(text).catch((error) => {
            if (!textarea.value) { textarea.value = text; textarea.dispatchEvent(new Event('input', { bubbles: true })); }
            notify(error.message);
        });
    };
    const onClick = (event) => {
        if (!isAgentMode(getContext())) return;
        const target = event.target?.closest?.('#send_but, #mes_stop, #option_regenerate, #option_continue, #mes_continue, #option_impersonate, #mes_impersonate, .swipe_left, .swipe_right');
        if (!target) return;
        event.preventDefault(); event.stopImmediatePropagation();
        if (target.id === 'send_but') submitDraft();
        else if (target.id === 'mes_stop') controller.stop();
        else notify('Chế độ Agent không thực hiện tạo lại, viết tiếp hay chuyển đổi phản hồi nhân vật; vui lòng tiếp tục nêu yêu cầu chỉnh sửa trong khung trò chuyện');
    };
    const onKey = (event) => {
        if (!isAgentMode(getContext())) return;
        const c = getContext();
        const popup = Boolean(c?.Popup?.util?.isPopupOpen?.() || doc.querySelector('dialog[open], .popup[open], .popup:not([hidden]).show'));
        const textarea = doc.querySelector('#send_textarea');
        const editing = [...doc.querySelectorAll('.mes_edit_done, .mes_reasoning_edit_done')].some((el) => el.getClientRects().length);
        const inputFocus = Boolean(event.target?.matches?.('input, textarea, select') || event.target?.isContentEditable || event.target === textarea);
        const action = agentKeyAction(event, { composer: event.target === textarea, inputFocus, popup, editing,
            sendOnEnter: c?.shouldSendOnEnter?.() === true, hasText: Boolean(textarea?.value) });
        if (!action) return;
        event.stopImmediatePropagation();
        if (action === 'composition') return;
        event.preventDefault();
        if (action === 'send') submitDraft();
        else notify('Ở chế độ Agent vui lòng gửi yêu cầu trong khung trò chuyện, hoặc dùng nút Dừng để hủy nhiệm vụ hiện tại');
    };
    const updateBadge = () => {
        const form = doc.querySelector('#send_form');
        if (!form?.parentElement) return;
        let badge = doc.getElementById('ruby-agent-composer-badge');
        if (!badge) {
            badge = doc.createElement('div'); badge.id = 'ruby-agent-composer-badge';
            badge.setAttribute('role', 'status');
        }
        // The native textarea lives in a non-wrapping flex row. Never add siblings there.
        if (badge.parentElement !== form.parentElement) form.parentElement.insertBefore(badge, form);
        const state = controller.getState();
        const status = getAgentComposerStatus(state);
        badge.hidden = status.tone === 'off';
        badge.dataset.agentState = status.tone;
        badge.setAttribute('aria-label', status.text);
        badge.textContent = status.text;
    };
    doc.addEventListener('click', onClick, true);
    doc.addEventListener('keydown', onKey, true);
    const unsubscribe = controller.onStateChange(updateBadge);
    updateBadge();
    // Official interceptor catches programmatic Generate paths that bypass DOM capture.
    const interceptor = (_chat, _size, abort) => { if (isAgentMode(getContext())) abort(true); };
    globalThis.rubyAgentGenerationInterceptor = interceptor;
    return () => {
        doc.removeEventListener('click', onClick, true); doc.removeEventListener('keydown', onKey, true);
        unsubscribe(); doc.getElementById('ruby-agent-composer-badge')?.remove();
        if (globalThis.rubyAgentGenerationInterceptor === interceptor) delete globalThis.rubyAgentGenerationInterceptor;
    };
}
