# PhotoTrip Share

Trạm trung chuyển ảnh gốc **tạm thời** giữa 2 thiết bị. Không nén, không giảm chất lượng.
Không phải nơi lưu trữ: ảnh chính luôn nằm trên thiết bị của mỗi người.

- Người có mã PIN tạo phiên (1, 3 hoặc 7 ngày), gửi link / mã QR cho người kia. Mỗi phiên chỉ 2 người.
- Hai người cùng gửi ảnh lên song song và tải ảnh của nhau về (máy tính: lưu thẳng vào thư mục; iPhone: lưu vào app Ảnh).
- Người tạo đóng phiên sớm được; khi đóng hoặc hết hạn, mọi file bị xoá.
- Tổng dung lượng mọi phiên ≤ 9,5 GB (`LIMIT_BYTES`), để luôn nằm trong 10 GB miễn phí của Cloudflare R2.

## Cài lên Cloudflare (một lần)

1. Cloudflare → **R2 Object Storage** → bật R2 (Cloudflare có thể yêu cầu thêm thẻ để xác minh; dưới 10 GB vẫn miễn phí).
2. Cloudflare → **Workers & Pages** → **Create** → **Import a repository** → chọn repo này, nhánh `share` → **Deploy**.
   Lần deploy đầu, Cloudflare tự tạo R2 bucket `phototrip-share-files` và D1 database `phototrip-share`.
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
