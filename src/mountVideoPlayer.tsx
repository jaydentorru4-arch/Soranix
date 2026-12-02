import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import '@fortawesome/fontawesome-free/css/all.min.css';
import { VideoPlayer, type VideoPlayerProps } from './components/VideoPlayer';

const roots = new WeakMap<HTMLElement, Root>();
let activeVideoEl: HTMLVideoElement | null = null;

export function mountVideoPlayer(container: HTMLElement, props: VideoPlayerProps): void {
  let root = roots.get(container);
  if (!root) {
    root = createRoot(container);
    roots.set(container, root);
  }
  root.render(
    <VideoPlayer
      {...props}
      onVideoElement={(el) => {
        activeVideoEl = el;
        props.onVideoElement?.(el);
      }}
    />
  );
}

export function unmountVideoPlayer(container: HTMLElement | null): void {
  if (!container) return;
  const root = roots.get(container);
  if (root) {
    root.unmount();
    roots.delete(container);
  }
  activeVideoEl = null;
}

export function getActiveHlsVideoElement(): HTMLVideoElement | null {
  return activeVideoEl;
}
