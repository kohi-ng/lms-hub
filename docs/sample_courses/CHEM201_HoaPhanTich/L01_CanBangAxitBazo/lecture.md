---
title: Cân bằng axit - bazơ và tính pH dung dịch
subject: CHEM201
lesson: L01
---

# Cân bằng axit - bazơ và tính pH dung dịch

## 1. Định luật tác dụng khối lượng

Với một đơn axit yếu $HA$ có nồng độ ban đầu $C$ (M) và hằng số phân ly axit $K_a$:

$$HA \rightleftharpoons H^+ + A^-, \qquad K_a = \frac{[H^+][A^-]}{[HA]}$$

Khi $C \cdot K_a \gg K_w$ và $\frac{K_a}{C} \ll 1$, ta có công thức gần đúng quen thuộc:

$$[H^+] \approx \sqrt{C \cdot K_a}, \qquad pH = -\log_{10}[H^+]$$

Ví dụ với dung dịch $CH_3COOH$ $0.1M$ có $K_a = 1.8 \times 10^{-5}$:

$$[H^+] \approx \sqrt{0.1 \times 1.8 \times 10^{-5}} \approx 1.34 \times 10^{-3}\,\text{M} \Rightarrow pH \approx 2.87$$

## 2. Phương trình điều kiện proton (ĐKP)

Để tính pH chính xác cho dung dịch đa axit hoặc muối lưỡng tính (như $NaH_2PO_4$), thực hiện 3 bước:

1. **Chọn mức không (trạng thái quy chiếu):** chọn các cấu tử chiếm ưu thế ban đầu trong dung dịch (thường là các ion/phân tử đưa vào và $H_2O$).
2. **Viết phương trình cân bằng proton:** tổng nồng độ proton nhận thêm bằng tổng nồng độ proton cho đi.
3. **Biện luận gần đúng:** đối chiếu bậc độ lớn của $K_{a1}, K_{a2}, K_{a3}$ và $K_w$ để lược bỏ các số hạng không đáng kể, sau đó kiểm tra lại giả thiết.

Với muối lưỡng tính $NaHA$ của axit đa chức $H_3A$:

$$[H^+] + [H_3A] = [OH^-] + [HA^{2-}] + 2[A^{3-}]$$

Nếu bỏ qua nấc phân ly thứ 3 và nước:

$$[H^+] \approx \sqrt{\frac{K_{a1}(K_{a2} C + K_w)}{K_{a1} + C}}$$

## 3. Dung dịch đệm (Henderson - Hasselbalch)

Với hệ đệm gồm axit yếu $HA$ ($C_a$) và bazơ liên hợp $A^-$ ($C_b$):

$$pH \approx pK_a + \log_{10}\frac{C_b}{C_a}$$
