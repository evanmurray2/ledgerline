// Settings → Support access (D-124): a support code that lets a helper read what the bank sends for your bank links,
// for 30 days or until you turn it off. It can't read or change your budget. On needs your passkey and is signed
// with the budget's key (api/signed-paths.ts); the code is shown once, and the app never keeps it.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { SupportView } from '@ledgerline/contracts';
import { errorMessage } from '../../api/client';
import { api } from '../../api/endpoints';
import { Problem } from '../../components/Frame';
import { Banner, Card, PrimaryButton, SecondaryButton } from '../../components/ui';
import { SoftButton } from '../../components/buttons';
import { toast } from '../../components/Toast';
import { useScreen } from '../../lib/common';
import { Page } from './common';

const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

export const useSupport = () => useQuery({ queryKey: ['support'], queryFn: api.support });

/** The meta line under "Support access" in the Settings list. */
export function supportMeta(v: SupportView | undefined): string {
  return v?.on && v.expiresAt ? `On until ${day(v.expiresAt)}` : 'Off';
}

export function SupportScreen() {
  useScreen('settings.support');
  const qc = useQueryClient();
  const q = useSupport();
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = (fn: () => Promise<SupportView>) => {
    setBusy(true);
    setErr(null);
    fn()
      .then((v) => {
        setCode(v.token ?? null);
        qc.setQueryData(['support'], { ...v, token: undefined });
      })
      .catch((e: unknown) => setErr(errorMessage(e)))
      .finally(() => setBusy(false));
  };
  const v = q.data;
  return (
    <Page title="Support access" back="/settings">
      {q.isError && <Problem text={errorMessage(q.error)} />}
      {err && <Banner tone="danger">{err}</Banner>}
      <Card>
        <div className="flex flex-col gap-3 px-3 py-3" data-testid="support-access">
          <span className="text-base leading-relaxed text-ink-2">
            A support code lets a helper read what your banks send. It can’t read or change your budget.
          </span>
          {code && (
            <>
              <span className="text-base text-ink-2">This is your support code. It’s shown only now.</span>
              <div className="flex items-start justify-between gap-2 rounded-md bg-sunken px-3 py-3">
                <span data-testid="support-code" className="text-sm font-bold break-all">
                  {code}
                </span>
                <SoftButton
                  onClick={() =>
                    void navigator.clipboard?.writeText(code).then(
                      () => toast.show({ text: 'Copied' }),
                      () => undefined,
                    )
                  }
                >
                  Copy
                </SoftButton>
              </div>
            </>
          )}
          {v && (
            <span className="text-sm text-muted" data-testid="support-state">
              {v.on && v.expiresAt
                ? `On until ${day(v.expiresAt)}.${v.lastUsedAt ? ` Last used ${day(v.lastUsedAt)}.` : ''}`
                : 'Off.'}
            </span>
          )}
          {v && !v.on && (
            <PrimaryButton track="support.on" disabled={busy} onClick={() => run(api.supportOn)}>
              Turn on for 30 days
            </PrimaryButton>
          )}
          {v?.on && (
            <>
              <SecondaryButton track="support.new_code" disabled={busy} onClick={() => run(api.supportOn)}>
                Make a new code
              </SecondaryButton>
              <SecondaryButton
                track="support.off"
                danger
                disabled={busy}
                onClick={() => {
                  setCode(null);
                  run(api.supportOff);
                }}
              >
                Turn off
              </SecondaryButton>
            </>
          )}
        </div>
      </Card>
      <span className="text-xs text-muted">A new code stops the old one at once.</span>
    </Page>
  );
}
