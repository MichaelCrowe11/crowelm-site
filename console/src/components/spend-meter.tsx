import type { SpendState } from "@/lib/types";

/**
 * Remaining headroom against the organization's cap.
 *
 * Open WebUI has no concept of what a conversation costs; this is the first
 * thing the console puts on screen and it stays visible. The hatched segment is
 * money reserved against requests currently in flight but not yet reconciled —
 * a real part of the accounting (§8.2), and the reason a user can see their
 * headroom dip and recover as a long answer settles.
 */
export function SpendMeter({ spend }: { spend: SpendState }) {
  const { limit, spentUsd, reservedUsd, availableUsd } = spend;
  const cap = limit.hardLimitUsd;

  const spentPct = clamp((spentUsd / cap) * 100);
  const reservedPct = clamp((reservedUsd / cap) * 100, 100 - spentPct);

  const state = spend.hardLimitReached
    ? "hard"
    : spend.softLimitReached
      ? "soft"
      : "ok";

  return (
    <section aria-label="Spend against cap">
      <div className="meter-head">
        <span className="overline">{limit.period} cap</span>
        <b>
          {money(spentUsd)} / {money(cap)}
        </b>
      </div>

      <div
        className="meter-track"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={cap}
        aria-valuenow={Number((spentUsd + reservedUsd).toFixed(4))}
        aria-valuetext={`${money(spentUsd)} of ${money(cap)} spent, ${money(availableUsd)} remaining`}
      >
        <div className="meter-fill" data-state={state} style={{ width: `${spentPct}%` }} />
        {reservedPct > 0 && (
          <div
            className="meter-reserved"
            style={{ left: `${spentPct}%`, width: `${reservedPct}%` }}
          />
        )}
      </div>

      <p className="meter-note">
        {spend.hardLimitReached ? (
          <>
            Cap reached. Further requests are refused at the gateway until the
            limit is raised.
          </>
        ) : (
          <>
            <b>{money(availableUsd)}</b> remaining
            {reservedUsd > 0 && <> · {money(reservedUsd)} held in flight</>}
            {spend.softLimitReached && !spend.hardLimitReached && (
              <> · past the {limit.softLimitPct}% alert threshold</>
            )}
          </>
        )}
      </p>
    </section>
  );
}

function clamp(value: number, max = 100): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(value, max);
}

/** Sub-cent amounts still need to read as money, so precision scales down. */
export function money(value: number): string {
  if (value === 0) return "$0.00";
  if (Math.abs(value) < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}
