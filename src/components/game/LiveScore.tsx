import { scoreAt } from "@/game/scoring";
import type { RoundResult, RoundState, TimedScoringConfig } from "@/game/types";
import { CAPS_LABEL } from "../ui/styles";
import { CAPS } from "./monitor";

const pts = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "point" : "points"}`;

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

/**
 * The worth number's colour by how much is left (#183), as in the timed
 * round: Meadow while most of the points are there, Flash as they go, Peach
 * near the floor. On the deep-plum monitor all three are above 8:1, and the
 * number itself says the same, so colour is never the only signal.
 */
export function worthTone(points: number, config: Pick<TimedScoringConfig, "maxPoints" | "minPoints">): string {
  const span = config.maxPoints - config.minPoints;
  const share = span > 0 ? (points - config.minPoints) / span : 0;
  if (share >= 0.5) return "text-meadow";
  if (share >= 0.15) return "text-flash";
  return "text-peach";
}

/**
 * What the current image is worth (timed rounds, #255). Before the start:
 * what it starts at. While playing: `scoreAt` of the time so far, the same
 * function the server scores with, as the monitor's big number (#183), and
 * the seconds left. After the round: what it earned. A plain stand-in until
 * the round screen (#256) replaces it.
 */
export function RoundValue({
  state,
  seconds,
  scoring,
  result,
}: {
  state: RoundState;
  /** The round's time now: the server's elapsed time, counted on in the browser. */
  seconds: number;
  scoring: TimedScoringConfig;
  /** This round's result, once it has ended. */
  result?: RoundResult | undefined;
}) {
  if (state === "ready") {
    return (
      <p className="text-center text-sm text-zinc-600 dark:text-zinc-400">
        Starts at <strong className="font-semibold text-zinc-900 dark:text-zinc-100">{pts(scoring.maxPoints)}</strong> and drops
        until you get it. {scoring.limitSeconds} seconds per image.
      </p>
    );
  }
  if (state !== "playing") {
    const points = result?.points ?? 0;
    return (
      <p className="text-center text-zinc-700 dark:text-zinc-300">
        <strong className="font-display text-xl tracking-tight text-zinc-900 tabular-nums dark:text-zinc-50">
          +{pts(points)}
        </strong>{" "}
        for this image
      </p>
    );
  }
  // `seconds` starts a little below 0 (the server's network grace, #255): no more than the limit is left.
  const left = Math.min(scoring.limitSeconds, Math.max(0, Math.ceil(scoring.limitSeconds - seconds)));
  const now = scoreAt(seconds, scoring);
  return (
    <p data-worth-now className={`flex flex-col items-start ${CAPS}`}>
      Worth{" "}
      <strong
        data-worth-points
        className={`inline-block font-display text-4xl leading-tight tracking-[-0.05em] normal-case tabular-nums transition-colors duration-300 sm:text-5xl ${worthTone(now, scoring)}`}
      >
        {now.toLocaleString("en-US")}
      </strong>{" "}
      {now === 1 ? "point" : "points"} now ·{" "}
      <span className="tabular-nums">{left} s left</span>
    </p>
  );
}
