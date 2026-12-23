# SS13 plumbing designer

For chemistry plumbing in [/tg/station](https://github.com/tgstation/tgstation) based Space Station 13 servers. The numbers come from the code of
[PsychonautStation](https://github.com/psychonaut-station/PsychonautStation), other forks may differ. The page is in English and
Turkish; it follows the browser's language and has a switch.

Pick the chemicals you want and get a finished plumbing factory: tile layout, duct colours, rotation of every machine,
reaction chamber settings and build order. It offers three designs: smallest area, most units per tile and highest rate.

Open `plumbing_designer.html` in a browser. It is a single file and works offline.

## How it works

| File | Job |
| --- | --- |
| `extract.py` | Reads reagents, reactions and synthesizer chemicals from the DM code into `data.json` |
| `sprites.py` | Cuts the needed icons out of the game's `.dmi` files into `sprites.json` |
| `sheet.json` | Buffer ratios for pure chemicals, from Frankie's /TG/ FermiChem Cheat Sheet by Zealous Zeke |
| `engine.js` | Simulates synthesizers, reaction chambers, ducts, gates and the reactions themselves |
| `optimize.js` | Searches the best chamber settings for every chemical and writes `recipes.json` (a few minutes, uses most CPU cores) |
| `solver.js` | Chooses recipes, wires the chambers together, places everything on tiles and simulates the finished layout |
| `page.html`, `build.js` | The page, and the script that packs everything into `plumbing_designer.html` |
| `test.js` | Designs a factory for every chemical and many combinations and fails if a pure one does not come out pure |

## One outlet for everything

With "One outlet, mixed" all chosen chemicals leave the factory as one mixture. Every finished chemical is piped to a mixing
chamber, which waits until it has the asked amount of each and then hands the batch on, so the ratio is exact.

- An output gate holds 5 kinds and a press 3, counting what is already inside (`distinct_reagent_cap`). A mixing chamber in front
  of a press does not get around that. Longer lists are split evenly: two gates next to each other, or a set of pills.
- With a tank, a second chamber behind it measures out the batches again, because a gate does not keep the tank's ratio.
- `solver.js` tries two ways: sharing pipes and synthesizers between the chemicals, and one tested block per chemical around the
  mixing chambers. The second is bigger but works for long lists. Blocks that can leave leftovers get a tank of their own.

A design only counts as working when the simulated layout delivers at least 98.5% pure product without other chemicals in it,
for several subsystem timings, over an hour, and when the synthesizers are switched on one after another.

## After changing chemistry or plumbing code

```
python extract.py path/to/game
node optimize.js
node test.js
node test.js single:gate
node test.js single:press
node test.js single:tank
node build.js
```

`node optimize.js libital` only updates chemicals whose name contains "libital". Changes to the plumbing machines
themselves have to be repeated in `engine.js` by hand.

## Tested in the game

The finished layouts were also placed on a test server running the real game code.

- 20 separate-outlet designs: all worked, purity 99.1% or better. Rates were between 11% below and 75% above the prediction.
- 26 one-outlet designs (gate, tank and press, 2 to 8 chemicals): 24 gave exactly the asked mixture in every container looked at.
  The 2 with Hercuri made nothing in the 260 seconds of the test, although the simulation says they should. The page warns about it.

## Known problems

- About ten exotic chemicals cannot be made fully pure or can clog. The page shows a warning for them.
- One of the 144 mixtures in `test.js` still fails: eight chemicals including Fishy Reagent, with a tank.

## Not covered

- The acid and base buffer ports of the reaction chamber.
- Grinders, fermenters, filters and splitters. Chemicals a synthesizer cannot make are poured into an input gate by hand.

## License

The code is a derivative of the game's chemistry code and is licensed under the GNU AGPL v3, see `LICENSE`. The icons in
`sprites.json` and in the built page are from /tg/station and are licensed under
[CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). Buffer ratios: Frankie's /TG/ FermiChem Cheat Sheet by Zealous Zeke.
