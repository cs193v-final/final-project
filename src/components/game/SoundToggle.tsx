"use client";

import { Button } from "../ui/controls";
import { setSoundOn, sounds, unlockAudio, useSoundOn } from "./sound";

/** Turns the game's sound effects and vibration on or off (#283). Remembered in this browser. */
/** `compact`: the icon only, where room is short (the game's score row, #328). Its name is still "Sound". */
export function SoundToggle({ compact = false }: { compact?: boolean } = {}) {
  const on = useSoundOn();
  return (
    <Button
      variant="quiet"
      aria-pressed={on}
      onClick={() => {
        setSoundOn(!on);
        if (!on) {
          unlockAudio();
          sounds.blip();
        }
      }}
    >
      <span aria-hidden="true">{on ? "🔊" : "🔇"}</span>
      {compact ? <span className="sr-only">Sound</span> : "Sound"}
    </Button>
  );
}
