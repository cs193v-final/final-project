1.What AI system is being used in the project?

This project uses OpenAI’s CLIP (version ViT-B/32), which is a model trained to match pictures to text. It runs offline through Transformers.js, and takes on three roles within the project. It helps pre-screen candidate photos to use as puzzles, it suggests starting points within the photos to zoom or reveal from, and works out each puzzle’s AI solve time for the Beat the AI mode. It does all these jobs locally as scripts run on a team member’s laptop. Moreover, an important feature of this system is that no player data goes into it and there’s no API key.  As a result of CLIP not being an LLM, and no player data going to any AI, AI-SAFETY.md and AI-CONSENT.md do not apply to this project.

2.What behaviors did we evaluate?

We evaluated the Beat the AI solve time, and how CLIP’s guess is matched to the answer. The solve time was measured on 78 puzzles(70 daily, 5 Stanford, and 3 practice), across 8 visual effects. 

3.Why did you choose these behaviors to measure?

We chose these behaviors because it was through these behaviors that a CLIP mistake would be most likely to reach players without a person catching it first. For solve time, it's the only CLIP output that players would see directly through the time shown as they race in Beat the AI. It’s also a very important behavior to measure since the solver writes it straight into the content and database with no one reviewing it. Not to mention, a mistake in solve time can affect players by providing inaccurate times such as a 0 s time which can’t be beaten or a very late time which would make the mode trivial. Now, for the behavior of how CLIP’s guess is matched to the answer, it’s what decides whether CLIP “got it” so every mistake in this behavior would factor directly into solve time. For instance, loose matching might make CLIP look smarter than it actually is, such as accepting “towel” for “Tower”.

4.How did you come up with your sample inputs?

For solve time:

- We came up with our sample inputs by testing on real puzzles(all 78\) that we are using. We used real puzzles because these are the photos players will see so they are the most representative for measuring and testing. Our range of real puzzles also covers all 8 effects, so we were able to make sure all effects were tested.   
    
  For Matching:  
- We came up with sample inputs by testing pairs that shouldn’t count such as words one letter apart. The initial typo tolerance would have accepted the pairs Tower/towel, Horse/house, Beach/bench. For the pairs that should count, we tested regular plurals, such as Peanut/peanuts. The first of these samples came from an issue found in the \#192 PR where there were some failures, namely towel/Tower. After this issue was found, we then added more problematic pairs with the same problem to test.

5.How did you evaluate the outputs?

Solve time: 

- How it ran: The solver watches each puzzle’s effect as it clears up frame by frame. It checks a frame every half second from 0 s to the clear photo at 12 s. On each frame it ranks about 670 labels and checks whether its top guess is the answer using the matching rules. The AI time is the first moment the answer stays on top for two frames in a row. It ran for all 78 puzzles  
  Measurements:   
- Number of puzzles solved  
- Number solved at 0 s, unbeatable  
- Number solved in under 3 s, hard to beat  
- Median, mean  
- Median by pack  
- Median by visual effect  
  	Compared to:  
- Game’s own timing: the photo is fully clear at 12 s and the round ends at 15 s.  
- Three versions of the solver’s results to separate the effect of two changes:  
  - Before: the original rule, where CLIP counted as solving a puzzle the first time its top pick was the answer, even if only for a single frame   
  - Rule only: new two frame rule, with every puzzle still having its original effect but now CLIP needed to have the answer as its top pick for at least two frames  
  - After: The new rule plus two puzzles were moved to a different effect since they were solved at 0 s even after the new rule.

  	Checked the worst cases by eye:

- For the five puzzles solved at 0 s, the frames a player sees at 0, 0.5, and 1 s were looked at along with CLIP’s top pick and how sure it was.   
- This separated luck from real problems with the puzzle. In some cases CLIP was only 4-5% sure with the runner up only slightly below at 3% so it was simply a lucky guess. However, in one case it was 70% sure, because the first frame genuinely gave the photo away so a player would have gotten it instantly too.  
  	Follow up evals:  
- A minimum confidence: the two frame rule doesn’t take into account how sure CLIP is. So we reran all the puzzles with a requirement for CLIP to be at least 5%, 10%, or 20% sure on both frames. We then counted how many times changed, whether any puzzles were no longer solved, and whether a threshold alone would have fixed the two puzzles whose effects we changed  
- The 4:3 crop players see: the solver looks at the whole photo, but the game crops it to a 4:3 box around the centre. We reran CLIP on the cropped frames and compared each puzzle’s time with the full-frame time.   
- Repeat runs: Ran the solver twice and checked whether the times, and CLIP’s confidence on every frame came out identical.

Matching CLIP’s guess to the answer:

- Evaluated with automated pass/fail tests (decide.test.ts), each pair with a known right result  
- They run automatically on every pull request, so the bug found in review can’t come back

6\. What were the original evaluation results?  
	These are the original one-frame rule results.   
	  
	Solve time:

- Number of Puzzles: 78  
- Solved: 75 out of 78\. CLIP never solved 3, one each of spotlight, swirl, and pixelate  
- Solved at 0 s: 5 puzzles, which players could never beat the AI time of  
- Solved in under 3 s: 14  
- Median: 5.5 s (CLIP usually solved the puzzle before the reveal was more than half done)  
- Mean: 5.45 s  
- By pack:  
  - Daily median: 5.25 s  
  - Stanford median: 6.25 s  
  - Practice: Giraffe \- 11.5s, Strawberry 7 s, Golden Gate 4s  
- By effect (median):  
  - Easiest for CLIP: spotlight 3.5 s, kaleidoscope 3.5 s, zoom 5.25 s  
  - Middle: shards 6.5 s, tiles 7s, pixelate 7 s  
  - Hardest: swirl 8.5 s, thermal 11.5 s

	What checking the five 0 s puzzles showed:

- CLIP’s confidence at 0 s was 70%, 38%, 18%, 5%, and 4%   
- The 5% and 4% cases were luck since they had runner ups at 3% so they barely came out on top  
- The 70% case revealed a problem with the puzzle as its first frame gave the photo away  
- The 38% and 18% cases were fixed by the two frame rule

	Matching:

- Using the player’s typo tolerance, CLIP’s guess “towel” counted as the answer for “Tower”, and “house” as “Horse”  
- It would have made CLIP look like it had solved puzzles when in reality it hadn’t so the AI times came out too early  
- It was a found failure, not a measured rate

7\. What changes did you make in response to the evaluation results?

- The two frame rule:  
  - It fixed the problem of single lucky frames where CLIP could have the answer on top for one frame at a low confidence level then lose it half a second later  
  - The change: answer now has to be CLIP’s top pick on two frames in a row, half a second apart  
  - Results:   
    - 16 time changes, all made later  
    - 0 s puzzles went from 5 to 2: the rule fixed the 38%, 18% and 5% cases. The three cases now take 1, 1.5, and 10 s  
    - Under 3 s went from 14 to 10  
    - The median went from 5.5 to 6s and the mean from 5.45 s to 5.92 s  
    - Still solved 75 of 78  
- Changing two puzzles’ effects, for the two the rule couldn’t fix   
  - puzzle1 : The first frame gave the photo away and CLIP was 70% confident, so the effect was changed from kaleidoscope to tiles. It now takes 5 s  
  - Puzzle2: CLIP held the answer for both frames but it was only 4% sure and then only 11%. So effect was changed from zoom to kaleidoscope and it now takes 8 s  
  - Final results:   
    - 0 s went to 0 puzzles, and under 3 s to only 8 puzzles  
    - The median is 6 s and the mean 6.09 s  
    - The daily median is 6 s, Stanford 6.75 s, and practice 11.5, 8.5, and 4s–  
- Stricter matching:  
  - Change: removed the typo tolerance from CLIP’s check. Now only the exact answer or its alternates(ignoring case and punctuation) or its regular plural counts  
  - Why plurals are kept: a player’s plural is accepted, so CLIP’s should be too  
  - Tests added: near spellings must fail and plurals must pass so the bug can’t come back

8\. How did you decide that what you have is “good enough”?

- “Good enough” applied to solve time:  
  - We wanted no unbeatable puzzles: Went from 5 solved at 0 s to 0 solved at 0 s  
  - A fair difficulty:  
    - The median is 6s, which is halfway through the reveal. This leaves room for players both to win and lose  
    - The by effect medians run from 3.5 s to 11.5 s so some rounds are harder than others and this adds variety which was the purpose of adding the effects  
  - CLIP should rarely fail to solve:   
    - It misses only 3 of 78  
  - Stable results:  
    - Two runs gave identical results  
    - The 4:3 crop doesn’t change the overall picture as the median stays 6 s, and the mean moves only from 6.09 to 6.01 s  
  - More tuning had small returns:  
    - Confidence thresholds barely changed anything at 5-10% and lost a real CLIP solve at 20%  
    - The remaining issues are the individual puzzles which can be addressed by changing the image or the effect as was done for two of the puzzles fixed for 0 s  
  - Why this is enough for CLIP:  
    - Stakes are low as a wrong AI time makes one puzzle a bit easier or harder for a day, but it doesn’t harm anyone  
    - No player data is involved so the only cost of a mistake is the game balance   
- “Good enough” applied to matching: it’s good enough because every near spelling and plural test passes, and the tests run on every PR so any mistakes would be caught  
- Limits and next steps:  
  - No real player times yet to compare with  
  - 9 of 78 puzzles aren’t recognized by CLIP even on the clear photo. Need to consider replacing them  
  - Only one CLIP model was tried. A bigger version might recognize more photos, but might be slower