# VNY doğrulama

Discord'daki Verify butonunun arkasındaki sistem ve yönetim paneli. Buton, Discord'un kendi izin penceresini uygulamanın içinde açar. Üye onayladıktan sonra ana site (`BRAND_WEBSITE`) açılır. Reddedilen ya da vazgeçen kişi de aynı yere gider, üyelere ait hiçbir sayfa yoktur. Reddin nedenini bot özel mesajla yazar, özel mesajı kapalı olanı doğrulama kanalında etiketler ve bir dakika sonra o mesajı siler. Ayrı bir barındırma gerekmez: bot hepsini kendi ücretsiz Render servisinden yayınlar.

- `/admin` yönetim paneli, `/callback` Discord'un onaydan sonra döndüğü adres. Diğer her adres ana siteye yönlendirir
- `lib/` hem site hem bot (`src/verify/`) tarafından kullanılır, `lib/server.js` siteyi botun HTTP sunucusuna bağlar
- `npm install`, sonra `npm run demo` sahte üyelerle her şeyi yerelde açar: http://localhost:4310/login/admin
- `npm test` testleri çalıştırır (gerçek Postgres motoru, sahte Discord)

## Kurulum

**1. Supabase.** Doğrulama kendi projesini kullanır. O projenin SQL Editor'ında [schema.sql](schema.sql) dosyasının tamamını çalıştırın. Doğrulama tabloları `verify_` ile başlar. `order_claims` kullanılmış siparişleri, `bot_store` botun kendi ayarlarını ve kayıtlarını tutar.

**2. Discord sunucusu.** Sunucu Ayarları, Roller bölümünde botun rolünü üye ve müşteri rollerinin üstüne taşıyın. Discord, bir botun kendi rolünün üstündeki rolü vermesine izin vermez.

**3. Discord Developer Portal.** Botun kendi uygulamasında OAuth2 sayfasını açın:
- Redirects bölümüne `https://SERVİS-ADRESİNİZ.onrender.com/callback` ekleyin
- Client Secret değerini 5. adım için kopyalayın

**4. Gizli anahtar.** Bir kez üretin ve güvenli bir yerde saklayın. Kaybolursa ya da değişirse kayıtlı izinler okunamaz, herkesin yeniden doğrulaması gerekir.

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

**5. Render.** Botun servisinde Environment sayfasına ekleyin:

| Değişken | Değer |
| --- | --- |
| `VERIFY_SECRET` | 4. adımdaki anahtar |
| `DISCORD_CLIENT_SECRET` | 3. adımdaki Client Secret |
| `VERIFY_SUPABASE_URL` | Doğrulama projesinin adresi |
| `VERIFY_SUPABASE_KEY` | Aynı projenin `service_role` anahtarı |

`AUTHORIZED_USERS` panele girebilecek Discord ID'lerini belirler (virgülle). İzin penceresinde başka bir siteniz görünsün isterseniz, o sitede bir yolu sorgusuyla birlikte bu servisin `/callback` adresine yönlendirin, o yolu `VERIFY_REDIRECT_URL` olarak yazın ve Redirects bölümüne ekleyin. Üyeler de pano girişi de bu adresten döner, Redirects bölümünde yalnızca o gerekir. Kendi alan adınızı bağlarsanız `VERIFY_SITE_URL` ekleyin ve 3. adımdaki adresi de ona göre girin.

**6. Kodu gönderin.** `main` dalına push edince Render kendisi dağıtır. Bot açılınca üye rolünü seçer ve mesajı doğrulama kanalına gönderir. Rol sırası yanlışsa mesajı göndermez, 5 dakikada bir yeniden dener.

**7. Kontrol.** Discord'da `/verify status` eksikleri listeler. Sonra doğrulama kanalındaki eski RestoreCord mesajını silin. Üye rolünü katılanlara otomatik veren başka bir bot varsa kapatın.

Başka rol ya da kanal için: `/verify setup role:@Rol channel:#kanal log_channel:#log`

## Panodan değiştirilebilenler

- **Admins:** `AUTHORIZED_USERS` içindekiler sahiptir, panoya başka yöneticileri Discord ID ile ekler ve çıkarırlar. Eklenen yöneticiler her şeyi yapabilir ama kimseye erişim veremez.
- **Settings:** Kurallar, Discord'daki mesajın yazısı ve görünümü, mesajın kanalı, onaydan sonra açılan sayfa ve özel mesaj. Varsayılanlar `lib/custom.js` içindedir.
- Overview, Members ve Activity sayfaları açıkken kendini günceller.

## Sunucu kaybolursa

1. Yeni sunucuyu açın. Sahibi ana sunucunun sahibi ya da `AUTHORIZED_USERS` listesinden biri olmalı, bot başkasının sunucusundan kendiliğinden çıkar. Panelde **Restore** sayfasındaki bağlantıyla botu ekleyin.
2. Sunucuyu ve rolü seçip başlatın. Yaklaşık saniyede bir üye eklenir. Bot yeniden başlasa da kaldığı yerden devam eder.
3. **Bittikten sonra** Render'da `DISCORD_GUILD_ID` değerini yeni sunucuyla değiştirin. Önce değiştirirseniz herkes "Left" görünür ve "Include members who left" kutusu gerekir.
4. Yeni sunucuda `/verify setup` çalıştırın.

Toplu atma saldırısında üyeler de "Left" sayılır, o durumda da bu kutuyu işaretleyin.

Bilinmesi gerekenler:

- Bot uygulaması kapatılırsa kayıtlı izinler de geçersiz olur. Başka bir uygulamaya taşınamaz.
- Discord'un kural ihlali yüzünden kapattığı bir topluluğu yeniden kurmak hesapları riske atar.
- Üye uygulamayı Discord hesabından kaldırırsa geri eklenemez, panelde "Withdrew permission" görünür.
