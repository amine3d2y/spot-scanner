import { MODE_LABEL, type SignalMode } from "@/lib/signals/mode";

/** Which analysis mode produced a signal. Rendered on the card, the history card and the signal page. */
export default function ModeBadge({ mode }: { mode: SignalMode }) {
  return (
    <span
      data-mode={mode}
      className={"inline-block rounded bg-raised px-2 py-0.5 font-sans text-xs " + (mode === "FREE" ? "text-amber" : "text-mute")}
    >
      {MODE_LABEL[mode]}
    </span>
  );
}
