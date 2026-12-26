# Ngân hàng câu hỏi Lập trình mạng

Web luyện tập offline gọn nhẹ cho toàn bộ **537 câu hỏi** (410 câu 1 đáp án, 127 câu nhiều đáp án, chia làm 14 chủ đề) được trích xuất trực tiếp từ tài liệu Google Docs:
[Câu hỏi Lập Trình Mạng](https://docs.google.com/document/d/1j8GLEl0W6_pwFtvBHFjOogTMZnW2dOSarPMmucKt-4w/edit)

## Cách mở nhanh

Chỉ cần mở trực tiếp file [`index.html`](index.html) bằng trình duyệt (Chrome, Edge, Firefox...) — không cần cài đặt hay build, hoạt động ngay cả khi không có mạng.

## Tính năng chính

- **Một màn hình luyện tập duy nhất**: Lọc theo 14 chủ đề, trạng thái (`Chưa làm`, `Làm sai`, `Đã làm đúng`, `Đã đánh dấu`, `1 đáp án`, `nhiều đáp án`), tìm kiếm tiếng Việt có/không dấu hoặc theo số câu (`61`, `14-20`).
- **Vào lại câu luôn làm mới**: Mỗi khi chuyển câu, chọn lại từ bảng câu hỏi, đổi chủ đề hoặc bộ lọc, câu hỏi luôn mở ở trạng thái sạch để tự chọn lại từ đầu (không hiện sẵn đáp án vừa làm). Màu xanh/đỏ trên **Bảng câu hỏi** và chỉ số `X/537` trên thanh tiêu đề vẫn lưu tiến độ tự động qua `localStorage`.
- **Nút Thi lại / Làm lại rõ ràng**:
  - **`🔁 Thi lại phần này`**: Đặt lại kết quả Đúng/Sai của toàn bộ câu đang lọc (chủ đề hiện tại hoặc kết quả tìm kiếm) để làm lại từ câu 1 (nếu đang lọc `Làm sai`/`Đã làm đúng`, bộ lọc sẽ tự chuyển về `Tất cả` để tránh màn hình trống).
  - **`🎯 Ôn câu sai (N)`**: Nằm ngay trong bảng câu hỏi và banner tổng kết khi làm xong.
  - **`↺ Làm lại tất cả`**: Trên thanh tiêu đề để xóa toàn bộ lịch sử 537 câu và bắt đầu lại từ đầu.
  - **Banner hoàn thành**: Khi trả lời hết phần đang học hoặc tới câu cuối, hiện điểm quy đổi hệ 10 kèm nút **Ôn lại câu sai** và **Thi lại phần này**.
- **Hỗ trợ câu nhiều đáp án**: Chấm chính xác theo bộ đáp án đầy đủ, báo rõ `Đáp án đúng bị thiếu`, giữ cố định thứ tự khi tick chọn từng đáp án dù bật `Xáo trộn đáp án`.
- **Giải thích đáp án chi tiết (`data/explanations.js`)**: Ngay sau khi chọn đáp án hoặc bấm `Xem đáp án`, hiển thị phần giải thích tiếng Việt ngắn gọn, không phụ thuộc thứ tự A/B/C/D (an toàn khi bật xáo trộn đáp án).
- **Light / Dark mode** & responsive cho điện thoại.

## Phím tắt

- `1`–`4`: Chọn đáp án A–D
- `Enter` / `Space`: Kiểm tra đáp án (câu nhiều đáp án) hoặc sang câu tiếp theo
- `←` / `→`: Chuyển câu trước / câu tiếp
- `B`: Đánh dấu / bỏ đánh dấu câu hỏi
- `R`: Xem đáp án đúng

## Đồng bộ lại dữ liệu từ Google Doc

Nếu tài liệu gốc có cập nhật câu hỏi hoặc đáp án in đậm, chạy lại script:

```powershell
node scripts/sync-gdocs.mjs
```
