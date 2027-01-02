export type LegalDocumentTabId = 'terms' | 'privacy' | 'partner';

export interface LegalDocumentSection {
  heading: string;
  paragraphs: string[];
  bullets?: string[];
}

export interface LegalDocumentSpec {
  id: LegalDocumentTabId;
  shortLabel: string;
  title: string;
  subtitle: string;
  effectiveDate: string;
  sections: LegalDocumentSection[];
}

export const LEGAL_DOCUMENT_TAB_ORDER: LegalDocumentTabId[] = ['terms', 'privacy', 'partner'];

export const LEGAL_DOCUMENTS: Record<LegalDocumentTabId, LegalDocumentSpec> = {
  terms: {
    id: 'terms',
    shortLabel: 'Syarat & Ketentuan',
    title: 'Syarat & Ketentuan Layanan AsesMerdeka',
    subtitle:
      'Aturan penggunaan lisensi pribadi guru, batasan Mode Pratinjau, masa aktif 365 hari, serta kebijakan penyimpanan Cloud.',
    effectiveDate: '25 Desember 2026',
    sections: [
      {
        heading: '1. Cakupan Layanan & Mode Pratinjau',
        paragraphs: [
          'AsesMerdeka adalah aplikasi administrasi pembelajaran dan asesmen Kurikulum Merdeka berbasis peramban (client-first). Sebelum mengaktifkan lisensi, pengguna dapat mencoba menyusun perangkat ajar di Mode Pratinjau.',
          'Pada Mode Pratinjau, pengunduhan dokumen Word (.docx), arsip Bundel Supervisi (.zip), pencetakan resmi, pemrosesan AI penuh, serta Sinkronisasi Cloud memerlukan kode lisensi aktif.',
        ],
      },
      {
        heading: '2. Lisensi AsesMerdeka Personal (Rp149.000 / 365 Hari)',
        paragraphs: [
          'Paket AsesMerdeka Personal dirancang khusus untuk penggunaan pribadi satu orang guru (non-komersial) dengan masa aktif 12 bulan (365 hari) sejak aktivasi pertama.',
        ],
        bullets: [
          'Satu kode lisensi berlaku untuk maksimal 2 perangkat pribadi milik pengguna yang sama (misalnya 1 Laptop dan 1 HP).',
          'Kode lisensi pribadi bersifat non-komersial sehingga tidak diperkenankan dibagikan massal kepada pihak lain atau diperjualbelikan ulang.',
          'Apabila pengguna berganti perangkat dan slot perangkat telah penuh (2/2), pembaruan perangkat dapat diajukan melalui Admin resmi atau mitra tempat pembelian.',
        ],
      },
      {
        heading: '3. Perpanjangan & Masa Aktif Kedaluwarsa',
        paragraphs: [
          'Setiap perpanjangan lisensi berjangka menambahkan masa aktif 365 hari yang dihitung berdasarkan waktu server UTC pada saat transaksi perpanjangan dikonfirmasi.',
          'Apabila masa aktif berakhir, aplikasi otomatis kembali ke Mode Pratinjau tanpa menghapus data siswa, presensi, jurnal, nilai, maupun bank soal yang tersimpan secara lokal di perangkat pengguna.',
        ],
      },
      {
        heading: '4. Retensi Sinkronisasi Cloud 90 Hari',
        paragraphs: [
          'Untuk pemegang lisensi yang menggunakan fitur Sinkronisasi Cloud, salinan ruang kerja di server dipertahankan maksimal 90 hari setelah masa aktif lisensi berakhir.',
        ],
        bullets: [
          'Selama rentang 90 hari pasca-kedaluwarsa, pengguna dapat memperpanjang lisensi untuk melanjutkan penggunaan ruang kerja Cloud yang sama.',
          'Apabila melewati 90 hari tanpa perpanjangan, ruang kerja Cloud lama dibersihkan secara permanen dari server. Aktivasi ulang setelah pembersihan akan memulai ruang kerja Cloud baru yang kosong.',
          'Data yang tersimpan lokal pada peramban perangkat tidak ikut dihapus oleh pembersihan server. Pengguna sangat disarankan mengunduh Backup Data (.json) secara berkala melalui menu Profil Sekolah.',
        ],
      },
      {
        heading: '5. Pemesanan & Bantuan Resmi',
        paragraphs: [
          'Pembayaran otomatis lisensi dilayani melalui tautan checkout Lynk.id resmi dengan pengiriman kode otomatis ke email pembelian. Bantuan teknis, konfirmasi pesanan, dan layanan pelanggan dilayani melalui email resmi bantuan@efnef.com.',
        ],
      },
    ],
  },
  privacy: {
    id: 'privacy',
    shortLabel: 'Kebijakan Privasi',
    title: 'Kebijakan Privasi & Keamanan Data',
    subtitle:
      'Penjelasan jujur mengenai penyimpanan lokal peramban, keamanan Sinkronisasi Cloud, retensi 90 hari, dan sanitasi data pribadi.',
    effectiveDate: '25 Desember 2026',
    sections: [
      {
        heading: '1. Arsitektur Penyimpanan Lokal (Client-First)',
        paragraphs: [
          'Seluruh data operasional guru — termasuk profil sekolah, tujuan pembelajaran, daftar siswa, presensi, jurnal mengajar, catatan nilai, e-Rapor, dan bank soal — tersimpan langsung pada penyimpanan peramban lokal (localStorage) perangkat pengguna.',
          'Pengguna memegang kendali penuh untuk mencadangkan (Unduh Backup Data .json) dan memulihkan (Pulihkan Data .json) data tersebut kapan saja tanpa bergantung pada server eksternal.',
        ],
      },
      {
        heading: '2. Keterbukaan Keamanan Sinkronisasi Cloud',
        paragraphs: [
          'Apabila pengguna mengaktifkan fitur Sinkronisasi Cloud pada lisensi berbayar, data ruang kerja dikirim melalui koneksi terenkripsi HTTPS (TLS) dengan otorisasi kode lisensi dan PIN Guru pada server.',
          'Secara jujur perlu kami sampaikan bahwa Sinkronisasi Cloud saat ini tidak menggunakan End-to-End Encryption (E2EE). Pengelola server dan basis data secara teknis dapat memproses struktur data sesuai kebutuhan operasional layanan, pemeliharaan, dan pemulihan sistem. Oleh karena itu, simpan selalu salinan Backup Data (.json) secara berkala pada media penyimpanan pribadi yang aman.',
        ],
      },
      {
        heading: '3. Retensi & Penghapusan Data Cloud',
        paragraphs: [
          'Data Sinkronisasi Cloud dipertahankan selama masa aktif lisensi berjalan ditambah masa tunggu retensi maksimal 90 hari setelah masa berlaku berakhir.',
          'Setelah melewati batas 90 hari pasca-kedaluwarsa, data ruang kerja Cloud lama dibersihkan permanen untuk efisiensi penyimpanan dan perlindungan privasi. Data pada perangkat lokal pengguna tetap berada di peramban hingga pengguna sendiri yang menghapus atau meresetnya.',
        ],
      },
      {
        heading: '4. Sanitasi Data Pribadi pada Berbagi Kurikulum (Zero PII)',
        paragraphs: [
          'Saat pengguna memublikasikan draf perangkat ajar ke fitur Bank Referensi Bersama, sistem otomatis membersihkan identitas pribadi maupun data sekolah (nama sekolah, kepala sekolah, nama guru, NIP, serta data siswa) sebelum draf disimpan di server.',
        ],
      },
      {
        heading: '5. Laporan Kendala & Informasi Teknis Terbatas',
        paragraphs: [
          'Saat pengguna secara sukarela mengirim laporan melalui Pusat Bantuan, aplikasi menyertakan konteks teknis terbatas (halaman aktif, jenjang, kelas, mata pelajaran, status lisensi, dan ID perangkat) guna membantu penelusuran kendala tanpa mengambil data nilai atau identitas siswa.',
        ],
      },
    ],
  },
  partner: {
    id: 'partner',
    shortLabel: 'Ketentuan Program Mitra',
    title: 'Ketentuan & Panduan Program Mitra',
    subtitle:
      'Aturan resmi keanggotaan AsesMerdeka Mitra, struktur biaya dan pendapatan, alur layanan pelanggan, serta perlindungan pelanggan aktif.',
    effectiveDate: '25 Desember 2026',
    sections: [
      {
        heading: '1. Biaya Pendaftaran & Sifat Non-Deposit',
        paragraphs: [
          'Biaya pendaftaran program AsesMerdeka Mitra adalah Rp999.000 satu kali bayar (one-time). Pembayaran ini mengaktifkan keanggotaan mitra beserta akses penuh aplikasi pribadi untuk maksimal 2 perangkat pribadi milik mitra.',
          'Biaya Rp999.000 merupakan biaya aktivasi hak kemitraan satu kali, bukan saldo, deposit, maupun kredit yang dapat ditarik kembali atau dikonversi untuk membeli kode lisensi pelanggan.',
        ],
      },
      {
        heading: '2. Struktur Biaya & Hak Pendapatan Mitra',
        paragraphs: [
          'Program Mitra menerapkan struktur biaya transparan tanpa biaya tersembunyi bagi mitra terdaftar:',
        ],
        bullets: [
          'Rp0 iuran bulanan dan Rp0 biaya perpanjangan keanggotaan mitra.',
          'Rp0 biaya tambahan per penerbitan akses pelanggan dan Rp0 biaya per perpanjangan pelanggan.',
          '0% potongan penjualan dan 0% komisi platform — seluruh hasil penjualan maupun perpanjangan pelanggan menjadi hak mitra sepenuhnya.',
          'Tidak ada batasan kuota jumlah pelanggan yang dapat dilayani oleh mitra.',
        ],
      },
      {
        heading: '3. Kewenangan Harga & Operasional Layanan Pelanggan',
        paragraphs: [
          'Mitra memiliki kebebasan penuh menentukan harga jual serta mengelola layanan dan perpanjangan pelanggan masing-masing. Masa berlaku setiap lisensi pelanggan adalah 365 hari sejak aktivasi pertama pelanggan (atau 365 hari sejak waktu server UTC saat perpanjangan dikonfirmasi).',
          'Pada tahap operasional saat ini, pengajuan penerbitan kode akses pelanggan dan perpanjangan tahunan pelanggan diproses melalui koordinasi dengan Admin resmi AsesMerdeka.',
        ],
      },
      {
        heading: '4. Status Hukum Independen',
        paragraphs: [
          'Pemegang AsesMerdeka Mitra adalah pendidik atau pengelola distribusi mandiri independen. Keanggotaan mitra tidak membentuk hubungan kerja, keagenan hukum, kemitraan badan hukum formal, maupun kewenangan bertindak sebagai perwakilan resmi AsesMerdeka.',
          'Mitra wajib menyampaikan informasi fitur, batas 2 perangkat pribadi, masa aktif 365 hari, serta kebijakan retensi Cloud 90 hari secara jujur kepada pelanggan akhir.',
        ],
      },
      {
        heading: '5. Penangguhan Akun Mitra & Perlindungan Pelanggan Akhir',
        paragraphs: [
          'AsesMerdeka berhak menangguhkan akun mitra apabila ditemukan pelanggaran ketentuan layanan, penyalahgunaan merek, atau informasi menyesatkan kepada calon pelanggan.',
          'Apabila suatu akun mitra ditangguhkan, seluruh lisensi pelanggan akhir yang telah terbit dan aktif sebelumnya tetap berjalan normal tanpa gangguan hingga masa berlaku 365 harinya selesai.',
        ],
      },
    ],
  },
};
