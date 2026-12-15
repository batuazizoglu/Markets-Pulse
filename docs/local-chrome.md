# Lifecell ve KKTCELL için yerel Chrome yedeği

Sunucu, geçici bağlantı hatasında kendi denemelerini tamamladıktan sonra
bilgisayarda çalışan yardımcıdan aynı sayfayı açmasını isteyebilir.
Yardımcı yalnızca bu dört adrese gider.

| Kaynak | Görevi |
| --- | --- |
| [Lifecell Paketler](https://www.lifecelldigital.com/paketler) | Sabit internet kartları, hız seçenekleri ve peşin tutarlar |
| [Lifecell 5G Evinde](https://www.lifecelldigital.com/paketler/superbox-5g-evinde) | Superbox hızları, fiyatları ve abonelik süreleri |
| [KKTCELL Superbox](https://www.kktcell.com/superbox-nedir) | Fiyat kimlikleri ve bağımsız karşılaştırma |
| [Lifecell Superbox](https://www.lifecelldigital.com/superbox-nedir) | Sadece tanıtım sayfasının erişim durumu |

## Bilgisayarda deneme

Google Chrome kurulu güvenilir bir bilgisayarda Node.js 22 ve sunucuyla aynı
kod sürümünü kullanın. Proje dizininde şu komutları çalıştırın.

```sh
PUPPETEER_SKIP_DOWNLOAD=true npm ci
npm run local:chrome -- --check
```

Bu komutlar kurulu Chrome ile ayrı ve geçici bir profil açar. Deneme,
her sayfanın okuma sonucunu terminalde gösterir. MarketPulse'a veri göndermez.
Kart sayısı menü seçeneklerini ve dönen galerideki tekrarları içerebilir.
Benzersiz teklif sayısını sunucu doğrular.

## Eşleştirme ve çalıştırma

1. Sunucuda bu sürüm devreye alındıktan sonra yalnız bu yardımcıya özel 32
   rastgele baytlık bir anahtar üretin. Örneğin `openssl rand -hex 32` kullanın.
   Değeri sohbet, kod, komut geçmişi veya günlüklerde paylaşmayın.
2. Aynı değeri Railway'deki Markets Pulse servisinde ve bilgisayardaki
   güvenli ortamda `MP_LOCAL_CHROME_TOKEN` olarak tanımlayın. Yardımcı
   64 küçük onaltılık karakter bekler. Veritabanı veya yönetici hesabı gerekmez.
3. Bilgisayarda `npm run local:chrome` çalıştırın. Program açık ve bilgisayar
   uyanık olduğu sürece her 10 saniyede bir HTTPS üzerinden
   `www.marketspulse.cloud` adresine iş sorar. İçeriye bağlantı açmaz.
4. İlk zaman aşımından sonra yönetici ekranında Ev İnterneti kaynaklarında
   **Yerel Chrome** ibaresini ve teklif sayılarını kontrol edin. Doğrudan
   okuma başarılı olduğunda yardımcıya görev verilmez.
5. Durdurmak için Ctrl+C kullanın. Erişimi iptal etmek için sunucudaki
   anahtarı kaldırın veya yenileyin ve servis değişikliğini uygulayın.

## Sınırlar ve hata davranışı

- Yalnızca aynı sunucu sürecinde çalışan tek kopyalı kurulum desteklenir.
  Teslim bekleyen işler bellektedir. Yeniden başlatma bunları geçersiz kılar.
- Son 25 saniyede kimliği doğrulanmış bir bağlantı yoksa tarama beklemez.
  Her istek bir kez alınır ve 90 saniye içinde geçerliliğini yitirir.
  Kimlik, kaynak, sürüm ve adres eşleşmelidir. Bilgisayarda en çok iki
  okuma eşzamanlı çalışır. İletilen içerik en fazla 128 KiB olabilir.
- Yardımcı sadece herkese açık kart alanlarını veya tanıtım erişim bilgisini
  gönderir. Sunucu kimlikleri ve fiyatları yeniden hesaplar. Tam sayfa,
  kişisel sekmeler, çerezler ve başvuru formları aktarılmaz. Anahtarı elinde
  tutan kişi bekleyen işe yanıt verebilir. Yalnız güvenilir cihaz kullanın.
- HTTP retleri, sertifika sorunları ve hatalı içerik yerel tarama başlatmaz.
  Yerel kaynak için en az dört farklı aylık sabit paket adı veya dört ayrı
  5G Evinde hızı gerekir. Bunlar 15 Aralık'taki kapsamdan türetilen alt
  sınırlardır. Katalog küçülürse bağımsız doğrulamadan sonra güncellenmelidir.
  Fiyatlar koda yazılmaz. Eksik okuma son başarılı kaydı silmez.
- Sunucudaki tarama takvimi değişmez. Yardımcı veritabanına yazamaz veya
  tarama başlatamaz. Teklif kayıtlarını mevcut tarama akışı oluşturur.

## Otomatik kontroller

`npm test` ayrıştırma, yetkilendirme, bekleme süresi, tekrar teslim ve
değişiklik geçmişini sınar. `node test/local-chrome-flow.mjs`, dört örnek
sayfayı Chromium ile açarak zaman aşımı, yerel aktarım ve yeniden doğrulamayı
birlikte test eder. Üretime ve gerçek kaynak sitelerine bağlanmaz.
