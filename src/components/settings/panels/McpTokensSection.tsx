'use client';

import { useCallback, useEffect, useState } from 'react';
import { TextInput } from '@/components/ui/Field';
import { ToolSection } from '@/components/ui/ToolPageShell';
import { DangerAction, StepButton } from '@/components/ui/clickables';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import {
  MCP_SCOPE_DEFINITIONS,
  type McpScope,
  type McpScopeDefinition,
} from '@/lib/auth/mcp-scopes';

type McpTokenRow = {
  id: string;
  label: string;
  prefix: string;
  scopes: McpScope[];
  createdAt: number;
  lastUsedAt?: number;
};

type McpTokensResponse = {
  tokens?: McpTokenRow[];
  authEnabled?: boolean;
  scopes?: McpScopeDefinition[];
  error?: string;
};

type McpTokensSectionProps = {
  /** When true, renders only on single-user installs where sign-in is off. */
  onlyWhenAuthOff?: boolean;
};

export default function McpTokensSection({ onlyWhenAuthOff = false }: McpTokensSectionProps) {
  const [tokens, setTokens] = useState<McpTokenRow[]>([]);
  const [scopeDefs, setScopeDefs] = useState<readonly McpScopeDefinition[]>(MCP_SCOPE_DEFINITIONS);
  const [authEnabled, setAuthEnabled] = useState<boolean | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<Set<McpScope>>(() => new Set());
  const [createdPlaintext, setCreatedPlaintext] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [creating, setCreating] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch('/api/mcp/tokens', { cache: 'no-store' });
      if (response.status === 503) {
        const data = (await response.json().catch(() => ({}))) as McpTokensResponse;
        setUnavailable(
          data.error ?? 'Server storage is disabled. Set PROMPT_DATA_DIR to use MCP tokens.'
        );
        setAuthEnabled(false);
        return;
      }
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as McpTokensResponse;
        setError(data.error ?? 'Could not load MCP tokens.');
        return;
      }
      const data = (await response.json()) as McpTokensResponse;
      setUnavailable(null);
      setError(null);
      setTokens(data.tokens ?? []);
      setAuthEnabled(Boolean(data.authEnabled));
      if (Array.isArray(data.scopes) && data.scopes.length > 0) {
        setScopeDefs(data.scopes);
      }
    } catch {
      setError('Could not load MCP tokens.');
    }
  }, []);

  useEffect(() => {
    scheduleAfterCommit(() => {
      void refresh();
    });
  }, [refresh]);

  if (onlyWhenAuthOff && authEnabled !== false) {
    return null;
  }

  const toggleScope = (scope: McpScope) => {
    setSelectedScopes(previous => {
      const next = new Set(previous);
      if (next.has(scope)) {
        next.delete(scope);
      } else {
        next.add(scope);
      }
      return next;
    });
  };

  const handleCreate = async () => {
    if (selectedScopes.size === 0 || creating) return;
    setCreating(true);
    setError(null);
    setCopied(false);
    try {
      const response = await fetch('/api/mcp/tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: label.trim() || 'MCP token',
          scopes: [...selectedScopes],
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        plaintext?: string;
        error?: string;
      };
      if (!response.ok) {
        setError(data.error ?? 'Could not create MCP token.');
        return;
      }
      setCreatedPlaintext(data.plaintext ?? null);
      setLabel('');
      await refresh();
    } catch {
      setError('Could not create MCP token.');
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (id: string) => {
    setError(null);
    const response = await fetch('/api/mcp/tokens', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      throw new Error(data.error ?? 'Could not revoke MCP token.');
    }
    await refresh();
  };

  const handleCopy = async () => {
    if (!createdPlaintext) return;
    try {
      await navigator.clipboard.writeText(createdPlaintext);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const scopeLabelMap = new Map(scopeDefs.map(def => [def.id, def.label]));

  return (
    <ToolSection title="MCP tokens">
      <p className="mb-3 text-sm text-[var(--text-muted)]">
        Scoped, revocable tokens for local MCP clients such as Claude Desktop or Claude Code. Use{' '}
        <code className="text-[var(--text-secondary)]">Authorization: Bearer mcp_…</code>
      </p>

      {unavailable ? (
        <p className="text-sm text-[var(--text-muted)]" data-testid="mcp-tokens-unavailable">
          {unavailable}
        </p>
      ) : (
        <>
          {error ? (
            <p className="mb-3 text-sm text-[var(--tint-danger-text)]" role="alert">
              {error}
            </p>
          ) : null}

          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <TextInput
                value={label}
                onChange={event => setLabel(event.target.value)}
                placeholder="Token label (e.g. Claude Desktop)"
                data-testid="mcp-token-label"
              />
              <StepButton
                type="button"
                loading={creating}
                disabledReason={selectedScopes.size === 0 ? 'Pick at least one scope.' : null}
                onClick={() => void handleCreate()}
                testId="mcp-token-create"
              >
                Create token
              </StepButton>
            </div>

            <fieldset className="space-y-2">
              <legend className="text-xs font-medium text-[var(--text-secondary)]">Scopes</legend>
              {scopeDefs.map(scope => (
                <label
                  key={scope.id}
                  className="flex cursor-pointer items-start gap-2 text-sm text-[var(--text-primary)]"
                >
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={selectedScopes.has(scope.id)}
                    onChange={() => toggleScope(scope.id)}
                    data-testid={`mcp-scope-${scope.id}`}
                  />
                  <span>
                    <span className="font-medium">{scope.label}</span>
                    <span className="block text-xs text-[var(--text-muted)]">
                      {scope.description}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
          </div>

          {createdPlaintext ? (
            <div
              className="mt-3 rounded-xl border border-[var(--tint-warning-border)] bg-[var(--tint-warning-bg)] p-3 text-xs text-[var(--tint-warning-text)]"
              data-testid="mcp-token-created"
            >
              <p className="font-medium">Copy now — shown once:</p>
              <p className="mt-1 break-all font-mono">{createdPlaintext}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <StepButton
                  type="button"
                  size="sm"
                  onClick={() => void handleCopy()}
                  testId="mcp-token-copy"
                >
                  {copied ? 'Copied' : 'Copy token'}
                </StepButton>
                <StepButton
                  type="button"
                  size="sm"
                  onClick={() => setCreatedPlaintext(null)}
                  testId="mcp-token-dismiss"
                >
                  Done
                </StepButton>
              </div>
            </div>
          ) : null}

          {tokens.length > 0 ? (
            <ul className="mt-4 space-y-2" data-testid="mcp-token-list">
              {tokens.map(token => (
                <li
                  key={token.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] px-3 py-2 text-sm"
                >
                  <div>
                    <span className="font-medium">{token.label}</span>{' '}
                    <span className="text-[var(--text-muted)]">· {token.prefix}…</span>
                    <p className="text-xs text-[var(--text-muted)]">
                      {token.scopes.map(scope => scopeLabelMap.get(scope) ?? scope).join(', ')}
                    </p>
                  </div>
                  <DangerAction
                    type="button"
                    testId={`mcp-token-revoke-${token.id}`}
                    confirm={{
                      what: 'Revoke',
                      lost: [`MCP token “${token.label}”`],
                      kept: 'Any client using it will lose access right away. You can create a new token at any time.',
                      confirmLabel: 'Revoke',
                      testId: 'mcp-token-revoke-confirm',
                    }}
                    onClick={() => handleRevoke(token.id)}
                  >
                    Revoke
                  </DangerAction>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-xs text-[var(--text-muted)]">No active MCP tokens.</p>
          )}
        </>
      )}
    </ToolSection>
  );
}
