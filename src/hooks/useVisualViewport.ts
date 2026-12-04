import { useEffect, useState } from 'react';

export interface VisualViewportState {
  supported: boolean;
  width: number;
  height: number;
  offsetTop: number;
  offsetLeft: number;
  keyboardOpen: boolean;
}

function readViewport(): VisualViewportState {
  if (typeof window === 'undefined') {
    return {
      supported: false,
      width: 390,
      height: 844,
      offsetTop: 0,
      offsetLeft: 0,
      keyboardOpen: false,
    };
  }

  const vv = window.visualViewport;
  if (!vv) {
    return {
      supported: false,
      width: window.innerWidth,
      height: window.innerHeight,
      offsetTop: 0,
      offsetLeft: 0,
      keyboardOpen: false,
    };
  }

  const layoutHeight = window.innerHeight || document.documentElement.clientHeight || vv.height;
  const keyboardOpen = layoutHeight - vv.height > 110;

  return {
    supported: true,
    width: Math.round(vv.width),
    height: Math.round(vv.height),
    offsetTop: Math.round(vv.offsetTop),
    offsetLeft: Math.round(vv.offsetLeft),
    keyboardOpen,
  };
}

/**
 * Tracks window.visualViewport dimensions and offsets so modals and sheets
 * stay positioned inside the visible area when the iOS software keyboard opens.
 */
export function useVisualViewport(active: boolean): VisualViewportState {
  const [viewport, setViewport] = useState<VisualViewportState>(() => readViewport());

  useEffect(() => {
    if (!active || typeof window === 'undefined') {
      return;
    }

    let rafId: number | null = null;

    const update = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        const next = readViewport();
        setViewport((prev) =>
          prev.supported === next.supported &&
          prev.width === next.width &&
          prev.height === next.height &&
          prev.offsetTop === next.offsetTop &&
          prev.offsetLeft === next.offsetLeft &&
          prev.keyboardOpen === next.keyboardOpen
            ? prev
            : next,
        );
      });
    };

    // Sync immediately on activation
    setViewport(readViewport());

    const vv = window.visualViewport;
    if (vv) {
      vv.addEventListener('resize', update);
      vv.addEventListener('scroll', update);
    }
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);

    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      if (vv) {
        vv.removeEventListener('resize', update);
        vv.removeEventListener('scroll', update);
      }
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, [active]);

  return viewport;
}
