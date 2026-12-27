// Bộ kiểm duyệt ngoài: từ sáo ngữ tiếng Trung (gốc) và tiếng Việt
// Cách chạy: node --test tools/test-sanitizer.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeReply, summarizeRemoved } from '../src/sanitizer.js';

const clean = (text) => sanitizeReply(text).text;
const table = (name, rows) => test(name, () => {
    for (const [input, expected] of rows) {
        assert.equal(clean(input), expected, input);
        assert.equal(clean(expected), expected, `lũy đẳng: ${expected}`);
    }
});
const untouched = (name, lines) => test(name, () => {
    for (const line of lines) assert.deepEqual(sanitizeReply(line), { text: line, removed: [] }, line);
});

table('tiếng Trung: hành vi gốc giữ nguyên', [
    ['她似乎很累。', '她很累。'],
    ['不是愤怒，而是疲惫。', '疲惫。'],
]);

table('từ mơ hồ và từ mức độ: xóa mà câu vẫn trọn', [
    ['Dường như cô đã mệt.', 'Cô đã mệt.'],
    ['Cô có vẻ như đã mệt.', 'Cô đã mệt.'],
    ['Cô rất thích trà, cực kỳ ghét cà phê.', 'Cô thích trà, ghét cà phê.'],
    ['Cô rất đỗi dịu dàng.', 'Cô dịu dàng.'],
    ['Cô vui vô cùng.', 'Cô vui.'],
    ['Cô hoàn toàn tin anh.', 'Cô tin anh.'],
    ['Cô xấu hổ đến cực độ.', 'Cô xấu hổ.'],
    ['Cô bất giác lùi lại.', 'Cô lùi lại.'],
    ['Cô siết tay một cách vô thức.', 'Cô siết tay.'],
    ['Cô RẤT mệt.', 'Cô mệt.'],
]);

table('phủ định tuyệt đối: bỏ phần cực đoan, giữ nguyên nghĩa phủ định', [
    ['Cô không bao giờ nói dối.', 'Cô không nói dối.'],
    ['Cô chưa từng gặp anh.', 'Cô chưa gặp anh.'],
    ['Cô luôn luôn mang ô.', 'Cô thường mang ô.'],
]);

table('cảm xúc cực đoan: hạ mức thay vì xóa trạng thái của nhân vật', [
    ['Cô tuyệt vọng.', 'Cô nản lòng.'],
    ['Cô ôm tay trong cơn đau đớn.', 'Cô ôm tay trong cơn đau.'],
    ['Cô kinh hãi nhìn anh.', 'Cô sợ hãi nhìn anh.'],
    ['Tinh thần cô sụp đổ.', 'Tinh thần cô suy sụp.'],
    ['Lòng cô nguội lạnh như tro tàn.', 'Lòng cô nguội lạnh.'],
    ['Hai chị em khác một trời một vực.', 'Hai chị em khác nhau.'],
]);

table('ví von sáo cũ: bỏ vế so sánh', [
    ['Cô cuộn tròn như mèo con.', 'Cô cuộn tròn.'],
    ['Cô nép vào góc, như một con nai giật mình.', 'Cô nép vào góc.'],
    ['Mắt cô tựa như mặt hồ.', 'Mắt cô như mặt hồ.'],
]);

table('giọng điệu', [
    ['Cô khẽ nói: "Về đi."', 'Cô nói: "Về đi."'],
    ['Anh đáp với giọng điệu không thể nghi ngờ.', 'Anh đáp.'],
    ['Anh gật đầu một cách quả quyết.', 'Anh gật đầu.'],
    ['Giọng cô lộ vẻ mệt mỏi.', 'Giọng cô mệt mỏi.'],
]);

table('vi biểu cảm và hình ảnh tính sổ: bỏ cả vế câu chứa nó', [
    ['Cô bỏ đi, khóe môi khẽ nhếch lên.', 'Cô bỏ đi.'],
    ['Khoé môi Bái Lâm cong lên một độ cong, tay vẫn lật sách.', 'Tay vẫn lật sách.'],
    ['Cô nhận thư và khóe môi khẽ nhếch.', 'Cô nhận thư.'],
    ['Cô gật đầu, trong lòng thầm tính toán thiệt hơn.', 'Cô gật đầu.'],
    ['Cô im lặng vì cán cân tình cảm đã lệch.', 'Cô im lặng.'],
    ['Quả cân trong lòng cô đã nghiêng, nhưng cô vẫn im lặng.', 'Cô vẫn im lặng.'],
]);

table('chuyển ngoặt phủ định: chỉ giữ vế sau', [
    ['Không phải thủ đoạn quyền mưu, mà là trực giác chợ búa.', 'Là trực giác chợ búa.'],
    ['Cô im lặng không phải vì giận mà là vì mệt.', 'Cô im lặng là vì mệt.'],
    ['Cô im lặng không phải vì giận mà vì mệt.', 'Cô im lặng vì mệt.'],
    ['Thay vì nói cô ghét anh, chi bằng nói cô sợ anh.', 'Cô sợ anh.'],
    ['Cô chẳng phải ghét anh, chỉ là mệt.', 'Cô chỉ là mệt.'],
]);

untouched('không đụng câu mà xóa đi sẽ gãy hoặc đổi nghĩa', [
    'Cô không hoàn toàn tin anh.',
    'Vết thương chưa hoàn toàn lành.',
    'Cô có vẻ ngoài thanh tú.',
    'Cô như búp bê.',
    'Cô ngoan, trông như búp bê.',
    'Anh quả quyết rằng cửa đã khóa.',
    'Khóe môi khẽ nhếch rồi cô tát anh.',
    'Nếu cán cân tình cảm nghiêng về anh, cô sẽ ở lại.',
    'Anh nói bằng giọng Huế.',
    'Cô cảm thấy anh nói dối.',
    'Câu trả lời là tuyệt đối.',
    'Chưa bao giờ cô khóc.',
]);

untouched('nghĩa đen không phải sáo ngữ', [
    'Cô thanh toán hóa đơn tiền điện.',
    'Chi phí thuê nhà là hai triệu, cô tính toán lại sổ sách của tiệm.',
    'Cây cầu sụp đổ sau trận lũ.',
    'Cô đặt quả cân lên đĩa.',
    'Cô kể chuyện giao dịch mua bán đất.',
]);

test('khớp trọn từ, không cắt vào giữa từ khác', () => {
    for (const line of ['Bà cụ mua mấy trái sấu.', 'Cô vẫy tay, y nhưng không tới.', 'Mẫu số tuyệt đốiX']) assert.equal(clean(line), line);
});

test('cấu trúc YAML: khóa, thụt lề, dòng không dính lỗi giữ nguyên; dòng không bao giờ bị làm rỗng', () => {
    const src = [
        'Điều rất quan trọng:',
        '  Trạng thái: rất mệt',
        '  "Thái độ": "vô cùng lạnh nhạt"',
        '  Vi biểu cảm: khóe môi khẽ nhếch',
        '  - Khóe môi cô khẽ nhếch.',
        '  - Cô  giữ hai khoảng trắng ..., nguyên vẹn',
        '  - Cô rất nhớ nhà...',
    ].join('\n');
    assert.equal(clean(src), [
        'Điều rất quan trọng:',
        '  Trạng thái: mệt',
        '  "Thái độ": "lạnh nhạt"',
        '  Vi biểu cảm: khóe môi khẽ nhếch',
        '  - Khóe môi cô khẽ nhếch.',
        '  - Cô  giữ hai khoảng trắng ..., nguyên vẹn',
        '  - Cô nhớ nhà...',
    ].join('\n'));
});

test('chữ có dấu ở dạng tổ hợp (NFD) vẫn được nhận', () => {
    assert.equal(clean('Cô rất mệt.'.normalize('NFD')), 'Cô mệt.');
});

test('báo cáo đúng nhóm và số lần', () => {
    const { removed } = sanitizeReply('Cô rất mệt, rất buồn.\nCô tuyệt vọng.');
    assert.equal(summarizeRemoved(removed), 'Mức độ cực đoan×2, Cảm xúc cực đoan×1');
});

untouched('xóa đi sẽ biến điều chưa xảy ra thành sự thật, hoặc phủ định một phần thành phủ định hẳn', [
    'Cô gần như khóc.',
    'Lông mi nhạt đến gần như không có.',
    'Cô không thể hoàn toàn tin anh.',
    'Cô không tin anh hoàn toàn.',
    'Cô không còn hoàn toàn là con người.',
    'Cô không phải trẻ con mà lại khóc.',
    'Cô không có vẻ gì là mệt.',
    'Cô có vẻ gì đó bí ẩn.',
    'Cô sẽ không gặp anh, không bao giờ nữa.',
]);

untouched('từ đang làm danh từ hoặc định ngữ thì để nguyên', [
    'Cô rơi vào trạng thái vô thức.',
    'Vô thức của cô lên tiếng.',
    'Đó là một tình thế tuyệt vọng.',
    'Khóe môi cô cong lên khi nghe tên anh, tay siết chặt.',
]);

untouched('mã, danh sách ngăn bằng gạch chéo, cụm trong ngoặc kép', [
    '.sc-subtitle,.sc-level-legend,.sc-distances{font-size:11px}',
    'Câu gốc có dấu lặp,, và , . vẫn thế.',
    'Mơ hồ: dường như/phảng phất/có vẻ',
    'Từ cấm: dường như, vô cùng, cực kỳ',
    'Cấm kiểu "cán cân tình cảm" trong bản viết.',
]);

table('ca rút từ văn bản thật', [
    ['✗ Cô âm thầm tính sổ trong lòng, sự lạnh nhạt còn đó.', '✗ Sự lạnh nhạt còn đó.'],
    ['Cô cao suýt soát một mét bảy.', 'Cô cao khoảng một mét bảy.'],
    ['Cô nép vào góc, như nai con giật mình, rồi im lặng.', 'Cô nép vào góc, rồi im lặng.'],
    ['Nỗi tuyệt vọng của cô lộ ra.', 'Nỗi chán nản của cô lộ ra.'],
    ['Bái Lâm đã tuyệt vọng.', 'Bái Lâm đã nản lòng.'],
    ['[khóe môi khẽ nhếch, cô bỏ đi]', '[cô bỏ đi]'],
]);

untouched('không nhận nhầm chủ thể, không nuốt vế có thông tin', [
    'Không phải ai cũng biết chuyện này, là bí mật của hai người.',
    'Mối quan hệ của họ sụp đổ sau đêm đó.',
    'Ánh mắt của cô tuyệt vọng.',
    'Cầu Long Biên sụp đổ.',
]);

table('trạng thái tinh thần có "của" vẫn được hạ mức', [
    ['Tinh thần của cô sụp đổ.', 'Tinh thần của cô suy sụp.'],
    ['Cô đã sụp đổ.', 'Cô đã suy sụp.'],
]);

untouched('xóa đi thì câu cụt', [
    'Cô tuy giận nhưng rất nhanh đã tha thứ.',
    'Tôi thấy thật cực kỳ.',
    'Chưa từng thì ghi là chưa từng.',
    'cực kỳ → bỏ từ này',
]);

untouched('phủ định kép và "không chỉ" không phải chuyển ngoặt: vế trước vẫn đúng', [
    'Cô không phải không yêu anh, mà là sợ.',
    'Cô không phải chỉ là học trò, mà là người thừa kế.',
    'Đó không phải là không muốn, mà là không dám nói.',
]);

untouched('xóa đi thì câu mất vị ngữ hoặc mất chủ ngữ', [
    'Cô không thể nghi ngờ anh được nữa.',
    'Bằng chứng không thể nghi ngờ.',
    'Cô vô thức.',
    'Cô ấy bất giác.',
    'Cô vô cùng.',
    'Cô nằm vô thức trên giường.',
    'Bệnh nhân vô thức ba ngày liền.',
    'Trước đây anh chưa từng.',
    'Mãi mãi là bao lâu?',
    'Khóe môi cô khẽ nhếch, không nói gì.',
    'Cô ấy thầm tính toán đường lui, rồi gật đầu.',
    'Cô thầm tính toán số tiền trong ví, anh thì đứng chờ.',
    '<b>Rất</b> mệt',
]);

table('lặp từ, đầu câu, chữ hoa', [
    ['Cô rất, rất mệt.', 'Cô mệt.'],
    ['Cô rất, vô cùng mệt.', 'Cô mệt.'],
    ['Cô vô cùng, cực kỳ mệt.', 'Cô mệt.'],
    ['Bất giác, cô bật khóc.', 'Cô bật khóc.'],
    ['Trời tối. Theo bản năng, cô lùi lại.', 'Trời tối. Cô lùi lại.'],
    ['Ngón tay vô thức run rẩy.', 'Ngón tay run rẩy.'],
    ['Cô nắm tay anh trong vô thức.', 'Cô nắm tay anh.'],
    ['Anh ra lệnh bằng giọng trầm thấp, không thể nghi ngờ.', 'Anh ra lệnh.'],
    ['「Rất tốt」', '「Tốt」'],
    ['| Tên | Rất mệt |', '| Tên | Mệt |'],
    ['- [x] Rất quan trọng', '- [x] Quan trọng'],
    ['Khóe môi cô khẽ nhếch, anh quay đi.', 'Anh quay đi.'],
]);

table('trạng thái cực đoan đứng sau "trong", "một cách": hạ mức, không xóa mất trạng thái', [
    ['Cô chìm trong tuyệt vọng.', 'Cô chìm trong bế tắc.'],
    ['Trong tuyệt vọng, cô gọi cho anh.', 'Trong bế tắc, cô gọi cho anh.'],
    ['Cô khóc trong đau đớn.', 'Cô khóc trong nỗi đau.'],
    ['Cô kể lại một cách đau đớn.', 'Cô kể lại trong nỗi đau.'],
    ['Cô vô cùng, vô cùng nhớ anh.', 'Cô nhớ anh.'],
]);

untouched('động từ cần bổ ngữ thì không cắt bổ ngữ', [
    'Áp lực đạt mức cực độ.',
    'Cô coi mối quan hệ này như một cuộc giao dịch tình cảm, và cô luôn lỗ.',
    'Cô tuyệt vọng gọi tên anh.',
]);
