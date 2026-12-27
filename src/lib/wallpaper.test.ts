import { describe, expect, it } from 'vitest';
import { isVideoWallpaperUrl } from './wallpaper';

describe('isVideoWallpaperUrl', () => {
  it('detects video wallpapers for custom protocol URLs and data URLs', () => {
    expect(isVideoWallpaperUrl('grimoire-wallpaper://current/wallpaper.mp4?v=12345')).toBe(true);
    expect(isVideoWallpaperUrl('grimoire-wallpaper://current/wallpaper.WEBM?v=12345')).toBe(true);
    expect(isVideoWallpaperUrl('data:video/mp4;base64,AAAA')).toBe(true);
    expect(isVideoWallpaperUrl('data:video/webm;base64,AAAA')).toBe(true);
  });

  it('returns false for image URLs and empty values', () => {
    expect(isVideoWallpaperUrl('grimoire-wallpaper://current/wallpaper.png?v=12345')).toBe(false);
    expect(isVideoWallpaperUrl('grimoire-wallpaper://current/wallpaper.gif?v=12345')).toBe(false);
    expect(isVideoWallpaperUrl('data:image/png;base64,AAAA')).toBe(false);
    expect(isVideoWallpaperUrl(null)).toBe(false);
    expect(isVideoWallpaperUrl(undefined)).toBe(false);
    expect(isVideoWallpaperUrl('')).toBe(false);
  });
});
