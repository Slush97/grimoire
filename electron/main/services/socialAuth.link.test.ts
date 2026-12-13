import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openExternal: vi.fn() },
}));

import { validateProviderAuthUrl } from './socialAuth';

describe('validateProviderAuthUrl', () => {
  it('accepts HTTPS URLs on the expected provider host', () => {
    expect(validateProviderAuthUrl('discord', 'https://discord.com/oauth2/authorize?client_id=1')).toContain(
      'https://discord.com/'
    );
    expect(validateProviderAuthUrl('steam', 'https://steamcommunity.com/openid/login?openid.mode=checkid_setup')).toContain(
      'https://steamcommunity.com/'
    );
  });

  it('rejects non-HTTPS or unexpected hosts', () => {
    expect(() => validateProviderAuthUrl('discord', 'http://discord.com/oauth2/authorize')).toThrow();
    expect(() => validateProviderAuthUrl('discord', 'https://evil.example/oauth2/authorize')).toThrow();
    expect(() => validateProviderAuthUrl('steam', 'https://discord.com/oauth2/authorize')).toThrow();
    expect(() => validateProviderAuthUrl('steam', 'file:///etc/passwd')).toThrow();
  });
});
