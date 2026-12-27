// @vitest-environment jsdom
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VirtualizedGlobalModGrid } from './VirtualizedGlobalModGrid';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('VirtualizedGlobalModGrid audio preview pinning', () => {
  let scroller: HTMLDivElement;
  let host: HTMLDivElement;
  let root: Root;

  const items = Array.from({ length: 120 }, (_, i) => ({
    id: `global-${i}`,
    name: `Global Track ${i}`,
  }));

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this === scroller ? 600 : 240;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this === scroller ? 600 : 240;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      gridTemplateColumns: '440px 440px',
      columnGap: '16px',
      rowGap: '16px',
    } as CSSStyleDeclaration);

    scroller = document.createElement('div');
    host = document.createElement('div');
    scroller.append(host);
    document.body.append(scroller);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    scroller.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function scrollTo(top: number) {
    act(() => {
      scroller.scrollTop = top;
      scroller.dispatchEvent(new Event('scroll'));
    });
  }

  it('keeps an actively playing audio preview mounted when scrolled far offscreen, then unmounts after pause', () => {
    const scrollRef = createRef<HTMLDivElement>();
    scrollRef.current = scroller;

    act(() => root.render(
      <VirtualizedGlobalModGrid
        items={items}
        scrollRef={scrollRef}
        hasAudioCards
        renderItem={(item) => (
          <div data-card={item.id}>
            <audio data-audio={item.id} />
          </div>
        )}
      />,
    ));

    const audio = host.querySelector<HTMLAudioElement>('[data-audio="global-0"]')!;
    expect(audio).not.toBeNull();

    let paused = false;
    Object.defineProperty(audio, 'paused', { configurable: true, get: () => paused });
    Object.defineProperty(audio, 'ended', { configurable: true, get: () => false });
    act(() => {
      audio.dispatchEvent(new Event('play'));
    });

    // Scroll far away so row 0 would normally be virtualized out.
    scrollTo(12000);
    expect(host.querySelector('[data-audio="global-0"]')).toBe(audio);

    // Pausing releases the pin and unmounts the offscreen row.
    paused = true;
    act(() => {
      audio.dispatchEvent(new Event('pause'));
    });
    expect(host.querySelector('[data-audio="global-0"]')).toBeNull();
  });

  it('pins rows listed in pinnedItemIds across offscreen scrolls', () => {
    const scrollRef = createRef<HTMLDivElement>();
    scrollRef.current = scroller;

    act(() => root.render(
      <VirtualizedGlobalModGrid
        items={items}
        scrollRef={scrollRef}
        hasAudioCards
        pinnedItemIds={new Set(['global-1'])}
        renderItem={(item) => <div data-card={item.id}>{item.name}</div>}
      />,
    ));

    scrollTo(12000);
    expect(host.querySelector('[data-card="global-1"]')).not.toBeNull();

    // Clearing pinnedItemIds allows offscreen row 0 to unmount cleanly.
    act(() => root.render(
      <VirtualizedGlobalModGrid
        items={items}
        scrollRef={scrollRef}
        hasAudioCards
        pinnedItemIds={undefined}
        renderItem={(item) => <div data-card={item.id}>{item.name}</div>}
      />,
    ));
    expect(host.querySelector('[data-card="global-1"]')).toBeNull();
  });
});
