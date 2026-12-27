// Bảng sáo ngữ tiếng Việt của bộ kiểm duyệt ngoài, đối ứng <ANTI_CLICHE> / <ANTI_EXTREME> / <ANTI_ACCOUNT_MONEY> trong Kho ràng buộc.
// Khác bảng tiếng Trung (trúng là xóa trắng), tiếng Việt xóa trơn một từ dễ làm gãy câu hoặc đảo nghĩa
// ("không bao giờ nói dối" → "nói dối"), nên áp ba luật:
//   1. Trạng từ thừa thì xóa; từ mang nghĩa thì hạ mức (tuyệt vọng → nản lòng, không bao giờ → không).
//   2. Vi biểu cảm và hình ảnh tính sổ thì bỏ cả vế câu, chỉ khi phần còn lại vẫn trọn câu.
//   3. Không xóa được sạch thì để nguyên. Nghĩa đen (hóa đơn tiền điện, cây cầu sụp đổ) và khóa YAML không bị đụng tới.
// Không dùng lookbehind: Safari trước 16.4 không hỗ trợ.

const CH = '[\\p{L}\\p{N}_]';
const PRONOUN = 'cô|anh|em|tôi|ta|hắn|nàng|chàng|y|gã|cậu|chị|ông|bà|mình|họ|nó|con|bọn|người';
const PERSON_ADVERB = '(?:đã|sẽ|đang|sắp|suýt|cũng|vẫn|càng|gần như|hoàn toàn|cảm thấy|thấy|trở nên)';
const WORDS = (n) => `(?: \\p{L}+){0,${n}}?`;
const phrase = (source) => new RegExp(`(^|[^\\p{L}\\p{N}_])(?:${source})(?!${CH})`, 'giu');
const endsWith = (words) => new RegExp(`(?:^|\\s)(?:${words})$`, 'iu');
const startsWith = (words) => new RegExp(`^(?:${words})(?!${CH})`, 'iu');

// "không tin hoàn toàn", "không thể hoàn toàn tin": bỏ từ mức độ là biến phủ định một phần thành phủ định hẳn
const NEGATED_CLAUSE = /(?:^|\s)(?:không|chưa|chẳng|chả|đừng|khó)(?:\s+[\p{L}\p{N}]+){0,5}$/iu;
const NEGATION = endsWith('không|chưa|chẳng|chả|đừng|không phải|chẳng phải|không phải là|không hẳn');
// Từ không thể đứng cuối vế câu
const DANGLING = endsWith('là|sự|tính|điều|mức|độ|cách|rồi|và|với|của|trong|đến|tới|như|bị|được|khiến|làm|hơi|khá|không|chưa|chẳng|thì|mà|vì|để|bằng|ở|từ|về|cho|theo|tận|quá|niềm|nỗi|những|các|một|thật|thật là');
const CLAUSE_JOINER = startsWith('rồi|và|nhưng|còn|khi|mỗi khi|lúc|trước|sau');

// ---------- Vế câu ----------

const EDGE = /[,.](?!\d)|[;:!?…"“”‘’'()[\]{}|/—–→]/gu;
const SENTENCE_START = /(?:^|[.!?:…([{"“”—–])\s*$/u;

function clauseAround(line, start, end) {
    let from = 0;
    let to = line.length;
    for (const m of line.matchAll(EDGE)) {
        if (m.index < start) from = m.index + 1;
        else if (m.index >= end) { to = m.index; break; }
    }
    return { from, to, before: line.slice(from, start).trim(), after: line.slice(end, to).trim(), edge: line[from - 1] || '' };
}

const countWords = (s) => s.match(/[\p{L}\p{N}]+/gu)?.length || 0;
const isUpper = (s) => /^[^\p{L}]*\p{Lu}/u.test(s);
const capitalize = (s) => s.replace(/\p{L}/u, (c) => c.toUpperCase());

// ---------- Luật xóa / thay từ ----------
// keep(c): trả về true thì để nguyên. to: chuỗi hoặc hàm (groups, c) thay thế; bỏ trống = xóa.

const BARE_SUBJECT = new RegExp(`^(?:(?:${PRONOUN})(?: (?:ấy|ta))?|\\p{Lu}\\p{L}*(?: \\p{Lu}\\p{L}*)*)$`, 'u');
const loneOrDangling = (c) => !c.after && (!c.before || DANGLING.test(c.before) || BARE_SUBJECT.test(c.before) || BARE_SUBJECT.test(c.before[0].toLowerCase() + c.before.slice(1)));
const adverb = (name, source, keep) => ({ name, re: phrase(source), keep: (c) => loneOrDangling(c) || !!keep?.(c) });
const degree = (source, keep) => adverb('Mức độ cực đoan', source, (c) => NEGATION.test(c.before) || !!keep?.(c));
const whole = (source, keep) => degree(source, (c) => NEGATED_CLAUSE.test(c.before) || !!keep?.(c));
const swap = (name, source, to, keep) => ({ name, re: phrase(source), to, keep });

const VOICE_TONE = 'lạnh lùng|lạnh nhạt|lạnh băng|băng lãnh|trầm thấp|trầm khàn|khàn khàn|dịu dàng|nhẹ nhàng|ôn nhu|cưng chiều|e thẹn|cương quyết|kiên quyết|thản nhiên|mê hoặc|đầy từ tính|mỉa mai|trêu chọc|không thể nghi ngờ|không cho phép (?:nghi ngờ|từ chối|phản bác)';
const SPEAK = 'nói|đáp|hỏi|trả lời|bảo|ra lệnh|thì thầm|thốt';
const DEGREES = 'rất(?: (?:đỗi|mực|chi là|ư là|là))?(?! nhanh (?:đã|sẽ|sau|thôi|chóng)(?!\\p{L}))|cực k[ỳì](?: là)?|vô cùng(?! (?:tận|vô))';
const DECIDE = 'nói|đáp|trả lời|gật đầu|lắc đầu|từ chối|đồng ý|ra lệnh';

// Chủ thể là người: đại từ hoặc tên riêng, có thể kèm phó từ. "ánh mắt của cô" thì chủ thể là ánh mắt, không tính
const PRONOUN_SUBJECT = new RegExp(`(?:^|(\\p{L}+)\\s+)(?:${PRONOUN})(?: ấy)?(?: ${PERSON_ADVERB})*$`, 'iu');
const isPronoun = (before) => {
    const m = before.match(PRONOUN_SUBJECT);
    return !!m && !/^(?:của|về|cho|với)$/iu.test(m[1] || '');
};
const isPerson = (before) => isPronoun(before)
    || new RegExp(`(?:^|\\s)\\p{Lu}\\p{L}*(?: ${PERSON_ADVERB})*$`, 'u').test(before);

// Tính từ trạng thái làm vị ngữ: sau nó là hết vế hoặc từ nối. "cô tuyệt vọng gọi" thì nó làm trạng ngữ, không thay được
const STATE_ENDS = new RegExp(`^(?:$|(?:vì|do|bởi|khi|lúc|và|nhưng|như|ở|trước|về|đến|tới)(?!${CH}))`, 'iu');
const MIND_SUBJECT = /(?:^|\s)(?:tinh thần|cảm xúc|tâm lý|tâm trí|nội tâm|ý chí)(?:\s+\p{L}+){0,4}$/iu;

// Vế trước còn đứng được một mình khi bỏ phần ví von: phải có động từ / tính từ trạng thái
const SELF_STANDING = /(?:^|\s)(?:nhìn|cuộn|co|run|ngủ|nép|rúc|dụi|cười|đẹp|nhẹ|ngoan|giật|nhảy|đứng|ngồi|nằm|ôm|bám|mềm|căng thẳng|đề phòng|cảnh giác|phòng bị|im|lao|chạy|bước|ngước|thở|ấm|hiền|sợ)(?!\p{L})/iu;
const keepSimile = (c) => {
    if (c.after && !CLAUSE_JOINER.test(c.after)) return true;
    if (!c.before) return c.edge !== ',';
    return /^(?:\p{L}+ ){0,2}(?:trông|là)(?!\p{L})/iu.test(c.before) || !SELF_STANDING.test(c.before);
};

const WORD_RULES = [
    // Phủ định tuyệt đối: chạy trước nhóm mức độ để "không bao giờ hoàn toàn" còn là phủ định một phần
    swap('Mức độ cực đoan', `(không|chưa|chẳng|chả) (?:hề )?bao giờ(?! (?:là|nữa|${PRONOUN})(?!${CH}))`, (g) => g[0], (c) => !c.after),
    swap('Mức độ cực đoan', `(chưa) từng(?: bao giờ)?(?! (?:là|thì|${PRONOUN})(?!${CH}))`, (g) => g[0], (c) => !c.after),
    swap('Mức độ cực đoan', 'luôn luôn', 'thường', (c) => !c.after || NEGATION.test(c.before)),

    // Ví von sáo cũ
    { name: 'Ẩn dụ cũ kỹ', keep: keepSimile, re: phrase('(?:giống |hệt |cứ |tựa |y )?như (?:'
        + '(?:một |những |hai )?(?:con |chú )?(?:nai(?: con| nhỏ)?(?: bị)? (?:giật mình|hoảng sợ)|thú nhỏ|thỏ con|thỏ nhỏ|mèo con|mèo nhỏ)'
        + '|(?:một )?(?:tinh linh|thiên thần|(?:con )?búp bê)|(?:được )?(?:tắm )?(?:trong )?gió xuân(?: mơn man)?'
        + '|(?:thể )?(?:ai )?(?:ném|thả) (?:một )?(?:hòn |viên )?(?:đá|sỏi) xuống (?:mặt )?hồ'
        + ')(?: vậy| thế)?') },
    { name: 'Cảm xúc cực đoan', keep: keepSimile, re: phrase('như (?:thể )?(?:sắp )?gặp đại địch') },
    { name: 'Từ kiểm duyệt', keep: keepSimile, re: phrase('như (?:thể )?(?:là )?(?:những |hai |một )?(?:kẻ )?đồng phạm') },
    swap('Cảm xúc cực đoan', '(lạnh) như tro tàn', (g) => g[0]),

    // Từ mơ hồ
    adverb('Từ mơ hồ', 'dường như(?: là)?'),
    // "gần như" cố ý để nguyên: "gần như khóc" mà xóa thì thành đã khóc
    adverb('Từ mơ hồ', 'có vẻ(?: như)?(?! (?:ngoài|mặt|đẹp|bề ngoài|gì|của)(?!\\p{L}))', (c) => NEGATION.test(c.before)),
    swap('Từ mơ hồ', 'phảng phất (mùi|hương)', (g) => `có ${g[0]}`),
    adverb('Từ mơ hồ', 'phảng phất(?: như)?', (c) => !c.after),
    swap('Từ mơ hồ', 'suýt soát(?= (?:\\d|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|nửa))', 'khoảng'),
    swap('Từ mơ hồ', '(?:tựa(?: hồ)?|y|hệt) như(?! rằng)', 'như'),

    // Tương phản cực đoan
    swap('Tương phản cực đoan', 'khác (?:nhau )?một trời một vực', (g, c) => (startsWith('với|so').test(c.after) ? 'khác' : 'khác nhau')),
    swap('Tương phản cực đoan', '(?:cứ |giống )?như (?:thể )?(?:là )?hai người (?:hoàn toàn )?khác(?: nhau)?', 'khác hẳn'),

    // Cảm xúc cực đoan
    adverb('Cảm xúc cực đoan', 'một cách trẻ con'),
    swap('Cảm xúc cực đoan', '(?:trong|một cách) tuyệt vọng', 'trong bế tắc'),
    swap('Cảm xúc cực đoan', '(?:trong|một cách) đau đớn', 'trong nỗi đau'),
    swap('Cảm xúc cực đoan', '(nỗi|sự) tuyệt vọng', (g) => `${g[0]} chán nản`),
    swap('Cảm xúc cực đoan', 'tuyệt vọng', 'nản lòng', (c) => !isPerson(c.before) || !STATE_ENDS.test(c.after)),
    swap('Cảm xúc cực đoan', 'đau đớn', 'đau', (c) => !c.before || !STATE_ENDS.test(c.after)),
    swap('Cảm xúc cực đoan', 'kinh hãi', 'sợ hãi'),
    swap('Cảm xúc cực đoan', 'cuồng h[ỉỷ]', 'mừng rỡ'),
    swap('Cảm xúc cực đoan', 'kích động điên cuồng', 'kích động'),
    swap('Cảm xúc cực đoan', 'sụp đổ', 'suy sụp', (c) => !isPronoun(c.before) && !MIND_SUBJECT.test(c.before)),

    // Mức độ cực đoan
    // Đứng liền nhau ("rất, vô cùng mệt") thì bỏ cùng lúc: bỏ từng từ một sẽ để lại câu gãy "vô cùng, mệt"
    degree(`(?:(?:${DEGREES}),? )*(?:${DEGREES})`),
    degree('vạn phần'),
    whole('(?:một cách )?(?:hoàn toàn|triệt để)'),
    whole('(?:một cách )?tuyệt đối', (c) => endsWith('giá trị|số|đa số').test(c.before)),
    degree('một cách (?:sâu sắc|cực đoan)'),
    swap('Mức độ cực đoan', '(ấn tượng|ảnh hưởng|tình cảm|tổn thương|tình yêu|biết ơn|thù hận|cảm động|xúc động) sâu sắc', (g) => g[0]),
    degree('(?:đến |tới )?(?:mức )?(?:cực độ|tột cùng|tột độ)', (c) => endsWith('đạt|lên|ở|chạm|tăng|đẩy|dâng').test(c.before)),
    degree('quá mức(?! (?:cần|cho|quy|bình|giới|\\d))', (c) => endsWith('vượt').test(c.before)),
    whole('mãi mãi(?! là(?!\\p{L}))'),

    // Giọng điệu âm sắc
    { name: 'Giọng điệu âm sắc',
        re: phrase(`(với|bằng|mang|mang theo|dùng) (?:một )?(?:giọng điệu|giọng nói|chất giọng|giọng|ngữ khí|ngữ điệu) (?:đầy |hết sức )?(?:${VOICE_TONE})(?:,? (?:và )?(?:${VOICE_TONE}))*`),
        keep: (c, g) => !c.before || (c.after ? !startsWith(`${SPEAK}|rồi|và|khi`).test(c.after) : /^(?:mang|dùng)/iu.test(g[0])) },
    swap('Giọng điệu âm sắc', `khẽ (${SPEAK})`, (g) => g[0]),
    swap('Giọng điệu âm sắc', '(nói|đáp|hỏi) khẽ', (g) => g[0]),
    swap('Giọng điệu âm sắc', 'thì thầm khe khẽ|khe khẽ thì thầm', 'thì thầm'),
    swap('Giọng điệu âm sắc', `(${DECIDE})(?: một cách)? quả quyết`, (g) => g[0]),
    swap('Giọng điệu âm sắc', `quả quyết (${DECIDE})`, (g) => g[0]),
    swap('Giọng điệu âm sắc', `(giọng(?: nói| điệu)?${WORDS(3)}) (?:để lộ|lộ rõ|lộ ra|lộ|toát lên|toát ra|mang) (?:một )?vẻ`, (g) => g[0], (c) => !c.after),
    swap('Giọng điệu âm sắc', `((?:giọng|lời|câu|nụ cười)${WORDS(4)}) (?:tràn ngập|đầy|nồng nặc) (?:mùi vị|ý vị)`, (g) => g[0], (c) => !c.after),

    // Nhãn cảm xúc
    adverb('Nhãn cảm xúc', `(?:bất giác|theo bản năng|vô thức|dường như),(?= (?:${PRONOUN})(?!${CH}))`, (c) => !!c.before),
    adverb('Nhãn cảm xúc', '(?:một cách|trong) vô thức'),
    // "vô thức" đứng sau động từ thường là "bất tỉnh" → chỉ xóa khi nằm giữa chủ ngữ và động từ
    adverb('Nhãn cảm xúc', 'vô thức(?! (?:tập thể|của|là|\\d|một|hai|ba|suốt|cả)(?!\\p{L}))', (c) => !c.after || !(isPerson(c.before) || endsWith('tay|chân|môi|mắt|đầu').test(c.before))),
    adverb('Nhãn cảm xúc', 'theo bản năng', (c) => endsWith('sống|làm|hành động|phản ứng').test(c.before)),
    adverb('Nhãn cảm xúc', 'bất giác'),
    swap('Nhãn cảm xúc', `((?:trong|nơi) (?:đáy )?(?:lòng|tim|mắt|ngực|lồng ngực)${WORDS(3)})(?: (?:chợt|bỗng|khẽ|lại))* (?:dâng lên|trào dâng|dấy lên|nổi lên|trỗi dậy|thoáng qua|lóe lên|loé lên)(?= (?:một|nỗi|niềm|cảm giác|chút|sự|tia|cơn))`, (g) => `${g[0]} có`),
];

// ---------- Luật bỏ cả vế câu ----------
// maxBefore: số từ tối đa được phép đứng trước sáo ngữ trong vế; nhiều hơn tức là vế còn mang thông tin khác → để nguyên

const SOFTLY = '(?: (?:khẽ|hơi|chợt|bỗng|bất giác|vô thức|dần|trở nên|đã|lại))*';
const FEELING = 'tình cảm|cảm xúc|niềm tin|tâm lý|quan hệ|tình yêu|trong lòng|nội tâm';
// "thầm tính toán số tiền trong ví": có đối tượng cụ thể tức là thông tin cốt truyện, không phải sáo ngữ
const LEDGER = '(?:tính toán|toan tính|tính sổ|gảy bàn tính|đánh bàn tính|kết toán|hạch toán|đối chiếu sổ sách)(?=\\s*(?:$|[,.;:!?…]| (?:trong lòng|thiệt hơn|hơn thiệt|lợi hại|được mất)(?!\\p{L})))';

const CLAUSE_RULES = [
    { name: 'Vi biểu cảm quá mức', maxBefore: 0, re: phrase([
        `kh(?:óe|oé) (?:môi|miệng)${WORDS(3)}${SOFTLY} (?:nhếch|cong|giương|nhướn|nhướng)`,
        `(?:trong (?:đôi |đáy )?mắt|ánh mắt|đáy mắt)${WORDS(3)}${SOFTLY} (?:l(?:óe|oé) (?:sáng|nhẹ|lên)|thoáng qua (?:một )?tia)`,
        `ánh mắt${WORDS(3)} khẽ (?:động|lay động)`,
        `mắt${WORDS(3)} gợn sóng tình`,
        `(?:các )?đầu ngón tay${WORDS(3)}${SOFTLY} trắng bệch`,
        `(?:hàng |đôi )?(?:lông )?mi${WORDS(3)} khẽ (?:run|rung|chớp)`,
    ].join('|')) },
    { name: 'Ẩn dụ cũ kỹ', maxBefore: 1, re: phrase(`(?:mặt hồ lòng|hồ lòng|lòng)${WORDS(3)}${SOFTLY} gợn sóng`) },
    { name: 'Tính sổ · Quả cân · Hình ảnh tiền bạc', maxBefore: 4, re: phrase([
        `(?:quả cân|cán cân|đòn cân|quả nặng|bàn tính nhỏ|bàn tính|món nợ|tài khoản|sổ sách|cuốn sổ|chi phí|lợi nhuận|lãi suất|tỷ suất hoàn vốn|giao dịch|quân bài) (?:${FEELING})`,
        `quả cân lên cán cân`,
        `sổ lòng`,
        `trong lòng${WORDS(3)} (?:${LEDGER})`,
        `(?:âm thầm|thầm|lặng lẽ) (?:${LEDGER})(?: trong lòng)?`,
        `(?:${LEDGER}) trong lòng`,
    ].join('|')) },
];

const CONDITION = startsWith('nếu|khi|mỗi khi|mỗi lần|lúc|trừ khi|chỉ khi|đến khi|giá|dù|tuy|mặc dù|vì|bởi|do|nhờ|để');
const TAIL_HAS_MORE = /(?:^|\s)(?:rồi|và|nhưng|còn|nên|khiến|mà|để|khi|lúc|vì|do|bởi)(?!\p{L})/iu;
const LAST_JOINER = /^(.*\S)\s+(?:và|rồi|còn|nhưng|vì|bởi|để|như|trong khi)(?:\s.*)?$/iu;
const LEADING_JOINER = /^\s*(?:nhưng|và|còn|song|mà|rồi)\s+/iu;

// Vế sau tự có chủ thể: đại từ, tên riêng, bộ phận cơ thể hoặc danh từ mở đầu bằng loại từ
const OWN_SUBJECT = new RegExp(`^(?:(?:${PRONOUN}|tay|chân|mắt|ánh mắt|giọng|môi|sự|nỗi|vẻ|lời|cái|cả|một|hai|những|các)(?!${CH})|\\p{Lu})`, 'u');

/** Bỏ đoạn [from, to) rồi nối dấu câu hai bên cho liền; null = bỏ đi thì câu mất chủ ngữ */
function dropClause(line, from, to) {
    let head = line.slice(0, from);
    let tail = line.slice(to);
    if (SENTENCE_START.test(head)) {
        const sameSentence = /^\s*,/u.test(tail);
        tail = tail.replace(/^\s*[,;:.!?…]+\s*/u, '').replace(LEADING_JOINER, '').trimStart();
        if (sameSentence && !OWN_SUBJECT.test(tail)) return null;
        if (isUpper(line.slice(from, to))) tail = capitalize(tail);
        if (/[.!?…”"]$/u.test(head)) head += tail ? ' ' : '';
    } else {
        head = head.replace(/[,;]\s*$/u, '');
    }
    return head + tail;
}

function applyClauseRule(line, rule) {
    for (const m of line.matchAll(rule.re)) {
        const start = m.index + m[1].length;
        const c = clauseAround(line, start, m.index + m[0].length);
        // Cả cụm nằm gọn trong ngoặc: bỏ đi sẽ để lại cặp ngoặc rỗng
        if (/["“‘'([{/]/u.test(c.edge) && /["”’')\]}/]/u.test(line[c.to] || '')) continue;
        if (TAIL_HAS_MORE.test(c.after) || CONDITION.test(c.before)) continue;
        const joined = c.before.match(LAST_JOINER);
        let next = null;
        if (/(?:^|\s)(?:coi|xem|ví)(?!\p{L})/iu.test(c.before)) continue;
        if (joined && countWords(joined[1]) >= 2) {
            const indent = line.slice(c.from, start).length - line.slice(c.from, start).trimStart().length;
            next = line.slice(0, c.from + indent + joined[1].length) + line.slice(c.to);
        } else if (countWords(c.before.replace(LEADING_JOINER, '')) <= rule.maxBefore) {
            next = dropClause(line, c.from, c.to);
        }
        if (next !== null && countWords(next) >= 2) return next;
    }
    return null;
}

// ---------- Chuyển ngoặt phủ định: chỉ giữ vế sau ----------

// "không phải ai cũng…", "không phải không…", "không phải chỉ…": vế trước vẫn đúng một phần, không phải chuyển ngoặt
const REJECTED = '(?!(?:là|không|chưa|chẳng|chỉ|mỗi|riêng|ai|gì|lúc nào|khi nào|bao giờ|ở đâu|\\p{L}+ nào)(?!\\p{L}))[^,.;:!?\\n"“”]{1,60}?';
const CONTRAST_NAME = 'Chuyển ý phủ định';
const keepContrast = (c) => endsWith('nếu|có|phải chăng').test(c.before);
const CONTRAST_RULES = [
    swap(CONTRAST_NAME, `(?:không|chẳng) phải(?: là)? ${REJECTED},? mà (là|vì|do|bởi)`, (g) => g[0], keepContrast),
    swap(CONTRAST_NAME, `(?:không|chẳng) phải(?: là)? ${REJECTED}, mà (lại)`, (g) => g[0], keepContrast),
    swap(CONTRAST_NAME, `(?:không|chẳng) phải(?: là)? ${REJECTED},? chỉ (là|vì)`, (g) => `chỉ ${g[0]}`, keepContrast),
    swap(CONTRAST_NAME, `(?:không|chẳng) phải(?: là)? ${REJECTED}, là`, 'là', keepContrast),
    { name: CONTRAST_NAME, re: phrase(`thay vì nói ${REJECTED},? (?:chi bằng nói|đúng hơn là|(?:nên|phải) nói)(?: là| rằng)?`), keep: (c) => !c.after },
];

// ---------- Thực thi ----------

// Dấu đặt tạm tại chỗ vừa xóa: DEL = chỗ xóa, EAT = xóa và nuốt khoảng trắng kế tiếp, CAP = viết hoa chữ kế tiếp
const DEL = '\uE002';
const EAT = '\uE001';
const CAP = '\uE000';

function applyWordRule(line, rule, hit) {
    const out = line.replace(rule.re, (match, lead, ...rest) => {
        const string = rest.at(-1);
        const offset = rest.at(-2);
        const groups = rest.slice(0, -2);
        const start = offset + lead.length;
        const end = offset + match.length;
        const c = clauseAround(string, start, end);
        if (rule.keep?.(c, groups) || (lead === '*' && string[end] === '*') || (lead === '>' && string[end] === '<')) return match;
        hit();
        const upper = isUpper(match) && !/[\p{L}\p{N},;]\s*$/u.test(string.slice(0, start));
        if (rule.to !== undefined) {
            const text = typeof rule.to === 'function' ? rule.to(groups, c) : rule.to;
            return lead + (upper ? capitalize(text) : text);
        }
        return (/\s/.test(lead) ? DEL : lead + EAT) + (upper ? CAP : '');
    });
    return out
        .replace(/,(\s*)[\uE001\uE002]\uE000?(?=\s*[,.;!?])/gu, '$1')
        .replace(/\uE002/gu, '')
        .replace(/\uE001(\uE000?)\s*/gu, '$1')
        .replace(/\uE000(\s*)(\p{L}?)/gu, (m, space, letter) => space + letter.toUpperCase());
}

function sanitizeValue(value, count) {
    let line = value;
    for (let pass = 0; pass < 3; pass++) {
        const before = line;
        for (const rule of CONTRAST_RULES) line = applyWordRule(line, rule, () => count(rule.name));
        for (const rule of CLAUSE_RULES) {
            for (let next = applyClauseRule(line, rule); next !== null; next = applyClauseRule(line, rule)) {
                count(rule.name);
                line = next;
            }
        }
        for (const rule of WORD_RULES) line = applyWordRule(line, rule, () => count(rule.name));
        if (line === before) break;
    }
    return line;
}

// Khóa YAML / nhãn đầu dòng được giữ nguyên để không làm lệch tên trường
const KEY_PREFIX = /^\s*(?:(?:[-*•+✗✓✘✔❌✅□☐▸▪●○★☆]\uFE0F?|\d+[.)])\s+)*(?:(?:"[^"\n]{1,80}"|'[^'\n]{1,80}'|[^\s"'“:：.,;!?][^:：.,;!?"“\n]{0,60})\s*[:：](?=\s|$)\s*)?/u;
const SPEECH_LEAD = new RegExp(`(?:^|\\s)(?:${SPEAK})\\s*[:：]\\s*$`, 'iu');
const LIST_PREFIX = /^\s*(?:(?:[-*•+✗✓✘✔❌✅□☐▸▪●○★☆]\uFE0F?|\d+[.)])\s+)*/u;

function sanitizeLine(raw, count) {
    if (/^\s*(?:#|```|<[^>]*>\s*$)/u.test(raw)) return raw;
    const line = /[\u0300-\u036f]/u.test(raw) ? raw.normalize('NFC') : raw;
    let prefix = line.match(KEY_PREFIX)[0];
    if (SPEECH_LEAD.test(prefix)) prefix = line.match(LIST_PREFIX)[0];
    const value = line.slice(prefix.length);
    const hits = [];
    const next = sanitizeValue(value, (name) => hits.push(name));
    if (next === value || !countWords(next)) return raw;
    hits.forEach(count);
    return prefix + next;
}

/** Làm sạch sáo ngữ tiếng Việt theo từng dòng; trả về { text, removed: [{ name, count }] } */
export function sanitizeVietnamese(text) {
    const counts = new Map();
    const count = (name) => counts.set(name, (counts.get(name) || 0) + 1);
    const out = String(text).split('\n').map((line) => sanitizeLine(line, count)).join('\n');
    return { text: out, removed: [...counts].map(([name, n]) => ({ name, count: n })) };
}
