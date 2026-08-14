"use client";

import { useEffect, useRef, useState } from "react";
import { money } from "./spend-meter";
import type { Lane, LaneId, SpendState } from "@/lib/types";

interface Props {
  lanes: Lane[];
  lane: LaneId;
  onLaneChange: (lane: LaneId) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  streaming: boolean;
  spend: SpendState;
}

export function Composer({
  lanes,
  lane,
  onLaneChange,
  onSend,
  onStop,
  streaming,
  spend,
}: Props) {
  const [draft, setDraft] = useState("");
  const textarea = useRef<HTMLTextAreaElement>(null);

  // Grow with content up to the CSS max-height, then scroll.
  useEffect(() => {
    const el = textarea.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [draft]);

  const active = lanes.find((l) => l.id === lane);
  const blocked = spend.hardLimitReached;
  const canSend = draft.trim().length > 0 && !streaming && !blocked;

  function submit() {
    if (!canSend) return;
    onSend(draft.trim());
    setDraft("");
  }

  return (
    <div className="composer-wrap" data-lane={lane}>
      <div className="composer">
        {/* Segmented control, matching the desktop's autonomy selector. The
            active segment takes the lane's colour, so the control and the
            message rail agree without a legend. */}
        <div className="seg" role="group" aria-label="Lane">
          {lanes.map((l) => (
            <button
              key={l.id}
              type="button"
              className={`seg-btn${l.id === lane ? " active" : ""}`}
              data-lane={l.id}
              aria-pressed={l.id === lane}
              onClick={() => onLaneChange(l.id)}
              title={l.summary}
            >
              {l.name}
            </button>
          ))}
        </div>

        <div className="composer-box">
          <label htmlFor="composer-input" className="sr-only">
            Message
          </label>
          <textarea
            id="composer-input"
            ref={textarea}
            rows={1}
            value={draft}
            placeholder={
              blocked ? "Spend cap reached." : `Ask the ${active?.name ?? ""} lane…`
            }
            disabled={blocked}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
          />
          {streaming ? (
            <button type="button" className="send" data-variant="stop" onClick={onStop}>
              Stop
            </button>
          ) : (
            <button type="button" className="send" onClick={submit} disabled={!canSend}>
              Send
            </button>
          )}
        </div>

        {/* Headroom before you commit, rather than a surprise 402 afterward. */}
        <div className="composer-foot">
          <span>
            {active?.badge}
            {active?.resolvesTo ? ` · ${active.resolvesTo}` : ""}
          </span>
          <span className={blocked ? "blocked" : undefined}>
            {blocked
              ? "cap reached — requests refused at the gateway"
              : `${money(spend.availableUsd)} headroom · enter to send, shift+enter for newline`}
          </span>
        </div>
      </div>
    </div>
  );
}
