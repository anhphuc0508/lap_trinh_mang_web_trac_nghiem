# Ngân hàng câu hỏi Lập trình mạng

Web học tập và ôn thi trắc nghiệm offline cho toàn bộ **537 câu hỏi** (410 câu 1 đáp án, 127 câu nhiều đáp án, chia làm 14 chủ đề) được trích xuất trực tiếp từ tài liệu Google Docs:
[Câu hỏi Lập Trình Mạng](https://docs.google.com/document/d/1j8GLEl0W6_pwFtvBHFjOogTMZnW2dOSarPMmucKt-4w/edit)

## Cách mở nhanh

Chỉ cần mở trực tiếp file [`index.html`](index.html) bằng trình duyệt (Chrome, Edge, Firefox...) — không cần cài đặt hay build, hoạt động ngay cả khi không có mạng.

Hoặc chạy server nội bộ bằng Node.js nếu muốn truy cập qua `http://localhost`:

```powershell
npx --yes serve .
```

## Các chế độ học tập

- **Luyện tập**: Lọc theo 14 chủ đề, trạng thái (`Chưa làm`, `Làm sai`, `Đã làm đúng`, `Đã đánh dấu`, `1 đáp án`, `nhiều đáp án`), tìm kiếm tiếng Việt không dấu/có dấu hoặc theo số câu (`61`, `14-20`). Hỗ trợ xáo trộn câu hỏi/đáp án, hiện số đáp án cần chọn, chấm điểm chính xác cho câu nhiều đáp án (đánh dấu rõ đáp án đúng bị thiếu), tự chuyển câu khi đúng, đánh dấu sao và bảng câu hỏi.
- **Thi thử**: Chọn số câu (`20/30/40/50/60/100` hoặc tùy chỉnh), thời gian (`15–90 phút` hoặc không giới hạn), chọn phạm vi chủ đề, gắn cờ xem lại, đồng hồ đếm ngược tự nộp bài, chấm điểm hệ 10, phân tích theo chủ đề và xem lại chi tiết câu sai.
- **Flashcard**: Lật thẻ để ôn nhanh theo chủ đề, câu sai hoặc câu đã đánh dấu. Hỗ trợ ẩn/hiện 4 lựa chọn ở mặt trước và đánh dấu `Đã thuộc` / `Chưa nhớ`.
- **Tra cứu**: Danh sách toàn bộ câu hỏi kèm nút **`Hiện đáp án in đậm`** (mặc định bật, in đậm và tô nổi đáp án đúng), tìm kiếm nhanh và phân trang 50 câu/lần.
- **Thống kê**: Tổng quan tiến độ, tỉ lệ chính xác theo từng chủ đề, lịch sử thi thử, xuất/nhập file JSON sao lưu tiến độ và đặt lại dữ liệu.

## Phím tắt

- **Luyện tập**:
  - `1`–`4`: Chọn đáp án A–D
  - `Enter` / `Space`: Kiểm tra đáp án (câu nhiều đáp án) hoặc sang câu tiếp theo
  - `←` / `→`: Chuyển câu trước / câu tiếp
  - `B`: Đánh dấu / bỏ đánh dấu câu hỏi
  - `R`: Xem đáp án đúng
- **Flashcard**:
  - `Space`: Lật thẻ
  - `←` / `→`: Chuyển thẻ trước / thẻ tiếp

## Đồng bộ lại dữ liệu từ Google Doc

Nếu tài liệu gốc có cập nhật câu hỏi hoặc đáp án in đậm, chạy lại script:

```powershell
node scripts/sync-gdocs.mjs
```

Script sẽ tự động tải tài liệu bằng `gdocs` CLI, kiểm tra tính hợp lệ (4 lựa chọn/câu, ít nhất 1 đáp án đúng/câu) và cập nhật lại `data/questions.json` cùng `data/questions.js`.
