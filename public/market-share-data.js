// BTHK, Elektronik Haberleşme Sektörü 3 Aylık Veriler Raporu, 2026.
// Each snapshot uses the issue for that quarter, not retrospective tables.
// Mobile pairs always follow [K.K. Turkcell, Telsim]. ISP shares are the
// published percentages, in published order. An omitted provider has no value.
window.MarketPulseBthk = {
  index: 'https://www.bthk.org/pazar-verileri-sektorel-raporlar/',
  operators: ['KKTCELL', 'Telsim'],
  reports: [
    {
      id: 'Q1', period: 'Ocak – Mart', published: 'Haziran',
      url: 'https://www.bthk.org/Documents/raporlar/pazar-verileri-sektorel-raporlar/2026%20Q1%20Raporu.pdf',
      active: [493986, 457370], registered: [688504, 504615], // Figure 3
      arpu: [242.35, 209.91], // Figure 16, TL/month
      postpaidLoss: [1.9, 2.8], prepaidLoss: [11.2, 20.9], // Figure 9
      ports: 6554, mobileSales: 894716632, ispSales: 560978730, // Fig. 7, Table 2, Fig. 47 text
      // Figure 44, subscriber and revenue shares respectively
      subscribers: {
        Netonline: 36.6, Lifecell: 22.1, Vodafone: 8.6, 'Arınet Security': 8.0, Cypking: 4.7,
        Flytom: 3.3, Comtech: 2.9, SurfaceNet: 2.1, Primenet: 2.1, Towernet: 1.5, Diğer: 8.3
      },
      revenue: {
        Netonline: 33.3, Lifecell: 27.8, Vodafone: 13.3, 'Arınet Security': 7.0, KKTCELL: 3.7,
        Primenet: 2.7, Flytom: 2.3, SurfaceNet: 2.0, Cypking: 1.9, 'Cyprus Skynet': 1.1, Diğer: 4.8
      },
      insights: [
        ['Aktif ve kayıtlı hat farkı', 'KKTCELL’in aktif hat sayısı Telsim’den 36.616 fazla. Kayıtlı hatlarda bu fark 183.889’a çıkıyor. İki ölçü farklı büyüklükte bir rekabet avantajı gösteriyor.'],
        ['Hat başına gelir', 'KKTCELL’in aylık ortalama geliri hat başına 32,44 TL daha yüksek. Ön ödemeli hatlardaki kayıp oranı ise Telsim’den 9,7 puan düşük.'],
        ['Lifecell’in gelir payı daha yüksek', 'Lifecell, abonelerin %22,1’ine ve gelirin %27,8’ine sahip. Netonline ile farkı abonede 14,5 puan iken gelirde 5,5 puan.']
      ]
    },
    {
      id: 'Q2', period: 'Nisan – Haziran', published: 'Eylül',
      url: 'https://www.bthk.org/Documents/raporlar/pazar-verileri-sektorel-raporlar/2026%20Q2%20Raporu.pdf',
      active: [503015, 454428], registered: [716194, 497963],
      arpu: [261.01, 239.43], postpaidLoss: [1.8, 2.8], prepaidLoss: [7.0, 25.9],
      ports: 4987, mobileSales: 991895634, ispSales: 615763132,
      subscribers: {
        Netonline: 37.4, Lifecell: 21.2, Vodafone: 8.3, 'Arınet Security': 7.9, Cypking: 4.7,
        Flytom: 3.3, Comtech: 3.0, SurfaceNet: 2.4, Primenet: 2.0, Towernet: 1.5, Diğer: 8.2
      },
      revenue: {
        Netonline: 35.0, Lifecell: 27.1, Vodafone: 13.6, 'Arınet Security': 7.4, KKTCELL: 3.3,
        SurfaceNet: 2.4, Flytom: 2.4, Cypking: 1.9, 'Cyprus Skynet': 1.1, Haypem: 0.9, Diğer: 5.0
      },
      insights: [
        ['Mobilde büyüme tek tarafta', 'KKTCELL’in aktif hat sayısı 9.029 artarken Telsim’inki 2.942 azaldı. Böylece KKTCELL’in aktif hat payı %52,54’e çıktı.'],
        ['Hat başına gelir farkı daraldı', 'Telsim’de aylık ortalama gelir hat başına 29,52 TL, KKTCELL’de 18,66 TL arttı. İki operatör arasındaki fark 32,44 TL’den 21,58 TL’ye indi.'],
        ['İnternette fark açıldı', 'Netonline’ın Lifecell karşısındaki üstünlüğü abone payında 16,2 puana, gelir payında 7,9 puana çıktı. Lifecell her iki ölçüde de ikinci sırada.']
      ]
    },
    {
      id: 'Q3', period: 'Temmuz – Eylül', published: 'Aralık',
      url: 'https://www.bthk.org/Documents/raporlar/pazar-verileri-sektorel-raporlar/2026%20Q3%20Raporu.pdf',
      active: [532371, 466798], registered: [706215, 514407],
      arpu: [280.25, 251.41], postpaidLoss: [6.5, 3.3], prepaidLoss: [25.6, 21.0],
      ports: 5820, mobileSales: 1073475981, ispSales: 729699600,
      subscribers: {
        Netonline: 38.6, Lifecell: 20.3, Vodafone: 8.3, 'Arınet Security': 8.0, Cypking: 4.7,
        Flytom: 3.3, Comtech: 2.9, SurfaceNet: 2.7, Primenet: 2.6, Towernet: 1.6, Diğer: 6.9
      },
      revenue: {
        Netonline: 37.1, Lifecell: 24.4, Vodafone: 16.0, 'Arınet Security': 6.5, KKTCELL: 3.3,
        SurfaceNet: 2.9, Flytom: 2.2, Cypking: 1.7, Primenet: 1.5, 'Cyprus Skynet': 0.9, Diğer: 3.6
      },
      insights: [
        ['Aktif ve kayıtlı hat payları ayrıştı', 'KKTCELL’in aktif hat sayısı 29.356 arttı, kayıtlı hat sayısı 9.979 azaldı. Aktif hat payı 0,74 puan yükselirken kayıtlı hat payı 1,13 puan düştü.'],
        ['Ön ödemeli hatlarda kayıp riski', 'Net aktif hat artışının %70,35’i KKTCELL’de. Buna karşılık ön ödemeli hatlarda kayıp oranı %7’den %25,6’ya çıktı. Q4’te yeni hatların ne kadarının aktif kaldığı izlenmeli.'],
        ['Lifecell ikinci sırada, fark büyüyor', 'Q1’den bu yana Lifecell’in abone payı 1,8 puan, gelir payı 3,4 puan geriledi. İSS pazarı TL bazında büyüdüğü için pay kaybı tek başına gelir düşüşü anlamına gelmiyor.']
      ]
    }
  ]
};
