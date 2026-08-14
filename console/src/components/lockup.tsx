/**
 * The Crowe Logic lockup.
 *
 * Two files rather than one, and swapped in CSS rather than JavaScript.
 *
 * The wordmark's letterforms are a hardcoded ink (`#1a1714`) rather than
 * `currentColor`, so a single file cannot serve both themes — on graphite the
 * letters go dark-on-dark and vanish. Rendering through `<img>` rules out the
 * usual fix, because inside an `<img>` there is nothing to inherit from and
 * `currentColor` would resolve to black anyway.
 *
 * So both variants ship and CSS shows exactly one. No JavaScript is involved,
 * which means no flash of the wrong mark before hydration.
 */
export function Lockup({ className }: { className?: string }) {
  return (
    <span className={className} role="img" aria-label="Crowe Logic">
      {/* eslint-disable @next/next/no-img-element */}
      <img className="lockup-light" src="/brand/crowe-logic-lockup.svg" alt="" />
      <img className="lockup-dark" src="/brand/crowe-logic-lockup-dark.svg" alt="" />
      {/* eslint-enable @next/next/no-img-element */}
    </span>
  );
}
