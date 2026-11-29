// Settings → Support access (screens/settings/Support.tsx, D-124): off, then on with the code shown once, then off.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { isServerRead } from '../src/copy/server-reads';
import { sealedServerPath } from '../src/copy/copy';

const m = vi.hoisted(() => ({ support: vi.fn(), supportOn: vi.fn(), supportOff: vi.fn() }));
vi.mock('../src/api/endpoints', async (orig) => {
  const real = await orig<{ api: object }>();
  return { ...real, api: { ...real.api, ...m } };
});
vi.mock('../src/screens/settings/common', () => ({
  Page: ({ title, children }: { title: string; children: ReactNode }) => (
    <div>
      <h1>{title}</h1>
      {children}
    </div>
  ),
}));

import { SupportScreen, supportMeta } from '../src/screens/settings/Support';

const UNTIL = '2026-12-29T18:00:00.000Z';
const off = { on: false, expiresAt: null, lastUsedAt: null };
const on = { on: true, expiresAt: UNTIL, lastUsedAt: null };

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
});
afterEach(cleanup);

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SupportScreen />
    </QueryClientProvider>,
  );

describe('Support access', () => {
  it('goes to the server, never to the copy on the device', () => {
    expect(isServerRead('/api/settings/support')).toBe(true);
    expect(sealedServerPath('/api/settings/support')).toBe(true);
    expect(sealedServerPath('/api/settings/supporting')).toBe(false);
  });

  it('turns on, shows the code once, and turns off', async () => {
    m.support.mockResolvedValue(off);
    m.supportOn.mockResolvedValue({ ...on, token: 'lls_CODE' });
    m.supportOff.mockResolvedValue(off);
    show();
    await screen.findByText('Off.');
    fireEvent.click(screen.getByRole('button', { name: 'Turn on for 30 days' }));
    expect((await screen.findByTestId('support-code')).textContent).toBe('lls_CODE');
    expect(screen.getByTestId('support-state').textContent).toMatch(/^On until /);
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(screen.getByTestId('support-state').textContent).toBe('Off.'));
    expect(screen.queryByTestId('support-code')).toBeNull();
    expect(m.supportOn).toHaveBeenCalledTimes(1);
    expect(m.supportOff).toHaveBeenCalledTimes(1);
  });

  it('says when it is on in the Settings list', () => {
    expect(supportMeta(undefined)).toBe('Off');
    expect(supportMeta(off)).toBe('Off');
    expect(supportMeta(on)).toMatch(/^On until /);
  });
});
