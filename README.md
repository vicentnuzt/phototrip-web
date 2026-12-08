# PhotoTrip (app Android)

App nhỏ để chép ảnh từ máy ảnh về tablet Android:

1. Cắm máy ảnh vào tablet bằng cáp USB-C (Fujifilm: chế độ kết nối PC = USB CARD READER).
2. App hiện ảnh trên máy ảnh, chia theo ngày. Lọc JPEG / RAW / Video / Chưa tải / theo ngày.
3. Chạm để chọn (có Chọn tất cả, Chọn cả ngày). Bấm kính lúp hoặc nhấn giữ để xem lớn và xem thông số chụp.
4. Bấm **Tải về**: lưu vào Bộ sưu tập (DCIM/PhotoTrip) hoặc thư mục tự chọn, có thể đặt tên album.

Cũng mở được thẻ nhớ / đầu đọc thẻ (nút **Mở thẻ nhớ**).

## Cài đặt

Mỗi lần đẩy code lên nhánh `android`, GitHub tự build APK. Mở link sau trên tablet để tải bản mới nhất:

https://github.com/vicentnuzt/phototrip-web/releases/latest/download/PhotoTrip.apk

Trên tablet Samsung cần tắt **Auto Blocker** (Cài đặt → Bảo mật và quyền riêng tư) trước khi cài.

## Build trên máy tính

Mở thư mục này bằng Android Studio rồi bấm Run. File `app/phototrip.jks` là khóa ký riêng cho app cá nhân này
(để bản mới cài đè được lên bản cũ), không dùng cho app phát hành.

## Cấu trúc

- `core/` – đọc EXIF, RAF, MP4 (Kotlin thuần), gom file JPEG + RAW thành một tấm.
- `source/` – đọc máy ảnh qua MTP/PTP (`MtpSource`) hoặc thẻ nhớ qua SAF (`SafSource`); `Loader` tải ảnh thu nhỏ / xem lớn.
- `importer/` – nơi lưu (Bộ sưu tập hoặc thư mục), chép file kèm kiểm tra dung lượng, dịch vụ chạy nền có thông báo.
- `ui/` – màn hình chính (Jetpack Compose).
