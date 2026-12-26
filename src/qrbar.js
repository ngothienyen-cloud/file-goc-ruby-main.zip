import * as config from './config.js';
import * as engine from './engine.js';
import * as cardwriter from './cardwriter.js';
import { openPanel } from './panel.js';
import { badgeState } from './orb.js';

/**
 * Kiểu lối vào chọn một trong hai (chuyển được ở bảng người chơi):
 * - 'orb'   Bóng nổi (mặc định, bóng phụ trách lối vào và trạng thái)
 * - 'qrbar' Thanh QR — RUBY nhúng một nút chính duy nhất vào khu vực thanh QR phía trên khung nhập:
 *   chấm trạng thái + chữ RUBY, nhấn mở bảng (khi phiên viết thẻ đang bật sẽ vào thẳng tab viết thẻ).
 *   Chạy nhanh nhiệm vụ không đặt trên thanh, gom chung vào mục "Chạy phân tích thủ công" trong bảng.
 * Mô-đun này chỉ hiển thị ở chế độ qrbar; ẩn/hiện bóng nổi do orb.js liên động theo entryMode.
 */

const BAR_ID = 'ruby_qr_bar';

let barEl = null;
let placementObserver = null;

function entryMode() {
    const mode = String(config.getUi()?.entryMode || 'orb').toLowerCase();
    return mode === 'qrbar' ? 'qrbar' : 'orb';
}

function sendForm() {
    return document.querySelector('#send_form');
}

/** Chèn nút sau thanh QR (khi tồn tại), ngược lại chèn lên đầu khu vực nhập */
function placeBar() {
    if (!barEl) return;
    const form = sendForm();
    if (!form) return;
    const qr = document.querySelector('#qr--bar');
    if (qr && qr.parentElement === form && qr.nextElementSibling !== barEl) {
        qr.insertAdjacentElement('afterend', barEl);
    } else if (!qr && barEl.parentElement !== form) {
        form.insertBefore(barEl, form.firstChild);
    }
}

function refreshState() {
    if (!barEl) return;
    const dot = barEl.querySelector('.ruby-qr-dot');
    if (dot) dot.dataset.state = badgeState(engine.getEngineState());
    const cw = cardwriter.getState();
    const main = barEl.querySelector('.ruby-qr-main');
    if (main) {
        main.title = cw.active
            ? `Phiên viết thẻ RUBY · Bước hiện tại ${cw.stepId || '—'} (nhấn mở bảng viết thẻ)`
            : 'Mở bảng RUBY';
    }
}

function refreshVisibility() {
    if (!barEl) return;
    barEl.classList.toggle('hidden', entryMode() !== 'qrbar');
}

export function refreshQrBar() {
    refreshVisibility();
    placeBar();
    refreshState();
}

export function ensureQrBar() {
    if (barEl) {
        refreshQrBar();
        return;
    }
    const form = sendForm();
    if (!form) {
        // Khu vực nhập chưa gắn vào DOM: đợi DOM ổn định rồi thử lại (frontend SillyTavern hiển thị dần)
        setTimeout(ensureQrBar, 1000);
        return;
    }

    barEl = document.createElement('div');
    barEl.id = BAR_ID;
    barEl.innerHTML = `
        <button class="ruby-qr-main" type="button"><span class="ruby-qr-dot" data-state="idle"></span>RUBY</button>
    `;
    placeBar();

    barEl.querySelector('.ruby-qr-main')?.addEventListener('click', () => {
        // Khi phiên viết thẻ đang bật thì vào thẳng tab viết thẻ (giống thao tác nhấn bóng nổi)
        openPanel(cardwriter.getState().active ? 'cardwriter' : undefined);
    });

    // Khi thanh QR làm mới / SillyTavern sắp xếp lại nút con của send_form thì căn vị trí lại (theo sự kiện, không thăm dò)
    placementObserver = new MutationObserver(() => placeBar());
    placementObserver.observe(form, { childList: true });

    window.addEventListener('ruby:ui-changed', refreshQrBar);
    engine.onStateChange(refreshState);
    cardwriter.onStateChange(refreshState);

    refreshQrBar();
}
