/**
 * Konfigurasi terpusat URL video tutorial AsesMerdeka (YouTube Unlisted).
 * Selama video belum direkam / env belum diisi, helper mengembalikan null
 * dan UI menampilkan kartu panduan langkah ringkas yang siap disematkan video.
 */

export const VIDEO_TUTORIAL_CONFIG = {
  mitraLynkSetupUrl: String(import.meta.env?.VITE_MITRA_TUTORIAL_VIDEO_URL || '').trim(),
};

const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

/**
 * Mengonversi URL YouTube resmi (watch, youtu.be, embed, youtube-nocookie)
 * menjadi URL embed privacy-enhanced https://www.youtube-nocookie.com/embed/<id>?rel=0.
 * Menolak seluruh URL non-YouTube, skema berbahaya (javascript:, http:), atau string kosong.
 */
export function toSafeYouTubeNoCookieEmbedUrl(rawUrl: string | undefined | null): string | null {
  const clean = String(rawUrl || '').trim();
  if (!clean) return null;

  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase();

  let videoId = '';
  if (host === 'youtu.be') {
    videoId = parsed.pathname.replace(/^\/+/, '').split('/')[0] || '';
  } else if (
    host === 'www.youtube.com' ||
    host === 'youtube.com' ||
    host === 'm.youtube.com'
  ) {
    if (parsed.pathname === '/watch') {
      videoId = parsed.searchParams.get('v') || '';
    } else if (parsed.pathname.startsWith('/embed/') || parsed.pathname.startsWith('/shorts/')) {
      videoId = parsed.pathname.split('/')[2] || '';
    }
  } else if (host === 'www.youtube-nocookie.com' || host === 'youtube-nocookie.com') {
    if (parsed.pathname.startsWith('/embed/')) {
      videoId = parsed.pathname.split('/')[2] || '';
    }
  }

  if (!YOUTUBE_ID_PATTERN.test(videoId)) return null;
  return `https://www.youtube-nocookie.com/embed/${videoId}?rel=0`;
}
