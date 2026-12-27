export const WALLPAPER_DEFAULTS = {
  wallpaperOpacity: 34,
  wallpaperBlur: 0,
  wallpaperOverlay: 48,
} as const;

export const WALLPAPER_IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif'] as const;
export const WALLPAPER_VIDEO_EXTENSIONS = ['mp4', 'webm'] as const;
export const WALLPAPER_EXTENSIONS = [
  ...WALLPAPER_IMAGE_EXTENSIONS,
  ...WALLPAPER_VIDEO_EXTENSIONS,
] as const;

export function isVideoWallpaperUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  if (url.startsWith('data:video/')) return true;
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    return WALLPAPER_VIDEO_EXTENSIONS.some((ext) => pathname.endsWith(`.${ext}`));
  } catch {
    const clean = url.split(/[?#]/, 1)[0].toLowerCase();
    return WALLPAPER_VIDEO_EXTENSIONS.some((ext) => clean.endsWith(`.${ext}`));
  }
}
