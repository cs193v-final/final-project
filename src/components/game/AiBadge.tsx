import { aiVerdict } from "@/game/beat-ai";
import { formatSeconds } from "@/game/round-clock";
import type { RoundResult } from "@/game/types";
import { chipClass, type ChipTone } from "../ui/styles";

/**
 * Beat the AI on the round screen (#66, by solve time #278): before and while
 * playing, the time the AI solver needed for this photo, as a target; once the
 * round is over, how the player did against it. Text only, never colour alone,
 * and it names a time (`PublicRound.aiSolvedSeconds`), never the answer.
 * Nothing when the AI has no result for the photo. The rule is `aiVerdict`
 * (src/game/beat-ai.ts), the same one the server counts for the final screen.
 */
export function AiBadge({
  aiSolvedSeconds,
  result,
}: {
  aiSolvedSeconds: number | null;
  /** This round's result, once it has ended. Without it, the badge shows the target. */
  result?: Pick<RoundResult, "outcome" | "seconds"> | undefined;
}) {
  if (aiSolvedSeconds === null) return null;
  const time = formatSeconds(aiSolvedSeconds);

  let text: string;
  let tone: ChipTone = "paper";
  if (result === undefined) {
    text = `The AI got this at ${time}. Can you beat it?`;
  } else {
    switch (aiVerdict(result, aiSolvedSeconds)) {
      case "beat":
        text = `You beat the AI! It needed ${time}.`;
        tone = "meadow";
        break;
      case "tie":
        text = `A tie: the AI got it at ${time} too.`;
        tone = "flash";
        break;
      default:
        text = result.outcome === "correct" ? `The AI was faster, at ${time}.` : `The AI got it at ${time}.`;
    }
  }
  return (
    <p data-ai-badge className={chipClass(tone, "justify-center text-center")}>
      {text}
    </p>
  );
}
