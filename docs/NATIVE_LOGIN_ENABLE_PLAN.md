# Native bemor login'ni serverda yoqish rejasi

Bu reja. Uni yozish paytida serverda hech narsa o'zgartirilmagan. Har bir bosqichni foydalanuvchining o'zi bajaradi yoki alohida ruxsat beradi.

## Hozirgi holat (2026-11-28)

- `3f5dc01` `master`da va deploy qilingan.
- `NATIVE_PATIENT_SESSION_ENABLED=false`: `/backend/mobile/session/login` 404 qaytaradi.
- Server `.env`iga uchta `NATIVE_` o'zgaruvchisi yozilgan (foydalanuvchi tekshirgan).
- Haqiqiy serverda login, HTTPS tanilishi, hop soni va 8 KiB limit **sinalmagan**.

Mobil manzil: `https://mnhospital.uz/backend/mobile/session/{login,refresh,logout}`. Nginx'ni o'zgartirish shart emas.

Server papkasi: `/root/MITA2/mnhospital-project/mnhospital`. Quyida "serverda" deyilgan buyruqlar shu papkada bajariladi.

## 1. Server sozlamalari

| O'zgaruvchi | Qiymat |
|---|---|
| `NATIVE_SESSION_RATE_LIMIT_SECRET` | kamida 32 belgili tasodifiy satr (`openssl rand -hex 32`), `SECRET_TOKEN`dan alohida |
| `NATIVE_SESSION_TRUST_PROXY_HOPS` | `1` (2-bo'limga qarang) |
| `NATIVE_PATIENT_SESSION_ENABLED` | 5-bosqichgacha `false` |

Secretni chatga, git'ga yoki logga yozmang. Tekshirish:

```bash
grep '^NATIVE_' .env | sed 's/\(SECRET=\).*/\1***/'
grep '^NATIVE_SESSION_RATE_LIMIT_SECRET=' .env | cut -d= -f2- | tr -d '\r\n' | wc -c
```

## 2. Hop soni

Hop soni: so'rov API'ga yetguncha o'tadigan, o'zingiz boshqaradigan proxy'lar soni.

```bash
dig +short mnhospital.uz
nginx -T 2>/dev/null | grep -nE 'real_ip|set_real_ip_from'
nginx -T 2>/dev/null | grep -A8 'location ^~ /backend/'
```

- `dig` server IP'sini (`76.13.242.85`) qaytarsa va oldida CDN yoki load balancer bo'lmasa: `1`.
- `/backend/` blokida `X-Forwarded-For $proxy_add_x_forwarded_for` va `X-Forwarded-Proto $scheme` turishi shart.
- Oldiga CDN yoki yana bitta proxy qo'shilsa, qiymatni qayta hisoblang (ruxsat etilgani 1–3).

Amalda tasdiqlash 6-bosqichda.

## 3. Yoqishdan oldin: Nginx va TLS

O'z kompyuteringizda:

```bash
echo | openssl s_client -connect mnhospital.uz:443 -servername mnhospital.uz 2>/dev/null | openssl x509 -noout -subject -dates
curl -sI http://mnhospital.uz/backend/mobile/session/login | head -3
head -c 9000 /dev/zero | tr '\0' a | sed 's/.*/{"x":"&"}/' | curl -s -w '  [%{http_code}]\n' -H 'Content-Type: application/json' --data-binary @- https://mnhospital.uz/backend/mobile/session/login
```

Kutilgani: sertifikat muddati o'tmagan; HTTP `301` bilan `https`ga yo'naltiradi; katta body `413` `Request is too large` (flag o'chiq paytda ham).

Serverda:

```bash
nginx -t
certbot certificates
ss -ltnp | grep -E ':(2001|2002|2003)\b'
```

Kutilgani: Nginx testi o'tadi; portlar faqat `127.0.0.1`da.

Mobil ilova faqat `https://` ishlatsin: `http://`ga yuborilgan parol yo'naltirishdan oldin ochiq ketadi.

## 4. Test bemor akkaunti

- Saytning oddiy ro'yxatdan o'tish sahifasida alohida akkaunt oching (masalan, nik `nativetest01`). Haqiqiy bemor ma'lumotini ishlatmang.
- Parolni faqat o'zingiz biling; faylga yoki chatga yozmang.
- Bu production bazasiga yozuv qo'shadi. Sinovdan keyin akkauntni admin paneldan bloklang.

## 5. Flag'ni yoqish

Kam foydalanuvchi bo'ladigan vaqtda. Restart paytida konteyner `npm install` va build qiladi, API bir necha daqiqa ishlamaydi.

```bash
cp .env /root/mnhospital.env.bak && chmod 600 /root/mnhospital.env.bak
sed -i 's/^NATIVE_PATIENT_SESSION_ENABLED=.*/NATIVE_PATIENT_SESSION_ENABLED=true/' .env
docker compose restart mnhospital-api
docker compose logs -f --since 5m mnhospital-api
```

`MongoDB is connected into production db` chiqqach `Ctrl+C`.

## 6. Sinov

### 6.1 HTTPS tanilishi

```bash
curl -s -w '  [%{http_code}]\n' -H 'Content-Type: application/json' -d '{}' https://mnhospital.uz/backend/mobile/session/login
```

- `400` (validatsiya xatosi): to'g'ri.
- `403 Secure transport is required`: hop soni yoki `X-Forwarded-Proto` noto'g'ri.
- `404`: flag o'qilmagan yoki restart tugamagan.

Serverda, proxy'siz so'rov rad etilishi kerak (`403`):

```bash
curl -s -w '  [%{http_code}]\n' -H 'Content-Type: application/json' -d '{}' http://127.0.0.1:2001/mobile/session/login
```

### 6.2 Login, refresh, replay, logout

O'z kompyuteringizda. Skript parolni so'raydi va tokenlarni ekranga chiqarmaydi:

```bash
python3 scripts/check-native-session.py https://mnhospital.uz/backend nativetest01
```

Hamma qator `OK` bo'lishi kerak. U 3 ta login urinishini sarflaydi (limit: bitta nik va tarmoq uchun 15 daqiqada 5 ta, muvaffaqiyatlilari ham sanaladi).

### 6.3 Rate limit va mijoz IP'si

Mavjud bo'lmagan nik bilan, test akkauntni qulflab qo'ymaslik uchun:

```bash
for i in 1 2 3 4 5 6; do curl -s -o /dev/null -w '%{http_code} ' -H 'Content-Type: application/json' -H "X-Forwarded-For: 198.51.100.$i" -d '{"memberNick":"no-such-user","memberPassword":"wrong-password"}' https://mnhospital.uz/backend/mobile/session/login; done; echo
```

- Kutilgani `401 401 401 401 401 429`: soxta `X-Forwarded-For` limitni aylanib o'tolmaydi.
- Darhol **boshqa tarmoqdan** (masalan, telefon interneti) o'sha nik bilan bitta so'rov yuboring: `401` chiqishi kerak. `429` chiqsa, API hamma mijozni bitta IP deb ko'ryapti, ya'ni hop soni noto'g'ri.

Bitta tarmoqdan jami limit 15 daqiqada 20 ta urinish.

### 6.4 Qo'shimcha

- Test akkaunt bilan login qilib, 16 daqiqa kuting: refresh `401` (idle expiry).
- Akkauntni admin paneldan bloklang: login va refresh `401`.
- Saytda browser login, sahifani yangilash va logout avvalgidek ishlaydi.
- Serverda logda maxfiy ma'lumot yo'qligi (`0` chiqishi kerak):

```bash
docker compose logs --since 30m mnhospital-api | grep -ciE 'memberPassword|refreshToken|eyJ[A-Za-z0-9_-]{20}'
```

## 7. Rollback

Funksiyani o'chirish (birinchi chora):

```bash
sed -i 's/^NATIVE_PATIENT_SESSION_ENABLED=.*/NATIVE_PATIENT_SESSION_ENABLED=false/' .env
docker compose restart mnhospital-api
```

Keyin mobil yo'l yana `404` qaytaradi. Berilgan access tokenlar 15 daqiqagacha amal qiladi; darhol to'xtatish kerak bo'lsa akkauntni bloklang.

Sayt ham buzilsa, kodni oldingi versiyaga qaytaring:

```bash
git checkout ea1601a && docker compose restart mnhospital-api
```

## 8. Yakunlash

- Natijalarni (commit, buyruqlar, qurilma va OS, hal bo'lmagan xatolar) mobil repodagi `docs/ai/TESTING.md`ga yozing.
- Flag'ni `true` qoldirish faqat 6-bosqich to'liq o'tsa. Qurilma sinovlari (iOS, Android) tugamaguncha mobil ilovani foydalanuvchilarga bermang.
- `/root/mnhospital.env.bak` endi kerak bo'lmasa o'chiring: unda production parollari bor.
