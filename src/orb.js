import * as config from './config.js';
import * as engine from './engine.js';
import * as cardwriter from './cardwriter.js';
import { openPanel } from './panel.js';
import { ORB_AVATAR_DATA_URI } from './orb-avatar.js';

const ORB_ID = 'ruby_analyzer_orb';
const DRAG_THRESHOLD = 6;
const ORB_DEFAULT_SIZE = 60;

function getOrbSize() {
    return config.clampOrbSize(config.getUi()?.orbSize ?? ORB_DEFAULT_SIZE);
}

/** Áp dụng kích thước bóng nổi theo cài đặt (huy hiệu và viền co giãn theo tỷ lệ) */
function applySize(orb) {
    const size = getOrbSize();
    orb.style.width = `${size}px`;
    orb.style.height = `${size}px`;
    const badge = orb.querySelector('.ruby-orb-badge');
    if (badge) {
        const badgeSize = Math.max(14, Math.round(size * 0.37));
        const border = size < 44 ? 2 : 3;
        badge.style.width = `${badgeSize}px`;
        badge.style.height = `${badgeSize}px`;
        badge.style.borderWidth = `${border}px`;
        const svg = badge.querySelector('svg');
        if (svg) svg.style.width = svg.style.height = `${Math.max(8, Math.round(badgeSize * 0.5))}px`;
    }
}

const BADGE_ICONS = {
    idle: '<svg viewBox="0 0 24 24" fill="#14161f"><circle cx="12" cy="12" r="5"/></svg>',
    armed: '<svg viewBox="0 0 24 24" fill="none" stroke="#14161f" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5.5 5.5L20 6.5"/></svg>',
    working: '<svg viewBox="0 0 24 24" fill="#fff"><circle cx="12" cy="12" r="6"/></svg>',
    error: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="4.5" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    cardwriting: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>',
};

let dragState = null;
let bubbleEl = null;
let bubbleTimer = null;
let lastBubbleStep = null;

function defaultPosition() {
    const size = getOrbSize();
    return {
        x: Math.max(12, window.innerWidth - size - 24),
        y: Math.min(window.innerHeight - 180, Math.max(120, window.innerHeight * 0.55)),
    };
}

function applyPosition(orb, pos) {
    const pad = getOrbSize() + 8;
    orb.style.left = `${Math.max(4, Math.min(window.innerWidth - pad, pos.x))}px`;
    orb.style.top = `${Math.max(4, Math.min(window.innerHeight - pad, pos.y))}px`;
}

export function badgeState(engineState) {
    const cw = cardwriter.getState();
    if (cw.active && cw.busy) return 'cardwriting';
    if (engineState.running) return 'working';
    if (engineState.lastError || cw.lastError) return 'error';
    if (cw.active) return 'cardwriting';
    if (engineState.armed) return 'armed';
    return 'idle';
}

function setStatus(orb, engineState) {
    const badge = orb.querySelector('.ruby-orb-badge');
    if (!badge) return;
    const cw = cardwriter.getState();
    const state = badgeState(engineState);
    badge.dataset.state = state;
    badge.innerHTML = BADGE_ICONS[state] || BADGE_ICONS.idle;
    if (cw.active && cw.busy) {
        orb.title = `RUBY đang viết thẻ… ${cw.stepId || ''} (đang xử lý dấu hoàn tất/chuyển bước)`;
    } else if (cw.active) {
        orb.title = `Phiên viết thẻ RUBY · Bước hiện tại ${cw.stepId || '—'} ${cw.stepName || ''} (nhấn mở bảng viết thẻ)`;
    } else if (engineState.running) {
        orb.title = `RUBY đang phân tích… ${engineState.charName}`;
    } else if (engineState.lastError || cw.lastError) {
        orb.title = `RUBY lỗi: ${engineState.lastError || cw.lastError}`;
    } else if (engineState.armed) {
        const pos = engineState.cycleLength > 0 ? `${engineState.position}/${engineState.cycleLength}` : '-';
        orb.title = `RUBY đang chạy · ${engineState.charName} · Phản hồi AI ${engineState.aiCount} · Vị trí chu kỳ ${pos} (nhấn mở bảng)`;
    } else {
        orb.title = 'RUBY đang chờ (chưa có nhân vật, chưa cấu hình nhiệm vụ hoặc chưa gắn thẻ nhân vật) — nhấn mở bảng';
    }
}

// ---------- Bong bóng hướng dẫn bước viết thẻ ----------

/** Văn bản hướng dẫn gốc → HTML: khối mã ``` chuyển thành <pre> (tự động ngắt ngang), dòng thường giữ xuống dòng */
function guideToHtml(guide) {
    const parts = String(guide || '').split(/```/);
    // Chỉ số chẵn = văn bản thường (gồm thẻ HTML tích hợp), chỉ số lẻ = nội dung khối mã
    return parts.map((part, i) => {
        if (i % 2 === 1) {
            let body = part.replace(/^[a-zA-Z]*\r?\n/, '');
            body = body.replace(/[&<>]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[m]));
            return `<pre>${body.trim()}</pre>`;
        }
        return part.split(/\r?\n/).join('<br>');
    }).join('');
}

function showStepBubble(stepId) {
    // Thu gọn bong bóng của bước trước: ngay cả khi bước mới không có văn bản hướng dẫn (Step5-8) cũng đảm bảo đóng bong bóng cũ
    hideStepBubble();
    const step = cardwriter.getStep(stepId);
    if (!step || !step.guide) return;
    const orb = document.getElementById(ORB_ID);
    if (!orb) return;

    bubbleEl = document.createElement('div');
    bubbleEl.id = 'ruby_cw_bubble';
    bubbleEl.innerHTML = `
        <span class="cw-bubble-close">✕</span>
        <div class="cw-bubble-title">${stepId === 'Overview' ? '🏁' : '✍️'} ${stepId === 'Overview' ? '' : stepId + ' · '}${step.name}</div>
        <div class="cw-bubble-body">${guideToHtml(step.guide)}</div>`;
    // Hiển thị trước nhưng giữ ẩn để đo kích thước thực tế (khi display:none thì getBoundingClientRect đều bằng 0,
    // khiến kẹp mép màn hình trước đó chưa từng có hiệu lực, bong bóng hiện ra sẽ bay khỏi màn hình)
    bubbleEl.style.display = 'block';
    bubbleEl.style.visibility = 'hidden';
    document.body.appendChild(bubbleEl);

    // Định vị: ưu tiên bên phải bóng nổi, sau đó bên trái, bên trên, bên dưới; kẹp mép khung nhìn xuyên suốt,
    // đồng thời tránh đè lên bản thân bóng nổi (nếu không bong bóng che mất bóng gây "kẹt")
    const MARGIN = 10;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const orbRect = orb.getBoundingClientRect();
    const bubbleRect = bubbleEl.getBoundingClientRect();
    const fits = (l, t) =>
        l >= MARGIN && t >= MARGIN &&
        l + bubbleRect.width <= vw - MARGIN &&
        t + bubbleRect.height <= vh - MARGIN;
    const overlapsOrb = (l, t) =>
        l < orbRect.right && l + bubbleRect.width > orbRect.left &&
        t < orbRect.bottom && t + bubbleRect.height > orbRect.top;

    const candidates = [
        { l: orbRect.right + 12, t: orbRect.top - 8 },              // Bên phải
        { l: orbRect.left - bubbleRect.width - 12, t: orbRect.top - 8 }, // Bên trái
        { l: orbRect.left, t: orbRect.top - bubbleRect.height - 12 },    // Bên trên
        { l: orbRect.left, t: orbRect.bottom + 12 },               // Bên dưới
    ];
    let pos = candidates.find((p) => fits(p.l, p.t) && !overlapsOrb(p.l, p.t));
    if (!pos) pos = candidates.find((p) => fits(p.l, p.t));
    if (!pos) {
        // Khung nhìn quá nhỏ không đặt vừa: kẹp bốn góc đảm bảo nằm trọn trong màn hình
        pos = {
            l: Math.max(MARGIN, Math.min(vw - bubbleRect.width - MARGIN, orbRect.right + 12)),
            t: Math.max(MARGIN, Math.min(vh - bubbleRect.height - MARGIN, orbRect.top - 8)),
        };
        // Nếu vẫn đè lên bóng nổi thì né lên trên
        if (overlapsOrb(pos.l, pos.t)) {
            const above = pos.t - bubbleRect.height - 12;
            if (above >= MARGIN) pos.t = above;
        }
    }
    bubbleEl.style.left = `${pos.l}px`;
    bubbleEl.style.top = `${pos.t}px`;
    bubbleEl.style.visibility = 'visible';

    // Chiều cao thay đổi sau khi mở/đóng details: kẹp lại trong khung nhìn (bắt sự kiện toggle vì nó không nổi bọt)
    bubbleEl.addEventListener('toggle', () => {
        const r = bubbleEl?.getBoundingClientRect();
        if (!r) return;
        if (r.bottom > vh - MARGIN) bubbleEl.style.top = `${Math.max(MARGIN, vh - r.height - MARGIN)}px`;
        if (r.right > vw - MARGIN) bubbleEl.style.left = `${Math.max(MARGIN, vw - r.width - MARGIN)}px`;
    }, true);

    // Thiết lập an toàn: nhấn bất kỳ vị trí nào trên bong bóng để đóng (nút ✕ cũng có hiệu lực), tránh chạm nhầm và che khuất.
    // Ngoại lệ: không đóng khi mở/thu gọn details hoặc kéo chọn văn bản.
    bubbleEl.addEventListener('click', (e) => {
        if (e.target.closest?.('details, details > *, a')) return;
        if (String(window.getSelection?.() || '') !== '') return;
        e.stopPropagation();
        hideStepBubble();
    });
    bubbleEl.querySelector('.cw-bubble-close')?.addEventListener('click', hideStepBubble);
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(hideStepBubble, 60000);
}

function hideStepBubble() {
    clearTimeout(bubbleTimer);
    bubbleTimer = null;
    if (bubbleEl) {
        bubbleEl.remove();
        bubbleEl = null;
    }
}

/** Làm mới ẩn/hiện bóng nổi theo cấu hình UI hiện tại (cả lưu bảng / công tắc thanh tiện ích đều gọi) */
export function refreshVisibility() {
    const el = document.getElementById(ORB_ID);
    if (!el) return;
    // Kiểu lối vào chọn một trong hai: ở chế độ thanh QR bóng nổi tự nhường chỗ ẩn đi
    const mode = String(config.getUi()?.entryMode || 'orb').toLowerCase();
    el.classList.toggle('hidden', !!config.getUi().orbHidden || mode === 'qrbar');
}

export function ensureOrb() {
    if (document.getElementById(ORB_ID)) return;

    const orb = document.createElement('div');
    orb.id = ORB_ID;
    orb.innerHTML = `
        <span class="ruby-orb-avatar" style="background-image:url('${ORB_AVATAR_DATA_URI}')"></span>
        <span class="ruby-orb-badge" data-state="idle">${BADGE_ICONS.idle}</span>
    `;
    document.body.appendChild(orb);
    applySize(orb);

    const ui = config.getUi();
    applyPosition(orb, (Number.isFinite(ui.orbX) && Number.isFinite(ui.orbY)) ? { x: ui.orbX, y: ui.orbY } : defaultPosition());
    refreshVisibility();

    orb.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        dragState = {
            startX: e.clientX,
            startY: e.clientY,
            originX: parseFloat(orb.style.left),
            originY: parseFloat(orb.style.top),
            moved: false,
        };
        try { orb.setPointerCapture(e.pointerId); } catch { /* capture optional */ }
    });

    orb.addEventListener('pointermove', (e) => {
        if (!dragState) return;
        const dx = e.clientX - dragState.startX;
        const dy = e.clientY - dragState.startY;
        if (!dragState.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        if (!dragState.moved) {
            dragState.moved = true;
            hideStepBubble(); // Thu gọn bong bóng hướng dẫn khi kéo để tránh bóng mờ và che khuất
        }
        applyPosition(orb, { x: dragState.originX + dx, y: dragState.originY + dy });
    });

    orb.addEventListener('pointerup', (e) => {
        if (!dragState) return;
        const moved = dragState.moved;
        const pos = { x: parseFloat(orb.style.left), y: parseFloat(orb.style.top) };
        dragState = null;
        try { orb.releasePointerCapture(e.pointerId); } catch { /* already released */ }
        if (moved) {
            config.saveUi({ orbX: pos.x, orbY: pos.y });
        } else {
            // Khi phiên viết thẻ đang bật thì nhấn sẽ vào thẳng tab viết thẻ, ngược lại mở bảng chính
            if (cardwriter.getState().active) {
                openPanel('cardwriter');
            } else {
                openPanel();
            }
        }
    });

    orb.addEventListener('pointercancel', () => {
        dragState = null;
    });

    window.addEventListener('resize', () => {
        const el = document.getElementById(ORB_ID);
        if (el) applyPosition(el, { x: parseFloat(el.style.left), y: parseFloat(el.style.top) });
        hideStepBubble();
    });

    // Làm mới theo sự kiện khi bảng lưu cấu hình UI (thay cho thăm dò): ẩn/hiện + kích thước
    window.addEventListener('ruby:ui-changed', () => {
        const el = document.getElementById(ORB_ID);
        if (el) applySize(el);
        refreshVisibility();
    });

    setStatus(orb, engine.getEngineState());
    engine.onStateChange((engineState) => {
        const el = document.getElementById(ORB_ID);
        if (el) setStatus(el, engineState);
    });
    cardwriter.onStateChange((s) => {
        const el = document.getElementById(ORB_ID);
        if (el) setStatus(el, engine.getEngineState());
        // Khi chuyển bước thì bật bong bóng hướng dẫn (đóng được, tự thu gọn sau 60 giây); khi kết thúc phiên/rảnh thì thu gọn bong bóng và đặt lại cờ
        if (!s.active || !s.stepId) {
            lastBubbleStep = null;
            hideStepBubble();
            return;
        }
        if (s.stepId !== lastBubbleStep) {
            lastBubbleStep = s.stepId;
            showStepBubble(s.stepId);
        }
    });
}
