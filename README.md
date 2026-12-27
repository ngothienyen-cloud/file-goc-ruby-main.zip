# RUBY Analyzer (Bản độc lập)

Extension bên thứ ba độc lập cho SillyTavern 1.16+. Tự động gọi AI định kỳ theo tầng hội thoại để thực hiện tác vụ phân tích nhân vật và ghi kết quả vào sổ thế giới trò chuyện.

Hoạt động hoàn toàn tách biệt khỏi plugin máy chủ, chỉ sử dụng API extension chính thức của SillyTavern (`SillyTavern.getContext()`), lệnh STscript gốc và hệ thống sự kiện gốc.

## Tính năng

- **Lắng nghe nền không gián đoạn**: Dựa trên sự kiện gốc của SillyTavern (`GENERATION_ENDED` / `CHAT_CHANGED` / `MESSAGE_RECEIVED`), tự động xác định vị trí chu kỳ sau mỗi phản hồi của AI, âm thầm chạy phân tích khi đến lượt mà không chiếm giao diện hay làm gián đoạn hội thoại
- **Lập lịch chu kỳ**: Vị trí chu kỳ = `((Tầng phản hồi AI - 1) % Độ dài chu kỳ) + 1`, tính trực tiếp bằng hàm thuần; các tầng bị bỏ sót tự động tích lũy để chạy bù; hỗ trợ nhiều tác vụ cùng vị trí chạy độc lập theo thứ tự
- **Đọc tăng tiến**: Mỗi tác vụ tự quản lý "dấu trang đã đọc" (metadata trò chuyện), chỉ đọc các tầng mới kể từ lần trước (gồm cả chính văn bị ẩn), tối đa 20 tầng mỗi lần; giới hạn chính văn mặc định mỗi lần là **200.000 ký tự**, phần chính văn dư ra phía sau sẽ bị bỏ qua trực tiếp (giới hạn chỉ áp dụng cho chính văn hội thoại, mục tham khảo và tham chiếu đầu ra phân tích được giữ nguyên, tuyệt đối không bị mất do cắt ngắn); cạnh tiêu đề trang "Cổng tóm tắt" có thể tick **♾️ Không giới hạn ký tự** để tắt cắt ngắn và chèn toàn bộ chính văn (từ PR #12, HaoX520)
- **Cổng tóm tắt (Tiểu Bạch x / Long Huyết Huyền Hoàng · Cơ sở dữ liệu / Bảng ký ức Yuzuki / Sổ Bách Bảo)**: Tab "Cổng tóm tắt" trên giao diện người chơi cho phép bật tóm tắt cốt truyện Tiểu Bạch x, tóm tắt bảng Long Huyết Huyền Hoàng · Cơ sở dữ liệu, tóm tắt bảng ký ức yuzuki-Memory hoặc ảnh chụp ký ức Sổ Bách Bảo — khi phân tích, các tầng đã tóm tắt sẽ được thay bằng nội dung tóm tắt để chèn vào, còn các tầng mới sau ranh giới tóm tắt vẫn đọc nguyên văn như thường; vị trí chu kỳ, đếm tầng và tính dấu trang tác vụ hoàn toàn không bị ảnh hưởng; nếu chưa cài hoặc không có dữ liệu sẽ tự động quay về chế độ nguyên văn. Tiểu Bạch x đọc tóm tắt có cấu trúc trong metadata trò chuyện (sự kiện / dữ kiện nhân vật / giai đoạn cốt truyện); Long Huyết Huyền Hoàng · Cơ sở dữ liệu đọc các mục dễ đọc mà nó ghi vào sổ thế giới (bảng tóm tắt / biên bản / nhân vật quan trọng / đại cương cốt truyện / xuất bảng tùy chỉnh, gồm cả các mục tách từng dòng theo template mặc định 1.3.x và tự động bổ sung tiêu đề cột, xác định ranh giới theo ảnh chụp bảng TavernDB trên tin nhắn); Bảng ký ức Yuzuki đọc bảng tóm tắt ký ức trong metadata trò chuyện `yuzukiMemory` (tiêu đề tóm tắt / nhân vật cốt lõi / số tầng / nội dung tóm tắt / vấn đề chưa giải quyết, xác định ranh giới theo chuỗi liên tục hợp nhất các khoảng tầng của từng bản ghi, khi có khoảng trống tầng thì dừng trước khoảng trống để tránh thay nhầm, dòng thời gian tóm tắt cốt truyện có thể chèn kèm và tắt trong bảng); Sổ Bách Bảo đọc ảnh chụp ký ức có cấu trúc qua API toàn cục của nó (trạng thái hiện tại / nhân vật chính / NPC kèm độ hảo cảm / vật phẩm / kế hoạch / bối cảnh / hồ sơ đời sống...) — tất cả đều chỉ đọc, không phụ thuộc module, không sửa dữ liệu plugin; được xuất/nhập cùng mẫu cấu hình
- **Hồ sơ phân tích (Giao diện người chơi · tab mới bên phải "Cổng tóm tắt")**: Trình xem kiểu tạp chí tích hợp sẵn cho sổ thế giới trò chuyện hiện tại — đọc các mục phân tích của cuộc trò chuyện hiện tại, nhóm theo **Có mặt / Lịch sử / Cố định**, hỗ trợ lọc mục, thu gọn/mở rộng phân mục, làm mới, chuyển sáng/tối, và có thể kích hoạt trực tiếp tác vụ phân tích tương ứng cho mục đang chọn (chạy qua `forceRun` của engine, tuân theo công tắc "Chỉ phân tích thủ công"). Tên hiển thị lấy từ ghi chú mục, khóa tra cứu và thực thi lấy từ `key[0]` (tức outputKey do engine ghi), tránh lệch khi tên tác vụ khác từ khóa. Tính năng này được chuyển từ script cũ "RUBY Sổ thế giới thống nhất & Trình xem phân tích".
- **Quản lý sổ thế giới thống nhất (Hồ sơ phân tích → Kho sách)**: Nhấn "Kho sách" trong tab "Hồ sơ phân tích" trên giao diện người chơi để mở trung tâm quản lý, gồm **Tổng quan hợp nhất** (mục lưu hiện tại / chỉ mục lưu trữ liên trò chuyện), **Dọn sổ cũ** (quét sách cũ `ruby-…·剧情分析`, xác định sách mồ côi, xóa hàng loạt), **Cài đặt bảo vệ** (công tắc chuyển nóng một sách, tự động di chuyển sách cũ, xóa sách cũ sau khi di chuyển, bảo vệ sổ trò chuyện tùy chỉnh, nút nhanh thanh QR, tên sách thống nhất, xuất/nhập sao lưu, khôi phục sách độc lập, đồng bộ ô chứa, xóa trống ô chứa). Chuyển nóng một sách sẽ gom các mục phân tích của mọi cuộc trò chuyện vào một cuốn sách vật lý duy nhất và tự động nạp/rút ảnh chụp của từng cuộc trò chuyện khi chuyển chat; **mặc định tắt khi cài mới** (giữ nguyên chế độ mỗi cuộc trò chuyện một sách độc lập), nếu máy đã có cấu hình script cũ sẽ kế thừa công tắc đó; khi tắt sẽ tự động khôi phục bản lưu hiện tại đang gắn sách thống nhất về sách độc lập để tránh nhiều cuộc trò chuyện dùng chung một sách. Toàn bộ khóa lưu trữ giữ nguyên như script cũ nên dữ liệu cũ tiếp nối trực tiếp. Trình xem và bảng quản lý đều chỉ đọc + thao tác tường minh, không thay đổi tác vụ phân tích, dấu trang hay cách tính chu kỳ.
- **Chế độ đạo diễn (Giao diện tác giả · lật từ trang Tác vụ)**: Nút "🎬 Chế độ đạo diễn" ở đầu trang cấu hình tác vụ sẽ lật sang giao diện riêng. Sau khi bật chu kỳ đạo diễn, Ruby với vai trò đạo diễn sẽ chạy một lần ở vị trí 1 của chu kỳ này (1–2 phản hồi AI tiếp theo sau khi bật), dựa trên diễn biến chính văn, độ ưu tiên tác vụ (số càng lớn càng ưu tiên), nhật ký đánh thức 5 chu kỳ gần nhất và thống kê lâu chưa kích hoạt để lập bảng lịch trình "vị trí → tác vụ" cho chu kỳ này — bảng lịch trình được phân tích nghiêm ngặt hai cấp (ưu tiên task id, dự phòng theo tên tác vụ), nếu sai định dạng/thiếu nội dung sẽ tự động thử lại theo số lần tác giả thiết lập, hết lượt sẽ bật cảnh báo đỏ — thất bại không quay về lập lịch vị trí tĩnh, luồng tự động sẽ thử lại sau phản hồi AI kế tiếp (lùi 2 tầng), hoặc chạy lại thủ công trong bảng đạo diễn; sau đó cứ đến kế hoạch sẽ tự động đánh thức tác vụ tương ứng (dùng nguyên đường ống phân tích và dấu trang của nó, đến điểm là chạy, chạy bù từng tầng bị sót, bỏ qua quét từ khóa, không bỏ sót các tầng đến trong lúc phản hồi liên tiếp hoặc đang chạy phân tích), mỗi tác vụ tối đa một lần mỗi chu kỳ, có thể ép khoảng cách tối thiểu giữa các tác vụ (0 = do AI quyết định). Tác giả điều khiển được: độ dài chu kỳ, khoảng cách tối thiểu, số lần thử lại, tick mục tham khảo (chỉ đạo diễn đọc), số ưu tiên từng tác vụ và mô tả ngắn tùy chọn (để trống sẽ tự trích khoảng 200 ký tự từ mục lời nhắc); **hướng dẫn mật độ lập lịch** được tích hợp trong lời nhắc — số tác vụ nên sát với khoảng cách tối thiểu tác giả đặt (ví dụ 20 tầng khoảng cách 2 ≈ 9 tác vụ), nếu không đặt khoảng cách thì ước lượng 2~3 tầng một tác vụ (20 tầng khoảng 7~10 tác vụ), tránh xếp quá thưa ở chu kỳ dài; **API đạo diễn** là bản sao của RUBY API (có thể đổi model riêng cho đạo diễn, các trường để trống sẽ theo RUBY API, cách truyền như streaming hoàn toàn theo cài đặt API cơ bản của RUBY); ở **Chế độ chủ động (Aggressive)** đạo diễn xuất thêm "Khoảng cách đạo diễn kế tiếp" để tự quyết thời điểm xuất hiện tiếp theo (không bị bó bởi chu kỳ cố định); cả hai chế độ đều chèn **học lặp lại** — số lượng kế hoạch / số lần kích hoạt thực tế / số lần người chơi chạy thủ công ở chu kỳ trước làm tham khảo lập lịch; khi chọn model gemini 3.5 trở lên (gồm pro/flash) tự động đổi tin nhắn assistant điền sẵn phá giới hạn thành user (Google đã bỏ hỗ trợ prefill); kế hoạch lịch trình được ghi vào mục đang tắt trong sổ thế giới trò chuyện chỉ để engine đọc, mỗi mục cấu hình có nút ? mở hộp trợ giúp; tắt chế độ là khôi phục ngay lập lịch vị trí tĩnh, không mất dấu trang hay dữ liệu; **chống kẹt lịch (2.9)**: đạo diễn chỉ xếp lịch theo vị trí chu kỳ, tách biệt hoàn toàn vị trí với số tầng tuyệt đối (lời nhắc nêu rõ "vị trí là số thứ tự trong chu kỳ, cấm lấy số tầng làm vị trí", không phụ thuộc hội thoại đang ở tầng mấy); nếu đạo diễn điền nhầm số tầng tuyệt đối làm vị trí sẽ không loại bỏ nữa mà quy đổi vòng về chu kỳ (mod), giữ nguyên tác vụ không chạy không tải; cơ chế đánh thức đổi thành "đến hạn là chạy" (`cnt >= tầng kế hoạch` và chưa kích hoạt thì chạy ngay, lỡ tầng kế hoạch tự dời sang tầng kế tiếp), mọi lệch mốc đều không còn gây kẹt
- **Kho mục tham khảo / Tham chiếu đầu ra tác vụ**: Đăng ký mục sổ thế giới làm biến để chèn vào lời nhắc; các tác vụ có thể tham chiếu đầu ra của nhau (gồm cả tham chiếu kết quả lần trước của chính mình để tích lũy xuyên chu kỳ). Plugin tích hợp sẵn mục tham khảo **Kho ràng buộc** (tiêu chuẩn kiểm tra chống sáo ngữ, lấy từ thẻ 《Huyện Thành》 14_约束库.yaml, kèm lệnh cấm hình ảnh tính toán/quả cân/tiền bạc `<ANTI_ACCOUNT_MONEY>`): có sẵn trong danh sách tick tham khảo của mọi tác vụ và mặc định được tick cho tác vụ mới; nếu sổ thế giới của tác giả đã có mục cùng tên "Kho ràng buộc" (hoặc "约束库"), mục tích hợp sẵn sẽ tự ẩn và cả phần tick lẫn phân giải lúc chạy đều dùng mục của tác giả (ưu tiên sổ thế giới lúc chạy, không cần thêm vào kho tham khảo)
- **Bộ kiểm duyệt ngoài (lọc sáo ngữ cơ học, không gọi AI)**: Kho ràng buộc ràng buộc AI ở tầng lời nhắc, còn bộ kiểm duyệt bọc lót ở tầng cơ học — **chỉ áp dụng cho đường ống phân tích**: sau khi nhận phản hồi từ AI phân tích và trước khi ghi vào sổ thế giới trò chuyện, tự động nhận diện từ sáo ngữ điều kiện cứng của kho ràng buộc (tiếng Trung: **trúng là thay bằng chuỗi rỗng**; tiếng Việt: xóa, hạ mức hoặc bỏ vế câu), độ trễ bằng 0, không thử lại, từ trúng và số lần ghi vào nhật ký chạy; chính văn tầng hội thoại hoàn toàn không bị đụng tới. Bảng từ / mẫu ký tự đại diện / cách xử lý vế phủ định chuyển ngoặt (chỉ giữ vế sau) của tiếng Trung tập trung trong `src/sanitizer.js`, tương ứng 1-1 với bảng tra nhanh từ sáo ngữ của kho ràng buộc, kèm lệnh cấm hình ảnh tính toán/quả cân/tiền bạc. **Tiếng Việt có luật riêng trong `src/sanitizer-vi.js`**, vì xóa trơn một từ dễ làm gãy câu hoặc đảo nghĩa: từ thừa thì xóa (`rất`, `vô cùng`, `dường như`, `bất giác`), từ mang nghĩa thì hạ mức (`tuyệt vọng` → `nản lòng`, `không bao giờ` → `không`, `luôn luôn` → `thường`), vi biểu cảm và hình ảnh tính sổ thì bỏ cả vế câu, `không phải A, mà là B` chỉ giữ vế B. Chỗ nào xóa không sạch thì để nguyên, nên bảng này **không phủ hết** kho ràng buộc: `gần như`, `cô cảm thấy`, dòng chỉ có mỗi một vi biểu cảm, nghĩa đen (`thanh toán hóa đơn`, `cây cầu sụp đổ`), tiêu đề `#` và khóa YAML đều không bị đụng tới; thao tác lọc có tính lũy đẳng, từ đã xóa sẽ không quay lại
- **Chế độ viết thẻ (Tab thứ tư)**: Tích hợp sẵn toàn bộ quy trình viết thẻ của Ruby (StepW Thảo luận thế giới quan → Step7 Thiết kế tác vụ động → Tổng hợp thẻ nhân vật, gồm tùy chọn Step4 NSFW và công cụ StepX Tự kiểm). Quy tắc và thiết lập nhân vật được chèn cố định ở độ sâu 0, thứ tự 999 để nhấn mạnh, còn chỉ dẫn từng bước được chèn vào sổ thế giới đính kèm trò chuyện theo bước hiện tại; tác giả trò chuyện trực tiếp bằng preset/API của riêng mình, RUBY chỉ lắng nghe — khi phát hiện dấu `<ruby新条目>` / `<ruby更新条目 编号="X">` sẽ tự động ghi bản ghi vào sổ thế giới 《ruby写卡初稿》 (lời nhắc phân tích đưa vào mục đang tắt, từ khóa tên nhân vật tự điền); mỗi bước làm lặp lại được, không tự chuyển khi chưa có dấu `<ruby切换/>`; **mỗi bản ghi là một mục riêng có mã số**: cập nhật ưu tiên khớp mã số, không khớp thì dò theo độ tương đồng tên nhân vật, vẫn không thấy thì lưu mục mới; hỗ trợ thêm nhiều nhân vật mà không ghi đè nhau; mô tả bước đồng bộ bật bong bóng cạnh bóng nổi; tiến độ lưu trong metadata trò chuyện, đổi chat không lẫn tiến độ; **Nhảy bước kiểu Agent (2.8)**: dấu chuyển bước bổ sung quyền tự nhảy bước — khi nhu cầu tác giả rõ ràng thuộc bước khác ("Thẻ này chỉ cần NPC" → `<ruby切换 步骤="Step5"/>`, "Phần xx tôi nói chưa được ghi lại kìa" → nhảy về bước tương ứng), Ruby tự phán đoán và nhảy thẳng kèm một câu thông báo bước tiếp theo mà không cần chuyển tay trên bảng; kỷ luật nhảy bước tích hợp sẵn (cấm nhảy lung tung khi đang thảo luận trong bước hiện tại, chốt bản nháp phải ghi trước rồi mới chuyển, các bước đặc biệt như tự kiểm/tổng hợp vẫn chỉ vào thủ công); đồng bộ cấp quyền và ràng buộc ở cả ba nơi: quy tắc / giao thức ghi chép / lộ trình
- **Bóng nổi + Bảng đầy đủ**: Bóng nổi kéo thả được (ảnh đại diện nhân vật cắt tròn + huy hiệu trạng thái phía dưới: √ xanh lá = đang lắng nghe / chấm xanh dương nhấp nháy = đang phân tích / × đỏ = lỗi / chấm xám = chờ / ✎ tím = phiên viết thẻ) nhấn một lần để mở bảng cấu hình; mục cài đặt extension của SillyTavern có công tắc hiện bóng nổi và thanh kéo kích thước (tối đa 60px, thu nhỏ dần được), cũng có thể dùng lệnh `/ruby` để mở bảng
- **Cấu hình lấy thẻ làm trung tâm (không có tác vụ toàn cục)**: Cấu hình tác vụ được ghi vào trường `data.extensions` của thẻ nhân vật qua API chính thức `writeExtensionField` của SillyTavern, **khi xuất/chia sẻ thẻ nhân vật thì cấu hình đi kèm theo thẻ**, nhập sang môi trường khác là tự động có hiệu lực; sau khi mở thẻ nhân vật, việc nhập mẫu hoặc tạo/sửa tác vụ sẽ **tự động gắn vào thẻ hiện tại**; engine chỉ chạy cấu hình của thẻ đã gắn, khi chưa mở thẻ hoặc chưa gắn thì bảng sẽ nhắc gắn kết (đã bỏ giới hạn nhân vật cấp tác vụ — cấu hình đi theo thẻ nên không cần chỉ định lại)
- **Bảo mật API**: Key chỉ lưu trong cài đặt extension cục bộ trên máy, tuyệt đối không đi vào thẻ nhân vật / sổ thế giới / mẫu xuất; yêu cầu đến endpoint tùy chỉnh đi qua máy chủ SillyTavern chuyển tiếp (không lỗi CORS, không lộ key ở frontend)
- **Chuyển nhanh cấu hình API cục bộ**: Lưu nhiều bộ kênh / địa chỉ / key / model trong "Cài đặt API" trên giao diện người chơi; áp dụng một chạm cho RUBY API cơ bản hoặc API đạo diễn độc lập, cài đặt API của Agent viết thẻ cũng có thể chọn hoặc lưu cùng bộ cấu hình này; các bộ cấu hình chỉ lưu cục bộ trong cài đặt extension, không đụng kết nối gốc của SillyTavern, không đi vào thẻ nhân vật / sổ thế giới / mẫu cấu hình
- **Bảo vệ định dạng (Giao diện tác giả · trang 🛡️ Bảo vệ định dạng)**: Tác giả cấu hình số lượng tùy ý thẻ điểm neo (hai nhóm trước chính văn / sau chính văn, giữ thứ tự trong nhóm, sơ đồ đầu trang hiển thị trực tiếp định dạng hiện tại, mỗi lần lưu tự động gom nhóm theo thứ tự Trước chính văn → Sau chính văn). Khi có tầng chính văn mới đến, RUBY **ghi trực tiếp `<thẻ>` vào chính văn** — **mỗi điểm neo đứng riêng một dòng** (nhóm trước ở trên chính văn, nhóm sau ở dưới chính văn, không bao giờ dính chung dòng với chữ chính văn), bọc lại lũy đẳng: tàn dư cấu hình cũ và thẻ cùng tên do LLM tự xuất đều được bóc sạch và chuẩn hóa, thu gọn dòng trống ở biên. Ba bên tiêu thụ đều nhận đúng phần mình cần: **Hiển thị** dựa vào regex `markdownOnly` của thẻ để thay `<thẻ>` thành HTML; **Ẩn với AI** dựa vào regex bóc `promptOnly` của thẻ ("có trong chính văn nhưng không gửi cho AI"); **RUBY đọc phân tích** tự động bóc thẻ để không bị nhiễu. Điểm neo do RUBY đảm bảo tồn tại, không còn phụ thuộc LLM chính xuất đúng định dạng; tự động căn lại khi sửa tin nhắn / chuyển tầng / đổi chat, và tự thu hồi khi xóa trắng định dạng. Lưu kèm thẻ nhân vật và đi theo khi xuất/nhập mẫu cấu hình
- **Nhiều bộ cấu hình + Xuất/Nhập mẫu**: Chuyển đổi nhiều bộ cấu hình bất cứ lúc nào; mẫu JSON cắm là chạy, tương thích định dạng mẫu cũ
- **Kênh cập nhật gốc**: manifest đã bật `auto_update`, cập nhật tự động/thủ công qua trình quản lý extension của SillyTavern

## Cài đặt

### Cách 1: Cài qua Trình quản lý Extension (Khuyến nghị)

Đẩy thư mục này lên kho Git, sau đó vào SillyTavern → Extensions → Install extension và dán địa chỉ kho để cài đặt.

### Cách 2: Đặt thủ công

Sao chép thư mục `ruby-analyzer` vào đường dẫn:

```
SillyTavern/public/scripts/extensions/third-party/ruby-analyzer
```

Tải lại trang để tự động nạp.

## Kênh API

Mọi lệnh gọi phân tích đều đi qua kênh SillyTavern (khởi tạo bởi dịch vụ frontend và chuyển tiếp ra ngoài qua máy chủ SillyTavern), không có kết nối trực tiếp độc lập nào từ trình duyệt ra ngoài; toàn bộ quá trình chạy bất đồng bộ, không chặn hội thoại.

| Kênh | Luồng | Mô tả |
|---|---|---|
| API chính SillyTavern | `generateRaw` gốc (gọi quiet) | Chỉ mượn kênh chính của SillyTavern để gửi: **bỏ qua chèn lời nhắc của preset** — main prompt, jailbreak, thẻ nhân vật, lịch sử chat đều không vào ngữ cảnh, chỉ gửi tin nhắn phá giới hạn và lời nhắc tác vụ do RUBY tự lắp ráp (cùng cơ chế quiet prompt của SillyTavern); tham số tạo sinh của RUBY được ghi đè vào request qua event hook chính thức `CHAT_COMPLETION_SETTINGS_READY`. Request đi ra cùng nguồn cùng dạng với tạo sinh thông thường |
| Endpoint tùy chỉnh tương thích OpenAI | `ChatCompletionService` gốc (dịch vụ request chính thức ST 1.16) | Dịch vụ gọi chat completion chính thức của SillyTavern dành cho extension: cùng endpoint backend, cùng quy ước lắp payload, cùng bộ phân tích SSE (`EventSourceStream` + `getStreamingReply`). Điền URL đến đoạn phiên bản (như `https://api.deepseek.com/beta`), máy chủ tự nối `/chat/completions`; hỗ trợ tải danh sách model một chạm |

### Tên model: Tự do nhập + Chọn nhanh

Tên model của cả API chính và API đạo diễn độc lập đều có **ô nhập luôn hiển thị, tự do gõ** (trước hay sau khi tải danh sách đều nhập tay được mọi tên model, kể cả model tùy chỉnh của proxy hay dạng có tiền tố như `model:deepseek/chat`). Danh sách thả xuống hiện ra sau khi bấm "Kết nối / Tải model" chỉ để chọn nhanh: chọn là điền lại vào ô nhập và lưu; mục đầu tiên "— Chọn từ danh sách / Tự nhập ở ô nhập —" không đụng giá trị tùy chỉnh đã nhập, và giá trị không nằm trong danh sách vẫn được giữ lại sau khi tải lại. Khi lưu và chạy luôn lấy theo giá trị trong ô nhập.

## Lệnh gạch chéo (Slash Commands)

```
/ruby                    Mở bảng điều khiển
/ruby status             Xem trạng thái engine
/ruby run task=1         Chạy thủ công tác vụ #1
/ruby run startup=true   Chạy thủ công tác vụ mở đầu
/ruby run all=true       Chạy thủ công toàn bộ tác vụ đang bật
/ruby reload             Nạp lại cấu hình (có hiệu lực sau khi đổi gắn kết / bộ cấu hình)
/ruby preset             Liệt kê toàn bộ bộ cấu hình (đánh dấu bộ đang kích hoạt)
/ruby preset <tên|id>    Chuyển bộ cấu hình: ghi ngay activePresetId vào thẻ + khởi động lại engine
                         (Thẻ nhân vật có thể mang nhiều bộ như bản nhẹ/nặng, gọi từ frontend chọn mở đầu qua runSlash)
/ruby cw                 Mở tab Viết thẻ
/ruby cw status          Xem trạng thái phiên viết thẻ
/ruby cw action=start    Bắt đầu phiên viết thẻ (có thể thêm step=Step3 để chỉ định bước bắt đầu)
/ruby cw action=end      Kết thúc phiên viết thẻ (giữ lại bản nháp)
/ruby cw action=compose  Quét ngay danh sách <ruby合成> trong cuộc trò chuyện (gồm tầng hiện tại và lịch sử, giống nút "Tổng hợp thủ công")
/ruby read <từ khóa>     Kênh dữ liệu chỉ đọc cho HTML trong tin nhắn (xem mục "/ruby read")
/ruby write key=<từ khóa> Kênh dữ liệu ghi thẳng cho HTML trong tin nhắn (xem mục "/ruby write") — ghi thẳng vào mục không qua AI phân tích
```

## Giao diện HTML trong tin nhắn (2): /ruby run (Kích hoạt phân tích thủ công)

Khu vực "Chạy phân tích thủ công" trên giao diện người chơi có công tắc **Chỉ phân tích thủ công**: khi bật, bấm nút sẽ đi theo luồng thủ công độc lập (dấu trang riêng `manual:task_N`, không tính vào thống kê lặp của đạo diễn), hoàn toàn không ảnh hưởng hai luồng tự động chu kỳ/đạo diễn; khi tắt sẽ giữ chế độ bổ sung cũ (dùng chung tiến độ đọc với luồng tự động và đẩy dấu trang). Trạng thái công tắc lưu trong tùy chọn UI cục bộ. Lệnh `/ruby run` giữ chế độ bổ sung, không bị ảnh hưởng bởi công tắc.

Khu vực "Chạy phân tích thủ công" trên giao diện người chơi còn có:

- **🎬 Nút Lập lịch đạo diễn**: Cùng lối vào với trang đạo diễn của tác giả, cho đạo diễn lập lại kế hoạch chu kỳ này ngay lập tức (khi đạo diễn chưa bật thì nút bị mờ kèm gợi ý);
- **🧹 Xóa kế hoạch đạo diễn và xếp lại (Công cụ gỡ lỗi, 2.9.1)**: Mục gỡ lỗi màu đỏ tách riêng khỏi nút Lập lịch đạo diễn — hủy bỏ kế hoạch đạo diễn hiện tại (xóa sạch tác vụ chờ kích hoạt và nhật ký đánh thức, đưa lượt đạo diễn lên tầng kế tiếp) và cho đạo diễn lập lại kế hoạch ngay theo chính văn hiện tại; dùng khi đạo diễn bị kẹt, kế hoạch lỗi hoặc tác vụ không chạy, không còn tàn dư kế hoạch cũ làm ảnh hưởng;
- **Công tắc Bỏ qua tầng mới nhất**: Khi tick, mọi thao tác đọc của RUBY (tác vụ/đạo diễn) sẽ không tính phản hồi AI mới nhất (và tin nhắn người chơi mới gửi sau đó) — nếu tầng mới nhất bị cắt cụt hoặc tạo lỗi sẽ không bị tính là đã đọc, để dành đến lần phân tích sau mới đọc, tránh tầng lỗi làm hỏng kết quả phân tích hoặc kẹt dấu trang;
- **⏪ Khôi phục ảnh chụp tầng trước**: Trước mỗi lần ghi kết quả phân tích vào mục đầu ra, tự động chụp lại nội dung hiện tại của mục (= kết quả phân tích lần trước) vào metadata trò chuyện; khi phân tích lỗi ghi đè mất kết quả tốt chỉ cần bấm để hoàn tác một chạm (chỉ khôi phục nội dung, không đụng key/vị trí/trạng thái của mục). Ảnh chụp tách riêng theo từng cuộc trò chuyện, ghi đè một ô duy nhất (tầng ngay trước lần ghi gần nhất).

**Kênh hành động** cho nút HTML: kích hoạt thủ công một hoặc nhiều tác vụ phân tích, `await` cho tới khi phân tích hoàn tất (AI tạo xong + ghi đầu ra vào sổ thế giới trò chuyện) mới trả về — ngay sau đó gọi `/ruby read` là lấy được dữ liệu mới để vẽ lại bảng, người chơi thấy đúng trải nghiệm "bấm nút → thanh trạng thái cập nhật".

### Cú pháp

```
/ruby run task=<spec>[,<spec>...] [json=true]
/ruby run all=true [json=true]
```

| Tham số | Mô tả |
|---|---|
| spec của `task=` | task id (`1`) / tên tác vụ (`NộiTâm_BáiLâm`) / promptKey / outputKey / từ khóa bắt — frontend chỉ cần biết từ khóa mục cũng định vị chính xác; phân tách bằng dấu phẩy để chạy hàng loạt |
| `json=true` | Trả về JSON có cấu trúc; mặc định trả về tóm tắt dạng văn bản |
| `all=true` | Toàn bộ tác vụ đang bật |

### Giao ước trả về (json=true)

```json
{"ok":true,"summary":"NộiTâm_BáiLâm, SinhLý_BáiLâm hoàn tất thực thi (2/2 thành công)","completed":2,"failed":0,
 "tasks":[{"name":"NộiTâm_BáiLâm","ok":true,"outputKey":"NộiTâm_BáiLâm"}]}
```

`tasks[].outputKey` là khóa mục sổ thế giới vừa được cập nhật — frontend gọi lần lượt `/ruby read key=<outputKey> json=true` để làm mới từng thẻ tương ứng. Khi tác vụ lỗi, mục đó có `ok:false` kèm `reason`; khi engine đang bận sẽ trả về chuỗi lỗi (`RUBY error: Đã có tác vụ phân tích đang chạy…`), frontend cần xử lý dự phòng khi parse lỗi.

### Mẫu kết hợp phía HTML (Nút bấm → Phân tích → Làm mới)

```js
async function analyzeAndRefresh(specs, rerender) {
    const out = await runSlash(`/ruby run task=${specs} json=true`);
    let result;
    try { result = JSON.parse(out); } catch { return showError(out); } // chuỗi lỗi khi bận/chưa gắn thẻ
    if (!result.ok) return showError(result.summary);
    for (const t of result.tasks.filter((t) => t.ok && t.outputKey)) {
        await rerender(t.outputKey);   // bên trong gọi /ruby read + tự render
    }
}
// Nút bấm: <button onclick="analyzeAndRefresh('NộiTâm_BáiLâm,SinhLý_BáiLâm', rerenderCard)">Phân tích thủ công</button>
```

Kết hợp với `/ruby read` tạo thành vòng khép kín hoàn chỉnh: `read` (đọc) + `run` (ghi). Vẽ thành thanh trạng thái, từ điển, thanh tiến độ hay gì khác hoàn toàn do frontend quyết định — giao diện không áp đặt định dạng.

## Giao diện dữ liệu HTML trong tin nhắn (2): /ruby write (Kênh ghi thẳng từ frontend)

**Kênh dữ liệu ghi thẳng** dành cho frontend HTML trong tin nhắn: không qua AI phân tích, frontend ghi thẳng toàn bộ nội dung vào mục sổ thế giới (chưa có thì tạo mới). Dùng để ghi ngược trạng thái do frontend tự quản lý — ví dụ kết toán chiến đấu: sau khi frontend tung xúc xắc tính sát thương, ghi đè toàn bộ YAML tình hình địch mới vào mục tương ứng, địch có độ bền về 0 chỉ cần xóa khỏi nội dung là hoàn tất "xóa". Sau khi ghi sẽ phát sự kiện `ruby:chatbooks-changed` (`detail.source:'write'`) lên máy chủ để các bảng đang lắng nghe đọc lại ngay mà không cần polling.

### Cú pháp

```
/ruby write key=<từ khóa> [book=chat|char|<tên sách>] [var=<tên biến>] [content=...] [keys=từ khóa phụ cách bằng dấu phẩy] [comment=...] [constant=true|false] [order=N] [depth=N]
```

> ⚠ **Tham số có tên bắt buộc đặt ở đầu** (quy tắc thứ tự cứng của ST 1.16 giống `/ruby read/run`).

| Tham số | Mặc định | Mô tả |
|---|---|---|
| `key=` | Bắt buộc | Từ khóa mục (khớp chính xác mục đã có; chưa có thì tạo mới) |
| `book=` | chat | `chat` = sổ thế giới trò chuyện (chưa gắn sẽ tạo theo quy tắc đặt tên sách đầu ra của RUBY); `char` = sổ thế giới nhân vật (chính); tên sách bất kỳ = sách đã nhập toàn cục |
| `var=` | Trống | **Khuyến nghị**. Tên biến tạm, đọc nội dung từ biến (hỗ trợ YAML nhiều dòng) — frontend gọi `/setvar key=<tên biến> <nội dung>` trước (hoặc qua API biến), ghi xong engine tự xóa trống biến để tránh tồn dư |
| `content=` | Trống | Cách viết gọn cho nội dung một dòng (nhiều dòng luôn dùng `var=`) |
| `keys=` | Trống | Khi mục đã tồn tại, ghi đè toàn bộ mảng từ khóa (cách nhau bằng dấu phẩy; mục mới dùng trực tiếp) |
| `comment=` | Trống | Tên mục (cập nhật kèm khi ghi) |
| `constant=` | false | Mục tạo mới có bật đèn xanh dương thường trực hay không |
| `order=` / `depth=` | 100 / 4 | Chỉ áp dụng cho mục tạo mới: vị trí @D và độ sâu |

### Giao ước trả về

```json
{"ok":true,"book":"ruby-TênNhânVật·剧情分析","uid":12,"created":false,"key":"ThiếtGiáp_QuânTình"}
```

Khi thất bại trả về chuỗi `write failed: …` (frontend cần dự phòng lỗi parse).

### Chi tiết ngữ nghĩa

- **Cập nhật vs Tạo mới**: Mục đã có → chỉ cập nhật nội dung và các trường trạng thái truyền tường minh (keys/comment/constant), giữ nguyên cấu trúc vị trí/độ sâu/đèn; chưa có → tạo theo mẫu mặc định (@D4, order 100, tắt đệ quy hai chiều, đèn xanh lá, `constant=true` thì đèn xanh dương)
- **Ngữ nghĩa ghi đè toàn phần**: content là thay thế toàn bộ — thao tác tăng giảm như "xóa đơn vị địch" do frontend sửa danh sách trong bộ nhớ rồi ghi đè cả khối, giao diện không chỉnh sửa từng phần trong mục
- **Kênh cơ học thuần**: Giao diện này hoàn toàn độc lập với AI, dấu trang tác vụ và lập lịch chu kỳ, không đẩy tiến độ đọc; khác với `/ruby run` ở chỗ nội dung ghi do frontend tự quyết, không tốn lượt gọi AI phân tích

### Mẫu gọi phía frontend (YAML nhiều dòng)

```js
const yaml = serializeEnemies(state.enemies);          // Frontend tuần tự hóa (địch đã xóa không còn trong danh sách)
await runSlash('/setvar key=_rp_content ' + slashQuote(yaml));   // Truyền qua biến tạm
const out = await runSlash('/ruby write key=ThiếtGiáp_QuânTình var=_rp_content');
const res = JSON.parse(out);                            // {ok, book, uid, created}
// Sự kiện ruby:chatbooks-changed đã được phát — bên lắng nghe sẽ tự động /ruby read để đọc lại; tại đây cũng có thể chủ động đọc lại
```

## Giao diện dữ liệu HTML trong tin nhắn: /ruby read

**Kênh dữ liệu chỉ đọc** dành cho frontend HTML trong tin nhắn (khối ``` → kênh iframe, có thể gọi trình chạy lệnh slash của máy chủ). Nhờ đó HTML có thể đọc mọi nội dung RUBY ghi vào sổ thế giới (đầu ra phân tích, bản ghi viết thẻ, mục thiết lập) để tự nhận diện đặc trưng và vẽ giao diện — vẽ kiểu gì hoàn toàn do frontend quyết định, giao diện không áp đặt định dạng nào.

### Cú pháp

```
/ruby read <từ khóa> [key=như trên] [json=true] [all=true] [book=chat|char] [raw=true]
```

| Tham số | Mặc định | Mô tả |
|---|---|---|
| `<từ khóa>` / `key=` | Trống | Từ tìm kiếm. Ưu tiên khớp chính xác (tách từng mục trong mảng từ khóa theo dấu phẩy để đối chiếu); không khớp chính xác thì khớp mờ kiểu chứa, ưu tiên mục chứa trọn từ (`An` lấy `Nội tâm An` trước `Nội tâm Anh Thư`) |
| `json=true` | Tắt | Trả về bản ghi JSON có cấu trúc; mặc định trả về content dạng văn bản thuần |
| `all=true` | Tắt | Trả về tất cả mục khớp (mảng JSON); không có từ khóa + all = xuất cả cuốn sách (gồm cả mục disabled) |
| `book=chat` | chat | `chat` = sổ thế giới trò chuyện (nơi chứa đầu ra phân tích RUBY); `char` = sổ thế giới nhân vật (chính) (nơi chứa thiết lập/mục tham khảo); **tên sách bất kỳ** = sổ thế giới đã nhập toàn cục (không cần gắn kết, sách không tồn tại thì trả rỗng) |
| `raw=true` | Tắt | Giữ nguyên văn các macro như `{{user}}`; mặc định trả về content sau khi thay thế macro |

### Giao ước trả về (json=true)

Một mục: `{"uid":12,"book":"ruby-TênNhânVật·剧情分析","keys":["NộiTâm_BáiLâm","BáiLâm"],"comment":"…","content":"…","disabled":false,"constant":false}`
Toàn bộ (all=true): mảng cùng cấu trúc; không khớp: `[]` (JSON hợp lệ); lỗi thực thi: chuỗi `read failed: …` (frontend cần dự phòng lỗi parse).

### Đặc điểm

- **Không tác dụng phụ**: Chỉ đọc thuần. Không tạo sách, không ghi mục, không đổi trạng thái; `loadWorldInfo` phân giải uid thật, không bật toastr của máy chủ
- **Dò tìm khi chưa gắn sách**: Khi cuộc trò chuyện chưa gắn sách, tự dò sách đã tồn tại theo quy tắc đặt tên sách đầu ra RUBY (`ruby-<TênNhânVật>·剧情分析`), không thấy thì trả rỗng
- **Đọc được mục disabled**: Các mục bị tắt vẫn trả về bình thường (đánh dấu trường `disabled`), lấy được cả bản ghi viết thẻ lẫn phân tích lịch sử

### Mẫu gọi phía HTML (dùng chung cho mọi frontend)

```js
async function runSlash(command) {
    if (typeof STscript === 'function') return String((await STscript(command))?.pipe ?? '');
    if (typeof executeSlashCommands === 'function') return String((await executeSlashCommands(command))?.pipe ?? '');
    if (typeof triggerSlash === 'function') return String((await triggerSlash(command))?.pipe ?? '');
    throw new Error('Máy chủ không cung cấp giao diện chạy lệnh slash');
}
// Ví dụ: lấy phân tích nội tâm (JSON), tự nhận diện trường và render
const raw = await runSlash('/ruby read key="NộiTâm_BáiLâm" json=true');
const rec = JSON.parse(raw);           // Khi lỗi raw là chuỗi thông báo — cần try/catch trước
const fields = parseMyYaml(rec.content); // Cách parse do frontend tự định nghĩa (bắt lỏng các dòng "k: v" là đủ)
renderMyOwn(rec, fields);              // Render thế nào, nhận diện đặc trưng gì hoàn toàn do frontend quyết định
```

Cách kích hoạt theo thông lệ dự án: regex trong thẻ bắt đúng chuỗi đánh dấu (ví dụ `【Bảng trạng thái】`, placement `[1,2]` = đầu vào người dùng + đầu ra AI, markdownOnly) thay bằng tệp HTML của bạn (đầu cuối có khối ```, script bên trong chạy qua kênh iframe).

### Đẩy thông báo khi ghi xong (RUBY → Frontend)

RUBY không chỉ chờ frontend chủ động kéo — **sau khi mỗi kết quả phân tích được ghi vào mục đầu ra, nó sẽ phát sự kiện `ruby:chatbooks-changed` lên window của máy chủ** (áp dụng cho cả chạy thủ công, chu kỳ tự động và `/ruby run` từ frontend vì tất cả đều đi qua cùng một đường ống):

| Thời điểm | detail |
|---|---|
| Ngay sau khi ghi xong mỗi kết quả | `{ key: 'NộiTâm_BáiLâm', keys: ['NộiTâm_BáiLâm'], taskName: 'NộiTâm_BáiLâm' }` |
| Kết thúc lô (chạy xong cả đợt tác vụ) | `{ keys: ['NộiTâm_BáiLâm', 'SinhLý_BáiLâm'] }` |
| Ngay sau khi `/ruby write` ghi xong | `{ key, keys: [key], source: 'write', book, uid, created }` |

Mẫu tiếp nhận cho thanh trạng thái (giống triển khai thanh trạng thái của dự án này):

```js
function onRubyUpdate(ev) {
    // Tùy chọn: lọc theo detail.keys — chỉ quan tâm các key mình đọc, bỏ qua các lần ghi không liên quan
    if (ev?.detail?.keys && !ev.detail.keys.some(k => MY_KEYS.includes(k))) return;
    refreshMyPanel();   // Gọi lại /ruby read + render (đối chiếu chữ ký nội dung, không đổi thì không vẽ lại để tránh nháy)
}
try {
    if (window.parent && window.parent !== window) {
        window.parent.addEventListener('ruby:chatbooks-changed', onRubyUpdate);  // iframe cùng nguồn nhận trực tiếp
    }
} catch (e) { /* Môi trường cách ly khác nguồn không nhận được sự kiện */ }
setInterval(refreshMyPanel, 30000);  // Polling dự phòng: bù các sự kiện bị lỡ khi tin nhắn render muộn hơn lúc ghi
```

Bộ ba không thể thiếu: đăng ký sự kiện để "làm mới ngay khi ghi xong", polling để "bù sót khi render muộn hơn lúc ghi", đối chiếu chữ ký để "chống nháy". Thanh trạng thái bản cũ (chỉ polling, không nghe sự kiện) vẫn tương thích nguyên vẹn mà không cần sửa — sự kiện không gây tác dụng phụ cho frontend không biết đến nó.

## Chế độ viết thẻ (Tab thứ tư ✍️)

Tích hợp quy trình viết thẻ của "Bộ phân tích đa năng / Mục RUBY" vào plugin, **đi qua kênh gốc của SillyTavern**: tác giả dùng preset và API của riêng mình để trò chuyện với Ruby, RUBY chỉ lắng nghe chứ không gửi tin nhắn thay.

- **Bắt đầu phiên**: Tại cuộc trò chuyện bất kỳ bấm "Bắt đầu phiên viết thẻ", RUBY sẽ chèn thiết lập nhân vật Ruby + quy tắc các bước (độ sâu 0, thứ tự 999 nhấn mạnh thường trực) và chỉ dẫn bước hiện tại (kèm mục mô tả bước tùy chọn) vào sổ thế giới đính kèm trò chuyện
- **Chuyển bước**: RUBY không tự chuyển khi một bước vừa xong. Bấm thẻ bước trên bảng để nhảy tới/lùi lại, hoặc nói với Ruby là muốn sang bước khác — khi phản hồi có dấu `<ruby切换/>` (có thể kèm `步骤="Step5"`) RUBY mới chuyển
- **Kiểm tra dấu ghi nghiêm ngặt**: Chỉ nội dung nằm trong cặp dấu `<ruby新条目>` / `<ruby更新条目>` kèm khối yaml đầy đủ mới được lưu; dấu hoặc khối thiếu đóng thì báo lỗi và không lưu tầng đó. Mỗi tầng tối đa 3 bản ghi, riêng Step7 chỉ 1. Đoạn thảo luận thường không bị ghi nhầm
- **Tự động dọn dư thừa**: Khi chuyển bước, chỉ dẫn của bước cũ được tắt; tàn dư bản cũ (Step6.5, Step8, bản nháp v1) bị xóa. Bản ghi đã lưu không bị đụng tới
- **Tổng hợp thẻ nhân vật (🏁)**: Hoàn tất các bước thì vào bước này, Ruby đối chiếu danh sách với bạn rồi xuất `<ruby合成>`; RUBY bật hộp hỏi có tổng hợp ngay không. Xác nhận thì sổ thế giới trò chuyện được sắp thành các mục sạch, bộ cấu hình phân tích được sinh tự động, thẻ v3 JSON được tải xuống và phiên kết thúc
- **Ghi bản ghi vào 《ruby写卡初稿》**: Mọi bản ghi mặc định đặt trước nhân vật, thứ tự theo bước (StepW 10, Step0 11, Step1 12, StepL 13, Step2 14, Step4 15, Step6 40, Step5 50, Step3 105); Step6 là đèn xanh dương thường trực, Step7 (lời nhắc phân tích, thứ tự 200) lưu ở trạng thái **tắt**. Từ khóa gồm mã bản ghi và tên nhân vật/tác vụ trích từ yaml. Vị trí cuối cùng do danh sách tổng hợp quyết định
- **Bong bóng hướng dẫn bước**: Khi chuyển bước sẽ bật hướng dẫn tương ứng cạnh bóng nổi (tắt được, tự thu gọn sau 60 giây), cũng có thể tắt chèn trong tùy chọn
- **Ghi nhớ tiến độ**: Tiến độ các bước lưu trong metadata trò chuyện, mở lại chat tự động khôi phục; đổi chat không lẫn nhau
- **Tự quét bù danh sách tổng hợp lịch sử**: Danh sách tổng hợp không chỉ có hiệu lực ở "phản hồi mới" — khi bắt đầu phiên hoặc mở lại chat khôi phục tiến độ, tự động quét lịch sử chat tìm các danh sách `<ruby合成>` chưa xử lý, thấy là bật hộp hỏi có tải ngay không (tầng đã chọn "Sửa thêm" sẽ không làm phiền lại, tầng tổng hợp lỗi có thể thử lại); cũng có thể kích hoạt thủ công bất cứ lúc nào bằng `/ruby cw action=compose`
- **Bước đặc biệt: Tổng hợp thẻ nhân vật - Sổ thế giới chính / Sổ thế giới trò chuyện (Chỉ vào thủ công)**: Đã có sẵn một sổ thế giới và chỉ muốn Ruby đọc hiểu nó rồi xây dựng lại? Bấm thủ công ở mục "Bước đặc biệt" trong bảng viết thẻ — RUBY dùng code kiểm kê toàn bộ mục của sổ thế giới tương ứng (uid, tên mục, từ khóa, từ khóa phụ, vị trí, độ sâu, thứ tự, đèn, chọn lọc, xác suất kích hoạt, độ dài nội dung và xem trước) rồi ghi vào mục kiến thức thường trực 【Hiện trạng sổ thế giới】; Ruby lấy đây làm nguồn duy nhất để báo cáo kiểm kê, thảo luận chiến lược tổng hợp, sau đó xuất danh sách tổng hợp có tham chiếu mục sẵn có — `{"书": "主世界书", "uid": 5}` hoặc `"主世界书:5"` / `"聊天世界书:12"`, **cũng hỗ trợ tên sách bất kỳ** (`{"书": "Tên sách đã nhập", "uid": N}` hoặc `"Tên sách:N"`, sách nhập toàn cục không cần gắn chat/nhân vật), các trường mục (tên mục/từ khóa/vị trí/thứ tự/độ sâu/đèn/từ khóa phụ/bật) bỏ trống = giữ nguyên hiện trạng, điền vào = ghi đè vào thẻ; có thể tra uid thực tế bằng `/ruby read all=true json=true book=TênSách`; tham chiếu mã bản ghi và tham chiếu uid dùng chung được, "nguồn mô tả nhân vật / nguồn lời mở đầu" cũng hỗ trợ. Sổ thế giới chính chỉ đọc không sửa, mục tham chiếu của sổ thế giới trò chuyện được sắp lại theo trường ghi đè; bấm lại thẻ bước là làm mới kiểm kê (uid tính theo lần kiểm kê mới nhất); các mục quy trình RUBY (quy tắc/lộ trình...) tự gắn nhãn cấm tham chiếu; dấu chuyển bước không thể vào bước đặc biệt (tránh AI tự ý nhảy vào)
- **Nút Tổng hợp thủ công**: Bảng điều khiển viết thẻ "📦 Tổng hợp thủ công" — kiểm tra ngay danh sách `<ruby合成>` ở tầng hiện tại (và lịch sử chat), thấy là bật hộp xác nhận tải xuống; kết hợp với bước đặc biệt để chạy trọn quy trình "Sổ thế giới có sẵn → Kiểm kê → Danh sách → Xuất thẻ một chạm"
- **Kết thúc phiên**: Bản nháp được giữ lại trong 《ruby写卡初稿》 để mở xem bất cứ lúc nào; "Kết thúc và xóa sạch" sẽ xóa toàn bộ mục viết thẻ do RUBY tạo
- Dữ liệu viết thẻ được tạo bởi `tools/build-cardwriter-data.mjs` từ thư mục nguồn "RUBY条目". **Bản tiếng Việt: không chạy lại script này** (cả `tools/build-agent-knowledge.mjs`), vì chúng sinh nội dung tiếng Trung và ghi đè bản dịch; muốn sửa thì sửa thẳng tệp trong `src/`

## Phân tầng cấu hình (Mô hình lấy thẻ làm trung tâm)

Cấu hình tác vụ của RUBY **chỉ tồn tại theo thẻ nhân vật**, lưu trong trường `data.extensions.RubyAnalyzer` của JSON thẻ nhân vật:

- Sau khi mở thẻ nhân vật, nhập mẫu, tạo mới hoặc sửa tác vụ sẽ **tự động ghi vào thẻ nhân vật hiện tại** (lưu lần đầu là tự động gắn kết)
- Engine chỉ chạy cấu hình của **thẻ nhân vật đã gắn kết**; khi chưa gắn sẽ ở trạng thái chờ và nhắc gắn kết trên bảng chính / trang gắn kết
- Khi chưa mở thẻ nhân vật, cấu hình tạm lưu trong `extensionSettings.RubyAnalyzer.global` (tầng toàn cục cục bộ, không xuất theo thẻ), bảng sẽ nhắc mở thẻ nhân vật
- Gắn kết cục bộ bản cũ (`characterConfigs`) được tự động đọc tương thích và di chuyển vào thẻ nhân vật khi lưu thay đổi
- Thông tin xác thực API (`api`) và tùy chọn giao diện (`ui`) luôn chỉ lưu cục bộ trong settings.json, tuyệt đối không đi vào thẻ nhân vật

## Cấu trúc dự án

```
ruby-analyzer/
├── manifest.json      Manifest extension (đã bật auto_update)
├── index.js           Điểm vào: khởi tạo, đăng ký lệnh /ruby
├── style.css          Kiểu dáng bóng nổi + bảng điều khiển
└── src/
    ├── env.js         Truy cập môi trường, trình chạy STscript, nhật ký
    ├── config.js      Schema cấu hình, tầng lưu trữ (toàn cục/gắn nhân vật), cài đặt API
    ├── scheduler.js   Hàm thuần chu kỳ (tính vị trí, gom tác vụ, quét từ khóa)
    ├── text-match.js  So khớp từ khóa và tên: chữ Latinh khớp trọn từ (`ôm` không trúng `hôm nay`, `An` không trúng `Anh`), chữ Hán khớp chuỗi con
    ├── sanitizer.js   Bộ kiểm duyệt ngoài (lọc cơ học sáo ngữ điều kiện cứng của kho ràng buộc, trúng thay rỗng)
    ├── sanitizer-vi.js Luật sáo ngữ tiếng Việt của bộ kiểm duyệt ngoài (xóa, hạ mức hoặc bỏ vế câu)
    ├── reader.js      Phân loại tin nhắn, đọc tăng tiến, quản lý dấu trang
    ├── worldbook.js   Đọc ghi sổ thế giới (STscript gốc + loadWorldInfo/saveWorldInfo)
    ├── jailbreak.js   Lắp ráp tin nhắn phá giới hạn (system/assistant/user + vị trí chèn)
    ├── ai.js          Tầng gọi AI (generateRaw / proxy backend + SSE streaming)
    ├── engine.js      Điều phối sự kiện, vòng chạy bù, đường ống phân tích
    ├── cardwriter.js  Engine chế độ viết thẻ (chèn bước/bắt dấu ghi/lưu bản ghi/chuyển bước/tổng hợp thẻ)
    ├── cardwriter-data.js  Dữ liệu bước viết thẻ (quy tắc/nhân vật/phụ lục/chỉ dẫn tích hợp, tạo bởi script tools)
    ├── archive.js     Trình xem "Hồ sơ phân tích" trên giao diện người chơi + hộp thoại quản lý sách thống nhất
    ├── unified-book.js Engine chuyển nóng một sách cho sổ thế giới trò chuyện thống nhất (chuyển từ script gốc)
    ├── orb.js         Bóng nổi kéo thả (ảnh đại diện + huy hiệu trạng thái + bong bóng bước viết thẻ)
    ├── orb-avatar.js  Tài nguyên ảnh đại diện bóng nổi (nhúng data URI, không gọi request ngoài)
    ├── settings.js    Ngăn kéo cài đặt extension của SillyTavern (công tắc bóng nổi)
    ├── director.js    Chế độ đạo diễn (lời nhắc lập lịch, phân tích và kiểm tra lịch trình)
    ├── agent-*.js     Agent viết thẻ (bảng điều khiển, vòng chạy, công cụ, kho kiến thức)
    ├── scripts/       Script thẻ tích hợp (Đấu tình đa dụng)
    └── panel.js       Bảng cấu hình (4 giao diện Người chơi / Script / Tác giả / Viết thẻ)
```

## Khác biệt so với bản cũ (bản nhúng trong plugin máy chủ)

- Cơ chế kích hoạt chuyển từ callback của plugin máy chủ sang sự kiện gốc của SillyTavern, hành vi tương đương và ổn định hơn
- Lệnh gọi API chuyển sang `generateRaw` (API chính) hoặc proxy backend SillyTavern (endpoint tùy chỉnh), lời nhắc lớn không còn đi qua trình phân tích dòng lệnh
- Không còn tích hợp tóm tắt cốt truyện của plugin máy chủ; nếu cần tham khảo bối cảnh lịch sử, chỉ cần thêm mục tóm tắt vào kho tham khảo
- Cập nhật ngầm chuyển sang kênh cập nhật chính thức của trình quản lý extension SillyTavern
- Lưu trữ cấu hình chuyển từ hệ thống tác vụ của máy chủ sang cấu trúc hai tầng độc lập (gắn nhân vật / toàn cục); mẫu JSON xuất từ bản cũ nhập trực tiếp được

## Mẫu cấu hình (Cắm là chạy)

Trang nhập tương thích cả ba thế hệ định dạng mẫu, JSON xuất từ bản cũ nhập trực tiếp được:

| Nguồn | Đặc điểm nhận diện | Hành vi nhập |
|---|---|---|
| Plugin bản v3 | `_meta.version: 3.0.0`, mảng presets chứa `cyclePositions`/`keywordScan`/`characters` | Bảo toàn đầy đủ toàn bộ trường hai chiều |
| Bản cũ v2.x (nhiều bộ) | `_meta.type: RUBY_ANALYZER_PRESET` + mảng `presets`, tác vụ chỉ có `triggerFloor` | Nhập riêng từng bộ; `triggerFloor` tự đổi sang vị trí chu kỳ; `startupTask.triggerFloors` đổi đồng bộ; nhập kèm `gen`/`jailbreak`/thẻ |
| Bản cũ v1.x (một bộ) | Không có `presets`, tầng trên cùng có `tasks`/`referencePool`/`startupTask` | Đóng gói thành một bộ tên "Bộ đã nhập" để nhập |

Trước khi nhập sẽ hiển thị phiên bản nguồn cùng số lượng bộ/tác vụ và yêu cầu xác nhận; sau khi nhập dùng `/ruby reload` để có hiệu lực. Tương thích ngược: mẫu xuất từ plugin này cũng nhập được vào bản cũ (tác vụ nhiều vị trí sẽ rút về vị trí đầu tiên).

## Lưu ý bảo mật

- API key chỉ lưu trong cài đặt extension tại `settings.json`, mẫu xuất, thẻ nhân vật và sổ thế giới đều không chứa key
- Gắn kết thẻ nhân vật chỉ ghi dữ liệu cấu hình tác vụ (bộ cấu hình/tác vụ/kho tham khảo/phá giới hạn/tham số tạo sinh) vào `data.extensions.RubyAnalyzer`, không chứa thông tin xác thực API
- Toàn bộ request gửi qua dịch vụ request chính thức của SillyTavern và chuyển tiếp qua máy chủ SillyTavern, request đi ra đồng dạng với tạo sinh thông thường của SillyTavern (không có dấu vết client riêng); phía trình duyệt không gọi trực tiếp nhà cung cấp model
- Ô nhập key trên bảng có kiểu password, không hiển thị dạng văn bản rõ trên giao diện
