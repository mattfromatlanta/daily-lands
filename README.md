# Daily Lands

A Foundry VTT module for **D&D 5e (2024 rules)** that automates the *Circle of the
Land* Druid's daily land choice.

## What it does

A Circle of the Land Druid chooses a land type — **arid, polar, temperate, or
tropical** — after each Long Rest, and that choice changes two things on the character.
Doing it by hand every rest is tedious and easy to get wrong, so this module prompts the
Druid after a Long Rest and applies the changes automatically:

1. **Circle Spells** — prepares the chosen land's spells, gated by **Druid level** (a
   level-5 Druid gets the level-3 and level-5 rows, etc.). Spells are pulled from the
   system/SRD spell compendium as needed.
2. **Nature's Ward** (Druid level 10+) — grants Resistance to the damage type tied to
   the land.

The land selection is applied as a **reversible layer**: when the land changes, every
spell it touched is restored to exactly its prior state (spells it added are removed;
spells that were already there revert to their previous prepared status), then the new
land is applied. Nature's Ward resistance is a module-owned effect, so it never disturbs
resistances granted by other sources.

The dialog uses the dnd5e 2024 theme to match the look and feel of the rest of the
system.

## Scope

Only the traits that actually change with the land choice are touched — Circle Spells
and the Nature's Ward resistance. Land-independent features (Land's Aid, Natural
Recovery, Nature's Sanctuary, the constant Poisoned-condition immunity) are left alone.

## Requirements

- Foundry VTT v12–v14
- dnd5e system v5.x (2024 rules)

## For developers

See `docs/intent.md` for the full feature intent and `docs/dev-plan.md` for the
implementation notes.
