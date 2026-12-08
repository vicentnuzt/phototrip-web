# PhotoTrip Web

Bản web đi kèm app PhotoTrip trên Samsung Tab. Mở bằng trình duyệt trên **PC, Mac, iPhone, iPad, Android**, đọc cùng thư mục thư viện (`PhotoTrip`) mà app tablet tạo ra. Ảnh chỉ được đọc trên máy đang dùng, **không tải lên server nào**.

## Làm được gì

- Danh sách chuyến đi (ảnh bìa, số ảnh, số ảnh giữ/loại, dung lượng)
- Lưới ảnh với bộ lọc: Chưa chọn / Giữ / Loại / Mờ / Nhắm mắt / Tốt nhất mỗi nhóm / Video, thanh trượt ngưỡng mờ, **Tự đề xuất**
- Xem ảnh lớn, vuốt hoặc dùng phím ← →, **So sánh 2 ảnh cạnh nhau**, phím tắt K (giữ), X (loại), U (bỏ chọn), C (so sánh)
- Dùng cho ảnh của mọi hãng máy (Fujifilm, Lumix, Canon, Nikon, Sony…). Mở được ảnh chỉ có RAW nhờ ảnh xem trước nằm trong file (RAF, CR2, NEF, ARW, RW2, DNG…) và phát video
- Thống kê: tiêu cự, khẩu, ISO, tốc độ, giờ chụp, số ảnh theo tháng, tỷ lệ giữ theo chuyến, ống kính
- Chạy offline sau lần mở đầu (PWA), cài lên màn hình chính như app
- Nút **Xem thử với dữ liệu mẫu** để thử khi chưa có thư viện

## Lọc ảnh bất kỳ (không cần app tablet)

- **iPhone, iPad:** bấm **Chọn ảnh** để lấy ảnh từ app Ảnh, hoặc cắm máy ảnh (chế độ đọc thẻ) / đầu đọc thẻ vào cổng USB-C rồi bấm **Chọn thư mục ảnh** và chọn thư mục `DCIM` (cần iOS 18.4 trở lên).
- **PC (Chrome, Edge):** bấm **Mở thư mục ảnh**, chọn thẻ nhớ hoặc thư mục `DCIM`.
- Web tự đọc EXIF (ngày chụp, tiêu cự, khẩu, ISO…), ghép JPEG với RAW cùng tên, chia theo ngày, phân tích **ảnh mờ** và **ảnh chụp liên tục** ngay trên máy. Lựa chọn Giữ / Loại và kết quả phân tích được nhớ khi chọn lại đúng các ảnh đó.
- Phát hiện mắt nhắm chỉ có trên app tablet.

## Khác nhau theo thiết bị

| Thiết bị | Cách mở | Lưu lựa chọn Giữ / Loại |
| --- | --- | --- |
| PC/Mac **Chrome hoặc Edge**, Android Chrome | “Mở thư mục thư viện” → chọn `PhotoTrip` | **Ghi thẳng vào `trip.json`**; có nút “Chép ảnh Giữ → CHON” và “Xuất ảnh Giữ ra thư mục…” |
| iPhone, iPad, Safari, Firefox | “Chọn thư mục” (hoặc “Chọn file của một chuyến đi”) | Nhớ trên trình duyệt đó; nút **Tải trip.json** để chép đè vào thư mục gốc; nút **Lưu ảnh Giữ vào máy** (lưu vào app Ảnh qua bảng Chia sẻ) |

Trên iPhone/iPad: cắm SSD (hoặc đầu đọc thẻ) vào cổng USB-C, thư mục sẽ hiện trong app **Tệp**.

App tablet từ bản 0.2 lưu sẵn ảnh thu nhỏ vào `<chuyến đi>/.thumbs/`, nên lưới ảnh trên iPhone/iPad hiện rất nhanh. Với chuyến đi phân tích bằng bản cũ, hãy bấm “Phân tích lại” trên tablet một lần.

## Đưa lên mạng (miễn phí, khoảng 2 phút)

Cần HTTPS để trình duyệt cho phép mở thư mục và chạy offline. Chọn một trong các cách:

**Netlify Drop (dễ nhất):** mở https://app.netlify.com/drop → kéo cả thư mục `phototrip-web` thả vào → nhận ngay một đường link. Tạo tài khoản miễn phí để giữ link lâu dài.

**Cloudflare Pages:** dash.cloudflare.com → Workers & Pages → Create → Pages → Upload assets → kéo thư mục vào.

**GitHub Pages:** tạo repo mới → Upload files (tải 7 file trong thư mục) → Settings → Pages → Branch: `main`, thư mục `/ (root)` → Save.

Sau đó mở link trên iPhone/iPad → nút Chia sẻ → **Thêm vào MH chính** để dùng như app.

## Thử trên máy tính trước

Trong thư mục `phototrip-web`, chạy `python -m http.server 8000` rồi mở http://localhost:8000 bằng Chrome (localhost được coi là an toàn nên mọi tính năng đều chạy).

## File

| File | Vai trò |
| --- | --- |
| `index.html` | Toàn bộ app (HTML, CSS, JavaScript), không cần build |
| `sw.js` | Lưu bộ nhớ đệm để chạy offline |
| `manifest.webmanifest`, `icon*.png`, `icon.svg` | Thông tin để cài lên màn hình chính |

Dữ liệu dùng chung với app tablet: `trip.json` trong từng thư mục chuyến đi. Web chỉ sửa trường `rating` của từng ảnh, giữ nguyên mọi thứ khác.
