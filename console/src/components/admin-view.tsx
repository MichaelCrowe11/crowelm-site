"use client";

import { useState } from "react";
import { money } from "./spend-meter";
import { ThemeToggle } from "./theme-toggle";
import type { ApiKeySummary, OrgPolicyShape } from "@/lib/gateway-client";
import type { SpendState } from "@/lib/types";

interface Props {
  orgName: string;
  initialKeys: ApiKeySummary[];
  initialPolicy: OrgPolicyShape;
  spend: SpendState;
  totals: { requests: number; cost_usd: number; billed_usd: number; margin_usd: number };
}

export function AdminView({
  orgName,
  initialKeys,
  initialPolicy,
  spend,
  totals,
}: Props) {
  const [keys, setKeys] = useState(initialKeys);
  const [policy, setPolicy] = useState(initialPolicy);
  const [issued, setIssued] = useState<{ name: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refreshKeys() {
    const response = await fetch("/api/admin/keys");
    if (response.ok) setKeys((await response.json()).keys);
  }

  async function createKey(formData: FormData) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: formData.get("name") }),
      });
      if (!response.ok) throw new Error((await response.json()).error ?? "Failed.");
      const body = await response.json();
      // Held in component state only. A refresh loses it, which is correct —
      // there is nowhere it could be fetched from again.
      setIssued({ name: body.name, key: body.key });
      await refreshKeys();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to issue key.");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setBusy(true);
    await fetch(`/api/admin/keys/${id}`, { method: "DELETE" });
    await refreshKeys();
    setBusy(false);
  }

  async function updatePolicy(patch: Partial<OrgPolicyShape>) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/policy", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!response.ok) throw new Error((await response.json()).error ?? "Failed.");
      setPolicy((await response.json()).policy);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to update policy.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="transcript">
      <div className="admin">
        <div className="admin-head">
          <div>
            <div className="mono-cap">Admin</div>
            <h1>{orgName}</h1>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <a className="side-link" href="/">
              back to chat
            </a>
            <ThemeToggle />
          </div>
        </div>

        {error && (
          <div className="gateway-error" role="alert">
            <span className="code">error</span>
            <p>{error}</p>
          </div>
        )}

        {/* ---------------- Usage ---------------- */}

        <section className="admin-section">
          <h2>Usage</h2>
          <p className="admin-lede">
            Cost of goods against what the organization is billed. Margin comes
            straight out of the ledger rather than a spreadsheet.
          </p>
          <div className="stat-row">
            <Stat label="Requests" value={String(totals.requests)} />
            <Stat label="Cost of goods" value={money(totals.cost_usd)} />
            <Stat label="Billed" value={money(totals.billed_usd)} />
            <Stat label="Margin" value={money(totals.margin_usd)} accent />
          </div>
          <p className="admin-note">
            {money(spend.spentUsd)} of {money(spend.limit.hardLimitUsd)}{" "}
            {spend.limit.period} cap consumed · {money(spend.availableUsd)} remaining
            {spend.reservedUsd > 0 && <> · {money(spend.reservedUsd)} held in flight</>}
          </p>
        </section>

        {/* ---------------- Policy ---------------- */}

        <section className="admin-section">
          <h2>Data handling</h2>
          <p className="admin-lede">
            Enforced at the gateway on every request, including ones from API
            keys. A request that cannot be served compliantly is refused rather
            than routed somewhere else.
          </p>

          <label className="toggle">
            <input
              type="checkbox"
              checked={policy.requireZeroRetention}
              disabled={busy}
              onChange={(e) =>
                updatePolicy({ requireZeroRetention: e.target.checked })
              }
            />
            <span>
              <b>Require zero retention</b>
              <small>
                Only endpoints carrying a recorded zero-retention guarantee may
                serve this organization. Models that mandate retention — Claude
                Fable 5 among them — become unroutable, and the Apex lane falls
                through to its next candidate.
              </small>
            </span>
          </label>

          <label className="toggle">
            <input
              type="checkbox"
              checked={policy.allowTrainingUse}
              disabled={busy}
              onChange={(e) => updatePolicy({ allowTrainingUse: e.target.checked })}
            />
            <span>
              <b>Permit training use</b>
              <small>
                Leave off for any client with a contractual training-data
                prohibition.
              </small>
            </span>
          </label>

          <p className="admin-note">
            Policy version {policy.policyVersion} · recorded against every routing
            decision made while it is in force.
          </p>
        </section>

        {/* ---------------- Keys ---------------- */}

        <section className="admin-section">
          <h2>API keys</h2>
          <p className="admin-lede">
            Programmatic access over the same OpenAI-compatible surface the
            console uses, subject to the same policy and the same cap.
          </p>

          {issued && (
            <div className="issued" role="alert">
              <span className="code">store this now</span>
              <p>
                This is the only time <b>{issued.name}</b> will be shown. It is
                hashed at rest and cannot be recovered — if it is lost, issue a
                new one.
              </p>
              <code>{issued.key}</code>
              <button
                type="button"
                className="rc-more"
                onClick={() => setIssued(null)}
              >
                I have stored it
              </button>
            </div>
          )}

          <form action={createKey} className="key-form">
            <label htmlFor="key-name" className="sr-only">
              Key name
            </label>
            <input
              id="key-name"
              name="name"
              placeholder="e.g. Acme production"
              disabled={busy}
            />
            <button type="submit" className="send" disabled={busy}>
              Issue key
            </button>
          </form>

          {keys.length === 0 ? (
            <p className="admin-note">No keys issued yet.</p>
          ) : (
            <table className="keys">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Key</th>
                  <th>Last used</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {keys.map((key) => (
                  <tr key={key.id} data-revoked={Boolean(key.revokedAt)}>
                    <td>{key.name}</td>
                    <td>
                      <code>{key.keyPrefix}…</code>
                    </td>
                    <td>{key.lastUsedAt ? relative(key.lastUsedAt) : "never"}</td>
                    <td>
                      {key.revokedAt ? (
                        <span className="revoked">revoked</span>
                      ) : (
                        <button
                          type="button"
                          className="rc-more"
                          disabled={busy}
                          onClick={() => revoke(key.id)}
                        >
                          revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </main>
  );
}

function Stat({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: boolean;
}) {
  return (
    <div className="stat" data-accent={accent || undefined}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}

function relative(iso: string): string {
  const seconds = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}
