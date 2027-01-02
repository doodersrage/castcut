'use client';

import dynamic from 'next/dynamic';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { DangerAction, StepButton } from '@/components/ui/clickables';
import { confirmLoss } from '@/components/ui/confirm-loss';
import { TextInput } from '@/components/ui/Field';
import { ToolSection } from '@/components/ui/ToolPageShell';
import {
  DEFAULT_KEYBOARD_SHORTCUTS,
  loadKeyboardShortcuts,
  saveKeyboardShortcuts,
} from '@/lib/app/keyboard-shortcuts-store';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { userAgentLabel } from '@/lib/user/agent-label';

// Loaded on its own (one chunk for Profile and Settings): it fetches its tokens after mount.
const McpTokensSection = dynamic(() => import('@/components/settings/panels/McpTokensSection'), {
  ssr: false,
  loading: () => null,
});

type ApiKeyRow = {
  id: string;
  label: string;
  prefix: string;
  createdAt: number;
  lastUsedAt?: number;
};

type SessionRow = {
  id: string;
  createdAt: number;
  lastSeenAt: number;
  userAgent?: string;
  ip?: string;
};

/** Most recent first — the rest behind "Show all". */
const VISIBLE_SESSIONS = 5;

export default function ProfileSecurityPanel() {
  const [apiKeys, setApiKeys] = useState<ApiKeyRow[]>([]);
  const [newKeyLabel, setNewKeyLabel] = useState('');
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);
  const [showAllSessions, setShowAllSessions] = useState(false);
  const [totpEnabled, setTotpEnabled] = useState(false);
  const [totpSetup, setTotpSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [totpPassword, setTotpPassword] = useState('');
  const [totpError, setTotpError] = useState<string | null>(null);
  const [shortcutBindings, setShortcutBindings] = useState(DEFAULT_KEYBOARD_SHORTCUTS);
  const [status, setStatus] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [keysRes, sessionsRes, totpRes] = await Promise.all([
      fetch('/api/auth/api-keys'),
      fetch('/api/auth/sessions'),
      fetch('/api/auth/totp'),
    ]);
    const keysData = (await keysRes.json()) as { keys?: ApiKeyRow[] };
    const sessionsData = (await sessionsRes.json()) as {
      sessions?: SessionRow[];
      currentSessionId?: string;
    };
    const totpData = (await totpRes.json()) as { enabled?: boolean };
    setApiKeys(keysData.keys ?? []);
    setSessions(sessionsData.sessions ?? []);
    setCurrentSessionId(sessionsData.currentSessionId ?? null);
    setTotpEnabled(Boolean(totpData.enabled));
    setShortcutBindings(loadKeyboardShortcuts());
  }, []);

  useEffect(() => {
    scheduleAfterCommit(() => {
      void refresh();
    });
  }, [refresh]);

  /** Sends a two-factor step. False when it was refused: why is shown beside the button. */
  async function sendTotp(step: Record<string, string>): Promise<boolean> {
    setTotpError(null);
    setStatus(null);
    try {
      const response = await fetch('/api/auth/totp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(step),
      });
      if (response.ok) return true;
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      setTotpError(data.error ?? `This did not work (${response.status}). Try again.`);
    } catch {
      setTotpError('The server did not answer. Try again.');
    }
    return false;
  }

  async function confirmTotp() {
    if (!(await sendTotp({ action: 'confirm', code: totpCode }))) return;
    setTotpSetup(null);
    setTotpCode('');
    setStatus('TOTP enabled.');
    await refresh();
  }

  async function disableTotp() {
    if (!(await sendTotp({ action: 'disable', currentPassword: totpPassword }))) return;
    setTotpPassword('');
    setStatus('TOTP disabled.');
    await refresh();
  }

  return (
    <div className="space-y-8">
      {status ? <p className="text-sm text-[var(--tint-success-text)]">{status}</p> : null}

      <ToolSection title="API keys">
        <p className="mb-3 text-sm text-[var(--text-muted)]">
          Personal tokens for CLI and inbound hooks. Use{' '}
          <code className="text-[var(--text-secondary)]">Authorization: Bearer pt_…</code>
        </p>
        <div className="flex flex-wrap gap-2">
          <TextInput
            value={newKeyLabel}
            onChange={event => setNewKeyLabel(event.target.value)}
            placeholder="Key label"
          />
          <Button
            variant="secondary"
            onClick={() =>
              void fetch('/api/auth/api-keys', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ label: newKeyLabel || 'API key' }),
              })
                .then(response => {
                  if (!response.ok) throw new Error('request failed');
                  return response.json();
                })
                .then((data: { token?: string }) => {
                  setCreatedToken(data.token ?? null);
                  void refresh();
                })
                .catch(() => {
                  setStatus('Could not create the API key. Try again.');
                })
            }
          >
            Create key
          </Button>
        </div>
        {createdToken ? (
          <p className="mt-2 rounded-xl border border-[var(--tint-warning-border)] bg-[var(--tint-warning-bg)] p-3 text-xs text-[var(--tint-warning-text)]">
            Copy now — shown once: <code>{createdToken}</code>
          </p>
        ) : null}
        <ul className="mt-3 space-y-2">
          {apiKeys.map(key => (
            <li
              key={key.id}
              className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] px-3 py-2 text-sm"
            >
              <span>
                {key.label} · {key.prefix}…
              </span>
              <DangerAction
                // Asks via confirmLoss naming the key label and prefix.
                confirm={null}
                onClick={async () => {
                  try {
                    const ok = await confirmLoss({
                      what: 'Revoke',
                      lost: [`the API key “${key.label} · ${key.prefix}…”`],
                      kept: 'Anything using this key stops working right away. The token was shown only once and cannot be restored.',
                      confirmLabel: 'Revoke key',
                      testId: 'api-key-revoke-question',
                    });
                    if (!ok) return;
                    const response = await fetch('/api/auth/api-keys', {
                      method: 'DELETE',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ keyId: key.id }),
                    });
                    if (!response.ok) throw new Error('request failed');
                    await refresh();
                  } catch {
                    setStatus('Could not revoke that API key. Try again.');
                  }
                }}
              >
                Revoke
              </DangerAction>
            </li>
          ))}
        </ul>
      </ToolSection>

      <McpTokensSection />

      <ToolSection title="Active sessions">
        {sessions.length > 1 ? (
          <div className="mb-3 flex flex-wrap items-center gap-2 text-sm text-[var(--text-muted)]">
            <span>
              {sessions.length} signed-in {sessions.length === 1 ? 'device' : 'devices'}
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                void fetch('/api/auth/sessions', {
                  method: 'DELETE',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ all: true }),
                })
                  .then(response => {
                    if (!response.ok) throw new Error('request failed');
                    return refresh();
                  })
                  .catch(() => {
                    setStatus('Could not sign out other sessions. Try again.');
                  })
              }
            >
              Sign out all others
            </Button>
          </div>
        ) : null}
        <ul className="space-y-2">
          {(showAllSessions ? sessions : sessions.slice(0, VISIBLE_SESSIONS)).map(session => (
            <li
              key={session.id}
              className="rounded-xl border border-[var(--border-subtle)] px-3 py-2 text-sm text-[var(--text-secondary)]"
            >
              <p title={session.userAgent}>{userAgentLabel(session.userAgent)}</p>
              <p className="text-xs text-[var(--text-muted)]">
                {session.ip ?? 'unknown IP'} · last seen{' '}
                {new Date(session.lastSeenAt).toLocaleString()}
                {session.id === currentSessionId ? ' · current' : ''}
              </p>
              {session.id !== currentSessionId ? (
                <Button
                  variant="danger-text"
                  type="button"
                  className="mt-1 text-xs"
                  onClick={() =>
                    void fetch('/api/auth/sessions', {
                      method: 'DELETE',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ sessionId: session.id }),
                    })
                      .then(response => {
                        if (!response.ok) throw new Error('request failed');
                        return refresh();
                      })
                      .catch(() => {
                        setStatus('Could not revoke that session. Try again.');
                      })
                  }
                >
                  Revoke
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {sessions.length > VISIBLE_SESSIONS ? (
          <Button
            variant="underline"
            type="button"
            className="mt-2 text-sm text-[var(--text-secondary)]"
            onClick={() => setShowAllSessions(open => !open)}
          >
            {showAllSessions ? 'Show recent only' : `Show all ${sessions.length}`}
          </Button>
        ) : null}
      </ToolSection>

      <ToolSection title="Two-factor authentication">
        <p className="mb-3 text-sm text-[var(--text-muted)]">
          TOTP status: {totpEnabled ? 'enabled' : 'disabled'}
        </p>
        {!totpEnabled ? (
          <div className="space-y-2">
            <Button
              variant="secondary"
              onClick={() =>
                void fetch('/api/auth/totp', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ action: 'begin-setup' }),
                })
                  .then(response => {
                    if (!response.ok) throw new Error('request failed');
                    return response.json();
                  })
                  .then((data: { secret?: string; uri?: string }) =>
                    setTotpSetup(
                      data.secret && data.uri ? { secret: data.secret, uri: data.uri } : null
                    )
                  )
                  .catch(() => {
                    setStatus('Could not start two-step sign-in setup. Try again.');
                  })
              }
            >
              Begin setup
            </Button>
            {totpSetup ? (
              <div className="space-y-2 text-sm text-[var(--text-muted)]">
                <p>
                  Secret: <code>{totpSetup.secret}</code>
                </p>
                <TextInput
                  value={totpCode}
                  onChange={event => setTotpCode(event.target.value)}
                  placeholder="6-digit code"
                />
                <Button onClick={() => void confirmTotp()}>Confirm TOTP</Button>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="space-y-3">
            <label className="block max-w-sm space-y-2 text-sm">
              <span className="type-caption text-[var(--text-muted)]">Your current password</span>
              <TextInput
                type="password"
                value={totpPassword}
                onChange={event => setTotpPassword(event.target.value)}
                autoComplete="current-password"
              />
            </label>
            <StepButton
              disabledReason={totpPassword ? null : 'Type your current password first.'}
              onClick={() => void disableTotp()}
            >
              Disable TOTP
            </StepButton>
          </div>
        )}
        {totpError ? (
          <p role="alert" className="mt-3 text-sm text-[var(--tint-danger-text)]">
            {totpError}
          </p>
        ) : null}
      </ToolSection>

      <ToolSection title="Keyboard shortcuts">
        {/* Action ids and selectors are an editor for power users — folded by default. */}
        <details className="group/shortcuts">
          <summary className="type-caption cursor-pointer text-[var(--text-muted)]">
            Change key combos ({shortcutBindings.length})
          </summary>
          <div className="mt-3">
            <ul className="space-y-3">
              {shortcutBindings.map((binding, index) => (
                <li
                  key={binding.id}
                  className="grid gap-2 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-base)]/35 p-3 sm:grid-cols-3"
                >
                  <label className="space-y-1 text-xs text-[var(--text-muted)]">
                    Action
                    <TextInput
                      value={binding.action}
                      onChange={event =>
                        setShortcutBindings(previous =>
                          previous.map((entry, entryIndex) =>
                            entryIndex === index ? { ...entry, action: event.target.value } : entry
                          )
                        )
                      }
                    />
                  </label>
                  <label className="space-y-1 text-xs text-[var(--text-muted)]">
                    Combo
                    <TextInput
                      value={binding.combo}
                      onChange={event =>
                        setShortcutBindings(previous =>
                          previous.map((entry, entryIndex) =>
                            entryIndex === index ? { ...entry, combo: event.target.value } : entry
                          )
                        )
                      }
                    />
                  </label>
                  <label className="space-y-1 text-xs text-[var(--text-muted)]">
                    Selector (optional)
                    <TextInput
                      value={binding.selector ?? ''}
                      onChange={event =>
                        setShortcutBindings(previous =>
                          previous.map((entry, entryIndex) =>
                            entryIndex === index
                              ? {
                                  ...entry,
                                  selector: event.target.value.trim() || undefined,
                                }
                              : entry
                          )
                        )
                      }
                      placeholder="[data-action='…']"
                    />
                  </label>
                </li>
              ))}
            </ul>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                variant="secondary"
                onClick={() => {
                  saveKeyboardShortcuts(shortcutBindings);
                  setStatus('Shortcuts saved.');
                }}
              >
                Save shortcuts
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setShortcutBindings(DEFAULT_KEYBOARD_SHORTCUTS);
                }}
              >
                Reset defaults
              </Button>
            </div>
          </div>
        </details>
      </ToolSection>
    </div>
  );
}
