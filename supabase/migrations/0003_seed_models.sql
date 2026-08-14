-- Model catalog seed
--
-- Rates are Anthropic first-party list prices per million tokens as of
-- 2026-08-14. Claude Sonnet 5 carries introductory pricing of $2.00/$10.00
-- through 2026-08-31; the standard $3.00/$15.00 is seeded deliberately so the
-- ledger over-estimates our cost rather than over-stating margin.
--
-- §11 requires monthly reconciliation against Stripe with an alert on >1%
-- drift. This table is the thing that drifts — re-check it against the live
-- rate card as part of that reconciliation, and remember partner-operated
-- platforms (Bedrock, Vertex) price separately from these.

insert into crowelm.models (
  id, provider, display_name, context_window,
  input_cost_per_mtok, output_cost_per_mtok,
  supports_vision, supports_tools,
  zero_retention_available, requires_retention, enabled
) values
  -- Claude Fable 5 requires 30-day retention and is not available under zero
  -- data retention: an org configured below that threshold gets a 400 from the
  -- provider on every request. That is why requires_retention is true here and
  -- why the Apex lane visibly reroutes for a zero-retention org.
  ('claude-fable-5',   'anthropic', 'Claude Fable 5',   1000000, 10.0000, 50.0000, true, true, false, true,  true),
  ('claude-opus-5',    'anthropic', 'Claude Opus 5',    1000000,  5.0000, 25.0000, true, true, true,  false, true),
  ('claude-sonnet-5',  'anthropic', 'Claude Sonnet 5',  1000000,  3.0000, 15.0000, true, true, true,  false, true),
  ('claude-haiku-4-5', 'anthropic', 'Claude Haiku 4.5',  200000,  1.0000,  5.0000, true, true, true,  false, true)
on conflict (id) do update set
  display_name             = excluded.display_name,
  context_window           = excluded.context_window,
  input_cost_per_mtok      = excluded.input_cost_per_mtok,
  output_cost_per_mtok     = excluded.output_cost_per_mtok,
  zero_retention_available = excluded.zero_retention_available,
  requires_retention       = excluded.requires_retention,
  enabled                  = excluded.enabled;
