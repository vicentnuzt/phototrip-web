# PhotoTrip Share

Địa chỉ: https://phototrip-share.ldangtruong96.workers.dev

Trạm trung chuyển ảnh gốc **tạm thời** giữa các thiết bị trong nhóm nhỏ (2–4 người). Không nén, không giảm chất lượng.
Không phải nơi lưu trữ: ảnh chính luôn nằm trên thiết bị của mỗi người.

- Người có mã PIN tạo phiên (1, 3 hoặc 7 ngày) cho 2, 3 hoặc 4 người, gửi link / mã QR cho mọi người. Người tạo cho người khác rời phiên được; khách tự rời phiên được.
- Mọi người cùng gửi ảnh lên song song và tải ảnh của nhau về, lọc theo người gửi (máy tính: lưu thẳng vào thư mục; iPhone: lưu vào app Ảnh).
- Người tạo đóng phiên sớm được; khi đóng hoặc hết hạn, mọi file bị xoá.
- Tổng dung lượng mọi phiên ≤ 9,5 GB (`LIMIT_BYTES`). 10 GB miễn phí của Cloudflare R2 tính chung cho cả tài khoản, nên chừa 0,5 GB cho các bucket khác.
- File lưu ở bucket `phototrip-share-apac` (châu Á – Thái Bình Dương). Bucket cũ `phototrip-share-files` (Mỹ) chỉ còn để đọc/xoá file cũ; khi nó trống có thể bỏ binding `OLD_FILES`.

## Cài lên Cloudflare (một lần)

1. R2 bucket `phototrip-share-apac` và D1 database `phototrip-share` đã được tạo sẵn.
2. Cloudflare → **Workers & Pages** → **Create** → **Import a repository** → chọn repo này, nhánh `share` → **Deploy**.
3. Mở địa chỉ `https://phototrip-share.<tên-tài-khoản>.workers.dev` và **đặt mã PIN ngay** (chỉ làm một lần).
   Hoặc đặt sẵn secret `CREATE_PIN` trong Settings → Variables and Secrets của Worker.

Mỗi lần đẩy code mới lên nhánh `share`, Cloudflare tự deploy lại.

## Chạy thử trên máy

```
npm install
npx wrangler dev
```

## Cấu trúc

- `src/worker.js` – API: phiên, giữ chỗ dung lượng (nguyên tử trong D1), tải lên nhiều phần qua R2, tải xuống có Range, cron dọn dẹp mỗi giờ.
- `public/` – giao diện (HTML/CSS/JS thuần). `media.js` tạo ảnh thu nhỏ / xem trước trong trình duyệt (kể cả RAW và video).
