// Bộ kiểm duyệt ngoài (làm sạch sáo ngữ cơ học, không gọi AI):
// Kho ràng buộc tích hợp (builtin-refs.js) ràng buộc cách viết của AI ở "lớp lời nhắc"; mô-đun này làm chốt chặn ở "lớp cơ học" —
// trực tiếp nhận diện các từ sáo ngữ điều kiện cứng của Kho ràng buộc trong phản hồi nhận được từ đường ống phân tích (trước khi ghi vào sổ thế giới trò chuyện),
// khớp là thay bằng chuỗi rỗng. Bảng từ tiếng Trung dưới đây đối ứng 1-1 với bảng tra nhanh từ sáo ngữ của Kho ràng buộc, đồng thời bao gồm
// lệnh cấm hình ảnh tính sổ / tính toán / quả cân / tiền bạc mới thêm trong <ANTI_ACCOUNT_MONEY> của Kho ràng buộc.
// Sáo ngữ tiếng Việt có luật riêng trong sanitizer-vi.js (tiếng Việt xóa trơn dễ gãy câu, đảo nghĩa).
// Chính văn tầng trò chuyện không đi qua mô-đun này — đầu vào phân tích đọc nguyên gốc, không sửa cơ học văn bản truyện.

import { sanitizeVietnamese } from './sanitizer-vi.js';

const WORD_GROUPS = [
    { name: 'Từ kiểm duyệt', words: ['共犯'] },
    { name: 'Từ mơ hồ', words: ['似乎', '几乎', '仿佛', '如同', '宛如', '好像', '近乎'] },
    { name: 'Ẩn dụ cũ kỹ', words: [
        '像受惊的小鹿', '投石入湖', '心湖泛起涟漪', '心湖荡漾',
        '像小兽', '像小兔子', '像小猫', '像精灵', '像天使', '像人偶',
        '如春风拂面', '如沐春风',
    ] },
    { name: 'Vi biểu cảm quá mức', words: [
        '嘴角微微上扬', '嘴角勾起弧度', '眼里闪过光芒', '眼中闪过一丝', '手指无意识颤抖',
        '嘴角上扬', '眼眸微动', '眼波流转', '指尖泛白', '睫毛轻颤', '眸光微闪',
    ] },
    { name: 'Giọng điệu âm sắc', words: ['轻声说道', '低声呢喃', '不容置疑', '斩钉截铁地'] },
    { name: 'Mức độ cực đoan', words: [
        '从来不曾', '从来不', '从来没',
        '非常', '极其', '彻底', '完全', '绝对', '从不', '总是', '永远', '过度', '极度', '万分', '无比', '深深的', '极是', '极为',
    ] },
    { name: 'Cảm xúc cực đoan', words: [
        '歇斯底里', '如临大敌', '生无可恋', '万念俱灰',
        '崩溃', '绝望', '狂喜', '恐惧', '幼稚地', '痛苦',
    ] },
    { name: 'Tương phản cực đoan', words: ['完全相反', '判若两人', '天差地别', '截然不同'] },
    { name: 'Nhãn cảm xúc', words: [
        '她感到', '她内心', '她觉得', '她心想', '他感到', '他内心', '他觉得', '他心想',
        '涌起', '泛起', '下意识', '无意识', '不由自主',
    ] },
    { name: 'Miêu tả tâm lý', words: ['大段内心活动', '长篇内心独白', '此子绝非常人', '啊你是我的神'] },
    {
        // Kho ràng buộc <ANTI_ACCOUNT_MONEY>: cấm toàn bộ lối viết dùng hình ảnh tính sổ / tính toán / quả cân / tiền bạc
        name: 'Tính sổ · Quả cân · Hình ảnh tiền bạc',
        words: [
            // Nhóm sổ sách / tính toán
            '打算盘', '小算盘', '一笔账', '这笔账', '情感账本', '心理账户', '情感账户', '信任账户',
            '算账', '计算', '盘算', '算盘', '账本', '心账', '清算', '核算', '结算', '核账', '对账',
            // Nhóm quả cân / cán cân
            '砝码', '天平', '筹码', '加码', '秤砣', '秤杆', '法码',
            // Nhóm giao dịch tiền bạc
            '回报率', '情感成本', '信任成本', '关系成本',
            '成本', '收益', '利息', '利润', '估值', '定价', '抵押', '赤字', '回本', '亏本', '账单', '交易', '买卖',
        ],
    },
];

// Sáo ngữ dạng mẫu (cách viết đại diện "XX" trong Kho ràng buộc): khớp cả đoạn thay bằng rỗng
const PATTERN_GROUPS = [
    { name: 'Giọng điệu âm sắc', patterns: [
        '带着[^，。！？\\n]{0,8}口吻',
        '用[^，。！？\\n]{0,8}语气',
        '充满[^，。！？\\n]{0,8}味道',
        '声音透着[^，。！？\\n]{0,8}',
    ] },
    { name: 'Nhãn cảm xúc', patterns: [
        // Động từ đơn âm tiết dễ xóa nhầm (như "mặt trời mọc"), giới hạn ngữ cảnh vật chứa thân tâm rồi mới xóa
        '(?:心中|心里|心底|心头|眼底|眼里|眼中|胸口|胸间)(?:闪过|掠过|升起|泛起|涌起|浮起)',
    ] },
];

// Chuyển ý phủ định (cách xử lý của Kho ràng buộc: chỉ giữ vế sau, xóa phần phủ định ở vế trước)
//   ✗ Không phải thủ đoạn quyền mưu, mà là trực giác thị dân → ✓ Là trực giác thị dân
const KEEP_TAIL_PATTERNS = [
    { name: 'Chuyển ý phủ định', re: '不是[^，。！？\\n]{1,24}，而是([^，。！？\\n]{1,40})', rep: '$1' },
    { name: 'Chuyển ý phủ định', re: '不是[^，。！？\\n]{1,24}而是([^，。！？\\n]{1,40})', rep: '$1' },
    { name: 'Chuyển ý phủ định', re: '不是[^，。！？\\n]{1,24}，是([^，。！？\\n]{1,40})', rep: '是$1' },
    { name: 'Chuyển ý phủ định', re: '与其说[^，。！？\\n]{1,24}，不如说([^，。！？\\n]{1,40})', rep: '$1' },
    { name: 'Chuyển ý phủ định', re: '与其说[^，。！？\\n]{1,24}不如说([^，。！？\\n]{1,40})', rep: '$1' },
    { name: 'Chuyển ý phủ định', re: '并非[^，。！？\\n]{1,24}，?只是([^，。！？\\n]{1,40})', rep: '$1' },
    { name: 'Chuyển ý phủ định', re: '不是[^，。！？\\n]{1,24}，?倒是([^，。！？\\n]{1,40})', rep: '$1' },
];

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Dọn biên sau khi xóa từ: gộp dấu câu lặp, xóa dấu câu lẻ sót ở đầu dòng (giữ nguyên thụt lề, không đụng cấu trúc YAML) */
function tidyAfterSanitize(text) {
    return text
        .replace(/([，。！？、；：])\1+/g, '$1')
        .replace(/^([ \t]*)[，、。！？；：]+/gm, '$1');
}

/**
 * Làm sạch cơ học một văn bản phản hồi nhận được: khớp bảng từ / mẫu đều thay bằng rỗng, chuyển ý phủ định chỉ giữ vế sau; sau đó áp luật tiếng Việt.
 * Lũy đẳng (từ đã xóa sẽ không quay lại), trả về { text, removed: [{ name, count }] }, không khớp thì trả về text nguyên gốc.
 */
export function sanitizeReply(text) {
    const src = String(text ?? '');
    if (!src.trim()) return { text: src, removed: [] };
    let out = src;
    const removed = [];

    for (const g of WORD_GROUPS) {
        if (!g.words.length) continue;
        const source = g.words.slice().sort((a, b) => b.length - a.length).map(escapeRe).join('|');
        const hits = out.match(new RegExp(source, 'g'));
        if (hits && hits.length) {
            removed.push({ name: g.name, count: hits.length });
            out = out.replace(new RegExp(source, 'g'), '');
        }
    }

    for (const g of PATTERN_GROUPS) {
        let count = 0;
        for (const p of g.patterns) {
            const hits = out.match(new RegExp(p, 'g'));
            if (hits && hits.length) {
                count += hits.length;
                out = out.replace(new RegExp(p, 'g'), '');
            }
        }
        if (count) removed.push({ name: g.name, count });
    }

    for (const p of KEEP_TAIL_PATTERNS) {
        const hits = out.match(new RegExp(p.re, 'g'));
        if (hits && hits.length) {
            removed.push({ name: p.name, count: hits.length });
            out = out.replace(new RegExp(p.re, 'g'), p.rep);
        }
    }

    if (removed.length) out = tidyAfterSanitize(out);

    const vi = sanitizeVietnamese(out);
    for (const { name, count } of vi.removed) {
        const same = removed.find((r) => r.name === name);
        if (same) same.count += count;
        else removed.push({ name, count });
    }
    return { text: vi.text, removed };
}

/** Tóm tắt: 'Từ mơ hồ×2, Tính sổ · Quả cân · Hình ảnh tiền bạc×1'; không khớp trả về chuỗi rỗng */
export function summarizeRemoved(removed) {
    return (removed || []).map((r) => `${r.name}×${r.count}`).join(', ');
}
