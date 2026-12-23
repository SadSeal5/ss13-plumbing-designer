# SS13 plumbing designer

For chemistry plumbing in [/tg/station](https://github.com/tgstation/tgstation) based Space Station 13 servers. The numbers come from the code of
[PsychonautStation](https://github.com/psychonaut-station/PsychonautStation), other forks may differ. The page is in English and
Turkish; it follows the browser's language and has a switch.

Pick the chemicals you want and get a finished plumbing factory: tile layout, duct colours, rotation of every machine,
reaction chamber settings and build order. It offers three designs: smallest area, most units per tile and highest rate.

**Use it here: https://sadseal5.github.io/ss13-plumbing-designer/**

Or download `plumbing_designer.html` and open it in a browser. It is a single file and works offline.

## How it works

| File | Job |
| --- | --- |
| `extract.py` | Reads reagents, reactions and synthesizer chemicals from the DM code into `data.json` |
| `order.json` | The order in which the game tries reactions, `GLOB.chemical_reactions_list_reactant_index` written down from a running server |
| `sprites.py` | Cuts the needed icons out of the game's `.dmi` files into `sprites.json` |
| `sheet.json` | Buffer ratios for pure chemicals, from Frankie's /TG/ FermiChem Cheat Sheet by Zealous Zeke |
| `engine.js` | Simulates synthesizers, reaction chambers, ducts, gates and the reactions themselves |
| `optimize.js` | Searches the best chamber settings for every chemical and writes `recipes.json` (a few minutes, uses most CPU cores) |
| `layers.js` | Places a factory on tiles with several duct layers |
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

Two reactions can compete for the same chemicals: oil, welding fuel and ethanol make napalm, oil, welding fuel and oxygen make
acetone. Which one the game starts first depends on the order its lists were built in, and a wrong one can block a chamber for
good. So every setting is tested with that order and with the reverse. Pentetic Acid and Purity Tester have no setting that
passes both, they rely on the order in `order.json`.

A chamber asks for all its catalysts at once and for the other ingredients one after another, and it does not wait for a missing
catalyst. More catalysts are therefore faster, but every one is another button to press. `optimize.js` looks for the fastest
setting and also stores the one with the fewest catalysts (`plain`). Designs use that one, unless
"Use catalysts for speed" is turned on.

## Layers

"Use layers for smaller designs" (off by default) lets ducts run under machines. The rules come from `ducting_layer_check()` and
the plumbing components:

- Two machines never share a tile. A duct may lie under a machine that does not use the duct's layer.
- All connections of a machine are on one layer, so everything that hangs together through chambers has the same layer. Factories
  that share nothing get a layer each and are pushed into each other.
- A reaction chamber also blocks layer 2 and 4, the layers of its acid and base ports, and no duct of those layers may touch them.
- A layer manifold connects all layers. Behind a chamber that makes an ingredient it cuts that part loose, so that its ducts can run
  under the rest. It takes a tile itself, so designs with and without manifolds are compared.

`layers.js` builds a layout piece by piece and then keeps tearing a part of it down and building it up again. Then it picks smaller
rectangles and tries to fit everything into one of them. Afterwards it moves everything it can back to layer 3, the default. The solver reads the finished layout back by the same rules before simulating it.

## Blood

Synthflesh needs blood, which no synthesizer makes. The factory multiplies it: with some blood present, unstable mutagen turns into
the same amount of blood (`/datum/chemical_reaction/mix_virus/mix_virus_2`). One chamber makes the mutagen, the next one keeps 5u blood
as a catalyst and hands on the rest. That blood is poured into an input gate once, before the synthesizers start.

- The two chambers stay separate in front of other chambers. In a shared one the last bit of mutagen of every batch comes out unchanged,
  and nobody downstream takes it, so it would clog the ducts.
- Nothing else is connected to the ducts of the blood chamber's inputs, so no other chamber can take the first blood.
- Use blood without a disease, the reaction also evolves the viruses in it.

## After changing chemistry or plumbing code

```
python extract.py path/to/game
node optimize.js
node test.js
node test.js single:gate
node test.js single:press
node test.js single:tank
LAYERS=1 node test.js        # and the same with single:gate, single:press and single:tank
node build.js
```

`node optimize.js libital` only updates chemicals whose name contains "libital". Changes to the plumbing machines
themselves have to be repeated in `engine.js` by hand.

## Tested in the game

The finished layouts were also placed on a test server running the real game code.

The synthesizers were switched on in random order over 30 seconds.

- 51 designs with 1 to 8 chemicals, with gate, tank and press (and 62 with catalysts for speed): all delivered, and the mixtures looked at had exactly the asked
  ratio. One Aiuri outlet also held 1.4% of its ingredients.
- 58 designs with ducts on several layers, and 48 designs that make Synthflesh or blood, with and without layers: the game's own
  placing and wrench checks accepted every part, and all of them delivered. The blood was poured in once.
- In the first minutes the purity of a long mixture can be lower (90% was the worst), until the first poor batch is used up.

## Known problems

- 16 exotic chemicals cannot be made fully pure, and a few others can clog in a whole factory. The page shows a warning for them.

## Not covered

- The acid and base buffer ports of the reaction chamber.
- Grinders, fermenters, filters and splitters. Chemicals a synthesizer cannot make are poured into an input gate by hand.

## License

The code is a derivative of the game's chemistry code and is licensed under the GNU AGPL v3, see `LICENSE`. The icons in
`sprites.json` and in the built page are from /tg/station and are licensed under
[CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). Buffer ratios: Frankie's /TG/ FermiChem Cheat Sheet by Zealous Zeke.
