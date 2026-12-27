import { useEffect, useRef, useState } from 'react';
import { isVideoWallpaperUrl } from '../lib/wallpaper';

interface AppWallpaperProps {
  src: string;
  opacity: number;
  blur: number;
  overlay: number;
}

export default function AppWallpaper({ src, opacity, blur, overlay }: AppWallpaperProps) {
  const isVideo = isVideoWallpaperUrl(src);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.hidden);
  const [reducedMotion, setReducedMotion] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );

  useEffect(() => {
    if (!isVideo) return;
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);

    const media =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    const onMotionChange = (event: MediaQueryListEvent) => setReducedMotion(event.matches);
    media?.addEventListener('change', onMotionChange);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      media?.removeEventListener('change', onMotionChange);
    };
  }, [isVideo]);

  const shouldPlay = isVideo && !hidden && !reducedMotion;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (shouldPlay) {
      void video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, [shouldPlay, src]);

  const clampedOpacity = Math.max(0, Math.min(100, opacity)) / 100;
  const clampedBlur = Math.max(0, Math.min(20, blur));
  const clampedOverlay = Math.max(0, Math.min(85, overlay)) / 100;
  const mediaStyle = {
    opacity: clampedOpacity,
    filter: clampedBlur > 0 ? `blur(${clampedBlur}px)` : undefined,
  };

  if (clampedOpacity <= 0) return null;

  return (
    <>
      {isVideo ? (
        <video
          ref={videoRef}
          aria-hidden
          autoPlay={shouldPlay}
          muted
          loop
          playsInline
          preload={shouldPlay ? 'auto' : 'metadata'}
          src={src}
          onLoadedData={(e) => {
            if (shouldPlay) {
              void e.currentTarget.play().catch(() => {});
            } else {
              e.currentTarget.pause();
            }
          }}
          className="pointer-events-none fixed -inset-6 z-0 h-[calc(100%+3rem)] w-[calc(100%+3rem)] max-w-none object-cover"
          style={mediaStyle}
        />
      ) : (
        <img
          aria-hidden
          alt=""
          src={src}
          draggable={false}
          className="pointer-events-none fixed -inset-6 z-0 h-[calc(100%+3rem)] w-[calc(100%+3rem)] max-w-none select-none object-cover"
          style={mediaStyle}
        />
      )}
      <div
        aria-hidden
        className="pointer-events-none fixed inset-0 z-0 bg-bg-primary"
        style={{ opacity: clampedOverlay }}
      />
    </>
  );
}
