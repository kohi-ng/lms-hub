# Thư viện vendor cục bộ (Offline, không dùng CDN lúc chạy)

Toàn bộ tệp được tải một lần bằng `curl` với phiên bản ghim cố định (khớp bộ thư viện của GAS cũ):

| Thư viện | Phiên bản | Giấy phép | Nguồn tải | Tệp & SHA-256 |
| :--- | :--- | :--- | :--- | :--- |
| `marked` | `15.0.6` | MIT | `https://cdn.jsdelivr.net/npm/marked@15.0.6/marked.min.js` | `marked.min.js` (`8b10a6173d524fc6c97bc9589ba8383e0212d5c0d617e1519e5f4e6a0c9f224f`) |
| `DOMPurify` | `3.2.4` | Apache-2.0 / MPL-2.0 | `https://cdn.jsdelivr.net/npm/dompurify@3.2.4/dist/purify.min.js` | `purify.min.js` (`8eb41b658831fab175fad9bcd00fcb2d84e0ed3a25a55053d4ecd4444b8b43a0`) |
| `KaTeX` | `0.16.11` | MIT | `https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/` | `katex/katex.min.js` (`e6bfe5deebd4c7ccd272055bab63bd3ab2c73b907b6e6a22d352740a81381fd4`)<br>`katex/auto-render.min.js` (`7b57d427ac6270677daf8d8380ded2cc73336f9149a167b8e1fe0d6ef66604ae`)<br>`katex/katex.min.css` (chỉ giữ `.woff2`, `f0dbfcc2940b4d788c805c1a1e117e898d2814b0f1a52bf16640543216e0964d`)<br>`katex/fonts/*.woff2` (20 tệp font woff2) |
| `KaTeX mhchem` | `0.16.11` | MIT | `https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/mhchem.min.js` | `katex/mhchem.min.js` (`f0ca03df194b8c3d6017ff455db6a0ef98857905663fa311a6cded788b15340b`) |
