// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ImageContextMenu from './ImageContextMenu';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('ImageContextMenu viewport anchor', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('portals the context menu anchor to document.body at exact client coordinates', async () => {
    await act(async () => root.render(
      <div style={{ contain: 'layout style', transform: 'translateY(200px)' }}>
        <ImageContextMenu src="https://example.invalid/preview.png" alt="Preview">
          <img src="https://example.invalid/preview.png" alt="Preview" />
        </ImageContextMenu>
      </div>,
    ));

    const img = host.querySelector('img')!;
    await act(async () => {
      img.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 512, clientY: 384 }));
    });

    const anchor = document.body.querySelector<HTMLElement>('[data-menu-viewport-anchor]');
    expect(anchor).not.toBeNull();
    expect(anchor!.parentElement).toBe(document.body);
    expect(host.contains(anchor)).toBe(false);
    expect(anchor!.style.left).toBe('512px');
    expect(anchor!.style.top).toBe('384px');
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
  });
});
