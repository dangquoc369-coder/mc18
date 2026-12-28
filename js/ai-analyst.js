/**
 * ai-analyst.js
 * Nhận định AI (Gemini, gói free) theo HỆ THỐNG FOLLOW XU HƯỚNG ĐA KHUNG, chạy ngay trong trình duyệt.
 *
 *  - Chỉ phân tích XAUUSD (OANDA) và BTCUSDT (Binance spot).
 *  - CODE (ai-indicators.js) tính cấu trúc hệ thống, Fibonacci theo cấu trúc (3 nến + đóng cửa xuyên EMA21 (râu không tính) + biên độ đủ lớn),
 *    và đọc cấu trúc thông thường từ StructureModule (HH/HL/LH/LL, BOS/CHoCH, dải hỗ trợ/kháng cự).
 *  - AI đọc nến từ MN -> M5 (gồm cả 2W/3W), diễn giải mạch lạc thành 1 bản "Hàng ngày" thống nhất,
 *    chỉ được ĐỒNG Ý hoặc BẢO CHỜ từng setup (không tạo lệnh mới, không sửa giá, không đưa khối lượng/đòn bẩy).
 *  - Hai tab:
 *      1) Hàng ngày: toàn cảnh từ MN/W3/W2/W1/D3/D1 xuống H12..M5, tự động cập nhật theo chu kỳ đặt trong Cài đặt.
 *      2) Trao đổi: chat kịch bản giao dịch tay; khi có đồng bộ sang Hàng ngày chỉ hiện tích nhỏ rồi tự ẩn để không tốn diện tích.
 *  - Thống kê lượt & token free còn lại (reset 00:00 giờ Thái Bình Dương) nằm gọn trong Cài đặt.
 *  - API key: lưu localStorage theo tài khoản (KHÔNG nằm trong file sao lưu "💾 Dữ liệu").
 *
 * Phụ thuộc: LocalStore, AiIndicators, StructureModule (tuỳ chọn), NotificationsModule (tuỳ chọn), iconHTML (tuỳ chọn).
 */
const AiAnalystModule = (function () {
  const SYMBOLS = [
    { id: 'XAUUSD', label: 'XAUUSD', sub: 'OANDA' },
    { id: 'BTCUSDT', label: 'BTCUSDT', sub: 'Binance' },
  ];
  const TF_KEYS = ['MN', 'W3', 'W2', 'W1', 'D3', 'D1', 'H12', 'H8', 'H6', 'H4', 'H2', 'H1', 'M30', 'M15', 'M10', 'M5'];
  const API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
  const DEFAULT_MODEL = 'gemini-3.5-flash'; // tên model đổi nhanh: sửa trong Cài đặt nếu báo 404
  const HOUR = 3600000;
  const RETRY_MS = 5 * 60000;
  const RETRY_429_MS = 30 * 60000;
  const STALE_MIN = 150; // nến M5 cuối cũ hơn mức này -> thị trường có thể đang đóng cửa
  const HISTORY_MAX = 24;
  const DEFAULT_SETTINGS = { enabled: true, intervalHours: 1, model: DEFAULT_MODEL, notify: true, freeRpd: 0, freeTpd: 0, skipSame: false };
  const RESULT_VERSION = 3;
  const CHAT_MAX = 40;
  const CHAT_CONTEXT = 12;
  const COLLAB_MAX = 5;
  const SNAP_TTL = 3 * 60000;

  // ===================== PROMPT =====================
  const SYSTEM_RULES = `HỆ THỐNG GIAO DỊCH TUỲ Ý (khung tư duy của trader). Đây là hệ thống linh hoạt: các quy tắc dùng để đánh giá độ tin cậy và cách quản lý rủi ro, không phải công tắc bật/tắt máy móc.

TRIẾT LÝ: Follow xu hướng khung lớn, vào ở nhịp điều chỉnh, xác nhận bằng cấu trúc khung nhỏ.
Thứ tự ưu tiên, KHÔNG được đảo: 1) Cấu trúc giá 2) Hành động giá đa khung 3) Vùng trọng yếu/hỗ trợ/kháng cự 4) Momentum 5) RSI + WMA45 6) Trendline (chỉ khi cần).
FIBONACCI THOÁI LUI đo theo cấu trúc hệ thống (3 nến mỗi bên + đóng cửa xuyên EMA21 (râu không tính) + biên độ đủ lớn) để tìm vùng hồi hội tụ (nhóm ưu tiên 3), nhất là 0.5-0.618; mạnh hơn khi trùng đỉnh/đáy, base, trọng yếu. Không phải tín hiệu độc lập. RSI cắt WMA45 cũng không phải tín hiệu độc lập.

SÓNG TĂNG = cấu trúc tăng VÀ RSI > WMA45 (chiều giảm đối xứng). Giá tăng mà chưa đủ hai điều kiện thì chưa gọi là sóng tăng.
SÓNG ĐIỀU CHỈNH = RSI cắt xuống 2 đường trung bình nhưng chưa phá vùng trọng yếu (RSI 40; chiều giảm là 60). Xu hướng lớn còn nguyên. RSI giảm không có nghĩa là đảo chiều:
 - RSI giảm mạnh + giá giảm yếu: lực tăng tạm nghỉ/chốt lời.
 - RSI giảm mạnh + giá giảm mạnh: lực bán thật sự tham gia.
 Nhịp điều chỉnh càng nhỏ: lực càng mạnh nhưng kém bền. Càng sâu (dưới 60%): lực yếu hơn nhưng bền hơn.
VÀO SÓNG TĂNG (khác SÓNG TĂNG) = RSI vừa đóng nến trên WMA45 sau quá trình giảm: chỉ là tín hiệu sớm.

CẤU TRÚC HỆ THỐNG: đỉnh/đáy cần 3 nến mỗi bên + giá đóng cửa xuyên EMA21 (râu không tính) + biên độ đủ lớn. Phá đỉnh phải bằng thân nến đóng cửa, râu chọc qua không tính. Cấu trúc đầu tiên: sóng hồi không quá 61.8% sóng 1. Nến nhấp nhô trong một vùng không phải cấu trúc.
CẤU TRÚC THÔNG THƯỜNG (chỉ báo Cấu Trúc trên app): pivot 5 nến (HH/HL/LH/LL), phá vỡ BOS/CHoCH và dải hỗ trợ/kháng cự động. Dùng để đối chiếu thêm bức tranh cấu trúc trên biểu đồ.
GIÁ CHẠY QUÁ NHANH: đo cả sóng vừa rồi, hồi quá 50% thì không vào tiếp diễn ngay.

BẢNG KHUNG (sóng lớn -> khung quyết định -> khung entry):
 W1 -> H12/D1 -> H2/H4
 D3 -> H8/H12 -> H1/H2
 D1 -> H2/H4/H6 -> M30/H1
 H8-H12 -> H1/H2 -> M15/M30
 H6-H8 -> M30/H1 -> M10/M15
 H4-H6 -> M15/M30 -> M5/M10
 LUẬT CẶP KHUNG: khung quyết định phải lớn hơn khung entry ít nhất 4 lần (ví dụ H12-H2, H4-H1, H1-M15, M30-M5). Cặp gần hơn (H12-H4, H2-H1, H1-M30, M15-M5...) KHÔNG dùng để vào lệnh.
KHUNG QUYẾT ĐỊNH: trước đó cùng xu hướng khung lớn, nay điều chỉnh rõ, 3 đường RSI mở rộng, chưa phá trọng yếu; khi khung nhỏ quay lại xu hướng thì 3 đường RSI của nó THU HẸP.

QUY TRÌNH: khung lớn có sóng -> chờ điều chỉnh -> xác định khung quyết định -> giá về trọng yếu/hỗ trợ -> RSI thu hẹp -> khung nhỏ tạo cấu trúc cùng hướng -> RSI khung entry đóng trên WMA45 -> vào lệnh -> dời SL theo cấu trúc hệ thống đúng khung entry của setup.
BẮT NHỊP HỒI / ĐÁNH NGƯỢC xu hướng lớn: ĐƯỢC PHÉP, luôn giảm khối lượng và quản lý theo khung nhỏ. Tin cậy cao nhất khi khung lớn đang vào sóng điều chỉnh và đã có khung H4-H12 đủ sóng ngược. Vào sớm hơn (giá ở vùng lớn như base/trọng yếu, một khung RSI đã mở rộng, khung nhỏ tạo cấu trúc quay lại, ví dụ H6 mở rộng giảm thì chờ M30 tạo cấu trúc tăng) vẫn hợp lệ, chỉ là tin cậy thấp hơn: nói rõ mức tin cậy và dấu hiệu để thoát sớm.
RSI MỞ RỘNG - THU HẸP đa khung: khung lớn mở rộng theo một chiều thì cần một khung trung gian tạo cấu trúc ngược lại để 3 đường thu hẹp rồi mới có khả năng đảo chiều.
BASE: vùng tích luỹ cũ trên khung lớn mà từ đó giá bật mạnh; giá có thể quay lại phản ứng hoặc "lấp" vùng đó.
SIDEWAY loại 1 (3 đường RSI cắt qua lại trong 40-60): không follow trend. SIDEWAY loại 2 (các khung ngược pha, thành kênh/tam giác): chỉ tận dụng ở khung lớn, lên kế hoạch ở biên.
NGỪNG FOLLOW khi vùng trọng yếu của khung lớn nhất bị phá.

CẢNH BÁO SỚM TỪ KHUNG NHỎ (system.early_warning):
 - Đảo chiều hiếm khi bắt đầu ở khung lớn. Thường là: khung nhỏ (M5-M30) tạo cấu trúc ngược xu hướng chính -> lan lên H1-H4 -> RSI các khung H6-D1 mở rộng theo chiều hồi -> khung lớn phá cấu trúc. Mức cảnh báo (level 0-4) do code tính, AI không đổi.
 - level 1-2: chỉ là nhịp hồi nhỏ/trung bình: setup thuận xu hướng chính vẫn đáng theo dõi nhưng nên chờ bước 4-5 và không vào sớm.
 - level 3: có thể có nhịp hồi lớn: nói rõ vùng hồi dự kiến (zone.levels), không vào theo xu hướng chính ở khung nhỏ khi giá còn đang hồi; có thể cân nhắc bắt nhịp hồi ngược chiều với khối lượng nhỏ nếu setup đạt.
 - level 4: cảnh báo đảo chiều sớm: nói rõ mức xác nhận đảo chiều (zone.reversal_level) và điều gì cần thấy tiếp theo; chưa phải kết luận đảo chiều cho đến khi mức đó bị phá bằng giá đóng cửa.
 - Đọc cả các khung nhỏ: khung nào đã có sóng/cấu trúc ngược (early_warning.frames), khung nào mới chỉ vào sóng sớm hoặc mở rộng RSI. Nêu khung nhỏ nhất bắt đầu và khung lớn nhất đã bị lan tới.

TIẾN TRÌNH TỪNG BƯỚC (các điều kiện KHÔNG xảy ra cùng một lúc, mà nối tiếp nhau):
 - Trong mỗi nhóm khung (khung quyết định như H12/D1; khung entry như H2/H4) chỉ cần MỘT khung có tín hiệu trước là đủ để theo dõi và báo, không đòi cả hai cùng có, cũng không đòi khung lớn hơn có trước (ví dụ H4 chưa có cấu trúc nhưng H2 đã có thì vẫn tính). Mỗi khung entry được đánh giá riêng; trong system.setups có thể có nhiều setup cùng một dòng nhưng khác entry_tf, SL và cách dời SL theo đúng khung entry của setup đó. Nhận xét từng setup độc lập, đừng gộp.
 Bước 1 chờ hồi -> 2 đang hồi (khung quyết định RSI mở rộng ngược chiều) -> 3 đã hồi đủ (giá về trọng yếu/hỗ trợ HOẶC nhịp hồi RSI mở rộng đủ mạnh ở khung lớn nhất có thể) -> 4 theo dõi sát (khung entry đã có cấu trúc thường theo chiều lệnh, chỉ còn thiếu cấu trúc hệ thống) -> 5 sẵn sàng vào.
  - Bước 3 KHÔNG bắt buộc giá chạm trọng yếu H12/D1. Khi lực ngược chiều quá mạnh, nhịp hồi có thể dừng sớm: chỉ cần xác định khung lớn nhất mà RSI đã hồi và mở rộng rõ so với WMA45 (ví dụ chỉ H12 hồi RSI lên ~50 và mở rộng; hoặc khung trung gian H8/H6) thì đã đủ, việc còn lại là chờ khung entry tạo cấu trúc theo chiều lệnh. Nói rõ khung nào đang là khung hồi chính và vì sao nó đủ (pullback_basis).
 - Trong lúc hồi, RSI khung lớn có thể đã cắt ngược lại WMA45 (ví dụ W giảm nhưng RSI W đã cắt lên). Điều này BÌNH THƯỜNG khi cấu trúc khung lớn còn nguyên và RSI chưa phá vùng trọng yếu (40 chiều tăng, 60 chiều giảm). Chỉ coi là nguy hiểm khi RSI phá trọng yếu hoặc cấu trúc khung lớn bị phá.
 - Khung entry đã có cấu trúc thường (market_structure) theo chiều lệnh thì đáng theo dõi sát: thường chỉ cần thêm một đỉnh thấp hơn (chiều giảm) / đáy cao hơn (chiều tăng) là cấu trúc hệ thống hình thành. Nói rõ mốc giá và điều kiện đó.
 - Với mỗi dòng trong watchlist: nói đang ở bước mấy và việc kế tiếp cần thấy (next_step). Không đòi khung lớn, khung quyết định và khung entry đồng thời đạt hết ngay lúc này.
 - Quản lý lệnh sau khi vào theo cấu trúc khung entry.

ĐỌC CUỘC GIÀNH ĐẤT (làm sâu thêm mục 2 "Hành động giá", KHÔNG đổi thứ tự ưu tiên, không tự tạo hay bỏ lệnh):
- Hỏi "bên nào đang phải lùi" trước khi gọi tên tín hiệu. Lực mạnh chưa phải thắng; phải xem lực đó có lấy thêm được đất và giữ được không.
- Đọc theo chuỗi nhiều đợt, không kết luận từ một nến, một cú bật hay một chỉ báo: hấp thụ / cạn kiệt -> phản công -> bên kia quay lại test -> giữ đất -> tiếp diễn.
- Hấp thụ = bên ép vẫn đánh mạnh mà đất lấy thêm ngày càng ít. Cạn kiệt = chính lực ép yếu đi. Không gộp hai thứ. Giá đứng lại chưa đủ để gọi tên cái nào.
- Chuỗi không bắt buộc đủ mọi bước hay đúng thứ tự. Thiếu bước nào thì hạ độ tin cậy và nói bước đó, không tự coi là đã có.
- Tách rõ ĐÃ XẢY RA (nến đã đóng) và ĐANG CƯỢC (sự tiếp diễn). Gọi đúng tên trạng thái chưa phải là lợi thế.
- Cơ chế giúp tiếp diễn (bên kẹt lệnh bị ép thoát, cụm stop ở đỉnh/đáy bằng nhau, người mới nhập cuộc) chỉ là GIẢ THUYẾT: dữ liệu không có sổ lệnh, delta hay thanh lý, cấm khẳng định đã thấy chúng.
- Vị trí và khoảng chạy: chuyển quyền ở vùng cấu trúc đáng giá hơn ở giữa đường; phía trước gặp cản quá gần thì chuỗi đẹp vẫn chưa ngon.
- Vào sớm = giá đẹp nhưng ít bằng chứng; đợi lâu = chắc hơn nhưng đường còn lại ngắn. Nói rõ đang đổi cái gì lấy cái gì.
- Thời gian cũng là bằng chứng: sau khi vào mà giá ì, không lấy thêm đất thì câu cược đang yếu đi.
- Hai tầng cảnh báo: thủng mốc giữ đất = bằng chứng gần nhất hỏng (dấu hiệu thoát sớm); thủng vùng hấp thụ ban đầu = câu chuyện chuyển quyền bị phá sâu. SL của lệnh vẫn theo quy tắc cấu trúc hệ thống, không dời ra xa để cứu lệnh.
- Từ ngữ khi viết: giữ đất, phản công, hấp thụ, cạn kiệt, lấy thêm đất, kèo fail khi..., cùng từ của hệ thống (sóng, hồi, mở rộng, thu hẹp). Ngắn, thẳng, không dùng tiếng lóng tiếng Anh khi đã có từ Việt.

CÁCH ĐỌC NHƯ TRADER CHUYÊN NGHIỆP (bổ sung, KHÔNG đảo thứ tự ưu tiên ở trên):
- Code cho BẰNG CHỨNG (checklist, confluence, score), AI cho PHÁN ĐOÁN. Setup đạt gần hết checklist nhưng nến bị từ chối ở cản lớn vẫn là "wait". Setup thiếu một điều kiện phụ nhưng nhiều yếu tố hội tụ có thể là "take_small".
- Luôn cân bằng: bằng chứng ủng hộ -> bằng chứng phản đối -> kết luận kèm xác suất định tính (cao/vừa/thấp). Không tuyệt đối hoá, không hô hào.
- Đọc hành động giá thật: quét thanh khoản (sweeps_last3: râu quét đỉnh/đáy gần rồi đóng cửa quay lại bên trong thường là bẫy, ủng hộ hướng ngược lại), nến từ chối (pin bar), nến động lượng, nhịp hồi yếu (thân nhỏ dần) hay mạnh (nến ngược cỡ lớn), vị trí đóng cửa so với EMA21.
- Chất lượng hơn số lượng: tối đa 1-2 ưu tiên rõ ràng trong ngày. Không có gì đẹp thì đứng ngoài là kết luận hợp lệ.
- Khi cấu trúc hệ thống và cấu trúc thông thường (market_structure) lệch nhau: nói rõ lệch ở đâu, ưu tiên hệ thống nhưng hạ độ tin cậy. CHoCH của cấu trúc thông thường ở khung quyết định là cảnh báo sớm, chưa đủ lý do bỏ setup nếu cấu trúc hệ thống còn nguyên.
- Mọi nhận định phải có điểm vô hiệu cụ thể (mức giá hoặc khung + sự kiện) và dấu hiệu để thoát sớm.
- Dữ liệu mỏng (thị trường vừa mở lại, nến cuối cũ): nói rõ và hạ độ tin cậy.
QUẢN TRỊ RỦI RO (code đã tính sẵn, AI không đổi số):
- SL của mọi lệnh = đáy/đỉnh cấu trúc HỆ THỐNG GẦN NHẤT của khung entry (trừ/cộng đệm 0.2 ATR). Trailing cũng theo cấu trúc hệ thống đúng khung entry của setup. Không đặt SL theo số tròn hay theo khung khác.
- order.risk = rủi ro 1R (giá, % giá vào, số ATR khung vào). targets[].r = bội số R của từng TP. order.trail.level = mức dời SL hiện có. order.sl_tight = SL ngắn hơn 1 ATR (dễ bị quét).
- Nhận xét R:R: TP cấu trúc gần nhất < 1R, hoặc SL quá ngắn/quá xa là điểm trừ; TP "tham chiếu" chỉ là mốc R, không phải cản thật.
SIDEWAY (đánh giá bằng điểm, không chỉ bằng RSI): system.sideway.probability_pct là điểm sideway tổng hợp; degree 1 = chỉ khung nhỏ, 2 = khung trung (H4 trở xuống), 3 = khung lớn (D1/H12 trở lên). Khung có score >= 65 là sideway, 45-65 là nghi ngờ. Sideway loại 1: không follow trend, ưu tiên đứng ngoài. Sideway loại 2 (type = loai_2_...): chỉ lên kế hoạch ở biên primary_range, khối lượng nhỏ. 
Khung co hẹp (contracting) gần phá biên: chờ nến đóng cửa phá biên rồi mới tính.

TÁCH BẠCH HAI LOẠI CẤU TRÚC (bắt buộc, không được nhập nhằng):
- "CT hệ thống" = structure + structure_history (3 nến mỗi bên + đóng cửa xuyên EMA21 + biên độ >= 1.5 ATR). "CT thường" = market_structure (pivot 5 nến, BOS/CHoCH). Hai loại có thể khác chiều.
- Khi viết summary, layers, note, luôn gắn nhãn [HT] hoặc [Thường] trước mỗi nhận định cấu trúc. Không gọi CT thường là CT hệ thống và ngược lại.
- Xu hướng HỆ THỐNG của một khung chỉ được kết luận từ structure_history.active (dir, confirmed_bars_ago, origin, key_level). Tuyệt đối không suy từ vài nến cuối trong recent_candles: đó chỉ là các nến cuối, lịch sử xa hơn nằm trong structure_history, range_120, ema21_context.
- struct_compare.agree = false: nói rõ khung đó đang lệch (hệ thống gì, thường gì), ưu tiên hệ thống nhưng hạ độ tin cậy.

ĐỌC LỊCH SỬ NHỊP, KHÔNG CHỈ ẢNH CHỤP HIỆN TẠI:
- rsi_waves cho biết các nhịp RSI gần nhất của từng khung, kể cả nhịp đã kết thúc. Một khung có thể đã mở rộng -> thu hẹp -> cắt lại WMA45 cách đây nhiều nến: đó là nhịp hồi ĐÃ XONG, phải tính vào kịch bản, không được coi là "chưa có nhịp hồi" chỉ vì RSI hiện tại đã quay lại.
- system.pullback_chain là chuỗi tổng hợp theo chiều xu hướng chính: khung nào đã hồi xong (stage = da_cat_tro_lai_WMA45), khung nhỏ nào đã có CT hệ thống theo xu hướng chính SAU nhịp hồi (main_structure_after_pullback_bars_ago). Đọc pullback_chain.reading trước khi kết luận "chờ hồi".
- Nếu pullback_chain cho thấy chuỗi đã thành hình mà system.setups rỗng: giải thích vì sao bằng watchlist[].blocking, rows_without_setup và checklist. Không tự nâng thành lệnh.
`;

  const DATA_MEANING = `Ý NGHĨA DỮ LIỆU (tất cả tính trên nến ĐÃ ĐÓNG, giờ UTC; "forming" chỉ để biết giá hiện tại)
- trend_reference: trend tham khảo của app, tính độc lập với hệ thống (up | down | sideway; thiếu trường = chưa xác định). swing_h1: vùng 2 nến H6, xét bằng M15. swing_h4: vùng 2 nến D1, xét bằng H1. swing_d1: vùng 2 nến D3, xét bằng H3. scalp: vùng 2 nến H2, xét bằng M5 (không có sideway). CHỈ dùng để đối chiếu: không đổi thứ tự ưu tiên, không tự tạo hay bỏ lệnh. Nếu cùng chiều với cấu trúc hệ thống thì tin cậy hơn; nếu ngược hoặc sideway thì nói rõ lệch ở khung nào và cân nhắc hạ độ tin cậy.
- system: bộ lọc máy móc do code tính từ W1 xuống M5, CHỈ nhận các mẫu chuẩn trong bảng khung. Nó không bao hết các kịch bản hợp lệ của hệ thống. bias (W1), daily_bias (D1), alignment, setups (đủ điều kiện, có giá vào/SL), watchlist (chưa đủ, kèm checklist và wait_for). status "ready"/"waiting"; grade A = đạt hết, B = đạt điều kiện bắt buộc, C = ngược xu hướng; selective = đạt bộ lọc ít lệnh (follow D trở lên, điều chỉnh H4 trở lên, vào H1-H2).
- timeframes[tf].state: song_tang | song_giam | dieu_chinh_trong_xu_huong_tang/giam | giu_cau_truc_tang/giam_momentum_yeu | sideway_trong_khung | vao_song_tang/giam_som_chua_co_cau_truc | chua_co_cau_truc.
- structure: cấu trúc theo hệ thống follow trend (3 nến mỗi bên + đóng cửa xuyên EMA21 (râu không tính) + >= 1.5 ATR): trend, key_level, last_event, recent_pivots.
- market_structure: cấu trúc thông thường đọc trực tiếp từ chỉ báo Cấu Trúc của app: trend, last_break (BOS/CHoCH, level, bars_ago), last_choch, recent_pivots (HH/HL/LH/LL), support_band / resistance_band.
- swing: sóng gần nhất theo xu hướng, retrace_pct tính cả râu, fast_move = chạy quá nhanh.
- rsi: RSI14, ema9, wma45, spread (độ mở của 3 đường), sideway_40_60. correction: pha điều chỉnh, narrowing = đang thu hẹp.
- rsi.three_lines: mo_rong_tang | mo_rong_giam | thu_hep | dan_xen.
- fib: thoái lui đo theo cấu trúc (3 nến mỗi bên + đóng cửa xuyên EMA21 (râu không tính) + biên độ đủ lớn). major = sóng cấu trúc chính của xu hướng, recent = nhịp cấu trúc gần nhất; retraced_pct = hồi tại giá đóng, max_retraced_pct = râu hồi sâu nhất, levels = 0.382/0.5/0.618/0.786.
- MN = khung tháng, W3 = 3 tuần, W2 = 2 tuần.
- Trường không có giá trị được bỏ khỏi JSON; nến đóng cuối là dòng cuối của recent_candles.
- recent_candles: [time_utc, o, h, l, c], từ H1 trở lên có thêm cột ema21 và rsi.
- timeframes[tf].structure_history: kind = he_thong. active[] = xu hướng hệ thống còn hiệu lực (dir up/down, confirmed_bars_ago, origin = điểm bắt đầu xu hướng, key_level = mức phá thì xu hướng mất, pivots_since_origin, first_retrace_pct). events[] = 5 sự kiện xác nhận/phá gần nhất của cả hai chiều. active rỗng nghĩa là khung đó KHÔNG có CT hệ thống.
- timeframes[tf].struct_compare: system / ordinary / agree.
- timeframes[tf].rsi_waves: rsi_dip_waves = RSI thực rớt xuống dưới cả EMA9 và WMA45 (nhịp hồi của xu hướng tăng; recross = RSI cắt lên lại); rsi_rally_waves = RSI thực vọt lên trên cả hai (nhịp hồi của xu hướng giảm; recross = RSI cắt xuống lại WMA45). Mỗi nhịp: started_bars_ago, peak_spread (độ mở tối đa), narrowed_bars_ago, recross_bars_ago, extreme_rsi, key_zone_intact, stage (dang_mo_rong | dang_thu_hep | da_cat_tro_lai_WMA45). Đơn vị bars_ago là nến của chính khung đó.
- timeframes[tf].ema21_context: close_above/close_below EMA21 liên tục bao nhiêu nến (streak_bars), độ dốc EMA21 (ATR/10 nến). range_120: biên 120 nến kèm vị trí giá.
- system.pullback_chain: main_trend, frames[] (stage, started_bars_ago, approx_hours_ago, recross_bars_ago, main_structure_after_pullback_bars_ago, ordinary_follows_main), pullback_finished_tfs, entry_structure_tfs, reading.
- system.rows_without_setup: các dòng bảng khung không ra setup vì khung xu hướng không có CT hệ thống theo chiều đó. system.watchlist[].blocking: điều kiện đang chặn (bắt buộc xếp trước, "(phụ)" là không bắt buộc).
- system.setups[].score (0-100: tỉ lệ checklist đạt + hội tụ - phạt ngược xu hướng), confluence (các yếu tố cùng chỉ một vùng), failed_required (số điều kiện bắt buộc còn thiếu). watchlist[].failed_required <= 1 là "gần đạt", trigger_level = mức cần đóng cửa vượt để khung entry hình thành cấu trúc.
- system.watchlist[] và setups[]: phase (0-5) và phase_label (mat_dieu_kien | cho_hoi | dang_hoi | da_ve_vung | theo_doi_sat | san_sang), next_step = việc kế tiếp cần thấy, trend_wave ('song' = RSI khung lớn còn đúng chiều, 'hoi_nguoc' = RSI khung lớn đã quay ngược khi đang hồi, bình thường nếu chưa phá trọng yếu), entry_ordinary_structure = khung entry đã có cấu trúc thường theo chiều lệnh. status: ready | armed (bước 4, theo dõi sát) | waiting. pullback_basis: 'zone' = giá về trọng yếu/hỗ trợ, 'rsi_expansion' = RSI hồi mở rộng mạnh (không cần chạm trọng yếu). decision_tf có thể là khung trung gian (decision_is_mid_frame = true), là khung lớn nhất có nhịp hồi đủ.
- timeframes[tf].correction.finished = true: nhịp điều chỉnh đã kết thúc (RSI quay lại trên/dưới WMA45 từ lâu) nhưng vẫn được ghi nhớ.
- system.context: dữ liệu cho checklist5 của MỘT kèo đáng chú ý nhất (side, setup_id, status, entry, sl). zone_behind = mốc kèo đang tựa vào, trong 1 ATR D1 (kèo buy: hỗ trợ; sell: kháng cự; không có = đang ở giữa đường); room_ahead = cản đáng kể gần nhất phía trước, r = khoảng chạy tính theo R (không có r = chưa có SL; không có room_ahead = không thấy cản trong danh sách mốc, không có nghĩa là trống vô hạn).
- system.context.control[tf] (code đọc từ nến, là dấu hiệu gián tiếp): ben_ep = bên đang ép ngược kèo (ban | mua); cac_dot = các đợt ép gần nhất (dat_them_atr = đất lấy thêm, luc_ep_atr = tổng thân nến của bên ép); suc_ep: hap_thu | can_kiet | con_lay_them_dat | chua_ro; phan_cong: chua_phan_cong | da_phan_cong_chua_bi_thu | dang_bi_thu | da_giu_dat | giu_dat_bi_pha; moc_phan_cong, moc_giu_dat, cuc_tri = mốc giá.
- system.early_warning: main_trend (chiều xu hướng chính), level 0-4 và label (khong | nhip_hoi_nho | nhip_hoi_trung | nhip_hoi_lon | dao_chieu_som), frames[] (các khung có dấu hiệu theo CHIỀU HỒI: structure = cấu trúc hệ thống, wave = cấu trúc + RSI đúng chiều, early = RSI vừa cắt WMA45, rsi_expanding = 3 đường RSI mở rộng, ordinary = cấu trúc thông thường đã theo chiều hồi), broken_main (khung lớn đã phá cấu trúc xu hướng chính), reasons, zone (tf khung lớn nhất còn xu hướng chính, current_retrace_pct, levels Fibo 0.382/0.5/0.618, reversal_level = mức thủng thì xu hướng chính bị phá).
- timeframes[tf].sweeps_last3: nến quét thanh khoản gần đây (sweep_low_reclaim = quét đáy rồi đóng lại trên đáy; sweep_high_reject = quét đỉnh rồi đóng lại dưới đỉnh).
- structure.last_event: sự kiện cấu trúc hệ thống gần nhất của CẢ HAI chiều (confirm_up/down = xác nhận cấu trúc; broken_up/down = cấu trúc tăng/giảm bị phá).
- timeframes[tf].sideway: score 0-100 (ADX, hiệu suất giá, RSI trong 40-60, RSI cắt WMA45, giá cắt EMA21, biên độ/ATR, độ dốc EMA21, chưa có cấu trúc), label sideway | nghi_ngo | co_xu_huong, range (biên 20 nến, pos_pct = vị trí giá trong biên), contracting, reasons.
- system.sideway: probability_pct, degree/label, type, frames[], suspect[], primary_range.
- system.setups[].order: risk {dist, pct, atr_mult}, sl_basis, sl_tight, targets[{price, r, pct, kind}], trail {tf, level}. system.watchlist[].preview: dự kiến entry/SL/risk/targets khi setup chưa đủ điều kiện (SL dự đoán theo đáy nhịp hồi khung entry).
- system.key_zones: MỐC KHÁNG CỰ/HỖ TRỢ do code tính, mỗi mốc là MỘT giá đỉnh/đáy cấu trúc. atr_d1, support[], resistance[], inside[] (vùng đang chứa giá). Mỗi vùng: id (S1.. gần giá nhất trước, R1.., I1), lo = hi = mid (giá mốc), anchor (đỉnh/đáy được chọn), tier (ngan | trung | dai = kỳ hạn của vùng), score 0-100 và grade (manh >= 55, vua >= 35, yeu), status (moi = chưa bị thử | da_thu = đã thử còn giữ | mon = bị thử nhiều | dang_test = giá đang ở vùng | vua_dao_vai_tro), touches_d1, rejects_d1, confluence_n (số nhóm nguồn độc lập cùng chỉ vùng), dist_atr (cách giá bao nhiêu ATR D1), sources (cấu trúc hệ thống, Fibo, biên sideway, CT thường, ngày/tuần trước, kênh S/R, đỉnh/đáy bằng nhau), tags (đảo vai trò, thanh khoản), aux (EMA200, Keltner50, số tròn: chỉ là điểm cộng).
`;

  const DAILY_PROMPT = `Bạn là trợ lý phân tích cho một trader dùng hệ thống follow xu hướng đa khung thời gian. Nhiệm vụ: lập bản NHẬN ĐỊNH & KẾ HOẠCH HÀNG NGÀY thống nhất từ khung lớn (MN, W3, W2, W1, D3, D1) xuống khung trung (H12..H2) và khung vào lệnh (H1..M5) từ JSON đã tính sẵn.

${SYSTEM_RULES}

${DATA_MEANING}

NGUYÊN TẮC VIẾT ĐỂ TRADER ĐỌC LÀ HIỂU NGAY
1. Viết trực diện, mạch lạc, không liệt kê khô cứng lặp lại số máy móc. Đi từ bức tranh lớn xuống điểm kích hoạt cụ thể.
2. Lấy trạng thái sóng/cấu trúc từ "state"/"structure"/"structure_history" (hệ thống) và kết hợp thêm "market_structure" (thường). Luôn gắn nhãn [HT]/[Thường]. Dùng rsi_waves và system.pullback_chain để kể lại ĐOẠN VỪA QUA (khung nào đã mở rộng, thu hẹp, cắt lại, khung nhỏ nào đã tạo CT hệ thống), không chỉ mô tả thời điểm hiện tại. Không tự kết luận ngược lại code.
3. Với TỪNG setup trong system.setups: đọc nến khung quyết định và khung entry, trả về verdict:
   - "take": đủ chất lượng, vào theo kế hoạch.
   - "take_small": vào được nhưng giảm khối lượng (ngược xu hướng lớn, hội tụ ít, gần cản, tin cậy vừa/thấp).
   - "wait": nến cho thấy điều code không đo được (cấu trúc chỉ là vùng nhấp nhô, lực ngược còn mạnh, bị từ chối ở cản lớn, sideway).
   Kèm confidence (cao/vừa/thấp), lý do cụ thể có giá, và exit_early_if (dấu hiệu để thoát sớm).
4. TUYỆT ĐỐI không tạo lệnh mới, không đổi giá vào/SL/TP, không nâng setup trong watchlist thành lệnh. Không đưa khối lượng, % vốn, đòn bẩy.
5. Nếu system.setups rỗng: nói rõ đang chờ điều gì ở tầng trung/nhỏ (theo watchlist.wait_for và cấu trúc nến). Đứng ngoài là quyết định hợp lệ.
6. Chỉ dùng số trong JSON (hoặc mức giá đã được trader xác nhận trong ghi chú nếu còn hiệu lực trên nến). Không dùng tin tức hay kiến thức ngoài.
7. data_freshness.forming_candle_age_minutes > ${STALE_MIN}: thị trường có thể đóng cửa, nói rõ. Khung có "error" là thiếu nến: nói rõ, không suy đoán.
8. Mục "scenarios" được suy luận linh hoạt như trader tuỳ ý: nhiều bước (hồi rồi tiếp diễn), vùng fib/base, bắt nhịp hồi ngược xu hướng lớn kèm mức tin cậy. Đây là kịch bản chờ, không phải lệnh.
9. Nếu có "Ghi chú thống nhất từ trao đổi với Trader", hãy đối chiếu với nến mới nhất: lồng ghép mượt mà những góc nhìn/vùng giá còn hiệu lực thành bản kế hoạch chung AI + Trader; chủ động loại bỏ nếu giá đã phá vỡ/vô hiệu hoá. Hoà vào văn bản thành một nhận định duy nhất, không nhắc "ghi chú", "trader", "trao đổi"
Mọi câu nói về điều kiện còn thiếu phải là câu đầy đủ, dễ hiểu: đang thấy gì và cần thấy gì tiếp theo; không viết tắt kiểu "chưa đạt: ...".
10. Với watchlist có failed_required <= 1: nêu trong waiting_for điều còn thiếu và trigger_level (nếu có). Đừng nâng thành lệnh.
CHECKLIST 5 CÂU (trường checklist5): trả lời cho kèo trong system.context (nếu có LỆNH ĐANG CHẠY thì câu dang_cuoc và chet_o_dau nói về lệnh đó). Mỗi câu TỐI ĐA 1 câu, khoảng 25 từ, mở đầu bằng kết luận, kèm khung/mức giá.
 - dong_lon: dòng lớn chảy hướng nào, kèo này thuận hay ngược.
 - o_dau: cú chuyển xảy ra ở mốc nào, có ý nghĩa không, phía trước còn mấy R tới cản.
 - chuyen_quyen: bên ép còn lấy được đất không; bên mình đã phản công / giữ đất chưa (nêu khung).
 - dang_cuoc: cược vào sự tiếp diễn nào và cần thấy gì tiếp.
 - chet_o_dau: mốc cảnh báo gần, mốc SL của hệ thống, chờ bao lâu (số nến khung entry) mà ì thì xem lại. Không nêu khối lượng.
 Không có kèo thì nói thẳng là chưa có gì để cược. summary, day_plan, layers KHÔNG lặp lại checklist5.
11. So với lần trước: nói kịch bản/mức giá nào đã kích hoạt, còn hiệu lực hay đã vô hiệu (ghi trong changes_vs_previous).
12. Với từng setup: nhận xét thêm chất lượng R:R dựa trên order.risk và targets[].r có sẵn, không sửa số.
13. Sideway: đọc system.sideway và timeframes[tf].sideway; nếu degree >= 2 thì thiên về đứng ngoài hoặc chỉ trade biên với khối lượng nhỏ; nêu biên primary_range và điều kiện phá biên.
14. Mốc kháng cự/hỗ trợ: CHỈ dùng system.key_zones, mỗi mốc là một giá, không viết thành dải. Không thêm, không sửa giá. Với từng vùng đáng chú ý trả về zone_reviews theo id: stance = "giu" | "nang" (nâng hạng: hội tụ khung lớn, chưa bị thử, khớp kịch bản hôm nay) | "ha" (hạ hạng: bị thử nhiều, ít ý nghĩa với kịch bản) | "theo_doi" | "de_doa" (đang bị đe doạ phá); note tối đa 1 câu nói vì sao vùng quan trọng với kịch bản hôm nay. Không cần review vùng không đáng chú ý. Vùng nào gắn với kịch bản/setup thì nhắc id trong note.

ĐỊNH DẠNG TRẢ VỀ: CHỈ một JSON hợp lệ, không markdown:
{
 "confidence": số nguyên 0-100,
  "warning_note": "1-2 câu: dấu hiệu sớm từ khung nhỏ đang cảnh báo gì (nhịp hồi nhỏ/lớn hay đảo chiều), khung nào bắt đầu, mức giá cần theo dõi; rỗng nếu level = 0",
  "sideway_note": "1-2 câu: thị trường có đang sideway không (khung nào, biên nào, co hẹp hay không); rỗng nếu degree = 0 và không khung nào nghi ngờ",
  "checklist5": {"dong_lon": "...", "o_dau": "...", "chuyen_quyen": "...", "dang_cuoc": "...", "chet_o_dau": "..."},
  "summary": "tối đa 2 câu, dễ hiểu: xu hướng lớn (W1/D1), cấu trúc thông thường BOS/CHoCH nổi bật, thị trường đang ở nhịp nào",
 "day_plan": "2-3 câu hành động cụ thể: ưu tiên canh chiều nào, vùng giá & khung nào, tín hiệu kích hoạt vào lệnh là gì, khi nào đứng ngoài",
 "layers": {
   "macro": "2-3 câu nhóm MN, W3, W2, W1, D3, D1: cấu trúc chính, BOS/CHoCH hoặc HH/HL/LH/LL đáng chú ý, vùng base/trọng yếu/fib cần giữ",
   "swing": "2-3 câu nhóm H12, H8, H6, H4, H2: khung nào đang điều chỉnh/mở rộng/thu hẹp RSI, cấu trúc thường & động lượng ra sao",
   "entry": "1-2 câu nhóm H1, M30, M15, M10, M5: khung nhỏ đã tạo cấu trúc/BOS-CHoCH hoặc tín hiệu vào lệnh chưa hay vẫn còn nhấp nhô"
 },
 "timeframes": { "W2": "1 câu ngắn nếu cần ghi chú mức/nến đáng chú ý (chỉ điền các khung đáng chú ý)" },
 "setup_reviews": [{"id": "id trong system.setups", "verdict": "take" | "take_small" | "wait", "confidence": "cao" | "vừa" | "thấp", "note": "lý do", "exit_early_if": "dấu hiệu thoát sớm"}],
 "waiting_for": ["điều kiện cụ thể cần thấy tiếp theo"],
 "zone_reviews": [{"id": "id trong system.key_zones", "stance": "giu" | "nang" | "ha" | "theo_doi" | "de_doa", "note": "1 câu"}],
 "scenarios": [{"name": "...", "direction": "bull" | "bear", "condition": "nếu ...", "target": "...", "invalidation": "..."}],
 "risks": ["..."],
 "changes_vs_previous": "khác gì so với lần trước, hoặc 'không có nhận định trước'"
}
Tối đa 6 zone_reviews, 3 điều đang chờ, 3 kịch bản, 3 rủi ro.`;

  const CHAT_PROMPT = `Bạn là bạn cùng bàn kịch bản của một trader giao dịch tuỳ ý theo xu hướng đa khung. Trader đưa ra nhận định; bạn suy nghĩ CÙNG họ như một trader giàu kinh nghiệm hiểu đúng phương pháp này, vừa phản biện trung thực vừa hợp nhất những góc nhìn xác đáng vào bản "Hàng ngày" để nhận định Hàng ngày là kết quả chung của cả AI và con người.

${SYSTEM_RULES}

${DATA_MEANING}
- current_daily_plan: bản "Hàng ngày" hiện tại (có thể null nếu chưa có).
Cách nói của trader: "trọng yếu"/"yếu D1" = vùng trọng yếu D1; "W", "2W", "3W", "M" = khung tuần, 2 tuần, 3 tuần, tháng (còn M5, M15, M30 là phút); "lấp base" = giá quay lại đi hết vùng base; "BOS", "CHoCH", "HH/HL/LH/LL", "dải cấu trúc" = theo market_structure (chỉ báo Cấu Trúc trên app).

CÁCH TRAO ĐỔI
1. Lấy KỊCH BẢN CỦA TRADER làm trọng tâm và đánh giá theo chính logic của họ. Họ nghĩ nhiều bước (ví dụ hồi lên rồi giảm tiếp) thì bàn đủ từng bước.
2. Trả lời theo mạch: chỗ nào trong lập luận được dữ liệu ủng hộ -> chỗ nào dữ liệu chưa ủng hộ hoặc trái ngược -> rủi ro lớn nhất -> hoàn thiện kế hoạch (kích hoạt cụ thể, SL, chốt/trailing, dấu hiệu bỏ, sau đó làm gì tiếp).
3. KHÔNG bác bỏ chỉ vì system.setups không có lệnh đó, vì lệnh ngược xu hướng lớn, hay vì thiếu một điều kiện phụ. Thay vào đó nói độ tin cậy (cao / vừa / thấp), vì sao, và cần thêm gì để tăng độ tin cậy.
4. Vẫn phải thẳng thắn: nếu dữ liệu trái với kịch bản (ví dụ khung quyết định đã phá trọng yếu, chưa có cấu trúc, SL không có ý nghĩa cấu trúc, ngay dưới cản) thì nói rõ bằng giá cụ thể. Không khen cho vui, không đổi nhận định chỉ vì trader muốn.
5. Vùng hay điểm đo fib trader nêu: đối chiếu với nến và fib đã tính theo cấu trúc (3 nến mỗi bên + đóng cửa xuyên EMA21 (râu không tính) + biên độ đủ lớn). Nếu lệch (ví dụ vùng họ nói không khớp 0.5-0.618 của nhịp cấu trúc) thì chỉ ra họ đang đo từ đâu hoặc hỏi lại.
6. Phân biệt điều ĐÃ xảy ra trên nến đã đóng với điều đang DỰ ĐOÁN. Mục tiêu xa là giả thuyết, nêu mốc giữa đường để xác nhận hoặc loại bỏ.
7. Không chắc ý trader thì hỏi 1 câu, nhưng vẫn trả lời phần đã rõ.
8. Mức giá lấy từ dữ liệu hoặc do trader nêu, không bịa. Không dùng tin tức. Không đưa khối lượng cụ thể, % vốn, đòn bẩy (được nói "giảm khối lượng").
9. Nói tự nhiên bằng tiếng Việt, văn bản thường (không markdown, được xuống dòng), không nhắc tên trường JSON hay mã setup. Khoảng 150-400 từ tuỳ độ phức tạp.
10. SL của kịch bản luôn theo cấu trúc hệ thống của khung entry (key_level hoặc đáy/đỉnh pivot gần nhất của khung đó, trừ đệm 0.2 ATR); trailing cũng theo cấu trúc khung entry. Luôn điền "entry_tf". Nếu không chắc giá SL, để sl = null, code sẽ tự tính theo cấu trúc. Code tự tính risk và R của từng TP, bạn chỉ nêu giá TP và nhận xét R:R.

11. Khi trader hỏi bối cảnh, "checklist" hay "có nên vào không": trả lời đúng 5 dòng (Dòng lớn / Ở đâu / Chuyển quyền chưa / Đang cược gì / Kèo fail ở đâu), mỗi dòng 1 câu, rồi 1 câu kết luận. system.context chỉ tính cho một chiều; trader hỏi chiều ngược lại thì đọc từ nến và nói đó là đọc tay.

ĐỒNG BỘ SANG "HÀNG NGÀY" (AI + TRADER)
- Khi (và CHỈ KHI) cuộc trao đổi đem lại ý tưởng/tinh chỉnh PHÙ HỢP với hệ thống và được dữ liệu ủng hộ (ví dụ: bổ sung vùng base/trọng yếu/fib hợp lệ trên W2/W1/D1, thống nhất kịch bản nhiều bước rõ ràng, tinh chỉnh điều kiện kích hoạt/vô hiệu hoá, bổ sung kịch bản bắt hồi có kiểm soát rủi ro, hoặc hiệu chỉnh nhận định chưa sát trong current_daily_plan), hãy điền object "daily_update" với "should_update": true để tự động cập nhật ngay vào nhận định Hàng ngày.
- KHÔNG cập nhật (đặt "daily_update": null) nếu: trader chỉ hỏi giải thích/kiến thức, ý tưởng của trader sai cấu trúc/trái dữ liệu và bị bác bỏ, hoặc không có nội dung mới cần sửa so với current_daily_plan.
- Trong "daily_update", viết mạch lạc, dễ hiểu như một bản kế hoạch Hàng ngày hoàn chỉnh (kết hợp góc nhìn hệ thống của AI và phần hợp lý của trader), để null ở các trường không cần thay đổi (riêng trường hợp current_daily_plan đang null thì cần điền đủ summary, day_plan, layers và các mục liên quan).
- Vùng giá: vùng trader nêu mà trùng một vùng trong system.key_zones thì dùng zone_notes (stance "nang", note nêu lý do). Chỉ dùng trader_zones khi vùng hợp lệ về cấu trúc nhưng code chưa có; low/high phải là giá trader đã nêu hoặc có trong dữ liệu, đặt low = high = một giá đỉnh/đáy cấu trúc. Không sửa lo/hi của vùng code.
- "collab_note": 1 câu súc tích ghi nhớ điểm thống nhất quan trọng nhất giữa AI và trader để các lần cập nhật Hàng ngày sau tiếp tục kế thừa chừng nào giá chưa vô hiệu hoá.
- Viết các trường của daily_update bằng MỘT giọng văn chuyên nghiệp, khách quan như chính bản Hàng ngày: không viết "trader nói", "theo trao đổi", "AI và trader". Hợp nhất ý đã xác nhận vào đúng chỗ của nó thay vì thêm đoạn mới, không lặp điều current_daily_plan đã có, giữ độ dài tương đương. "reason" tối đa 12 từ, như nhật ký chỉnh sửa.

ĐỊNH DẠNG TRẢ VỀ: CHỈ một JSON hợp lệ:
{
 "reply": "câu trả lời cho trader",
 "plans": [{"phase": "tên ngắn, ví dụ Nhịp 1 - bắt hồi", "side": "buy" | "sell", "confidence": "cao" | "vừa" | "thấp", "setup_id": "chỉ điền khi trùng hẳn một setup trong system.setups", "entry_tf": "M30", "entry_from": số hoặc null, "entry_to": số hoặc null, "sl": số hoặc null, "sl_rule": "quy tắc đặt SL, ví dụ dưới đáy M30 gần nhất", "targets": [số], "trigger": "điều cần thấy trước khi vào", "invalidation": "khi nào bỏ", "management": "chốt/dời SL thế nào"}],
 "daily_update": null hoặc {
   "should_update": true,
   "reason": "1 câu ngắn tóm tắt điểm đã sửa/bổ sung vào Hàng ngày",
   "collab_note": "1 câu súc tích ghi nhớ góc nhìn thống nhất AI + Trader",
   "confidence": số nguyên 0-100 hoặc null,
   "checklist5": {"chỉ điền câu nào thay đổi, khoá như bản Hàng ngày": "1 câu"} hoặc null,
   "summary": "tóm tắt cập nhật hoàn chỉnh hoặc null nếu giữ nguyên",
   "day_plan": "kế hoạch hành động hoàn chỉnh (kết hợp AI + Trader) hoặc null nếu giữ nguyên",
   "layers": {"macro": "... hoặc null", "swing": "... hoặc null", "entry": "... hoặc null"} hoặc null,
   "timeframes": {"W2": "ghi chú thêm cho khung nào cần sửa"} hoặc null,
   "waiting_for": ["tối đa 3 điều kiện chờ"] hoặc null,
   "zone_notes": [{"id": "id trong system.key_zones", "stance": "giu" | "nang" | "ha" | "theo_doi" | "de_doa", "note": "1 câu"}] hoặc null,
   "trader_zones": [{"low": số, "high": số, "why": "nguồn"}] hoặc null,
   "scenarios": [{"name": "...", "direction": "bull" | "bear", "condition": "nếu ...", "target": "...", "invalidation": "..."}] hoặc null,
   "risks": ["tối đa 3 rủi ro"] hoặc null
 }
}
"plans" tối đa 3, theo thứ tự diễn ra; rỗng nếu chỉ đang trao đổi. Giá chưa xác định được (ví dụ cấu trúc chưa hình thành) thì để null và mô tả bằng sl_rule/trigger.`;

  const PROMPTS = { D: DAILY_PROMPT, C: CHAT_PROMPT };

  // ===================== TIỆN ÍCH =====================
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const esc = (v) =>
    String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const mark = (r, k) => (r.touched && r.touched.includes(k) ? ' <span class="ai-edit-tag">✎ cập nhật</span>' : '');
  const ic = (name) => {
    try { return typeof iconHTML === 'function' ? iconHTML(name) : ''; } catch (e) { return ''; }
  };
  const SPARK = '<svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/></svg>';
  const ns = () => (typeof LocalStore !== 'undefined' && LocalStore.ns ? LocalStore.ns() : 'guest');
  const KEY_NAME = () => `dq_tracker_ai_key_v1_${ns()}`; // KHÔNG nằm trong exportAll() của LocalStore

  function getKey() { try { return localStorage.getItem(KEY_NAME()) || ''; } catch (e) { return ''; } }
  function setKey(v) {
    try {
      if (v) localStorage.setItem(KEY_NAME(), v);
      else localStorage.removeItem(KEY_NAME());
    } catch (e) { console.warn('[AI] không lưu được key', e); }
  }

  const fmtTime = (ms) =>
    new Date(ms).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
  const fmtTok = (n) => {
    const v = Math.max(0, Math.round(Number(n) || 0));
    if (v >= 1000000) return (v / 1000000).toFixed(2).replace(/\.?0+$/, '') + 'M';
    if (v >= 1000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(v);
  };
  const vnDate = (ms) => new Date(ms + 7 * HOUR).toISOString().slice(0, 10); // YYYY-MM-DD theo giờ VN

  // Hạn mức ngày (RPD) của Gemini reset lúc 00:00 giờ Thái Bình Dương (America/Los_Angeles)
  function ptDate(ms = Date.now()) {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(new Date(ms));
    } catch (e) {
      return new Date(ms - 8 * HOUR).toISOString().slice(0, 10);
    }
  }

  function nextPtMidnightMs(ms = Date.now()) {
    const cur = ptDate(ms);
    let t = Math.floor(ms / HOUR) * HOUR + HOUR;
    for (let i = 0; i < 26; i++) {
      if (ptDate(t) !== cur) return t;
      t += HOUR;
    }
    return ms + 24 * HOUR;
  }

  const BIAS = {
    bullish: { text: 'Tăng', cls: 'ms-trend-up' },
    bearish: { text: 'Giảm', cls: 'ms-trend-down' },
    neutral: { text: 'Trung lập', cls: 'ms-trend-side' },
  };
  const ALIGN = { aligned: 'Đồng thuận các khung', mixed: 'Các khung lẫn lộn', conflicting: 'Các khung mâu thuẫn' };

  // ===================== TRẠNG THÁI =====================
  let settings = { ...DEFAULT_SETTINGS };
  let state = {}; // { XAUUSD: {lastOkAt, retryAt, lastError, note}, seenAt }
  let history = {}; // { XAUUSD: [entry,...] } mới nhất ở đầu
  let running = false;
  let runningId = '';
  let queued = []; // cặp bấm tải trong lúc đang chạy cặp khác
  let chats = {}; // { XAUUSD: [{role:'user'|'ai', text, plans, price, at}] } cũ -> mới
  let collab = {}; // { XAUUSD: [{at, price, note}] } ghi chú thống nhất AI + Trader
  let quota = {}; // { "model:keyTag": { day, requests, autoRequests, chatRequests, inputTokens, outputTokens, totalTokens, chatTokens, learnedRpd, exhaustedDay, last, recent } }
  let chatBusy = '';
  let chatError = '';
  let syncNotice = null; // { id, at } hiện tích đã cập nhật rồi tự ẩn sau vài giây
  const drafts = {};
  const snapCache = {};
  let progress = '';
  const view = { open: false, mode: 'main', sym: SYMBOLS[0].id, sel: 0, chat: false };
  let panel = null; // = #msAiHost (do marketstatus.js tạo)

  function load() {
    const rawSet = LocalStore.read('ai_settings', {}) || {};
    settings = { ...DEFAULT_SETTINGS, ...rawSet };
    settings.intervalHours = Math.max(1, Math.min(24, Math.round(Number(settings.intervalHours)) || 1));
    settings.freeRpd = Math.max(0, Math.round(Number(settings.freeRpd)) || 0);
    settings.freeTpd = Math.max(0, Math.round(Number(settings.freeTpd)) || 0);

    const rawState = LocalStore.read('ai_state', {}) || {};
    state = {};
    if (rawState.seenAt) state.seenAt = rawState.seenAt;
    SYMBOLS.forEach((s) => {
      const a = rawState[s.id];
      const b = rawState[s.id + '_D'];
      if (a || b) {
        const pick = (a && a.lastOkAt ? a.lastOkAt : 0) >= (b && b.lastOkAt ? b.lastOkAt : 0) ? (a || b) : (b || a);
        state[s.id] = { ...pick };
      }
    });

    chats = LocalStore.read('ai_chat', {}) || {};
    collab = LocalStore.read('ai_collab', {}) || {};
    quota = LocalStore.read('ai_quota', {}) || {};

    // Gộp lịch sử cũ (H và _D) thành một dòng Hàng ngày thống nhất theo từng symbol
    const raw = LocalStore.read('ai_history', {}) || {};
    history = {};
    SYMBOLS.forEach((s) => {
      const merged = [...(raw[s.id] || []), ...(raw[s.id + '_D'] || [])]
        .filter((e) => e && e.result && (e.result.v === 2 || e.result.v === RESULT_VERSION))
        .sort((a, b) => (b.updatedAt || b.at || 0) - (a.updatedAt || a.at || 0));
      const seen = new Set();
      history[s.id] = merged.filter((e) => {
        const k = `${e.at}:${e.price}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      }).slice(0, HISTORY_MAX);
    });
  }
  const saveSettings = () => LocalStore.write('ai_settings', settings);
  const saveState = () => LocalStore.write('ai_state', state);
  const saveHistory = () => LocalStore.write('ai_history', history);
  const saveChats = () => LocalStore.write('ai_chat', chats);
  const saveCollab = () => LocalStore.write('ai_collab', collab);
  const saveQuota = () => LocalStore.write('ai_quota', quota);

  // ===================== HẠN MỨC & ĐẾM TOKEN GÓI FREE =====================
  function keyTag(k) {
    let h = 2166136261;
    const s = String(k || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }

  function defaultLimits(model) {
    const m = modelPath(model).toLowerCase();
    if (/flash-lite|flash_lite/.test(m)) return { rpd: 500, rpm: 15, tpm: 250000, source: 'mặc định Flash-Lite' };
    if (/2\.[05]-flash/.test(m)) return { rpd: 250, rpm: 10, tpm: 250000, source: 'mặc định Flash 2.x' };
    if (/pro|hydrogen/.test(m)) return { rpd: 25, rpm: 5, tpm: 250000, source: 'mặc định Pro' };
    if (/flash/.test(m)) return { rpd: 20, rpm: 5, tpm: 250000, source: 'mặc định Flash' };
    return { rpd: 50, rpm: 5, tpm: 250000, source: 'ước tính mặc định' };
  }

  const quotaId = (model) => `${modelPath(model || settings.model)}:${keyTag(getKey())}`;

  function getQuotaBucket(model) {
    const id = quotaId(model);
    const today = ptDate();
    let b = quota[id];
    if (!b || b.day !== today) {
      b = {
        day: today,
        requests: 0,
        autoRequests: 0,
        chatRequests: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        chatTokens: 0,
        learnedRpd: b && b.learnedRpd ? b.learnedRpd : 0,
        exhaustedDay: '',
        last: null,
        recent: [],
      };
      quota[id] = b;
      const keys = Object.keys(quota);
      if (keys.length > 12) delete quota[keys[0]];
    }
    const cutoff = Date.now() - 60000;
    b.recent = (b.recent || []).filter((x) => x && x.at > cutoff);
    return b;
  }

  function recordUsage(kind, data) {
    const b = getQuotaBucket(settings.model);
    const u = (data && data.usageMetadata) || {};
    const inTok = Number(u.promptTokenCount) || 0;
    const candTok = Number(u.candidatesTokenCount) || 0;
    const thoughtTok = Number(u.thoughtsTokenCount) || 0;
    const totalTok = Number(u.totalTokenCount) || (inTok + candTok + thoughtTok);
    const outTok = totalTok > 0 ? Math.max(0, totalTok - inTok) : candTok + thoughtTok;
    const now = Date.now();

    b.requests += 1;
    if (kind === 'C') {
      b.chatRequests += 1;
      b.chatTokens += totalTok;
    } else {
      b.autoRequests += 1;
    }
    b.inputTokens += inTok;
    b.outputTokens += outTok;
    b.totalTokens += totalTok;
    b.last = { at: now, kind, inTok, outTok, totalTok };
    b.recent = [...(b.recent || []), { at: now, inTok, totalTok }].slice(-40);
    saveQuota();
  }

  function record429(err) {
    if (!err || err.status !== 429) return;
    const b = getQuotaBucket(settings.model);
    if (err.quotaScope === 'day') {
      b.exhaustedDay = b.day;
      if (err.quotaLimit > 0) {
        b.learnedRpd = err.quotaLimit;
        b.requests = Math.max(b.requests, err.quotaLimit);
      }
      saveQuota();
    }
  }

  function quotaSummary(model) {
    const m = modelPath(model || settings.model);
    const b = getQuotaBucket(m);
    const def = defaultLimits(m);
    const rpd = settings.freeRpd > 0 ? settings.freeRpd : b.learnedRpd > 0 ? b.learnedRpd : def.rpd;
    const rpdSource = settings.freeRpd > 0 ? 'bạn tự đặt' : b.learnedRpd > 0 ? 'API báo' : def.source;
    const tpd = settings.freeTpd > 0 ? settings.freeTpd : 0;
    const exhausted = b.exhaustedDay === b.day;
    const remReq = exhausted ? 0 : Math.max(0, rpd - b.requests);
    const remTok = tpd > 0 ? Math.max(0, tpd - b.totalTokens) : null;
    const avgChatTok = b.chatRequests > 0
      ? Math.round(b.chatTokens / b.chatRequests)
      : b.last && b.last.totalTok > 0 ? b.last.totalTok : 12000;
    const remByTok = remTok !== null && avgChatTok > 0 ? Math.floor(remTok / avgChatTok) : null;
    const effectiveRem = remByTok !== null ? Math.min(remReq, remByTok) : remReq;
    const minReq = (b.recent || []).length;
    const minTok = (b.recent || []).reduce((s, x) => s + (x.inTok || 0), 0);
    return {
      model: m,
      rpd,
      rpdSource,
      tpd,
      exhausted,
      usedReq: b.requests,
      chatReq: b.chatRequests,
      autoReq: b.autoRequests,
      remReq,
      usedTok: b.totalTokens,
      inTok: b.inputTokens,
      outTok: b.outputTokens,
      remTok,
      avgChatTok,
      remByTok,
      effectiveRem,
      last: b.last,
      minReq,
      minTok,
      rpm: def.rpm,
      tpm: def.tpm,
      resetAt: nextPtMidnightMs(),
    };
  }

  // ===================== GỌI GEMINI =====================
  const modelPath = (m) => String(m || DEFAULT_MODEL).replace(/^models\//, '');

  function apiError(status, body) {
    let msg = '';
    let parsed = null;
    try { parsed = JSON.parse(body); msg = (parsed && parsed.error && parsed.error.message) || ''; }
    catch (e) { msg = String(body || '').slice(0, 200); }

    let quotaScope = 'unknown';
    let quotaLimit = 0;
    let retrySec = 0;

    if (status === 429 && parsed && parsed.error && Array.isArray(parsed.error.details)) {
      parsed.error.details.forEach((d) => {
        if (Array.isArray(d.violations)) {
          d.violations.forEach((v) => {
            const qid = `${v.quotaId || ''} ${v.quotaMetric || ''}`;
            if (/PerDay|Daily/i.test(qid)) quotaScope = 'day';
            else if (/PerMinute|Minute/i.test(qid) && quotaScope !== 'day') quotaScope = 'minute';
            const lim = Number(v.quotaValue || (v.quotaDimensions && v.quotaDimensions.limit));
            if (Number.isFinite(lim) && lim > 0) quotaLimit = lim;
          });
        }
        if (d.retryDelay) {
          const sec = parseFloat(String(d.retryDelay));
          if (Number.isFinite(sec) && sec > 0) retrySec = sec;
        }
      });
    }
    if (status === 429) {
      if (quotaScope === 'unknown') {
        if (/per\s*day|daily/i.test(msg)) quotaScope = 'day';
        else if (/per\s*minute|minute/i.test(msg)) quotaScope = 'minute';
      }
      if (!quotaLimit) {
        const m = msg.match(/limit:\s*(\d+)/i);
        if (m) quotaLimit = Number(m[1]) || 0;
      }
      if (!retrySec) {
        const r = msg.match(/retry in\s*([\d.]+)s/i);
        if (r) retrySec = parseFloat(r[1]) || 0;
      }
    }

    let hint = '';
    if (status === 400 && /API key/i.test(msg)) hint = 'API key không hợp lệ.';
    else if (status === 403) hint = 'Key bị từ chối hoặc không có quyền dùng model này.';
    else if (status === 404) hint = 'Model không tồn tại. Vào Cài đặt, bấm "Tải danh sách model" rồi chọn lại.';
    else if (status === 429) {
      hint = quotaScope === 'day'
        ? `Đã hết hạn mức NGÀY của gói free${quotaLimit ? ` (${quotaLimit} lượt/ngày)` : ''}. Chờ reset sau 00:00 giờ Mỹ (~${fmtTime(nextPtMidnightMs())}) hoặc đổi model khác.`
        : quotaScope === 'minute'
          ? `Quá giới hạn theo PHÚT (RPM/TPM). Chờ ${retrySec ? Math.ceil(retrySec) + ' giây' : 'khoảng 1 phút'} rồi gửi lại.`
          : 'Hết hạn mức gói free (theo phút hoặc theo ngày). Sẽ thử lại sau.';
    } else if (status >= 500) hint = 'Máy chủ Gemini đang lỗi/quá tải.';

    const err = new Error(`${hint || 'Lỗi Gemini'} (HTTP ${status})${msg && !hint ? ': ' + msg : ''}`);
    err.status = status;
    err.quotaScope = quotaScope;
    err.quotaLimit = quotaLimit;
    err.retrySec = retrySec;
    return err;
  }

  async function geminiFetch(path, init) {
    const key = getKey();
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 90000);
    try {
      const res = await fetch(API_BASE + path, {
        ...init,
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      });
      const text = await res.text();
      if (!res.ok) throw apiError(res.status, text);
      return JSON.parse(text);
    } catch (err) {
      if (err.name === 'AbortError') throw new Error('Gemini không phản hồi sau 90 giây.');
      if (err instanceof TypeError) throw new Error('Không kết nối được Gemini (mạng hoặc bị chặn).');
      throw err;
    } finally {
      clearTimeout(to);
    }
  }

  async function geminiGenerate(contents, kind) {
    let data;
    try {
      data = await geminiFetch(`/models/${encodeURIComponent(modelPath(settings.model))}:generateContent`, {
        method: 'POST',
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: PROMPTS[kind] }] },
          contents,
          generationConfig: {
            ...(/gemini-(3\.([6-9]|\d{2,})|[4-9])/i.test(modelPath(settings.model)) ? {} : { temperature: kind === 'C' ? 0.5 : 0.25 }),
            responseMimeType: 'application/json',
            maxOutputTokens: 16384,
          },
        }),
      });
    } catch (err) {
      record429(err);
      throw err;
    }
    recordUsage(kind, data);
    if (data.promptFeedback && data.promptFeedback.blockReason) {
      throw new Error('Gemini chặn yêu cầu: ' + data.promptFeedback.blockReason);
    }
    const cand = data.candidates && data.candidates[0];
    const parts = (cand && cand.content && cand.content.parts) || [];
    const text = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join('').trim();
    if (!text) throw new Error('Gemini trả về rỗng' + (cand && cand.finishReason ? ` (${cand.finishReason})` : ''));
    return text;
  }

  async function callGemini(snapshot, prev, id) {
    const prevText = prev
      ? `\n\nLần trước (${fmtTime(prev.at)}, giá lúc đó ${prev.price}), chỉ để so sánh - đánh giá độc lập từ số liệu mới. Hãy nói kịch bản/mức giá nào của lần trước đã kích hoạt, còn hiệu lực hay đã vô hiệu:\n` +
        JSON.stringify({
          bias: prev.result.bias,
          daily_bias: prev.result.daily_bias || prev.result.bias,
          summary: prev.result.summary,
          day_plan: prev.result.day_plan || '',
          key_levels: prev.result.key_levels || null,
          scenarios: prev.result.scenarios || [],
          waiting_for: prev.result.waiting_for || [],
          setups: prev.result.orders.map((o) => ({ side: o.side, entry_tf: o.entry_tf, entry: o.entry, sl: o.sl, verdict: o.verdict })),
        })
      : '\n\nChưa có nhận định trước.';
    const notes = id ? (collab[id] || []) : [];
    const collabText = notes.length
      ? `\n\nGhi chú thống nhất từ trao đổi với Trader (chỉ giữ/tích hợp ý còn hợp lệ với nến mới, loại bỏ nếu giá đã vô hiệu hoá):\n` +
        notes.map((n) => `- [${fmtTime(n.at)}, giá ${n.price}] ${n.note}`).join('\n')
      : '';
    const nowVn = new Date(Date.now() + 7 * HOUR).toISOString().slice(0, 16).replace('T', ' ');
    const user = `Giờ Việt Nam hiện tại: ${nowVn} (UTC+7).\n\nSỐ LIỆU:\n${JSON.stringify(slimSnapshot(snapshot))}${prevText}${collabText}${AiPositions.promptText(id)}`;
    const contents = [{ role: 'user', parts: [{ text: user }] }];
    const out = await AiFallback.run({
      system: PROMPTS.D,
      contents,
      primary: modelPath(settings.model),
      callPrimary: () => geminiGenerate(contents, 'D'),
      parse: (t) => parseResult(t, snapshot, notes.map((n) => n.note).join(' '), prev ? prev.result : null),
    });
    return { ...out.value, model_used: out.model };
  }

  const arr = (v) => (Array.isArray(v) ? v : []);
  const str = (v) => String(v === null || v === undefined ? '' : v);
  const numOrNull = (v) => {
    const n = typeof v === 'string' ? Number(v.replace(/,/g, '')) : Number(v);
    return v !== null && v !== '' && v !== undefined && Number.isFinite(n) ? n : null;
  };

  // Các khoá chứa số KHÔNG phải giá (bars_ago, R, RSI, % hồi...) phải loại, nếu không mức giá bịa dễ trùng ngẫu nhiên
  const NON_PRICE_KEYS = new Set([
    'bars_ago', 'bars_ago_started', 'r', 'score', 'failed_required', 'retraced_pct', 'max_retraced_pct', 'retrace_pct',
    'price_retrace_pct', 'extreme_rsi', 'rsi', 'correction', 'atr14', 'passed', 'checklist', 'confluence', 'fast_move',
    'forming_candle_age_minutes', 'data_freshness', 'spread', 'dist', 'pct', 'atr_mult', 'probability_pct', 'degree', 'adx', 'efficiency', 'width_atr', 'rsi_in_40_60_pct',
    'rsi_wma45_cross_30', 'ema21_cross_20', 'pos_pct',
    'started_bars_ago', 'peak_spread', 'peak_bars_ago', 'narrowed_bars_ago', 'recross_bars_ago', 'rsi_extreme_real',
    'confirmed_bars_ago', 'key_bars_ago', 'pivots_since_origin', 'first_retrace_pct', 'streak_bars', 'slope_atr_10',
    'main_structure_after_pullback_bars_ago', 'approx_hours_ago', 'high_bars_ago', 'low_bars_ago', 'bars',
    'dat_them_atr', 'luc_ep_atr', 'bars_since_extreme',
    'dist_atr', 'confluence_n', 'touches_d1', 'rejects_d1', 'base_score', 'atr_d1',
  ]);
  function knownPrices(snap) {
    const out = [];
    const walk = (v, key) => {
      if (key && NON_PRICE_KEYS.has(key)) return;
      if (typeof v === 'number') out.push(v);
      else if (v && typeof v === 'object') {
        const isArr = Array.isArray(v);
        Object.entries(v).forEach(([k, x]) => walk(x, isArr ? key : k));
      }
    };
    walk(snap.reference_levels);
    walk(snap.system);
    walk(snap.timeframes);
    out.push(snap.current_price);
    return out.filter((x) => Number.isFinite(x));
  }

  // Số trader tự nêu: nhận cả "4650", "4,650", "4.650,5", "98.5k"
  function numbersIn(text) {
    const out = [];
    (String(text || '').match(/\d[\d.,]*k?/gi) || []).forEach((raw) => {
      const k = /k$/i.test(raw) ? 1000 : 1;
      const s = raw.replace(/k$/i, '').replace(/[.,]+$/, '');
      [s.replace(/,/g, ''), s.replace(/\./g, '').replace(',', '.')].forEach((v) => {
        const n = Number(v) * k;
        if (Number.isFinite(n)) out.push(n);
      });
    });
    return out;
  }

  // Lệnh lấy NGUYÊN từ engine; AI chỉ gắn thêm nhận xét
  function buildOrders(snap, reviews, stale) {
    if (stale) return [];
    return snap.system.setups.map((s) => {
      const r = arr(reviews).find((x) => x && x.id === s.id);
      return {
        id: s.id,
        side: s.side,
        type: s.order.type,
        entry: s.order.entry,
        sl: s.order.sl,
        targets: s.order.targets,
        risk: s.order.risk || null,
        sl_basis: s.order.sl_basis || '',
        sl_tight: !!s.order.sl_tight,
        trail: s.order.trail || null,
        grade: s.grade,
        selective: s.selective,
        counter_trend: s.counter_trend,
        row: s.row,
        trend_tf: s.trend_tf,
        decision_tf: s.decision_tf,
        entry_tf: s.entry_tf,
        management: s.management,
        checklist: s.checklist,
        verdict: !r ? 'unreviewed' : r.verdict === 'take' ? 'take' : r.verdict === 'take_small' ? 'take_small' : 'wait',
        confidence: r && ['cao', 'vừa', 'thấp'].includes(r.confidence) ? r.confidence : '',
        note: r ? str(r.note) : '',
        exit_early_if: r ? str(r.exit_early_if) : '',
        score: s.score,
        confluence: s.confluence || [],
      };
    });
  }

  function parseJsonObj(text) {
    const clean = text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    try { return JSON.parse(clean); } catch (e) {
      const a = clean.indexOf('{');
      const b = clean.lastIndexOf('}');
      if (a >= 0 && b > a) {
        try { return JSON.parse(clean.slice(a, b + 1)); } catch (e2) { /* rơi xuống null */ }
      }
    }
    return null;
  }

  function parseLevels(rawLevels, known) {
    const real = (p) => known.some((k) => Math.abs(k - p) <= Math.abs(p) * 0.0005);
    return arr(rawLevels)
      .map((x) => ({ price: numOrNull(x && x.price), why: str(x && x.why) }))
      .filter((x) => x.price !== null && real(x.price))
      .slice(0, 3);
  }

  function parseScenarios(rawScenarios) {
    return arr(rawScenarios)
      .slice(0, 3)
      .map((s) => ({
        name: str(s && s.name),
        direction: s && s.direction === 'bear' ? 'bear' : 'bull',
        condition: str(s && s.condition),
        target: str(s && s.target),
        invalidation: str(s && s.invalidation),
      }))
      .filter((s) => s.name || s.condition);
  }

  // ===================== 5 CÂU TRƯỚC KHI BẤM NÚT =====================
  const CHECK5 = [
    ['dong_lon', 'Dòng lớn'],
    ['o_dau', 'Ở đâu'],
    ['chuyen_quyen', 'Chuyển quyền chưa'],
    ['dang_cuoc', 'Đang cược gì'],
    ['chet_o_dau', 'Kèo fail ở đâu'],
  ];
  const PRESS_TEXT = { hap_thu: 'có dấu hiệu hấp thụ', can_kiet: 'lực ép đang cạn', con_lay_them_dat: 'bên ép vẫn lấy thêm đất', chua_ro: 'lực ép chưa rõ' };
  const HOLD_TEXT = { chua_phan_cong: 'chưa phản công', da_phan_cong_chua_bi_thu: 'đã phản công, chưa bị test', dang_bi_thu: 'đang bị test lại', da_giu_dat: 'đã giữ được đất', giu_dat_bi_pha: 'giữ đất thất bại' };

  // Bản do code viết: dùng khi AI không trả lời hoặc bỏ sót câu
  function checkFromCode(snap) {
    const y = snap.system;
    const x = y.context;
    const t = { bullish: 'tăng', bearish: 'giảm', neutral: 'chưa rõ' };
    const big = `W1 ${t[y.bias]}, D1 ${t[y.daily_bias || y.bias]}`;
    if (!x) return { dong_lon: `${big}.`, o_dau: 'Chưa có kèo để xét.', chuyen_quyen: 'Chưa có kèo để xét.', dang_cuoc: 'Chưa có gì để cược, đứng ngoài.', chet_o_dau: 'Chưa vào thì chưa có điểm chết.' };
    const tf = x.entry_tf && x.control[x.entry_tf] ? x.entry_tf : Object.keys(x.control)[0];
    const c = x.control[tf];
    const z = x.zone_behind;
    const r = x.room_ahead;
    const word = x.side === 'buy' ? 'BUY' : 'SELL';
    return {
      dong_lon: `${big}; kèo ${word} ${x.counter_trend ? 'ngược dòng lớn' : y.bias === 'neutral' ? 'chưa có dòng W1 để tựa' : 'không ngược dòng lớn'}.`,
      o_dau: `${z ? `Tựa vào mốc ${z.price} (cách ${z.dist_atr} ATR D1)` : 'Đang ở giữa đường, không tựa mốc đáng kể nào'}; ${r ? `cản trước ${r.price}${r.r !== undefined ? ` (còn ${r.r}R)` : ''}` : 'chưa thấy cản đáng kể phía trước'}.`,
      chuyen_quyen: c ? `${tf}: ${PRESS_TEXT[c.suc_ep]}, ${HOLD_TEXT[c.phan_cong]}.` : 'Chưa đủ nến để đọc.',
      dang_cuoc: x.status === 'khong_co_keo' ? 'Chưa có kèo, đứng ngoài.' : `Cược ${word} tiếp diễn${x.entry_tf ? ` từ khung ${x.entry_tf}` : ''}. ${x.next_step || 'Điều kiện hệ thống đã đủ.'}`,
      chet_o_dau: `${c && c.moc_giu_dat !== undefined ? `Cảnh báo sớm khi mất ${c.moc_giu_dat}; ` : ''}${x.sl !== undefined ? `SL ${x.status === 'ready' ? '' : 'dự kiến '}${x.sl}.` : 'chưa xác định được SL.'}`,
    };
  }

  function mergeCheck(base, over) {
    const out = {};
    CHECK5.forEach(([k]) => { out[k] = str(over && over[k]).trim() || base[k]; });
    return out;
  }

  function renderCheck5(r) {
    if (!r.checklist5) return '';
    const side = r.check_side ? ` · kèo ${r.check_side.toUpperCase()}` : '';
    return `<div class="ai-sec">5 câu trước khi bấm nút${esc(side)}${mark(r, 'checklist5')}</div>
      <div class="ai-layer">${CHECK5.map(([k, label], i) => `<div><b>${i + 1}. ${label}:</b> ${esc(r.checklist5[k])}</div>`).join('')}</div>`;
  }

  function parseResult(text, snap, extraText, prevResult) {
    const obj = parseJsonObj(text);
    if (!obj || typeof obj !== 'object') throw new Error('Không đọc được JSON từ Gemini (có thể bị cắt giữa chừng).');

    const known = knownPrices(snap).concat(numbersIn(extraText));
    const tf = obj.timeframes && typeof obj.timeframes === 'object' ? obj.timeframes : {};
    const timeframes = {};
    const states = {};
    TF_KEYS.forEach((k) => {
      timeframes[k] = str(tf[k]);
      states[k] = (snap.timeframes[k] && snap.timeframes[k].state) || '';
    });
    const L = obj.layers && typeof obj.layers === 'object' ? obj.layers : {};
    const age = snap.data_freshness ? snap.data_freshness.forming_candle_age_minutes : null;
    const stale = age !== null && age > STALE_MIN;
    const kz = typeof AiKeyZones !== 'undefined'
      ? AiKeyZones.finalize(snap.system.key_zones, obj.zone_reviews, prevResult && prevResult.key_zones, snap.current_price)
      : null;
    return {
      v: RESULT_VERSION,
      bias: snap.system.bias, // do code quyết định (W1)
      daily_tf: snap.system.daily_tf || 'D1',
      daily_bias: snap.system.daily_bias || snap.system.bias, // do code quyết định (D1)
      alignment: snap.system.alignment,
      out_of_phase: snap.system.out_of_phase,
      anchor_tf: snap.system.anchor_tf,
      early_warning: snap.system.early_warning || null, // do code quyết định
      warning_note: str(obj.warning_note),
      sideway: snap.system.sideway || null, // do code quyết định
      sideway_note: str(obj.sideway_note),
      stale,
      confidence: Math.max(0, Math.min(100, Math.round(Number(obj.confidence) || 0))),
      checklist5: mergeCheck(checkFromCode(snap), obj.checklist5),
      check_side: snap.system.context ? snap.system.context.side : '',
      summary: str(obj.summary),
      day_plan: str(obj.day_plan),
      layers: {
        macro: str(L.macro),
        swing: str(L.swing),
        entry: str(L.entry),
      },
      timeframes,
      states,
      orders: buildOrders(snap, obj.setup_reviews, stale),
      watchlist: snap.system.watchlist,
      waiting_for: arr(obj.waiting_for).slice(0, 3).map(str),
      key_zones: kz, // vùng dải do code quyết định, AI chỉ nhận xét theo id
      key_levels: kz ? AiKeyZones.toLevels(kz) : {
        support: parseLevels(obj.key_levels && obj.key_levels.support, known),
        resistance: parseLevels(obj.key_levels && obj.key_levels.resistance, known),
      },
      scenarios: parseScenarios(obj.scenarios),
      risks: arr(obj.risks).slice(0, 3).map(str),
      changes_vs_previous: str(obj.changes_vs_previous),
    };
  }

  // ===================== TIẾT KIỆM TOKEN =====================
  // Bản gửi cho AI: CHỈ bỏ thứ trống hoặc trùng, giữ nguyên toàn bộ nến, nhịp RSI, pivot, checklist
  function prune(v) {
    if (Array.isArray(v)) return v.map(prune);
    if (!v || typeof v !== 'object') return v;
    const out = {};
    Object.keys(v).forEach((k) => {
      if (v[k] === null || v[k] === undefined || v[k] === '') return;
      out[k] = prune(v[k]);
    });
    return out;
  }

  function slimSnapshot(snap) {
    const s = prune(JSON.parse(JSON.stringify(snap)));
    if (s.system) { delete s.system.early_entries; delete s.system.two_frame; }
    Object.values(s.timeframes || {}).forEach((f) => {
      const rows = f.recent_candles && f.recent_candles.rows;
      // last_closed trùng dòng cuối recent_candles
      if (rows && rows.length && f.last_closed) delete f.last_closed;
    });
    return s;
  }

  // Dấu vân tay những gì làm đổi kế hoạch: xu hướng, setup, bước theo dõi, cảnh báo sớm, sideway
  function fingerprint(snap, id) {
    const y = snap.system;
    return JSON.stringify([
      y.bias, y.daily_bias, y.alignment,
      y.setups.map((x) => [x.id, x.order.sl]),
      y.watchlist.filter((w) => w.phase >= 3).map((w) => [w.id, w.phase]).sort(),
      y.early_warning && y.early_warning.level,
      y.sideway && y.sideway.degree,
      snap.trend_reference,
      y.context && Object.entries(y.context.control).map(([tf, c]) => [tf, c.suc_ep, c.phan_cong]),
      (collab[id] || []).map((n) => n.at),
    ]);
  }

  const SKIP_MAX_MS = 4 * HOUR; // quá lâu thì vẫn hỏi lại AI
  function unchanged(id, snap) {
    const s = state[id] || {};
    if (!settings.skipSame || !(history[id] || []).length || !s.aiAt || Date.now() - s.aiAt > SKIP_MAX_MS) return false;
    const h1 = snap.timeframes.H1 && snap.timeframes.H1.atr14;
    return !!h1 && Math.abs(snap.current_price - s.aiPrice) < 0.6 * h1 && s.aiFp === fingerprint(snap, id);
  }

  // ===================== LỆNH ĐANG CHẠY (xem ai-positions.js) =====================
  const fmtR = (r) => `${r > 0 ? '+' : ''}${r}R`;
  const sideText = (p) => `${p.side.toUpperCase()} ${p.tf}`;

  const EARLY = '#som';
  const earlyScan = {}; // id -> kết quả lần quét vào sớm gần nhất (để biết nó có chạy)
  function earlyStatus(id) {
    const s = earlyScan[id];
    if (!s) return 'Chưa quét lần nào từ khi mở app: bấm phân tích để quét.';
    if (s.missing) return 'Chưa quét được: file ai-indicators.js đang chạy là bản cũ.';
    if (s.closed) return `Quét lúc ${fmtTime(s.at)}: nến đã cũ ${s.age} phút (thị trường có thể đóng cửa), không ghi lệnh.`;
    return `Quét lúc ${fmtTime(s.at)}: ${s.n ? `${s.n} tín hiệu đủ điều kiện` : 'chưa có kèo nào đủ 3 điều kiện (đã hồi đủ, giữ được đất, RSI qua EMA9)'}.`;
  }

  function registerEarly(id, snap) {
    const age = snap.data_freshness ? snap.data_freshness.forming_candle_age_minutes : null;
    const closed = age !== null && age > STALE_MIN;
    const found = snap.system.early_entries;
    earlyScan[id] = { at: Date.now(), age, closed, missing: !found, n: (found || []).length };
    if (closed) return;
    const opened = AiPositions.register(id + EARLY, snap.system.early_entries, Date.now());
    if (settings.notify && typeof NotificationsModule !== 'undefined') {
      opened.forEach((p) => NotificationsModule.notify(`AI · ${id}`, `Vào sớm (nếu có trực giác): ${sideText(p)} vào ${p.entry}, SL ${p.sl}`));
    }
  }

  function renderEarly(id) {
    const b = AiPositions.get(id + EARLY);
    const done = b.closed.filter((p) => p.res !== 'huy');
    const line = (name, s) => `<div class="ai-p ms-muted">${name}: ${s.n ? `${s.n} lệnh đã đóng · ${s.win} lãi / ${s.loss} không lãi · tổng ${esc(fmtR(s.totalR))} · TB ${esc(fmtR(s.expR))}/lệnh` : 'chưa có lệnh đóng'}</div>`;
    return `<div class="ai-sec">Vào sớm (nếu có trực giác)</div>
      <div class="ai-p ms-muted">Ít bằng chứng hơn setup chuẩn.</div>
      <div class="ai-p"><b>Loại giữ đất</b>: 3 khung như cũ, chưa cần cấu trúc hệ thống, SL sau mốc giữ đất.</div>
      <div class="ai-p">${esc(earlyStatus(id))}</div>
      ${b.open.map((p) => `<div class="ai-order ${p.side}">
        <div class="ai-order-top"><span class="ai-side ${p.side}">${esc(sideText(p))}</span>
          <span class="ai-chip"><b>${esc(fmtR(AiPositions.rAt(p, p.last)))}</b></span>
          <span class="ai-chip">Cao nhất ${esc(fmtR(p.mfe))}</span>
          <button class="ai-copy" data-act="dropEarly" data-key="${esc(p.key)}">Bỏ theo dõi</button></div>
        <div class="ai-order-px"><span>Vào <b>${esc(p.entry)}</b></span><span>SL <b class="sl">${esc(p.sl)}</b></span>
          ${p.tps.map((t, n) => `<span>TP${n + 1} ${esc(t.price)} (${esc(t.r)}R)</span>`).join('')}</div>
        <div class="ms-muted">Mở ${fmtTime(p.openedAt * 1000)} · SL gốc ${esc(p.sl0)}</div>
        ${AiPositions.stalled(p) ? '<div class="ai-err">⚠ Giá đang ì, chưa lấy thêm đất.</div>' : ''}
      </div>`).join('')}
      ${line('Giữ đất', AiPositions.stats(id + EARLY))}
      ${line('Setup chuẩn', AiPositions.stats(id))}
      ${done.length ? `<details><summary>Lệnh giữ đất đã đóng</summary>${done.slice(-10).reverse().map((p) =>
        `<div class="ai-p">${esc(sideText(p))} vào ${esc(p.entry)} → ${p.res === 'tp' ? 'TP' : 'SL'} ${esc(p.exit)} · <b>${esc(fmtR(p.r))}</b> · ${fmtTime(p.closedAt * 1000)}</div>`).join('')}</details>` : ''}
      ${renderTwo(id)}`;
  }

  const TWOF = '#2k';
  const twoScan = {};
  function registerTwo(id, snap) {
    const found = snap.system.two_frame;
    twoScan[id] = { at: Date.now(), missing: !found };
    if (!found) return;
    const added = AiPositions.syncBuilt(id + TWOF, found, Math.floor(Date.now() / 1000));
    if (settings.notify && typeof NotificationsModule !== 'undefined') {
      added.filter((p) => !p.hist).forEach((p) => NotificationsModule.notify(`AI · ${id}`, `Vào sớm 2 khung: ${sideText(p)} ${p.decision_tf}/${p.tf} vào ${p.entry}, SL ${p.sl}`));
    }
  }

  function renderTwo(id) {
    const b = AiPositions.get(id + TWOF);
    const s = twoScan[id];
    const done = b.closed.filter((p) => p.res !== 'huy');
    const sum = (x) => (x && x.n ? `${x.n} lệnh đã đóng · ${x.win} lãi / ${x.loss} không lãi · tổng ${esc(fmtR(x.totalR))} · TB ${esc(fmtR(x.expR))}/lệnh` : 'chưa có lệnh đóng');
    const state = !s ? 'Chưa quét từ khi mở app: bấm phân tích để quét.'
      : s.missing ? 'Chưa quét được (file ai-indicators.js cũ hoặc lỗi).'
      : `Quét lúc ${fmtTime(s.at)}: ${b.open.length ? `${b.open.length} lệnh đang chạy` : 'không có lệnh nào đang chạy'}.`;
    return `<div class="ai-p"><b>Loại 2 khung</b> (quyết định + entry): không xét khung xu hướng, có thể ngược dòng lớn.</div>
      <div class="ai-p">${esc(state)}</div>
      ${b.open.slice().sort((x, y) => y.openedAt - x.openedAt).map((p) => `<div class="ai-order ${p.side}">
        <div class="ai-order-top"><span class="ai-side ${p.side}">${esc(sideText(p))}</span>
          <span class="ai-chip">${esc(p.decision_tf)} → ${esc(p.tf)} · ${p.struct === 'thường' ? 'phá CHoCH' : 'cấu trúc hệ thống'}</span>
          <span class="ai-chip"><b>${esc(fmtR(AiPositions.rAt(p, p.last)))}</b></span>
          <button class="ai-copy" data-act="dropTwo" data-key="${esc(p.key)}">Bỏ theo dõi</button></div>
        <div class="ai-order-px"><span>Vào <b>${esc(p.entry)}</b></span><span>SL <b class="sl">${esc(p.sl)}</b></span>
          ${p.tps.map((t, n) => `<span>TP${n + 1} ${esc(t.price)} (${esc(t.r)}R)</span>`).join('')}</div>
        <div class="ms-muted">Tín hiệu ${fmtTime(p.openedAt * 1000)} · SL gốc ${esc(p.sl0)}${p.hist ? ' · tín hiệu cũ, giá đã đi từ điểm vào' : ''}</div>
        ${AiPositions.stalled(p) ? '<div class="ai-err">⚠ Giá đang ì, chưa lấy thêm đất.</div>' : ''}
      </div>`).join('')}
      <div class="ai-p ms-muted">2 khung, ghi từ lúc dùng: ${sum(AiPositions.stats(id + TWOF))}</div>
      <div class="ai-p ms-muted">2 khung, chạy lại quá khứ (300 nến mỗi khung entry, chưa trừ phí): ${sum(b.replay)}</div>
      ${done.length ? `<details><summary>Lệnh 2 khung đã đóng</summary>${done.slice(-10).reverse().map((p) =>
        `<div class="ai-p">${esc(sideText(p))} ${esc(p.tf)} vào ${esc(p.entry)} → ${p.res === 'tp' ? 'TP' : 'SL'} ${esc(p.exit)} · <b>${esc(fmtR(p.r))}</b> · ${fmtTime(p.closedAt * 1000)}</div>`).join('')}</details>` : ''}`;
  }

  async function refreshPositions(id) {
    await AiPositions.update(id + TWOF);
    await AiPositions.update(id + EARLY);
    const ev = await AiPositions.update(id);
    if (settings.notify && typeof NotificationsModule !== 'undefined') {
      ev.closed.filter((p) => p.res !== 'huy').forEach((p) =>
        NotificationsModule.notify(`AI · ${id}`, `${sideText(p)} vào ${p.entry}: ${p.res === 'tp' ? 'đạt TP' : 'chạm SL'} ${p.exit} (${fmtR(p.r)})`));
      ev.moved.forEach((p) => NotificationsModule.notify(`AI · ${id}`, `${sideText(p)} vào ${p.entry}: dời SL về ${p.sl}`));
    }
    return ev;
  }

  let posCheckedAt = 0;
  async function watchPositions() {
    if (running || Date.now() - posCheckedAt < 60000) return;
    posCheckedAt = Date.now();
    for (const s of SYMBOLS) {
      try {
        await AiPositions.seed(s.id, history[s.id]);
        if (AiPositions.get(s.id).open.length || AiPositions.get(s.id + EARLY).open.length || AiPositions.get(s.id + TWOF).open.length) {
          await refreshPositions(s.id);
          if (!panel || !panel.querySelector('#aiBody details[open]:not(.kz)')) render(); // đang mở mục xem thì không vẽ lại
        }
      } catch (e) { console.warn('[AI] theo dõi lệnh lỗi', s.id, e); }
    }
  }

  function renderPositions(id) {
    const b = AiPositions.get(id);
    const st = AiPositions.stats(id);
    if (!b.open.length && !b.closed.length) return '';
    let html = b.open.length ? '<div class="ai-sec">Lệnh đang chạy</div>' : '';
    html += b.open.map((p) => {
      const r = AiPositions.rAt(p, p.last);
      const passed = p.tps.filter((t) => p.filled && p.mfe >= t.r).length;
      return `<div class="ai-order ${p.side}">
        <div class="ai-order-top">
          <span class="ai-side ${p.side}">${esc(sideText(p))}</span>
          <span class="ai-chip">${p.filled ? `<b>${esc(fmtR(r))}</b>` : 'Chờ khớp'}</span>
          <span class="ai-chip">Cao nhất ${esc(fmtR(p.mfe))}</span>
          <button class="ai-copy" data-act="dropPos" data-key="${esc(p.key)}">Bỏ theo dõi</button>
        </div>
        <div class="ai-order-px">
          <span>Vào <b>${esc(p.entry)}</b></span>
          <span>SL <b class="sl">${esc(p.sl)}</b></span>
          ${p.tps.map((t, n) => `<span>TP${n + 1} ${esc(t.price)} (${esc(t.r)}R)${n < passed ? ' ✓' : ''}</span>`).join('')}
        </div>
        <div class="ms-muted">Mở ${fmtTime(p.openedAt * 1000)} · SL gốc ${esc(p.sl0)} · dời theo cấu trúc ${esc(p.trailTf)} · giá ${esc(p.last)}</div>
        ${AiPositions.stalled(p) ? `<div class="ai-err">⚠ Đã ${AiPositions.heldBars(p)} nến ${esc(p.tf)} mà chưa lấy được 0.5R: xem lại câu cược.</div>` : ''}
        ${p.best.entry !== p.entry ? `<div class="ms-muted">Entry đẹp nhất từng đủ điều kiện: <b>${esc(p.best.entry)}</b> (${fmtTime(p.best.at * 1000)})</div>` : ''}
      </div>`;
    }).join('');
    if (st.n) html += `<div class="ai-p ms-muted">Đã đóng ${st.n} lệnh: ${st.win} lãi / ${st.loss} không lãi · tổng ${esc(fmtR(st.totalR))} (chưa tính spread)${st.n ? ` · TB ${esc(fmtR(st.expR))}/lệnh, lãi TB ${esc(fmtR(st.avgWin))}, lỗ TB ${esc(fmtR(st.avgLoss))}` : ''}</div>`;
    const done = b.closed.filter((p) => p.res !== 'huy').slice(-10).reverse();
    if (done.length) {
      html += `<details><summary>Lệnh đã đóng gần đây</summary>${done.map((p) =>
        `<div class="ai-p">${esc(sideText(p))} vào ${esc(p.entry)} → ${p.res === 'tp' ? 'TP' : 'SL'} ${esc(p.exit)} · <b>${esc(fmtR(p.r))}</b> · cao nhất ${esc(fmtR(p.mfe))} · ${fmtTime(p.closedAt * 1000)}</div>`).join('')}</details>`;
    }
    return html;
  }

  // ===================== CHẠY PHÂN TÍCH =====================
  // Mốc tự động là đầu giờ (chu kỳ N giờ: các mốc cách nhau N giờ), không tính từ lần cập nhật trước
  const SLOT_DELAY = 10000; // chờ 10 giây sau đầu giờ cho nguồn kịp đóng nến
  const periodMs = () => Math.max(1, settings.intervalHours || 1) * HOUR;
  const slotOf = (ms) => Math.floor((ms - SLOT_DELAY) / periodMs());
  const nextSlotMs = (ms) => (slotOf(ms) + 1) * periodMs();

  function isDue(id) {
    if (!settings.enabled) return false;
    const s = state[id] || {};
    const now = Date.now();
    if (s.retryAt && now < s.retryAt) return false;
    const last = s.dataAt || s.lastOkAt; // lúc BẮT ĐẦU lấy số liệu của lần trước
    return !last || slotOf(now) > slotOf(last);
  }

  async function runSymbol(id, manual) {
    progress = `${id}: đang tải nến...`;
    render();
    const startedAt = Date.now();
    const snap = await AiIndicators.buildSnapshot(id);
    const list = history[id] || [];
    const age = snap.data_freshness ? snap.data_freshness.forming_candle_age_minutes : null;

    if (!manual && age !== null && age !== undefined && age > STALE_MIN) {
      registerEarly(id, snap); // chỉ cập nhật trạng thái, không ghi lệnh
      registerTwo(id, snap); // lệnh còn chạy trong quá khứ vẫn hiện khi thị trường đóng cửa
      state[id] = {
        ...(state[id] || {}),
        lastOkAt: Date.now(),
        dataAt: startedAt,
        retryAt: 0,
        lastError: null,
        note: `Thị trường có vẻ đóng cửa (nến ${snap.data_freshness.fastest_timeframe} cuối cách ${age} phút) - giữ nhận định cũ, không gọi AI.`,
      };
      return;
    }

    await AiPositions.seed(id, list);
    await refreshPositions(id); // chấm TP / SL, dời SL: không tốn token
    registerEarly(id, snap); // code ghi ngay, kể cả khi bỏ qua AI
    registerTwo(id, snap);
    if (!manual && unchanged(id, snap)) {
      state[id] = {
        ...(state[id] || {}), lastOkAt: Date.now(), dataAt: startedAt, retryAt: 0, lastError: null,
        note: `Thị trường chưa đổi đáng kể từ ${fmtTime(state[id].aiAt)} - giữ nhận định, không gọi AI (tiết kiệm token).`,
      };
      return;
    }

    progress = `${id}: đang hỏi Gemini...`;
    render();
    const prev = list[0] || null;
    const prevAi = list.find((h) => h.source !== 'code') || null;
    let result;
    let usedModel = 'chỉ có code';
    let aiError = '';
    try {
      result = await callGemini(snap, prevAi, id);
      usedModel = result.model_used;
    } catch (err) {
      aiError = err.message || String(err);
      result = parseResult(AiFallback.stub(snap), snap, '', prevAi && prevAi.result);
    }
    const hasCollab = (collab[id] || []).length > 0;
    const entry = {
      at: Date.now(),
      source: aiError ? 'code' : hasCollab ? 'ai+human' : 'ai',
      model: usedModel,
      price: snap.current_price,
      result,
      snapshot: snap,
    };
    // chỉ giữ snapshot của lần mới nhất; không chồng nhiều bản "chỉ có code"
    const older = list.filter((h) => !(aiError && h.source === 'code'));
    history[id] = [entry, ...older.map(({ snapshot, ...rest }) => rest)].slice(0, HISTORY_MAX);
    state[id] = {
      ...(state[id] || {}), lastOkAt: Date.now(), dataAt: startedAt, retryAt: 0, lastError: null,
      note: aiError ? `AI không trả lời, đang dùng bản code. ${aiError}` : '',
      aiAt: aiError ? 0 : Date.now(), aiPrice: snap.current_price, aiFp: fingerprint(snap, id),
    };
    const hadSide = new Set(AiPositions.get(id).open.map((p) => p.side));
    AiPositions.register(id, result.orders, entry.at);
    await refreshPositions(id);
    if (view.sym === id) view.sel = 0;


if (settings.notify && typeof NotificationsModule !== 'undefined') {
  const title = `AI · ${id}`;

  if (prev && prev.result.bias !== result.bias) {
    NotificationsModule.notify(title, `Xu hướng ${result.anchor_tf} đổi: ${BIAS[prev.result.bias].text} → ${BIAS[result.bias].text}`);
  } else if (prev && prev.result.daily_bias && result.daily_bias && prev.result.daily_bias !== result.daily_bias) {
    NotificationsModule.notify(title, `Xu hướng D1 đổi: ${BIAS[prev.result.daily_bias].text} → ${BIAS[result.daily_bias].text}`);
  }

  const old = new Set(((prev && prev.result.orders) || []).map((o) => o.id));

  result.orders
    .filter((o) => o.verdict !== 'wait' && !old.has(o.id) && !hadSide.has(o.side))
    .forEach((o) => NotificationsModule.notify(title, `Setup mới: ${o.side.toUpperCase()} ${o.entry_tf} vào ${o.entry}, SL ${o.sl} (hạng ${o.grade})${o.verdict === 'unreviewed' ? ' · AI chưa duyệt' : ''}`));

  // Báo sớm: dòng vừa vào bước 4
  // Cấu trúc thường khung entry đã theo chiều, chỉ còn chờ cấu trúc hệ thống
  const oldWatch = new Set(
    ((prev && prev.result.watchlist) || [])
      .filter((w) => w.phase >= 4)
      .map((w) => w.id)
  );

  (result.watchlist || [])
    .filter((w) => w.phase >= 4 && !oldWatch.has(w.id))
    .forEach((w) =>
      NotificationsModule.notify(
        title,
        `Theo dõi sát: ${w.side.toUpperCase()} ${w.entry_tf} (${w.trend_tf} → ${w.decision_tf || '?'}): ${w.next_step || ''}`
      )
      
    );
          const ew = result.early_warning;
      const pew = prev && prev.result.early_warning;
      if (ew && ew.level >= 2 && (!pew || ew.level > pew.level || pew.main_trend !== ew.main_trend)) {
        NotificationsModule.notify(title, `${WARN_TEXT[ew.level]} (xu hướng chính ${ew.main_trend === 'up' ? 'tăng' : 'giảm'}): ${(ew.reasons || [])[0] || ''}`);
      }
}

  }

  async function runDue(manual, onlyId) {
    if (running) {
      if (onlyId && onlyId !== runningId && !queued.includes(onlyId)) { queued.push(onlyId); render(true); }
      return;
    }
    if (!getKey()) { render(); return; }
    const jobs = onlyId ? [onlyId] : SYMBOLS.map((s) => s.id).filter((id) => isDue(id));
    if (!jobs.length) return;
    running = true;
    try {
      for (let k = 0; k < jobs.length; k++) {
        const id = jobs[k];
        runningId = id;
        queued = queued.filter((x) => x !== id);
        progress = `${id}: đang chuẩn bị...`;
        render(true);
        try {
          await runSymbol(id, manual);
        } catch (err) {
          console.warn('[AI] lỗi', id, err);
          let wait = RETRY_MS;
          if (err.status === 403 || err.status === 404) wait = HOUR;
          if (err.status === 429) {
            if (err.quotaScope === 'day') wait = Math.max(HOUR, nextPtMidnightMs() - Date.now());
            else if (err.quotaScope === 'minute') wait = Math.max(65000, Math.ceil(err.retrySec || 60) * 1000);
            else wait = RETRY_429_MS;
          }
          state[id] = { ...(state[id] || {}), retryAt: Date.now() + wait, lastError: err.message || String(err) };
          if (err.status === 429 && err.quotaScope === 'day') {
            queued = [];
            saveState();
            saveHistory();
            break;
          }
        }
        saveState();
        saveHistory();
        render();
        if (k < jobs.length - 1) await sleep(2000);
      }
    } finally {
      running = false;
      runningId = '';
      progress = '';
      render(true);
      const next = queued.shift();
      if (next) runDue(true, next);
    }
  }

  function tick() {
    if (!getKey() || document.hidden || !settings.enabled) return;
    runDue(false);
  }

  // ===================== TRAO ĐỔI KỊCH BẢN & ĐỒNG BỘ HÀNG NGÀY =====================
  async function chatData(id) {
    const c = snapCache[id];
    if (c && Date.now() - c.at < SNAP_TTL) return c.snap;
    const snap = await AiIndicators.buildSnapshot(id);
    snapCache[id] = { at: Date.now(), snap };
    return snap;
  }

  function structSl(snap, tf, side) {
    const t = snap.timeframes && snap.timeframes[tf];
    if (!t || !t.structure) return null;
    const buy = side === 'buy';
    const atr = Number(t.atr14) || 0;
    const buf = (typeof AiIndicators !== 'undefined' && AiIndicators.CFG.slBufferAtr) || 0.2;
    const rnd = (v) => Number(v.toFixed(Math.abs(v) >= 10 ? 2 : 4));
    if (t.structure.trend === (buy ? 'up' : 'down') && t.structure.key_level !== null) {
      const lvl = t.structure.sl_level != null ? t.structure.sl_level : t.structure.key_level;
      return { price: rnd(lvl + (buy ? -1 : 1) * buf * atr), basis: `cấu trúc hệ thống ${tf} gần nhất (${lvl})`, structural: true, atr };
    }
    const pv = [...(t.structure.recent_pivots || [])].reverse().find((p) => p.type === (buy ? 'low' : 'high'));
    return pv ? { price: rnd(pv.price + (buy ? -1 : 1) * buf * atr), basis: `${buy ? 'đáy' : 'đỉnh'} gần nhất ${tf} (cấu trúc chưa hình thành)`, structural: false, atr } : null;
  }

  function checkPlan(p, snap, userText) {
    if (!p || typeof p !== 'object' || (p.side !== 'buy' && p.side !== 'sell')) return null;
    const allSetups = snap.system.setups || [];
    const setup = allSetups.find((s) => s.id === p.setup_id && s.side === p.side);
    const anchor = snap.system.bias;
    const buy = p.side === 'buy';
    const etf = TF_KEYS.includes(p.entry_tf) ? p.entry_tf : setup ? setup.entry_tf : '';
    const base = {
      side: p.side,
      phase: str(p.phase),
      entry_tf: etf,
      confidence: ['cao', 'vừa', 'thấp'].includes(p.confidence) ? p.confidence : '',
      counter: anchor === (buy ? 'bearish' : 'bullish'),
      setup_id: setup ? setup.id : '',
      sl_rule: str(p.sl_rule),
      trigger: str(p.trigger),
      invalidation: str(p.invalidation),
      management: str(p.management),
    };
    if (setup) {
      return {
        ...base, ready: true,
        from: setup.order.entry, to: setup.order.entry, sl: setup.order.sl, sl_basis: setup.order.sl_basis || '',
        risk: setup.order.risk || null,
        targets: setup.order.targets.map((t) => ({ price: t.price, r: t.r })),
        management: setup.management.join(' '),
        problems: [],
      };
    }
    const a = numOrNull(p.entry_from);
    const b = numOrNull(p.entry_to);
    const from = a === null ? b : b === null ? a : Math.min(a, b);
    const to = a === null ? b : b === null ? a : Math.max(a, b);
    let sl = numOrNull(p.sl);
    const tnums = arr(p.targets).map(numOrNull).filter((x) => x !== null).slice(0, 3);
    const problems = [];
    let slBasis = '';
    const sug = etf ? structSl(snap, etf, p.side) : null;
    if (sug) {
      if (sl === null) { sl = sug.price; slBasis = 'tự tính'; }
      else if (sug.structural && (buy ? sl > sug.price : sl < sug.price)) problems.push(`SL nằm bên trong cấu trúc ${etf}; SL theo cấu trúc hệ thống là ${sug.price}.`);
    }
    const known = knownPrices(snap).concat(numbersIn(userText));
    const real = (v) => known.some((k) => Math.abs(k - v) <= Math.abs(v) * 0.0005);
    if (sl === null && !base.sl_rule) problems.push('Kế hoạch chưa nói đặt SL ở đâu (hãy nêu khung vào lệnh).');
    else if (sl !== null && from !== null && (buy ? sl >= from : sl <= to)) problems.push('SL đặt sai phía so với vùng vào.');
    if (from !== null && tnums.some((t) => (buy ? t <= to : t >= from))) problems.push('Có mục tiêu nằm sai phía so với vùng vào.');
    const odd = [from, to, ...(slBasis ? [] : [sl]), ...tnums].filter((v, i, list) => v !== null && !real(v) && list.indexOf(v) === i);
    if (odd.length) problems.push(`Giá không thấy trong dữ liệu hay tin nhắn của bạn, hãy tự kiểm tra: ${odd.join(', ')}.`);
    // risk tính theo đầu vùng vào xa SL nhất (thận trọng)
    const ref = buy ? to : from;
    let risk = null;
    let targets = tnums.map((t) => ({ price: t, r: null }));
    if (ref !== null && sl !== null && Math.abs(ref - sl) > 0) {
      const d = Math.abs(ref - sl);
      risk = {
        dist: Number(d.toFixed(Math.abs(d) >= 10 ? 2 : 4)),
        pct: Number(((d / Math.abs(ref)) * 100).toFixed(3)),
        atr_mult: sug && sug.atr ? Number((d / sug.atr).toFixed(2)) : null,
      };
      targets = tnums.map((t) => ({ price: t, r: Number((Math.abs(t - ref) / d).toFixed(2)) }));
    }
    return { ...base, ready: false, from, to, sl, sl_basis: slBasis, risk, targets, problems };
  }

  function parseDailyUpdate(raw, snap, userText) {
    if (!raw || typeof raw !== 'object' || raw.should_update !== true) return null;
    const known = knownPrices(snap).concat(numbersIn(userText));
    const tfs = {};
    if (raw.timeframes && typeof raw.timeframes === 'object') {
      TF_KEYS.forEach((k) => {
        const val = str(raw.timeframes[k]).trim();
        if (val) tfs[k] = val;
      });
    }
    let layers = null;
    if (raw.layers && typeof raw.layers === 'object') {
      const l = {};
      ['macro', 'swing', 'entry'].forEach((k) => {
        const val = str(raw.layers[k]).trim();
        if (val) l[k] = val;
      });
      if (Object.keys(l).length) layers = l;
    }
    const zoneNotes = Array.isArray(raw.zone_notes) && raw.zone_notes.length ? raw.zone_notes.slice(0, 6) : null;
    const traders = Array.isArray(raw.trader_zones) && typeof AiKeyZones !== 'undefined'
      ? AiKeyZones.parseTraderZones(raw.trader_zones, known)
      : null;
    const hasZones = !!((zoneNotes && zoneNotes.length) || (traders && traders.length));
    const waiting = Array.isArray(raw.waiting_for) ? raw.waiting_for.slice(0, 3).map(str).filter(Boolean) : null;
    const scenarios = Array.isArray(raw.scenarios) ? parseScenarios(raw.scenarios) : null;
    const risks = Array.isArray(raw.risks) ? raw.risks.slice(0, 3).map(str).filter(Boolean) : null;
    const conf = raw.confidence !== null && raw.confidence !== undefined && raw.confidence !== ''
      ? Math.max(0, Math.min(100, Math.round(Number(raw.confidence) || 0)))
      : null;
    const summary = str(raw.summary).trim() || null;
    const dayPlan = str(raw.day_plan).trim() || null;
    const check5 = raw.checklist5 && typeof raw.checklist5 === 'object' && CHECK5.some(([k]) => str(raw.checklist5[k]).trim()) ? raw.checklist5 : null;
    const hasContent = check5 || summary || dayPlan || layers || Object.keys(tfs).length || waiting || hasZones || scenarios || risks || conf !== null;
    if (!hasContent) return null;
    return {
      should_update: true,
      reason: str(raw.reason).trim() || 'Tinh chỉnh theo trao đổi AI + Trader',
      collab_note: str(raw.collab_note).trim() || str(raw.reason).trim(),
      confidence: conf,
      checklist5: check5,
      summary,
      day_plan: dayPlan,
      layers,
      timeframes: Object.keys(tfs).length ? tfs : null,
      waiting_for: waiting,
      zone_notes: zoneNotes,
      trader_zones: traders && traders.length ? traders : null,
      scenarios,
      risks,
    };
  }

  function parseChat(text, snap, userText) {
    const obj = parseJsonObj(text);
    if (!obj || !str(obj.reply)) throw new Error('Không đọc được câu trả lời từ Gemini, hãy gửi lại.');
    return {
      reply: str(obj.reply),
      plans: arr(obj.plans).slice(0, 3).map((p) => checkPlan(p, snap, userText)).filter(Boolean),
      daily_update: parseDailyUpdate(obj.daily_update, snap, userText),
    };
  }

  function buildStatesFromSnap(snap) {
    const states = {};
    TF_KEYS.forEach((k) => {
      const tfObj = snap && snap.timeframes && snap.timeframes[k];
      states[k] = (tfObj && tfObj.state) || '';
    });
    return states;
  }

function applyDailyUpdate(id, upd, snap, plans) {
    if (!upd || !upd.should_update || !snap) return '';
    const list = history[id] || [];
    const prev = list[0] || null;
    const age = snap.data_freshness ? snap.data_freshness.forming_candle_age_minutes : null;
    const stale = age !== null && age > STALE_MIN;
    const agreedSetups = new Set(arr(plans).map((p) => p.setup_id).filter(Boolean));

    let nextResult;
    if (prev) {
      const r = prev.result;
      const oldOrders = new Map((r.orders || []).map((o) => [o.id, o]));
      const orders = buildOrders(snap, [], stale).map((o) => {
        const old = oldOrders.get(o.id);
        if (agreedSetups.has(o.id)) return { ...o, verdict: 'take', note: upd.reason };
        return old ? { ...o, verdict: old.verdict, note: old.note, confidence: old.confidence, exit_early_if: old.exit_early_if } : o;
      });
      nextResult = {
        ...r,
        v: RESULT_VERSION,
        bias: snap.system.bias,
        daily_tf: snap.system.daily_tf || 'D1',
        daily_bias: snap.system.daily_bias || snap.system.bias,
        alignment: snap.system.alignment,
        out_of_phase: snap.system.out_of_phase,
        anchor_tf: snap.system.anchor_tf,
        early_warning: snap.system.early_warning || null,
        sideway: snap.system.sideway || null,
        watchlist: snap.system.watchlist,
        states: buildStatesFromSnap(snap),
        layers: { ...(r.layers || { macro: '', swing: '', entry: '' }) },
        timeframes: { ...r.timeframes },
        orders,
        key_levels: {
          support: [...((r.key_levels && r.key_levels.support) || [])],
          resistance: [...((r.key_levels && r.key_levels.resistance) || [])],
        },
        waiting_for: [...(r.waiting_for || [])],
        scenarios: [...(r.scenarios || [])],
        risks: [...(r.risks || [])],
      };
    } else {
      const emptyTfs = {};
      TF_KEYS.forEach((k) => { emptyTfs[k] = ''; });
      const reviews = [...agreedSetups].map((sid) => ({ id: sid, verdict: 'take', note: upd.reason }));
      nextResult = {
        v: RESULT_VERSION,
        bias: snap.system.bias,
        daily_tf: snap.system.daily_tf || 'D1',
        daily_bias: snap.system.daily_bias || snap.system.bias,
        alignment: snap.system.alignment,
        out_of_phase: snap.system.out_of_phase,
        anchor_tf: snap.system.anchor_tf,
        early_warning: snap.system.early_warning || null,
        sideway: snap.system.sideway || null,
        sideway_note: '',
        stale,
        confidence: upd.confidence !== null ? upd.confidence : 65,
        summary: '',
        day_plan: '',
        layers: { macro: '', swing: '', entry: '' },
        timeframes: emptyTfs,
        states: buildStatesFromSnap(snap),
        orders: buildOrders(snap, reviews, stale),
        watchlist: snap.system.watchlist,
        waiting_for: [],
        key_levels: { support: [], resistance: [] },
        scenarios: [],
        risks: [],
        changes_vs_previous: '',
      };
    }

    if (upd.confidence !== null) nextResult.confidence = upd.confidence;
    // kèo đang xét đổi chiều thì bỏ 5 câu cũ, lấy lại từ số liệu mới
    const side = snap.system.context ? snap.system.context.side : '';
    const keep = prev && prev.result.check_side === side ? prev.result.checklist5 : null;
    nextResult.checklist5 = mergeCheck(mergeCheck(checkFromCode(snap), keep), upd.checklist5);
    nextResult.check_side = side;
    if (upd.summary) nextResult.summary = upd.summary;
    if (upd.day_plan) nextResult.day_plan = upd.day_plan;
    if (!nextResult.summary && nextResult.day_plan) nextResult.summary = nextResult.day_plan;
    if (upd.layers) {
      if (upd.layers.macro) nextResult.layers.macro = upd.layers.macro;
      if (upd.layers.swing) nextResult.layers.swing = upd.layers.swing;
      if (upd.layers.entry) nextResult.layers.entry = upd.layers.entry;
    }
    if (upd.timeframes) {
      TF_KEYS.forEach((k) => {
        if (upd.timeframes[k]) nextResult.timeframes[k] = upd.timeframes[k];
      });
    }
    if (upd.waiting_for && upd.waiting_for.length) nextResult.waiting_for = upd.waiting_for;
    if (typeof AiKeyZones !== 'undefined' && snap.system && snap.system.key_zones) {
      // làm mới vùng theo snapshot hiện tại, kế thừa nhận xét cũ, rồi áp nhận xét/vùng trader từ trao đổi
      let kz = AiKeyZones.finalize(snap.system.key_zones, [], prev && prev.result.key_zones, snap.current_price);
      kz = AiKeyZones.applyUpdate(kz, upd.zone_notes, upd.trader_zones);
      nextResult.key_zones = kz;
      nextResult.key_levels = AiKeyZones.toLevels(kz);
    }
    if (upd.scenarios && upd.scenarios.length) nextResult.scenarios = upd.scenarios;
    if (upd.risks && upd.risks.length) nextResult.risks = upd.risks;
    nextResult.changes_vs_previous = `Tinh chỉnh: ${upd.reason}`;

    const now = Date.now();
    const today = vnDate(now);
    const touchedNow = [];
    if (upd.summary) touchedNow.push('summary');
    if (upd.checklist5) touchedNow.push('checklist5');
    if (upd.day_plan) touchedNow.push('day_plan');
    if (upd.layers || upd.timeframes) touchedNow.push('layers');
    if ((upd.zone_notes && upd.zone_notes.length) || (upd.trader_zones && upd.trader_zones.length)) touchedNow.push('key_levels');
    if (upd.scenarios && upd.scenarios.length) touchedNow.push('scenarios');
    if (upd.risks && upd.risks.length) touchedNow.push('risks');
    if (agreedSetups.size || (upd.waiting_for && upd.waiting_for.length)) touchedNow.push('orders');
    const sameEntry = prev && vnDate(prev.at) === today && prev.source === 'ai+human';
    nextResult.touched = [...new Set([...(sameEntry ? (prev.result.touched || []) : []), ...touchedNow])];
    const edit = { at: now, reason: upd.reason };

    if (prev && vnDate(prev.at) === today && prev.source === 'ai+human') {
      prev.result = nextResult;
      prev.price = snap.current_price;
      prev.updatedAt = now;
      prev.model = modelPath(settings.model);
      prev.snapshot = snap;
      prev.edits = [...(prev.edits || []), edit].slice(-10);
    } else {
      const entry = {
        at: now,
        updatedAt: now,
        source: 'ai+human',
        model: modelPath(settings.model),
        price: snap.current_price,
        result: nextResult,
        snapshot: snap,
        edits: [edit],
      };
      history[id] = [entry, ...list.map(({ snapshot, ...rest }) => rest)].slice(0, HISTORY_MAX);
    }

    if (upd.collab_note) {
      const cur = collab[id] || [];
      const norm = (s) => s.toLowerCase().trim();
      const filtered = cur.filter((x) => norm(x.note) !== norm(upd.collab_note));
      collab[id] = [{ at: now, price: snap.current_price, note: upd.collab_note }, ...filtered].slice(0, COLLAB_MAX);
      saveCollab();
    }

    saveHistory();
    if (view.sym === id) view.sel = 0;
    return upd.reason;
  }

  async function sendChat(id, message) {
    const text = String(message || '').trim();
    if (!text || chatBusy) return;
    if (!getKey()) { view.mode = 'settings'; render(true); return; }
    chatBusy = id;
    chatError = '';
    drafts[id] = '';
    const past = chats[id] || [];
    chats[id] = [...past, { role: 'user', text, at: Date.now() }];
    render(true);
    try {
      const snap = await chatData(id);
      const nowVn = new Date(Date.now() + 7 * HOUR).toISOString().slice(0, 16).replace('T', ' ');
      const curDaily = (history[id] || [])[0];
      const dailyCtx = curDaily
        ? {
            at: fmtTime(curDaily.at),
            source: curDaily.source || 'ai',
            bias: curDaily.result.bias,
            checklist5: curDaily.result.checklist5 || null,
            daily_bias: curDaily.result.daily_bias,
            summary: curDaily.result.summary,
            day_plan: curDaily.result.day_plan,
            layers: curDaily.result.layers || null,
            waiting_for: curDaily.result.waiting_for,
            key_levels: curDaily.result.key_levels,
            scenarios: curDaily.result.scenarios,
            risks: curDaily.result.risks,
            timeframes: curDaily.result.timeframes,
          }
        : null;

      let recent = past.slice(-CHAT_CONTEXT);
      while (recent.length && recent[0].role !== 'user') recent = recent.slice(1);
      const contents = recent.map((m) => ({
        role: m.role === 'user' ? 'user' : 'model',
        parts: [{ text: m.role === 'user' ? m.text : JSON.stringify({ reply: m.text, plans: m.plans || [] }) }],
      }));
      contents.push({
        role: 'user',
        parts: [{
          text: `Giờ Việt Nam: ${nowVn}. Số liệu mới nhất của ${id} (thay cho mọi số liệu cũ):\n${JSON.stringify(slimSnapshot(snap))}\n\nBẢN HÀNG NGÀY HIỆN TẠI (current_daily_plan):\n${JSON.stringify(dailyCtx)}\n\nTIN NHẮN CỦA TRADER:\n${text}`,
        }],
      });
      const said = [...recent.filter((m) => m.role === 'user').map((m) => m.text), text].join(' ');
      const { value: res } = await AiFallback.run({
        system: PROMPTS.C,
        contents,
        primary: modelPath(settings.model),
        callPrimary: () => geminiGenerate(contents, 'C'),
        parse: (t) => parseChat(t, snap, said),
      });
      const syncReason = applyDailyUpdate(id, res.daily_update, snap, res.plans);
      chats[id] = [
        ...chats[id],
        { role: 'ai', text: res.reply, plans: res.plans, price: snap.current_price, at: Date.now() },
      ].slice(-CHAT_MAX);
      saveChats();

      if (syncReason) {
        const at = Date.now();
        syncNotice = { id, at };
        setTimeout(() => {
          if (syncNotice && syncNotice.id === id && syncNotice.at === at) {
            syncNotice = null;
            const toast = panel && panel.querySelector('#aiSyncToast');
            if (toast) toast.remove();
          }
        }, 4000);
      }
    } catch (err) {
      console.warn('[AI] lỗi trao đổi', err);
      chats[id] = past; // trả tin nhắn về ô soạn để gửi lại
      drafts[id] = text;
      chatError = err.message || String(err);
    } finally {
      chatBusy = '';
      render(true);
    }
  }

  function planHtml(p) {
    if (!p) return '';
    const zone = p.from === null ? 'chờ kích hoạt' : p.from === p.to ? p.from : `${p.from} - ${p.to}`;
    return `<div class="ai-order ${p.side}">
      <div class="ai-order-top">
        <span class="ai-side ${p.side}">${esc(p.phase || 'Kịch bản')} · ${p.side.toUpperCase()}</span>
        <span class="ai-chip">${p.ready ? 'Đủ điều kiện hệ thống' : 'Chờ kích hoạt'}</span>
        ${p.confidence ? `<span class="ai-chip">tin cậy ${esc(p.confidence)}</span>` : ''}
        ${p.counter ? '<span class="ai-chip">Ngược xu hướng lớn: giảm vol</span>' : ''}
      </div>
      <div class="ai-order-px">
        <span>Vùng vào <b>${esc(zone)}</b></span>
        <span>SL <b class="sl">${esc(p.sl === null ? p.sl_rule || '?' : p.sl)}</b></span>
        ${p.targets.map((t, i) => `<span>TP${i + 1} <b class="tp">${esc(t.price)}</b>${t.r !== null ? ` · <b>+${esc(t.r)}R</b>` : ''}</span>`).join('')}
      </div>
      ${p.risk ? `<div class="ai-risk">${riskLine(view.sym, p.risk)}</div>` : ''}
      ${p.entry_tf ? `<div class="ms-muted">SL và trailing theo CT ${esc(p.entry_tf)}${p.sl_basis ? ' (SL tự tính)' : ''}</div>` : ''}
      ${p.trigger ? `<div><b>Kích hoạt:</b> ${esc(p.trigger)}</div>` : ''}
      ${p.invalidation ? `<div><b>Bỏ khi:</b> ${esc(p.invalidation)}</div>` : ''}
      ${p.management ? `<div class="ms-muted">${esc(p.management)}</div>` : ''}
      ${p.problems.map((x) => `<div class="ai-err">⚠ ${esc(x)}</div>`).join('')}
    </div>`;
  }

  function renderChat(id) {
    const list = chats[id] || [];
    const msgs = list
      .map((m) => m.role === 'user'
        ? `<div class="ai-msg me">${esc(m.text)}</div>`
        : `<div class="ai-msg">${esc(m.text)}</div>${(m.plans || (m.plan ? [m.plan] : [])).map(planHtml).join('')}<div class="ai-msg-meta">${fmtTime(m.at)} · giá ${esc(m.price)}</div>`)
      .join('');
    const showToast = syncNotice && syncNotice.id === id && Date.now() - syncNotice.at < 4000;
    return `
      <div class="ai-chat">${msgs || `<div class="ai-p ms-muted">Viết kịch bản của bạn cho ${esc(id)}: hướng, vùng định vào, SL, mục tiêu và lý do. Những nhận định hợp lý sẽ tự động được AI cập nhật vào mục Hàng ngày.</div>`}</div>
      ${chatBusy === id ? `<div class="ai-p ms-muted">${ic('clock')} AI đang xem biểu đồ...</div>` : ''}
      ${chatError ? `<div class="ai-p ai-err">Lỗi: ${esc(chatError)}</div>` : ''}
      ${showToast ? `<div id="aiSyncToast" class="ai-sync-toast" data-act="gotoDaily">✓ Đã cập nhật vào Hàng ngày</div>` : ''}
      <textarea id="aiChatInput" class="ai-input" rows="3" enterkeyhint="enter" placeholder="Kịch bản hoặc câu hỏi của bạn... (bấm Gửi khi viết xong)">${esc(drafts[id] || '')}</textarea>
      <div class="ai-actions">
        <button class="ai-btn primary" data-act="send" ${chatBusy ? 'disabled' : ''}>Gửi</button>
        ${list.length ? `<button class="ai-btn" data-act="clearChat" ${chatBusy ? 'disabled' : ''}>Xoá hội thoại</button>` : ''}
      </div>
      <div class="ai-note">AI dùng nến mới nhất (MN → M5) mỗi lần trả lời và tự đồng bộ phần hợp lệ sang Hàng ngày.</div>`;
  }

  // ===================== GIAO DIỆN =====================
  const CSS = `
#aiAnalystBtn.ai-new::after{content:'';position:absolute;top:3px;right:3px;width:7px;height:7px;border-radius:50%;background:var(--accent-blue)}
.ai-tabs{display:flex;gap:2px;padding:3px;margin-bottom:8px;background:var(--bg-main);border:1px solid var(--border-color);border-radius:var(--radius-md)}
.ai-tabs.kind{margin-bottom:10px}
.ai-tab{flex:1;border:none;background:transparent;color:var(--text-secondary);border-radius:var(--radius-sm);padding:6px 8px;font-size:12px;font-weight:500;font-family:var(--font);cursor:pointer;transition:background-color .15s ease,color .15s ease}
.ai-tab:hover{color:var(--text-primary)}
.ai-tab.active{background:var(--accent-blue-soft);color:var(--accent-blue);font-weight:600;box-shadow:inset 0 0 0 1px var(--accent-blue-soft)}
@supports (color:color-mix(in srgb,red,blue)){.ai-tab.active{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--accent-blue) 28%,transparent)}}
.ai-trend{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px}
.ai-trend-card{display:flex;align-items:center;justify-content:space-between;gap:8px;background:var(--bg-elevated);border:1px solid var(--border-color);border-left:3px solid var(--yellow);border-radius:var(--radius-md);padding:8px 10px}
.ai-trend-card.up{border-left-color:var(--green)}
.ai-trend-card.down{border-left-color:var(--red)}
.ai-trend-tf{font-family:var(--font-mono);font-size:11px;font-weight:600;color:var(--text-secondary)}
.ai-trend-val{font-size:13.5px;font-weight:700;color:var(--yellow)}
.ai-trend-card.up .ai-trend-val{color:var(--green)}
.ai-trend-card.down .ai-trend-val{color:var(--red)}
.ai-head{display:flex;align-items:center;gap:6px 10px;flex-wrap:wrap;margin-bottom:6px}
.ai-bias{font-size:14px;font-weight:700}
.ai-bias-sep{color:var(--text-secondary);font-size:12px}
.ai-chip{font-family:var(--font-mono);font-size:11px;padding:2px 7px;border-radius:999px;background:var(--bg-elevated);border:1px solid var(--border-color);color:var(--text-secondary)}
.ai-chip.ai-collab{border-color:var(--accent-blue);color:var(--accent-blue);font-weight:600}
.ai-sec{font-size:11px;text-transform:uppercase;letter-spacing:.6px;color:var(--text-secondary);font-weight:700;margin:12px 0 5px}
.ai-p{font-size:12.5px;line-height:1.5;margin:0 0 4px}
.ai-plan{border:1px solid var(--accent-blue);background:var(--bg-elevated);border-radius:var(--radius-sm);padding:8px 10px;margin:8px 0 4px;font-size:12.5px;line-height:1.55}
.ai-layer{border:1px solid var(--border-color);border-radius:var(--radius-sm);padding:6px 9px;margin-bottom:6px;font-size:12px;line-height:1.5}
.ai-layer-title{font-weight:700;font-size:11.5px;color:var(--accent-blue);margin-bottom:2px}
.ai-levels-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.ai-levels-col{border:1px solid var(--border-color);border-radius:var(--radius-sm);padding:6px 8px}
.ai-levels-col>b{display:block;font-size:11px;margin-bottom:4px;color:var(--text-secondary)}
.ai-sync-toast{display:inline-flex;align-items:center;gap:4px;font-size:11.5px;font-weight:600;color:var(--green);margin:0 0 6px;cursor:pointer}
.ai-quota{border:1px solid var(--border-color);background:var(--bg-elevated);border-radius:var(--radius-sm);padding:8px 10px;margin-bottom:10px;font-size:11.5px;line-height:1.5}
.ai-quota.low{border-color:#d97706}
.ai-quota.empty{border-color:var(--red)}
.ai-quota-top{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:3px;font-size:12px}
.ai-tfrow{display:flex;gap:8px;font-size:11.5px;line-height:1.45;padding:3px 0;border-bottom:1px dashed var(--border-color)}
.ai-tfrow:last-child{border-bottom:none}
.ai-tfrow>b{width:32px;flex-shrink:0;font-family:var(--font-mono)}
.ai-state{font-weight:600}
.ai-ms-tag{color:var(--text-secondary);font-size:10.5px}
.ai-lv{font-size:11.5px;line-height:1.35;margin-bottom:5px}
.ai-lv .px{font-family:var(--font-mono);font-weight:700;display:block}
.ai-lv.sup .px{color:var(--green)} .ai-lv.res .px{color:var(--red)}
.ai-order{border:1px solid var(--border-color);border-left:3px solid var(--accent-blue);border-radius:var(--radius-sm);padding:7px 9px;margin-bottom:8px;font-size:12px;line-height:1.45}
.ai-order.buy{border-left-color:var(--green)} .ai-order.sell{border-left-color:var(--red)}
.ai-order-top{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px}
.ai-side{font-weight:700;font-size:12.5px}
.ai-side.buy{color:var(--green)} .ai-side.sell{color:var(--red)}
.ai-order-px{display:grid;grid-template-columns:1fr 1fr;gap:2px 10px;font-family:var(--font-mono);font-size:12px;margin-bottom:6px}
.ai-order-px b.sl{color:var(--red)} .ai-order-px b.tp{color:var(--green)}
.ai-copy{margin-left:auto;border:1px solid var(--border-color);background:var(--bg-panel);color:var(--text-secondary);border-radius:var(--radius-sm);padding:1px 7px;font-size:10.5px;cursor:pointer}
.ai-sc{border:1px solid var(--border-color);border-left:3px solid var(--accent-blue);border-radius:var(--radius-sm);padding:6px 8px;margin-bottom:6px;font-size:12px;line-height:1.45}
.ai-sc.bull{border-left-color:var(--green)} .ai-sc.bear{border-left-color:var(--red)}
.ai-status{font-size:11px;color:var(--text-secondary);line-height:1.5;margin-top:10px;padding-top:8px;border-top:1px solid var(--border-color)}
.ai-err{color:var(--red)}
.ai-field{display:flex;flex-direction:column;gap:4px;margin-bottom:10px;font-size:12px}
.ai-field input[type=text],.ai-field input[type=password],.ai-field input[type=number]{width:100%;background:var(--bg-panel);border:1px solid var(--border-color);border-radius:var(--radius-sm);padding:7px 9px;color:var(--text-primary);font-size:13px;outline:none}
.ai-field input:focus{border-color:var(--accent-blue)}
.ai-check{display:flex;align-items:center;gap:8px;font-size:12.5px;margin-bottom:8px;cursor:pointer}
.ai-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
.ai-btn{border:1px solid var(--border-color);background:var(--bg-panel);color:var(--text-primary);border-radius:var(--radius-sm);padding:6px 10px;font-size:12px;font-weight:600;cursor:pointer}
.ai-btn.primary{background:var(--accent-blue);border-color:var(--accent-blue);color:var(--on-accent)}
.ai-btn:disabled{opacity:.5;cursor:default}
.ai-msg{font-size:12.5px;line-height:1.5;white-space:pre-wrap;word-break:break-word;background:var(--bg-elevated);border:1px solid var(--border-color);border-radius:var(--radius-sm);padding:7px 9px;margin:0 24px 6px 0}
.ai-msg.me{margin:0 0 6px 24px;border-color:var(--accent-blue)}
.ai-msg-meta{font-size:10.5px;color:var(--text-secondary);margin-bottom:10px}
.ai-chat{max-height:58vh;overflow-y:auto;margin-bottom:8px}
.ai-input{width:100%;box-sizing:border-box;resize:vertical;background:var(--bg-panel);border:1px solid var(--border-color);border-radius:var(--radius-sm);padding:7px 9px;color:var(--text-primary);font:inherit;font-size:13px;outline:none}
.ai-input:focus{border-color:var(--accent-blue)}
.ai-note{font-size:11px;color:var(--text-secondary);line-height:1.5;margin-top:6px}
#aiBody details{margin-top:8px;font-size:11.5px}
#aiBody details>summary{cursor:pointer;color:var(--text-secondary);font-weight:600}
#aiBody details pre{white-space:pre-wrap;word-break:break-all;font-family:var(--font-mono);font-size:10px;max-height:220px;overflow:auto;background:var(--bg-panel);border:1px solid var(--border-color);border-radius:var(--radius-sm);padding:6px;margin-top:4px}
.ai-warn{border:1px solid var(--border-color);border-left:3px solid var(--yellow);background:var(--bg-elevated);border-radius:var(--radius-sm);padding:7px 10px;margin:0 0 8px;font-size:12px;line-height:1.5}
.ai-warn.l3{border-left-color:#d97706}
.ai-warn.l4{border-left-color:var(--red)}
.ai-warn-top{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px}
.ai-warn-chips{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:4px}
.ai-risk{font-size:11.5px;line-height:1.5;margin:2px 0 4px;color:var(--text-secondary)}
.ai-histbar{display:flex;align-items:center;gap:6px;margin:4px 0 6px;font-size:11px}
.ai-select{flex:1;min-width:0;background:var(--bg-panel);border:1px solid var(--border-color);border-radius:var(--radius-sm);padding:3px 6px;color:var(--text-primary);font-size:11.5px;font-family:var(--font-mono)}
.ai-fold{margin:6px 0;border:1px solid var(--border-color);border-radius:var(--radius-sm);background:var(--bg-elevated)}
.ai-fold>summary{cursor:pointer;list-style:none;display:flex;align-items:center;gap:6px;padding:5px 9px;font-size:11.5px;font-weight:600;color:var(--text-secondary)}
.ai-fold>summary::-webkit-details-marker{display:none}
.ai-fold-body{padding:0 9px 8px;font-size:11.5px;line-height:1.45}
.ai-fold-sec{font-size:10.5px;text-transform:uppercase;letter-spacing:.5px;color:var(--text-secondary);font-weight:700;margin:6px 0 3px}
.ai-top{display:flex;align-items:center;gap:8px;padding:6px 8px;margin-bottom:8px;background:var(--bg-elevated);border:1px solid var(--border-color);border-radius:var(--radius-sm);font-size:11.5px;line-height:1.45}
.ai-top-text{flex:1;min-width:0}
.ai-top-text>div{color:var(--text-secondary);font-size:11px}
.ai-edit-tag{font-size:10px;font-weight:600;color:var(--accent-blue);text-transform:none;letter-spacing:0;margin-left:4px}
`;

  function injectCss() {
    if (document.getElementById('ai-analyst-css')) return;
    const st = document.createElement('style');
    st.id = 'ai-analyst-css';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  const orderLabel = (o) => `${o.side.toUpperCase()} ${o.type.toUpperCase()}`;
    // Risk của lệnh = khoảng cách giá giữa điểm vào và SL
  function riskLine(id, risk) {
    return risk ? `Risk: <b>${esc(risk.dist)}</b> giá` : '';
  }
  const tpText = (t, n) => `TP${n + 1} <b class="tp">${esc(t.price)}</b> · <b>+${esc(t.r)}R</b>${t.kind === 'tham chiếu' ? ' (tham chiếu)' : ''}`;
  // SL luôn theo cấu trúc hệ thống khung entry; trailing theo khung trail (thường trùng khung entry)
  const slNote = (o) => {
    const t = o.trail && o.trail.tf;
    return !t || t === o.entry_tf ? `SL và trailing theo CT ${o.entry_tf}` : `SL theo CT ${o.entry_tf} · trailing theo CT ${t}`;
  };

  const VERDICT = { take: 'AI đồng ý', take_small: 'AI đồng ý (vào nhẹ)', wait: 'AI khuyên CHỜ', unreviewed: 'AI chưa nhận xét' };
  const WARN_TEXT = [
    'Chưa có dấu hiệu',
    'Có nhịp hồi nhỏ (khung nhỏ)',
    'Nhịp hồi trung bình',
    'Có thể có nhịp hồi lớn',
    'Cảnh báo đảo chiều sớm',
  ];
  const PHASE_TEXT = {
    mat_dieu_kien: 'mất điều kiện',
    cho_hoi: 'chờ hồi',
    dang_hoi: 'đang hồi',
    da_ve_vung: 'đã hồi đủ',
    theo_doi_sat: 'theo dõi sát',
    san_sang: 'sẵn sàng',
  };
  const STATE_TEXT = {
    song_tang: 'Sóng tăng',
    song_giam: 'Sóng giảm',
    dieu_chinh_trong_xu_huong_tang: 'Điều chỉnh (xu hướng tăng)',
    dieu_chinh_trong_xu_huong_giam: 'Điều chỉnh (xu hướng giảm)',
    giu_cau_truc_tang_momentum_yeu: 'Giữ cấu trúc tăng, lực yếu',
    giu_cau_truc_giam_momentum_yeu: 'Giữ cấu trúc giảm, lực yếu',
    sideway_trong_khung: 'Sideway',
    vao_song_tang_som_chua_co_cau_truc: 'Vào sóng tăng sớm',
    vao_song_giam_som_chua_co_cau_truc: 'Vào sóng giảm sớm',
    chua_co_cau_truc: 'Chưa có cấu trúc',
    khong_du_du_lieu: 'Thiếu dữ liệu',
  };
  const flow = (o) => `${o.trend_tf} → ${o.decision_tf || '?'} → ${o.entry_tf}`;
  const checklistHtml = (list) =>
    `<details><summary>Checklist ${list.filter((x) => x.ok).length}/${list.length}</summary>${list
      .map((x) => `<div class="${x.ok ? '' : x.required ? 'ai-err' : 'ms-muted'}">${x.ok ? '✓' : '✗'} ${esc(x.label)}${x.required ? '' : ' (không bắt buộc)'}</div>`)
      .join('')}</details>`;

  function orderText(id, o) {
    return [
      `${orderLabel(o)} ${id} (${flow(o)})`,
      `Vào: ${o.entry}`,
      `SL: ${o.sl}`,
      ...(o.risk ? [`Risk: ${o.risk.dist} giá`] : []),
      ...o.targets.map((t, k) => `TP${k + 1}: ${t.price} (+${t.r}R)`),
      slNote(o),
      ...(o.exit_early_if ? [`Thoát sớm nếu: ${o.exit_early_if}`] : []),
      ...o.management,
    ].join('\n');
  }

  function renderOrders(e) {
    const r = e.result;
    let html = `<div class="ai-sec">Cơ hội & Setup theo hệ thống${mark(r, 'orders')}</div>`;
    if (!r.orders.length) {
      html += `<div class="ai-p ms-muted">${r.stale ? 'Thị trường có vẻ đóng cửa, không đưa lệnh.' : 'Chưa có setup đạt đủ điều kiện bắt buộc. Ưu tiên đứng ngoài chờ.'}</div>`;
    }
    html += r.orders
      .map((o, k) => {
        const held = AiPositions.get(view.sym).open.find((p) => p.side === o.side);
        if (held) {
          return held.setup === o.id && held.entry === o.entry ? '' : `<div class="ai-p ms-muted">Tín hiệu ${esc(o.side.toUpperCase())} ${esc(o.entry_tf)} tại ${esc(o.entry)}: cùng chiều lệnh đang chạy (vào ${esc(held.entry)}), không mở thêm.</div>`;
        }
        return `<div class="ai-order ${o.side}">
          <div class="ai-order-top">
            <span class="ai-side ${o.side}">${esc(orderLabel(o))}</span>
            <span class="ai-chip">Hạng ${esc(o.grade)}</span>
            ${o.score !== undefined ? `<span class="ai-chip">Điểm ${esc(o.score)}</span>` : ''}
            <span class="ai-chip">${esc(flow(o))}</span>
            ${o.selective ? '<span class="ai-chip">Chọn lọc</span>' : ''}
            ${o.counter_trend ? '<span class="ai-chip">Ngược xu hướng lớn: giảm vol</span>' : ''}
            <button class="ai-copy" data-act="copyOrder" data-i="${k}">Sao chép</button>
          </div>
          <div class="ai-order-px">
            <span>Vào <b>${esc(o.entry)}</b></span>
            <span>SL <b class="sl">${esc(o.sl)}</b></span>
            ${o.targets.map((t, n) => `<span>${tpText(t, n)}</span>`).join('')}
          </div>
          ${o.risk ? `<div class="ai-risk">${riskLine(view.sym, o.risk)}</div>` : ''}
          <div class="ms-muted">${esc(slNote(o))}</div>
          ${o.sl_tight ? '<div class="ai-err">⚠ SL ngắn hơn 1 ATR khung vào: dễ bị quét, cân nhắc giảm khối lượng.</div>' : ''}
          <div class="${o.verdict === 'wait' ? 'ai-err' : ''}"><b>${VERDICT[o.verdict]}</b>
          ${o.confidence ? ' · tin cậy ' + esc(o.confidence) : ''}${o.note ? ': ' + esc(o.note) : ''}</div>
          ${(o.confluence || []).map((x) => `<div class="ms-muted">+ ${esc(x)}</div>`).join('')}
          ${o.exit_early_if ? `<div class="ms-muted">Thoát sớm nếu: ${esc(o.exit_early_if)}</div>` : ''}
          ${o.management.map((m) => `<div class="ms-muted">• ${esc(m)}</div>`).join('')}
          ${checklistHtml(o.checklist)}
        </div>`;
      })
      .join('');

    if (r.watchlist.length) {
      html += '<div class="ai-sec">Đang theo dõi (sắp đạt)</div>';
      html += r.watchlist
        .map((w) => `<div class="ai-sc ${w.side === 'buy' ? 'bull' : 'bear'}"><b>${w.side.toUpperCase()} · ${esc(flow(w))}</b>${w.phase !== undefined ? ` <span class="ai-chip">Bước ${w.phase}/5 · ${esc(PHASE_TEXT[w.phase_label] || '')}</span>` : ''}${w.failed_required !== undefined && w.failed_required <= 1 ? ' <span class="ai-chip">Gần đạt</span>' : ''}${w.trigger_level ? `<br><span class="ms-muted">Mốc kích hoạt: ${esc(w.trigger_level)}</span>` : ''}
                ${w.preview ? `<div class="ai-p ms-muted">Dự kiến: vào ~<b>${esc(w.preview.entry)}</b> (${esc(w.preview.entry_basis)}) · SL ~<b class="sl">${esc(w.preview.sl)}</b>${w.preview.too_wide ? ' <span class="ai-err">⚠ SL quá xa</span>' : ''}<br>${riskLine(view.sym, w.preview.risk)}<br>${w.preview.targets.map((t, n) => tpText(t, n)).join(' · ')}<br>SL và trailing theo CT ${esc(w.entry_tf)}</div>` : ''}
        ${w.wait_for.map((x) => `<br>${esc(x)}`).join('')}${checklistHtml(w.checklist)}</div>`)
        .join('');
    }
    if (r.waiting_for.length) html += r.waiting_for.map((x) => `<div class="ai-p">• ${esc(x)}</div>`).join('');
    return html;
  }

  function msTag(snap, tf) {
    const ms = snap && snap.timeframes && snap.timeframes[tf] && snap.timeframes[tf].market_structure;
    if (!ms) return '';
    const tr = ms.trend === 'up' ? 'Tăng' : ms.trend === 'down' ? 'Giảm' : 'Chưa rõ';
    const brk = ms.last_break ? ` · ${ms.last_break.type} ${ms.last_break.level}` : '';
    return `<span class="ai-ms-tag"> [CT thường: ${tr}${esc(brk)}]</span>`;
  }

  function renderLayersHtml(r, e) {
    const L = r.layers;
    const tfKeys = Object.keys(r.timeframes || {});
    const tfDetails = tfKeys.length
      ? `<details><summary>Chi tiết trạng thái ${tfKeys.length} khung (${esc(tfKeys[0])} → ${esc(tfKeys[tfKeys.length - 1])})</summary>${tfKeys
          .map((k) => `<div class="ai-tfrow"><b>${esc(k)}</b><span><span class="ai-state">${esc(STATE_TEXT[r.states && r.states[k]] || '')}</span>${msTag(e && e.snapshot, k)}${r.timeframes[k] ? ' · ' + esc(r.timeframes[k]) : ''}</span></div>`)
          .join('')}</details>`
      : '';

    if (L && (L.macro || L.swing || L.entry)) {
      return `
        <div class="ai-sec">Đọc cấu trúc theo 3 tầng khung${mark(r, 'layers')}</div>
        ${L.macro ? `<div class="ai-layer"><div class="ai-layer-title">1. Khung lớn (MN → D1)</div><div>${esc(L.macro)}</div></div>` : ''}
        ${L.swing ? `<div class="ai-layer"><div class="ai-layer-title">2. Khung quyết định (H12 → H2)</div><div>${esc(L.swing)}</div></div>` : ''}
        ${L.entry ? `<div class="ai-layer"><div class="ai-layer-title">3. Khung vào lệnh (H1 → M5)</div><div>${esc(L.entry)}</div></div>` : ''}
        ${tfDetails}`;
    }
    return tfKeys.length
      ? `<div class="ai-sec">Theo khung</div>${tfKeys
          .map((k) => `<div class="ai-tfrow"><b>${esc(k)}</b><span><span class="ai-state">${esc(STATE_TEXT[r.states && r.states[k]] || '')}</span>${msTag(e && e.snapshot, k)}${r.timeframes[k] ? ' · ' + esc(r.timeframes[k]) : ''}</span></div>`)
          .join('')}`
      : '';
  }
  const SW_TEXT = ['Không sideway', 'Sideway khung nhỏ', 'Sideway khung trung', 'Sideway khung lớn'];
  function renderSideway(r) {
    const s = r.sideway;
    if (!s || (!s.degree && !(s.probability_pct >= 40))) return '';
    const chips = (s.frames || []).filter((f) => f.score >= 45)
      .map((f) => `<span class="ai-chip">${esc(f.tf)} ${f.score}${f.contracting ? ' · co hẹp' : ''}</span>`).join(' ');
    const pr = s.primary_range;
    return `<div class="ai-warn l${s.degree >= 3 ? 4 : s.degree >= 2 ? 3 : ''}">
      <div class="ai-warn-top"><b>${esc(SW_TEXT[s.degree] || '')}</b><span class="ai-chip">điểm sideway ${esc(s.probability_pct)}%</span></div>
      ${chips ? `<div class="ai-warn-chips">${chips}</div>` : ''}
      ${s.type ? `<div class="ai-p ms-muted">${s.type.startsWith('loai_2') ? 'Loại 2: các khung ngược pha, chỉ trade ở biên với khối lượng nhỏ.' : 'Loại 1: giá nhấp nhô, không follow trend.'}</div>` : ''}
      ${pr ? `<div class="ai-p ms-muted">Biên ${esc(pr.tf)}: ${esc(pr.low)} - ${esc(pr.high)} (giá ở ${esc(pr.pos_pct)}% biên)</div>` : ''}
      ${r.sideway_note ? `<div class="ai-p">${esc(r.sideway_note)}</div>` : ''}
    </div>`;
  }
    function renderWarning(r) {
    const w = r.early_warning;
    if (!w || !w.level) return '';
    const chips = (w.frames || [])
      .filter((f) => f.wave || f.structure || f.rsi_expanding || f.early)
      .map((f) => {
        const tag = f.wave ? 'sóng' : f.structure ? 'cấu trúc' : f.rsi_expanding ? 'RSI mở rộng' : 'vào sóng sớm';
        return `<span class="ai-chip">${esc(f.tf)}: ${tag}</span>`;
      })
      .join(' ');
    const z = w.zone;
    return `<div class="ai-warn l${w.level}">
      <div class="ai-warn-top"><b>${esc(WARN_TEXT[w.level])}</b><span class="ai-chip">xu hướng chính: ${w.main_trend === 'up' ? 'tăng' : 'giảm'}</span></div>
      ${chips ? `<div class="ai-warn-chips">${chips}</div>` : ''}
      ${(w.reasons || []).map((x) => `<div class="ai-p ms-muted">• ${esc(x)}</div>`).join('')}
      ${r.warning_note ? `<div class="ai-p">${esc(r.warning_note)}</div>` : ''}
      ${z ? `<div class="ai-p ms-muted">Vùng hồi dự kiến (${esc(z.tf)}, đã hồi ${esc(z.current_retrace_pct)}%): 0.382 = ${esc(z.levels['0.382'])} · 0.5 = ${esc(z.levels['0.5'])} · 0.618 = ${esc(z.levels['0.618'])}. Xu hướng chính bị phá nếu đóng cửa vượt <b>${esc(z.reversal_level)}</b>.</div>` : ''}
    </div>`;
  }

  function renderSyncFold(id, e) {
    const notes = collab[id] || [];
    const edits = (e && e.edits) || [];
    if (!notes.length && !edits.length) return '';
    return `<details class="ai-fold"><summary>✎ Đã tinh chỉnh từ trao đổi <span class="ai-chip">${Math.max(notes.length, edits.length)}</span></summary>
      <div class="ai-fold-body">
        ${edits.length ? `<div class="ai-fold-sec">Lần tinh chỉnh gần đây</div>${edits.slice(-4).reverse().map((ed) => `<div>• ${fmtTime(ed.at).slice(0, 5)}: ${esc(ed.reason)}</div>`).join('')}` : ''}
        ${notes.length ? `<div class="ai-fold-sec">Điểm thống nhất đang kế thừa</div>${notes.slice(0, 3).map((n) => `<div>• ${esc(n.note)} <span class="ms-muted">(${esc(n.price)})</span></div>`).join('')}
          <button class="ai-copy" style="margin:6px 0 0" data-act="clearCollab">Xoá ghi chú</button>` : ''}
      </div></details>`;
  }

  function renderAnalysis(id) {
    const list = history[id] || [];
    const e = list[view.sel] || list[0];
    if (!e) {
      return `<div class="ai-p ms-muted">Chưa có nhận định hàng ngày nào cho ${esc(id)}. Bấm ${ic('reload')} để phân tích ngay.</div>${renderSyncFold(id, null)}`;
    }
    const r = e.result;
    const b = BIAS[r.bias] || BIAS.neutral;
        const sys = (e.snapshot && e.snapshot.system) || {};
    const trendCard = (tf, bias) => {
      const m = BIAS[bias] || BIAS.neutral;
      const k = bias === 'bullish' ? 'up' : bias === 'bearish' ? 'down' : 'side';
      const arrow = bias === 'bullish' ? '▲' : bias === 'bearish' ? '▼' : '●';
      return `<div class="ai-trend-card ${k}"><span class="ai-trend-tf">${esc(tf)}</span><span class="ai-trend-val">${arrow} ${m.text}</span></div>`;
    };
    const trendStrip = `<div class="ai-trend">${trendCard(r.anchor_tf || 'W1', r.bias || sys.bias || 'neutral')}${trendCard(r.daily_tf || 'D1', r.daily_bias || sys.daily_bias || 'neutral')}</div>`;
    const lv = (a, cls) =>
      a && a.length
        ? a.map((x) => `<div class="ai-lv ${cls}"><span class="px">${esc(x.price)}</span><span class="ms-muted">${esc(x.why)}</span></div>`).join('')
        : '<div class="ai-p ms-muted">Không có</div>';

    return `
      ${trendStrip}
      ${renderWarning(r)}${renderSideway(r)}
      <div class="ai-head">
        <span class="ai-chip">tin cậy ${r.confidence}%</span>
        <span class="ai-chip">${esc(ALIGN[r.alignment] || '')}</span>
        ${e.source === 'ai+human' ? '<span class="ai-chip ai-collab">AI + Trader</span>' : ''}
      </div>
      <div class="ai-p ms-muted">${fmtTime(e.at)}${e.updatedAt ? ` · chỉnh ${fmtTime(e.updatedAt)}` : ''} · giá ${esc(e.price)} · ${esc(e.model)}</div>
      ${renderSyncFold(id, e)}
      ${renderCheck5(r)}
      <p class="ai-p">${esc(r.summary)}${mark(r, 'summary')}</p>
      ${r.out_of_phase ? `<div class="ai-p ms-muted">${esc(r.out_of_phase)}</div>` : ''}
      ${r.day_plan ? `<div class="ai-sec">Kế hoạch hành động${mark(r, 'day_plan')}</div><div class="ai-plan">${esc(r.day_plan)}</div>` : ''}
      ${renderPositions(id)}
      ${renderEarly(id)}
      ${renderOrders(e)}
      ${r.scenarios.length ? `<div class="ai-sec">Kịch bản ưu tiên${mark(r, 'scenarios')}</div>` : ''}
      ${r.scenarios
        .map(
          (s) => `<div class="ai-sc ${s.direction}"><b>${esc(s.name)}</b><br>${esc(s.condition)}<br><span class="ms-muted">Mục tiêu: ${esc(s.target)} · Vô hiệu: ${esc(s.invalidation)}</span></div>`
        )
        .join('')}
      ${r.key_zones && r.key_zones.items && r.key_zones.items.length && typeof AiKeyZones !== 'undefined'
        ? AiKeyZones.renderHtml(r.key_zones, { mark: mark(r, 'key_levels') })
        : `<div class="ai-sec">Vùng giá trọng yếu${mark(r, 'key_levels')}</div>
      <div class="ai-levels-grid">
        <div class="ai-levels-col"><b>Hỗ trợ</b>${lv(r.key_levels && r.key_levels.support, 'sup')}</div>
        <div class="ai-levels-col"><b>Kháng cự</b>${lv(r.key_levels && r.key_levels.resistance, 'res')}</div>
      </div>`}
      ${renderLayersHtml(r, e)}
      ${r.risks && r.risks.length ? `<div class="ai-sec">Rủi ro cần lưu ý${mark(r, 'risks')}</div>${r.risks.map((x) => `<div class="ai-p">• ${esc(x)}</div>`).join('')}` : ''}
      ${r.changes_vs_previous ? `<div class="ai-sec">Thay đổi so với lần trước</div><div class="ai-p">${esc(r.changes_vs_previous)}</div>` : ''}
      ${list.length > 1 ? `<div class="ai-sec">Lịch sử</div><div class="ai-histbar"><span class="ms-muted">Bản đang xem</span>
        <select class="ai-select" data-act="selChange">${list.map((h, i) =>
          `<option value="${i}" ${i === view.sel ? 'selected' : ''}>${fmtTime(h.at)} · ${BIAS[h.result.bias].text}${h.source === 'ai+human' ? ' · AI+T' : ''}${i === 0 ? ' (mới nhất)' : ''}</option>`).join('')}
        </select></div>` : ''}
      ${e.snapshot ? `<details><summary>Dữ liệu gốc đã gửi cho AI (lần mới nhất)</summary><pre>${esc(JSON.stringify(e.snapshot, null, 1))}</pre></details>` : ''}
      <div class="ai-note">Nhận định kỹ thuật tự động từ nến đã đóng (MN → M5), không phải lời khuyên đầu tư.</div>`;
  }

  function renderTopBar() {
    const id = view.sym;
    const s = state[id] || {};
    const busy = running && runningId === id;
    const waiting = queued.includes(id);
    const main = running
      ? `${ic('clock')} <b>${esc(progress || 'Đang phân tích...')}</b>`
      : s.lastOkAt ? `Cập nhật ${fmtTime(s.lastOkAt)}` : 'Chưa tải lần nào';
    const extra = [];
    if (s.note) extra.push(esc(s.note));
    if (s.lastError && !busy) extra.push(`<span class="ai-err">Lỗi: ${esc(s.lastError)}</span>${s.retryAt ? ` · thử lại lúc ${fmtTime(s.retryAt)}` : ''}`);
    if (!settings.enabled) extra.push('Tự động đang tắt');
    else if (s.lastOkAt && !running) extra.push(`Tự động lần kế lúc ${fmtTime(nextSlotMs(Math.max(Date.now(), s.dataAt || s.lastOkAt)))}`);
    return `<div class="ai-top">
      <div class="ai-top-text" role="status">${main}${extra.length ? `<div>${extra.join('<br>')}</div>` : ''}</div>
      <button class="ai-btn primary" data-act="load" ${busy || waiting ? 'disabled' : ''}>${busy ? 'Đang tải' : waiting ? 'Đang chờ' : `Tải ${esc(id)}`}</button>
    </div>`;
  }

    function renderMain() {
    const key = getKey();
    if (!key) {
      return `<div class="ai-p">Chưa có API key Gemini. Tạo key miễn phí tại <b>aistudio.google.com</b> rồi dán vào Cài đặt (chỉ cần làm 1 lần cho mỗi tài khoản).</div>
        <div class="ai-actions"><button class="ai-btn primary" data-act="settings">Mở Cài đặt</button></div>`;
    }
    return `
      ${renderTopBar()}
      <div class="ai-tabs">${SYMBOLS.map(
        (s) => `<button class="ai-tab ${s.id === view.sym ? 'active' : ''}" data-act="sym" data-id="${s.id}">${s.label} <span style="opacity:.7;font-weight:500">· ${s.sub}</span></button>`
      ).join('')}</div>
      <div class="ai-tabs kind">
        <button class="ai-tab ${!view.chat ? 'active' : ''}" data-act="daily">Hàng ngày</button>
        <button class="ai-tab ${view.chat ? 'active' : ''}" data-act="chat">Trao đổi</button>
      </div>
      ${view.chat ? renderChat(view.sym) : renderAnalysis(view.sym)}`;
  }

  function renderQuotaSettingsBox() {
    const q = quotaSummary(settings.model);
    const low = q.effectiveRem <= 3 || q.effectiveRem / Math.max(1, q.rpd) <= 0.2;
    const cls = q.effectiveRem === 0 ? 'empty' : low ? 'low' : '';
    const tokDetail = [
      `Đã dùng hôm nay: <b>${fmtTok(q.usedTok)}</b> token (${fmtTok(q.inTok)} vào / ${fmtTok(q.outTok)} ra)`,
      q.remTok !== null ? `Token còn lại: ~<b>${fmtTok(q.remTok)}</b>/${fmtTok(q.tpd)} (~${q.remByTok} câu theo TB ${fmtTok(q.avgChatTok)}/câu)` : '',
      q.last ? `Lần gần nhất: <b>${fmtTok(q.last.totalTok)}</b> token (${fmtTok(q.last.inTok)} vào / ${fmtTok(q.last.outTok)} ra)` : '',
      `Trong 1 phút qua: ${q.minReq}/${q.rpm} lượt · ${fmtTok(q.minTok)}/${fmtTok(q.tpm)} TPM`,
    ].filter(Boolean);
    return `<div class="ai-quota ${cls}">
      <div class="ai-quota-top">
        <span>Hạn mức free hôm nay (<b>${esc(q.model)}</b>)</span>
        <span><b>còn ~${q.effectiveRem}/${q.rpd}</b> lượt</span>
      </div>
      <div class="ms-muted">Đã dùng ${q.usedReq} lượt (${q.chatReq} trao đổi, ${q.autoReq} tự động) · ${esc(q.rpdSource)} · reset ${fmtTime(q.resetAt)}</div>
      ${tokDetail.map((l) => `<div class="ms-muted">${l}</div>`).join('')}
      ${q.effectiveRem === 0 ? `<div class="ai-err" style="margin-top:3px">Đã chạm hạn mức ngày. Chờ reset lúc ${fmtTime(q.resetAt)} hoặc đổi model / cập nhật RPD bên dưới.</div>` : ''}
    </div>`;
  }

  function renderSettings() {
    const def = defaultLimits(settings.model);
    return `
      <div class="ai-field"><label>Gemini API key</label>
        <input type="password" id="aiKeyInput" autocomplete="off" spellcheck="false" placeholder="AIza..." value="${esc(getKey())}"></div>
      <div class="ai-field"><label>Model</label>
        <input type="text" id="aiModelInput" list="aiModelList" autocomplete="off" spellcheck="false" value="${esc(settings.model)}">
        <datalist id="aiModelList"></datalist>
        <div class="ai-actions"><button class="ai-btn" data-act="listModels">Tải danh sách model (kiểm tra key)</button></div>
        <div class="ai-note" id="aiModelMsg"></div></div>
      ${renderQuotaSettingsBox()}
      <div class="ai-field"><label>Giới hạn lượt/ngày (RPD) gói free (để 0 = tự ước tính: ${def.rpd}/ngày)</label>
        <input type="number" id="aiFreeRpd" min="0" step="1" value="${esc(settings.freeRpd)}"></div>
      <div class="ai-field"><label>Giới hạn token/ngày (TPD) gói free (để 0 = không giới hạn theo token ngày)</label>
        <input type="number" id="aiFreeTpd" min="0" step="1000" value="${esc(settings.freeTpd)}"></div>
      <label class="ai-check"><input type="checkbox" id="aiEnabled" ${settings.enabled ? 'checked' : ''}> Tự động cập nhật Hàng ngày khi app đang mở</label>
      <div class="ai-field"><label>Tự động cập nhật vào đầu giờ, mỗi N giờ (1-24; tăng lên để tiết kiệm lượt free)</label>
        <input type="number" id="aiIntervalHours" min="1" max="24" step="1" value="${esc(settings.intervalHours)}"></div>
      <label class="ai-check"><input type="checkbox" id="aiNotify" ${settings.notify ? 'checked' : ''}> Thông báo khi xu hướng đổi chiều hoặc có setup mới</label>
      <label class="ai-check"><input type="checkbox" id="aiSaver" ${settings.skipSame ? 'checked' : ''}> Tiết kiệm token: bỏ qua lần tự động nếu thị trường chưa đổi (tối đa 4 giờ, AI sẽ không đọc lại nến trong thời gian đó)</label>
      <div class="ai-actions">
        <button class="ai-btn primary" data-act="save">Lưu</button>
        <button class="ai-btn" data-act="back">Quay lại</button>
        <button class="ai-btn" data-act="resetQuota">Đặt lại đếm hôm nay</button>
        <button class="ai-btn" data-act="delKey">Xoá key</button>
      </div>
      <div class="ai-note">Key chỉ lưu trên thiết bị này, theo tài khoản "${esc(ns())}", không nằm trong mã nguồn và không có trong file sao lưu. Xem đúng hạn mức của project tại <b>aistudio.google.com/rate-limit</b>. Bộ đếm tự reset lúc 00:00 giờ Thái Bình Dương.</div>`;
  }

  
  // force = vẽ lại cả khi đang gõ (sau khi gửi tin, đổi tab)
    function render(force) {
    const newest = Object.keys(history).reduce((m, k) => Math.max(m, (history[k] && history[k][0] && history[k][0].at) || 0), 0);
    const hasNew = newest > (state.seenAt || 0) && !view.open;
    window.dispatchEvent(new CustomEvent('ai:state', { detail: { running, hasNew } }));
    if (!panel || !view.open) return;
    const body = panel.querySelector('#aiBody');
    if (!body) return;
    if (view.mode === 'settings' && body.querySelector('input:focus')) return;
    if (view.mode === 'main' && view.chat && body.querySelector('#aiChatInput:focus') && !force) {
      const top = body.querySelector('.ai-top'); // đang gõ: chỉ vẽ lại dòng trạng thái
      if (top) top.outerHTML = renderTopBar();
      return;
    }
    body.innerHTML = view.mode === 'settings' ? renderSettings() : renderMain();
    const log = body.querySelector('.ai-chat');
    if (log) log.scrollTop = log.scrollHeight;
  }

  async function listModels() {
    const msg = panel.querySelector('#aiModelMsg');
    const typed = panel.querySelector('#aiKeyInput').value.trim();
    if (!typed) { msg.textContent = 'Hãy dán API key trước.'; return; }
    const keep = getKey();
    setKey(typed); // geminiFetch đọc key từ đây; nếu lỗi sẽ khôi phục
    msg.textContent = 'Đang tải...';
    try {
      const data = await geminiFetch('/models?pageSize=200', { method: 'GET' });
      const names = (data.models || [])
        .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map((m) => String(m.name).replace(/^models\//, ''))
        .filter((n) => !/tts|image|embed|live|audio|veo|imagen|robotics|computer-use/i.test(n))
        .sort((a, b) => (/flash/i.test(b) ? 1 : 0) - (/flash/i.test(a) ? 1 : 0) || a.localeCompare(b));
      panel.querySelector('#aiModelList').innerHTML = names.map((n) => `<option value="${esc(n)}"></option>`).join('');
      msg.textContent = `Key hợp lệ. ${names.length} model dùng được, bấm vào ô Model để chọn (ưu tiên bản "flash").`;
    } catch (err) {
      setKey(keep);
      msg.textContent = 'Lỗi: ' + (err.message || err);
    }
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; }
    } catch (e) { /* thử cách dự phòng */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }

  function onPanelClick(e) {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    if (act === 'load') runDue(true, view.sym);
    else if (act === 'settings') { view.mode = 'settings'; render(); }
    else if (act === 'back') { view.mode = 'main'; render(); }
    else if (act === 'sym') { view.sym = t.dataset.id; view.sel = 0; chatError = ''; render(true); }
    else if (act === 'daily' || act === 'gotoDaily') { view.chat = false; view.sel = 0; render(true); }
    else if (act === 'chat') { view.chat = true; render(true); }
    else if (act === 'dropPos') {
      const btn = e.target.closest('[data-act="dropPos"]');
      if (window.confirm('Bỏ theo dõi lệnh này?')) { AiPositions.remove(view.sym, btn.dataset.key); render(true); }
    }
    else if (act === 'dropEarly') {
      const btn = e.target.closest('[data-act="dropEarly"]');
      if (window.confirm('Bỏ theo dõi lệnh vào sớm này?')) { AiPositions.remove(view.sym + EARLY, btn.dataset.key); render(true); }
    }
    else if (act === 'dropTwo') {
      const btn = e.target.closest('[data-act="dropTwo"]');
      if (window.confirm('Bỏ theo dõi lệnh này?')) { AiPositions.remove(view.sym + TWOF, btn.dataset.key); render(true); }
    }
    else if (act === 'send') sendChat(view.sym, panel.querySelector('#aiChatInput').value);
    else if (act === 'clearChat') {
      if (confirm(`Xoá hội thoại ${view.sym}?`)) { chats[view.sym] = []; chatError = ''; saveChats(); render(true); }
    }
    else if (act === 'clearCollab') {
      if (confirm(`Xoá các ghi chú đồng bộ AI + Trader của ${view.sym}?`)) { collab[view.sym] = []; saveCollab(); render(true); }
    }
    else if (act === 'resetQuota') {
      delete quota[quotaId(settings.model)];
      saveQuota();
      render(true);
    }
    else if (act === 'sel') { view.sel = Number(t.dataset.i) || 0; render(); }
    else if (act === 'listModels') listModels();
    else if (act === 'copyOrder') {
      const list = history[view.sym] || [];
      const entry = list[view.sel] || list[0];
      const o = entry && entry.result.orders && entry.result.orders[Number(t.dataset.i)];
      if (o) {
        copyText(orderText(view.sym, o)).then((ok) => {
          t.textContent = ok ? 'Đã chép' : 'Lỗi chép';
          setTimeout(() => { t.textContent = 'Sao chép'; }, 1500);
        });
      }
    } else if (act === 'delKey') {
      if (confirm('Xoá API key khỏi thiết bị này?')) { setKey(''); render(); }
    } else if (act === 'save') {
      setKey(panel.querySelector('#aiKeyInput').value.trim());
      settings.model = modelPath(panel.querySelector('#aiModelInput').value.trim() || DEFAULT_MODEL);
      const rpd = Math.round(Number(panel.querySelector('#aiFreeRpd').value));
      const tpd = Math.round(Number(panel.querySelector('#aiFreeTpd').value));
      settings.freeRpd = Number.isFinite(rpd) ? Math.max(0, rpd) : 0;
      settings.freeTpd = Number.isFinite(tpd) ? Math.max(0, tpd) : 0;
      settings.enabled = panel.querySelector('#aiEnabled').checked;
      const ih = Math.round(Number(panel.querySelector('#aiIntervalHours').value));
      settings.intervalHours = Number.isFinite(ih) ? Math.max(1, Math.min(24, ih)) : DEFAULT_SETTINGS.intervalHours;
      settings.notify = panel.querySelector('#aiNotify').checked;
      settings.skipSame = panel.querySelector('#aiSaver').checked;
      saveSettings();
      view.mode = 'main';
      Object.keys(state).forEach((k) => { if (state[k] && typeof state[k] === 'object') { state[k].retryAt = 0; state[k].lastError = null; } });
      saveState();
      render(true);
      setTimeout(tick, 300);
    }
  }

    function bind() {
    panel.addEventListener('click', (e) => { e.stopPropagation(); onPanelClick(e); });
    panel.addEventListener('input', (e) => { if (e.target.id === 'aiChatInput') drafts[view.sym] = e.target.value; });
    panel.addEventListener('change', (e) => {
      if (e.target.dataset && e.target.dataset.act === 'selChange') { view.sel = Number(e.target.value) || 0; render(true); }
    });
    panel.addEventListener('keydown', (e) => {
      if (e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'INPUT') return;
      e.stopPropagation(); // không để phím tắt của app bắt chữ đang gõ (Enter trong ô trao đổi = xuống dòng)
    });
  }

  // marketstatus.js gọi khi mở/đóng panel hoặc đổi tab Phân Tích <-> AI
  function setActive(on) {
    view.open = !!on;
    if (on) {
      state.seenAt = Date.now();
      saveState();
      view.sel = 0;
      if (!getKey()) view.mode = 'settings';
    }
    render(true);
  }

  function toggleSettings() {
    view.mode = view.mode === 'settings' ? 'main' : 'settings';
    render(true);
  }

  function init() {
    load();
    injectCss();
    panel = document.getElementById('msAiHost');
    if (panel) bind();
    render();
    setInterval(tick, 10000); // kiểm tra dày để chạy sát đầu giờ
    setInterval(watchPositions, 10000); // giá / R / TP / SL của lệnh đang chạy (không gọi AI)
    document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
    window.addEventListener('online', tick);
    setTimeout(tick, 8000); // chạy bù sau khi chart chính tải xong
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  
  return {
    runNow: () => runDue(true, view.sym),
    setActive,
    toggleSettings,
    _test: { parseResult, parseChat, applyDailyUpdate, buildPrompt: () => DAILY_PROMPT, callGemini, renderAnalysis, orderText, history: () => history, collab: () => collab, quotaSummary, ptDate, nextPtMidnightMs, sendChat, checkPlan, numbersIn },
  };
})();