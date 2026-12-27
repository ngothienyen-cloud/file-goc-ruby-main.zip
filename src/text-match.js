// So khớp từ khóa và tên riêng (hàm thuần).
// Tiếng Trung không có khoảng trắng giữa các từ nên bản gốc khớp chuỗi con. Tiếng Việt viết rời từng tiếng:
// khớp chuỗi con thì "ôm" trúng "hôm nay", "An" trúng "Anh Thư" → chữ Latinh và chữ số phải khớp trọn từ.
// Không dùng lookbehind: Safari trước 16.4 không hỗ trợ.

const WORD_CHAR = '[\\p{Script=Latin}\\p{M}\\p{N}]';
const STARTS_WITH_WORD = new RegExp(`^${WORD_CHAR}`, 'u');
const ENDS_WITH_WORD = new RegExp(`${WORD_CHAR}$`, 'u');

/** Từ khóa có xuất hiện thành từ riêng trong văn bản không */
export function containsKeyword(text, keyword, { ignoreCase = false } = {}) {
    const kw = String(keyword || '').normalize('NFC').trim();
    if (!kw) return false;
    const head = STARTS_WITH_WORD.test(kw) ? `(?:^|(?!${WORD_CHAR})[\\s\\S])` : '';
    const tail = ENDS_WITH_WORD.test(kw) ? `(?!${WORD_CHAR})` : '';
    const body = kw.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    return new RegExp(`${head}${body}${tail}`, ignoreCase ? 'iu' : 'u').test(String(text || '').normalize('NFC'));
}

/** Rút tên về dạng so sánh: thường hóa, bỏ khoảng trắng và ký hiệu */
export function normName(s) {
    return String(s || '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** part có phải một cụm tiếng liền nhau trong whole không: "Bái Lâm", "BáiLâm" ⊂ "Nội tâm Bái Lâm"; "An" ⊄ "Anh Thư" */
export function nameContains(whole, part) {
    const wanted = normName(part);
    if (wanted.length < 2) return false;
    if (/\p{Script=Han}/u.test(wanted)) return normName(whole).includes(wanted);
    // "NộiTâm_BáiLâm" viết liền: chữ hoa sau chữ thường cũng là ranh giới tiếng
    const words = String(whole || '').normalize('NFC').replace(/(\p{Ll})(?=\p{Lu})/gu, '$1 ')
        .toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    return words.some((_, i) => {
        let joined = '';
        for (let j = i; j < words.length && joined.length < wanted.length; j++) joined += words[j];
        return joined === wanted;
    });
}

/** Hai tên có thể cùng chỉ một đối tượng: trùng khít, hoặc tên này là cụm tiếng trọn vẹn trong tên kia */
export function namesSimilar(a, b) {
    const na = normName(a);
    const nb = normName(b);
    if (!na || !nb) return false;
    return na === nb || nameContains(a, b) || nameContains(b, a);
}
