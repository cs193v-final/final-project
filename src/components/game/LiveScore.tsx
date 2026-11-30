import type { RoundResult } from "@/game/types";
import { CAPS_LABEL } from "../ui/styles";

/**
 * Top row while playing: which image this is and the running total (#16), in
 * the mono caps of the timed round's header (#183). With `outcomes`, a tile
 * per image too: done ones in Meadow (right) or Peach (time's up), this one
 * raised. The tiles are decorative: "Image 2 of 5" says where you are.
 */
export function ScoreHeader({
  index,
  count,
  total,
  outcomes,
}: {
  index: number;
  count: number;
  total: number;
  /** The finished images' outcomes so far, in order (`GameView.results`). */
  outcomes?: readonly RoundResult["outcome"][] | undefined;
}) {
  return (
    <div className="flex w-full max-w-md flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <div className="flex items-center gap-2.5">
        <span className={CAPS_LABEL}>
          Image {index + 1} of {count}
        </span>
        {outcomes ? <ImagePips count={count} current={index} outcomes={outcomes} /> : null}
      </div>
      <span className={CAPS_LABEL}>
        Score{" "}
        <strong className="font-mono text-base text-zinc-900 tabular-nums dark:text-zinc-50">{total}</strong>
      </span>
    </div>
  );
}

function ImagePips({
  count,
  current,
  outcomes,
}: {
  count: number;
  current: number;
  outcomes: readonly RoundResult["outcome"][];
}) {
  return (
    <span aria-hidden="true" className="flex gap-1">
      {Array.from({ length: count }, (_, i) => {
        const outcome = outcomes[i];
        const tone =
          outcome === "correct"
            ? "border-meadow-edge bg-meadow-soft"
            : outcome === "timedOut"
              ? "border-[#a3413b] bg-peach"
              : i === current
                ? "border-meadow-edge bg-meadow shadow-[0_2px_0_var(--color-meadow-edge)]"
                : "border-bevel bg-paper shadow-[0_2px_0_var(--color-bevel)] dark:bg-zinc-800";
        return <span key={i} data-image-pip={outcome ?? (i === current ? "current" : "next")} className={`size-3.5 rounded-[4px] border ${tone}`} />;
      })}
    </span>
  );
}
